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

// TuneAudio - Content Script
// This script runs on YouTube pages and enables audio-only playback

if (!window.__tuneAudioLoaded) {
    window.__tuneAudioLoaded = true;

    // ===== CONFIGURATION CONSTANTS =====
    const TIMING = {
        RETRY_DELAY: 1000,
        QUALITY_SET_DELAY: 1000,
        QUALITY_CHECK_INTERVAL: 5000,
        USAGE_TRACKING_INTERVAL: 5000,
        FALLBACK_TIMEOUT: 3000,
        UI_INTERACTION_BASE: 300,
        UI_INTERACTION_STEP: 100,
        UI_INTERACTION_FINAL: 200,
        API_VERIFICATION_DELAY: 500,
        LOCK_DURATION: 7000 // 7 seconds grace period for programmatic changes
    };

    const QUALITY = {
        TARGET: 'tiny',  // 144p
        FALLBACK: 'small',
        RESTORE: 'hd720' // 720p
    };

    const delay = (ms) => new Promise(resolve => setTimeout(resolve, ms));

    // ===== STATE VARIABLES =====
    let audioModeEnabled = false;
    let audioModeGeneration = 0;
    let navigationTimer = null;
    let audioModeOverlay = null;
    let qualityCheckInterval = null;
    let usageTrackingInterval = null;
    let cachedVideoElement = null;
    let currentLanguage = 'en';
    let videoPlayHandler = null;
    let videoPauseHandler = null;
    let videoTimeUpdateHandler = null;
    let currentPlaybackSpeed = 1;
    let isApplyingSpeed = false;
    let userSetSpeed = false;
    let nativeSpeedGestureUntil = 0;
    // The reader's own speed preference. A remembered channel speed applies on
    // top of it for one channel and must hand back to it everywhere else.
    let globalPlaybackSpeed = 1;
    let globalUserSetSpeed = false;
    let currentVolume = null; // null = user has never set a volume from the popup
    // The player's own volume as the page bridge reports it. The element's
    // volume also carries YouTube's per-video loudness normalization, so it
    // is only the fallback until the first report.
    let reportedPlayerVolume = null;

    // Bi-directional Sync Variables
    let programmaticQualityLock = 0;
    let userManuallyChangedQuality = false;
    let currentRestoreQuality = 'hd720';
    let repeatMode = 'off'; // 'off' | 'one'
    let sessionSequence = 0;
    let isBuffering = false;

    // Quality mapping for fallback labels and settings click
    const QUALITY_MAP = {
        auto:    { id: 'auto',    labelEn: 'Auto',         labelAr: 'تلقائية' },
        tiny:    { id: 'tiny',    labelEn: '144p',         labelAr: '144p'    },
        small:   { id: 'small',   labelEn: '240p',         labelAr: '240p'    },
        medium:  { id: 'medium',  labelEn: '360p',         labelAr: '360p'    },
        large:   { id: 'large',   labelEn: '480p',         labelAr: '480p'    },
        hd720:   { id: 'hd720',   labelEn: '720p',         labelAr: '720p'    },
        hd1080:  { id: 'hd1080',  labelEn: '1080p',        labelAr: '1080p'   },
        hd1440:  { id: 'hd1440',  labelEn: '1440p',        labelAr: '1440p'   },
        highres: { id: 'highres', labelEn: '2160p (4K)',   labelAr: '2160p (4K)' }
    };

    // Every label a quality can appear as in YouTube's own gear menu. The menu is
    // localized by YouTube's UI language, which is independent of our own language
    // setting, so we match against all known labels rather than guessing one.
    const qualityMenuLabels = (qualityId) => {
        const entry = QUALITY_MAP[qualityId];
        if (!entry) return [];
        return [...new Set([entry.labelEn, entry.labelAr])];
    };

    // Utility to lock manual detection during automated changes
    function setProgrammaticLock() {
        programmaticQualityLock = Date.now();
    }

    function isQualityLocked() {
        return (Date.now() - programmaticQualityLock) < TIMING.LOCK_DURATION;
    }

    // Locales that ship a full messages.json. Keep in sync with _locales/ and with
    // SUPPORTED_LANGUAGES in popup.js.
    const SUPPORTED_LANGUAGES = ['en', 'ar', 'es', 'pt', 'fr', 'hi', 'id'];
    const RTL_LANGUAGES = new Set(['ar']);

    // Maps a browser UI language ("pt-BR", "es-419") onto a locale we actually
    // ship, falling back to English for anything unrecognized.
    function resolveLanguage(uiLanguage) {
        const base = String(uiLanguage || '').toLowerCase().split('-')[0];
        return SUPPORTED_LANGUAGES.includes(base) ? base : 'en';
    }

    // The overlay is appended into YouTube's own LTR player chrome, so direction
    // has to be set explicitly rather than inherited.
    function applyOverlayDirection() {
        if (!audioModeOverlay) return;
        if (RTL_LANGUAGES.has(currentLanguage)) audioModeOverlay.setAttribute('dir', 'rtl');
        else audioModeOverlay.removeAttribute('dir');
    }

    let loadedMessages = {};

    function t(messageName) {
        if (loadedMessages[messageName] && loadedMessages[messageName].message) {
            return loadedMessages[messageName].message;
        }
        // Guard chrome.i18n access in case the extension context is invalidated.
        try {
            return chrome.i18n.getMessage(messageName) || messageName;
        } catch (e) {
            return messageName;
        }
    }

    function extensionContextValid() {
        // Even reading runtime.id can throw after a reload. Old tabs need a
        // refresh; do not let their callbacks throw repeatedly.
        try {
            return Boolean(chrome.runtime?.id);
        } catch (error) {
            return false;
        }
    }

    // Extension files are loaded by the background, never by the page. A tab
    // that was open before the extension was reloaded or updated refuses
    // chrome-extension:// loads from page context, web-accessible or not
    // ("Unsafe attempt to load URL"), and that is exactly the tab the
    // background re-injects this script into. Resolves null when the context
    // is gone or the background could not answer.
    function requestFromBackground(request) {
        return new Promise((resolve) => {
            if (!extensionContextValid()) return resolve(null);
            try {
                chrome.runtime.sendMessage(request, (response) => {
                    let failed = true;
                    try { failed = Boolean(chrome.runtime.lastError); } catch (e) { /* invalidated */ }
                    resolve(failed ? null : response || null);
                });
            } catch (error) {
                resolve(null);
            }
        });
    }

    async function loadMessages(lang) {
        const response = await requestFromBackground({ action: 'loadLocaleMessages', lang });
        if (response && response.ok && response.messages) {
            loadedMessages = response.messages;
            currentLanguage = lang;
            return response.messages;
        }
        if (extensionContextValid()) {
            console.error(`Failed to load messages for ${lang}:`, response ? response.error : 'no response');
        }
        return null;
    }

    // The background runs inject.js in the page's main world, which also
    // keeps it clear of the page CSP.
    let apiHookState = 'idle';
    function injectYouTubeAPIHook() {
        if (apiHookState !== 'idle') return;
        apiHookState = 'pending';
        const identity = globalThis.TuneAudioPlayback ? TuneAudioPlayback.bridgeIdentity : null;
        requestFromBackground({
            action: 'injectPageBridge',
            controllerId: identity ? identity.controllerId : null,
            correlationId: identity ? identity.correlationId : null
        }).then((response) => {
            // A failed attempt must not permanently block subsequent ones; a
            // successful one stays in place to prevent duplicate listeners.
            apiHookState = response && response.ok ? 'injected' : 'idle';
            // A volume restored before the bridge existed went to the element
            // only, which YouTube drops on the next video. Hand it over.
            if (apiHookState === 'injected') applyStoredVolume();
        });
    }

    window.addEventListener('message', (event) => {
        if (event.source !== window || event.origin !== window.location.origin || !event.data) return;
        if (event.data.type === 'TA_PLAYER_VOLUME' || event.data.type === 'AM_PLAYER_VOLUME') {
            const volume = Number(event.data.volume);
            if (Number.isFinite(volume) && volume >= 0 && volume <= 1) reportedPlayerVolume = volume;
            return;
        }
        if (event.data.type === 'TA_QUALITY_CHANGE' || event.data.type === 'AM_QUALITY_CHANGE') {
            if (isQualityLocked()) return;
            console.log('[TuneAudio] User manually changed quality to', event.data.quality);
            userManuallyChangedQuality = true;
            if (chrome.runtime?.id) {
                try {
                    chrome.runtime.sendMessage({ action: 'taManualQualityChange', quality: event.data.quality }, () => {
                        void chrome.runtime.lastError;
                    });
                } catch (e) { /* ignore */ }
            }
            // A native quality choice is a manual choice: it locks this video
            // against any pending automatic evaluation.
            notifyManualChange('quality');
        }
    });

    if (chrome.runtime?.id) {
        try {
            chrome.storage.sync.get(['audioMode', 'language', 'playbackSpeed', 'userSetSpeed', 'restoreQuality', 'volume', 'repeatMode'], async function (result) {
                if (chrome.runtime.lastError) return;

                if (result.repeatMode === 'one' || result.repeatMode === 'off') {
                    repeatMode = result.repeatMode;
                }

                if (result.restoreQuality) {
                    currentRestoreQuality = result.restoreQuality;
                }

                if (result.volume !== undefined) {
                    currentVolume = result.volume;
                    restoreStoredVolume();
                }

                await loadMessages(resolveLanguage(result.language || chrome.i18n.getUILanguage()));

                if (window === window.top && chrome.runtime?.id) {
                    syncSessionActivationFromBackground(Boolean(result.audioMode));
                } else if (result.audioMode) {
                    enableAudioMode(false, 'storage');
                }

                if (result.userSetSpeed !== undefined && result.playbackSpeed) {
                    globalUserSetSpeed = result.userSetSpeed;
                    globalPlaybackSpeed = result.playbackSpeed;
                    // A channel speed applied before this read wins on its channel.
                    if (speedChangeSource !== 'automation') {
                        userSetSpeed = result.userSetSpeed;
                        currentPlaybackSpeed = result.playbackSpeed;
                        applyPlaybackSpeed();
                    }
                }
            });
        } catch (error) {
            console.log('[TuneAudio] Error during initialization:', error);
        }
    }

    // Listen for storage changes to keep preferred restore quality, audio mode,
    // and background selections synced live across tabs.
    if (chrome.runtime?.id) {
        chrome.storage.onChanged.addListener((changes, namespace) => {
            if (namespace !== 'sync') return;

            if (changes.restoreQuality && changes.restoreQuality.newValue) {
                currentRestoreQuality = changes.restoreQuality.newValue;
                console.log('[TuneAudio] Restore quality updated to', currentRestoreQuality);
            }
            if (changes.repeatMode && (changes.repeatMode.newValue === 'one' || changes.repeatMode.newValue === 'off')) {
                repeatMode = changes.repeatMode.newValue;
                syncVideoLoop();
                broadcastPlaybackState();
            }

            if (changes.audioMode && changes.audioMode.newValue !== undefined) {
                if (window === window.top) {
                    if (!changes.audioMode.newValue && audioModeEnabled) {
                        disableAudioMode('storage');
                    } else if (changes.audioMode.newValue) {
                        syncSessionActivationFromBackground(true);
                    }
                } else {
                    if (changes.audioMode.newValue && !audioModeEnabled) {
                        enableAudioMode(false, 'storage');
                    } else if (!changes.audioMode.newValue && audioModeEnabled) {
                        disableAudioMode('storage');
                    }
                }
            }

            if (changes.backgroundType || changes.backgroundValue) {
                chrome.storage.sync.get(['backgroundType', 'backgroundValue'], (res) => {
                    if (audioModeEnabled && audioModeOverlay) {
                        updateOverlayTheme(res.backgroundType, res.backgroundValue);
                    }
                });
            }

            // Cache only. Applying here would yank the volume of every other open
            // YouTube tab; the active tab already gets a direct setVolume message.
            if (changes.volume && changes.volume.newValue !== undefined) {
                currentVolume = changes.volume.newValue;
            }
        });
    }

    function syncSessionActivationFromBackground(fallbackGlobalEnabled) {
        if (!chrome.runtime?.id) return;
        try {
            const state = getPlaybackState();
            chrome.runtime.sendMessage({ action: 'taSessionUpdate', state }, (res) => {
                if (chrome.runtime.lastError || !res || !res.ok || !res.session) {
                    if (fallbackGlobalEnabled && !audioModeEnabled) {
                        enableAudioMode(false, 'storage');
                    }
                    return;
                }
                const eff = Boolean(res.session.effectiveEnabled);
                if (eff && !audioModeEnabled) {
                    enableAudioMode(false, 'session');
                } else if (!eff && audioModeEnabled) {
                    disableAudioMode('session');
                }
            });
        } catch (e) {
            if (fallbackGlobalEnabled && !audioModeEnabled) {
                enableAudioMode(false, 'storage');
            }
        }
    }

    function removeExistingOverlays() {
        if (audioModeOverlay) {
            audioModeOverlay.remove();
            audioModeOverlay = null;
        }
        try {
            document.querySelectorAll('#TuneAudio-overlay, #youtube-audio-mode-overlay').forEach((node) => node.remove());
        } catch (e) { /* ignore */ }
    }

    function getVideoElement() {
        if (!cachedVideoElement || !document.contains(cachedVideoElement)) {
            cachedVideoElement = (globalThis.TuneAudioPlatform && TuneAudioPlatform.getVideoElement(document)) ||
                document.querySelector('video.html5-main-video') ||
                document.querySelector('#movie_player video') ||
                document.querySelector('video');
        }
        return cachedVideoElement;
    }

    function clearVideoCache() {
        cachedVideoElement = null;
    }

    let _broadcastTimer = null;
    function broadcastPlaybackState() {
        if (_broadcastTimer) return;
        _broadcastTimer = setTimeout(() => {
            _broadcastTimer = null;
            if (!chrome.runtime?.id) return;
            const state = getPlaybackState();
            if (!state) return;
            try {
                // Callback form, not the promise form: Firefox exposes chrome.* as a
                // callback-only alias, so `.catch()` on the return value throws there.
                // Reading lastError swallows the expected "no receiver" when the popup
                // is closed.
                chrome.runtime.sendMessage({ action: 'playbackStateUpdate', state }, () => {
                    void chrome.runtime.lastError;
                });
                // Only top-level YouTube / YouTube Music tabs register as playback sessions;
                // embedded iframes (e.g. youtube.com/embed inside YouTube Music) must not
                // create duplicate sessions while keeping their own content script features.
                if (window === window.top) {
                    chrome.runtime.sendMessage({ action: 'taSessionUpdate', state }, () => {
                        void chrome.runtime.lastError;
                    });
                }
            } catch (e) { }
        }, 250);
    }

    let pushVideoElement = null;
    const pushEvents = ['play', 'pause', 'seeked', 'volumechange', 'ratechange', 'resize', 'loadedmetadata', 'emptied'];
    function onVideoPushEvent() {
        refreshQualityStatus();
        broadcastPlaybackState();
    }
    function syncVideoLoop(video = getVideoElement()) {
        const shouldLoop = repeatMode === 'one' && !stopLatch && !(globalThis.TuneAudioPlatform && TuneAudioPlatform.isAdShowing(document));
        if (!shouldLoop) {
            try {
                const videos = document.querySelectorAll ? document.querySelectorAll('video') : (video ? [video] : []);
                videos.forEach((v) => {
                    if (v.loop) v.loop = false;
                    if (typeof v.removeAttribute === 'function' && v.hasAttribute && v.hasAttribute('loop')) {
                        v.removeAttribute('loop');
                    }
                });
            } catch (e) {
                if (video) video.loop = false;
            }
            return;
        }
        if (video && !video.loop) video.loop = true;
    }

    function onVideoTimeUpdateForRepeat() {
        const video = getVideoElement();
        if (repeatMode !== 'one' || stopLatch) {
            if (video && video.loop) syncVideoLoop(video);
            return;
        }
        if (globalThis.TuneAudioPlatform && TuneAudioPlatform.isAdShowing(document)) {
            syncVideoLoop(video);
            return;
        }
        if (!video || video.paused) return;
        if (!video.loop) video.loop = true;
        // Restart slightly before the end so YouTube / YouTube Music's own
        // autoplay or playlist-advance listener never fires on `ended`.
        if (Number.isFinite(video.duration) && video.duration > 1 && (video.duration - video.currentTime) <= 0.35) {
            video.currentTime = 0;
            playIfAllowed(video, true);
        }
    }

    function onVideoEndedForRepeat(event) {
        if (repeatMode !== 'one' || stopLatch) return;
        if (globalThis.TuneAudioPlatform && TuneAudioPlatform.isAdShowing(document)) return;
        const video = getVideoElement();
        if (!video) return;
        if (event && typeof event.stopImmediatePropagation === 'function') event.stopImmediatePropagation();
        video.loop = true;
        video.currentTime = 0;
        playIfAllowed(video, true);
    }

    function onVideoBufferingEvent(event) {
        isBuffering = Boolean(event && event.type === 'waiting');
        broadcastPlaybackState();
    }

    function attachVideoPushListeners() {
        const video = getVideoElement();
        if (!video || video === pushVideoElement) {
            if (video) syncVideoLoop(video);
            return;
        }
        if (pushVideoElement) {
            pushEvents.forEach(evt => pushVideoElement.removeEventListener(evt, onVideoPushEvent));
            pushVideoElement.removeEventListener('timeupdate', onVideoTimeUpdateForRepeat);
            pushVideoElement.removeEventListener('ended', onVideoEndedForRepeat, true);
            pushVideoElement.removeEventListener('waiting', onVideoBufferingEvent);
            pushVideoElement.removeEventListener('canplay', onVideoBufferingEvent);
        }
        pushVideoElement = video;
        pushEvents.forEach(evt => {
            video.addEventListener(evt, onVideoPushEvent);
        });
        video.addEventListener('timeupdate', onVideoTimeUpdateForRepeat);
        video.addEventListener('ended', onVideoEndedForRepeat, true);
        video.addEventListener('waiting', onVideoBufferingEvent);
        video.addEventListener('canplay', onVideoBufferingEvent);
        syncVideoLoop(video);
    }

    let stopLatch = null;
    let modeChangeSource = 'manual';
    let speedChangeSource = 'manual';
    let volumeChangeSource = 'manual';

    // Manual-change fan-out. A manual mode, speed, or quality choice latches the
    // current video against any pending automatic decision. Declared here, ahead
    // of every caller, so a playback path can never reach it in its dead zone.
    const manualListeners = [];

    function notifyManualChange(kind) {
        for (const listener of manualListeners.slice()) {
            try { listener(kind); } catch (e) { /* one listener cannot break the rest */ }
        }
    }

    // Mode fan-out for page UI that follows Audio Mode (the timeline bookmarks
    // when they are set to hide while Audio Mode is off). Fires for every
    // source, including automation, which never writes storage.
    const modeListeners = [];

    function notifyModeChange() {
        for (const listener of modeListeners.slice()) {
            try { listener(audioModeEnabled); } catch (e) { /* one listener cannot break the rest */ }
        }
    }

    function setStopLatch(reason, generation) {
        stopLatch = { reason, generation };
        const video = getVideoElement();
        syncVideoLoop(video);
        if (video && !video.paused) video.pause();
    }

    function clearStopLatch() {
        stopLatch = null;
        syncVideoLoop();
    }

    function playIfAllowed(video, explicit = false) {
        if (!video) return Promise.resolve(false);
        if (explicit) clearStopLatch();
        if (stopLatch) return Promise.resolve(false);
        return Promise.resolve(video.play()).then(() => true, () => false);
    }

    chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
        if (request.action === 'toggleAudioMode') {
            if (audioModeEnabled) disableAudioMode('manual');
            else enableAudioMode(false, 'manual');
            sendResponse({ enabled: audioModeEnabled, qualityStatus: getQualityStatus() });
        } else if (request.action === 'getStatus') {
            sendResponse({ enabled: audioModeEnabled, hasPlayer: Boolean(getVideoElement()), playerId: usageStreamId, qualityStatus: getQualityStatus() });
        } else if (request.action === 'updateTheme') {
            updateOverlayTheme(request.backgroundType, request.backgroundValue);
            sendResponse({ success: true });
        } else if (request.action === 'updateLanguage') {
            currentLanguage = resolveLanguage(request.language);
            updateOverlayLanguage().then(() => sendResponse({ success: true }))
                .catch(err => sendResponse({ success: false, error: err.message }));
            return true;
        } else if (request.action === 'setPlaybackSpeed') {
            userSetSpeed = true;
            currentPlaybackSpeed = request.speed;
            globalUserSetSpeed = true;
            globalPlaybackSpeed = request.speed;
            speedChangeSource = 'manual';
            applyPlaybackSpeed();
            // Latches this video against a remembered channel speed, which
            // would otherwise be re-applied on the very next ratechange.
            notifyManualChange('speed');
            sendResponse({ success: true });
        } else if (request.action === 'getPlaybackState') {
            sendResponse(getPlaybackState());
        } else if (request.action === 'togglePlayback') {
            const video = getVideoElement();
            if (video) video.paused ? playIfAllowed(video, true) : video.pause();
            broadcastPlaybackState();
            sendResponse({ success: true, state: getPlaybackState() });
        } else if (request.action === 'play') {
            const video = getVideoElement();
            if (video) playIfAllowed(video, true);
            broadcastPlaybackState();
            sendResponse({ success: true, state: getPlaybackState() });
        } else if (request.action === 'pause') {
            const video = getVideoElement();
            if (video && !video.paused) video.pause();
            broadcastPlaybackState();
            sendResponse({ success: true, state: getPlaybackState() });
        } else if (request.action === 'seek') {
            const video = getVideoElement();
            if (video && request.time !== undefined) video.currentTime = request.time;
            broadcastPlaybackState();
            sendResponse({ success: true, state: getPlaybackState() });
        } else if (request.action === 'seekBy') {
            const video = getVideoElement();
            if (video && request.offset !== undefined) video.currentTime += request.offset;
            broadcastPlaybackState();
            sendResponse({ success: true, state: getPlaybackState() });
        } else if (request.action === 'setVolume') {
            if (request.volume !== undefined) {
                currentVolume = request.volume;
                volumeChangeSource = 'manual';
                applyStoredVolume(true);
            }
            broadcastPlaybackState();
            sendResponse({ success: true, state: getPlaybackState() });
        } else if (request.action === 'getVolume') {
            const video = getVideoElement();
            sendResponse({ volume: video ? readVolume(video) : 1, muted: video ? video.muted : false });
        } else if (request.action === 'setRepeatMode') {
            if (request.mode === 'one' || request.mode === 'off') {
                repeatMode = request.mode;
                attachVideoPushListeners();
                syncVideoLoop();
                broadcastPlaybackState();
                sendResponse({ success: true, repeatMode, state: getPlaybackState() });
            } else {
                sendResponse({ success: false, repeatMode });
            }
        } else if (request.action === 'previousTrack') {
            const nav = globalThis.TuneAudioPlatform ? TuneAudioPlatform.getNavigationControls(document, location) : null;
            if (nav && nav.canPrevious && nav.prevBtn) {
                nav.prevBtn.click();
                sendResponse({ success: true, state: getPlaybackState() });
            } else {
                sendResponse({ success: false, error: 'UNSUPPORTED_COMMAND' });
            }
        } else if (request.action === 'taApplyEffectiveActivation') {
            const eff = Boolean(request.effectiveEnabled);
            // Use source = 'session' so per-session activation/deactivation NEVER
            // mutates global chrome.storage.sync.audioMode across other tabs.
            if (eff && !audioModeEnabled) {
                enableAudioMode(false, 'session');
            } else if (!eff && audioModeEnabled) {
                if (request.qualityAction === 'restore' || request.qualityAction === 'restore_safe') {
                    if (request.restoreQuality) currentRestoreQuality = request.restoreQuality;
                }
                disableAudioMode('session');
            } else if (eff && request.qualityAction === 'apply' && request.targetQuality) {
                const video = getVideoElement();
                const player = document.getElementById('movie_player');
                if (player && player.setPlaybackQuality) {
                    setProgrammaticLock();
                    try { player.setPlaybackQuality(request.targetQuality); } catch (e) { /* ignore */ }
                }
                if (video) clickQualitySetting(video, request.targetQuality);
            } else if ((request.qualityAction === 'restore' || request.qualityAction === 'restore_safe') && request.restoreQuality) {
                currentRestoreQuality = request.restoreQuality;
                restoreQuality();
            }
            broadcastPlaybackState();
            sendResponse({ success: true, state: getPlaybackState() });
        } else if (request.action === 'nextTrack') {
            const nav = globalThis.TuneAudioPlatform ? TuneAudioPlatform.getNavigationControls(document, location) : null;
            if (nav && nav.canNext && nav.nextBtn) {
                nav.nextBtn.click();
                sendResponse({ success: true, state: getPlaybackState() });
            } else {
                sendResponse({ success: false, error: 'UNSUPPORTED_COMMAND' });
            }
        }
    });

    let enableRetries = 0;
    async function enableAudioMode(isRetry = false, source = 'manual') {
        if (!isRetry) audioModeGeneration++;
        const generation = audioModeGeneration;
        const sessionEnabled = () => audioModeEnabled && generation === audioModeGeneration;
        const wasEnabled = audioModeEnabled;
        audioModeEnabled = true;
        modeChangeSource = source;
        if (!wasEnabled) notifyModeChange();
        initAutoAdSkipper();
        setProgrammaticLock();

        if (!isRetry) {
            enableRetries = 0;
            userManuallyChangedQuality = false;
            injectYouTubeAPIHook();
        }

        const video = getVideoElement();
        if (!video) {
            if (enableRetries < 10) {
                enableRetries++;
                setTimeout(() => {
                    // Abort retry if audio mode was disabled while waiting.
                    if (sessionEnabled()) enableAudioMode(true, source);
                }, TIMING.RETRY_DELAY);
            }
            return;
        }
        enableRetries = 0;

        attachVideoPushListeners();
        video.style.opacity = '0';
        await createAudioModeOverlay();
        if (!sessionEnabled() || video !== getVideoElement()) return;

        const setQualityWhenReady = () => {
            if (video.readyState >= 2 && !video.paused) {
                // Verify audio mode is still enabled before applying quality.
                if (sessionEnabled()) setLowestQuality();
            } else {
                const playListener = () => {
                    setTimeout(() => {
                        if (sessionEnabled()) setLowestQuality();
                    }, TIMING.QUALITY_SET_DELAY);
                    video.removeEventListener('play', playListener);
                };
                video.addEventListener('play', playListener, { once: true });

                setTimeout(() => {
                    // Verify audio mode is still enabled before fallback quality change.
                    if (sessionEnabled()) setLowestQuality();
                }, TIMING.FALLBACK_TIMEOUT);
            }
        };

        setQualityWhenReady();

        if (source === 'manual' && chrome.runtime?.id) {
            try { chrome.storage.sync.set({ audioMode: true }); } catch (e) { }
        }
        startUsageTracking();
    }

    function disableAudioMode(source = 'manual') {
        audioModeGeneration++;
        clearTimeout(navigationTimer);
        navigationTimer = null;
        const wasEnabled = audioModeEnabled;
        audioModeEnabled = false;
        stopAutoAdSkipper();
        modeChangeSource = source;
        if (wasEnabled) notifyModeChange();
        if (source === 'manual') notifyManualChange('mode');
        const video = getVideoElement();
        if (video) video.style.opacity = '1';

        restoreQuality();

        const player = document.getElementById('movie_player');
        if (player) delete player.__audioModeQualityAttempted;

        if (video) {
            if (videoPlayHandler) {
                video.removeEventListener('play', videoPlayHandler);
                videoPlayHandler = null;
            }
            if (videoPauseHandler) {
                video.removeEventListener('pause', videoPauseHandler);
                videoPauseHandler = null;
            }
            if (videoTimeUpdateHandler) {
                video.removeEventListener('timeupdate', videoTimeUpdateHandler);
                video.removeEventListener('loadedmetadata', videoTimeUpdateHandler);
                videoTimeUpdateHandler = null;
            }
        }

        removeExistingOverlays();

        if (source === 'manual' && chrome.runtime?.id) {
            try { chrome.storage.sync.set({ audioMode: false }); } catch (e) { }
        }

        if (qualityCheckInterval) {
            clearInterval(qualityCheckInterval);
            qualityCheckInterval = null;
        }
        stopUsageTracking();
    }

    /**
     * UI Clicker: Multilingual & Regex-based
     * Always closes the settings menu on exit (including error and early-return paths)
     * so the player is never left in a half-open menu state that blocks native clicks.
     */
    const clickQualitySetting = async (video, qualityId = 'tiny') => {
        if (userManuallyChangedQuality) return;
        if (globalThis.TuneAudioPlatform && !TuneAudioPlatform.canUseQualityUiFallback(document)) return;
        const generation = audioModeGeneration;
        const isCurrent = () => generation === audioModeGeneration && video === getVideoElement();

        const wasPlaying = !video.paused;
        const currentTime = video.currentTime;

        const settingsPanel = document.querySelector('.ytp-settings-menu');
        const popup = document.querySelector('.ytp-popup');

        const originalPanelStyles = {};
        const originalPopupStyles = {};

        // Shared helper so every exit path closes the settings menu cleanly.
        // in this function (including early returns) to guarantee the menu
        // is always dismissed and never left in a state that blocks the gear button.
        const closeMenuAndUnlock = () => {
            // Close via Escape first
            const escapeEvent = new KeyboardEvent('keydown', {
                key: 'Escape', code: 'Escape', keyCode: 27, which: 27, bubbles: true, cancelable: true
            });
            document.dispatchEvent(escapeEvent);

            // Also close by clicking the settings button again if menu is still open
            const menu = document.querySelector('.ytp-settings-menu');
            if (menu && menu.style.display !== 'none' && menu.offsetParent !== null) {
                const settingsButton = document.querySelector('.ytp-settings-button');
                if (settingsButton) settingsButton.click();
            }

            // Re-lock after close so our own close action doesn't register as manual
            setTimeout(() => { programmaticQualityLock = Date.now(); }, 500);
        };

        const restoreUI = () => {
            if (settingsPanel) {
                settingsPanel.style.visibility = originalPanelStyles.visibility || '';
                settingsPanel.style.opacity = originalPanelStyles.opacity || '';
                settingsPanel.style.pointerEvents = originalPanelStyles.pointerEvents || '';
            }
            if (popup) {
                popup.style.visibility = originalPopupStyles.visibility || '';
                popup.style.opacity = originalPopupStyles.opacity || '';
                popup.style.pointerEvents = originalPopupStyles.pointerEvents || '';
            }
        };

        try {
            setProgrammaticLock();

            if (settingsPanel) {
                originalPanelStyles.visibility = settingsPanel.style.visibility;
                originalPanelStyles.opacity = settingsPanel.style.opacity;
                originalPanelStyles.pointerEvents = settingsPanel.style.pointerEvents;
                settingsPanel.style.visibility = 'hidden';
                settingsPanel.style.opacity = '0';
                settingsPanel.style.pointerEvents = 'none';
            }
            if (popup) {
                originalPopupStyles.visibility = popup.style.visibility;
                originalPopupStyles.opacity = popup.style.opacity;
                originalPopupStyles.pointerEvents = popup.style.pointerEvents;
                popup.style.visibility = 'hidden';
                popup.style.opacity = '0';
                popup.style.pointerEvents = 'none';
            }

            const settingsButton = document.querySelector('.ytp-settings-button');
            const canUseUi = !globalThis.TuneAudioPlatform || TuneAudioPlatform.canUseQualityUiFallback(document);
            // Early return must restore hidden styles so the menu is never left invisible.
            if (!settingsButton || !canUseUi) {
                restoreUI();
                return;
            }

            settingsButton.click();
            await delay(150);
            if (!isCurrent()) return;

            // Multilingual detection: Find the menu item based on common strings or regex matching resolutions (e.g. 480p)
            const qualityMenuItem = Array.from(document.querySelectorAll('.ytp-menuitem')).find(item => {
                const text = item.textContent.toLowerCase();
                return text.includes('quality') ||
                    text.includes('الجودة') ||
                    text.includes('calidad') ||
                    text.includes('qualité') ||
                    text.match(/\d{3,4}p/);
            });

            if (qualityMenuItem) {
                qualityMenuItem.click();
                await delay(300);
                if (!isCurrent()) return;

                const menuItems = Array.from(document.querySelectorAll('.ytp-menuitem'));
                const targetLabels = qualityMenuLabels(qualityId);
                const targetOption = menuItems.find(item =>
                    targetLabels.some(label => item.textContent.includes(label))
                );

                if (targetOption) {
                    setProgrammaticLock();
                    targetOption.click();
                } else {
                    if (qualityId === 'tiny' && menuItems.length > 0) {
                        setProgrammaticLock();
                        // Find the last item that has a 'p' (which is structurally the lowest resolution)
                        const pOptions = menuItems.filter(item => item.textContent.match(/\d{3,4}p/));
                        if (pOptions.length > 0) {
                            pOptions[pOptions.length - 1].click();
                        } else {
                            menuItems[menuItems.length - 1].click();
                        }
                    } else {
                        // Fallback: click Auto in whichever language the menu is in
                        const autoLabels = qualityMenuLabels('auto');
                        const autoOption = menuItems.find(item =>
                            autoLabels.some(label => item.textContent.includes(label))
                        );
                        if (autoOption) {
                            setProgrammaticLock();
                            autoOption.click();
                        }
                    }
                }

                await delay(200);
            }

            // Always close the settings menu whether or not qualityMenuItem matched.
            closeMenuAndUnlock();

            if (wasPlaying && video.paused) {
                video.currentTime = currentTime;
                playIfAllowed(video).then((played) => {
                    if (!played && !stopLatch) console.log('[TuneAudio] Could not resume playback');
                });
            }

        } catch (error) {
            console.error('[TuneAudio] Error in invisible UI interaction:', error);
            // Close the menu on the error path as well so native controls remain usable.
            closeMenuAndUnlock();
        } finally {
            closeMenuAndUnlock();
            restoreUI();
        }
    };

    const forceLowestQuality = (player, video) => {
        // Abort if audio mode was disabled before this handler ran.
        if (!audioModeEnabled) return;
        if (userManuallyChangedQuality) return;
        const generation = audioModeGeneration;
        const isCurrent = () => audioModeEnabled && generation === audioModeGeneration && video === getVideoElement();

        const applyAPI = () => {
            try {
                if (player.setPlaybackQualityRange) player.setPlaybackQualityRange('tiny', 'tiny');
                if (player.setPlaybackQuality) player.setPlaybackQuality('tiny');
                if (typeof player.setInternalQuality === 'function') player.setInternalQuality('tiny');
                if (player.playerInfo && player.playerInfo.setPlaybackQuality) player.playerInfo.setPlaybackQuality('tiny');
            } catch (e) { }
        }

        try {
            setProgrammaticLock();
            const wasPlaying = !video.paused;

            // Apply immediately
            applyAPI();

            // Aggressively re-apply for 2 seconds to defeat YouTube's startup adaptive engine
            let attempts = 0;
            const aggressiveLock = setInterval(() => {
                // Stop polling if audio mode was disabled mid-flight.
                if (!isCurrent() || userManuallyChangedQuality || attempts > 4) {
                    clearInterval(aggressiveLock);
                    return;
                }
                const currentQuality = player.getPlaybackQuality ? player.getPlaybackQuality() : 'unknown';
                if (currentQuality !== 'tiny' && currentQuality !== 'small') {
                    applyAPI();
                }
                attempts++;
            }, 500);

            // Give API 2.5 seconds to settle before attempting the UI click fallback
            setTimeout(() => {
                // Do not change quality if audio mode was disabled while waiting.
                if (!isCurrent()) return;

                const currentQuality = player.getPlaybackQuality ? player.getPlaybackQuality() : 'unknown';
                const isFirstAttempt = !player.__audioModeQualityAttempted;

                if (currentQuality !== 'tiny' && currentQuality !== 'small') {
                    if (isFirstAttempt) {
                        player.__audioModeQualityAttempted = true;
                        clickQualitySetting(video, 'tiny');
                        return;
                    }
                } else {
                    player.__audioModeQualityAttempted = true;
                }

                if (wasPlaying && video.paused) {
                    playIfAllowed(video).then((played) => {
                        if (!played && !stopLatch) console.log('[TuneAudio] Could not resume playback');
                    });
                }
            }, 2500);

        } catch (error) {
            console.error('[TuneAudio] Error setting quality:', error);
        }
    };

    const restoreQuality = () => {
        const generation = audioModeGeneration;
        const player = document.getElementById('movie_player');
        const video = getVideoElement();

        if (!player || !video) {
            setTimeout(() => {
                const p = document.getElementById('movie_player');
                const v = getVideoElement();
                if (p && v && !audioModeEnabled && generation === audioModeGeneration) doRestoreQuality(p, v);
            }, 200);
            return;
        }

        doRestoreQuality(player, video);
    };

    const doRestoreQuality = (player, video) => {
        setProgrammaticLock();
        userManuallyChangedQuality = false;

        try {
            const availableLevels = player.getAvailableQualityLevels ? player.getAvailableQualityLevels() : [];
            let target = currentRestoreQuality || 'hd720';

            // Fallback: degrade to auto if preferred quality not available on this video
            if (target !== 'auto' && availableLevels.length > 0 && !availableLevels.includes(target)) {
                target = 'auto';
            }

            if (player.setPlaybackQualityRange) player.setPlaybackQualityRange('auto', 'auto');
            if (player.setPlaybackQuality) player.setPlaybackQuality(target);

            clickQualitySetting(video, target);
        } catch (e) {
            console.error('[TuneAudio] Error restoring quality:', e);
        }
    };

    // Accounting buckets. Every tick is attributed at the moment it is counted,
    // to the UTC label the daily totals have always used AND to the local label
    // detailed history uses. A segment therefore never spans a local midnight,
    // and nothing is rebucketed by a later timezone change.
    const pendingBuckets = new Map();
    const FLUSH_INTERVAL = 30000;
    const usageStreamId = `stream-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
    let usageSequence = 0;
    let usageInFlight = null;
    let usageSending = false;
    let knownHistoryGeneration = null;

    function localDateLabel(at = new Date()) {
        const offset = at.getTimezoneOffset() * 60000;
        return new Date(at.getTime() - offset).toISOString().split('T')[0];
    }

    function accrueUsage(listened, active) {
        const at = new Date();
        const date = at.toISOString().split('T')[0];
        const localDate = localDateLabel(at);
        const key = `${date}|${localDate}`;
        const bucket = pendingBuckets.get(key) || { date, localDate, listened: 0, active: 0, lowQuality: 0 };
        bucket.listened += listened;
        bucket.active += active;
        if (getQualityStatus() === 'low') bucket.lowQuality += listened;
        pendingBuckets.set(key, bucket);
    }

    function currentChannelIdentity() {
        const state = globalThis.TuneAudioPlayback ? TuneAudioPlayback.getTargetState() : null;
        const metadata = state && state.metadata ? state.metadata : {};
        return {
            channelId: typeof metadata.channelId === 'string' ? metadata.channelId : null,
            channelName: typeof metadata.channelName === 'string' ? metadata.channelName : null
        };
    }

    function flushStatsToStorage() {
        if (usageSending || (!usageInFlight && pendingBuckets.size === 0)) return;
        if (!chrome.runtime?.id || !chrome.storage?.local) return;

        if (!usageInFlight) {
            const [key, bucket] = pendingBuckets.entries().next().value;
            if (bucket.listened === 0 && bucket.active === 0) { pendingBuckets.delete(key); return; }
            pendingBuckets.delete(key);
            usageInFlight = Object.assign({ sequence: ++usageSequence }, bucket, currentChannelIdentity());
        }
        const inFlight = usageInFlight;
        const playbackTarget = globalThis.TuneAudioPlayback
            ? TuneAudioPlayback.getTargetState()
            : { controllerId: 'unavailable', videoGeneration: 0 };
        const payload = {
            controllerId: playbackTarget.controllerId,
            videoGeneration: playbackTarget.videoGeneration,
            streamId: usageStreamId,
            sequence: inFlight.sequence,
            date: inFlight.date,
            localDate: inFlight.localDate,
            listenedSeconds: inFlight.listened,
            activeSeconds: inFlight.active
        };
        payload.lowQualitySeconds = inFlight.lowQuality;
        if (inFlight.channelId) payload.channelId = inFlight.channelId;
        if (inFlight.channelName) payload.channelName = inFlight.channelName;
        if (Number.isSafeInteger(knownHistoryGeneration)) payload.historyGeneration = knownHistoryGeneration;
        // Usage accounting must not throw out of its interval if TuneAudioCore
        // is unavailable; pending buckets remain queued for a later flush.
        if (!globalThis.TuneAudioCore) return;
        const message = TuneAudioCore.makeRequest('usageSegment', payload);
        usageSending = true;
        chrome.runtime.sendMessage(message, (result) => {
            const failed = chrome.runtime.lastError || !result || !result.ok;
            // On failure retain the exact payload and sequence. A later flush
            // retries it without folding newly accumulated time into that delta.
            if (!failed) {
                usageInFlight = null;
                // The background owns the history generation. Adopting the value
                // it reports is what makes a post-clear segment stale rather
                // than silently landing in a cleared dataset.
                if (result.data && Number.isSafeInteger(result.data.historyGeneration)) {
                    knownHistoryGeneration = result.data.historyGeneration;
                }
            }
            usageSending = false;
        });
    }

    let flushOnHideListener = null;

    function startUsageTracking() {
        if (usageTrackingInterval) return;

        usageTrackingInterval = setInterval(() => {
            if (!chrome.runtime?.id) {
                clearInterval(usageTrackingInterval);
                usageTrackingInterval = null;
                return;
            }

            const video = getVideoElement();
            if (!audioModeEnabled || !video) return;
            refreshQualityStatus();

            const listened = (!video.paused && !video.ended && video.readyState > 2) ? 5 : 0;
            accrueUsage(listened, 5);
        }, TIMING.USAGE_TRACKING_INTERVAL);

        qualityCheckInterval = setInterval(flushStatsToStorage, FLUSH_INTERVAL);

        // Registered once and reused. Toggling audio mode used to add another
        // anonymous listener on every enable, because stop clears the interval
        // that guards this function and nothing ever removed the old one.
        if (!flushOnHideListener) {
            flushOnHideListener = () => {
                if (document.hidden) flushStatsToStorage();
            };
            document.addEventListener('visibilitychange', flushOnHideListener);
        }
    }

    function stopUsageTracking() {
        flushStatsToStorage();
        if (usageTrackingInterval) {
            clearInterval(usageTrackingInterval);
            usageTrackingInterval = null;
        }
        if (qualityCheckInterval) {
            clearInterval(qualityCheckInterval);
            qualityCheckInterval = null;
        }
        if (flushOnHideListener) {
            document.removeEventListener('visibilitychange', flushOnHideListener);
            flushOnHideListener = null;
        }
    }

    // Source-aware adapter shared by timer, rule, queue, and fade handlers.
    // Automatic changes never overwrite the global user preferences.
    globalThis.TuneAudioController = Object.freeze({
        getVideo: getVideoElement,
        getState: getPlaybackState,
        getSources: () => ({ mode: modeChangeSource, speed: speedChangeSource, volume: volumeChangeSource }),
        // Page UI speaks the reader's chosen extension language, not the browser's.
        translate: (key) => t(key),
        isRtl: () => RTL_LANGUAGES.has(currentLanguage),
        setAudioVisualization,
        // Queue navigation only ever goes to a canonical watch URL rebuilt from
        // an 11-character video id, staying on YouTube or YouTube Music.
        navigateTo(videoId) {
            const built = globalThis.TuneAudioPlatform && TuneAudioPlatform.buildWatchUrl(videoId);
            const canonical = globalThis.TuneAudioCore && TuneAudioCore.parseVideoLink(built || `https://www.youtube.com/watch?v=${videoId}`);
            if (!canonical) return false;
            window.location.assign(built || canonical.url);
            return true;
        },
        onManualChange(listener) {
            if (typeof listener !== 'function') return () => {};
            manualListeners.push(listener);
            return () => {
                const index = manualListeners.indexOf(listener);
                if (index >= 0) manualListeners.splice(index, 1);
            };
        },
        isAudioMode: () => audioModeEnabled,
        onModeChange(listener) {
            if (typeof listener !== 'function') return () => {};
            modeListeners.push(listener);
            return () => {
                const index = modeListeners.indexOf(listener);
                if (index >= 0) modeListeners.splice(index, 1);
            };
        },
        setMode(enabled, source = 'automation') {
            if (enabled) return enableAudioMode(false, source);
            disableAudioMode(source);
            return Promise.resolve();
        },
        setSpeed(speed, source = 'automation') {
            if (!Number.isFinite(speed) || speed < 0.25 || speed > 2) return false;
            speedChangeSource = source;
            currentPlaybackSpeed = speed;
            userSetSpeed = true;
            applyPlaybackSpeed();
            return true;
        },
        // Leaves a channel's remembered speed for the reader's own preference.
        restoreGlobalSpeed() {
            if (speedChangeSource !== 'automation') return false;
            speedChangeSource = 'manual';
            currentPlaybackSpeed = globalPlaybackSpeed;
            userSetSpeed = globalUserSetSpeed;
            const video = getVideoElement();
            const target = globalUserSetSpeed ? globalPlaybackSpeed : 1;
            if (video && Math.abs(video.playbackRate - target) > 0.01) {
                isApplyingSpeed = true;
                video.playbackRate = target;
                setTimeout(() => { isApplyingSpeed = false; }, 100);
            }
            return true;
        },
        // A fade is temporary and measured on the element, so it writes the
        // element and leaves the reader's volume, which the page bridge
        // re-applies on every video, untouched.
        setVolume(volume, source = 'fade') {
            if (!Number.isFinite(volume) || volume < 0 || volume > 1) return false;
            volumeChangeSource = source;
            const video = getVideoElement();
            if (!video) return false;
            if (Math.abs(video.volume - volume) > 0.01) video.volume = volume;
            return true;
        },
        pause(reason = 'pro', generation = 0) { setStopLatch(reason, generation); },
        playExplicit() { return playIfAllowed(getVideoElement(), true); },
        clearStopLatch,
        hasStopLatch: () => Boolean(stopLatch)
    });
    let setQualityRetries = 0;
    function setLowestQuality() {
        // Do not apply quality if audio mode is no longer enabled.
        if (!audioModeEnabled) return;
        const generation = audioModeGeneration;

        const player = document.getElementById('movie_player');
        const video = getVideoElement();

        if (!player || !video) {
            if (setQualityRetries < 5) {
                setQualityRetries++;
                setTimeout(() => {
                    // Re-check audio mode when the retry timer fires.
                    if (audioModeEnabled && generation === audioModeGeneration) setLowestQuality();
                }, 1000);
            }
            return;
        }
        setQualityRetries = 0;
        forceLowestQuality(player, video);
    }

    function getOverlayContainer(video = getVideoElement()) {
        if (globalThis.TuneAudioPlatform) {
            const container = TuneAudioPlatform.getOverlayContainer(document, video);
            if (container) return container;
        }
        const player = document.getElementById('movie_player') || (video && video.closest && video.closest('.html5-video-player'));
        return player ||
            document.querySelector('.html5-video-container') ||
            (video && video.parentElement) ||
            document.querySelector('#player-container');
    }

    async function createAudioModeOverlay() {
        // Guard against an invalidated extension context before calling Chrome APIs.
        if (!chrome.runtime?.id) {
            console.warn('[TuneAudio] Extension context invalidated, skipping overlay creation');
            return;
        }

        removeExistingOverlays();

        const video = getVideoElement();
        const videoContainer = getOverlayContainer(video);

        if (!videoContainer) {
            console.warn('[TuneAudio] Video container not found for overlay');
            return;
        }

        audioModeOverlay = document.createElement('div');
        audioModeOverlay.id = 'TuneAudio-overlay';

        audioModeOverlay.innerHTML = `
    <div class="audio-mode-content">
      <h2 id="am-overlay-title"></h2>
      <p id="am-overlay-desc"></p>
      
      <div class="audio-visualizer">
        <span class="bar"></span>
        <span class="bar"></span>
        <span class="bar"></span>
        <span class="bar"></span>
        <span class="bar"></span>
      </div>
    </div>
    `;

        audioModeOverlay.querySelector('#am-overlay-title').textContent = t('activeTitle');
        refreshQualityStatus();

        if (getComputedStyle(videoContainer).position === 'static') {
            videoContainer.style.position = 'relative';
        }
        videoContainer.appendChild(audioModeOverlay);

        applyOverlayDirection();
        setAudioVisualization(audioVisualization);

        // Guard chrome.storage access in case the extension context is invalidated.
        if (chrome.runtime?.id) {
            try {
                chrome.storage.sync.get(['backgroundType', 'backgroundValue', 'thumbnailDefaultMigrated'], (result) => {
                    if (chrome.runtime.lastError) return;
                    // Preserve saved colors/presets/images when marking the
                    // migration. Only a missing preference gets the new default.
                    const needsThumbnailMigration = !result.thumbnailDefaultMigrated;
                    const type = result.backgroundType || (result.backgroundValue ? 'color' : 'thumbnail');
                    if (needsThumbnailMigration) {
                        chrome.storage.sync.set({
                            backgroundType: type || 'thumbnail',
                            backgroundValue: type === 'thumbnail' ? '' : result.backgroundValue,
                            thumbnailDefaultMigrated: true
                        });
                    }
                    updateOverlayTheme(type, result.backgroundValue);
                });
            } catch (error) { }
        }

        // Asynchronously ensure messages are loaded if translations need update
        loadMessages(currentLanguage).then(() => {
            if (audioModeOverlay) {
                const title = audioModeOverlay.querySelector('#am-overlay-title');
                const desc = audioModeOverlay.querySelector('#am-overlay-desc');
                if (title) title.textContent = t('activeTitle');
                refreshQualityStatus();
            }
        }).catch(() => {});

        const visualizer = audioModeOverlay.querySelector('.audio-visualizer');

        if (video && visualizer) {
            if (video.paused) visualizer.classList.add('paused');

            const updatePlayState = () => {
                video.paused ? visualizer.classList.add('paused') : visualizer.classList.remove('paused');
            };

            videoPlayHandler = updatePlayState;
            videoPauseHandler = updatePlayState;
            video.addEventListener('play', videoPlayHandler);
            video.addEventListener('pause', videoPauseHandler);
        }
    }

    // ===== Live audio visualizer =====
    // This belongs to the audio profile, not to the theme system. It paints
    // only analyser data from the already-authorized Web Audio graph and never
    // changes the overlay background or creates an interactive card.
    let audioVisualization = 'none';
    let audioVisualizerFrame = null;
    let audioVisualizerLastPaint = 0;

    function stopAudioVisualizer() {
        if (audioVisualizerFrame) cancelAnimationFrame(audioVisualizerFrame);
        audioVisualizerFrame = null;
        const canvas = audioModeOverlay && audioModeOverlay.querySelector('.ta-audio-canvas');
        if (canvas) canvas.remove();
        if (audioModeOverlay) audioModeOverlay.classList.remove('ta-audio-visualization');
    }

    // Creating or resuming an AudioContext after a refresh requires a trusted
    // page gesture. Until then, keep the selected style visibly alive with a
    // playback-timed preview. This uses no audio capture and is replaced by
    // real analyser samples as soon as attachAudioFromGesture() succeeds.
    function previewAnalysisFrame(style, timestamp) {
        const length = style === 'waveform' ? 160 : 72;
        const data = new Uint8Array(length);
        const video = getVideoElement();
        const playing = video && !video.paused && !video.ended;
        if (!playing) {
            data.fill(style === 'waveform' ? 128 : 34);
            return data;
        }
        const seconds = Number.isFinite(video.currentTime) ? video.currentTime : timestamp / 1000;
        if (style === 'waveform') {
            for (let i = 0; i < length; i++) {
                const carrier = Math.sin(seconds * 8 + i * .22);
                const shimmer = Math.sin(seconds * 3.2 + i * .057);
                data[i] = Math.round(128 + carrier * (18 + shimmer * 10));
            }
            return data;
        }
        for (let i = 0; i < length; i++) {
            const band = i / (length - 1);
            const envelope = .28 + .72 * Math.pow(Math.sin(seconds * (2.7 + band * 1.8) + i * .39) * .5 + .5, 1.8);
            const bassLift = Math.max(0, 1 - band * 2.2) * (.5 + .5 * Math.sin(seconds * 5.4));
            data[i] = Math.round(24 + Math.min(1, envelope * .72 + bassLift * .34) * 190);
        }
        return data;
    }

    function drawAudioVisualizer(timestamp) {
        audioVisualizerFrame = requestAnimationFrame(drawAudioVisualizer);
        if (timestamp - audioVisualizerLastPaint < 1000 / 30 || document.hidden) return;
        if (!audioModeOverlay || !['spectrum', 'waveform', 'radial', 'mirror', 'pulse', 'ribbon', 'aurora', 'halo'].includes(audioVisualization)) return stopAudioVisualizer();
        if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
        let data = globalThis.TuneAudioPlayback && TuneAudioPlayback.getAudioAnalysisFrame(audioVisualization);
        if (!data) data = previewAnalysisFrame(audioVisualization, timestamp);
        audioVisualizerLastPaint = timestamp;
        let canvas = audioModeOverlay.querySelector('.ta-audio-canvas');
        if (!canvas) {
            canvas = document.createElement('canvas');
            canvas.className = 'ta-audio-canvas';
            canvas.setAttribute('aria-hidden', 'true');
            audioModeOverlay.appendChild(canvas);
        }
        const rect = audioModeOverlay.getBoundingClientRect();
        const scale = Math.min(devicePixelRatio || 1, 2);
        const width = Math.max(1, Math.round(rect.width * scale));
        const height = Math.max(1, Math.round(rect.height * scale));
        if (canvas.width !== width || canvas.height !== height) { canvas.width = width; canvas.height = height; }
        const ctx = canvas.getContext('2d');
        ctx.clearRect(0, 0, width, height);
        ctx.strokeStyle = 'rgba(255,255,255,.78)';
        ctx.fillStyle = 'rgba(255,255,255,.3)';
        ctx.lineWidth = 2 * scale;
        if (audioVisualization === 'waveform') {
            ctx.beginPath();
            const step = Math.max(1, Math.floor(data.length / 160));
            let point = 0;
            for (let i = 0; i < data.length; i += step) {
                const x = point++ / Math.ceil(data.length / step) * width;
                const y = data[i] / 255 * height;
                if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
            }
            ctx.stroke();
        } else if (audioVisualization === 'radial') {
            const count = 72, cx = width / 2, cy = height / 2, radius = Math.min(width, height) * 0.18;
            ctx.beginPath();
            for (let i = 0; i < count; i++) {
                const value = data[Math.floor(i / count * data.length)] / 255;
                const angle = i / count * Math.PI * 2 - Math.PI / 2;
                const outer = radius + value * Math.min(width, height) * 0.16;
                ctx.moveTo(cx + Math.cos(angle) * radius, cy + Math.sin(angle) * radius);
                ctx.lineTo(cx + Math.cos(angle) * outer, cy + Math.sin(angle) * outer);
            }
            ctx.stroke();
        } else if (audioVisualization === 'mirror') {
            const count = 48, gap = 2 * scale, bar = width / count, center = height / 2;
            for (let i = 0; i < count; i++) {
                const value = data[Math.floor(i / count * data.length)] / 255;
                const h = Math.max(2 * scale, value * height * 0.34);
                const x = i * bar;
                ctx.fillRect(x, center - h, Math.max(1, bar - gap), h);
                ctx.fillRect(x, center, Math.max(1, bar - gap), h);
            }
        } else if (audioVisualization === 'pulse') {
            const cx = width / 2, cy = height / 2, size = Math.min(width, height);
            const samples = Math.min(24, data.length);
            let energy = 0;
            for (let i = 0; i < samples; i++) energy += data[i] / 255;
            energy /= samples || 1;
            for (let ring = 0; ring < 4; ring++) {
                const radius = size * (0.08 + ring * 0.075 + energy * 0.07);
                ctx.globalAlpha = 0.72 - ring * 0.14;
                ctx.beginPath();
                ctx.arc(cx, cy, radius, 0, Math.PI * 2);
                ctx.stroke();
            }
            ctx.globalAlpha = 1;
        } else if (audioVisualization === 'ribbon') {
            const count = 80;
            ctx.beginPath();
            ctx.moveTo(0, height);
            for (let i = 0; i < count; i++) {
                const value = data[Math.floor(i / (count - 1) * (data.length - 1))] / 255;
                const x = i / (count - 1) * width;
                const y = height - (height * 0.18 + value * height * 0.55);
                ctx.lineTo(x, y);
            }
            ctx.lineTo(width, height);
            ctx.closePath();
            ctx.globalAlpha = 0.42;
            ctx.fill();
            ctx.globalAlpha = 1;
            ctx.beginPath();
            for (let i = 0; i < count; i++) {
                const value = data[Math.floor(i / (count - 1) * (data.length - 1))] / 255;
                const x = i / (count - 1) * width;
                const y = height - (height * 0.18 + value * height * 0.55);
                if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
            }
            ctx.stroke();
        } else if (audioVisualization === 'aurora') {
            const count = 56;
            const gradient = ctx.createLinearGradient(0, 0, width, height);
            gradient.addColorStop(0, 'rgba(102, 255, 225, .9)');
            gradient.addColorStop(.5, 'rgba(143, 116, 255, .9)');
            gradient.addColorStop(1, 'rgba(255, 120, 205, .85)');
            ctx.strokeStyle = gradient;
            ctx.fillStyle = gradient;
            ctx.beginPath();
            for (let i = 0; i < count; i++) {
                const value = data[Math.floor(i / (count - 1) * (data.length - 1))] / 255;
                const x = i / (count - 1) * width;
                const y = height * .72 - value * height * .46;
                if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
            }
            ctx.lineTo(width, height);
            ctx.lineTo(0, height);
            ctx.closePath();
            ctx.globalAlpha = .28;
            ctx.fill();
            ctx.globalAlpha = 1;
            ctx.beginPath();
            for (let i = 0; i < count; i++) {
                const value = data[Math.floor(i / (count - 1) * (data.length - 1))] / 255;
                const x = i / (count - 1) * width;
                const y = height * .72 - value * height * .46;
                if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
            }
            ctx.stroke();
        } else if (audioVisualization === 'halo') {
            const count = 96, cx = width / 2, cy = height / 2, size = Math.min(width, height);
            let energy = 0;
            for (let i = 0; i < Math.min(20, data.length); i++) energy += data[i] / 255;
            energy /= Math.min(20, data.length) || 1;
            const base = size * (.14 + energy * .035);
            const glow = ctx.createRadialGradient(cx, cy, base * .12, cx, cy, base * 2.35);
            glow.addColorStop(0, 'rgba(255, 250, 213, .72)');
            glow.addColorStop(.3, 'rgba(255, 183, 98, .32)');
            glow.addColorStop(.68, 'rgba(205, 102, 255, .12)');
            glow.addColorStop(1, 'rgba(120, 97, 255, 0)');
            ctx.fillStyle = glow;
            ctx.beginPath();
            ctx.arc(cx, cy, base * 2.35, 0, Math.PI * 2);
            ctx.fill();
            ctx.lineCap = 'round';
            ctx.shadowColor = 'rgba(255, 184, 102, .72)';
            ctx.shadowBlur = 10 * scale;
            for (let layer = 0; layer < 3; layer++) {
                ctx.strokeStyle = ['rgba(255, 239, 183, .92)', 'rgba(255, 163, 104, .64)', 'rgba(205, 126, 255, .44)'][layer];
                ctx.lineWidth = (2.3 - layer * .45) * scale;
                ctx.beginPath();
                for (let i = 0; i <= count; i++) {
                    const value = data[Math.floor((i % count) / count * data.length)] / 255;
                    const angle = i / count * Math.PI * 2 - Math.PI / 2;
                    const radius = base + layer * size * .034 + value * size * (.055 + layer * .012);
                    const x = cx + Math.cos(angle) * radius;
                    const y = cy + Math.sin(angle) * radius;
                    if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
                }
                ctx.closePath();
                ctx.stroke();
            }
            ctx.shadowBlur = 0;
            ctx.lineCap = 'butt';
        } else {
            const count = 64, gap = 2 * scale, bar = width / count;
            for (let i = 0; i < count; i++) {
                const value = data[Math.floor(i / count * data.length)] / 255;
                const h = Math.max(2 * scale, value * height * 0.42);
                ctx.fillRect(i * bar, height - h, Math.max(1, bar - gap), h);
            }
        }
    }

    function setAudioVisualization(style) {
        audioVisualization = ['spectrum', 'waveform', 'radial', 'mirror', 'pulse', 'ribbon', 'aurora', 'halo'].includes(style) ? style : 'none';
        stopAudioVisualizer();
        if (!audioModeOverlay || audioVisualization === 'none' || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
        audioModeOverlay.classList.add('ta-audio-visualization');
        audioVisualizerFrame = requestAnimationFrame(drawAudioVisualizer);
    }

    function formatVideoTime(seconds) {
        if (isNaN(seconds)) return "0:00";
        const h = Math.floor(seconds / 3600);
        const m = Math.floor((seconds % 3600) / 60);
        const s = Math.floor(seconds % 60);

        const mStr = m.toString().padStart(h > 0 ? 2 : 1, '0');
        const sStr = s.toString().padStart(2, '0');

        if (h > 0) return `${h}:${mStr}:${sStr}`;
        return `${m}:${sStr}`;
    }

    const DEFAULT_BACKGROUND = 'linear-gradient(135deg, #0b0b0b 0%, #6b6b6b 100%)';
    let thumbnailRequestGeneration = 0;

    function clearBackgroundImage(overlay = audioModeOverlay) {
        if (!overlay) return;
        overlay.querySelectorAll('.am-background-image').forEach(image => image.remove());
        overlay.classList.remove('has-image');
    }

    function showBackgroundImage(overlay, image) {
        clearBackgroundImage(overlay);
        image.className = 'am-background-image';
        image.alt = '';
        image.setAttribute('aria-hidden', 'true');
        overlay.appendChild(image);
        overlay.classList.add('has-image');
    }

    function applyVideoThumbnailBackground(videoId) {
        const overlay = audioModeOverlay;
        const requestGeneration = ++thumbnailRequestGeneration;
        // maxresdefault is normally 1280×720; many uploads do not provide it,
        // so step down without ever leaving a broken image in the overlay.
        const qualities = ['maxresdefault', 'sddefault', 'hqdefault'];
        let qualityIndex = 0;

        overlay.style.background = DEFAULT_BACKGROUND;
        clearBackgroundImage(overlay);

        const tryNextQuality = () => {
            if (thumbnailRequestGeneration !== requestGeneration || audioModeOverlay !== overlay) return;
            if (qualityIndex >= qualities.length) return;
            const quality = qualities[qualityIndex++];
            const url = `https://i.ytimg.com/vi/${encodeURIComponent(videoId)}/${quality}.jpg`;
            const image = new Image();
            image.referrerPolicy = 'no-referrer';
            image.onload = () => {
                // Ignore an image that finished after the user changed videos,
                // disabled audio mode, or selected another background.
                if (thumbnailRequestGeneration !== requestGeneration || audioModeOverlay !== overlay) return;
                showBackgroundImage(overlay, image);
            };
            image.onerror = tryNextQuality;
            image.src = url;
        };

        tryNextQuality();
    }

    function updateOverlayTheme(type, value) {
        if (!audioModeOverlay) return;

        // Match the popup: thumbnail is the first-run default, while every
        // persisted background selection remains exactly as the reader chose it.
        if (!type) type = 'thumbnail';
        if (!value) value = DEFAULT_BACKGROUND;

        if (type === 'thumbnail') {
            // This is the same per-video artwork URL exposed to the popup. It is
            // resolved here rather than persisted, so the selection follows SPA
            // navigation without retaining a thumbnail from the previous video.
            const videoId = getCurrentVideoId();
            if (!videoId) {
                thumbnailRequestGeneration++;
                audioModeOverlay.style.background = DEFAULT_BACKGROUND;
                clearBackgroundImage();
                return;
            }
            applyVideoThumbnailBackground(videoId);
        } else if (type === 'image') {
            const generation = ++thumbnailRequestGeneration;
            const overlay = audioModeOverlay;
            overlay.style.background = DEFAULT_BACKGROUND;
            clearBackgroundImage(overlay);
            let url;
            try { url = new URL(value); } catch (e) { return; }
            if (url.protocol !== 'https:' || url.username || url.password) return;
            const image = new Image();
            image.referrerPolicy = 'no-referrer';
            image.onload = () => {
                if (generation === thumbnailRequestGeneration && audioModeOverlay === overlay) showBackgroundImage(overlay, image);
            };
            image.src = url.href;
        } else {
            thumbnailRequestGeneration++;
            audioModeOverlay.style.background = value;
            clearBackgroundImage();
        }
    }

    async function updateOverlayLanguage() {
        await loadMessages(currentLanguage);

        if (audioModeOverlay) {
            const title = audioModeOverlay.querySelector('#am-overlay-title');
            const desc = audioModeOverlay.querySelector('#am-overlay-desc');

            if (title) title.textContent = t('activeTitle');
            refreshQualityStatus();

            applyOverlayDirection();
        }
    }

    // Applies the remembered volume. `unmute` is opt-in: an explicit choice in the
    // popup should lift a mute, but silently restoring a preference on page load
    // must never unmute a video the user muted themselves.
    //
    // It goes through the page bridge, which sets it on YouTube's player. A
    // write to the element alone is invisible to YouTube, which then puts its
    // own volume back on the next video. The element write is only the
    // fallback for a page the bridge could not reach.
    function applyStoredVolume(unmute = false) {
        if (currentVolume === null) return false;
        const video = getVideoElement();
        if (!video) return false;

        if (apiHookState === 'injected') {
            window.postMessage({ type: 'TA_SET_VOLUME', volume: currentVolume, unmute }, window.location.origin);
            return true;
        }
        if (Math.abs(video.volume - currentVolume) > 0.01) {
            video.volume = currentVolume;
        }
        if (unmute && currentVolume > 0 && video.muted) {
            video.muted = false;
        }
        return true;
    }

    function readVolume(video) {
        return reportedPlayerVolume !== null ? reportedPlayerVolume : video.volume;
    }

    // The popup persists `volume` to sync storage, so restore it once the player
    // exists. This runs only on load: once set on the player, YouTube carries
    // the volume across videos itself, and the page bridge re-applies it on
    // each transition while leaving changes made with YouTube's own slider.
    function restoreStoredVolume(attempt = 0) {
        if (currentVolume === null) return;
        if (applyStoredVolume()) return;
        if (attempt >= 10) return;
        setTimeout(() => restoreStoredVolume(attempt + 1), TIMING.RETRY_DELAY);
    }

    function applyPlaybackSpeed() {
        if (!userSetSpeed) return;
        const video = getVideoElement();
        if (video && !isApplyingSpeed) {
            if (Math.abs(video.playbackRate - currentPlaybackSpeed) > 0.01) {
                isApplyingSpeed = true;
                video.playbackRate = currentPlaybackSpeed;
                setTimeout(() => { isApplyingSpeed = false; }, 100);
            }
        }
    }

    // Resolves the current video id across /watch, /embed/, /live/, /playlist,
    // and YouTube Music (where songs play across browse routes without ?v=).
    function getCurrentVideoId() {
        const bridged = globalThis.TuneAudioPlayback && TuneAudioPlayback.getTargetState().metadata?.videoId;
        if (bridged && /^[A-Za-z0-9_-]{11}$/.test(bridged)) return bridged;

        if (globalThis.TuneAudioPlatform) {
            const fromPlatform = TuneAudioPlatform.getMetadataFromDom(document, location, getVideoElement()).videoId;
            if (fromPlatform) return fromPlatform;
        }

        const fromQuery = new URLSearchParams(window.location.search).get('v');
        if (fromQuery) return fromQuery;

        const fromPath = window.location.pathname.match(/^\/(?:embed|live|shorts)\/([\w-]+)/);
        if (fromPath) return fromPath[1];

        try {
            const player = document.getElementById('movie_player');
            const data = player && player.getVideoData ? player.getVideoData() : null;
            if (data && data.video_id) return data.video_id;
        } catch (e) { }

        return null;
    }

    function getPlaybackState() {
        const video = getVideoElement();
        if (!video) return null;

        const domMeta = globalThis.TuneAudioPlatform
            ? TuneAudioPlatform.getMetadataFromDom(document, location, video)
            : { platform: 'youtube', videoId: null, title: 'YouTube Video', channelName: 'YouTube', thumbnailUrl: '' };
        const bridgedMeta = globalThis.TuneAudioPlayback ? TuneAudioPlayback.getTargetState().metadata : null;
        const videoId = getCurrentVideoId() || (bridgedMeta && bridgedMeta.videoId) || domMeta.videoId;
        const videoTitle = (bridgedMeta && bridgedMeta.title) || domMeta.title || 'YouTube Video';
        const channelName = (bridgedMeta && bridgedMeta.channelName) || domMeta.channelName || 'YouTube';
        const thumbnailUrl = domMeta.thumbnailUrl || (videoId ? `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg` : '');

        const watchUrl = (globalThis.TuneAudioPlatform && videoId && TuneAudioPlatform.buildWatchUrl(videoId, location)) || location.href;
        const nav = globalThis.TuneAudioPlatform ? TuneAudioPlatform.getNavigationControls(document, location) : { canPrevious: false, canNext: false };

        return {
            playerId: usageStreamId,
            platform: domMeta.platform || 'youtube',
            videoId: videoId || null,
            url: watchUrl,
            audioMode: audioModeEnabled,
            repeatMode,
            qualityStatus: getQualityStatus(),
            title: videoTitle,
            channel: channelName,
            thumbnail: thumbnailUrl,
            paused: video.paused,
            buffering: isBuffering && !video.paused,
            currentTime: video.currentTime,
            duration: video.duration,
            playbackSpeed: video.playbackRate,
            volume: readVolume(video),
            muted: video.muted,
            capabilities: {
                canPlayPause: true,
                canSeek: Number.isFinite(video.duration) && video.duration > 0,
                canSetVolume: true,
                canSetSpeed: true,
                canPrevious: Boolean(nav.canPrevious),
                canNext: Boolean(nav.canNext),
                canRepeat: true
            },
            sequence: ++sessionSequence,
            updatedAt: Date.now()
        };
    }

    // Read decoded media dimensions, not the requested quality or a successful
    // settings click. On YouTube Music audio-only tracks, no video stream is
    // decoded (videoHeight === 0) once media is ready.
    function getQualityStatus() {
        const video = getVideoElement();
        if (!audioModeEnabled || !video || video.readyState < 2) return 'unknown';
        if (!video.videoHeight) {
            return (globalThis.TuneAudioPlatform && TuneAudioPlatform.isYouTubeMusic()) ? 'low' : 'unknown';
        }
        return video.videoHeight <= 144 ? 'low' : 'high';
    }

    function refreshQualityStatus() {
        const desc = audioModeOverlay && audioModeOverlay.querySelector('#am-overlay-desc');
        if (desc) desc.textContent = t({ low: 'qualityLow', high: 'qualityHigh', unknown: 'qualityUnknown' }[getQualityStatus()]);
    }

    let lastUrl = location.href;

    // ===== AUTO SKIP ADS =====
    const SKIP_AD_SELECTORS = [
        // YouTube currently exposes the button as `skip-button:<id>`. Prefer
        // the action itself over its slot/container, whose synthetic click is
        // a no-op and used to stop the scan before the actual button was found.
        '#movie_player button[id^="skip-button"]',
        '#movie_player [id^="skip-button"][role="button"]',
        '#movie_player .ytp-skip-ad-button',
        '#movie_player .ytp-ad-skip-button',
        '#movie_player .ytp-ad-skip-button-modern',
        '#movie_player .ytp-ad-overlay-close-button',
        // Older player variants put the actionable element inside a wrapper.
        '#movie_player .ytp-ad-skip-button-slot',
        '#movie_player .ytp-ad-skip-button-container',
        '[id^="skip-button"]',
        'button[class*="ytp-skip-ad-button"]',
        'button[class*="ytp-ad-skip-button"]'
    ];

    let adSkipObserver = null;
    let adSkipInterval = null;
    let adSkipScanTimer = null;
    let lastSkipControl = null;
    let lastSkipAttemptAt = 0;
    const SKIP_ATTEMPT_COOLDOWN_MS = 750;

    function actionableSkipControl(candidate) {
        if (!candidate) return null;
        if (candidate.matches('button, [role="button"]')) return candidate;
        return candidate.querySelector('button, [role="button"]');
    }

    function visibleEnabledControl(control) {
        if (!control || control.disabled || control.getAttribute('aria-disabled') === 'true') return false;
        const style = window.getComputedStyle(control);
        if (style.display === 'none' || style.visibility === 'hidden' || style.pointerEvents === 'none') return false;
        const rect = control.getBoundingClientRect();
        return rect.width > 0 && rect.height > 0;
    }

    function hitTestSkipControl(control, rect) {
        if (typeof document.elementFromPoint !== 'function') return control;

        const x = rect.left + Math.min(Math.max(rect.width / 2, 1), Math.max(rect.width - 1, 1));
        const y = rect.top + Math.min(Math.max(rect.height / 2, 1), Math.max(rect.height - 1, 1));
        const hit = document.elementFromPoint(x, y);
        const hitControl = hit && typeof hit.closest === 'function'
            ? hit.closest('button, [role="button"]')
            : hit;

        if (!hitControl) return control;
        const related = hitControl === control
            || (typeof control.contains === 'function' && control.contains(hitControl))
            || (typeof hitControl.contains === 'function' && hitControl.contains(control));
        return related ? hitControl : control;
    }

    // Modern YouTube buttons are sometimes rendered inside a custom element.
    // Send the same pointer/mouse progression that a real press produces, then
    // invoke the element's native click as a final fallback.  Using the
    // hit-tested control matters: clicking its wrapper can be a no-op.
    function activateSkipControl(control) {
        const rect = control.getBoundingClientRect();
        const target = hitTestSkipControl(control, rect);
        const x = rect.left + rect.width / 2;
        const y = rect.top + rect.height / 2;
        const eventInit = { bubbles: true, cancelable: true, view: window, clientX: x, clientY: y, button: 0 };

        if (typeof target.dispatchEvent === 'function') {
            if (typeof window.PointerEvent === 'function') {
                target.dispatchEvent(new window.PointerEvent('pointerdown', { ...eventInit, pointerId: 1, pointerType: 'mouse', isPrimary: true }));
            }
            if (typeof window.MouseEvent === 'function') {
                target.dispatchEvent(new window.MouseEvent('mousedown', eventInit));
                if (typeof window.PointerEvent === 'function') {
                    target.dispatchEvent(new window.PointerEvent('pointerup', { ...eventInit, pointerId: 1, pointerType: 'mouse', isPrimary: true }));
                }
                target.dispatchEvent(new window.MouseEvent('mouseup', eventInit));
            }
        }

        if (typeof target.click === 'function') {
            target.click();
        } else if (typeof target.dispatchEvent === 'function' && typeof window.MouseEvent === 'function') {
            target.dispatchEvent(new window.MouseEvent('click', eventInit));
        }
        return target;
    }

    function skipAdIfAvailable() {
        if (!audioModeEnabled) return false;
        for (const selector of SKIP_AD_SELECTORS) {
            const candidates = document.querySelectorAll(selector);
            for (const candidate of candidates) {
                const button = actionableSkipControl(candidate);
                if (!visibleEnabledControl(button)) continue;
                const now = Date.now();
                if (button === lastSkipControl && now - lastSkipAttemptAt < SKIP_ATTEMPT_COOLDOWN_MS) continue;
                try {
                    activateSkipControl(button);
                    lastSkipControl = button;
                    lastSkipAttemptAt = now;
                    console.log('[TuneAudio] Auto-skip attempted');
                    return true;
                } catch (e) {
                    // A player re-render can detach a control between matching
                    // and clicking it; keep scanning the remaining candidates.
                }
            }
        }
        return false;
    }

    function initAutoAdSkipper() {
        if (!audioModeEnabled) return;
        skipAdIfAvailable();

        if (!adSkipInterval) {
            adSkipInterval = setInterval(skipAdIfAvailable, 1000);
        }

        if (!adSkipObserver && typeof MutationObserver !== 'undefined') {
            const targetNode = document.querySelector('.html5-video-player') || document.body;
            if (targetNode) {
                adSkipObserver = new MutationObserver(() => {
                    if (adSkipScanTimer) return;
                    adSkipScanTimer = setTimeout(() => {
                        adSkipScanTimer = null;
                        skipAdIfAvailable();
                    }, 100);
                });
                adSkipObserver.observe(targetNode, { childList: true, subtree: true });
            }
        }
    }

    function stopAutoAdSkipper() {
        clearInterval(adSkipInterval);
        clearTimeout(adSkipScanTimer);
        adSkipInterval = adSkipScanTimer = null;
        if (adSkipObserver) adSkipObserver.disconnect();
        adSkipObserver = null;
        lastSkipControl = null;
    }

    function handleNavigation() {
        const url = location.href;
        if (url !== lastUrl) {
            lastUrl = url;
            nativeSpeedGestureUntil = 0;
            const generation = ++audioModeGeneration;
            clearTimeout(navigationTimer);
            clearVideoCache();
            stopAutoAdSkipper();
            if (audioModeEnabled) initAutoAdSkipper();

            setProgrammaticLock();
            userManuallyChangedQuality = false;

            if (audioModeEnabled) {
                navigationTimer = setTimeout(() => {
                    navigationTimer = null;
                    if (audioModeEnabled && generation === audioModeGeneration && location.href === url) {
                        enableAudioMode(false, 'navigation');
                    }
                }, TIMING.RETRY_DELAY);
            }

            setTimeout(attachVideoPushListeners, TIMING.RETRY_DELAY + 500);
            skipAdIfAvailable();
        }
    }

    function initNavigationObserver() {
        document.addEventListener('yt-navigate-finish', handleNavigation);
        window.addEventListener('popstate', handleNavigation);

        // Native menu choices and YouTube's < / > shortcuts are explicit user
        // input. Automatic rate resets during loading have no such gesture.
        const noteSpeedGesture = (event) => {
            if (!event.isTrusted) return;
            const menu = event.target.closest && event.target.closest('.ytp-settings-menu');
            const shortcut = event.type === 'keydown' && ['<', '>'].includes(event.key) &&
                !event.target.closest?.('input, textarea, [contenteditable="true"]');
            if (menu || shortcut) nativeSpeedGestureUntil = Date.now() + 1500;
        };
        document.addEventListener('click', noteSpeedGesture, true);
        document.addEventListener('keydown', noteSpeedGesture, true);

        const speedEnforcementEvents = ['play', 'loadedmetadata', 'loadeddata', 'canplay'];

        speedEnforcementEvents.forEach(eventName => {
            document.addEventListener(eventName, (e) => {
                if (!userSetSpeed) return;
                if (e.target.tagName === 'VIDEO') setTimeout(applyPlaybackSpeed, 150);
            });
        });

        document.addEventListener('ratechange', (e) => {
            if (e.target.tagName === 'VIDEO' && Date.now() <= nativeSpeedGestureUntil &&
                Number.isFinite(e.target.playbackRate) && e.target.playbackRate > 0 && e.target.playbackRate <= 16 &&
                Math.abs(e.target.playbackRate - currentPlaybackSpeed) > 0.01) {
                currentPlaybackSpeed = e.target.playbackRate;
                globalPlaybackSpeed = currentPlaybackSpeed;
                userSetSpeed = globalUserSetSpeed = true;
                speedChangeSource = 'manual';
                notifyManualChange('speed');
                if (chrome.runtime?.id) chrome.storage.sync.set({ playbackSpeed: currentPlaybackSpeed, userSetSpeed: true });
                broadcastPlaybackState();
                return;
            }
            if (!userSetSpeed) return;
            if (e.target.tagName === 'VIDEO' && !isApplyingSpeed) {
                if (Math.abs(e.target.playbackRate - currentPlaybackSpeed) > 0.01) {
                    setTimeout(() => {
                        const video = getVideoElement();
                        if (video && Math.abs(video.playbackRate - currentPlaybackSpeed) > 0.01) {
                            applyPlaybackSpeed();
                        }
                    }, 200);
                }
            }
        });
    }

    initNavigationObserver();

    setTimeout(attachVideoPushListeners, 1500);

    window.addEventListener('beforeunload', () => stopUsageTracking());

    // Listening tools wiring runs LAST, after every binding above is initialised.
    // attach() reaches back into this script through the controller, so running
    // it earlier can reach bindings still in their temporal dead zone. attach()
    // must still precede the page hook, so the bridge listener exists before
    // inject.js posts its first message.
    let lastTrackedVideoId = null;
    try {
        if (globalThis.TuneAudioPlayback) {
            TuneAudioPlayback.attach(globalThis.TuneAudioController);
            // YouTube Music changes songs without changing the URL; react to
            // bridged videoId changes so overlay artwork, quality, and popup
            // state stay in sync on both platforms.
            TuneAudioPlayback.onPlayerChange(() => {
                const videoId = TuneAudioPlayback.getTargetState().metadata?.videoId || null;
                if (videoId && videoId !== lastTrackedVideoId) {
                    lastTrackedVideoId = videoId;
                    userManuallyChangedQuality = false;
                    if (audioModeEnabled && audioModeOverlay) {
                        chrome.storage.sync.get(['backgroundType', 'backgroundValue'], (res) => {
                            if (!chrome.runtime.lastError && audioModeEnabled && audioModeOverlay) {
                                updateOverlayTheme(res.backgroundType, res.backgroundValue);
                            }
                        });
                        setLowestQuality();
                    }
                    broadcastPlaybackState();
                }
            });
        }
    } catch (e) {
        console.log('[TuneAudio] Playback controller unavailable:', e && e.message);
    }
    try {
        if (globalThis.TuneAudioBookmarksPage) TuneAudioBookmarksPage.attach(globalThis.TuneAudioController);
    } catch (e) {
        console.log('[TuneAudio] Timeline bookmarks unavailable:', e && e.message);
    }
    try {
        if (window === window.top && globalThis.TuneAudioFloatMenu) {
            TuneAudioFloatMenu.attach(globalThis.TuneAudioController);
        }
    } catch (e) {
        console.log('[TuneAudio] Float menu unavailable:', e && e.message);
    }
    injectYouTubeAPIHook();
}
