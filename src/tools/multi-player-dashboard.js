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

// TuneAudio 2.0 Multi-Player Control Center Dashboard.
// Renders one independent card per active YouTube / YouTube Music session,
// keyed by stable sessionId (never array index), with per-card controls and
// an independent top-right vertical three-dot (⋮) tools menu per card.
(function initTuneAudioMultiPlayer(global) {
    'use strict';

    if (global.TuneAudioMultiPlayer) return;

    const TIMER_PRESETS_MIN = Object.freeze([5, 10, 15, 30, 45, 60]);
    const SPEED_OPTIONS = Object.freeze([0.25, 0.5, 0.75, 1, 1.25, 1.5, 1.75, 2]);
    const VOLUME_OPTIONS = Object.freeze([0, 0.25, 0.5, 0.75, 1]);

    let messages = {};
    let sessionsMap = new Map(); // sessionId -> session
    let collapsedIds = new Set();
    let openMenuSessionId = null;
    let openMenuView = 'root'; // 'root' | 'timer' | 'info'
    let countdownInterval = null;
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

    function createSvg(paths, size = 15, fill = 'none') {
        const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
        svg.setAttribute('viewBox', '0 0 24 24');
        svg.setAttribute('width', String(size));
        svg.setAttribute('height', String(size));
        svg.setAttribute('fill', fill);
        if (fill === 'none') {
            svg.setAttribute('stroke', 'currentColor');
            svg.setAttribute('stroke-width', '2');
            svg.setAttribute('stroke-linecap', 'round');
            svg.setAttribute('stroke-linejoin', 'round');
        }
        svg.setAttribute('aria-hidden', 'true');
        paths.forEach((d) => {
            const p = document.createElementNS('http://www.w3.org/2000/svg', 'path');
            p.setAttribute('d', d);
            svg.appendChild(p);
        });
        return svg;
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
                    setSessions(res.sessions);
                    resolve(res.sessions);
                });
            } catch (e) {
                resolve([]);
            }
        });
    }

    function resolveTargetForTab(tabId) {
        const snap = global.TuneAudioPopup && typeof global.TuneAudioPopup.getSnapshot === 'function'
            ? global.TuneAudioPopup.getSnapshot()
            : null;
        if (!snap || !Array.isArray(snap.targets)) return null;
        const entry = snap.targets.find((e) => e.target && e.target.tabId === tabId && e.target.frameId === 0)
            || snap.targets.find((e) => e.target && e.target.tabId === tabId);
        return entry ? entry.target : null;
    }

    function getTimerForTab(tabId) {
        const snap = global.TuneAudioPopup && typeof global.TuneAudioPopup.getSnapshot === 'function'
            ? global.TuneAudioPopup.getSnapshot()
            : null;
        if (!snap || !snap.timers || !snap.timers.items) return null;
        const timer = snap.timers.items[String(tabId)] || null;
        if (!timer) return null;
        if (timer.mode === 'duration' && Number.isFinite(timer.deadlineMs) && timer.deadlineMs <= Date.now()) return null;
        return timer;
    }

    function showCardFeedback(card, text, isError = false) {
        const el = card && card.querySelector('.ta-mp-menu-feedback');
        if (!el) return;
        el.textContent = text;
        el.classList.toggle('is-error', Boolean(isError));
        el.hidden = !text;
        if (el._hideTimer) clearTimeout(el._hideTimer);
        if (text) {
            el._hideTimer = setTimeout(() => {
                el.hidden = true;
                el.textContent = '';
            }, 2800);
        }
    }

    async function copyText(text, btn) {
        if (!text) return;
        let ok = false;
        try {
            if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
                await navigator.clipboard.writeText(text);
                ok = true;
            }
        } catch (e) { /* fallback */ }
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
            setTimeout(() => { btn.textContent = prev; }, 1400);
        }
    }

    async function startSessionTimer(session, minutes, card) {
        const mins = Math.round(Number(minutes));
        if (!Number.isFinite(mins) || mins < 1 || mins > 720) {
            showCardFeedback(card, t('playerMenuTimerInvalid', 'Enter 1–720 minutes'), true);
            return;
        }
        if (!global.TuneAudioPopup || typeof global.TuneAudioPopup.send !== 'function') return;
        let target = resolveTargetForTab(session.tabId);
        if (!target && typeof global.TuneAudioPopup.refresh === 'function') {
            await global.TuneAudioPopup.refresh();
            target = resolveTargetForTab(session.tabId);
        }
        if (!target) {
            showCardFeedback(card, t('proErrorStaleTarget', 'No active player found'), true);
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
            showCardFeedback(card, t('proErrorSaveFailed', 'Could not start timer'), true);
            return;
        }
        await global.TuneAudioPopup.refresh();
        renderCardMenu(card, session);
        showCardFeedback(card, t('playerMenuTimerStarted', 'Sleep timer set for $1 min').replace('$1', String(mins)));
    }

    async function cancelSessionTimer(session, card) {
        if (!global.TuneAudioPopup || typeof global.TuneAudioPopup.send !== 'function') return;
        const target = resolveTargetForTab(session.tabId);
        if (!target) return;
        const snap = global.TuneAudioPopup.getSnapshot();
        const rev = snap && snap.timers ? snap.timers.revision : 0;
        const result = await global.TuneAudioPopup.send('cancelTimer', {}, { expectedRevision: rev, target });
        if (!result || !result.ok) {
            showCardFeedback(card, t('proErrorSaveFailed', 'Could not cancel timer'), true);
            return;
        }
        await global.TuneAudioPopup.refresh();
        renderCardMenu(card, session);
        showCardFeedback(card, t('proTimerCancelled', 'Sleep timer cancelled'));
    }

    async function addSessionBookmark(session, card) {
        if (!session || !session.videoId) {
            showCardFeedback(card, t('playerMenuBookmarkNoVideo', 'No active video to bookmark'), true);
            return;
        }
        if (!global.TuneAudioPopup || typeof global.TuneAudioPopup.send !== 'function') return;
        const timestampSec = Math.max(0, Math.floor(Number(session.currentTime) || 0));
        const durationSec = Number.isFinite(session.duration) && session.duration > 0 ? Math.ceil(session.duration) : null;
        const snap = global.TuneAudioPopup.getSnapshot();
        const rev = snap && snap.bookmarks ? snap.bookmarks.revision : 0;
        const result = await global.TuneAudioPopup.send(
            'bookmarkAdd',
            {
                videoId: session.videoId,
                timestampSec,
                title: String(session.title || session.videoId).slice(0, 512),
                channelName: session.channel ? String(session.channel).slice(0, 512) : null,
                durationSec,
                note: ''
            },
            { expectedRevision: rev }
        );
        if (!result || !result.ok) {
            showCardFeedback(card, t('proErrorSaveFailed', 'Could not save bookmark'), true);
            return;
        }
        await global.TuneAudioPopup.refresh();
        const tsLabel = formatClock(timestampSec);
        if (result.data && result.data.duplicate) {
            showCardFeedback(card, t('playerMenuBookmarkDuplicate', 'Already bookmarked at $1').replace('$1', tsLabel));
        } else {
            showCardFeedback(card, t('playerMenuBookmarkSaved', 'Bookmarked at $1').replace('$1', tsLabel));
        }
    }

    async function toggleSessionRepeat(session, card) {
        const nextMode = session.repeatMode === 'one' ? 'off' : 'one';
        const res = await sendCommand(session.sessionId, 'setRepeatMode', { mode: nextMode });
        if (res && res.ok) {
            session.repeatMode = nextMode;
            sessionsMap.set(session.sessionId, session);
            renderCardMenu(card, session);
            showCardFeedback(card, nextMode === 'one'
                ? t('playerMenuRepeatOneActive', 'Repeat One enabled')
                : t('playerMenuRepeatOffActive', 'Repeat Off'));
        }
    }

    function renderCardMenu(card, session) {
        const menu = card.querySelector('.ta-mp-menu');
        if (!menu) return;
        const body = menu.querySelector('.ta-pm-body');
        if (!body) return;
        body.replaceChildren();

        const makeSubhead = (titleText) => {
            const head = document.createElement('div');
            head.className = 'ta-pm-subhead';
            const back = document.createElement('button');
            back.type = 'button';
            back.className = 'ta-pm-back';
            back.setAttribute('aria-label', t('backToPopup', 'Back'));
            back.appendChild(createSvg(['M15 18l-6-6 6-6']));
            back.addEventListener('click', (e) => {
                e.stopPropagation();
                openMenuView = 'root';
                renderCardMenu(card, sessionsMap.get(session.sessionId) || session);
            });
            const title = document.createElement('span');
            title.className = 'ta-pm-subtitle';
            title.textContent = titleText;
            head.append(back, title);
            return head;
        };

        if (openMenuView === 'timer') {
            body.appendChild(makeSubhead(t('playerMenuSleepTimer', 'Sleep Timer')));
            const activeTimer = getTimerForTab(session.tabId);
            if (activeTimer) {
                const box = document.createElement('div');
                box.className = 'ta-pm-timer-active';
                const rem = document.createElement('span');
                rem.className = 'ta-mp-timer-rem';
                rem.textContent = activeTimer.mode === 'duration' && Number.isFinite(activeTimer.deadlineMs)
                    ? `${t('playerMenuTimerRemaining', 'Remaining')}: ${formatRemaining(activeTimer.deadlineMs - Date.now())}`
                    : t('proTimerAtVideoEnd', 'At end of video');
                const cancelBtn = document.createElement('button');
                cancelBtn.type = 'button';
                cancelBtn.className = 'ta-pm-cancel-btn';
                cancelBtn.textContent = t('playerMenuTimerCancel', 'Cancel');
                cancelBtn.addEventListener('click', (e) => { e.stopPropagation(); cancelSessionTimer(session, card); });
                box.append(rem, cancelBtn);
                body.appendChild(box);
            }
            const grid = document.createElement('div');
            grid.className = 'ta-pm-preset-grid';
            TIMER_PRESETS_MIN.forEach((mins) => {
                const chip = document.createElement('button');
                chip.type = 'button';
                chip.className = 'ta-pm-preset-btn';
                chip.textContent = `${mins} ${t('playerMenuMinutesShort', 'min')}`;
                chip.addEventListener('click', (e) => { e.stopPropagation(); startSessionTimer(session, mins, card); });
                grid.appendChild(chip);
            });
            body.appendChild(grid);
            const form = document.createElement('form');
            form.className = 'ta-pm-custom-timer';
            const input = document.createElement('input');
            input.type = 'number';
            input.min = '1';
            input.max = '720';
            input.placeholder = t('playerMenuCustomMinutes', 'Custom (min)');
            const setBtn = document.createElement('button');
            setBtn.type = 'submit';
            setBtn.className = 'ta-pm-set-btn';
            setBtn.textContent = t('playerMenuTimerSet', 'Set');
            form.addEventListener('submit', (e) => {
                e.preventDefault();
                e.stopPropagation();
                startSessionTimer(session, input.value, card);
            });
            form.append(input, setBtn);
            body.appendChild(form);
            return;
        }

        if (openMenuView === 'info') {
            body.appendChild(makeSubhead(t('playerMenuAudioInfo', 'Audio Information')));
            const s = sessionsMap.get(session.sessionId) || session;
            const rows = [
                ['title', t('playerMenuInfoTitle', 'Title'), s.title || '—'],
                ['channel', t('playerMenuInfoChannel', 'Channel'), s.channel || '—'],
                ['position', t('playerMenuInfoPosition', 'Position'), `${formatClock(s.currentTime)} / ${formatClock(s.duration)}`],
                ['speed', t('playerMenuInfoSpeed', 'Speed'), `${s.playbackSpeed}x`],
                ['volume', t('playerMenuInfoVolume', 'Volume'), `${Math.round(s.volume * 100)}%${s.muted ? ` (${t('playerMenuMuted', 'Muted')})` : ''}`],
                ['platform', t('playerMenuInfoPlatform', 'Platform'), s.platform === 'youtube-music' ? 'YouTube Music' : 'YouTube'],
                ['status', t('playerMenuInfoStatus', 'Status'), s.status === 'PLAYING' ? t('playerMenuStatusPlaying', 'Playing') : t('playerMenuStatusPaused', 'Paused')],
                ['videoId', t('playerMenuInfoVideoId', 'Video ID'), s.videoId || '—']
            ];
            const dl = document.createElement('dl');
            dl.className = 'ta-pm-info-list';
            rows.forEach(([key, label, val]) => {
                const row = document.createElement('div');
                row.className = 'ta-pm-info-row';
                const dt = document.createElement('dt');
                dt.textContent = label;
                const dd = document.createElement('dd');
                dd.dataset.mpInfoField = key;
                dd.textContent = val;
                dd.title = val;
                row.append(dt, dd);
                dl.appendChild(row);
            });
            body.appendChild(dl);
            const actions = document.createElement('div');
            actions.className = 'ta-pm-copy-actions';
            const copyId = document.createElement('button');
            copyId.type = 'button';
            copyId.className = 'ta-pm-copy-btn';
            copyId.textContent = t('playerMenuCopyId', 'Copy ID');
            copyId.disabled = !s.videoId;
            copyId.addEventListener('click', (e) => { e.stopPropagation(); copyText((sessionsMap.get(session.sessionId) || s).videoId, copyId); });
            const copyUrl = document.createElement('button');
            copyUrl.type = 'button';
            copyUrl.className = 'ta-pm-copy-btn';
            copyUrl.textContent = t('playerMenuCopyUrl', 'Copy URL');
            copyUrl.disabled = !s.url;
            copyUrl.addEventListener('click', (e) => { e.stopPropagation(); copyText((sessionsMap.get(session.sessionId) || s).url, copyUrl); });
            actions.append(copyId, copyUrl);
            body.appendChild(actions);
            return;
        }

        // Root menu (4 items)
        const s = sessionsMap.get(session.sessionId) || session;
        const activeTimer = getTimerForTab(s.tabId);
        const timerBadge = activeTimer && activeTimer.mode === 'duration' && Number.isFinite(activeTimer.deadlineMs)
            ? formatRemaining(activeTimer.deadlineMs - Date.now()) : '';
        const items = [
            {
                id: 'sleep-timer',
                label: t('playerMenuSleepTimer', 'Sleep Timer'),
                icon: ['M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z'],
                badge: timerBadge,
                active: Boolean(activeTimer),
                sub: true,
                onClick: () => { openMenuView = 'timer'; renderCardMenu(card, s); }
            },
            {
                id: 'add-bookmark',
                label: t('playerMenuAddBookmark', 'Add Bookmark'),
                icon: ['M6 3h12v18l-6-4-6 4V3Z', 'M12 8v5', 'M9.5 10.5h5'],
                badge: formatClock(s.currentTime),
                active: false,
                sub: false,
                onClick: () => { addSessionBookmark(s, card); }
            },
            {
                id: 'repeat-mode',
                label: t('playerMenuRepeatMode', 'Repeat Mode'),
                icon: ['M17 2l4 4-4 4', 'M3 11v-1a4 4 0 0 1 4-4h14', 'M7 22l-4-4 4-4', 'M21 13v1a4 4 0 0 1-4 4H3'],
                badge: s.repeatMode === 'one' ? t('playerMenuRepeatOne', 'One') : t('playerMenuRepeatOff', 'Off'),
                active: s.repeatMode === 'one',
                sub: false,
                onClick: () => { toggleSessionRepeat(s, card); }
            },
            {
                id: 'audio-info',
                label: t('playerMenuAudioInfo', 'Audio Information'),
                icon: ['M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20Z', 'M12 16v-4', 'M12 8h.01'],
                badge: '',
                active: false,
                sub: true,
                onClick: () => { openMenuView = 'info'; renderCardMenu(card, s); }
            }
        ];
        items.forEach((item) => {
            const btn = document.createElement('button');
            btn.type = 'button';
            btn.role = 'menuitem';
            btn.className = 'ta-pm-item' + (item.active ? ' is-active' : '');
            const left = document.createElement('span');
            left.className = 'ta-pm-item-left';
            left.appendChild(createSvg(item.icon));
            const lbl = document.createElement('span');
            lbl.textContent = item.label;
            left.appendChild(lbl);
            const right = document.createElement('span');
            right.className = 'ta-pm-item-right';
            if (item.badge) {
                const badge = document.createElement('span');
                badge.className = 'ta-pm-badge' + (item.active ? ' is-active' : '');
                badge.textContent = item.badge;
                right.appendChild(badge);
            }
            if (item.sub) right.appendChild(createSvg(['M9 18l6-6-6-6']));
            btn.append(left, right);
            btn.addEventListener('click', (e) => { e.stopPropagation(); item.onClick(); });
            body.appendChild(btn);
        });
    }

    function closeOpenMenu() {
        if (!openMenuSessionId) return;
        const container = document.getElementById('ta-session-list');
        if (container) {
            const prevCard = container.querySelector(`[data-session-id="${openMenuSessionId}"]`);
            if (prevCard) {
                const menu = prevCard.querySelector('.ta-mp-menu');
                const btn = prevCard.querySelector('.ta-mp-options-btn');
                if (menu) menu.hidden = true;
                if (btn) {
                    btn.setAttribute('aria-expanded', 'false');
                    btn.classList.remove('is-open');
                }
            }
        }
        openMenuSessionId = null;
        openMenuView = 'root';
    }

    function statusText(status) {
        if (status === 'PLAYING') return t('playerMenuStatusPlaying', 'Playing');
        if (status === 'BUFFERING') return t('mpStatusBuffering', 'Buffering');
        if (status === 'UNAVAILABLE') return t('mpStatusUnavailable', 'Unavailable');
        return t('playerMenuStatusPaused', 'Paused');
    }

    function buildCard(session) {
        const card = document.createElement('article');
        card.className = 'ta-mp-card';
        card.dataset.sessionId = session.sessionId;

        // Top badge row: Platform | Status | Open Tab | Collapse | Three-dot (⋮)
        const head = document.createElement('div');
        head.className = 'ta-mp-card-head';

        const metaBadges = document.createElement('div');
        metaBadges.className = 'ta-mp-badges';
        const platBadge = document.createElement('span');
        platBadge.className = 'ta-mp-platform';
        const statusBadge = document.createElement('span');
        statusBadge.className = 'ta-mp-status';
        metaBadges.append(platBadge, statusBadge);

        const headActions = document.createElement('div');
        headActions.className = 'ta-mp-head-actions';

        const toggleLabel = document.createElement('label');
        toggleLabel.className = 'ta-sm-toggle ta-mp-toggle';
        toggleLabel.addEventListener('click', (e) => e.stopPropagation());
        const toggleInput = document.createElement('input');
        toggleInput.type = 'checkbox';
        toggleInput.className = 'ta-sm-toggle-input ta-mp-toggle-input';
        toggleInput.setAttribute('role', 'switch');
        toggleInput.setAttribute('aria-label', t('smToggleSession', 'Toggle TuneAudio for this session'));
        toggleInput.addEventListener('click', (e) => e.stopPropagation());
        toggleInput.addEventListener('change', (e) => {
            e.stopPropagation();
            sendCommand(session.sessionId, 'setSessionEnabled', { enabled: Boolean(toggleInput.checked) });
        });
        const toggleSlider = document.createElement('span');
        toggleSlider.className = 'ta-sm-toggle-slider';
        toggleSlider.setAttribute('aria-hidden', 'true');
        toggleLabel.append(toggleInput, toggleSlider);

        const openTabBtn = document.createElement('button');
        openTabBtn.type = 'button';
        openTabBtn.className = 'ta-mp-open-tab';
        openTabBtn.textContent = t('mpOpenTab', 'Open Tab');
        openTabBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            sendCommand(session.sessionId, 'focusTab');
        });

        const collapseBtn = document.createElement('button');
        collapseBtn.type = 'button';
        collapseBtn.className = 'ta-mp-collapse-btn';
        collapseBtn.setAttribute('aria-label', t('mpToggleCollapse', 'Toggle compact view'));
        collapseBtn.appendChild(createSvg(['M6 9l6 6 6-6'], 14));
        collapseBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            if (collapsedIds.has(session.sessionId)) collapsedIds.delete(session.sessionId);
            else collapsedIds.add(session.sessionId);
            card.classList.toggle('is-collapsed', collapsedIds.has(session.sessionId));
        });

        const optionsBtn = document.createElement('button');
        optionsBtn.type = 'button';
        optionsBtn.className = 'track-options-btn ta-mp-options-btn';
        optionsBtn.title = t('playerMenuOptions', 'Player options');
        optionsBtn.setAttribute('aria-label', t('playerMenuOptions', 'Player options'));
        optionsBtn.setAttribute('aria-haspopup', 'menu');
        optionsBtn.setAttribute('aria-expanded', 'false');
        const dotsSvg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
        dotsSvg.setAttribute('width', '16');
        dotsSvg.setAttribute('height', '16');
        dotsSvg.setAttribute('viewBox', '0 0 24 24');
        dotsSvg.setAttribute('fill', 'none');
        dotsSvg.setAttribute('stroke', 'currentColor');
        dotsSvg.setAttribute('stroke-width', '2');
        [5, 12, 19].forEach((cy) => {
            const c = document.createElementNS('http://www.w3.org/2000/svg', 'circle');
            c.setAttribute('cx', '12');
            c.setAttribute('cy', String(cy));
            c.setAttribute('r', '1.5');
            dotsSvg.appendChild(c);
        });
        optionsBtn.appendChild(dotsSvg);
        optionsBtn.addEventListener('click', (e) => {
            e.preventDefault();
            e.stopPropagation();
            const isSame = openMenuSessionId === session.sessionId;
            closeOpenMenu();
            if (!isSame) {
                openMenuSessionId = session.sessionId;
                openMenuView = 'root';
                const menu = card.querySelector('.ta-mp-menu');
                if (menu) {
                    menu.hidden = false;
                    optionsBtn.setAttribute('aria-expanded', 'true');
                    optionsBtn.classList.add('is-open');
                    renderCardMenu(card, sessionsMap.get(session.sessionId) || session);
                }
            }
        });

        headActions.append(toggleLabel, openTabBtn, collapseBtn, optionsBtn);
        head.append(metaBadges, headActions);

        // Per-card independent popover menu
        const menu = document.createElement('div');
        menu.className = 'ta-player-menu ta-mp-menu';
        menu.setAttribute('role', 'menu');
        menu.hidden = true;
        menu.addEventListener('click', (e) => e.stopPropagation());
        const menuBody = document.createElement('div');
        menuBody.className = 'ta-pm-body';
        const menuFeedback = document.createElement('p');
        menuFeedback.className = 'ta-pm-feedback ta-mp-menu-feedback';
        menuFeedback.setAttribute('role', 'status');
        menuFeedback.hidden = true;
        menu.append(menuBody, menuFeedback);

        // Track info row
        const infoRow = document.createElement('div');
        infoRow.className = 'ta-mp-track-row';
        const thumbWrap = document.createElement('div');
        thumbWrap.className = 'ta-mp-thumb';
        const img = document.createElement('img');
        img.referrerPolicy = 'no-referrer';
        img.alt = '';
        thumbWrap.appendChild(img);
        const textWrap = document.createElement('div');
        textWrap.className = 'ta-mp-track-text';
        const titleEl = document.createElement('h3');
        titleEl.className = 'ta-mp-title';
        const channelEl = document.createElement('p');
        channelEl.className = 'ta-mp-channel';
        textWrap.append(titleEl, channelEl);
        infoRow.append(thumbWrap, textWrap);

        // Collapsible body (Timeline + Controls)
        const collapsible = document.createElement('div');
        collapsible.className = 'ta-mp-collapsible';

        const timeline = document.createElement('div');
        timeline.className = 'ta-mp-timeline';
        timeline.dir = 'ltr';
        const curTime = document.createElement('span');
        curTime.className = 'ta-mp-cur-time';
        const seekInput = document.createElement('input');
        seekInput.type = 'range';
        seekInput.className = 'ta-mp-seek';
        seekInput.min = '0';
        seekInput.max = '100';
        seekInput.step = '0.5';
        seekInput.value = '0';
        seekInput.setAttribute('aria-label', t('playerMenuInfoPosition', 'Position'));
        seekInput.addEventListener('input', () => {
            seekInput.dataset.dragging = 'true';
            curTime.textContent = formatClock(Number(seekInput.value));
        });
        seekInput.addEventListener('change', () => {
            delete seekInput.dataset.dragging;
            sendCommand(session.sessionId, 'seek', { time: Number(seekInput.value) });
        });
        const totTime = document.createElement('span');
        totTime.className = 'ta-mp-tot-time';
        timeline.append(curTime, seekInput, totTime);

        const controls = document.createElement('div');
        controls.className = 'ta-mp-controls';

        const navGroup = document.createElement('div');
        navGroup.className = 'ta-mp-nav-group';

        const prevBtn = document.createElement('button');
        prevBtn.type = 'button';
        prevBtn.className = 'ta-mp-ctrl-btn ta-mp-prev';
        prevBtn.appendChild(createSvg(['M6 6h2v12H6zm3.5 6l8.5 6V6z'], 13, 'currentColor'));
        prevBtn.addEventListener('click', () => sendCommand(session.sessionId, 'previousTrack'));

        const playBtn = document.createElement('button');
        playBtn.type = 'button';
        playBtn.className = 'ta-mp-ctrl-btn ta-mp-play';
        playBtn.setAttribute('aria-label', t('playPause', 'Play/Pause'));
        playBtn.addEventListener('click', () => sendCommand(session.sessionId, 'togglePlayback'));

        const nextBtn = document.createElement('button');
        nextBtn.type = 'button';
        nextBtn.className = 'ta-mp-ctrl-btn ta-mp-next';
        nextBtn.appendChild(createSvg(['M6 18l8.5-6L6 6v12zM16 6v12h2V6h-2z'], 13, 'currentColor'));
        nextBtn.addEventListener('click', () => sendCommand(session.sessionId, 'nextTrack'));

        navGroup.append(prevBtn, playBtn, nextBtn);

        const rightControls = document.createElement('div');
        rightControls.className = 'ta-mp-aux-group';

        const speedSel = document.createElement('select');
        speedSel.className = 'ta-mp-speed';
        speedSel.setAttribute('aria-label', t('playbackSpeed', 'Playback Speed'));
        SPEED_OPTIONS.forEach((v) => {
            const opt = document.createElement('option');
            opt.value = String(v);
            opt.textContent = `${v}x`;
            speedSel.appendChild(opt);
        });
        speedSel.addEventListener('change', () => {
            sendCommand(session.sessionId, 'setPlaybackSpeed', { speed: Number(speedSel.value) });
        });

        const volSel = document.createElement('select');
        volSel.className = 'ta-mp-volume';
        volSel.setAttribute('aria-label', t('volume', 'Volume'));
        VOLUME_OPTIONS.forEach((v) => {
            const opt = document.createElement('option');
            opt.value = String(v);
            opt.textContent = `${Math.round(v * 100)}%`;
            volSel.appendChild(opt);
        });
        volSel.addEventListener('change', () => {
            sendCommand(session.sessionId, 'setVolume', { volume: Number(volSel.value) });
        });

        rightControls.append(speedSel, volSel);
        controls.append(navGroup, rightControls);
        collapsible.append(timeline, controls);

        card.append(head, menu, infoRow, collapsible);
        return card;
    }

    function updateCard(card, session) {
        const isYtm = session.platform === 'youtube-music';
        const unavailable = session.status === 'UNAVAILABLE';
        const sessionEnabled = session.enabled !== false;
        const effectiveEnabled = session.effectiveEnabled !== false;
        const controlsLocked = unavailable || !effectiveEnabled;

        card.classList.toggle('is-playing', effectiveEnabled && session.status === 'PLAYING');
        card.classList.toggle('is-unavailable', unavailable);
        card.classList.toggle('is-session-disabled', !effectiveEnabled);
        card.classList.toggle('is-collapsed', collapsedIds.has(session.sessionId));

        const toggleInput = card.querySelector('.ta-mp-toggle-input');
        if (toggleInput) {
            toggleInput.checked = sessionEnabled;
            toggleInput.title = sessionEnabled ? t('smEnabled', 'Enabled') : t('smDisabled', 'Disabled');
        }

        const platBadge = card.querySelector('.ta-mp-platform');
        if (platBadge) {
            platBadge.textContent = isYtm ? 'YouTube Music' : 'YouTube';
            platBadge.classList.toggle('is-ytm', isYtm);
        }

        const statusBadge = card.querySelector('.ta-mp-status');
        if (statusBadge) {
            statusBadge.textContent = effectiveEnabled ? statusText(session.status) : t('smDisabled', 'Disabled');
            statusBadge.dataset.status = effectiveEnabled ? session.status : 'DISABLED';
        }

        const img = card.querySelector('.ta-mp-thumb img');
        if (img) {
            if (session.thumbnail) {
                if (img.src !== session.thumbnail) img.src = session.thumbnail;
                img.hidden = false;
            } else {
                img.hidden = true;
            }
        }

        const titleEl = card.querySelector('.ta-mp-title');
        if (titleEl && titleEl.textContent !== session.title) {
            titleEl.textContent = session.title;
            titleEl.title = session.title;
        }
        const channelEl = card.querySelector('.ta-mp-channel');
        if (channelEl && channelEl.textContent !== session.channel) {
            channelEl.textContent = session.channel;
        }

        const curTime = card.querySelector('.ta-mp-cur-time');
        const totTime = card.querySelector('.ta-mp-tot-time');
        const seekInput = card.querySelector('.ta-mp-seek');
        if (seekInput && !seekInput.dataset.dragging) {
            const hasDur = Number.isFinite(session.duration) && session.duration > 0;
            seekInput.disabled = controlsLocked || !hasDur || (session.capabilities && session.capabilities.canSeek === false);
            seekInput.max = hasDur ? String(session.duration) : '100';
            seekInput.value = hasDur ? String(Math.min(session.currentTime, session.duration)) : '0';
            if (curTime) curTime.textContent = formatClock(session.currentTime);
            if (totTime) totTime.textContent = formatClock(session.duration);
        }

        const caps = session.capabilities || {};
        const prevBtn = card.querySelector('.ta-mp-prev');
        if (prevBtn) {
            prevBtn.disabled = controlsLocked || !caps.canPrevious;
            prevBtn.title = caps.canPrevious ? t('mpPrevious', 'Previous') : t('mpUnsupportedControl', 'Unavailable on this player');
        }
        const nextBtn = card.querySelector('.ta-mp-next');
        if (nextBtn) {
            nextBtn.disabled = controlsLocked || !caps.canNext;
            nextBtn.title = caps.canNext ? t('mpNext', 'Next') : t('mpUnsupportedControl', 'Unavailable on this player');
        }
        const playBtn = card.querySelector('.ta-mp-play');
        if (playBtn) {
            playBtn.disabled = controlsLocked;
            const isPlaying = session.status === 'PLAYING' || session.paused === false;
            if (playBtn.dataset.playing !== String(isPlaying)) {
                playBtn.dataset.playing = String(isPlaying);
                playBtn.replaceChildren(createSvg(
                    isPlaying
                        ? ['M6 5h4v14H6z', 'M14 5h4v14h-4z']
                        : ['M8 5v14l11-7z'],
                    15,
                    'currentColor'
                ));
            }
        }

        const speedSel = card.querySelector('.ta-mp-speed');
        if (speedSel && document.activeElement !== speedSel) {
            speedSel.disabled = controlsLocked;
            const sVal = String(session.playbackSpeed);
            if (Array.from(speedSel.options).some((o) => o.value === sVal)) speedSel.value = sVal;
        }
        const volSel = card.querySelector('.ta-mp-volume');
        if (volSel && document.activeElement !== volSel) {
            volSel.disabled = controlsLocked;
            const nearest = VOLUME_OPTIONS.reduce((best, cur) =>
                Math.abs(cur - session.volume) < Math.abs(best - session.volume) ? cur : best, 1);
            volSel.value = String(nearest);
        }

        // In-place update for open Audio Info subview (keeps Copy buttons stable)
        if (openMenuSessionId === session.sessionId && openMenuView === 'info') {
            const setField = (k, v) => {
                const dd = card.querySelector(`[data-mp-info-field="${k}"]`);
                if (dd && dd.textContent !== v) { dd.textContent = v; dd.title = v; }
            };
            setField('position', `${formatClock(session.currentTime)} / ${formatClock(session.duration)}`);
            setField('speed', `${session.playbackSpeed}x`);
            setField('volume', `${Math.round(session.volume * 100)}%`);
            setField('status', statusText(session.status));
            setField('videoId', session.videoId || '—');
        }
    }

    function renderDashboard() {
        const root = document.getElementById('ta-multi-player-dashboard');
        const listEl = document.getElementById('ta-session-list');
        const countEl = document.getElementById('ta-active-players-count');
        const emptyEl = document.getElementById('ta-mp-empty');
        if (!root || !listEl) return;

        const sessions = Array.from(sessionsMap.values());
        // Suppress the duplicate ACTIVE PLAYERS card stack so the popup keeps
        // PLAYER SESSIONS + the classic Player dropdown + main #musicPlayer,
        // while preserving all internal session tracking and command APIs.
        root.hidden = true;
        if (listEl.children.length > 0) {
            closeOpenMenu();
            listEl.replaceChildren();
        }
        if (countEl) {
            countEl.textContent = `${t('mpActivePlayers', 'Active Players')} — ${sessions.length}`;
        }
        if (emptyEl) emptyEl.hidden = sessions.length > 0;
    }

    function setSessions(list) {
        const next = new Map();
        (Array.isArray(list) ? list : []).forEach((s) => {
            if (s && s.sessionId) next.set(s.sessionId, Object.assign({}, s));
        });
        sessionsMap = next;
        renderDashboard();
    }

    function setLocale(nextMessages) {
        if (nextMessages && typeof nextMessages === 'object') {
            messages = nextMessages;
            renderDashboard();
        }
    }

    function mount() {
        if (mounted) return;
        mounted = true;

        const refreshBtn = document.getElementById('ta-mp-refresh-btn');
        if (refreshBtn) {
            refreshBtn.addEventListener('click', () => fetchSessions(true));
        }

        document.addEventListener('click', () => closeOpenMenu());
        document.addEventListener('keydown', (e) => {
            if (e.key === 'Escape' && openMenuSessionId) {
                e.preventDefault();
                closeOpenMenu();
            }
        });

        if (global.chrome && chrome.runtime && chrome.runtime.onMessage) {
            chrome.runtime.onMessage.addListener((message) => {
                if (message && message.action === 'taSessionsChanged' && Array.isArray(message.sessions)) {
                    setSessions(message.sessions);
                }
            });
        }

        countdownInterval = setInterval(() => {
            if (!openMenuSessionId || openMenuView !== 'timer') return;
            const session = sessionsMap.get(openMenuSessionId);
            if (!session) return;
            const timer = getTimerForTab(session.tabId);
            if (!timer || timer.mode !== 'duration' || !Number.isFinite(timer.deadlineMs)) return;
            const el = document.querySelector(`[data-session-id="${openMenuSessionId}"] .ta-mp-timer-rem`);
            if (el) el.textContent = `${t('playerMenuTimerRemaining', 'Remaining')}: ${formatRemaining(timer.deadlineMs - Date.now())}`;
        }, 1000);

        fetchSessions(true);
    }

    if (typeof document !== 'undefined') {
        if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', mount);
        else mount();
    }

    global.TuneAudioMultiPlayer = Object.freeze({
        mount,
        fetchSessions,
        setSessions,
        setLocale,
        getSessions: () => Array.from(sessionsMap.values()),
        sendCommand,
        closeOpenMenu
    });
})(globalThis);
