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

// Authoritative background session registry & command dispatcher for TuneAudio 2.0.
// Manages independent YouTube and YouTube Music playback sessions in memory
// without writing high-frequency playback positions to chrome.storage.
(function initTuneAudioSessionRegistry(global) {
    'use strict';

    if (global.TuneAudioSessionRegistry) return;

    const Model = global.TuneAudioSessionModel;
    if (!Model) throw new Error('TuneAudioSessionModel must load before TuneAudioSessionRegistry');

    const DEFAULT_STALE_TTL_MS = 10 * 60 * 1000;
    const SESSION_PREFS_KEY = 'taSessionPrefs';
    const YT_ELIGIBLE_RE = /^https:\/\/(?:www\.youtube\.com\/(?:watch|live\/|playlist)|music\.youtube\.com\/)/;
    const INTERVENTION_COMMANDS = new Set([
        'togglePlayback', 'play', 'pause', 'seek', 'seekBy',
        'setVolume', 'setPlaybackSpeed', 'setRepeatMode', 'previousTrack', 'nextTrack'
    ]);

    function detectPlatformFromUrl(url) {
        if (typeof url !== 'string') return 'unknown';
        if (url.startsWith('https://music.youtube.com/')) return 'youtube-music';
        if (url.startsWith('https://www.youtube.com/')) return 'youtube';
        return 'unknown';
    }

    function createRegistry(options = {}) {
        const now = options.now || Date.now;
        const staleTtlMs = Number.isFinite(options.staleTtlMs) && options.staleTtlMs > 0
            ? options.staleTtlMs
            : DEFAULT_STALE_TTL_MS;
        const sendToTab = options.sendToTab || (async () => ({ ok: false, error: 'NO_TRANSPORT' }));
        const focusTab = options.focusTab || (async () => false);
        const queryTabs = options.queryTabs || (async () => []);
        const onChange = options.onChange || (() => {});
        const onDeactivateSession = options.onDeactivateSession || (async () => {});
        const prefsStorage = options.prefsStorage || null;

        let globalEnabled = typeof options.initialGlobalEnabled === 'boolean' ? options.initialGlobalEnabled : true;
        const sessions = new Map();
        const sessionPrefs = new Map(); // tabId -> { enabled, preferences }

        async function loadPersistedPrefs() {
            if (!prefsStorage || typeof prefsStorage.get !== 'function') return;
            try {
                const stored = await prefsStorage.get([SESSION_PREFS_KEY]);
                const raw = stored && stored[SESSION_PREFS_KEY];
                if (raw && typeof raw === 'object') {
                    Object.entries(raw).forEach(([tabKey, pref]) => {
                        const tid = Number(tabKey);
                        if (Number.isSafeInteger(tid) && pref && typeof pref === 'object') {
                            sessionPrefs.set(tid, {
                                enabled: typeof pref.enabled === 'boolean' ? pref.enabled : true,
                                preferences: pref.preferences && typeof pref.preferences === 'object' ? Model.clone(pref.preferences) : null
                            });
                        }
                    });
                }
            } catch (e) { /* storage unavailable */ }
        }

        async function savePersistedPrefs() {
            if (!prefsStorage || typeof prefsStorage.set !== 'function') return;
            const obj = {};
            for (const [tid, pref] of sessionPrefs.entries()) {
                obj[String(tid)] = Model.clone(pref);
            }
            try { await prefsStorage.set({ [SESSION_PREFS_KEY]: obj }); } catch (e) { /* ignore */ }
        }

        function sortSessions(list) {
            return list.sort((a, b) => {
                const aPlaying = a.status === Model.LIFECYCLE_STATES.PLAYING ? 0 : 1;
                const bPlaying = b.status === Model.LIFECYCLE_STATES.PLAYING ? 0 : 1;
                if (aPlaying !== bPlaying) return aPlaying - bPlaying;
                if (a.tabId !== b.tabId) return a.tabId - b.tabId;
                return a.frameId - b.frameId;
            });
        }

        function emitChange(reason, sessionId = null) {
            try {
                onChange({ reason, sessionId, globalEnabled, sessions: getAll() });
            } catch (e) { /* listener errors must not break registry */ }
        }

        function register(input, sender = null) {
            const senderTabId = sender && sender.tab && Number.isSafeInteger(sender.tab.id) ? sender.tab.id : null;
            const senderFrameId = sender && Number.isSafeInteger(sender.frameId) ? sender.frameId : null;
            const tabId = senderTabId !== null ? senderTabId : Number(input && input.tabId);
            const frameId = senderFrameId !== null ? senderFrameId : (Number.isSafeInteger(Number(input && input.frameId)) ? Number(input.frameId) : 0);

            if (senderTabId !== null && input && input.tabId !== undefined && Number(input.tabId) !== senderTabId) {
                return { ok: false, error: 'FORBIDDEN_TARGET' };
            }

            // Reject subframe registrations (e.g., hidden youtube.com/embed iframes inside
            // YouTube Music) so each real YouTube/YTM tab maps to a single authoritative session.
            if (frameId !== 0) {
                return { ok: false, error: 'SUBFRAME_IGNORED' };
            }

            const senderTabUrl = sender && sender.tab && typeof sender.tab.url === 'string' ? sender.tab.url : '';
            const tabPlatform = senderTabUrl ? detectPlatformFromUrl(senderTabUrl) : 'unknown';
            if (senderTabUrl && !YT_ELIGIBLE_RE.test(senderTabUrl)) {
                return { ok: false, error: 'INELIGIBLE_TAB' };
            }
            const authoritativePlatform = tabPlatform !== 'unknown'
                ? tabPlatform
                : (input && input.platform);

            const sessionId = Model.buildSessionId(tabId, 0);
            if (!sessionId) return { ok: false, error: 'INVALID_SESSION_ID' };

            const existing = sessions.get(sessionId);
            const savedPref = sessionPrefs.get(tabId);
            if (existing) {
                const enriched = Object.assign({}, input, {
                    platform: authoritativePlatform || existing.platform,
                    enabled: existing.enabled,
                    globalEnabled,
                    preferences: existing.preferences
                });
                const merged = Model.mergeSessionUpdate(existing, enriched, senderTabId, now);
                if (!merged.ok) return merged;
                sessions.set(sessionId, merged.session);
                emitChange('updated', sessionId);
                return { ok: true, duplicate: true, session: Model.clone(merged.session) };
            }

            const created = Model.createSession(
                Object.assign({}, input, {
                    tabId,
                    frameId: 0,
                    platform: authoritativePlatform,
                    globalEnabled,
                    enabled: savedPref ? savedPref.enabled : (typeof input.enabled === 'boolean' ? input.enabled : true),
                    preferences: (savedPref && savedPref.preferences) || (input && input.preferences) || undefined,
                    documentId: (sender && sender.documentId) || (input && input.documentId) || null
                }),
                now
            );
            if (!created) return { ok: false, error: 'INVALID_SESSION' };
            sessions.set(sessionId, created);
            emitChange('registered', sessionId);
            return { ok: true, duplicate: false, session: Model.clone(created) };
        }

        function update(sessionId, patch, sender = null) {
            const existing = sessions.get(sessionId);
            if (!existing) return { ok: false, error: 'SESSION_NOT_FOUND' };
            const senderTabId = sender && sender.tab && Number.isSafeInteger(sender.tab.id) ? sender.tab.id : null;
            const merged = Model.mergeSessionUpdate(existing, patch, senderTabId, now);
            if (!merged.ok) return merged;
            sessions.set(sessionId, merged.session);
            emitChange('updated', sessionId);
            return { ok: true, session: Model.clone(merged.session) };
        }

        function get(sessionId) {
            const found = sessions.get(sessionId);
            return found ? Model.clone(found) : null;
        }

        function getAll() {
            return sortSessions(Array.from(sessions.values()).map((s) => Model.clone(s)));
        }

        function remove(sessionId) {
            if (!sessions.has(sessionId)) return false;
            sessions.delete(sessionId);
            emitChange('removed', sessionId);
            return true;
        }

        function removeByTab(tabId) {
            if (!Number.isSafeInteger(tabId)) return 0;
            let removed = 0;
            for (const [id, session] of sessions.entries()) {
                if (session.tabId === tabId) {
                    sessions.delete(id);
                    removed++;
                }
            }
            if (sessionPrefs.delete(tabId)) {
                savePersistedPrefs();
            }
            if (removed > 0) emitChange('tabRemoved', null);
            return removed;
        }

        async function applyActivationToSession(session, prevEffectiveEnabled) {
            const nextEffective = Model.computeEffectiveEnabled(globalEnabled, session.enabled);
            const transition = Model.evaluateQualityTransition(session, nextEffective, session.preferences);
            const updated = Object.assign({}, session, {
                globalEnabled,
                effectiveEnabled: nextEffective,
                qualityState: transition.nextQualityState,
                updatedAt: now()
            });
            sessions.set(session.sessionId, updated);

            if (prevEffectiveEnabled && !nextEffective) {
                await onDeactivateSession(Model.clone(updated));
            }

            const target = { tabId: updated.tabId, frameId: updated.frameId, documentId: updated.documentId };
            await sendToTab(target, {
                action: 'taApplyEffectiveActivation',
                sessionId: updated.sessionId,
                effectiveEnabled: nextEffective,
                qualityAction: transition.action,
                targetQuality: transition.targetQuality || null,
                restoreQuality: transition.restoreQuality || null
            });
            return { session: Model.clone(updated), qualityTransition: transition };
        }

        async function setGlobalEnabled(nextGlobal) {
            const flag = Boolean(nextGlobal);
            globalEnabled = flag;
            const results = [];
            for (const session of Array.from(sessions.values())) {
                const prevEff = session.effectiveEnabled;
                results.push(await applyActivationToSession(session, prevEff));
            }
            emitChange('globalActivationChanged', null);
            return { ok: true, globalEnabled, results };
        }

        async function setSessionEnabled(sessionId, nextEnabled, fallbackSender = null) {
            let existing = sessions.get(sessionId);
            if (!existing && fallbackSender && fallbackSender.tab && Number.isSafeInteger(fallbackSender.tab.id)) {
                const reg = register({ url: fallbackSender.tab.url || '' }, fallbackSender);
                if (reg && reg.ok) existing = sessions.get(sessionId);
            }
            if (!existing) return { ok: false, error: 'SESSION_NOT_FOUND' };
            const flag = Boolean(nextEnabled);
            const prevEff = existing.effectiveEnabled;
            const patched = Object.assign({}, existing, { enabled: flag });
            sessionPrefs.set(existing.tabId, { enabled: flag, preferences: Model.clone(existing.preferences) });
            await savePersistedPrefs();
            const applied = await applyActivationToSession(patched, prevEff);
            emitChange('sessionActivationChanged', sessionId);
            return { ok: true, session: applied.session, qualityTransition: applied.qualityTransition };
        }

        async function setSessionQuality(sessionId, patch = {}) {
            const existing = sessions.get(sessionId);
            if (!existing) return { ok: false, error: 'SESSION_NOT_FOUND' };
            if (existing.platform === 'youtube-music') {
                return { ok: false, error: 'UNSUPPORTED_COMMAND' };
            }
            const nextPrefs = Model.normalizePreferences(patch, existing.platform, existing.preferences);
            const nextQs = Object.assign({}, existing.qualityState, { userOverrode: false });
            const patched = Object.assign({}, existing, { preferences: nextPrefs, qualityState: nextQs });
            sessionPrefs.set(existing.tabId, { enabled: existing.enabled, preferences: Model.clone(nextPrefs) });
            await savePersistedPrefs();
            const applied = await applyActivationToSession(patched, existing.effectiveEnabled);
            emitChange('sessionQualityChanged', sessionId);
            return { ok: true, session: applied.session, qualityTransition: applied.qualityTransition };
        }

        function recordUserManualQuality(sessionId, observedQuality) {
            const existing = sessions.get(sessionId);
            if (!existing) return { ok: false, error: 'SESSION_NOT_FOUND' };
            const nextQs = Model.normalizeQualityState({
                observedQuality,
                ownedByTuneAudio: false,
                userOverrode: true
            }, existing.qualityState);
            const next = Object.assign({}, existing, { qualityState: nextQs, updatedAt: now() });
            sessions.set(sessionId, next);
            emitChange('manualQualityOverride', sessionId);
            return { ok: true, session: Model.clone(next) };
        }

        function markUnavailable(sessionId) {
            const existing = sessions.get(sessionId);
            if (!existing) return false;
            if (existing.status === Model.LIFECYCLE_STATES.UNAVAILABLE) return true;
            const next = Object.assign({}, existing, {
                status: Model.LIFECYCLE_STATES.UNAVAILABLE,
                paused: true,
                buffering: false,
                updatedAt: now()
            });
            sessions.set(sessionId, next);
            emitChange('unavailable', sessionId);
            return true;
        }

        function pruneStale() {
            const cutoff = now() - staleTtlMs;
            let pruned = 0;
            for (const [id, session] of sessions.entries()) {
                if (session.updatedAt < cutoff) {
                    sessions.delete(id);
                    pruned++;
                }
            }
            if (pruned > 0) emitChange('pruned', null);
            return pruned;
        }

        function buildTabAction(validated) {
            const { command, payload, sessionId } = validated;
            if (command === 'togglePlayback') return { action: 'togglePlayback', sessionId };
            if (command === 'play') return { action: 'play', sessionId };
            if (command === 'pause') return { action: 'pause', sessionId };
            if (command === 'seek') return { action: 'seek', time: payload.time, sessionId };
            if (command === 'seekBy') return { action: 'seekBy', offset: payload.offset, sessionId };
            if (command === 'setVolume') return { action: 'setVolume', volume: payload.volume, sessionId, sessionOnly: true };
            if (command === 'setPlaybackSpeed') return { action: 'setPlaybackSpeed', speed: payload.speed, sessionId, sessionOnly: true };
            if (command === 'setRepeatMode') return { action: 'setRepeatMode', mode: payload.mode, sessionId, sessionOnly: true };
            if (command === 'previousTrack') return { action: 'previousTrack', sessionId };
            if (command === 'nextTrack') return { action: 'nextTrack', sessionId };
            return null;
        }

        async function dispatchCommand(request) {
            const validated = Model.validateCommand(request);
            if (!validated.ok) return validated;

            const session = sessions.get(validated.sessionId);
            if (!session) return { ok: false, error: 'SESSION_NOT_FOUND' };

            if (validated.command === 'focusTab') {
                const focused = await focusTab(session.tabId);
                return focused ? { ok: true, sessionId: session.sessionId } : { ok: false, error: 'SESSION_UNAVAILABLE' };
            }
            if (validated.command === 'setSessionEnabled') {
                return setSessionEnabled(session.sessionId, Boolean(validated.payload.enabled));
            }
            if (validated.command === 'setSessionQuality') {
                return setSessionQuality(session.sessionId, validated.payload);
            }

            // Enforce authoritative EffectiveEnabled = GlobalEnabled AND SessionEnabled
            if (INTERVENTION_COMMANDS.has(validated.command) && !Model.computeEffectiveEnabled(globalEnabled, session.enabled)) {
                return { ok: false, error: 'SESSION_DISABLED' };
            }

            // Explicit capability enforcement
            const caps = session.capabilities || {};
            if (validated.command === 'previousTrack' && caps.canPrevious === false) {
                return { ok: false, error: 'UNSUPPORTED_COMMAND' };
            }
            if (validated.command === 'nextTrack' && caps.canNext === false) {
                return { ok: false, error: 'UNSUPPORTED_COMMAND' };
            }
            if (validated.command === 'seek' && caps.canSeek === false) {
                return { ok: false, error: 'UNSUPPORTED_COMMAND' };
            }

            const tabMessage = buildTabAction(validated);
            if (!tabMessage) return { ok: false, error: 'INVALID_COMMAND' };

            const target = { tabId: session.tabId, frameId: session.frameId, documentId: session.documentId };
            const res = await sendToTab(target, tabMessage);
            if (!res || res.ok === false) {
                if (res && res.disconnected) markUnavailable(session.sessionId);
                return { ok: false, error: (res && res.error) || 'SESSION_UNAVAILABLE' };
            }
            if (res.state && typeof res.state === 'object') {
                update(session.sessionId, res.state, { tab: { id: session.tabId }, frameId: session.frameId });
            }
            return { ok: true, sessionId: session.sessionId, data: res };
        }

        async function discoverTabs() {
            const tabs = await queryTabs();
            const eligible = (Array.isArray(tabs) ? tabs : []).filter((t) => t && Number.isSafeInteger(t.id) && YT_ELIGIBLE_RE.test(t.url || ''));
            const activeTabIds = new Set(eligible.map((t) => t.id));

            // Remove sessions for tabs that no longer exist or navigated away
            for (const [id, session] of sessions.entries()) {
                if (!activeTabIds.has(session.tabId)) {
                    sessions.delete(id);
                }
            }

            await Promise.all(eligible.map(async (tab) => {
                const sessionId = Model.buildSessionId(tab.id, 0);
                const res = await sendToTab({ tabId: tab.id, frameId: 0 }, { action: 'getPlaybackState', sessionId });
                if (res && res.ok !== false && res.state) {
                    register(
                        Object.assign({}, res.state, {
                            tabId: tab.id,
                            frameId: 0,
                            platform: res.state.platform || detectPlatformFromUrl(tab.url),
                            url: res.state.url || tab.url
                        }),
                        { tab: { id: tab.id }, frameId: 0 }
                    );
                } else if (res && res.disconnected && sessions.has(sessionId)) {
                    markUnavailable(sessionId);
                }
            }));

            pruneStale();
            emitChange('discovered', null);
            return getAll();
        }

        return Object.freeze({
            register,
            update,
            get,
            getAll,
            remove,
            removeByTab,
            markUnavailable,
            pruneStale,
            dispatchCommand,
            discoverTabs,
            setGlobalEnabled,
            getGlobalEnabled: () => globalEnabled,
            setSessionEnabled,
            setSessionQuality,
            recordUserManualQuality,
            loadPersistedPrefs,
            size: () => sessions.size
        });
    }

    global.TuneAudioSessionRegistry = Object.freeze({
        DEFAULT_STALE_TTL_MS,
        SESSION_PREFS_KEY,
        YT_ELIGIBLE_RE,
        detectPlatformFromUrl,
        createRegistry
    });
})(globalThis);
