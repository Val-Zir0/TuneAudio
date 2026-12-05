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

// Popup script for TuneAudio extension

const audioToggle = document.getElementById('audioToggle');
// const statusText = document.getElementById('status-text'); // Removed
// const toggleSection = document.querySelector('.toggle-section'); // Removed 
const langSelect = document.getElementById('lang-select');
const speedSelect = document.getElementById('speed-select');
const restoreQualitySelect = document.getElementById('restore-quality-select');

// Music Player Elements
const musicPlayer = document.getElementById('musicPlayer');
const amThumbnail = document.getElementById('am-thumbnail-img');
const amPlaceholder = document.getElementById('am-placeholder-art');
const amTitle = document.getElementById('am-video-title');
const amChannel = document.getElementById('am-channel-name');
const amProgressBar = document.getElementById('am-progress-bar');
const amProgressFill = document.getElementById('am-progress-fill');
const amCurrentTime = document.getElementById('am-current-time');
const amTotalTime = document.getElementById('am-total-time');
const amPlayPauseBtn = document.getElementById('am-play-pause-btn');

// Locales that ship a full messages.json. Keep in sync with _locales/ and with
// the <option> list in popup.html.
const SUPPORTED_LANGUAGES = ['en', 'ar', 'es', 'pt', 'fr', 'hi', 'id'];
const RTL_LANGUAGES = new Set(['ar']);

// Maps a browser UI language ("pt-BR", "es-419") onto a locale we actually ship,
// falling back to English for anything unrecognized.
function resolveLanguage(uiLanguage) {
    const base = String(uiLanguage || '').toLowerCase().split('-')[0];
    return SUPPORTED_LANGUAGES.includes(base) ? base : 'en';
}

// Current language and loaded messages
let currentLang = 'en';
let loadedMessages = {};
// Global Tab ID for the target YouTube tab
let targetTabId = null;
let targetPlayerId = null;
let connectionState = 'playerConnecting';
let connectionGeneration = 0;
const playerTarget = document.getElementById('player-target');

function setConnectionState(state) {
    connectionState = state;
    const connected = state === 'connected';
    audioToggle.disabled = !connected;
    document.getElementById('player-connection').hidden = connected;
    document.getElementById('player-connection-message').textContent = connected ? '' : t(state);
    const action = document.getElementById('player-connection-action');
    action.hidden = connected || state === 'playerConnecting';
    action.textContent = t(state === 'playerNone' ? 'openYoutube' : 'retryPlayer');
    if (!connected) {
        musicPlayer.classList.add('hidden');
        amPlayPauseBtn.disabled = true;
        amProgressBar.disabled = true;
    }
}


// Chrome's chrome.* APIs return promises; Firefox's chrome.* alias is callback-only
// and returns undefined, so awaiting it there yields undefined instead of a result.
// Passing a callback is accepted by both engines, so we always pass one and also
// chain the return value when it happens to be a thenable. Whichever settles first
// wins; the later resolve is a no-op.
function callApi(fn, thisArg, ...args) {
    return new Promise((resolve, reject) => {
        let returned;
        try {
            returned = fn.call(thisArg, ...args, (result) => {
                const err = chrome.runtime.lastError;
                if (err) reject(new Error(err.message));
                else resolve(result);
            });
        } catch (err) {
            reject(err);
            return;
        }
        if (returned && typeof returned.then === 'function') {
            returned.then(resolve, reject);
        }
    });
}

function safeSyncSet(items, callback) {
    try {
        chrome.storage.sync.set(items, () => {
            void chrome.runtime.lastError;
            if (typeof callback === 'function') callback();
        });
    } catch (e) {
        if (typeof callback === 'function') callback();
    }
}

const queryTabs = (query) => callApi(chrome.tabs.query, chrome.tabs, query);
const sendToTab = (tabId, message) => callApi(chrome.tabs.sendMessage, chrome.tabs, tabId, message, { frameId: 0 });

// Helper function to get translated messages
function t(messageName) {
    // First try to get from loaded messages (for custom language selection)
    if (loadedMessages[messageName] && loadedMessages[messageName].message) {
        return loadedMessages[messageName].message;
    }
    // Fallback to chrome.i18n if not loaded yet
    return chrome.i18n.getMessage(messageName) || messageName;
}

// Load messages for a specific language
async function loadMessages(lang) {
    try {
        const url = chrome.runtime.getURL(`_locales/${lang}/messages.json`);
        const response = await fetch(url);
        const messages = await response.json();
        loadedMessages = messages;
        currentLang = lang;
        return messages;
    } catch (error) {
        console.error(`Failed to load messages for ${lang}:`, error);
        return null;
    }
}

async function setLanguage(lang, persist = true) {
    // Load messages for the selected language
    const messages = await loadMessages(lang);
    currentLang = lang;

    // Update direction
    document.body.dir = RTL_LANGUAGES.has(lang) ? 'rtl' : 'ltr';

    const developerLink = document.getElementById('developer-link');
    if (developerLink) {
        developerLink.href = 'https://github.com/Val-Zir0/TuneAudio';
    }

    if (langSelect) langSelect.value = lang;

    // Update all elements with data-i18n
    document.querySelectorAll('[data-i18n]').forEach(el => {
        const key = el.getAttribute('data-i18n');
        const translation = t(key);
        if (translation) {
            el.textContent = translation;
        }
    });

    // Tooltips carry their own attribute, since these elements have no text node
    // to replace.
    document.querySelectorAll('[data-i18n-title]').forEach(el => {
        const translation = t(el.getAttribute('data-i18n-title'));
        if (translation) {
            el.title = translation;
        }
    });

    // Keep accessible names and form hints in the selected popup language too.
    document.querySelectorAll('[data-i18n-aria-label]').forEach(el => {
        const translation = t(el.getAttribute('data-i18n-aria-label'));
        if (translation) {
            el.setAttribute('aria-label', translation);
        }
    });
    document.querySelectorAll('[data-i18n-placeholder]').forEach(el => {
        const translation = t(el.getAttribute('data-i18n-placeholder'));
        if (translation) {
            el.placeholder = translation;
        }
    });

    // Listening feature pages render both static and dynamic content through their
    // own helper. Give it the same locale selected for the rest of the popup.
    if (messages && globalThis.TuneAudioPopup?.setLocale) {
        await globalThis.TuneAudioPopup.setLocale(messages);
    }
    if (messages && globalThis.TuneAudioPlayerMenu?.setLocale) {
        globalThis.TuneAudioPlayerMenu.setLocale(messages);
    }
    if (messages && globalThis.TuneAudioMultiPlayer?.setLocale) {
        globalThis.TuneAudioMultiPlayer.setLocale(messages);
    }
    if (messages && globalThis.TuneAudioSessionManager?.setLocale) {
        globalThis.TuneAudioSessionManager.setLocale(messages);
    }

    // Update placeholders
    const urlInput = document.getElementById('custom-image-url');
    if (urlInput) {
        urlInput.placeholder = 'https://example.com/image.jpg';
    }

    // Update dynamic status text if needed
    if (targetTabId) {
        updateUI(audioToggle.checked);
        requestPlaybackState();
    }
    setConnectionState(connectionState);
    updateStats(); // Refresh stats to apply new units
    updateShortcutDisplay();

    // Save preference only when changed by the user (avoid wasting sync write quota on popup open)
    if (persist) {
        safeSyncSet({ language: lang });
    }

    // Broadcast to target tab
    if (targetTabId) {
        sendToTab(targetTabId, {
            action: 'updateLanguage',
            language: lang
        }).catch(() => {
            // Ignore errors if content script is not ready
        });
    }
}

// Initialize Language
chrome.storage.sync.get(['language'], (result) => {
    // Use stored language preference, or detect from browser. A stored value from
    // an older build is still run through the resolver so an unshipped locale
    // can never leave the popup with empty strings.
    setLanguage(resolveLanguage(result.language || chrome.i18n.getUILanguage()), false);

    // Initialize Speed
    chrome.storage.sync.get(['playbackSpeed'], (res) => {
        const speed = res.playbackSpeed || 1;
        if (speedSelect) {
            speedSelect.value = speed;
        }
    });
});


// Language Selection Handler
if (langSelect) {
    langSelect.addEventListener('change', (e) => {
        setLanguage(resolveLanguage(e.target.value));
    });
}


// ===== NEW TAB DISCOVERY LOGIC =====

// Surfaces the content script is registered for. Keep in sync with the
// content_scripts matches in manifest.json and YT_SURFACE_PATTERNS in background.js.
// Embeds are deliberately absent: an embedded player lives in an iframe whose parent
// tab URL is the host site, so it can never be discovered by tab URL.
const YT_TAB_PATTERNS = [
    "https://www.youtube.com/watch*",
    "https://www.youtube.com/live/*",
    "https://www.youtube.com/playlist*",
    "https://music.youtube.com/*"
];
const YT_TAB_REGEX = /^https:\/\/(?:www\.youtube\.com\/(?:watch(?:[?#]|$)|live\/|playlist(?:[?#]|$))|music\.youtube\.com\/)/;

async function findTargetTab() {
    const [[activeTab], tabs] = await Promise.all([
        queryTabs({ active: true, currentWindow: true }), queryTabs({ url: YT_TAB_PATTERNS })
    ]);
    tabs.sort((a, b) => Number(Boolean(b.audible)) - Number(Boolean(a.audible)));
    const eligible = tabs.filter(tab => YT_TAB_REGEX.test(tab.url || ''));
    document.getElementById('player-target-row').hidden = eligible.length < 2;
    playerTarget.replaceChildren(...eligible.map(tab => {
        const option = document.createElement('option');
        option.value = String(tab.id);
        option.textContent = tab.title || tab.url;
        return option;
    }));
    const chosen = eligible.find(tab => tab.id === targetTabId) ||
        eligible.find(tab => tab.id === activeTab?.id) || eligible[0] || null;
    if (chosen) playerTarget.value = String(chosen.id);
    return chosen;
}

function syncSelectionUI(tabId) {
    const normalized = Number.isInteger(tabId) ? tabId : null;
    if (playerTarget && normalized !== null) {
        const strId = String(normalized);
        if (Array.from(playerTarget.options).some((opt) => opt.value === strId) && playerTarget.value !== strId) {
            playerTarget.value = strId;
        }
    }
    if (globalThis.TuneAudioSessionManager?.setSelectedTabId) {
        globalThis.TuneAudioSessionManager.setSelectedTabId(normalized);
    }
}

function selectPlayerSession(tabId) {
    const normalized = Number.isInteger(tabId) ? tabId : null;
    if (normalized === null) return;
    if (normalized === targetTabId && connectionState === 'connected') {
        syncSelectionUI(normalized);
        return;
    }
    syncSelectionUI(normalized);
    connectToPlayer(normalized);
}

async function connectToPlayer(tabId = null) {
    const generation = ++connectionGeneration;
    targetPlayerId = null;
    setConnectionState('playerConnecting');
    try {
        const tab = tabId ? { id: tabId } : await findTargetTab();
        if (generation !== connectionGeneration) return;
        targetTabId = tab?.id || null;
        if (!tab) {
            syncSelectionUI(null);
            setConnectionState('playerNone');
            return;
        }
        syncSelectionUI(targetTabId);
        const response = await sendToTab(tab.id, { action: 'getStatus' });
        if (generation !== connectionGeneration) return;
        if (!response || response.hasPlayer === false) throw new Error('player unavailable');
        targetPlayerId = response.playerId || null;
        syncSelectionUI(targetTabId);
        setConnectionState('connected');
        requestPlaybackState();
    } catch (error) {
        if (generation === connectionGeneration) setConnectionState('playerUnavailable');
    }
    startPlaybackPolling();
}

chrome.storage.sync.get({ restoreQuality: 'hd720' }, result => {
    if (restoreQualitySelect) restoreQualitySelect.value = result.restoreQuality;
});
connectToPlayer();
playerTarget.addEventListener('change', () => {
    const nextTabId = Number(playerTarget.value);
    if (Number.isInteger(nextTabId)) selectPlayerSession(nextTabId);
});
if (globalThis.TuneAudioSessionManager?.onSelectSession) {
    globalThis.TuneAudioSessionManager.onSelectSession((session) => {
        if (session && Number.isInteger(session.tabId)) {
            selectPlayerSession(session.tabId);
        }
    });
}
document.getElementById('player-connection-action').addEventListener('click', () => {
    if (!targetTabId) {
        chrome.tabs.create({ url: 'https://www.youtube.com/' });
    } else {
        injectContentScript(targetTabId);
        connectToPlayer(targetTabId);
    }
});
chrome.tabs.onRemoved?.addListener(tabId => {
    if (tabId === targetTabId) { targetTabId = null; connectToPlayer(); }
});
chrome.tabs.onUpdated?.addListener((tabId, change, tab) => {
    if (change.url && tabId === targetTabId) {
        targetTabId = null;
        connectToPlayer(YT_TAB_REGEX.test(change.url) ? tabId : null);
    } else if (!targetTabId && YT_TAB_REGEX.test(tab.url || '')) connectToPlayer();
});

// Same files and order as CONTENT_SCRIPT_FILES in background.js, which mirrors
// the manifest registration. Keep the three in sync.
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

// Brings a tab without a live content script up in place. Reloading instead
// would restart the video the reader is watching. The styles go in first,
// because content.js may build the overlay during its synchronous setup.
function injectContentScript(tabId) {
    if (!chrome.scripting || !chrome.scripting.insertCSS || !chrome.scripting.executeScript) return;
    chrome.scripting.insertCSS({ target: { tabId }, files: ['src/styles/overlay.css', 'src/styles/float-menu.css'] }, () => {
        const cssError = chrome.runtime.lastError;
        if (cssError) {
            console.log('Could not inject overlay styles:', cssError.message);
            return;
        }
        chrome.scripting.executeScript({ target: { tabId }, files: CONTENT_SCRIPT_FILES }, () => {
            const scriptError = chrome.runtime.lastError;
            if (scriptError) console.log('Could not inject content script:', scriptError.message);
        });
    });
}

// Global Audio Mode toggle: strictly bound to chrome.storage.sync.audioMode
// (never overwritten by an individual tab's per-session enabled state).
chrome.storage.sync.get({ audioMode: true }, (res) => {
    if (!chrome.runtime.lastError && typeof res.audioMode === 'boolean') {
        updateUI(res.audioMode);
    }
});

if (chrome.storage && chrome.storage.onChanged) {
    chrome.storage.onChanged.addListener((changes, areaName) => {
        if (areaName === 'sync' && changes.audioMode && typeof changes.audioMode.newValue === 'boolean') {
            updateUI(changes.audioMode.newValue);
        }
    });
}

if (chrome.runtime && chrome.runtime.onMessage) {
    chrome.runtime.onMessage.addListener((message) => {
        if (message && message.action === 'taSessionsChanged' && typeof message.globalEnabled === 'boolean') {
            updateUI(message.globalEnabled);
        }
    });
}

// Handle global toggle change
audioToggle.addEventListener('change', () => {
    const enabled = audioToggle.checked;
    safeSyncSet({ audioMode: enabled }, () => {
        updateUI(enabled);
        if (targetTabId) requestPlaybackState();
    });
});


// Restore Quality Selection Logic
if (restoreQualitySelect) {
    restoreQualitySelect.addEventListener('change', (e) => {
        const quality = e.target.value;
        safeSyncSet({ restoreQuality: quality }, () => {
            updateStats();
        });
    });
}


// Speed Slider Logic
if (speedSelect) {
    speedSelect.addEventListener('change', (e) => {
        const speed = parseFloat(e.target.value);

        // Save to storage
        safeSyncSet({ playbackSpeed: speed, userSetSpeed: true });

        // Send to target tab
        if (targetTabId) {
            sendToTab(targetTabId, {
                action: 'setPlaybackSpeed',
                speed: speed
            }).catch(() => setConnectionState('playerUnavailable'));
        }
    });
}

// Volume Control Logic
const volumeSelect = document.getElementById('volume-select');
if (volumeSelect) {
    // Initialize Volume
    chrome.storage.sync.get(['volume'], (res) => {
        const volume = res.volume !== undefined ? res.volume : 1;
        volumeSelect.value = volume;
    });

    volumeSelect.addEventListener('change', (e) => {
        const volume = parseFloat(e.target.value);

        // Save to storage
        safeSyncSet({ volume: volume });

        // Send to target tab
        if (targetTabId) {
            sendToTab(targetTabId, {
                action: 'setVolume',
                volume: volume
            }).catch(() => setConnectionState('playerUnavailable'));
        }
    });
}


// ===== MUSIC PLAYER LOGIC =====

function requestPlaybackState() {
    if (!targetTabId) return;
    const requestedTabId = targetTabId;
    const requestedGeneration = connectionGeneration;
    chrome.tabs.sendMessage(requestedTabId, { action: 'getPlaybackState' }, { frameId: 0 }, (response) => {
        if (requestedTabId !== targetTabId || requestedGeneration !== connectionGeneration) return;
        if (!chrome.runtime.lastError && response) {
            setConnectionState('connected');
            updateMusicPlayerUI(response);
        } else {
            // Hide player if no content script response (not on YouTube or error)
            setConnectionState('playerUnavailable');
        }
    });
}

let playbackPollInterval = null;
function startPlaybackPolling() {
    // Reduced fallback poll (3s) — primary sync is now event-driven via
    // chrome.runtime.onMessage receiving 'playbackStateUpdate' from content script.
    if (playbackPollInterval) clearInterval(playbackPollInterval);
    playbackPollInterval = setInterval(requestPlaybackState, 3000);
}

// Listen for real-time state pushed from content script
chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    if (message.action === 'playbackStateUpdate' && message.state &&
        sender.tab?.id === targetTabId && sender.frameId === 0 && connectionState === 'connected' &&
        (!targetPlayerId || message.state.playerId === targetPlayerId)) {
        setConnectionState('connected');
        updateMusicPlayerUI(message.state);
    }
});

function updateMusicPlayerUI(state) {
    if (!state) return;
    if (globalThis.TuneAudioPlayerMenu?.updateState) {
        globalThis.TuneAudioPlayerMenu.updateState(state, targetTabId);
    }
    // Global #audioToggle is strictly bound to chrome.storage.sync.audioMode /
    // taSessionsChanged.globalEnabled and must never reflect a single tab's state.

    // Show player
    musicPlayer.classList.remove('hidden');

    // Metadata
    // Clean up title if needed (remove (1) etc)
    const displayTitle = state.title || t('noVideo');
    if (amTitle.textContent !== displayTitle) {
        amTitle.textContent = displayTitle;

        // Check for overflow and enable scrolling
        const wrapper = amTitle.parentElement;
        // Reset first
        amTitle.classList.remove('moving');
        amTitle.style.removeProperty('--scroll-distance');

        // Force layout update and check overflow
        if (wrapper && amTitle.scrollWidth > wrapper.clientWidth) {
            const overflow = amTitle.scrollWidth - wrapper.clientWidth;
            // Scroll just enough to see the end, plus a little buffer
            const buffer = 10;
            amTitle.style.setProperty('--scroll-distance', `-${overflow + buffer}px`);

            // Adjust speed based on distance (approx 25px per second + pause time compensation)
            // Increased multiplier to keep movement readable with the new pauses
            const duration = Math.max(5, (overflow + buffer) * 0.08);
            amTitle.style.animationDuration = `${duration}s`;

            amTitle.classList.add('moving');
        }
    }
    amChannel.textContent = state.channel || 'YouTube';

    // Thumbnail
    if (state.thumbnail) {
        amThumbnail.src = state.thumbnail;
        amThumbnail.classList.remove('hidden');
        amPlaceholder.classList.add('hidden');
    } else {
        amThumbnail.classList.add('hidden');
        amPlaceholder.classList.remove('hidden');
    }

    // Controls
    const playIcon = `<svg viewBox="0 0 24 24" width="22" height="22" fill="currentColor"><path d="M8.5 5.25C7.83 4.84 7 5.32 7 6.1v11.8c0 .78.83 1.26 1.5.85l10.2-5.9c.67-.39.67-1.31 0-1.7L8.5 5.25z"/></svg>`;
    const pauseIcon = `<svg viewBox="0 0 24 24" width="22" height="22" fill="currentColor"><path d="M6 5.5A1.5 1.5 0 0 1 7.5 4h1A1.5 1.5 0 0 1 10 5.5v13A1.5 1.5 0 0 1 8.5 20h-1A1.5 1.5 0 0 1 6 18.5v-13zm8 0A1.5 1.5 0 0 1 15.5 4h1a1.5 1.5 0 0 1 1.5 1.5v13a1.5 1.5 0 0 1-1.5 1.5h-1a1.5 1.5 0 0 1-1.5-1.5v-13z"/></svg>`;

    amPlayPauseBtn.innerHTML = state.paused ? playIcon : pauseIcon;
    amPlayPauseBtn.disabled = false;

    // Timeline
    if (state.duration && !isNaN(state.duration)) {
        amProgressBar.disabled = false;
        amProgressBar.max = state.duration;
        amProgressBar.value = state.currentTime;

        amCurrentTime.textContent = formatTime(state.currentTime);
        amTotalTime.textContent = formatTime(state.duration);

        const percent = (state.currentTime / state.duration) * 100;
        amProgressFill.style.width = `${percent}%`;
    } else {
        amProgressBar.disabled = true;
        amCurrentTime.textContent = "0:00";
        amTotalTime.textContent = "0:00";
        amProgressFill.style.width = "0%";
    }

    // Sync speed dropdown from actual video state (catches native YouTube speed changes)
    if (state.playbackSpeed && speedSelect) {
        if (Number.isFinite(state.playbackSpeed) && state.playbackSpeed > 0 &&
            !Array.from(speedSelect.options).some(option => Number(option.value) === state.playbackSpeed)) {
            speedSelect.querySelector('[data-native-speed]')?.remove();
            const option = document.createElement('option');
            option.value = String(state.playbackSpeed);
            option.textContent = `${state.playbackSpeed}×`;
            option.dataset.nativeSpeed = 'true';
            speedSelect.appendChild(option);
        }
        const currentSpeedVal = parseFloat(speedSelect.value);
        if (!Number.isFinite(currentSpeedVal) || Math.abs(currentSpeedVal - state.playbackSpeed) > 0.01) {
            speedSelect.value = state.playbackSpeed;
        }
    }

    // Sync volume dropdown from actual video state (catches native YouTube volume changes)
    if (state.volume !== undefined && volumeSelect) {
        // Find the closest option value
        const options = Array.from(volumeSelect.options).map(o => parseFloat(o.value));
        const closest = options.reduce((prev, curr) =>
            Math.abs(curr - state.volume) < Math.abs(prev - state.volume) ? curr : prev
        );
        if (parseFloat(volumeSelect.value) !== closest) {
            volumeSelect.value = closest;
        }
    }
}

function formatTime(seconds) {
    if (isNaN(seconds)) return "0:00";
    const h = Math.floor(seconds / 3600);
    const m = Math.floor((seconds % 3600) / 60);
    const s = Math.floor(seconds % 60);

    const mStr = m.toString().padStart(h > 0 ? 2 : 1, '0');
    const sStr = s.toString().padStart(2, '0');

    if (h > 0) return `${h}:${mStr}:${sStr}`;
    return `${m}:${sStr}`;
}

const amJumpBackBtn = document.getElementById('am-jump-back');
const amJumpForwardBtn = document.getElementById('am-jump-forward');

// User Actions
amPlayPauseBtn.addEventListener('click', () => {
    if (targetTabId) {
        sendToTab(targetTabId, { action: 'togglePlayback' }).catch(() => setConnectionState('playerUnavailable'));
        // Optimistic UI update could go here
        requestPlaybackState(); // Refresh state immediately
    }
});

if (amJumpBackBtn) {
    amJumpBackBtn.addEventListener('click', () => {
        if (targetTabId) {
            sendToTab(targetTabId, { action: 'seekBy', offset: -10 }).catch(() => setConnectionState('playerUnavailable'));
        }
    });
}

if (amJumpForwardBtn) {
    amJumpForwardBtn.addEventListener('click', () => {
        if (targetTabId) {
            sendToTab(targetTabId, { action: 'seekBy', offset: 10 }).catch(() => setConnectionState('playerUnavailable'));
        }
    });
}

let seekTimeout = null;
amProgressBar.addEventListener('input', (e) => {
    const time = parseFloat(e.target.value);

    // Update UI immediately for drag effect
    amCurrentTime.textContent = formatTime(time);
    const percent = (time / amProgressBar.max) * 100;
    amProgressFill.style.width = `${percent}%`;

    // Debounce send seek command
    clearTimeout(seekTimeout);
    seekTimeout = setTimeout(() => {
        if (targetTabId) {
            sendToTab(targetTabId, { action: 'seek', time: time }).catch(() => setConnectionState('playerUnavailable'));
        }
    }, 200);
});

// ===== EXISTING LOGIC =====

function updateUI(enabled) {
    audioToggle.checked = enabled;
}

// ===== IN-POPUP STATS PANEL LOGIC =====
const statsPanel = document.getElementById('stats-panel');
const closeStatsBtn = document.getElementById('close-stats');
const viewStatsBtn = document.getElementById('view-stats-btn');

if (viewStatsBtn && statsPanel) {
    viewStatsBtn.addEventListener('click', () => {
        TuneAudioPanels.open(statsPanel, viewStatsBtn);
        updateStats();
    });
}

if (closeStatsBtn && statsPanel) {
    closeStatsBtn.addEventListener('click', () => {
        TuneAudioPanels.close(statsPanel);
    });
}

let currentFilter = 'month';
let currentChartDays = 7;
const filterBtns = document.querySelectorAll('.stats-filter');
filterBtns.forEach(btn => {
    btn.addEventListener('click', () => {
        filterBtns.forEach(b => b.classList.remove('active'));
        btn.classList.add('active');
        currentFilter = btn.dataset.filter;
        updateStats();
    });
});

document.querySelectorAll('.stats-range-btn').forEach((button) => {
    button.addEventListener('click', () => {
        currentChartDays = Number(button.dataset.days) === 30 ? 30 : 7;
        document.querySelectorAll('.stats-range-btn').forEach((candidate) => {
            const selected = candidate === button;
            candidate.classList.toggle('active', selected);
            candidate.setAttribute('aria-pressed', String(selected));
        });
        updateStats();
    });
});

function updateStats() {
    try {
        chrome.storage.local.get(['statsLogs', 'activeLogs', 'savingsLogs', 'freeLifetimeTotals'], (result) => {
            const statsLogs = result.statsLogs || {};
            const activeLogs = result.activeLogs || {};
            const now = new Date();
            const currentMonthPrefix = now.toISOString().slice(0, 7);
            const RATE_144P = 0.75;
            const RATE_720P = 18.75;

            const previousMonth = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1));
            const previousMonthPrefix = previousMonth.toISOString().slice(0, 7);
            const previousMonthLastDay = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 0)).getUTCDate();
            const comparablePreviousEndDay = Math.min(now.getUTCDate(), previousMonthLastDay);
            const isValidStatsDate = (date) => /^\d{4}-\d{2}-\d{2}$/.test(date);
            const isInScope = (date) => currentFilter === 'all' || date.startsWith(currentMonthPrefix);
            const sumLog = (log, predicate) => Object.entries(log).reduce((total, [date, seconds]) => {
                const value = Number(seconds);
                return isValidStatsDate(date) && predicate(date) && Number.isFinite(value) && value > 0 ? total + value : total;
            }, 0);

            const totals = result.freeLifetimeTotals;
            const lifetime = currentFilter === 'all' && totals &&
                ['listenedSeconds', 'activeSeconds', 'lowQualitySeconds'].every(key => Number.isFinite(totals[key]) && totals[key] >= 0);
            const totalListenedSeconds = lifetime ? totals.listenedSeconds : sumLog(statsLogs, isInScope);
            const totalActiveSeconds = lifetime ? totals.activeSeconds : sumLog(activeLogs, isInScope);
            const lowQualitySeconds = lifetime ? totals.lowQualitySeconds : sumLog(result.savingsLogs || {}, isInScope);
            const previousListenedSeconds = sumLog(statsLogs, (date) =>
                date.startsWith(previousMonthPrefix) && Number(date.slice(8, 10)) <= comparablePreviousEndDay
            );
            const listenedMinutes = lowQualitySeconds / 60;

            const usage144p = listenedMinutes * RATE_144P;
            const usageTarget = listenedMinutes * RATE_720P;
            const savedData = Math.max(0, usageTarget - usage144p);
            const savingsPercent = usageTarget > 0
                ? Math.round((1 - (usage144p / usageTarget)) * 100)
                : 0;

            setStatsText('data-used-value', formatData(usage144p));
            setStatsText('data-saved-value', formatData(savedData));
            setStatsText('listened-time-value', formatDuration(totalListenedSeconds));
            setStatsText('active-time-value', formatDuration(totalActiveSeconds));
            setStatsText('compare-normal-value', formatData(usageTarget));
            setStatsText('compare-audio-value', formatData(usage144p));
            setStatsText('compare-savings-pct', `${savingsPercent}%`);

            const periodLabel = currentFilter === 'month' ? t('thisMonth') : t('allTime');
            setStatsText('listened-time-period', periodLabel);
            setStatsText('data-saved-period', periodLabel);
            setStatsText('stats-scope-tag', periodLabel);

            const normalFill = document.getElementById('compare-normal-fill');
            const audioFill = document.getElementById('compare-audio-fill');
            const hasUsage = usageTarget > 0;
            if (normalFill) {
                normalFill.style.width = hasUsage ? '100%' : '0%';
                normalFill.dataset.empty = String(!hasUsage);
            }
            if (audioFill) {
                audioFill.style.width = hasUsage ? `${Math.max(4, (usage144p / usageTarget) * 100)}%` : '0%';
                audioFill.dataset.empty = String(!hasUsage);
            }

            const selectedDates = Object.entries(statsLogs)
                .filter(([date, seconds]) => isValidStatsDate(date) && isInScope(date) && Number(seconds) > 0)
                .sort(([dateA], [dateB]) => dateA.localeCompare(dateB));
            const dailyAverage = selectedDates.length ? selectedDates.reduce((sum, [, seconds]) => sum + Number(seconds), 0) / selectedDates.length : 0;
            const bestDay = selectedDates.reduce((best, entry) => !best || Number(entry[1]) > Number(best[1]) ? entry : best, null);
            setStatsText('daily-average-value', formatDuration(dailyAverage));
            setStatsText('best-day-value', bestDay ? formatDuration(Number(bestDay[1])) : formatDuration(0));
            setStatsText('best-day-date', bestDay ? formatStatsDate(bestDay[0], { month: 'short', day: 'numeric' }) : '');

            const previousLowQualitySeconds = sumLog(result.savingsLogs || {}, date =>
                date.startsWith(previousMonthPrefix) && Number(date.slice(8, 10)) <= comparablePreviousEndDay);
            updateStatsTrend(totalListenedSeconds, previousListenedSeconds, lowQualitySeconds, previousLowQualitySeconds);
            renderListeningChart(statsLogs, now, currentChartDays);

            const empty = document.getElementById('stats-empty');
            if (empty) empty.hidden = totalListenedSeconds > 0;
        });
    } catch (error) {
        console.error('[TuneAudio] Error updating stats:', error);
    }
}

function setStatsText(id, value) {
    const element = document.getElementById(id);
    if (element) element.textContent = value;
}

function updateStatsTrend(currentSeconds, previousSeconds, lowQualitySeconds, previousLowQualitySeconds) {
    [
        ['listened-time-trend', 'listened-time-delta', currentSeconds, previousSeconds],
        ['data-saved-trend', 'data-saved-delta', lowQualitySeconds, previousLowQualitySeconds]
    ].forEach(([id, valueId, current, previous]) => {
        const percent = previous > 0 ? Math.round(((current - previous) / previous) * 100) : 0;
        const display = percent > 0 ? `+${percent}%` : `${percent}%`;
        const trend = document.getElementById(id);
        if (!trend) return;
        trend.hidden = currentFilter !== 'month' || previous <= 0;
        trend.classList.toggle('down', percent < 0);
        trend.classList.toggle('flat', percent === 0);
        setStatsText(valueId, display);
    });
}

function utcDateKey(date) {
    return date.toISOString().slice(0, 10);
}

function formatStatsDate(dateKey, options) {
    const date = new Date(`${dateKey}T12:00:00Z`);
    try {
        return new Intl.DateTimeFormat(currentLang, { ...options, timeZone: 'UTC' }).format(date);
    } catch (error) {
        return new Intl.DateTimeFormat('en', { ...options, timeZone: 'UTC' }).format(date);
    }
}

function chartTickLabel(seconds) {
    if (seconds <= 0) return '0';
    const hours = seconds / 3600;
    return Number.isInteger(hours) ? `${hours}${t('timeH')}` : `${hours.toFixed(1)}${t('timeH')}`;
}

function renderListeningChart(statsLogs, now, rangeDays) {
    const chart = document.getElementById('stats-week-chart');
    if (!chart) return;
    chart.classList.toggle('long-range', rangeDays > 7);

    const today = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
    const days = Array.from({ length: rangeDays }, (_, index) => {
        const date = new Date(today);
        date.setUTCDate(today.getUTCDate() - (rangeDays - 1 - index));
        const key = utcDateKey(date);
        const raw = Number(statsLogs[key]);
        return { key, seconds: Number.isFinite(raw) && raw > 0 ? raw : 0, today: index === rangeDays - 1 };
    });
    const maxSeconds = Math.max(...days.map((day) => day.seconds));
    const scaleSeconds = Math.max(3600, Math.ceil(maxSeconds / 3600) * 3600);

    const body = document.createElement('div');
    body.className = 'chart-body';
    [scaleSeconds, scaleSeconds / 2, 0].forEach((seconds, index) => {
        const tick = document.createElement('span');
        tick.className = 'chart-tick';
        tick.style.top = `${index * 50}%`;
        const label = document.createElement('span');
        label.className = 'chart-tick-label';
        label.textContent = chartTickLabel(seconds);
        tick.appendChild(label);
        body.appendChild(tick);
    });

    const columns = document.createElement('div');
    columns.className = 'chart-columns';
    days.forEach((day) => {
        const column = document.createElement('span');
        column.className = 'chart-column';
        column.tabIndex = 0;
        const bar = document.createElement('span');
        bar.className = `chart-bar${day.seconds ? '' : ' empty'}`;
        const barHeight = day.seconds ? Math.max(3, (day.seconds / scaleSeconds) * 100) : 2;
        bar.style.height = `${barHeight}%`;
        column.style.setProperty('--bar-height', `${barHeight}%`);
        const tooltip = `${formatStatsDate(day.key, { weekday: 'long', month: 'short', day: 'numeric' })}: ${formatDuration(day.seconds)}`;
        column.dataset.tooltip = tooltip;
        column.setAttribute('aria-label', tooltip);
        column.appendChild(bar);
        columns.appendChild(column);
    });
    body.appendChild(columns);

    const labels = document.createElement('div');
    labels.className = 'chart-labels';
    labels.style.gridTemplateColumns = `repeat(${rangeDays}, minmax(0, 1fr))`;
    const labelStep = rangeDays > 7 ? 5 : 1;
    days.forEach((day, index) => {
        if (index % labelStep !== 0 && index !== rangeDays - 1) return;
        const label = document.createElement('span');
        label.className = `chart-label${day.today ? ' today' : ''}`;
        const labelSpan = Math.min(labelStep, rangeDays - index);
        label.style.gridColumn = `${index + 1} / span ${labelSpan}`;
        label.textContent = rangeDays > 7
            ? formatStatsDate(day.key, { month: 'short', day: 'numeric' })
            : formatStatsDate(day.key, { weekday: 'short' });
        labels.appendChild(label);
    });

    chart.replaceChildren(body, labels);
    setStatsText('stats-week-summary', days.map((day) =>
        `${formatStatsDate(day.key, { weekday: 'long' })}: ${formatDuration(day.seconds)}`
    ).join(', '));
}

function formatData(mb) {
    const unitGB = t('unitGB');
    const unitMB = t('unitMB');
    if (mb >= 1024) {
        return `${(mb / 1024).toFixed(2)}${unitGB}`;
    }
    if (mb > 0 && mb < 1) return `<1${unitMB}`;
    return `${Math.round(mb)}${unitMB}`;
}

function formatDuration(seconds) {
    if (!seconds || seconds <= 0) return '0m';
    const h = Math.floor(seconds / 3600);
    const m = Math.floor((seconds % 3600) / 60);
    const unitH = t('timeH') || 'h';
    const unitM = t('timeM') || 'm';

    if (h > 0) {
        return `${h}${unitH} ${m}${unitM}`;
    }
    if (m === 0) return `${Math.max(1, Math.round(seconds))}${t('timeS') || 's'}`;
    return `${m}${unitM}`;
}

chrome.storage.onChanged.addListener((changes, namespace) => {
    if (namespace === 'local' && (changes.statsLogs || changes.activeLogs || changes.savingsLogs || changes.freeLifetimeTotals)) {
        updateStats();
    }
});



// Display and Manage Shortcuts
function updateShortcutDisplay() {
    const keysContainer = document.getElementById('shortcut-display');
    if (!keysContainer) return;

    // Helper to setup click handler
    const setupClickable = () => {
        keysContainer.classList.add('clickable');
        keysContainer.title = 'Click to configure extension shortcuts';
        keysContainer.onclick = () => {
            chrome.tabs.create({ url: 'chrome://extensions/shortcuts' });
        };
    };

    if (!chrome.commands) {
        // Fallback for contexts where chrome.commands isn't available
        chrome.runtime.getPlatformInfo((info) => {
            if (info.os === 'mac') {
                keysContainer.innerHTML = '<kbd>⌥+S</kbd>';
            } else {
                keysContainer.innerHTML = '<kbd>Alt+Shift+A</kbd>';
            }
        });
        return;
    }

    chrome.commands.getAll((commands) => {
        const toggleCommand = commands.find(c => c.name === 'toggle-audio-mode');

        if (toggleCommand && toggleCommand.shortcut) {
            chrome.runtime.getPlatformInfo((info) => {
                let shortcutDisplay = toggleCommand.shortcut;

                if (info.os === 'mac') {
                    shortcutDisplay = shortcutDisplay
                        .replace('Alt', '⌥')
                        .replace('Shift', '⇧')
                        .replace('Command', '⌘');
                    const parts = shortcutDisplay.split('+');
                    keysContainer.innerHTML = `<kbd>${parts.join('')}</kbd>`;
                } else {
                    const parts = shortcutDisplay.split('+');
                    const html = parts.map(part => `<kbd>${part.trim()}</kbd>`).join(' + ');
                    keysContainer.innerHTML = html;
                }
            });
        } else {
            // No shortcut set
            const badge = document.createElement('span');
            badge.className = 'set-shortcut-link';
            badge.textContent = `⚠ ${t('setShortcut')}`;
            keysContainer.replaceChildren(badge);
        }

        // ALWAYS make it clickable/configurable
        setupClickable();
    });
}

// Initial call
updateShortcutDisplay();

// --- Settings Panel Logic ---

const settingsBtn = document.getElementById('settings-btn');
const themeToggleBtn = document.getElementById('theme-toggle-btn');
const settingsPanel = document.getElementById('settings-panel');
const closeSettingsBtn = document.getElementById('close-settings');
const colorOptions = document.getElementById('color-options');
const imageOptions = document.getElementById('image-options');
const thumbnailOptions = document.getElementById('thumbnail-options');
const toggleBtns = document.querySelectorAll('.toggle-btn');
const themeBtns = document.querySelectorAll('.theme-btn');

const DEFAULT_BACKGROUND = 'linear-gradient(135deg, #0b0b0b 0%, #6b6b6b 100%)';
const colorPicker = document.getElementById('custom-color-picker');
const colorValueText = document.getElementById('color-value-text');
const imageUrlInput = document.getElementById('custom-image-url');
const applyImageBtn = document.getElementById('apply-image-btn');

// Toggle Settings Panel
if (settingsBtn) {
    settingsBtn.addEventListener('click', () => {
        TuneAudioPanels.open(settingsPanel, settingsBtn);
    });
}

if (closeSettingsBtn) {
    closeSettingsBtn.addEventListener('click', () => {
        TuneAudioPanels.close(settingsPanel);
    });
}

// Light / Dark Mode Toggle Button
function updateThemeToggleIcon(isLight) {
    if (!themeToggleBtn) return;
    if (isLight) {
        // In Light Mode: Show Moon icon to toggle back to Dark Mode
        themeToggleBtn.innerHTML = `
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                <path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"></path>
            </svg>`;
    } else {
        // In Dark Mode: Show Sun icon to toggle to Light Mode
        themeToggleBtn.innerHTML = `
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                <circle cx="12" cy="12" r="5"></circle>
                <line x1="12" y1="1" x2="12" y2="3"></line>
                <line x1="12" y1="21" x2="12" y2="23"></line>
                <line x1="4.22" y1="4.22" x2="5.64" y2="5.64"></line>
                <line x1="18.36" y1="18.36" x2="19.78" y2="19.78"></line>
                <line x1="1" y1="12" x2="3" y2="12"></line>
                <line x1="21" y1="12" x2="23" y2="12"></line>
                <line x1="4.22" y1="19.78" x2="5.64" y2="18.36"></line>
                <line x1="18.36" y1="5.64" x2="19.78" y2="4.22"></line>
            </svg>`;
    }
}

if (themeToggleBtn) {
    themeToggleBtn.addEventListener('click', () => {
        const isLight = document.body.classList.toggle('light-mode');
        const mode = isLight ? 'light' : 'dark';
        safeSyncSet({ themeMode: mode });
        updateThemeToggleIcon(isLight);
    });
}

// Restore saved theme mode
chrome.storage.sync.get(['themeMode'], (res) => {
    if (res.themeMode === 'light') {
        document.body.classList.add('light-mode');
        updateThemeToggleIcon(true);
    }
});

// A new installation may use artwork; an update must retain every saved theme.
chrome.storage.sync.get(['backgroundType', 'backgroundValue', 'thumbnailDefaultMigrated'], (result) => {
    const needsThumbnailMigration = !result.thumbnailDefaultMigrated;
    const type = result.backgroundType || (result.backgroundValue ? 'color' : 'thumbnail');
    const stored = result.backgroundValue;
    const value = stored || DEFAULT_BACKGROUND;

    if (needsThumbnailMigration) {
        safeSyncSet({
            backgroundType: type,
            backgroundValue: type === 'thumbnail' ? '' : stored,
            thumbnailDefaultMigrated: true
        });
    }

    // Set Type Toggle
    toggleBtns.forEach(btn => {
        if (btn.dataset.type === type) {
            btn.classList.add('active');
        } else {
            btn.classList.remove('active');
        }
    });

    // Show correct section
    if (type === 'image') {
        colorOptions.classList.add('hidden');
        imageOptions.classList.remove('hidden');
        thumbnailOptions.classList.add('hidden');
        imageUrlInput.value = value;
    } else if (type === 'thumbnail') {
        colorOptions.classList.add('hidden');
        imageOptions.classList.add('hidden');
        thumbnailOptions.classList.remove('hidden');
    } else {
        colorOptions.classList.remove('hidden');
        imageOptions.classList.add('hidden');
        thumbnailOptions.classList.add('hidden');

        // Try to match preset
        // If value starts with #, it might be custom color
        if (value.startsWith('#')) {
            colorPicker.value = value;
            colorValueText.textContent = value;
        }
    }
});

// Handle Type Toggle
toggleBtns.forEach(btn => {
    btn.addEventListener('click', () => {
        // Remove active from all
        toggleBtns.forEach(b => b.classList.remove('active'));
        // Add to clicked
        btn.classList.add('active');

        const type = btn.dataset.type;
        if (type === 'color') {
            colorOptions.classList.remove('hidden');
            imageOptions.classList.add('hidden');
            thumbnailOptions.classList.add('hidden');
            // Re-apply current color/preset
            saveAndApplyTheme('color', getCurrentColorValue());
        } else if (type === 'image') {
            colorOptions.classList.add('hidden');
            imageOptions.classList.remove('hidden');
            thumbnailOptions.classList.add('hidden');
            // Re-apply current image
            saveAndApplyTheme('image', imageUrlInput.value);
        } else {
            colorOptions.classList.add('hidden');
            imageOptions.classList.add('hidden');
            thumbnailOptions.classList.remove('hidden');
            saveAndApplyTheme('thumbnail');
        }
    });
});

// Handle Presets
themeBtns.forEach(btn => {
    btn.addEventListener('click', () => {
        // Remove active class from all
        themeBtns.forEach(b => b.classList.remove('active'));
        btn.classList.add('active');

        const bg = btn.style.background;
        saveAndApplyTheme('color', bg);
    });
});

// Handle Color Picker
colorPicker.addEventListener('input', (e) => {
    const color = e.target.value;
    colorValueText.textContent = color;
    // Remove active from presets
    themeBtns.forEach(b => b.classList.remove('active'));

    saveAndApplyTheme('color', color);
});

// Handle Image Apply
applyImageBtn.addEventListener('click', () => {
    const url = imageUrlInput.value.trim();
    if (url) {
        try {
            const parsed = new URL(url);
            if (parsed.protocol !== 'https:' || parsed.username || parsed.password) throw new Error('invalid image');
        } catch (e) {
            imageUrlInput.setCustomValidity(t('imageInvalid'));
            imageUrlInput.reportValidity();
            return;
        }
        imageUrlInput.setCustomValidity('');
        saveAndApplyTheme('image', url);
        // Visual feedback
        const originalText = applyImageBtn.textContent;
        applyImageBtn.textContent = t('applied');
        setTimeout(() => {
            applyImageBtn.textContent = originalText;
        }, 1500);
    }
});
imageUrlInput.addEventListener('input', () => imageUrlInput.setCustomValidity(''));

function getCurrentColorValue() {
    // Check if a preset is active
    const activePreset = document.querySelector('.theme-btn.active');
    if (activePreset) {
        return activePreset.style.background;
    }
    // Otherwise return picker value
    return colorPicker.value;
}

let themeSyncDebounceTimer = null;
function saveAndApplyTheme(type, value = '') {
    if (type !== 'thumbnail' && !value) return; // Don't save an empty colour or image

    // Debounce sync storage writes (prevents MAX_WRITE_OPERATIONS_PER_MINUTE during color picker drag)
    clearTimeout(themeSyncDebounceTimer);
    themeSyncDebounceTimer = setTimeout(() => {
        themeSyncDebounceTimer = null;
        safeSyncSet({
            backgroundType: type,
            backgroundValue: value
        });
    }, 300);

    // Send to target tab immediately for smooth live preview
    if (targetTabId) {
        sendToTab(targetTabId, {
            action: 'updateTheme',
            backgroundType: type,
            backgroundValue: value
        }).catch(() => {
            // Ignore errors if content script is not ready
        });
    }
}



// ===== REVIEW PROMPT =====
// Asks for a store rating only after the extension has genuinely been used on a
// number of separate days. It reads the per-day totals the stats feature already
// writes to storage.local, so it introduces no new tracking and nothing leaves
// the device.

const REVIEW_MIN_USAGE_DAYS = 14;   // distinct days, not elapsed days
const REVIEW_MIN_SECONDS_PER_DAY = 60; // a day only counts if it saw real listening
const REVIEW_SNOOZE_DAYS = 45;
const REVIEW_MAX_SNOOZES = 1;       // after this many "Not now", never ask again

// Store identifiers are only added after their listing URLs resolve. The Chrome
// listing ID is fixed because unpacked builds receive a temporary runtime ID.
// Edge remains disabled until publication.
const REVIEW_STORE_URLS = {
    chrome: () => 'https://chromewebstore.google.com/detail/dpngpgebeakfkhliebaehgojmonappcf/reviews',
    firefox: () => 'https://addons.mozilla.org/en-US/firefox/addon/youtube-audio-mode/reviews/',
    edge: () => null     // TODO: set once the Edge listing exists
};

function detectBrowser() {
    const ua = navigator.userAgent;
    if (ua.includes('Firefox/')) return 'firefox';
    if (ua.includes('Edg/')) return 'edge';
    return 'chrome';
}

function getStoreReviewUrl() {
    const resolver = REVIEW_STORE_URLS[detectBrowser()];
    try {
        return resolver ? resolver() : null;
    } catch (e) {
        return null;
    }
}

function getReviewState() {
    return new Promise((resolve) => {
        chrome.storage.local.get({ reviewPrompt: null }, (result) => {
            if (chrome.runtime.lastError) {
                resolve({ done: false, snoozedUntil: 0, snoozeCount: 0 });
                return;
            }
            resolve(result.reviewPrompt || { done: false, snoozedUntil: 0, snoozeCount: 0 });
        });
    });
}

function setReviewState(state) {
    chrome.storage.local.set({ reviewPrompt: state });
}

function countQualifyingUsageDays() {
    return new Promise((resolve) => {
        chrome.storage.local.get({ activeLogs: {} }, (result) => {
            if (chrome.runtime.lastError) {
                resolve(0);
                return;
            }
            const logs = result.activeLogs || {};
            const days = Object.values(logs)
                .filter((seconds) => Number(seconds) >= REVIEW_MIN_SECONDS_PER_DAY)
                .length;
            resolve(days);
        });
    });
}

async function maybeShowReviewPrompt() {
    const card = document.getElementById('review-prompt');
    if (!card) return;

    const storeUrl = getStoreReviewUrl();
    if (!storeUrl) return;

    const state = await getReviewState();
    if (state.done) return;
    if (state.snoozedUntil && Date.now() < state.snoozedUntil) return;

    const usageDays = await countQualifyingUsageDays();
    if (usageDays < REVIEW_MIN_USAGE_DAYS) return;

    card.hidden = false;

    const rateBtn = document.getElementById('review-rate');
    const laterBtn = document.getElementById('review-later');

    if (rateBtn) {
        rateBtn.addEventListener('click', () => {
            chrome.tabs.create({ url: storeUrl });
            setReviewState({ ...state, done: true });
            card.hidden = true;
        });
    }

    if (laterBtn) {
        laterBtn.addEventListener('click', () => {
            const snoozeCount = (state.snoozeCount || 0) + 1;
            setReviewState({
                done: snoozeCount > REVIEW_MAX_SNOOZES,
                snoozeCount,
                snoozedUntil: Date.now() + REVIEW_SNOOZE_DAYS * 24 * 60 * 60 * 1000
            });
            card.hidden = true;
        });
    }
}

// Runs independently of init(), which returns early when no YouTube tab is open.
maybeShowReviewPrompt();
