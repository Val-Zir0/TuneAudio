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

// TuneAudio Float Menu — Session Context, Playback Adapter, and Global Audio Profile Bridge.
// Reuses TuneAudioController, TuneAudioPlayback, and TuneAudioStore without duplicating
// playback, session, or Audio Profile business logic.
(function initTuneAudioFloatContext(global) {
    'use strict';

    if (global.TuneAudioFloatContext) return;

    const SUPPORTED_URL_RE = /^https:\/\/(?:www\.youtube\.com\/(?:watch(?:[?#]|$)|live\/|playlist(?:[?#]|$))|music\.youtube\.com\/)/;
    const VALID_SPEEDS = Object.freeze([0.25, 0.5, 0.75, 1, 1.25, 1.5, 1.75, 2]);
    const AUDIO_PRESETS = Object.freeze({
        neutral: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
        Rock: [5, 4, 2, 0, -1, 0, 2, 4, 5, 5],
        Pop: [-1, 1, 3, 4, 2, 0, -1, 1, 3, 4],
        Jazz: [4, 3, 1, 2, -1, -1, 0, 2, 3, 4],
        Classical: [4, 3, 2, 1, -1, -1, 0, 2, 3, 4],
        Speech: [-6, -4, -2, 0, 3, 5, 4, 2, 0, -2]
    });

    function isSupportedUrl(url) {
        return typeof url === 'string' && SUPPORTED_URL_RE.test(url);
    }

    function detectPlatform(url) {
        if (typeof url !== 'string') return 'unknown';
        if (url.startsWith('https://music.youtube.com/')) return 'youtube-music';
        if (url.startsWith('https://www.youtube.com/')) return 'youtube';
        return 'unknown';
    }

    function formatTime(seconds) {
        if (!Number.isFinite(seconds) || seconds < 0) return '--:--';
        const total = Math.floor(seconds);
        const h = Math.floor(total / 3600);
        const m = Math.floor((total % 3600) / 60);
        const s = total % 60;
        if (h > 0) return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
        return `${m}:${String(s).padStart(2, '0')}`;
    }

    function readSeekableBounds(video) {
        if (!video) return null;
        try {
            if (video.seekable && typeof video.seekable.length === 'number' && video.seekable.length > 0) {
                const start = Number(video.seekable.start(0));
                const end = Number(video.seekable.end(video.seekable.length - 1));
                if (Number.isFinite(start) && Number.isFinite(end) && end >= start) {
                    return { start, end };
                }
            }
        } catch (e) { /* seekable may throw if media unloaded */ }
        const dur = Number(video.duration);
        if (Number.isFinite(dur) && dur > 0) return { start: 0, end: dur };
        return null;
    }

    function defaultRuntimeSend(message) {
        return new Promise((resolve) => {
            if (!global.chrome || !chrome.runtime || !chrome.runtime.id || typeof chrome.runtime.sendMessage !== 'function') {
                resolve({ ok: false, error: 'CONTEXT_GONE' });
                return;
            }
            try {
                chrome.runtime.sendMessage(message, (res) => {
                    if (chrome.runtime.lastError) {
                        resolve({ ok: false, error: 'RUNTIME_ERROR' });
                        return;
                    }
                    resolve(res || { ok: false, error: 'EMPTY_RESPONSE' });
                });
            } catch (e) {
                resolve({ ok: false, error: 'RUNTIME_ERROR' });
            }
        });
    }

    function createContext(deps = {}) {
        const controller = deps.controller || global.TuneAudioController || null;
        const playback = deps.playback || global.TuneAudioPlayback || null;
        const core = deps.core || global.TuneAudioCore || null;
        const runtimeSend = deps.runtimeSend || defaultRuntimeSend;
        const getHref = deps.getHref || (() => (global.location && global.location.href) || '');
        const isTopFrame = deps.isTopFrame || (() => {
            try { return global.window ? global.window === global.window.top : true; } catch (e) { return false; }
        });

        let globalProfileState = {
            revision: 0,
            value: core ? core.defaultAudioProfile() : {
                enabled: false, bypass: false, preset: 'neutral',
                bandsDb: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
                eqEnabled: false, bassEnabled: false, bassDb: 0,
                boostEnabled: false, boost: 1, mono: false, normalization: false
            }
        };
        let globalEnabled = true;
        let profileSaveInFlight = false;
        let profileQueuedPatch = null;
        let sessionToggleSeq = 0;

        function resolveVideo() {
            if (!isTopFrame()) return null;
            if (!isSupportedUrl(getHref())) return null;
            if (!controller || typeof controller.getVideo !== 'function') return null;
            const video = controller.getVideo();
            if (!video || typeof video.play !== 'function') return null;
            if (video.isConnected === false) return null;
            return video;
        }

        function getSessionIdentity() {
            const targetState = playback && typeof playback.getTargetState === 'function'
                ? playback.getTargetState()
                : null;
            const state = controller && typeof controller.getState === 'function' ? controller.getState() : null;
            const href = getHref();
            return {
                supported: isTopFrame() && isSupportedUrl(href),
                controllerId: targetState ? targetState.controllerId : null,
                videoGeneration: targetState && Number.isInteger(targetState.videoGeneration) ? targetState.videoGeneration : 0,
                platform: (state && state.platform) || detectPlatform(href),
                videoId: (state && state.videoId) || (targetState && targetState.metadata && targetState.metadata.videoId) || null
            };
        }

        function getSessionSnapshot() {
            const href = getHref();
            const identity = getSessionIdentity();
            if (!identity.supported) {
                return {
                    status: 'unsupported',
                    available: false,
                    platform: 'unknown',
                    title: '',
                    channel: '',
                    videoId: null,
                    currentTime: 0,
                    duration: null,
                    isLive: false,
                    canSeek: false,
                    seekable: null,
                    paused: true,
                    playbackSpeed: 1,
                    sessionAudioMode: false,
                    globalEnabled,
                    videoGeneration: identity.videoGeneration,
                    controllerId: identity.controllerId
                };
            }

            const video = resolveVideo();
            const state = controller && typeof controller.getState === 'function' ? controller.getState() : null;
            if (!video) {
                return {
                    status: 'unavailable',
                    available: false,
                    platform: identity.platform,
                    title: (state && state.title) || '',
                    channel: (state && state.channel) || '',
                    videoId: identity.videoId,
                    currentTime: 0,
                    duration: null,
                    isLive: false,
                    canSeek: false,
                    seekable: null,
                    paused: true,
                    playbackSpeed: 1,
                    sessionAudioMode: Boolean(controller && typeof controller.isAudioMode === 'function' && controller.isAudioMode()),
                    globalEnabled,
                    videoGeneration: identity.videoGeneration,
                    controllerId: identity.controllerId
                };
            }

            const rawDuration = Number(video.duration);
            const isLive = rawDuration === Infinity;
            const finiteDuration = Number.isFinite(rawDuration) && rawDuration > 0 ? rawDuration : null;
            const rawTime = Number(video.currentTime);
            const safeTime = Number.isFinite(rawTime) && rawTime >= 0 ? rawTime : 0;
            const seekable = readSeekableBounds(video);
            const readyState = Number(video.readyState) || 0;
            const paused = Boolean(video.paused);
            const loading = readyState < 2 && !paused;
            const status = loading ? 'loading' : (paused ? 'paused' : 'playing');
            const rawSpeed = Number(video.playbackRate);
            const playbackSpeed = Number.isFinite(rawSpeed) && rawSpeed > 0 ? rawSpeed : 1;

            return {
                status,
                available: true,
                platform: identity.platform,
                title: (state && state.title) || '',
                channel: (state && state.channel) || '',
                videoId: identity.videoId,
                currentTime: safeTime,
                duration: finiteDuration,
                isLive,
                canSeek: Boolean(!isLive && seekable && seekable.end > seekable.start),
                seekable,
                paused,
                playbackSpeed,
                sessionAudioMode: Boolean(controller && typeof controller.isAudioMode === 'function' && controller.isAudioMode()),
                globalEnabled,
                videoGeneration: identity.videoGeneration,
                controllerId: identity.controllerId
            };
        }

        // ===== Batch 2: Session-Specific Video Playback Controls =====

        function ensureTargetVideo(expectedGeneration = null) {
            const identity = getSessionIdentity();
            if (!identity.supported) return { ok: false, error: 'UNSUPPORTED_PAGE' };
            if (expectedGeneration !== null && identity.videoGeneration !== expectedGeneration) {
                return { ok: false, error: 'STALE_SESSION' };
            }
            const video = resolveVideo();
            if (!video) return { ok: false, error: 'SESSION_UNAVAILABLE' };
            return { ok: true, video, identity };
        }

        async function play(expectedGeneration = null) {
            const check = ensureTargetVideo(expectedGeneration);
            if (!check.ok) return check;
            try {
                const res = check.video.play();
                if (res && typeof res.then === 'function') await res;
                return { ok: true, paused: Boolean(check.video.paused) };
            } catch (e) {
                return { ok: false, error: 'PLAY_FAILED' };
            }
        }

        function pause(expectedGeneration = null) {
            const check = ensureTargetVideo(expectedGeneration);
            if (!check.ok) return check;
            try {
                check.video.pause();
                return { ok: true, paused: Boolean(check.video.paused) };
            } catch (e) {
                return { ok: false, error: 'PAUSE_FAILED' };
            }
        }

        async function togglePlayback(expectedGeneration = null) {
            const check = ensureTargetVideo(expectedGeneration);
            if (!check.ok) return check;
            return check.video.paused ? play(expectedGeneration) : pause(expectedGeneration);
        }

        function seekTo(targetSeconds, expectedGeneration = null) {
            const check = ensureTargetVideo(expectedGeneration);
            if (!check.ok) return check;
            const numeric = Number(targetSeconds);
            if (!Number.isFinite(numeric)) return { ok: false, error: 'INVALID_TIME' };
            const rawDuration = Number(check.video.duration);
            if (rawDuration === Infinity) return { ok: false, error: 'LIVE_STREAM_UNSEEKABLE' };
            const bounds = readSeekableBounds(check.video);
            if (!bounds) return { ok: false, error: 'METADATA_NOT_LOADED' };
            const clamped = Math.min(bounds.end, Math.max(bounds.start, numeric));
            check.video.currentTime = clamped;
            return { ok: true, currentTime: clamped };
        }

        function seekBy(deltaSeconds, expectedGeneration = null) {
            const check = ensureTargetVideo(expectedGeneration);
            if (!check.ok) return check;
            const delta = Number(deltaSeconds);
            if (!Number.isFinite(delta)) return { ok: false, error: 'INVALID_DELTA' };
            const cur = Number(check.video.currentTime);
            const base = Number.isFinite(cur) && cur >= 0 ? cur : 0;
            return seekTo(base + delta, expectedGeneration);
        }

        function setPlaybackSpeed(speed, expectedGeneration = null) {
            const check = ensureTargetVideo(expectedGeneration);
            if (!check.ok) return check;
            const value = Number(speed);
            if (!Number.isFinite(value) || value < 0.25 || value > 2) return { ok: false, error: 'INVALID_SPEED' };
            if (controller && typeof controller.setSpeed === 'function') {
                const ok = controller.setSpeed(value, 'manual');
                return ok ? { ok: true, speed: value } : { ok: false, error: 'SPEED_REJECTED' };
            }
            check.video.playbackRate = value;
            return { ok: true, speed: value };
        }

        // ===== Batch 1/E: Per-Session TuneAudio Activation =====

        async function setSessionActivation(enabled) {
            const identity = getSessionIdentity();
            if (!identity.supported) return { ok: false, error: 'UNSUPPORTED_PAGE' };
            const seq = ++sessionToggleSeq;
            const res = await runtimeSend({
                action: 'taFloatSessionToggle',
                enabled: Boolean(enabled),
                controllerId: identity.controllerId,
                videoGeneration: identity.videoGeneration
            });
            if (seq !== sessionToggleSeq) return { ok: false, error: 'STALE_RESPONSE' };
            if (!res || !res.ok) return { ok: false, error: (res && res.error) || 'TOGGLE_FAILED' };
            if (typeof res.globalEnabled === 'boolean') globalEnabled = res.globalEnabled;
            return { ok: true, session: res.session || null, globalEnabled };
        }

        // ===== Batch 3: Global Audio Profile Controls (Strictly Global) =====

        function getGlobalAudioProfile() {
            return {
                revision: globalProfileState.revision,
                value: Object.assign({}, globalProfileState.value, {
                    bandsDb: Array.isArray(globalProfileState.value.bandsDb)
                        ? globalProfileState.value.bandsDb.slice()
                        : [0, 0, 0, 0, 0, 0, 0, 0, 0, 0]
                }),
                globalEnabled
            };
        }

        function getAudioEngineStatus() {
            if (playback && typeof playback.getAudioEngineStatus === 'function') {
                return playback.getAudioEngineStatus();
            }
            return { status: 'unsupported', reason: 'playback_unavailable', contextState: 'uninitialized', attached: false };
        }

        async function fetchGlobalAudioProfile() {
            const res = await runtimeSend({ action: 'taFloatAudioProfile', subAction: 'get' });
            if (!res || !res.ok || !res.audioProfile) {
                return { ok: false, error: (res && res.error) || 'FETCH_FAILED' };
            }
            const validated = core && typeof core.validateAudioProfile === 'function'
                ? (core.validateAudioProfile(res.audioProfile.value) || core.defaultAudioProfile())
                : res.audioProfile.value;
            globalProfileState = {
                revision: Number.isSafeInteger(res.audioProfile.revision) ? res.audioProfile.revision : 0,
                value: validated
            };
            if (typeof res.globalEnabled === 'boolean') globalEnabled = res.globalEnabled;
            return { ok: true, audioProfile: getGlobalAudioProfile(), globalEnabled };
        }

        function mergeProfilePatch(base, patch) {
            const next = Object.assign({}, base, patch);
            if (patch && typeof patch.preset === 'string' && AUDIO_PRESETS[patch.preset]) {
                next.bandsDb = AUDIO_PRESETS[patch.preset].slice();
                next.eqEnabled = patch.preset !== 'neutral';
            }
            return next;
        }

        async function drainGlobalProfileQueue() {
            if (profileSaveInFlight) return { ok: true, queued: true };
            profileSaveInFlight = true;
            let lastResult = { ok: true };
            try {
                while (profileQueuedPatch) {
                    const patch = profileQueuedPatch;
                    profileQueuedPatch = null;
                    const candidate = mergeProfilePatch(globalProfileState.value, patch);
                    const payload = core && typeof core.validateAudioProfile === 'function'
                        ? core.validateAudioProfile(candidate)
                        : candidate;
                    if (!payload) {
                        lastResult = { ok: false, error: 'INVALID_PROFILE' };
                        continue;
                    }
                    let res = await runtimeSend({
                        action: 'taFloatAudioProfile',
                        subAction: 'set',
                        payload,
                        expectedRevision: globalProfileState.revision
                    });
                    if (res && !res.ok && res.error && res.error.code === 'STALE_REVISION') {
                        const freshRev = Number.isSafeInteger(res.error.currentRevision)
                            ? res.error.currentRevision
                            : (await fetchGlobalAudioProfile()).ok ? globalProfileState.revision : null;
                        if (freshRev !== null) {
                            const latestPayload = profileQueuedPatch
                                ? mergeProfilePatch(payload, profileQueuedPatch)
                                : payload;
                            profileQueuedPatch = null;
                            res = await runtimeSend({
                                action: 'taFloatAudioProfile',
                                subAction: 'set',
                                payload: latestPayload,
                                expectedRevision: freshRev
                            });
                            if (res && res.ok) {
                                globalProfileState = { revision: res.revision, value: latestPayload };
                                lastResult = { ok: true, audioProfile: getGlobalAudioProfile() };
                                continue;
                            }
                        }
                    }
                    if (res && res.ok) {
                        globalProfileState = {
                            revision: Number.isSafeInteger(res.revision) ? res.revision : globalProfileState.revision + 1,
                            value: payload
                        };
                        lastResult = { ok: true, audioProfile: getGlobalAudioProfile() };
                    } else {
                        lastResult = { ok: false, error: (res && res.error) || 'SAVE_FAILED' };
                    }
                }
            } finally {
                profileSaveInFlight = false;
            }
            return lastResult;
        }

        async function updateGlobalAudioProfile(patch) {
            if (!patch || typeof patch !== 'object') return { ok: false, error: 'INVALID_PATCH' };
            profileQueuedPatch = Object.assign({}, profileQueuedPatch || {}, patch);
            // Trigger trusted gesture attachment when user clicks inside page Float Menu!
            if (playback && typeof playback.attachAudioFromGesture === 'function' && patch.enabled !== false) {
                try { playback.attachAudioFromGesture(); } catch (e) { /* safe */ }
            }
            return drainGlobalProfileQueue();
        }

        async function openAudioProfileSettings() {
            const res = await runtimeSend({ action: 'taFloatAudioProfile', subAction: 'openSettings' });
            return res && res.ok ? { ok: true } : { ok: false, error: (res && res.error) || 'POPUP_UNAVAILABLE' };
        }

        return Object.freeze({
            resolveVideo,
            getSessionIdentity,
            getSessionSnapshot,
            play,
            pause,
            togglePlayback,
            seekTo,
            seekBy,
            setPlaybackSpeed,
            setSessionActivation,
            getGlobalAudioProfile,
            getAudioEngineStatus,
            fetchGlobalAudioProfile,
            updateGlobalAudioProfile,
            openAudioProfileSettings
        });
    }

    global.TuneAudioFloatContext = Object.freeze({
        SUPPORTED_URL_RE,
        VALID_SPEEDS,
        AUDIO_PRESETS,
        isSupportedUrl,
        detectPlatform,
        formatTime,
        readSeekableBounds,
        createContext
    });
})(globalThis);
