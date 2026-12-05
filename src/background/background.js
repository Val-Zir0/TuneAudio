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

// Background service worker for TuneAudio
// Handles keyboard shortcuts and badge updates

// Chrome/Edge run this file as an MV3 service worker, where importScripts pulls
// in sibling classic scripts. Firefox runs it as an MV3 event page with scripts
// listed in order in background.scripts.
if (typeof importScripts === 'function') {
    importScripts('../core/core-schema.js', '../storage/storage-store.js', '../player/session-model.js', 'session-registry.js');
}

// Listening-tool messages use an independent, strict router. The background is
// the only durable writer; page and content contexts never receive storage
// authority. The notes manager is an extension page opened in its own tab, so
// it arrives with sender.tab set; it carries the popup's authority over bookmarks.
function resolveSenderRole(sender) {
    if (!sender || sender.id !== chrome.runtime.id) return null;
    const url = typeof sender.url === 'string' ? sender.url : '';
    if (url.split(/[?#]/)[0] === chrome.runtime.getURL('pages/bookmarks.html')) return 'popup';
    if (sender.tab) {
        return /^https:\/\/(?:www\.|music\.)?youtube\.com\//.test(url) ? 'content' : null;
    }
    const popupUrl = chrome.runtime.getURL('popup.html');
    return url === popupUrl ? 'popup' : null;
}

const TIMER_ALARM_PREFIX = 'ta-timer-tab-';
const LEGACY_TIMER_ALARM_PREFIX = 'yam-pro-timer-tab-';

function parseTimerAlarmTabId(name) {
    if (typeof name !== 'string') return null;
    if (name.startsWith(TIMER_ALARM_PREFIX)) return Number(name.slice(TIMER_ALARM_PREFIX.length));
    if (name.startsWith(LEGACY_TIMER_ALARM_PREFIX)) return Number(name.slice(LEGACY_TIMER_ALARM_PREFIX.length));
    return null;
}

function clearTimerAlarmForTab(tabId) {
    chrome.alarms.clear(`${TIMER_ALARM_PREFIX}${tabId}`);
    chrome.alarms.clear(`${LEGACY_TIMER_ALARM_PREFIX}${tabId}`);
}

function sendTimerStateToTarget(target, timer) {
    if (!target || !Number.isSafeInteger(target.tabId)) return;
    const options = { frameId: target.frameId || 0 };
    if (target.documentId) options.documentId = target.documentId;
    chrome.tabs.sendMessage(target.tabId, { action: TuneAudioCore.ACTIONS.timerState, timer }, options, () => {
        void chrome.runtime.lastError;
    });
}

function buildTargetFrameOptions(target) {
    const options = { frameId: target.frameId || 0 };
    if (target.documentId) options.documentId = target.documentId;
    return options;
}

// A transfer waits for the previous owner to acknowledge its pause. A target
// that has disappeared resolves true, because there is nothing left to revoke.
function requestQueuePauseOnTarget(target) {
    return new Promise((resolve) => {
        if (!target || !Number.isSafeInteger(target.tabId)) { resolve(true); return; }
        let settled = false;
        const finish = (value) => { if (!settled) { settled = true; resolve(value); } };
        setTimeout(() => finish(false), 2000);
        try {
            chrome.tabs.sendMessage(target.tabId, { action: TuneAudioCore.ACTIONS.queuePause, target }, buildTargetFrameOptions(target), (response) => {
                if (chrome.runtime.lastError) { finish(true); return; }   // Target tab or frame no longer exists
                finish(Boolean(response && response.paused));
            });
        } catch (e) {
            finish(true);
        }
    });
}

function sendQueueStateToTarget(target, queue) {
    if (!target || !Number.isSafeInteger(target.tabId)) return false;
    try {
        chrome.tabs.sendMessage(target.tabId, { action: TuneAudioCore.ACTIONS.queueState, target, queue }, buildTargetFrameOptions(target), () => {
            void chrome.runtime.lastError;
        });
    } catch (e) {
        return false;
    }
    return true;
}

function openBookmarkInTarget(target, url) {
    return new Promise((resolve) => {
        if (typeof url !== 'string' || !/^https:\/\/(?:www|music)\.youtube\.com\/watch\?v=[A-Za-z0-9_-]{11}&t=\d+s$/.test(url)) {
            resolve(false);
            return;
        }
        try {
            if (target && Number.isSafeInteger(target.tabId)) {
                // The tab already plays this video: seek it and bring it forward
                // rather than reloading the page. A tab that cannot be reached
                // falls back to loading the moment's link.
                const time = Number(url.match(/&t=(\d+)s$/)[1]);
                const reload = () => chrome.tabs.update(target.tabId, { url, active: true }, () => resolve(!chrome.runtime.lastError));
                chrome.tabs.sendMessage(target.tabId, { action: 'seek', time }, buildTargetFrameOptions(target), (response) => {
                    if (chrome.runtime.lastError || !response || !response.success) { reload(); return; }
                    chrome.tabs.update(target.tabId, { active: true }, () => resolve(!chrome.runtime.lastError));
                });
            } else {
                chrome.tabs.create({ url, active: true }, () => resolve(!chrome.runtime.lastError));
            }
        } catch (e) {
            resolve(false);
        }
    });
}

// Every open YouTube tab draws the same collection on its timeline, so any
// acknowledged change from the popup or another tab redraws them all.
const BOOKMARK_MUTATION_OPERATIONS = [
    'bookmarkAdd', 'bookmarkEdit', 'bookmarkDelete', 'bookmarkDeleteVideo', 'bookmarkClear',
    'pageBookmarkAdd', 'pageBookmarkEdit', 'pageBookmarkDelete'
];

function broadcastBookmarksChanged(revision) {
    if (!chrome.tabs || !chrome.tabs.query) return;
    chrome.tabs.query({ url: '*://*.youtube.com/*' }, (tabs) => {
        if (chrome.runtime.lastError || !Array.isArray(tabs)) return;
        tabs.forEach((tab) => {
            if (!tab || !tab.id) return;
            chrome.tabs.sendMessage(tab.id, { action: TuneAudioCore.ACTIONS.bookmarksChanged, revision }, () => {
                void chrome.runtime.lastError;
            });
        });
    });
}

async function handlePostDispatchSideEffects(message, result) {
    if (!result || !result.ok) return;
    if (BOOKMARK_MUTATION_OPERATIONS.includes(message.operation)) {
        broadcastBookmarksChanged(result.revision);
    } else if (message.operation === 'setTimer') {
        const timer = result.data && result.data.items && result.data.items[String(message.target.tabId)];
        if (!timer) return;
        sendTimerStateToTarget(timer.target, timer);
        if (timer.mode === 'duration' && Number.isFinite(timer.deadlineMs)) {
            chrome.alarms.clear(`${LEGACY_TIMER_ALARM_PREFIX}${timer.target.tabId}`);
            chrome.alarms.create(`${TIMER_ALARM_PREFIX}${timer.target.tabId}`, { when: timer.deadlineMs });
        }
    } else if (message.operation === 'cancelTimer') {
        clearTimerAlarmForTab(message.target.tabId);
        sendTimerStateToTarget(message.target, null);
    } else if (['saveAudioProfile', 'deleteAudioProfile', 'saveLiveAudioStyle', 'deleteLiveAudioStyle'].includes(message.operation)) {
        if (chrome.tabs && chrome.tabs.query) {
            chrome.tabs.query({ url: '*://*.youtube.com/*' }, (tabs) => {
                if (chrome.runtime.lastError || !Array.isArray(tabs)) return;
                tabs.forEach((tab) => {
                    if (tab && tab.id) {
                        chrome.tabs.sendMessage(tab.id, { action: TuneAudioCore.ACTIONS.listeningStateChanged, scope: message.operation }, () => {
                            void chrome.runtime.lastError;
                        });
                    }
                });
            });
        }
    }
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    if (!message || !globalThis.TuneAudioCore || !TuneAudioCore.matchesAction(message.action, 'listening')) return false;
    if (!chrome.runtime?.id || !globalThis.TuneAudioStore) return false;
    const role = resolveSenderRole(sender);
    if (!role) {
        const requestId = typeof message.requestId === 'string' ? message.requestId.slice(0, 128) : '';
        sendResponse(TuneAudioCore.response(requestId, TuneAudioCore.error('INVALID_INPUT')));
        return false;
    }
    TuneAudioStore.getDefaultStore().dispatch(message, role, sender)
        .then(async (result) => {
            await handlePostDispatchSideEffects(message, result);
            sendResponse(result);
        })
        .catch(() => sendResponse(TuneAudioCore.response(message.requestId, TuneAudioCore.error('SAVE_FAILED'))));
    return true;
});

// Extension files the content script needs. It cannot load them from page
// context: a tab that was open before the extension was reloaded or updated
// refuses chrome-extension:// URLs ("Unsafe attempt to load URL"), and that is
// the tab the fallback injector below re-injects into. Keep the locale list in
// sync with SUPPORTED_LANGUAGES in content.js.
const PAGE_RESOURCE_LOCALES = ['en', 'ar', 'es', 'pt', 'fr', 'hi', 'id'];

function boundedBridgeId(value) {
    return typeof value === 'string' && value.length > 0 && value.length <= 128 ? value : null;
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    if (!message || (message.action !== 'loadLocaleMessages' && message.action !== 'injectPageBridge')) return false;
    if (resolveSenderRole(sender) !== 'content') {
        sendResponse({ ok: false, error: 'INVALID_SENDER' });
        return false;
    }

    if (message.action === 'loadLocaleMessages') {
        if (!PAGE_RESOURCE_LOCALES.includes(message.lang)) {
            sendResponse({ ok: false, error: 'INVALID_LOCALE' });
            return false;
        }
        fetch(chrome.runtime.getURL(`_locales/${message.lang}/messages.json`))
            .then((response) => {
                if (!response.ok) throw new Error(`HTTP ${response.status}`);
                return response.json();
            })
            .then((messages) => sendResponse({ ok: true, messages }))
            .catch((error) => sendResponse({ ok: false, error: error.message }));
        return true;
    }

    // Scoped to the exact frame that asked, which matters for embeds.
    const target = { tabId: sender.tab.id };
    if (sender.documentId) target.documentIds = [sender.documentId];
    else target.frameIds = [sender.frameId || 0];
    const identity = {
        controllerId: boundedBridgeId(message.controllerId),
        correlationId: boundedBridgeId(message.correlationId)
    };
    // Callback-based for Firefox, and sequential: inject.js consumes the
    // identity handoff the moment it runs.
    chrome.scripting.executeScript({
        target, world: 'MAIN',
        func: (handoff) => { window.__tuneAudioBridgeIdentity = handoff; },
        args: [identity]
    }, () => {
        const handoffError = chrome.runtime.lastError;
        if (handoffError) {
            sendResponse({ ok: false, error: handoffError.message });
            return;
        }
        chrome.scripting.executeScript({ target, world: 'MAIN', files: ['src/content/inject.js'] }, () => {
            const scriptError = chrome.runtime.lastError;
            sendResponse(scriptError ? { ok: false, error: scriptError.message } : { ok: true });
        });
    });
    return true;
});

chrome.tabs.onRemoved.addListener((tabId) => {
    const store = globalThis.TuneAudioStore && TuneAudioStore.getDefaultStore();
    if (store) {
        store.forgetTab(tabId);
        // Closing the tab cancels its timer (spec edge case), so its record
        // must not linger in session storage either.
        store.expireTimer(tabId).catch(() => {});
    }
    if (sessionRegistry) sessionRegistry.removeByTab(tabId);
    clearTimerAlarmForTab(tabId);
});

// ===== TuneAudio 2.0 Multi-Player Session Registry & Command Router =====
const sessionRegistry = globalThis.TuneAudioSessionRegistry
    ? TuneAudioSessionRegistry.createRegistry({
        prefsStorage: (chrome.storage && chrome.storage.session) ? {
            get: (keys) => new Promise((r) => chrome.storage.session.get(keys, (v) => r(v || {}))),
            set: (val) => new Promise((r) => chrome.storage.session.set(val, () => r()))
        } : null,
        onDeactivateSession: async (session) => {
            if (!session || !Number.isSafeInteger(session.tabId)) return;
            clearTimerAlarmForTab(session.tabId);
            const store = globalThis.TuneAudioStore && TuneAudioStore.getDefaultStore();
            if (store) {
                try { await store.expireTimer(session.tabId); } catch (e) { /* ignore */ }
            }
        },
        sendToTab: (target, message) => new Promise((resolve) => {
            if (!target || !Number.isSafeInteger(target.tabId)) {
                resolve({ ok: false, error: 'INVALID_TARGET' });
                return;
            }
            const opts = { frameId: target.frameId || 0 };
            if (target.documentId) opts.documentId = target.documentId;
            try {
                chrome.tabs.sendMessage(target.tabId, message, opts, (response) => {
                    if (chrome.runtime.lastError) {
                        resolve({ ok: false, disconnected: true, error: 'SESSION_UNAVAILABLE' });
                        return;
                    }
                    if (!response) {
                        resolve({ ok: false, error: 'EMPTY_RESPONSE' });
                        return;
                    }
                    if (message.action === 'getPlaybackState') {
                        resolve({ ok: true, state: response });
                        return;
                    }
                    resolve(Object.assign({ ok: response.success !== false }, response));
                });
            } catch (e) {
                resolve({ ok: false, disconnected: true, error: 'SESSION_UNAVAILABLE' });
            }
        }),
        focusTab: (tabId) => new Promise((resolve) => {
            try {
                chrome.tabs.update(tabId, { active: true }, (tab) => {
                    if (chrome.runtime.lastError || !tab) { resolve(false); return; }
                    if (chrome.windows && chrome.windows.update && Number.isSafeInteger(tab.windowId)) {
                        chrome.windows.update(tab.windowId, { focused: true }, () => {
                            void chrome.runtime.lastError;
                            resolve(true);
                        });
                    } else {
                        resolve(true);
                    }
                });
            } catch (e) { resolve(false); }
        }),
        queryTabs: () => new Promise((resolve) => {
            if (!chrome.tabs || !chrome.tabs.query) { resolve([]); return; }
            chrome.tabs.query({ url: ['https://www.youtube.com/*', 'https://music.youtube.com/*'] }, (tabs) => {
                if (chrome.runtime.lastError || !Array.isArray(tabs)) { resolve([]); return; }
                resolve(tabs);
            });
        }),
        onChange: (event) => {
            if (!chrome.runtime || !chrome.runtime.id) return;
            try {
                chrome.runtime.sendMessage({
                    action: 'taSessionsChanged',
                    reason: event.reason,
                    sessionId: event.sessionId,
                    globalEnabled: event.globalEnabled,
                    sessions: event.sessions
                }, () => { void chrome.runtime.lastError; });
            } catch (e) { /* popup may be closed */ }
            if (event.reason === 'globalActivationChanged' || event.reason === 'sessionActivationChanged') {
                if (chrome.tabs && chrome.tabs.query) {
                    chrome.tabs.query({ url: ['https://www.youtube.com/*', 'https://music.youtube.com/*'] }, (tabs) => {
                        if (chrome.runtime.lastError || !Array.isArray(tabs)) return;
                        tabs.forEach((tab) => {
                            if (!tab || !Number.isSafeInteger(tab.id)) return;
                            chrome.tabs.sendMessage(tab.id, {
                                action: 'taSessionsChanged',
                                reason: event.reason,
                                sessionId: event.sessionId,
                                globalEnabled: event.globalEnabled
                            }, { frameId: 0 }, () => { void chrome.runtime.lastError; });
                        });
                    });
                }
            }
        }
    })
    : null;

const sessionRegistryReady = (async () => {
    if (!sessionRegistry) return;
    try { await sessionRegistry.loadPersistedPrefs(); } catch (e) { /* ignore */ }
    if (chrome.storage && chrome.storage.sync) {
        await new Promise((resolve) => {
            try {
                chrome.storage.sync.get(['audioMode'], (res) => {
                    if (chrome.runtime.lastError) { resolve(); return; }
                    if (res && typeof res.audioMode === 'boolean') {
                        sessionRegistry.setGlobalEnabled(res.audioMode).catch(() => {}).finally(resolve);
                        return;
                    }
                    resolve();
                });
            } catch (e) {
                resolve();
            }
        });
    }
})();

let pendingPopupPanel = null;

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    if (!message) return false;

    if (message.action === 'taConsumePendingPopupPanel') {
        if (resolveSenderRole(sender) !== 'popup') {
            sendResponse({ ok: false, panelId: null });
            return false;
        }
        const now = Date.now();
        if (pendingPopupPanel && pendingPopupPanel.expiresAt > now) {
            const panelId = pendingPopupPanel.panelId;
            pendingPopupPanel = null;
            if (chrome.storage && chrome.storage.session) {
                try { chrome.storage.session.remove(['taPendingPopupPanel'], () => { void chrome.runtime.lastError; }); } catch (e) { /* ignore */ }
            }
            sendResponse({ ok: true, panelId });
            return false;
        }
        pendingPopupPanel = null;
        if (chrome.storage && chrome.storage.session) {
            chrome.storage.session.get(['taPendingPopupPanel'], (res) => {
                if (chrome.runtime.lastError) { sendResponse({ ok: true, panelId: null }); return; }
                const stored = res && res.taPendingPopupPanel;
                chrome.storage.session.remove(['taPendingPopupPanel'], () => { void chrome.runtime.lastError; });
                const panelId = stored && typeof stored.panelId === 'string' && stored.expiresAt > Date.now()
                    ? stored.panelId
                    : null;
                sendResponse({ ok: true, panelId });
            });
            return true;
        }
        sendResponse({ ok: true, panelId: null });
        return false;
    }

    if (!sessionRegistry) return false;

    if (message.action === 'taSessionUpdate') {
        if (resolveSenderRole(sender) !== 'content' || !sender.tab || !Number.isSafeInteger(sender.tab.id)) {
            sendResponse({ ok: false, error: 'FORBIDDEN_TARGET' });
            return false;
        }
        sessionRegistryReady.then(() => {
            const res = sessionRegistry.register(message.state || {}, sender);
            sendResponse(Object.assign({ globalEnabled: sessionRegistry.getGlobalEnabled() }, res));
        }).catch(() => sendResponse({ ok: false, error: 'REGISTER_FAILED' }));
        return true;
    }

    if (message.action === 'taSessionList') {
        if (resolveSenderRole(sender) !== 'popup') {
            sendResponse({ ok: false, error: 'FORBIDDEN_SENDER' });
            return false;
        }
        sessionRegistryReady.then(() => {
            if (message.discover === true) {
                return sessionRegistry.discoverTabs()
                    .then((sessions) => sendResponse({ ok: true, globalEnabled: sessionRegistry.getGlobalEnabled(), sessions }))
                    .catch(() => sendResponse({ ok: true, globalEnabled: sessionRegistry.getGlobalEnabled(), sessions: sessionRegistry.getAll() }));
            }
            sendResponse({ ok: true, globalEnabled: sessionRegistry.getGlobalEnabled(), sessions: sessionRegistry.getAll() });
        }).catch(() => sendResponse({ ok: true, globalEnabled: sessionRegistry.getGlobalEnabled(), sessions: sessionRegistry.getAll() }));
        return true;
    }

    if (message.action === 'taManualQualityChange') {
        if (resolveSenderRole(sender) !== 'content' || !sender.tab || !Number.isSafeInteger(sender.tab.id)) {
            sendResponse({ ok: false, error: 'FORBIDDEN_TARGET' });
            return false;
        }
        const sid = TuneAudioSessionModel.buildSessionId(sender.tab.id, sender.frameId || 0);
        sessionRegistryReady.then(() => {
            sendResponse(sessionRegistry.recordUserManualQuality(sid, message.quality || null));
        }).catch(() => sendResponse({ ok: false, error: 'UPDATE_FAILED' }));
        return true;
    }

    if (message.action === 'taSessionCommand') {
        if (resolveSenderRole(sender) !== 'popup') {
            sendResponse({ ok: false, error: 'FORBIDDEN_SENDER' });
            return false;
        }
        sessionRegistryReady
            .then(() => sessionRegistry.dispatchCommand(message))
            .then((res) => sendResponse(res))
            .catch(() => sendResponse({ ok: false, error: 'COMMAND_FAILED' }));
        return true;
    }

    if (message.action === 'taFloatSessionToggle') {
        if (resolveSenderRole(sender) !== 'content' || !sender.tab || !Number.isSafeInteger(sender.tab.id) || (sender.frameId || 0) !== 0) {
            sendResponse({ ok: false, error: 'FORBIDDEN_SENDER' });
            return false;
        }
        const sid = TuneAudioSessionModel.buildSessionId(sender.tab.id, 0);
        sessionRegistryReady
            .then(() => sessionRegistry.setSessionEnabled(sid, Boolean(message.enabled), sender))
            .then((res) => sendResponse(Object.assign({ globalEnabled: sessionRegistry.getGlobalEnabled() }, res)))
            .catch(() => sendResponse({ ok: false, error: 'TOGGLE_FAILED' }));
        return true;
    }

    if (message.action === 'taFloatAudioProfile') {
        if (resolveSenderRole(sender) !== 'content' || !sender.tab || !Number.isSafeInteger(sender.tab.id) || (sender.frameId || 0) !== 0) {
            sendResponse({ ok: false, error: 'FORBIDDEN_SENDER' });
            return false;
        }
        if (message.subAction === 'openSettings') {
            if (chrome.action && typeof chrome.action.openPopup === 'function') {
                const intent = { panelId: 'ta-audio-panel', expiresAt: Date.now() + 10000 };
                pendingPopupPanel = intent;
                if (chrome.storage && chrome.storage.session) {
                    try { chrome.storage.session.set({ taPendingPopupPanel: intent }, () => { void chrome.runtime.lastError; }); } catch (e) { /* ignore */ }
                }
                const clearIntent = () => {
                    pendingPopupPanel = null;
                    if (chrome.storage && chrome.storage.session) {
                        try { chrome.storage.session.remove(['taPendingPopupPanel'], () => { void chrome.runtime.lastError; }); } catch (e) { /* ignore */ }
                    }
                };
                try {
                    const opened = chrome.action.openPopup();
                    if (opened && typeof opened.then === 'function') {
                        opened.then(() => sendResponse({ ok: true })).catch(() => { clearIntent(); sendResponse({ ok: false, error: 'POPUP_UNAVAILABLE' }); });
                        return true;
                    }
                    sendResponse({ ok: true });
                } catch (e) {
                    clearIntent();
                    sendResponse({ ok: false, error: 'POPUP_UNAVAILABLE' });
                }
            } else {
                sendResponse({ ok: false, error: 'POPUP_UNAVAILABLE' });
            }
            return false;
        }
        if (!globalThis.TuneAudioStore || !globalThis.TuneAudioCore) {
            sendResponse({ ok: false, error: 'STORE_UNAVAILABLE' });
            return false;
        }
        const store = TuneAudioStore.getDefaultStore();
        if (message.subAction === 'get') {
            sessionRegistryReady
                .then(() => store.dispatch(TuneAudioCore.makeRequest('getSnapshot', {}), 'popup', sender))
                .then((snap) => {
                    if (!snap || !snap.ok || !snap.data) {
                        sendResponse({ ok: false, error: 'SNAPSHOT_FAILED' });
                        return;
                    }
                    sendResponse({
                        ok: true,
                        audioProfile: snap.data.audioProfile,
                        globalEnabled: sessionRegistry.getGlobalEnabled()
                    });
                })
                .catch(() => sendResponse({ ok: false, error: 'SNAPSHOT_FAILED' }));
            return true;
        }
        if (message.subAction === 'set') {
            const validated = TuneAudioCore.validateAudioProfile(message.payload);
            if (!validated) {
                sendResponse({ ok: false, error: { code: 'INVALID_INPUT' } });
                return false;
            }
            const req = TuneAudioCore.makeRequest('saveAudioProfile', validated, {
                expectedRevision: Number.isSafeInteger(message.expectedRevision) ? message.expectedRevision : 0
            });
            store.dispatch(req, 'popup', sender)
                .then(async (result) => {
                    await handlePostDispatchSideEffects(req, result);
                    sendResponse(result);
                })
                .catch(() => sendResponse({ ok: false, error: { code: 'SAVE_FAILED' } }));
            return true;
        }
        sendResponse({ ok: false, error: 'INVALID_SUBACTION' });
        return false;
    }

    return false;
});

if (chrome.tabs && chrome.tabs.onUpdated) {
    chrome.tabs.onUpdated.addListener((tabId, changeInfo) => {
        if (sessionRegistry && changeInfo && typeof changeInfo.url === 'string' && !isAudioModeSurface(changeInfo.url)) {
            sessionRegistry.removeByTab(tabId);
        }
    });
}

const HISTORY_MAINTENANCE_ALARM = 'ta-history-maintenance';
const LEGACY_HISTORY_MAINTENANCE_ALARM = 'yam-pro-history-maintenance';

// Retention runs on startup and once a day.
// A query prunes again, so a suspended worker cannot leave expired rows visible.
async function runHistoryMaintenance() {
    const store = globalThis.TuneAudioStore && TuneAudioStore.getDefaultStore();
    if (!store) return;
    try { await store.pruneHistory(); } catch (e) { /* retried on the next pass */ }
}

chrome.alarms.onAlarm.addListener(async (alarm) => {
    if (alarm && (alarm.name === HISTORY_MAINTENANCE_ALARM || alarm.name === LEGACY_HISTORY_MAINTENANCE_ALARM)) {
        await runHistoryMaintenance();
        return;
    }
    const tabId = parseTimerAlarmTabId(alarm && alarm.name);
    if (!Number.isSafeInteger(tabId)) return;
    const store = TuneAudioStore.getDefaultStore();
    const state = await store.snapshot();
    const timer = state.timers.items[String(tabId)];
    if (!timer || timer.mode !== 'duration' || timer.deadlineMs > Date.now()) return;
    sendTimerStateToTarget(timer.target, Object.assign({}, timer, { overdue: true }));
    await store.expireTimer(tabId, timer.timerId);
});

async function syncTimerAlarms() {
    const store = globalThis.TuneAudioStore && TuneAudioStore.getDefaultStore();
    if (!store) return;
    const state = await store.snapshot();
    for (const timer of Object.values(state.timers.items || {})) {
        if (timer.mode === 'duration' && Number.isFinite(timer.deadlineMs)) {
            if (timer.deadlineMs <= Date.now()) {
                sendTimerStateToTarget(timer.target, Object.assign({}, timer, { overdue: true }));
                await store.expireTimer(timer.target.tabId, timer.timerId);
            } else {
                chrome.alarms.clear(`${LEGACY_TIMER_ALARM_PREFIX}${timer.target.tabId}`);
                chrome.alarms.create(`${TIMER_ALARM_PREFIX}${timer.target.tabId}`, { when: timer.deadlineMs });
            }
        }
    }
}

syncTimerAlarms();
chrome.alarms.clear(LEGACY_HISTORY_MAINTENANCE_ALARM);
chrome.alarms.create(HISTORY_MAINTENANCE_ALARM, { periodInMinutes: 1440 });
runHistoryMaintenance();

// Initialize state
chrome.runtime.onInstalled.addListener(() => {
    chrome.storage.sync.get(['audioMode'], (result) => {
        const enabled = result.audioMode || false;
        updateBadge(enabled);
    });

    // Log storage quota on install
    monitorStorageQuota();
});

// Debounced badge update to prevent excessive calls
let badgeUpdateTimeout = null;
function debouncedUpdateBadge(enabled) {
    if (badgeUpdateTimeout) {
        clearTimeout(badgeUpdateTimeout);
    }
    badgeUpdateTimeout = setTimeout(() => {
        updateBadge(enabled);
    }, 100);
}

// Update badge & session registry global activation when storage changes
chrome.storage.onChanged.addListener((changes, namespace) => {
    if (namespace === 'sync' && changes.audioMode) {
        const nextGlobal = Boolean(changes.audioMode.newValue);
        debouncedUpdateBadge(nextGlobal);
        if (sessionRegistry) {
            sessionRegistry.setGlobalEnabled(nextGlobal).catch(() => {});
        }
    }
});

function updateBadge(enabled) {
    if (enabled) {
        chrome.action.setBadgeText({ text: 'ON' });
        chrome.action.setBadgeBackgroundColor({ color: '#0b0b0b' });
    } else {
        chrome.action.setBadgeText({ text: '' });
    }
}

// Monitor storage quota
function monitorStorageQuota() {
    chrome.storage.sync.getBytesInUse(null, (bytes) => {
        const quotaLimit = chrome.storage.sync.QUOTA_BYTES || 102400; // 100KB
        const usagePercent = (bytes / quotaLimit) * 100;

        if (usagePercent > 90) {
            console.warn(`[TuneAudio] Storage quota at ${usagePercent.toFixed(1)}% (${bytes}/${quotaLimit} bytes)`);
        } else {
            console.log(`[TuneAudio] Storage usage: ${usagePercent.toFixed(1)}% (${bytes}/${quotaLimit} bytes)`);
        }
    });
}

// The declarative content-script registration loads this set in order. Manual
// fallbacks must use the same list.
const CONTENT_SCRIPT_FILES = [
    'src/core/core-schema.js',
    'src/content/platform-adapter.js',
    'src/player/audio-engine.js',
    'src/player/playback-controller.js',
    'src/tools/timeline-bookmarks.js',
    'src/tools/float-menu-context.js',
    'src/tools/float-menu.js',
    'src/content/content.js'
];

// insertCSS and executeScript are deliberately callback-based. Firefox's MV3
// chrome.* compatibility API is callback-only, and, more importantly, the
// executeScript call must not begin until insertCSS has completed. content.js
// may create the overlay during its initial synchronous setup.
function injectContentScriptWithStyles(tabId, onComplete) {
    chrome.scripting.insertCSS({
        target: { tabId: tabId },
        files: ['src/styles/overlay.css', 'src/styles/float-menu.css']
    }, () => {
        const cssError = chrome.runtime.lastError;
        if (cssError) {
            console.log('[TuneAudio] Could not inject overlay styles:', cssError.message);
            if (onComplete) onComplete(false);
            return;
        }

        chrome.scripting.executeScript({
            target: { tabId: tabId },
            files: CONTENT_SCRIPT_FILES
        }, () => {
            const scriptError = chrome.runtime.lastError;
            if (scriptError) {
                console.log('[TuneAudio] Could not inject content script:', scriptError.message);
            }
            if (onComplete) onComplete(!scriptError);
        });
    });
}

// Handle keyboard shortcuts
chrome.commands.onCommand.addListener((command) => {
    if (command === 'toggle-audio-mode') {
        chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
            const currentTab = tabs && tabs[0];
            if (currentTab && currentTab.id != null && typeof currentTab.url === 'string' && currentTab.url.includes('youtube.com')) {
                // Send toggle message to content script
                chrome.tabs.sendMessage(currentTab.id, { action: 'toggleAudioMode' }, (response) => {
                    // Update storage if content script handles it
                    // (The content script updates storage, which triggers the onChanged listener above)

                    // Fallback: inject content script if not ready
                    if (chrome.runtime.lastError) {
                        console.log('Content script not ready, injecting script...');
                        injectContentScriptWithStyles(currentTab.id, (injected) => {
                            if (!injected) return;
                            // Toggle state after script is loaded
                            chrome.storage.sync.get(['audioMode'], (result) => {
                                const newState = !result.audioMode;
                                chrome.storage.sync.set({ audioMode: newState });
                            });
                        });
                    }
                });
            }
        });
    } else if (command === 'add-bookmark-note') {
        // Opens the timeline note editor at the current moment. Nothing is
        // saved until the reader confirms the note on the page.
        chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
            const currentTab = tabs && tabs[0];
            if (!currentTab || !currentTab.id) return;
            chrome.tabs.sendMessage(currentTab.id, { action: TuneAudioCore.ACTIONS.bookmarkAddAtCurrent }, () => {
                void chrome.runtime.lastError;
            });
        });
    }
});

// Surfaces the content script is registered for. Keep in sync with the
// content_scripts matches in manifest.json and YT_TAB_PATTERNS in popup.js.
// Embeds are excluded here on purpose: they are reached through the manifest
// registration with all_frames, and re-injecting into the top frame of a host
// page would put the script somewhere it was never granted.
const YT_SURFACE_REGEX = /^https:\/\/(?:www\.youtube\.com\/(?:watch|live\/|playlist)|music\.youtube\.com\/)/;

function isAudioModeSurface(url) {
    return typeof url === 'string' && YT_SURFACE_REGEX.test(url);
}

// Handle YouTube navigation (new tabs and SPA navigation)
function handleYouTubeNavigation(tabId, url) {
    if (!isAudioModeSurface(url)) return;

    // Try to send message to existing content script
    chrome.tabs.sendMessage(tabId, { action: 'getStatus' }, (response) => {
        if (chrome.runtime.lastError) {
            // Content script not loaded, inject it
            console.log('[TuneAudio] Injecting content script for navigation to', url);
            injectContentScriptWithStyles(tabId);
        }
    });
}

// A full load and an SPA navigation can both report the same destination, and
// the handler behind them costs a storage read plus a message to the tab. One
// destination is handled once.
const recentNavigations = new Map();
const NAVIGATION_DEDUPE_MS = 1000;

function alreadyHandled(tabId, url) {
    const key = `${tabId}|${url}`;
    const at = Date.now();
    const previous = recentNavigations.get(key);
    if (previous && at - previous < NAVIGATION_DEDUPE_MS) return true;
    recentNavigations.set(key, at);
    // The worker is short-lived, but a long-lived one must not accumulate a
    // row per navigation for the whole browsing session.
    if (recentNavigations.size > 100) {
        for (const [entry, seenAt] of recentNavigations) {
            if (at - seenAt >= NAVIGATION_DEDUPE_MS) recentNavigations.delete(entry);
        }
    }
    return false;
}

function onNavigated(details) {
    // Only handle main frame navigation
    if (details.frameId !== 0) return;
    if (alreadyHandled(details.tabId, details.url)) return;
    handleYouTubeNavigation(details.tabId, details.url);
}

const YT_NAVIGATION_FILTER = { url: [{ hostEquals: 'www.youtube.com' }, { hostEquals: 'music.youtube.com' }] };

// Listen for YouTube & YouTube Music SPA navigation
chrome.webNavigation.onHistoryStateUpdated.addListener(onNavigated, YT_NAVIGATION_FILTER);

// Listen for new tabs loading YouTube or YouTube Music.
chrome.webNavigation.onCompleted.addListener(onNavigated, YT_NAVIGATION_FILTER);
