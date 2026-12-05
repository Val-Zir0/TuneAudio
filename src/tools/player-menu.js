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

// Player card three-dot (⋮) menu controller for TuneAudio.
// Integrates Sleep Timer, Add Bookmark, Repeat Mode, and Audio Information
// using existing TuneAudioStore / TuneAudioPopup / content-script APIs.
(function initTuneAudioPlayerMenu(global) {
    'use strict';

    if (global.TuneAudioPlayerMenu) return;

    const TIMER_PRESETS_MIN = Object.freeze([5, 10, 15, 30, 45, 60]);

    let messages = {};
    let currentState = null;
    let currentTabId = null;
    let cachedTabUrl = '';
    let isOpen = false;
    let activeView = 'root'; // 'root' | 'timer' | 'info'
    let countdownInterval = null;
    let statusTimer = null;
    let repeatMode = 'off';

    const VIDEO_ID_RE = /^[A-Za-z0-9_-]{11}$/;

    function extractVideoIdFromUrl(url) {
        if (typeof url !== 'string' || !url) return null;
        try {
            const parsed = new URL(url);
            const v = parsed.searchParams.get('v');
            if (v && VIDEO_ID_RE.test(v)) return v;
            const m = parsed.pathname.match(/^\/(?:embed|live|shorts)\/([A-Za-z0-9_-]{11})(?:[/?#]|$)/);
            if (m) return m[1];
        } catch (e) { /* ignore */ }
        return null;
    }

    function extractVideoIdFromThumbnail(url) {
        if (typeof url !== 'string') return null;
        const m = url.match(/\/vi(?:_webp)?\/([A-Za-z0-9_-]{11})\//);
        return m ? m[1] : null;
    }

    function resolveVideoIdentity() {
        const s = currentState || {};
        const snap = global.TuneAudioPopup && typeof global.TuneAudioPopup.getSnapshot === 'function'
            ? global.TuneAudioPopup.getSnapshot()
            : null;
        let bridgedId = null;
        if (snap && Array.isArray(snap.targets)) {
            const entry = (currentTabId !== null && snap.targets.find((e) => e.target && e.target.tabId === currentTabId && e.snapshot && e.snapshot.metadata && e.snapshot.metadata.videoId))
                || snap.targets.find((e) => e.snapshot && e.snapshot.metadata && e.snapshot.metadata.videoId);
            if (entry) bridgedId = entry.snapshot.metadata.videoId;
        }
        const videoId = (VIDEO_ID_RE.test(s.videoId || '') && s.videoId)
            || (VIDEO_ID_RE.test(bridgedId || '') && bridgedId)
            || extractVideoIdFromUrl(s.url)
            || extractVideoIdFromUrl(cachedTabUrl)
            || extractVideoIdFromThumbnail(s.thumbnail)
            || null;
        const isYtm = s.platform === 'youtube-music' || (typeof cachedTabUrl === 'string' && cachedTabUrl.includes('music.youtube.com'));
        const origin = isYtm ? 'https://music.youtube.com' : 'https://www.youtube.com';
        const url = videoId
            ? `${origin}/watch?v=${videoId}`
            : (s.url || cachedTabUrl || '');
        return { videoId, url };
    }

    function refreshTabUrl(tabId) {
        if (tabId === null || tabId === undefined) return;
        try {
            if (global.chrome && chrome.tabs && typeof chrome.tabs.get === 'function') {
                chrome.tabs.get(tabId, (tab) => {
                    if (chrome.runtime && chrome.runtime.lastError) return;
                    if (tab && typeof tab.url === 'string') {
                        cachedTabUrl = tab.url;
                        if (isOpen && activeView === 'info') updateInfoViewValues();
                    }
                });
            }
        } catch (e) { /* ignore */ }
    }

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

    function formatClock(seconds) {
        if (!Number.isFinite(seconds) || seconds < 0) return '0:00';
        const total = Math.floor(seconds);
        const hrs = Math.floor(total / 3600);
        const mins = Math.floor((total % 3600) / 60);
        const secs = total % 60;
        if (hrs > 0) return `${hrs}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
        return `${mins}:${String(secs).padStart(2, '0')}`;
    }

    function formatRemaining(ms) {
        if (!Number.isFinite(ms) || ms <= 0) return '0:00';
        return formatClock(Math.ceil(ms / 1000));
    }

    function getButton() {
        return document.getElementById('player-options-btn');
    }

    function getMenu() {
        return document.getElementById('ta-player-menu');
    }

    function resolveActiveTarget() {
        const snap = global.TuneAudioPopup && typeof global.TuneAudioPopup.getSnapshot === 'function'
            ? global.TuneAudioPopup.getSnapshot()
            : null;
        if (!snap || !Array.isArray(snap.targets) || !snap.targets.length) return null;
        if (currentTabId !== null) {
            const exact = snap.targets.find((entry) => entry.target && entry.target.tabId === currentTabId && entry.target.frameId === 0)
                || snap.targets.find((entry) => entry.target && entry.target.tabId === currentTabId);
            if (exact) return exact.target;
        }
        return snap.targets[0].target || null;
    }

    function getActiveTimerForTarget() {
        const snap = global.TuneAudioPopup && typeof global.TuneAudioPopup.getSnapshot === 'function'
            ? global.TuneAudioPopup.getSnapshot()
            : null;
        const target = resolveActiveTarget();
        if (!snap || !snap.timers || !snap.timers.items || !target) return null;
        const timer = snap.timers.items[String(target.tabId)] || null;
        if (!timer) return null;
        if (timer.mode === 'duration' && Number.isFinite(timer.deadlineMs) && timer.deadlineMs <= Date.now()) {
            return null;
        }
        return timer;
    }

    function showFeedback(text, isError = false) {
        const el = document.getElementById('ta-player-menu-feedback');
        if (!el) return;
        el.textContent = text;
        el.classList.toggle('is-error', Boolean(isError));
        el.hidden = !text;
        if (statusTimer) clearTimeout(statusTimer);
        if (text) {
            statusTimer = setTimeout(() => {
                el.hidden = true;
                el.textContent = '';
            }, 3000);
        }
    }

    async function copyToClipboard(text, btn) {
        if (!text) return;
        let ok = false;
        try {
            if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
                await navigator.clipboard.writeText(text);
                ok = true;
            }
        } catch (e) { /* fallback below */ }
        if (!ok) {
            try {
                const ta = document.createElement('textarea');
                ta.value = text;
                ta.style.position = 'fixed';
                ta.style.opacity = '0';
                document.body.appendChild(ta);
                ta.select();
                ok = document.execCommand('copy');
                ta.remove();
            } catch (e) { ok = false; }
        }
        if (ok && btn) {
            const prev = btn.textContent;
            btn.textContent = t('playerMenuCopied', 'Copied');
            btn.classList.add('is-copied');
            setTimeout(() => {
                btn.textContent = prev;
                btn.classList.remove('is-copied');
            }, 1400);
        }
    }

    async function startSleepTimer(minutes) {
        const mins = Math.round(Number(minutes));
        if (!Number.isFinite(mins) || mins < 1 || mins > 720) {
            showFeedback(t('playerMenuTimerInvalid', 'Enter 1–720 minutes'), true);
            return;
        }
        if (!global.TuneAudioPopup || typeof global.TuneAudioPopup.send !== 'function') return;
        let target = resolveActiveTarget();
        if (!target && typeof global.TuneAudioPopup.refresh === 'function') {
            await global.TuneAudioPopup.refresh();
            target = resolveActiveTarget();
        }
        if (!target) {
            showFeedback(t('proErrorStaleTarget', 'No active player found'), true);
            return;
        }
        const snap = global.TuneAudioPopup.getSnapshot();
        const rev = snap && snap.timers ? snap.timers.revision : 0;
        const result = await global.TuneAudioPopup.send(
            'setTimer',
            { mode: 'duration', minutes: mins, fade: true },
            { expectedRevision: rev, target }
        );
        if (!result || !result.ok) {
            showFeedback(t((result && result.error && result.error.messageKey) || 'proErrorSaveFailed', 'Could not start timer'), true);
            return;
        }
        await global.TuneAudioPopup.refresh();
        render();
        showFeedback(t('playerMenuTimerStarted', 'Sleep timer set').replace('$1', String(mins)));
    }

    async function cancelSleepTimer() {
        if (!global.TuneAudioPopup || typeof global.TuneAudioPopup.send !== 'function') return;
        const target = resolveActiveTarget();
        if (!target) return;
        const snap = global.TuneAudioPopup.getSnapshot();
        const rev = snap && snap.timers ? snap.timers.revision : 0;
        const result = await global.TuneAudioPopup.send('cancelTimer', {}, { expectedRevision: rev, target });
        if (!result || !result.ok) {
            showFeedback(t('proErrorSaveFailed', 'Could not cancel timer'), true);
            return;
        }
        await global.TuneAudioPopup.refresh();
        render();
        showFeedback(t('proTimerCancelled', 'Sleep timer cancelled'));
    }

    async function handleAddBookmark() {
        const identity = resolveVideoIdentity();
        if (!currentState || !identity.videoId) {
            showFeedback(t('playerMenuBookmarkNoVideo', 'No active video to bookmark'), true);
            return;
        }
        if (!global.TuneAudioPopup || typeof global.TuneAudioPopup.send !== 'function') return;
        const timestampSec = Math.max(0, Math.floor(Number(currentState.currentTime) || 0));
        const durationSec = Number.isFinite(currentState.duration) && currentState.duration > 0
            ? Math.ceil(currentState.duration)
            : null;
        const snap = global.TuneAudioPopup.getSnapshot();
        const rev = snap && snap.bookmarks ? snap.bookmarks.revision : 0;
        const payload = {
            videoId: identity.videoId,
            timestampSec,
            title: String(currentState.title || identity.videoId).slice(0, 512),
            channelName: currentState.channel ? String(currentState.channel).slice(0, 512) : null,
            durationSec,
            note: ''
        };
        const result = await global.TuneAudioPopup.send('bookmarkAdd', payload, { expectedRevision: rev });
        if (!result || !result.ok) {
            showFeedback(t((result && result.error && result.error.messageKey) || 'proErrorSaveFailed', 'Could not save bookmark'), true);
            return;
        }
        await global.TuneAudioPopup.refresh();
        const tsLabel = formatClock(timestampSec);
        if (result.data && result.data.duplicate) {
            showFeedback(t('playerMenuBookmarkDuplicate', 'Already bookmarked at $1').replace('$1', tsLabel));
        } else {
            showFeedback(t('playerMenuBookmarkSaved', 'Bookmarked at $1').replace('$1', tsLabel));
        }
    }

    async function toggleRepeatMode() {
        const nextMode = repeatMode === 'one' ? 'off' : 'one';
        repeatMode = nextMode;
        if (currentState) currentState.repeatMode = nextMode;
        const targetTab = currentTabId !== null ? currentTabId : (resolveActiveTarget()?.tabId ?? null);
        try {
            if (global.chrome && chrome.storage && chrome.storage.sync) {
                chrome.storage.sync.set({ repeatMode: nextMode }, () => { void chrome.runtime.lastError; });
            }
            if (targetTab !== null && global.chrome && chrome.tabs && chrome.tabs.sendMessage) {
                chrome.tabs.sendMessage(targetTab, { action: 'setRepeatMode', mode: nextMode }, () => {
                    void chrome.runtime.lastError;
                });
            }
        } catch (e) { /* ignore */ }
        render();
        showFeedback(nextMode === 'one'
            ? t('playerMenuRepeatOneActive', 'Repeat One enabled')
            : t('playerMenuRepeatOffActive', 'Repeat Off'));
    }

    function createSvg(paths) {
        const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
        svg.setAttribute('viewBox', '0 0 24 24');
        svg.setAttribute('width', '15');
        svg.setAttribute('height', '15');
        svg.setAttribute('fill', 'none');
        svg.setAttribute('stroke', 'currentColor');
        svg.setAttribute('stroke-width', '2');
        svg.setAttribute('stroke-linecap', 'round');
        svg.setAttribute('stroke-linejoin', 'round');
        svg.setAttribute('aria-hidden', 'true');
        paths.forEach((d) => {
            const p = document.createElementNS('http://www.w3.org/2000/svg', 'path');
            p.setAttribute('d', d);
            svg.appendChild(p);
        });
        return svg;
    }

    function buildBackHeader(titleText) {
        const head = document.createElement('div');
        head.className = 'ta-pm-subhead';
        const back = document.createElement('button');
        back.type = 'button';
        back.className = 'ta-pm-back';
        back.setAttribute('aria-label', t('backToPopup', 'Back'));
        back.appendChild(createSvg(['M15 18l-6-6 6-6']));
        back.addEventListener('click', (e) => {
            e.stopPropagation();
            activeView = 'root';
            render();
        });
        const title = document.createElement('span');
        title.className = 'ta-pm-subtitle';
        title.textContent = titleText;
        head.append(back, title);
        return head;
    }

    function renderRootView(body) {
        const activeTimer = getActiveTimerForTarget();
        const timerBadge = activeTimer
            ? (activeTimer.mode === 'duration' && Number.isFinite(activeTimer.deadlineMs)
                ? formatRemaining(activeTimer.deadlineMs - Date.now())
                : t('proTimerAtVideoEnd', 'End'))
            : '';

        const items = [
            {
                id: 'sleep-timer',
                label: t('playerMenuSleepTimer', 'Sleep Timer'),
                icon: ['M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z'],
                badge: timerBadge,
                active: Boolean(activeTimer),
                hasSubmenu: true,
                onClick: () => { activeView = 'timer'; render(); }
            },
            {
                id: 'add-bookmark',
                label: t('playerMenuAddBookmark', 'Add Bookmark'),
                icon: ['M6 3h12v18l-6-4-6 4V3Z', 'M12 8v5', 'M9.5 10.5h5'],
                badge: currentState && Number.isFinite(currentState.currentTime) ? formatClock(currentState.currentTime) : '',
                active: false,
                hasSubmenu: false,
                onClick: () => { handleAddBookmark(); }
            },
            {
                id: 'repeat-mode',
                label: t('playerMenuRepeatMode', 'Repeat Mode'),
                icon: ['M17 2l4 4-4 4', 'M3 11v-1a4 4 0 0 1 4-4h14', 'M7 22l-4-4 4-4', 'M21 13v1a4 4 0 0 1-4 4H3'],
                badge: repeatMode === 'one' ? t('playerMenuRepeatOne', 'One') : t('playerMenuRepeatOff', 'Off'),
                active: repeatMode === 'one',
                hasSubmenu: false,
                onClick: () => { toggleRepeatMode(); }
            },
            {
                id: 'audio-info',
                label: t('playerMenuAudioInfo', 'Audio Information'),
                icon: ['M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20Z', 'M12 16v-4', 'M12 8h.01'],
                badge: '',
                active: false,
                hasSubmenu: true,
                onClick: () => { activeView = 'info'; render(); }
            }
        ];

        items.forEach((item) => {
            const btn = document.createElement('button');
            btn.type = 'button';
            btn.role = 'menuitem';
            btn.className = 'ta-pm-item' + (item.active ? ' is-active' : '');
            btn.dataset.pmAction = item.id;

            const left = document.createElement('span');
            left.className = 'ta-pm-item-left';
            left.appendChild(createSvg(item.icon));
            const label = document.createElement('span');
            label.textContent = item.label;
            left.appendChild(label);

            const right = document.createElement('span');
            right.className = 'ta-pm-item-right';
            if (item.badge) {
                const badge = document.createElement('span');
                badge.className = 'ta-pm-badge' + (item.active ? ' is-active' : '');
                if (item.id === 'sleep-timer') badge.id = 'ta-pm-timer-badge';
                badge.textContent = item.badge;
                right.appendChild(badge);
            }
            if (item.hasSubmenu) {
                right.appendChild(createSvg(['M9 18l6-6-6-6']));
            }

            btn.append(left, right);
            btn.addEventListener('click', (e) => {
                e.stopPropagation();
                item.onClick();
            });
            body.appendChild(btn);
        });
    }

    function renderTimerView(body) {
        body.appendChild(buildBackHeader(t('playerMenuSleepTimer', 'Sleep Timer')));

        const activeTimer = getActiveTimerForTarget();
        if (activeTimer) {
            const statusBox = document.createElement('div');
            statusBox.className = 'ta-pm-timer-active';
            const remaining = document.createElement('span');
            remaining.id = 'ta-pm-timer-remaining';
            remaining.textContent = activeTimer.mode === 'duration' && Number.isFinite(activeTimer.deadlineMs)
                ? `${t('playerMenuTimerRemaining', 'Remaining')}: ${formatRemaining(activeTimer.deadlineMs - Date.now())}`
                : t('proTimerAtVideoEnd', 'At end of video');
            const cancelBtn = document.createElement('button');
            cancelBtn.type = 'button';
            cancelBtn.className = 'ta-pm-cancel-btn';
            cancelBtn.textContent = t('playerMenuTimerCancel', 'Cancel');
            cancelBtn.addEventListener('click', (e) => {
                e.stopPropagation();
                cancelSleepTimer();
            });
            statusBox.append(remaining, cancelBtn);
            body.appendChild(statusBox);
        }

        const grid = document.createElement('div');
        grid.className = 'ta-pm-preset-grid';
        TIMER_PRESETS_MIN.forEach((mins) => {
            const chip = document.createElement('button');
            chip.type = 'button';
            chip.className = 'ta-pm-preset-btn';
            chip.textContent = `${mins} ${t('playerMenuMinutesShort', 'min')}`;
            chip.addEventListener('click', (e) => {
                e.stopPropagation();
                startSleepTimer(mins);
            });
            grid.appendChild(chip);
        });
        body.appendChild(grid);

        const form = document.createElement('form');
        form.className = 'ta-pm-custom-timer';
        const input = document.createElement('input');
        input.type = 'number';
        input.min = '1';
        input.max = '720';
        input.step = '1';
        input.placeholder = t('playerMenuCustomMinutes', 'Custom (min)');
        input.setAttribute('aria-label', t('playerMenuCustomMinutes', 'Custom (min)'));
        const setBtn = document.createElement('button');
        setBtn.type = 'submit';
        setBtn.className = 'ta-pm-set-btn';
        setBtn.textContent = t('playerMenuTimerSet', 'Set');
        form.addEventListener('submit', (e) => {
            e.preventDefault();
            e.stopPropagation();
            startSleepTimer(input.value);
        });
        form.append(input, setBtn);
        body.appendChild(form);
    }

    function computeInfoFields() {
        const s = currentState || {};
        const identity = resolveVideoIdentity();
        const platformLabel = s.platform === 'youtube-music' ? 'YouTube Music' : 'YouTube';
        const statusLabel = s.paused === false
            ? t('playerMenuStatusPlaying', 'Playing')
            : t('playerMenuStatusPaused', 'Paused');
        const speedLabel = Number.isFinite(s.playbackSpeed) ? `${s.playbackSpeed}x` : '—';
        const volumeLabel = Number.isFinite(s.volume)
            ? `${Math.round(s.volume * 100)}%${s.muted ? ` (${t('playerMenuMuted', 'Muted')})` : ''}`
            : '—';
        const posLabel = Number.isFinite(s.currentTime)
            ? `${formatClock(s.currentTime)} / ${formatClock(s.duration)}`
            : '—';
        return {
            videoId: identity.videoId,
            url: identity.url,
            values: {
                title: s.title || '—',
                channel: s.channel || '—',
                position: posLabel,
                speed: speedLabel,
                volume: volumeLabel,
                platform: platformLabel,
                status: statusLabel,
                videoId: identity.videoId || '—'
            }
        };
    }

    function updateInfoViewValues() {
        const menu = getMenu();
        if (!menu) return;
        const info = computeInfoFields();
        Object.entries(info.values).forEach(([key, val]) => {
            const dd = menu.querySelector(`[data-pm-field="${key}"]`);
            if (dd && dd.textContent !== val) {
                dd.textContent = val;
                dd.title = val;
            }
        });
        const copyIdBtn = document.getElementById('ta-pm-copy-id');
        if (copyIdBtn) copyIdBtn.disabled = !info.videoId;
        const copyUrlBtn = document.getElementById('ta-pm-copy-url');
        if (copyUrlBtn) copyUrlBtn.disabled = !info.url;
    }

    function renderInfoView(body) {
        body.appendChild(buildBackHeader(t('playerMenuAudioInfo', 'Audio Information')));
        const info = computeInfoFields();
        const rows = [
            ['title', t('playerMenuInfoTitle', 'Title')],
            ['channel', t('playerMenuInfoChannel', 'Channel')],
            ['position', t('playerMenuInfoPosition', 'Position')],
            ['speed', t('playerMenuInfoSpeed', 'Speed')],
            ['volume', t('playerMenuInfoVolume', 'Volume')],
            ['platform', t('playerMenuInfoPlatform', 'Platform')],
            ['status', t('playerMenuInfoStatus', 'Status')],
            ['videoId', t('playerMenuInfoVideoId', 'Video ID')]
        ];

        const dl = document.createElement('dl');
        dl.className = 'ta-pm-info-list';
        rows.forEach(([fieldKey, label]) => {
            const val = info.values[fieldKey];
            const row = document.createElement('div');
            row.className = 'ta-pm-info-row';
            const dt = document.createElement('dt');
            dt.textContent = label;
            const dd = document.createElement('dd');
            dd.dataset.pmField = fieldKey;
            dd.textContent = val;
            dd.title = val;
            row.append(dt, dd);
            dl.appendChild(row);
        });
        body.appendChild(dl);

        const actions = document.createElement('div');
        actions.className = 'ta-pm-copy-actions';
        const copyIdBtn = document.createElement('button');
        copyIdBtn.id = 'ta-pm-copy-id';
        copyIdBtn.type = 'button';
        copyIdBtn.className = 'ta-pm-copy-btn';
        copyIdBtn.textContent = t('playerMenuCopyId', 'Copy ID');
        copyIdBtn.disabled = !info.videoId;
        copyIdBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            const live = resolveVideoIdentity();
            copyToClipboard(live.videoId, copyIdBtn);
        });

        const copyUrlBtn = document.createElement('button');
        copyUrlBtn.id = 'ta-pm-copy-url';
        copyUrlBtn.type = 'button';
        copyUrlBtn.className = 'ta-pm-copy-btn';
        copyUrlBtn.textContent = t('playerMenuCopyUrl', 'Copy URL');
        copyUrlBtn.disabled = !info.url;
        copyUrlBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            const live = resolveVideoIdentity();
            copyToClipboard(live.url, copyUrlBtn);
        });

        actions.append(copyIdBtn, copyUrlBtn);
        body.appendChild(actions);
    }

    function updateCountdownDisplay() {
        if (!isOpen) return;
        const activeTimer = getActiveTimerForTarget();
        if (!activeTimer || activeTimer.mode !== 'duration' || !Number.isFinite(activeTimer.deadlineMs)) return;
        const rem = formatRemaining(activeTimer.deadlineMs - Date.now());
        const badge = document.getElementById('ta-pm-timer-badge');
        if (badge) badge.textContent = rem;
        const remEl = document.getElementById('ta-pm-timer-remaining');
        if (remEl) remEl.textContent = `${t('playerMenuTimerRemaining', 'Remaining')}: ${rem}`;
    }

    function positionMenu() {
        const menu = getMenu();
        if (!menu || menu.hidden) return;
        // Reset inline adjustments before measuring
        menu.style.maxHeight = '';
        const rect = menu.getBoundingClientRect();
        const vw = global.innerWidth || 500;
        const vh = global.innerHeight || 600;
        if (rect.bottom > vh - 8) {
            const avail = Math.max(160, vh - rect.top - 10);
            menu.style.maxHeight = `${avail}px`;
        }
        if (rect.left < 8) {
            menu.style.insetInlineEnd = '0px';
        } else if (rect.right > vw - 8) {
            menu.style.insetInlineEnd = '0px';
        }
    }

    function render() {
        const menu = getMenu();
        if (!menu) return;
        let body = menu.querySelector('.ta-pm-body');
        let feedback = document.getElementById('ta-player-menu-feedback');
        if (!body) {
            body = document.createElement('div');
            body.className = 'ta-pm-body';
            menu.appendChild(body);
        }
        if (!feedback) {
            feedback = document.createElement('p');
            feedback.id = 'ta-player-menu-feedback';
            feedback.className = 'ta-pm-feedback';
            feedback.setAttribute('role', 'status');
            feedback.setAttribute('aria-live', 'polite');
            feedback.hidden = true;
            menu.appendChild(feedback);
        }
        body.replaceChildren();
        if (activeView === 'timer') renderTimerView(body);
        else if (activeView === 'info') renderInfoView(body);
        else renderRootView(body);
        positionMenu();
    }

    function open() {
        const btn = getButton();
        const menu = getMenu();
        if (!btn || !menu) return;
        isOpen = true;
        activeView = 'root';
        menu.hidden = false;
        btn.setAttribute('aria-expanded', 'true');
        btn.classList.add('is-open');
        render();
        if (countdownInterval) clearInterval(countdownInterval);
        countdownInterval = setInterval(updateCountdownDisplay, 1000);
        const first = menu.querySelector('button:not(:disabled)');
        if (first) first.focus();
    }

    function close(restoreFocus = false) {
        const btn = getButton();
        const menu = getMenu();
        if (!isOpen) return;
        isOpen = false;
        activeView = 'root';
        if (menu) menu.hidden = true;
        if (btn) {
            btn.setAttribute('aria-expanded', 'false');
            btn.classList.remove('is-open');
            if (restoreFocus) btn.focus();
        }
        if (countdownInterval) {
            clearInterval(countdownInterval);
            countdownInterval = null;
        }
    }

    function toggle() {
        if (isOpen) close(true);
        else open();
    }

    function updateState(state, tabId) {
        currentState = state ? Object.assign({}, state) : null;
        if (tabId !== undefined && tabId !== currentTabId) {
            currentTabId = tabId;
            cachedTabUrl = '';
            refreshTabUrl(tabId);
        } else if (tabId !== undefined && !cachedTabUrl) {
            refreshTabUrl(tabId);
        }
        if (state && (state.repeatMode === 'one' || state.repeatMode === 'off')) {
            repeatMode = state.repeatMode;
        }
        if (isOpen && activeView === 'info') {
            updateInfoViewValues();
        }
    }

    function setLocale(nextMessages) {
        if (nextMessages && typeof nextMessages === 'object') {
            messages = nextMessages;
            if (isOpen) render();
        }
    }

    function bindEvents() {
        const btn = getButton();
        const menu = getMenu();
        if (!btn || !menu) return;

        btn.addEventListener('click', (e) => {
            e.preventDefault();
            e.stopPropagation();
            toggle();
        });

        menu.addEventListener('click', (e) => {
            e.stopPropagation();
        });

        document.addEventListener('click', (e) => {
            if (!isOpen) return;
            if (menu.contains(e.target) || btn.contains(e.target)) return;
            close(false);
        });

        document.addEventListener('keydown', (e) => {
            if (!isOpen) return;
            if (e.key === 'Escape') {
                e.preventDefault();
                e.stopPropagation();
                close(true);
                return;
            }
            if (activeView === 'root' && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
                const items = Array.from(menu.querySelectorAll('[role="menuitem"]'));
                if (!items.length) return;
                e.preventDefault();
                const idx = items.indexOf(document.activeElement);
                const next = e.key === 'ArrowDown'
                    ? (idx + 1) % items.length
                    : (idx - 1 + items.length) % items.length;
                items[next].focus();
            }
        });

        // Load persisted repeatMode
        try {
            if (global.chrome && chrome.storage && chrome.storage.sync) {
                chrome.storage.sync.get(['repeatMode'], (res) => {
                    if (res && (res.repeatMode === 'one' || res.repeatMode === 'off')) {
                        repeatMode = res.repeatMode;
                        if (isOpen) render();
                    }
                });
            }
        } catch (e) { /* ignore */ }
    }

    if (typeof document !== 'undefined') {
        if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', bindEvents);
        else bindEvents();
    }

    global.TuneAudioPlayerMenu = Object.freeze({
        open,
        close,
        toggle,
        isOpen: () => isOpen,
        updateState,
        setLocale,
        getRepeatMode: () => repeatMode,
        startSleepTimer,
        cancelSleepTimer,
        handleAddBookmark,
        toggleRepeatMode
    });
})(globalThis);
