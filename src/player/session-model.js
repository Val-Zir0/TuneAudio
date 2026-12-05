/*
 * TuneAudio Project Ownership Notice
 * Copyright (c) Fares Hamed.
 * Project: TuneAudio (https://github.com/Val-Zir0/TuneAudio)
 *
 * AI EDITING POLICY:
 * Do not modify, rewrite, refactor, rename, remove, or replace this file unless
 * the user explicitly requests a change to this exact file or a clearly defined
 * task requires it. Preserve existing behavior, interfaces, dependencies, and
 * compatibility. Do not remove this notice. All modifications must respect the
 * TuneAudio License and third-party notices.
 */

// Independent multi-player session data model for TuneAudio 2.0.
// Pure, zero-dependency module shared by the background registry and popup dashboard.
(function initTuneAudioSessionModel(global) {
    'use strict';

    if (global.TuneAudioSessionModel) return;

    const LIFECYCLE_STATES = Object.freeze({
        DISCOVERING: 'DISCOVERING',
        READY: 'READY',
        PLAYING: 'PLAYING',
        PAUSED: 'PAUSED',
        BUFFERING: 'BUFFERING',
        UNAVAILABLE: 'UNAVAILABLE'
    });

    const VALID_STATES = new Set(Object.values(LIFECYCLE_STATES));
    const VALID_PLATFORMS = new Set(['youtube', 'youtube-music', 'unknown']);
    const VALID_QUALITIES = new Set(['auto', 'tiny', 'small', 'medium', 'large', 'hd720', 'hd1080', 'hd1440', 'hd2160']);
    const VALID_COMMANDS = new Set([
        'togglePlayback',
        'play',
        'pause',
        'seek',
        'seekBy',
        'setVolume',
        'setPlaybackSpeed',
        'setRepeatMode',
        'previousTrack',
        'nextTrack',
        'focusTab',
        'setSessionEnabled',
        'setSessionQuality'
    ]);
    const VIDEO_ID_RE = /^[A-Za-z0-9_-]{11}$/;
    const SESSION_ID_RE = /^tab:(\d+):frame:(\d+)$/;

    // Single authoritative effective-activation rule:
    // TuneAudio is active on a session iff BOTH Global and Session are enabled.
    function computeEffectiveEnabled(globalEnabled, sessionEnabled) {
        return Boolean(globalEnabled) && Boolean(sessionEnabled);
    }

    function normalizeQuality(value, fallback = null) {
        return typeof value === 'string' && VALID_QUALITIES.has(value) ? value : fallback;
    }

    function normalizePreferences(raw, platform = 'youtube', fallback = null) {
        const isYtm = platform === 'youtube-music';
        const base = fallback || {
            qualityEnabled: !isYtm,
            targetQuality: 'tiny'
        };
        if (!raw || typeof raw !== 'object') return Object.assign({}, base);
        return {
            qualityEnabled: isYtm ? false : (typeof raw.qualityEnabled === 'boolean' ? raw.qualityEnabled : base.qualityEnabled),
            targetQuality: normalizeQuality(raw.targetQuality, base.targetQuality) || 'tiny'
        };
    }

    function normalizeQualityState(raw, fallback = null) {
        const base = fallback || {
            originalQuality: null,
            targetQuality: null,
            observedQuality: null,
            ownedByTuneAudio: false,
            userOverrode: false
        };
        if (!raw || typeof raw !== 'object') return Object.assign({}, base);
        return {
            originalQuality: normalizeQuality(raw.originalQuality, base.originalQuality),
            targetQuality: normalizeQuality(raw.targetQuality, base.targetQuality),
            observedQuality: normalizeQuality(raw.observedQuality, base.observedQuality),
            ownedByTuneAudio: typeof raw.ownedByTuneAudio === 'boolean' ? raw.ownedByTuneAudio : base.ownedByTuneAudio,
            userOverrode: typeof raw.userOverrode === 'boolean' ? raw.userOverrode : base.userOverrode
        };
    }

    // Pure quality ownership & restoration decision engine.
    // Never invents a hardcoded original quality; never overwrites a user override.
    function evaluateQualityTransition(session, nextEffectiveEnabled, nextPrefs) {
        const qs = normalizeQualityState(session && session.qualityState);
        if (!session || session.platform === 'youtube-music') {
            return { action: 'none', nextQualityState: qs };
        }
        const wantsQuality = Boolean(nextEffectiveEnabled) && Boolean(nextPrefs && nextPrefs.qualityEnabled);
        if (wantsQuality) {
            if (qs.userOverrode) {
                return { action: 'none', reason: 'user_overrode', nextQualityState: qs };
            }
            const target = normalizeQuality(nextPrefs.targetQuality, 'tiny') || 'tiny';
            const capturedOriginal = qs.originalQuality || qs.observedQuality || null;
            if (qs.ownedByTuneAudio && qs.targetQuality === target && qs.observedQuality === target) {
                return { action: 'none', reason: 'already_applied', nextQualityState: qs };
            }
            return {
                action: 'apply',
                targetQuality: target,
                nextQualityState: {
                    originalQuality: capturedOriginal,
                    targetQuality: target,
                    observedQuality: qs.observedQuality,
                    ownedByTuneAudio: true,
                    userOverrode: false
                }
            };
        }
        // Deactivating or turning off quality management: restore ONLY if TuneAudio owns the change
        if (!qs.ownedByTuneAudio || qs.userOverrode) {
            return { action: 'none', reason: qs.userOverrode ? 'user_overrode' : 'not_owned', nextQualityState: qs };
        }
        if (qs.originalQuality) {
            return {
                action: 'restore',
                restoreQuality: qs.originalQuality,
                nextQualityState: {
                    originalQuality: qs.originalQuality,
                    targetQuality: null,
                    observedQuality: qs.observedQuality,
                    ownedByTuneAudio: false,
                    userOverrode: false
                }
            };
        }
        return {
            action: 'restore_safe',
            restoreQuality: 'auto',
            reason: 'original_unknown',
            nextQualityState: {
                originalQuality: null,
                targetQuality: null,
                observedQuality: qs.observedQuality,
                ownedByTuneAudio: false,
                userOverrode: false
            }
        };
    }

    function clone(value) {
        return value === undefined ? undefined : JSON.parse(JSON.stringify(value));
    }

    function boundedStr(value, maxLen, fallback = '') {
        if (typeof value !== 'string') return fallback;
        const trimmed = value.trim();
        return trimmed ? trimmed.slice(0, maxLen) : fallback;
    }

    function clampNum(value, min, max, fallback) {
        const n = Number(value);
        if (!Number.isFinite(n)) return fallback;
        return Math.min(max, Math.max(min, n));
    }

    function buildSessionId(tabId, frameId = 0) {
        if (!Number.isSafeInteger(tabId) || tabId < 0) return null;
        const safeFrame = Number.isSafeInteger(frameId) && frameId >= 0 ? frameId : 0;
        return `tab:${tabId}:frame:${safeFrame}`;
    }

    function parseSessionId(sessionId) {
        if (typeof sessionId !== 'string') return null;
        const m = SESSION_ID_RE.exec(sessionId);
        if (!m) return null;
        return { tabId: Number(m[1]), frameId: Number(m[2]) };
    }

    function deriveStatus(input) {
        if (input && typeof input.status === 'string' && VALID_STATES.has(input.status)) {
            return input.status;
        }
        if (!input || input.unavailable === true) return LIFECYCLE_STATES.UNAVAILABLE;
        if (input.buffering === true) return LIFECYCLE_STATES.BUFFERING;
        if (input.paused === false) return LIFECYCLE_STATES.PLAYING;
        if (input.paused === true) return LIFECYCLE_STATES.PAUSED;
        if (input.videoId || input.title) return LIFECYCLE_STATES.READY;
        return LIFECYCLE_STATES.DISCOVERING;
    }

    function normalizeCapabilities(raw, fallback = null) {
        const base = fallback || {
            canPlayPause: true,
            canSeek: true,
            canSetVolume: true,
            canSetSpeed: true,
            canPrevious: false,
            canNext: false,
            canRepeat: true
        };
        if (!raw || typeof raw !== 'object') return Object.assign({}, base);
        return {
            canPlayPause: typeof raw.canPlayPause === 'boolean' ? raw.canPlayPause : base.canPlayPause,
            canSeek: typeof raw.canSeek === 'boolean' ? raw.canSeek : base.canSeek,
            canSetVolume: typeof raw.canSetVolume === 'boolean' ? raw.canSetVolume : base.canSetVolume,
            canSetSpeed: typeof raw.canSetSpeed === 'boolean' ? raw.canSetSpeed : base.canSetSpeed,
            canPrevious: typeof raw.canPrevious === 'boolean' ? raw.canPrevious : base.canPrevious,
            canNext: typeof raw.canNext === 'boolean' ? raw.canNext : base.canNext,
            canRepeat: typeof raw.canRepeat === 'boolean' ? raw.canRepeat : base.canRepeat
        };
    }

    function createSession(input, nowFn = Date.now) {
        if (!input || typeof input !== 'object') return null;
        const tabId = Number(input.tabId);
        const frameId = Number.isSafeInteger(Number(input.frameId)) && Number(input.frameId) >= 0 ? Number(input.frameId) : 0;
        const sessionId = buildSessionId(tabId, frameId);
        if (!sessionId) return null;

        const platform = VALID_PLATFORMS.has(input.platform) ? input.platform : 'unknown';
        const videoId = typeof input.videoId === 'string' && VIDEO_ID_RE.test(input.videoId) ? input.videoId : null;
        const origin = platform === 'youtube-music' ? 'https://music.youtube.com' : 'https://www.youtube.com';
        const url = boundedStr(input.url, 1024, videoId ? `${origin}/watch?v=${videoId}` : '');
        const duration = clampNum(input.duration, 0, 86400 * 7, 0);
        const currentTime = clampNum(input.currentTime, 0, duration > 0 ? duration : 86400 * 7, 0);
        const updatedAt = Number.isFinite(Number(input.updatedAt)) && Number(input.updatedAt) > 0
            ? Number(input.updatedAt)
            : nowFn();
        const sequence = Number.isSafeInteger(Number(input.sequence)) && Number(input.sequence) >= 0
            ? Number(input.sequence)
            : 0;

        const enabled = typeof input.enabled === 'boolean' ? input.enabled : true;
        const globalEnabled = typeof input.globalEnabled === 'boolean' ? input.globalEnabled : true;
        const preferences = normalizePreferences(input.preferences, platform);
        const qualityState = normalizeQualityState(
            Object.assign({}, input.qualityState || {}, input.observedQuality ? { observedQuality: input.observedQuality } : {})
        );

        return {
            sessionId,
            tabId,
            frameId,
            documentId: typeof input.documentId === 'string' && input.documentId ? input.documentId.slice(0, 128) : null,
            playerId: boundedStr(input.playerId, 128, null),
            platform,
            status: deriveStatus(input),
            enabled,
            globalEnabled,
            effectiveEnabled: computeEffectiveEnabled(globalEnabled, enabled),
            preferences,
            qualityState,
            videoId,
            url,
            title: boundedStr(input.title, 512, platform === 'youtube-music' ? 'YouTube Music' : 'YouTube Video'),
            channel: boundedStr(input.channel, 512, platform === 'youtube-music' ? 'YouTube Music' : 'YouTube'),
            thumbnail: boundedStr(input.thumbnail, 1024, videoId ? `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg` : ''),
            currentTime,
            duration,
            paused: typeof input.paused === 'boolean' ? input.paused : true,
            buffering: Boolean(input.buffering),
            volume: clampNum(input.volume, 0, 1, 1),
            muted: Boolean(input.muted),
            playbackSpeed: clampNum(input.playbackSpeed, 0.25, 4, 1),
            repeatMode: input.repeatMode === 'one' ? 'one' : 'off',
            audioMode: Boolean(input.audioMode),
            capabilities: normalizeCapabilities(input.capabilities),
            sequence,
            updatedAt
        };
    }

    function mergeSessionUpdate(existing, patch, senderTabId, nowFn = Date.now) {
        if (!existing || !patch || typeof patch !== 'object') {
            return { ok: false, error: 'INVALID_UPDATE' };
        }
        if (senderTabId !== null && senderTabId !== undefined && Number(senderTabId) !== existing.tabId) {
            return { ok: false, error: 'FORBIDDEN_TARGET' };
        }
        if (patch.tabId !== undefined && Number(patch.tabId) !== existing.tabId) {
            return { ok: false, error: 'FORBIDDEN_TARGET' };
        }

        const hasSeq = Number.isSafeInteger(Number(patch.sequence)) && Number(patch.sequence) > 0;
        const incomingSeq = hasSeq ? Number(patch.sequence) : existing.sequence;
        if (hasSeq && existing.sequence > 0 && incomingSeq < existing.sequence) {
            return { ok: false, error: 'STALE_UPDATE' };
        }

        const incomingAt = Number.isFinite(Number(patch.updatedAt)) && Number(patch.updatedAt) > 0
            ? Number(patch.updatedAt)
            : nowFn();
        if (!hasSeq && incomingAt < existing.updatedAt) {
            return { ok: false, error: 'STALE_UPDATE' };
        }

        const mergedInput = Object.assign({}, existing, patch, {
            tabId: existing.tabId,
            frameId: existing.frameId,
            enabled: typeof patch.enabled === 'boolean' ? patch.enabled : existing.enabled,
            globalEnabled: typeof patch.globalEnabled === 'boolean' ? patch.globalEnabled : existing.globalEnabled,
            preferences: normalizePreferences(patch.preferences, patch.platform || existing.platform, existing.preferences),
            qualityState: normalizeQualityState(
                Object.assign({}, patch.qualityState || {}, patch.observedQuality ? { observedQuality: patch.observedQuality } : {}),
                existing.qualityState
            ),
            capabilities: normalizeCapabilities(patch.capabilities, existing.capabilities),
            sequence: Math.max(existing.sequence, incomingSeq),
            updatedAt: Math.max(existing.updatedAt, incomingAt)
        });
        // Re-derive status from live playback flags unless explicitly provided in patch
        if (!patch.status) delete mergedInput.status;

        const next = createSession(mergedInput, nowFn);
        if (!next) return { ok: false, error: 'INVALID_UPDATE' };
        return { ok: true, session: next };
    }

    function validateCommand(request) {
        if (!request || typeof request !== 'object') return { ok: false, error: 'INVALID_COMMAND' };
        const parsed = parseSessionId(request.sessionId);
        if (!parsed) return { ok: false, error: 'INVALID_SESSION_ID' };
        if (typeof request.command !== 'string' || !VALID_COMMANDS.has(request.command)) {
            return { ok: false, error: 'INVALID_COMMAND' };
        }
        const payload = request.payload && typeof request.payload === 'object' ? clone(request.payload) : {};

        if (request.command === 'seek') {
            const time = Number(payload.time);
            if (!Number.isFinite(time) || time < 0) return { ok: false, error: 'INVALID_PAYLOAD' };
            payload.time = time;
        } else if (request.command === 'seekBy') {
            const offset = Number(payload.offset);
            if (!Number.isFinite(offset) || Math.abs(offset) > 3600) return { ok: false, error: 'INVALID_PAYLOAD' };
            payload.offset = offset;
        } else if (request.command === 'setVolume') {
            const volume = Number(payload.volume);
            if (!Number.isFinite(volume) || volume < 0 || volume > 1) return { ok: false, error: 'INVALID_PAYLOAD' };
            payload.volume = volume;
        } else if (request.command === 'setPlaybackSpeed') {
            const speed = Number(payload.speed);
            if (!Number.isFinite(speed) || speed < 0.25 || speed > 4) return { ok: false, error: 'INVALID_PAYLOAD' };
            payload.speed = speed;
        } else if (request.command === 'setRepeatMode') {
            if (payload.mode !== 'one' && payload.mode !== 'off') return { ok: false, error: 'INVALID_PAYLOAD' };
        }

        return {
            ok: true,
            sessionId: request.sessionId,
            tabId: parsed.tabId,
            frameId: parsed.frameId,
            command: request.command,
            payload
        };
    }

    global.TuneAudioSessionModel = Object.freeze({
        LIFECYCLE_STATES,
        VALID_QUALITIES: Object.freeze(Array.from(VALID_QUALITIES)),
        VALID_COMMANDS: Object.freeze(Array.from(VALID_COMMANDS)),
        computeEffectiveEnabled,
        normalizePreferences,
        normalizeQualityState,
        evaluateQualityTransition,
        buildSessionId,
        parseSessionId,
        createSession,
        mergeSessionUpdate,
        validateCommand,
        normalizeCapabilities,
        clone
    });
})(globalThis);
