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

// TuneAudio 2.1 Session Manager UI.
// Renders the interactive PLAYER SESSIONS list with independent per-session
// ON/OFF toggles, per-session YouTube quality controls, and disabled-session
// banner handling without removing disabled sessions or auto-switching selection.
(function initTuneAudioSessionManager(global) {
    'use strict';

    if (global.TuneAudioSessionManager) return;

    const QUALITY_OPTIONS = Object.freeze([
        { value: 'off', label: null },
        { value: 'tiny', label: '144p' },
        { value: 'medium', label: '360p' },
        { value: 'hd720', label: '720p' },
        { value: 'hd1080', label: '1080p' },
        { value: 'hd1440', label: '1440p' }
    ]);

    let messages = {};
    let sessionsMap = new Map(); // sessionId -> session
    let globalEnabled = true;
    let selectedTabId = null;
    let selectCallbacks = [];
    let mounted = false;

    function t(key, fallback = '') {
        if (messages && messages[key] && typeof messages[key].message === 'string') {
            return messages[key].message;
        }
        try {
            const msg = global.chrome && chrome.i18n && chrome.i18n.getMessage(key);
            if (msg) return msg;
        } catch (e) { /* ignore */ }
        return fallback || key;
    }

    function sendCommand(sessionId, command, payload = {}) {
        return new Promise((resolve) => {
            if (!global.chrome || !chrome.runtime || !chrome.runtime.sendMessage) {
                resolve({ ok: false, error: 'NO_RUNTIME' });
                return;
            }
            try {
                chrome.runtime.sendMessage(
                    { action: 'taSessionCommand', sessionId, command, payload },
                    (res) => {
                        if (chrome.runtime.lastError) {
                            resolve({ ok: false, error: 'RUNTIME_ERROR' });
                            return;
                        }
                        resolve(res || { ok: false, error: 'EMPTY_RESPONSE' });
                    }
                );
            } catch (e) {
                resolve({ ok: false, error: 'RUNTIME_ERROR' });
            }
        });
    }

    function fetchSessions(discover = true) {
        return new Promise((resolve) => {
            if (!global.chrome || !chrome.runtime || !chrome.runtime.sendMessage) {
                resolve([]);
                return;
            }
            try {
                chrome.runtime.sendMessage({ action: 'taSessionList', discover }, (res) => {
                    if (chrome.runtime.lastError || !res || !Array.isArray(res.sessions)) {
                        resolve([]);
                        return;
                    }
                    setSessions(res.sessions, typeof res.globalEnabled === 'boolean' ? res.globalEnabled : globalEnabled);
                    resolve(res.sessions);
                });
            } catch (e) {
                resolve([]);
            }
        });
    }

    function statusLabel(session) {
        if (session.effectiveEnabled === false) {
            return t('smDisabled', 'Disabled');
        }
        switch (session.status) {
            case 'PLAYING': return t('mpStatusPlaying', 'Playing');
            case 'PAUSED': return t('mpStatusPaused', 'Paused');
            case 'ENDED': return t('mpStatusEnded', 'Ended');
            case 'UNAVAILABLE': return t('mpStatusUnavailable', 'Unavailable');
            default: return t('mpStatusIdle', 'Idle');
        }
    }

    function createPlaceholderIcon() {
        const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
        svg.setAttribute('viewBox', '0 0 24 24');
        svg.setAttribute('width', '16');
        svg.setAttribute('height', '16');
        svg.setAttribute('fill', 'currentColor');
        svg.setAttribute('aria-hidden', 'true');
        const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
        path.setAttribute('d', 'M12 3v10.55c-.59-.34-1.27-.55-2-.55-2.21 0-4 1.79-4 4s1.79 4 4 4 4-1.79 4-4V7h4V3h-6z');
        svg.appendChild(path);
        return svg;
    }

    function buildRow(session) {
        const row = document.createElement('div');
        row.className = 'ta-sm-row';
        row.dataset.sessionId = session.sessionId;
        row.dataset.tabId = String(session.tabId);
        row.setAttribute('role', 'option');
        row.tabIndex = 0;

        const selectThis = () => {
            const latest = sessionsMap.get(session.sessionId) || session;
            if (latest.tabId === selectedTabId) return;
            selectedTabId = latest.tabId;
            render();
            selectCallbacks.forEach((cb) => {
                try { cb(latest); } catch (e) { /* ignore */ }
            });
        };

        row.addEventListener('click', selectThis);
        row.addEventListener('keydown', (e) => {
            if (e.key === 'Enter' || e.key === ' ') {
                if (e.target === row) {
                    e.preventDefault();
                    selectThis();
                }
            }
        });

        const thumb = document.createElement('div');
        thumb.className = 'ta-sm-thumb';
        const img = document.createElement('img');
        img.referrerPolicy = 'no-referrer';
        img.alt = '';
        img.hidden = true;
        const placeholder = document.createElement('span');
        placeholder.className = 'ta-sm-thumb-fallback';
        placeholder.appendChild(createPlaceholderIcon());
        thumb.append(img, placeholder);

        const info = document.createElement('div');
        info.className = 'ta-sm-info';

        const meta = document.createElement('div');
        meta.className = 'ta-sm-meta';
        const plat = document.createElement('span');
        plat.className = 'ta-sm-platform';
        const tabBadge = document.createElement('span');
        tabBadge.className = 'ta-sm-tab-id';
        const stateBadge = document.createElement('span');
        stateBadge.className = 'ta-sm-status';
        meta.append(plat, tabBadge, stateBadge);

        const title = document.createElement('div');
        title.className = 'ta-sm-title';
        info.append(meta, title);

        const actions = document.createElement('div');
        actions.className = 'ta-sm-actions';
        actions.addEventListener('click', (e) => e.stopPropagation());

        const qualitySelect = document.createElement('select');
        qualitySelect.className = 'ta-sm-quality';
        qualitySelect.setAttribute('aria-label', t('smQualityControl', 'Quality'));
        qualitySelect.title = t('smQualityControl', 'Quality');
        QUALITY_OPTIONS.forEach((q) => {
            const opt = document.createElement('option');
            opt.value = q.value;
            opt.textContent = q.value === 'off' ? t('smQualityOriginal', 'Original') : q.label;
            qualitySelect.appendChild(opt);
        });
        qualitySelect.addEventListener('click', (e) => e.stopPropagation());
        qualitySelect.addEventListener('change', (e) => {
            e.stopPropagation();
            const val = qualitySelect.value;
            if (val === 'off') {
                sendCommand(session.sessionId, 'setSessionQuality', { qualityEnabled: false });
            } else {
                sendCommand(session.sessionId, 'setSessionQuality', { qualityEnabled: true, targetQuality: val });
            }
        });

        const toggleLabel = document.createElement('label');
        toggleLabel.className = 'ta-sm-toggle';
        toggleLabel.addEventListener('click', (e) => e.stopPropagation());
        const toggleInput = document.createElement('input');
        toggleInput.type = 'checkbox';
        toggleInput.className = 'ta-sm-toggle-input';
        toggleInput.setAttribute('role', 'switch');
        toggleInput.setAttribute('aria-label', t('smToggleSession', 'Toggle TuneAudio for this session'));
        toggleInput.addEventListener('click', (e) => e.stopPropagation());
        toggleInput.addEventListener('change', (e) => {
            e.stopPropagation();
            const nextEnabled = Boolean(toggleInput.checked);
            sendCommand(session.sessionId, 'setSessionEnabled', { enabled: nextEnabled });
        });
        const toggleSlider = document.createElement('span');
        toggleSlider.className = 'ta-sm-toggle-slider';
        toggleSlider.setAttribute('aria-hidden', 'true');
        toggleLabel.append(toggleInput, toggleSlider);

        actions.append(qualitySelect, toggleLabel);
        row.append(thumb, info, actions);
        return row;
    }

    function updateRow(row, session) {
        const isYtm = session.platform === 'youtube-music';
        const isSelected = selectedTabId !== null && session.tabId === selectedTabId;
        const sessionEnabled = session.enabled !== false;
        const effectiveEnabled = session.effectiveEnabled !== false && globalEnabled;

        row.classList.toggle('is-selected', isSelected);
        row.classList.toggle('is-disabled', !effectiveEnabled);
        row.classList.toggle('is-playing', effectiveEnabled && session.status === 'PLAYING');
        row.setAttribute('aria-selected', String(isSelected));

        const img = row.querySelector('.ta-sm-thumb img');
        const fallback = row.querySelector('.ta-sm-thumb-fallback');
        if (img && fallback) {
            if (session.thumbnail) {
                if (img.src !== session.thumbnail) img.src = session.thumbnail;
                img.hidden = false;
                fallback.hidden = true;
            } else {
                img.hidden = true;
                fallback.hidden = false;
            }
        }

        const plat = row.querySelector('.ta-sm-platform');
        if (plat) {
            plat.textContent = isYtm ? 'YouTube Music' : 'YouTube';
            plat.classList.toggle('is-ytm', isYtm);
        }

        const tabBadge = row.querySelector('.ta-sm-tab-id');
        if (tabBadge) {
            tabBadge.textContent = `${t('smTabLabel', 'Tab')} #${session.tabId}`;
        }

        const stateBadge = row.querySelector('.ta-sm-status');
        if (stateBadge) {
            stateBadge.textContent = statusLabel(session);
            stateBadge.dataset.status = effectiveEnabled ? session.status : 'DISABLED';
        }

        const title = row.querySelector('.ta-sm-title');
        if (title && title.textContent !== session.title) {
            title.textContent = session.title;
            title.title = session.title;
        }

        const qualitySelect = row.querySelector('.ta-sm-quality');
        if (qualitySelect) {
            qualitySelect.hidden = isYtm;
            if (!isYtm) {
                const prefs = session.preferences || {};
                const qVal = prefs.qualityEnabled && prefs.targetQuality ? prefs.targetQuality : 'off';
                qualitySelect.disabled = !effectiveEnabled;
                if (document.activeElement !== qualitySelect) {
                    const origOpt = qualitySelect.querySelector('option[value="off"]');
                    if (origOpt) origOpt.textContent = t('smQualityOriginal', 'Original');
                    if (Array.from(qualitySelect.options).some((o) => o.value === qVal)) {
                        qualitySelect.value = qVal;
                    }
                }
            }
        }

        const toggleInput = row.querySelector('.ta-sm-toggle-input');
        if (toggleInput) {
            toggleInput.checked = sessionEnabled;
            toggleInput.title = sessionEnabled ? t('smEnabled', 'Enabled') : t('smDisabled', 'Disabled');
        }
    }

    function updateSelectedSessionBanner() {
        const banner = document.getElementById('ta-session-disabled-banner');
        const textEl = document.getElementById('ta-session-disabled-text');
        const btn = document.getElementById('ta-session-enable-btn');
        const musicPlayer = document.getElementById('musicPlayer');
        if (!banner || !textEl || !btn) return;

        const sessions = Array.from(sessionsMap.values());
        const selected = sessions.find((s) => s.tabId === selectedTabId) || null;
        if (!selected) {
            banner.hidden = true;
            if (musicPlayer) musicPlayer.classList.remove('is-session-disabled');
            return;
        }

        const effectiveEnabled = selected.effectiveEnabled !== false && globalEnabled;
        if (effectiveEnabled) {
            banner.hidden = true;
            if (musicPlayer) musicPlayer.classList.remove('is-session-disabled');
            setMainPlayerControlsDisabled(false);
            return;
        }

        banner.hidden = false;
        if (musicPlayer) musicPlayer.classList.add('is-session-disabled');
        setMainPlayerControlsDisabled(true);

        if (!globalEnabled) {
            textEl.textContent = t('smGlobalDisabledNotice', 'TuneAudio is globally disabled.');
            btn.textContent = t('smEnableGlobal', 'Enable TuneAudio');
            btn.dataset.actionType = 'global';
            btn.dataset.sessionId = selected.sessionId;
        } else {
            textEl.textContent = t('smSessionDisabledNotice', 'TuneAudio is disabled for this session.');
            btn.textContent = t('smEnableSession', 'Enable');
            btn.dataset.actionType = 'session';
            btn.dataset.sessionId = selected.sessionId;
        }
    }

    function setMainPlayerControlsDisabled(disabled) {
        const ids = ['am-play-pause-btn', 'am-jump-back', 'am-jump-forward', 'am-progress-bar', 'speed-select', 'volume-select'];
        ids.forEach((id) => {
            const el = document.getElementById(id);
            if (el) el.disabled = Boolean(disabled);
        });
    }

    function render() {
        const panel = document.getElementById('ta-session-manager');
        const listEl = document.getElementById('ta-sm-list');
        const countEl = document.getElementById('ta-sm-count');
        const globalBadge = document.getElementById('ta-sm-global-badge');
        if (!panel || !listEl) return;

        const sessions = Array.from(sessionsMap.values());
        panel.hidden = sessions.length === 0;

        if (countEl) {
            countEl.textContent = `${t('smPlayerSessions', 'Player Sessions')} — ${sessions.length}`;
        }
        if (globalBadge) {
            globalBadge.hidden = globalEnabled;
            globalBadge.textContent = t('smGlobalOffBadge', 'Global OFF');
        }

        const existingRows = new Map();
        Array.from(listEl.children).forEach((el) => {
            if (el.dataset && el.dataset.sessionId) existingRows.set(el.dataset.sessionId, el);
        });

        const nextIds = new Set(sessions.map((s) => s.sessionId));
        for (const [id, el] of existingRows.entries()) {
            if (!nextIds.has(id)) el.remove();
        }

        sessions.forEach((session) => {
            let row = existingRows.get(session.sessionId);
            if (!row) {
                row = buildRow(session);
                listEl.appendChild(row);
            }
            updateRow(row, session);
        });

        updateSelectedSessionBanner();
    }

    function setSessions(list, nextGlobalEnabled) {
        if (typeof nextGlobalEnabled === 'boolean') {
            globalEnabled = nextGlobalEnabled;
        }
        const next = new Map();
        (Array.isArray(list) ? list : []).forEach((s) => {
            if (s && s.sessionId) next.set(s.sessionId, Object.assign({}, s));
        });
        sessionsMap = next;
        render();
    }

    function setSelectedTabId(tabId) {
        const next = Number.isInteger(tabId) ? tabId : null;
        if (next === selectedTabId) return;
        selectedTabId = next;
        render();
    }

    function onSelectSession(cb) {
        if (typeof cb === 'function') selectCallbacks.push(cb);
    }

    function setLocale(nextMessages) {
        if (nextMessages && typeof nextMessages === 'object') {
            messages = nextMessages;
            render();
        }
    }

    function mount() {
        if (mounted) return;
        mounted = true;

        const enableBtn = document.getElementById('ta-session-enable-btn');
        if (enableBtn) {
            enableBtn.addEventListener('click', () => {
                const actionType = enableBtn.dataset.actionType;
                const sessionId = enableBtn.dataset.sessionId;
                if (actionType === 'global') {
                    const toggle = document.getElementById('audioToggle');
                    if (toggle && !toggle.checked) {
                        toggle.checked = true;
                        toggle.dispatchEvent(new Event('change', { bubbles: true }));
                    } else if (global.chrome && chrome.storage && chrome.storage.sync) {
                        chrome.storage.sync.set({ audioMode: true }, () => { void chrome.runtime.lastError; });
                    }
                } else if (sessionId) {
                    sendCommand(sessionId, 'setSessionEnabled', { enabled: true });
                }
            });
        }

        if (global.chrome && chrome.runtime && chrome.runtime.onMessage) {
            chrome.runtime.onMessage.addListener((message) => {
                if (message && message.action === 'taSessionsChanged' && Array.isArray(message.sessions)) {
                    setSessions(
                        message.sessions,
                        typeof message.globalEnabled === 'boolean' ? message.globalEnabled : globalEnabled
                    );
                }
            });
        }

        fetchSessions(true);
    }

    if (typeof document !== 'undefined') {
        if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', mount);
        else mount();
    }

    global.TuneAudioSessionManager = Object.freeze({
        mount,
        fetchSessions,
        setSessions,
        setSelectedTabId,
        getSelectedTabId: () => selectedTabId,
        onSelectSession,
        setLocale,
        getSessions: () => Array.from(sessionsMap.values()),
        getGlobalEnabled: () => globalEnabled,
        sendCommand
    });
})(globalThis);
