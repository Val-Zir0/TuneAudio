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

// TuneAudio Float Menu — In-page floating launcher & session-aware control panel
// for YouTube and YouTube Music. Reuses TuneAudioFloatContext, TuneAudioController,
// TuneAudioPlayback, and the existing global Audio Profile store.
(function initTuneAudioFloatMenu(global) {
    'use strict';

    if (global.TuneAudioFloatMenu) return;

    const POS_STORAGE_KEY = 'taFloatMenuPos';
    const AUTO_COLLAPSE_MS = 25000;
    const VIEWPORT_MARGIN = 12;

    const ENGINE_STATUS_KEYS = Object.freeze({
        active: 'fmStatusActive',
        pending_gesture: 'fmStatusPendingGesture',
        connecting: 'fmStatusConnecting',
        suspended: 'fmStatusSuspended',
        unsupported: 'fmStatusUnsupported',
        cross_origin_unknown: 'fmStatusCrossOrigin',
        error: 'fmStatusError',
        disabled: 'fmStatusDisabled'
    });

    const ENGINE_STATUS_FALLBACKS = Object.freeze({
        active: 'Audio processing active',
        pending_gesture: 'Interact with page to activate audio processing',
        connecting: 'Connecting audio processor…',
        suspended: 'Audio suspended — interact with page to resume',
        unsupported: 'Audio processing unavailable',
        cross_origin_unknown: 'Original audio preserved (cross-origin)',
        error: 'Audio processor error — original audio preserved',
        disabled: 'Audio Profile disabled'
    });

    let mounted = false;
    let ctx = null;
    let controllerRef = null;
    let rootEl = null;
    let launcherEl = null;
    let panelEl = null;
    let restoreTabEl = null;
    let isOpen = false;
    let isHiddenOnTab = false;
    let launcherPos = { x: null, y: null };
    let panelPos = { x: null, y: null };
    let autoCollapseTimer = null;
    let timeUpdateLastAt = 0;
    let boundVideo = null;
    let cleanupFns = [];

    function t(key, fallback = '') {
        if (controllerRef && typeof controllerRef.translate === 'function') {
            const val = controllerRef.translate(key);
            if (val && val !== key) return val;
        }
        try {
            const msg = global.chrome && chrome.i18n && chrome.i18n.getMessage(key);
            if (msg) return msg;
        } catch (e) { /* ignore */ }
        return fallback || key;
    }

    function createSvg(paths, size = 16, fill = 'none') {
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

    function clampPosition(x, y, forPanel = isOpen) {
        const vw = global.innerWidth || 1280;
        const vh = global.innerHeight || 720;
        const width = forPanel ? 304 : 48;
        const height = forPanel ? 320 : 48;
        const maxX = Math.max(VIEWPORT_MARGIN, vw - width - VIEWPORT_MARGIN);
        const maxY = Math.max(VIEWPORT_MARGIN, vh - height - VIEWPORT_MARGIN);
        const safeX = Number.isFinite(x) ? x : maxX;
        const safeY = Number.isFinite(y) ? y : Math.max(VIEWPORT_MARGIN, vh - height - 96);
        return {
            x: Math.round(Math.min(maxX, Math.max(VIEWPORT_MARGIN, safeX))),
            y: Math.round(Math.min(maxY, Math.max(VIEWPORT_MARGIN, safeY)))
        };
    }

    function applyPosition() {
        if (!rootEl) return;
        if (isOpen) {
            const base = panelPos.x !== null && panelPos.y !== null ? panelPos : launcherPos;
            const clamped = clampPosition(base.x, base.y, true);
            panelPos = clamped;
            rootEl.style.left = `${clamped.x}px`;
            rootEl.style.top = `${clamped.y}px`;
        } else {
            const clamped = clampPosition(launcherPos.x, launcherPos.y, false);
            launcherPos = clamped;
            rootEl.style.left = `${clamped.x}px`;
            rootEl.style.top = `${clamped.y}px`;
        }
    }

    function loadSavedPosition() {
        if (!global.chrome || !chrome.storage || !chrome.storage.local) {
            applyPosition();
            return;
        }
        try {
            chrome.storage.local.get([POS_STORAGE_KEY], (res) => {
                void chrome.runtime.lastError;
                const saved = res && res[POS_STORAGE_KEY];
                if (saved && Number.isFinite(saved.x) && Number.isFinite(saved.y)) {
                    launcherPos = { x: saved.x, y: saved.y };
                }
                applyPosition();
            });
        } catch (e) {
            applyPosition();
        }
    }

    function persistPosition() {
        if (!global.chrome || !chrome.storage || !chrome.storage.local) return;
        try {
            chrome.storage.local.set({ [POS_STORAGE_KEY]: { x: launcherPos.x, y: launcherPos.y } }, () => {
                void chrome.runtime.lastError;
            });
        } catch (e) { /* ignore */ }
    }

    function resetAutoCollapse() {
        clearTimeout(autoCollapseTimer);
        if (!isOpen) return;
        autoCollapseTimer = setTimeout(() => {
            if (!isOpen || !panelEl) return;
            if (panelEl.matches && panelEl.matches(':hover')) {
                resetAutoCollapse();
                return;
            }
            if (document.activeElement && panelEl.contains(document.activeElement)) {
                resetAutoCollapse();
                return;
            }
            setOpen(false);
        }, AUTO_COLLAPSE_MS);
    }

    function setOpen(nextOpen) {
        const wasOpen = isOpen;
        isOpen = Boolean(nextOpen);
        if (isOpen) {
            isHiddenOnTab = false;
            // Compute panel coordinates from the saved launcher position without mutating launcherPos
            if (!wasOpen) panelPos = { x: launcherPos.x, y: launcherPos.y };
        } else {
            // Reset temporary panel position so launcher returns to its exact pre-open spot
            panelPos = { x: null, y: null };
        }
        if (launcherEl) {
            launcherEl.hidden = isOpen || isHiddenOnTab;
            launcherEl.setAttribute('aria-expanded', String(isOpen));
        }
        if (panelEl) panelEl.hidden = !isOpen;
        if (restoreTabEl) restoreTabEl.hidden = !isHiddenOnTab;
        applyPosition();
        if (isOpen) {
            render();
            if (ctx) ctx.fetchGlobalAudioProfile().then(render);
            resetAutoCollapse();
        } else {
            clearTimeout(autoCollapseTimer);
        }
    }

    function hideOnCurrentTab() {
        isOpen = false;
        isHiddenOnTab = true;
        clearTimeout(autoCollapseTimer);
        if (launcherEl) {
            launcherEl.hidden = true;
            launcherEl.setAttribute('aria-expanded', 'false');
        }
        if (panelEl) panelEl.hidden = true;
        if (restoreTabEl) restoreTabEl.hidden = false;
    }

    function restoreOnCurrentTab() {
        isHiddenOnTab = false;
        if (restoreTabEl) restoreTabEl.hidden = true;
        if (launcherEl) launcherEl.hidden = isOpen;
        applyPosition();
    }

    function attachDrag(handleEl, onClickWithoutDrag) {
        let dragging = false;
        let moved = false;
        let startX = 0;
        let startY = 0;
        let originX = 0;
        let originY = 0;

        const onMove = (e) => {
            if (!dragging) return;
            const dx = e.clientX - startX;
            const dy = e.clientY - startY;
            if (!moved && Math.hypot(dx, dy) > 5) {
                moved = true;
                if (rootEl) rootEl.classList.add('is-dragging');
            }
            if (moved) {
                if (isOpen) {
                    panelPos = { x: originX + dx, y: originY + dy };
                } else {
                    launcherPos = { x: originX + dx, y: originY + dy };
                }
                applyPosition();
            }
        };

        const onUp = () => {
            if (!dragging) return;
            dragging = false;
            if (rootEl) rootEl.classList.remove('is-dragging');
            global.removeEventListener('pointermove', onMove);
            global.removeEventListener('pointerup', onUp);
            if (moved) {
                if (!isOpen) persistPosition();
            } else if (typeof onClickWithoutDrag === 'function') {
                onClickWithoutDrag();
            }
        };

        const onDown = (e) => {
            if (e.button !== undefined && e.button !== 0) return;
            if (e.target && e.target.closest && e.target.closest('button.ta-fm-icon-btn')) return;
            dragging = true;
            moved = false;
            startX = e.clientX;
            startY = e.clientY;
            const activePos = isOpen ? panelPos : launcherPos;
            originX = activePos.x || 0;
            originY = activePos.y || 0;
            global.addEventListener('pointermove', onMove);
            global.addEventListener('pointerup', onUp);
        };

        handleEl.addEventListener('pointerdown', onDown);
        cleanupFns.push(() => {
            handleEl.removeEventListener('pointerdown', onDown);
            global.removeEventListener('pointermove', onMove);
            global.removeEventListener('pointerup', onUp);
        });
    }

    function buildDom() {
        const FC = global.TuneAudioFloatContext;
        const root = document.createElement('div');
        root.id = 'ta-float-menu-root';
        root.className = 'ta-fm-root';
        root.dir = controllerRef && typeof controllerRef.isRtl === 'function' && controllerRef.isRtl() ? 'rtl' : 'ltr';

        // Floating Launcher
        const launcher = document.createElement('button');
        launcher.type = 'button';
        launcher.className = 'ta-fm-launcher';
        launcher.setAttribute('aria-label', t('fmOpenMenu', 'Open TuneAudio Float Menu'));
        launcher.setAttribute('aria-expanded', 'false');
        launcher.setAttribute('aria-controls', 'ta-float-menu-panel');
        launcher.appendChild(createSvg(['M3 10v4', 'M7 6v12', 'M11 3v18', 'M15 8v8', 'M19 5v14'], 20));
        const dot = document.createElement('span');
        dot.className = 'ta-fm-launcher-dot';
        dot.setAttribute('aria-hidden', 'true');
        launcher.appendChild(dot);
        launcher.addEventListener('keydown', (e) => {
            if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                setOpen(true);
            }
        });
        attachDrag(launcher, () => setOpen(true));

        // Edge Restore Tab
        const restoreTab = document.createElement('button');
        restoreTab.type = 'button';
        restoreTab.className = 'ta-fm-restore-tab';
        restoreTab.hidden = true;
        restoreTab.setAttribute('aria-label', t('fmRestoreMenu', 'Show TuneAudio Float Menu'));
        restoreTab.title = t('fmRestoreMenu', 'Show TuneAudio Float Menu');
        restoreTab.appendChild(createSvg(['M15 18l-6-6 6-6'], 14));
        restoreTab.addEventListener('click', restoreOnCurrentTab);

        // Panel
        const panel = document.createElement('section');
        panel.id = 'ta-float-menu-panel';
        panel.className = 'ta-fm-panel';
        panel.setAttribute('role', 'dialog');
        panel.setAttribute('aria-label', t('fmTitle', 'TuneAudio Float Menu'));
        panel.hidden = true;
        panel.addEventListener('pointerdown', resetAutoCollapse);
        panel.addEventListener('keydown', (e) => {
            resetAutoCollapse();
            if (e.key === 'Escape') {
                e.preventDefault();
                setOpen(false);
                if (launcherEl && !launcherEl.hidden) launcherEl.focus();
            }
        });

        // A. Header
        const header = document.createElement('div');
        header.className = 'ta-fm-header';
        const brand = document.createElement('div');
        brand.className = 'ta-fm-brand';
        const brandText1 = document.createElement('span');
        brandText1.textContent = 'Tune';
        const brandText2 = document.createElement('span');
        brandText2.className = 'ta-fm-brand-accent';
        brandText2.textContent = 'Audio';
        brand.append(createSvg(['M3 10v4', 'M7 6v12', 'M11 3v18', 'M15 8v8', 'M19 5v14'], 15), brandText1, brandText2);

        const headerActions = document.createElement('div');
        headerActions.className = 'ta-fm-header-actions';
        const globalPill = document.createElement('span');
        globalPill.className = 'ta-fm-global-pill';
        globalPill.dataset.fmField = 'globalPill';

        const collapseBtn = document.createElement('button');
        collapseBtn.type = 'button';
        collapseBtn.className = 'ta-fm-icon-btn';
        collapseBtn.setAttribute('aria-label', t('fmCollapse', 'Collapse'));
        collapseBtn.title = t('fmCollapse', 'Collapse');
        collapseBtn.appendChild(createSvg(['M5 12h14'], 13));
        collapseBtn.addEventListener('click', () => setOpen(false));

        const hideBtn = document.createElement('button');
        hideBtn.type = 'button';
        hideBtn.className = 'ta-fm-icon-btn';
        hideBtn.setAttribute('aria-label', t('fmHideOnTab', 'Hide on this tab'));
        hideBtn.title = t('fmHideOnTab', 'Hide on this tab');
        hideBtn.appendChild(createSvg(['M18 6L6 18', 'M6 6l12 12'], 13));
        hideBtn.addEventListener('click', hideOnCurrentTab);

        headerActions.append(globalPill, collapseBtn, hideBtn);
        header.append(brand, headerActions);
        attachDrag(header, null);

        // B. Current Session + Session Activation
        const sessionSec = document.createElement('div');
        sessionSec.className = 'ta-fm-section';
        const sessionHead = document.createElement('div');
        sessionHead.className = 'ta-fm-section-head';
        const sessionLabel = document.createElement('span');
        sessionLabel.className = 'ta-fm-section-label';
        sessionLabel.textContent = t('fmCurrentSession', 'Current Session');
        const sessionScope = document.createElement('span');
        sessionScope.className = 'ta-fm-scope-badge';
        sessionScope.textContent = t('fmThisTab', 'This Tab');
        sessionHead.append(sessionLabel, sessionScope);

        const metaRow = document.createElement('div');
        metaRow.className = 'ta-fm-meta-row';
        const platBadge = document.createElement('span');
        platBadge.className = 'ta-fm-platform';
        platBadge.dataset.fmField = 'platform';
        const statusBadge = document.createElement('span');
        statusBadge.className = 'ta-fm-status';
        statusBadge.dataset.fmField = 'status';
        metaRow.append(platBadge, statusBadge);

        const titleEl = document.createElement('p');
        titleEl.className = 'ta-fm-title';
        titleEl.dataset.fmField = 'title';

        const sessionToggleRow = document.createElement('div');
        sessionToggleRow.className = 'ta-fm-row';
        const sessionToggleLabel = document.createElement('span');
        sessionToggleLabel.className = 'ta-fm-row-label';
        sessionToggleLabel.textContent = t('fmSessionActivation', 'TuneAudio on this tab');
        const sessionSwitch = document.createElement('label');
        sessionSwitch.className = 'ta-fm-switch';
        const sessionToggleInput = document.createElement('input');
        sessionToggleInput.type = 'checkbox';
        sessionToggleInput.setAttribute('role', 'switch');
        sessionToggleInput.setAttribute('aria-label', t('fmSessionActivation', 'TuneAudio on this tab'));
        sessionToggleInput.dataset.fmField = 'sessionToggle';
        sessionToggleInput.addEventListener('change', async () => {
            const desired = sessionToggleInput.checked;
            const res = await ctx.setSessionActivation(desired);
            if (!res.ok) sessionToggleInput.checked = !desired;
            render();
        });
        const sessionSlider = document.createElement('span');
        sessionSlider.className = 'ta-fm-switch-slider';
        sessionSlider.setAttribute('aria-hidden', 'true');
        sessionSwitch.append(sessionToggleInput, sessionSlider);
        sessionToggleRow.append(sessionToggleLabel, sessionSwitch);

        sessionSec.append(sessionHead, metaRow, titleEl, sessionToggleRow);

        // C. Session-Specific Playback Controls
        const playbackSec = document.createElement('div');
        playbackSec.className = 'ta-fm-section';

        const timeline = document.createElement('div');
        timeline.className = 'ta-fm-timeline';
        const curTimeEl = document.createElement('span');
        curTimeEl.className = 'ta-fm-time';
        curTimeEl.dataset.fmField = 'curTime';
        const seekInput = document.createElement('input');
        seekInput.type = 'range';
        seekInput.className = 'ta-fm-seek';
        seekInput.min = '0';
        seekInput.max = '100';
        seekInput.step = '0.5';
        seekInput.value = '0';
        seekInput.dataset.fmField = 'seek';
        seekInput.setAttribute('aria-label', t('fmProgress', 'Playback progress'));
        seekInput.addEventListener('input', () => {
            seekInput.dataset.dragging = 'true';
            curTimeEl.textContent = FC.formatTime(Number(seekInput.value));
        });
        seekInput.addEventListener('change', () => {
            delete seekInput.dataset.dragging;
            ctx.seekTo(Number(seekInput.value));
            render();
        });
        const durEl = document.createElement('span');
        durEl.className = 'ta-fm-time is-end';
        durEl.dataset.fmField = 'duration';
        timeline.append(curTimeEl, seekInput, durEl);

        const controlsRow = document.createElement('div');
        controlsRow.className = 'ta-fm-controls';
        const transport = document.createElement('div');
        transport.className = 'ta-fm-transport';

        const backBtn = document.createElement('button');
        backBtn.type = 'button';
        backBtn.className = 'ta-fm-ctrl-btn';
        backBtn.dataset.fmField = 'seekBack';
        backBtn.setAttribute('aria-label', t('rewind10', 'Rewind 10s'));
        backBtn.title = t('rewind10', 'Rewind 10s');
        backBtn.appendChild(createSvg(['M11 19l-9-7 9-7v14z', 'M22 19l-9-7 9-7v14z'], 13, 'currentColor'));
        backBtn.addEventListener('click', () => { ctx.seekBy(-10); render(); });

        const playBtn = document.createElement('button');
        playBtn.type = 'button';
        playBtn.className = 'ta-fm-ctrl-btn is-primary';
        playBtn.dataset.fmField = 'playPause';
        playBtn.setAttribute('aria-label', t('playPause', 'Play/Pause'));
        playBtn.title = t('playPause', 'Play/Pause');
        playBtn.addEventListener('click', async () => { await ctx.togglePlayback(); render(); });

        const fwdBtn = document.createElement('button');
        fwdBtn.type = 'button';
        fwdBtn.className = 'ta-fm-ctrl-btn';
        fwdBtn.dataset.fmField = 'seekFwd';
        fwdBtn.setAttribute('aria-label', t('forward10', 'Forward 10s'));
        fwdBtn.title = t('forward10', 'Forward 10s');
        fwdBtn.appendChild(createSvg(['M13 19l9-7-9-7v14z', 'M2 19l9-7-9-7v14z'], 13, 'currentColor'));
        fwdBtn.addEventListener('click', () => { ctx.seekBy(10); render(); });

        transport.append(backBtn, playBtn, fwdBtn);

        const speedSel = document.createElement('select');
        speedSel.className = 'ta-fm-select';
        speedSel.dataset.fmField = 'speed';
        speedSel.setAttribute('aria-label', t('playbackSpeed', 'Playback Speed'));
        FC.VALID_SPEEDS.forEach((s) => {
            const opt = document.createElement('option');
            opt.value = String(s);
            opt.textContent = `${s}x`;
            speedSel.appendChild(opt);
        });
        speedSel.addEventListener('change', () => {
            ctx.setPlaybackSpeed(Number(speedSel.value));
            render();
        });

        controlsRow.append(transport, speedSel);
        playbackSec.append(timeline, controlsRow);

        // D. Global Audio Profile Controls
        const profileSec = document.createElement('div');
        profileSec.className = 'ta-fm-section';
        const profileHead = document.createElement('div');
        profileHead.className = 'ta-fm-section-head';
        const profileLabel = document.createElement('span');
        profileLabel.className = 'ta-fm-section-label';
        profileLabel.textContent = t('proAudioTitle', 'Audio Profile');
        const profileScope = document.createElement('span');
        profileScope.className = 'ta-fm-scope-badge is-global';
        profileScope.textContent = t('fmGlobalScope', 'Global');
        profileHead.append(profileLabel, profileScope);

        const profileToggleRow = document.createElement('div');
        profileToggleRow.className = 'ta-fm-row';
        const profileToggleText = document.createElement('span');
        profileToggleText.className = 'ta-fm-row-label';
        profileToggleText.textContent = t('proAudioEnable', 'Audio enhancement');
        const profileSwitch = document.createElement('label');
        profileSwitch.className = 'ta-fm-switch';
        const profileToggleInput = document.createElement('input');
        profileToggleInput.type = 'checkbox';
        profileToggleInput.setAttribute('role', 'switch');
        profileToggleInput.setAttribute('aria-label', t('proAudioEnable', 'Audio enhancement'));
        profileToggleInput.dataset.fmField = 'profileEnabled';
        profileToggleInput.addEventListener('change', async () => {
            const desired = profileToggleInput.checked;
            const res = await ctx.updateGlobalAudioProfile({ enabled: desired, bypass: false });
            if (!res.ok) profileToggleInput.checked = !desired;
            render();
        });
        const profileSlider = document.createElement('span');
        profileSlider.className = 'ta-fm-switch-slider';
        profileSlider.setAttribute('aria-hidden', 'true');
        profileSwitch.append(profileToggleInput, profileSlider);
        profileToggleRow.append(profileToggleText, profileSwitch);

        const presetRow = document.createElement('div');
        presetRow.className = 'ta-fm-row';
        const presetLabel = document.createElement('span');
        presetLabel.className = 'ta-fm-row-label';
        presetLabel.textContent = t('proAudioPreset', 'Sound preset');
        const presetSel = document.createElement('select');
        presetSel.className = 'ta-fm-select';
        presetSel.dataset.fmField = 'preset';
        presetSel.setAttribute('aria-label', t('proAudioPreset', 'Sound preset'));
        ['neutral', 'Rock', 'Pop', 'Jazz', 'Classical', 'Speech', 'custom'].forEach((name) => {
            const opt = document.createElement('option');
            opt.value = name;
            opt.textContent = name === 'neutral' ? t('proAudioPresetNeutral', 'Neutral')
                : name === 'Speech' ? t('proAudioPresetSpeech', 'Speech')
                : name === 'custom' ? t('proAudioPresetCustom', 'Custom')
                : name;
            presetSel.appendChild(opt);
        });
        presetSel.addEventListener('change', async () => {
            if (presetSel.value === 'custom') return;
            await ctx.updateGlobalAudioProfile({ preset: presetSel.value });
            render();
        });
        presetRow.append(presetLabel, presetSel);

        const engineStatusEl = document.createElement('p');
        engineStatusEl.className = 'ta-fm-engine-status';
        engineStatusEl.dataset.fmField = 'engineStatus';
        engineStatusEl.setAttribute('role', 'status');
        engineStatusEl.setAttribute('aria-live', 'polite');

        const openSettingsBtn = document.createElement('button');
        openSettingsBtn.type = 'button';
        openSettingsBtn.className = 'ta-fm-link-btn';
        openSettingsBtn.textContent = t('fmAudioSettings', 'Audio Profile Settings');
        openSettingsBtn.addEventListener('click', async () => {
            const res = await ctx.openAudioProfileSettings();
            if (!res.ok) {
                engineStatusEl.textContent = t('fmOpenPopupHint', 'Open the TuneAudio toolbar icon for full settings');
            }
        });

        profileSec.append(profileHead, profileToggleRow, presetRow, engineStatusEl, openSettingsBtn);
        panel.append(header, sessionSec, playbackSec, profileSec);
        root.append(launcher, panel, restoreTab);

        rootEl = root;
        launcherEl = launcher;
        panelEl = panel;
        restoreTabEl = restoreTab;
        return root;
    }

    function field(name) {
        return panelEl ? panelEl.querySelector(`[data-fm-field="${name}"]`) : null;
    }

    function render() {
        if (!mounted || !ctx || !rootEl) return;
        const FC = global.TuneAudioFloatContext;
        const snap = ctx.getSessionSnapshot();
        const prof = ctx.getGlobalAudioProfile();
        const engine = ctx.getAudioEngineStatus();

        // Hide entirely in fullscreen or unsupported pages
        const inFullscreen = Boolean(document.fullscreenElement);
        rootEl.hidden = inFullscreen || snap.status === 'unsupported';
        if (controllerRef && typeof controllerRef.isRtl === 'function') {
            rootEl.dir = controllerRef.isRtl() ? 'rtl' : 'ltr';
        }
        if (launcherEl) {
            launcherEl.classList.toggle('is-playing', snap.status === 'playing');
        }
        if (!isOpen) return;

        const globalPill = field('globalPill');
        if (globalPill) {
            globalPill.textContent = snap.globalEnabled ? t('fmGlobalOn', 'Global ON') : t('smGlobalOffBadge', 'Global OFF');
            globalPill.classList.toggle('is-off', !snap.globalEnabled);
        }

        const platEl = field('platform');
        if (platEl) {
            const isYtm = snap.platform === 'youtube-music';
            platEl.textContent = isYtm ? 'YouTube Music' : 'YouTube';
            platEl.classList.toggle('is-ytm', isYtm);
        }

        const statusEl = field('status');
        if (statusEl) {
            const statusLabels = {
                playing: t('mpStatusPlaying', 'Playing'),
                paused: t('mpStatusPaused', 'Paused'),
                loading: t('fmStatusLoading', 'Loading'),
                unavailable: t('mpStatusUnavailable', 'Unavailable'),
                unsupported: t('fmStatusUnsupported', 'Unsupported')
            };
            statusEl.textContent = statusLabels[snap.status] || snap.status;
            statusEl.dataset.status = snap.status;
        }

        const titleEl = field('title');
        if (titleEl) {
            const label = snap.title || (snap.available ? '' : t('noVideo', 'No Video Playing'));
            if (titleEl.textContent !== label) {
                titleEl.textContent = label;
                titleEl.title = label;
            }
        }

        const sessionToggle = field('sessionToggle');
        if (sessionToggle) {
            sessionToggle.checked = snap.sessionAudioMode;
            sessionToggle.disabled = !snap.globalEnabled;
        }

        const seekInput = field('seek');
        const curTimeEl = field('curTime');
        const durEl = field('duration');
        if (seekInput && !seekInput.dataset.dragging) {
            seekInput.disabled = !snap.available || !snap.canSeek;
            if (snap.canSeek && snap.seekable) {
                seekInput.min = String(snap.seekable.start);
                seekInput.max = String(snap.seekable.end);
                seekInput.value = String(Math.min(snap.seekable.end, Math.max(snap.seekable.start, snap.currentTime)));
            } else {
                seekInput.min = '0';
                seekInput.max = '100';
                seekInput.value = '0';
            }
            if (curTimeEl) curTimeEl.textContent = snap.available ? FC.formatTime(snap.currentTime) : '--:--';
            if (durEl) durEl.textContent = snap.isLive ? 'LIVE' : (snap.duration ? FC.formatTime(snap.duration) : '--:--');
        }

        const playBtn = field('playPause');
        if (playBtn) {
            playBtn.disabled = !snap.available;
            const playing = snap.status === 'playing';
            if (playBtn.dataset.playing !== String(playing)) {
                playBtn.dataset.playing = String(playing);
                playBtn.replaceChildren(createSvg(
                    playing ? ['M6 5h4v14H6z', 'M14 5h4v14h-4z'] : ['M8 5v14l11-7z'],
                    15,
                    'currentColor'
                ));
            }
        }
        const seekBack = field('seekBack');
        if (seekBack) seekBack.disabled = !snap.available || !snap.canSeek;
        const seekFwd = field('seekFwd');
        if (seekFwd) seekFwd.disabled = !snap.available || !snap.canSeek;

        const speedSel = field('speed');
        if (speedSel && document.activeElement !== speedSel) {
            speedSel.disabled = !snap.available;
            const val = String(snap.playbackSpeed);
            if (Array.from(speedSel.options).some((o) => o.value === val)) speedSel.value = val;
        }

        const profToggle = field('profileEnabled');
        if (profToggle) profToggle.checked = Boolean(prof.value && prof.value.enabled && !prof.value.bypass);

        const presetSel = field('preset');
        if (presetSel && document.activeElement !== presetSel && prof.value) {
            presetSel.value = prof.value.preset || 'neutral';
        }

        const engineEl = field('engineStatus');
        if (engineEl) {
            const code = engine && ENGINE_STATUS_FALLBACKS[engine.status] ? engine.status : 'unsupported';
            engineEl.dataset.engineStatus = code;
            engineEl.textContent = t(ENGINE_STATUS_KEYS[code], ENGINE_STATUS_FALLBACKS[code]);
        }
    }

    function bindVideoListeners() {
        if (!ctx) return;
        const video = ctx.resolveVideo();
        if (video === boundVideo) return;
        boundVideo = video;
        if (!video || typeof video.addEventListener !== 'function') return;

        const onState = () => render();
        const onTime = () => {
            if (!isOpen) return;
            const now = Date.now();
            if (now - timeUpdateLastAt < 450) return;
            timeUpdateLastAt = now;
            render();
        };
        ['play', 'pause', 'loadedmetadata', 'durationchange', 'ratechange', 'ended', 'emptied'].forEach((ev) => {
            video.addEventListener(ev, onState);
            cleanupFns.push(() => video.removeEventListener(ev, onState));
        });
        video.addEventListener('timeupdate', onTime);
        cleanupFns.push(() => video.removeEventListener('timeupdate', onTime));
    }

    function attach(controller, options = {}) {
        if (mounted) return;
        const FC = global.TuneAudioFloatContext;
        if (!FC) return;
        const isTop = options.isTopFrame ? options.isTopFrame() : (() => {
            try { return global.window ? global.window === global.window.top : true; } catch (e) { return false; }
        })();
        if (!isTop) return;
        const href = options.getHref ? options.getHref() : ((global.location && global.location.href) || '');
        if (!FC.isSupportedUrl(href)) return;

        controllerRef = controller || global.TuneAudioController || null;
        ctx = FC.createContext({
            controller: controllerRef,
            playback: options.playback || global.TuneAudioPlayback || null,
            core: options.core || global.TuneAudioCore || null,
            runtimeSend: options.runtimeSend,
            getHref: options.getHref,
            isTopFrame: options.isTopFrame
        });

        mounted = true;
        try {
            if (typeof document.querySelectorAll === 'function') {
                document.querySelectorAll('#ta-float-menu-root').forEach((stale) => stale.remove());
            }
        } catch (e) { /* ignore */ }
        const dom = buildDom();
        if (document.body) document.body.appendChild(dom);
        loadSavedPosition();
        bindVideoListeners();

        const onResize = () => applyPosition();
        const onFullscreen = () => render();
        const onNavigate = () => { bindVideoListeners(); render(); };
        global.addEventListener('resize', onResize);
        document.addEventListener('fullscreenchange', onFullscreen);
        document.addEventListener('yt-navigate-finish', onNavigate);
        global.addEventListener('popstate', onNavigate);
        cleanupFns.push(() => {
            global.removeEventListener('resize', onResize);
            document.removeEventListener('fullscreenchange', onFullscreen);
            document.removeEventListener('yt-navigate-finish', onNavigate);
            global.removeEventListener('popstate', onNavigate);
        });

        if (controllerRef && typeof controllerRef.onModeChange === 'function') {
            cleanupFns.push(controllerRef.onModeChange(() => render()));
        }

        if (global.chrome && chrome.runtime && chrome.runtime.onMessage) {
            const onMsg = (msg) => {
                if (!msg) return;
                if (msg.action === 'taApplyEffectiveActivation' ||
                    msg.action === 'taAudioStatusChanged' ||
                    msg.action === 'taSessionsChanged' ||
                    (global.TuneAudioCore && TuneAudioCore.matchesAction(msg.action, 'listeningStateChanged'))) {
                    if (ctx) ctx.fetchGlobalAudioProfile().then(render);
                    else render();
                }
            };
            chrome.runtime.onMessage.addListener(onMsg);
            cleanupFns.push(() => {
                try { chrome.runtime.onMessage.removeListener(onMsg); } catch (e) { /* ignore */ }
            });
        }

        ctx.fetchGlobalAudioProfile().then(render);
        render();
    }

    function teardown() {
        if (!mounted) return;
        clearTimeout(autoCollapseTimer);
        while (cleanupFns.length) {
            try { cleanupFns.pop()(); } catch (e) { /* ignore */ }
        }
        if (rootEl && rootEl.remove) rootEl.remove();
        rootEl = null;
        launcherEl = null;
        panelEl = null;
        restoreTabEl = null;
        boundVideo = null;
        ctx = null;
        controllerRef = null;
        isOpen = false;
        isHiddenOnTab = false;
        mounted = false;
    }

    global.TuneAudioFloatMenu = Object.freeze({
        attach,
        teardown,
        render,
        setOpen,
        hideOnCurrentTab,
        restoreOnCurrentTab,
        isMounted: () => mounted,
        isOpen: () => isOpen,
        getContext: () => ctx
    });
})(globalThis);
