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

// Timeline bookmarks on the YouTube player: markers on the progress bar, a
// hover dock to add or review a note, and an inline note editor. Every record
// is owned by the background store; this file only draws what it acknowledges.
(function initTuneAudioBookmarksPage(global) {
    'use strict';

    if (global.TuneAudioBookmarksPage) return;
    const Core = global.TuneAudioCore;
    if (!Core) throw new Error('TuneAudioCore must load before TuneAudioBookmarksPage');

    const doc = global.document;
    const NEAR_PX = 7;             // pointer distance at which a marker counts as hovered
    const DOCK_LINGER_MS = 500;    // time to travel from the bar up to the preview badge
    const DELETE_CONFIRM_MS = 3000;
    const TOAST_MS = 2200;
    const PREVIEW_CHARS = 90;
    // Sync setting: when false, the timeline bookmarks show only while Audio Mode is on.
    const WITHOUT_AUDIO_MODE_KEY = 'bookmarksWithoutAudioMode';

    let controller = null;
    let attached = false;
    let items = [];
    let revision = 0;
    let canCreate = false;
    let listedVideoId = null;
    let listToken = 0;
    let withoutAudioMode = true;

    let player = null;
    let bar = null;
    let barContainer = null;
    let boundVideo = null;
    let layer = null;
    let dock = null;
    let previewTooltip = null;
    let dockFrame = null;
    let editor = null;
    let toast = null;

    let hover = null;              // { seconds, fraction, nearIds }
    let dockKey = '';
    let hideTimer = null;
    let confirmDeleteId = null;
    let confirmTimer = null;
    let toastTimer = null;
    let editing = null;            // { mode, seconds, fraction, id, updatedAt, metadata, durationSec }
    let saving = false;
    const domCleanup = [];
    const videoCleanup = [];
    const cleanup = [];

    function t(key) {
        return controller && typeof controller.translate === 'function' ? controller.translate(key) : key;
    }

    function active() {
        if (withoutAudioMode) return true;
        return Boolean(controller && typeof controller.isAudioMode === 'function' && controller.isAudioMode());
    }

    function targetState() {
        return global.TuneAudioPlayback ? TuneAudioPlayback.getTargetState() : null;
    }

    function currentMetadata() {
        const state = targetState();
        return state && Core.isPlainObject(state.metadata) ? state.metadata : {};
    }

    function currentVideoId() {
        const meta = currentMetadata();
        return meta.finiteVideo === true && /^[A-Za-z0-9_-]{11}$/.test(meta.videoId || '') ? meta.videoId : null;
    }

    function identity() {
        const state = targetState();
        return state ? { controllerId: state.controllerId, videoGeneration: state.videoGeneration } : null;
    }

    function getVideo() {
        return controller && typeof controller.getVideo === 'function' ? controller.getVideo() : null;
    }

    function durationSec() {
        const video = getVideo();
        return video && Number.isFinite(video.duration) && video.duration > 0 ? video.duration : 0;
    }

    function label(seconds) {
        return Core.bookmarkTimestampLabel(Math.max(0, Math.min(Core.MAX_BOOKMARK_SECONDS, Math.floor(seconds)))) || '0:00';
    }

    function send(operation, payload, options = {}) {
        return new Promise((resolve) => {
            const gone = () => resolve(Core.error('CONTEXT_GONE'));
            if (!global.chrome || !chrome.runtime || !chrome.runtime.id) { gone(); return; }
            try {
                chrome.runtime.sendMessage(Core.makeRequest(operation, payload, options), (response) => {
                    if (chrome.runtime.lastError || !response || typeof response.ok !== 'boolean') { gone(); return; }
                    resolve(response);
                });
            } catch (e) {
                gone();
            }
        });
    }

    // ===== Authoritative state =====

    function adoptCollection(envelope, videoId) {
        if (!envelope || !Array.isArray(envelope.items)) return;
        items = Core.bookmarksForVideo(envelope.items, videoId);
        if (Number.isSafeInteger(envelope.revision)) revision = envelope.revision;
    }

    async function refresh() {
        const token = ++listToken;
        const videoId = currentVideoId();
        const id = identity();
        if (videoId !== listedVideoId) {
            items = [];
            listedVideoId = videoId;
            closeEditor();
            render();
        }
        if (!videoId || !id) {
            canCreate = false;
            render();
            return;
        }
        const result = await send('pageBookmarkList', Object.assign(id, { videoId }));
        if (token !== listToken || !result.ok || !result.data) return;
        items = Array.isArray(result.data.items) ? result.data.items.map(Core.validateBookmark).filter(Boolean) : [];
        revision = result.revision;
        canCreate = result.data.canCreate === true;
        render();
    }

    // A collection revision moves with every bookmark on every video, so a
    // conflict on this page is usually someone else's unrelated change. Retry
    // once against the fresh revision, but never overwrite a note that itself
    // changed since the editor opened.
    async function mutate(operation, payload, stillValid) {
        let result = await send(operation, payload, { expectedRevision: revision });
        if (!result.ok && result.error && result.error.code === 'STALE_REVISION' && Number.isSafeInteger(result.revision)) {
            if (result.data) adoptCollection(Object.assign({}, result.data, { revision: result.revision }), listedVideoId);
            if (!stillValid || stillValid(result.data)) {
                result = await send(operation, payload, { expectedRevision: result.revision });
            }
        }
        if (result.ok && result.data) adoptCollection(Object.assign({}, result.data, { revision: result.revision }), listedVideoId);
        return result;
    }

    // ===== Player DOM =====

    function findProgressContext() {
        if (global.TuneAudioPlatform && typeof TuneAudioPlatform.getProgressBarContext === 'function') {
            return TuneAudioPlatform.getProgressBarContext(doc, getVideo());
        }
        const video = getVideo();
        const host = (video && video.closest('.html5-video-player')) || doc.querySelector('.html5-video-player');
        const nextBar = host && host.querySelector('.ytp-progress-bar');
        const nextContainer = host && host.querySelector('.ytp-progress-bar-container');
        if (!host || !nextBar || !nextContainer) return null;
        return { host, bar: nextBar, container: nextContainer, isMusicBar: false };
    }

    function isAdActive() {
        if (global.TuneAudioPlatform && typeof TuneAudioPlatform.isAdShowing === 'function') {
            return TuneAudioPlatform.isAdShowing(doc);
        }
        return Boolean(player && player.classList.contains('ad-showing'));
    }

    function stopPageEvents(element, events) {
        events.forEach((name) => element.addEventListener(name, (event) => event.stopPropagation()));
    }

    function detachDom() {
        hideDock();
        while (domCleanup.length) domCleanup.pop()();
        [layer, dock, editor, toast].forEach((node) => { if (node && node.parentNode) node.parentNode.removeChild(node); });
        layer = dock = editor = toast = null;
        player = bar = barContainer = null;
        editing = null;
        hover = null;
    }

    function ensureDom() {
        if (!active()) {
            detachDom();
            return false;
        }
        const ctx = findProgressContext();
        const nextPlayer = ctx && ctx.host;
        const nextBar = ctx && ctx.bar;
        const nextContainer = ctx && ctx.container;
        if (!nextPlayer || !nextBar || !nextContainer) {
            detachDom();
            return false;
        }
        if (nextPlayer !== player || nextBar !== bar || nextContainer !== barContainer) {
            detachDom();
            player = nextPlayer;
            bar = nextBar;
            barContainer = nextContainer;
            const listen = (target, name, handler, options) => {
                target.addEventListener(name, handler, options);
                domCleanup.push(() => target.removeEventListener(name, handler, options));
            };
            listen(barContainer, 'pointermove', onBarMove, { passive: true });
            listen(barContainer, 'pointerleave', onBarLeave, { passive: true });
            listen(barContainer, 'pointerdown', () => hideDock(), { passive: true });
            listen(global, 'resize', positionAll, { passive: true });
            listen(doc, 'fullscreenchange', () => { hideDock(); positionAll(); });
        }
        if (!layer || layer.parentNode !== bar) {
            layer = doc.createElement('div');
            layer.className = 'ta-bm-layer';
            layer.setAttribute('aria-hidden', 'true');
            bar.appendChild(layer);
        }
        if (!toast || toast.parentNode !== player) {
            toast = doc.createElement('div');
            toast.className = 'ta-bm-toast';
            toast.setAttribute('role', 'status');
            toast.hidden = true;
            player.appendChild(toast);
        }
        return true;
    }

    function relativeRects() {
        if (!player || !bar) return null;
        const playerRect = player.getBoundingClientRect();
        const barRect = bar.getBoundingClientRect();
        if (!playerRect.width || !barRect.width) return null;
        return { playerRect, barRect };
    }

    // Places a floating element centred on a timeline fraction, kept inside the player.
    function placeAt(element, fraction, vertical) {
        const rects = relativeRects();
        if (!element || !rects) return;
        const { playerRect, barRect } = rects;
        const x = barRect.left - playerRect.left + fraction * barRect.width;
        const width = element.offsetWidth;
        const left = Math.max(8, Math.min(playerRect.width - width - 8, x - width / 2));
        element.style.left = `${Math.round(left)}px`;
        if (vertical === 'below') {
            element.style.top = `${Math.round(barRect.bottom - playerRect.top + 6)}px`;
            element.style.bottom = '';
        } else {
            element.style.bottom = `${Math.round(playerRect.bottom - barRect.top + 14)}px`;
            element.style.top = '';
        }
    }

    function positionAll() {
        if (dock && hover) positionDock();
        if (editor && editing) placeAt(editor, editing.fraction, 'above');
    }

    // YouTube lays out its seek preview after the pointer event. Follow its
    // time badge and replace it with the dock, which already includes the time.
    function positionDock() {
        if (!dock || !hover || !player) return;
        const badge = player.querySelector('.ytp-tooltip-text-wrapper .ytp-tooltip-text, .ytp-tooltip-text');
        const rects = relativeRects();
        if (!rects) return;
        const badgeRect = badge && badge.getBoundingClientRect();
        if (!badgeRect || !badgeRect.width || !badgeRect.height ||
            badgeRect.bottom > rects.barRect.top || !/\d+:\d{2}/.test(badge.textContent)) {
            placeAt(dock, hover.fraction, 'above');
            return;
        }
        const tooltip = badge.closest('.ytp-tooltip');
        if (tooltip !== previewTooltip) {
            if (previewTooltip) previewTooltip.classList.remove('ta-bm-preview-held');
            previewTooltip = tooltip;
        }
        if (previewTooltip) previewTooltip.classList.add('ta-bm-preview-held');
        const { playerRect } = rects;
        const width = dock.offsetWidth;
        const x = badgeRect.left - playerRect.left + (badgeRect.width - width) / 2;
        dock.style.left = `${Math.round(Math.max(8, Math.min(playerRect.width - width - 8, x)))}px`;
        dock.style.top = `${Math.round(badgeRect.top + (badgeRect.height - dock.offsetHeight) / 2 - playerRect.top)}px`;
        dock.style.bottom = '';
    }

    function followPreview() {
        dockFrame = null;
        if (!dock || !hover) return;
        positionDock();
        dockFrame = global.requestAnimationFrame(followPreview);
    }

    function bindVideo() {
        const video = getVideo();
        if (video === boundVideo) return;
        while (videoCleanup.length) videoCleanup.pop()();
        boundVideo = video;
        if (!video) return;
        ['durationchange', 'loadedmetadata'].forEach((name) => {
            video.addEventListener(name, renderMarkers);
            videoCleanup.push(() => video.removeEventListener(name, renderMarkers));
        });
    }

    // ===== Markers =====

    function renderMarkers() {
        if (!layer) return;
        const duration = durationSec();
        layer.replaceChildren();
        if (!duration || !items.length) return;
        items.forEach((item) => {
            const marker = doc.createElement('div');
            marker.className = item.note.trim() ? 'ta-bm-marker has-note' : 'ta-bm-marker';
            marker.style.left = `${Math.min(100, (item.timestampSec / duration) * 100)}%`;
            layer.appendChild(marker);
        });
    }

    function render() {
        if (!attached) return;
        bindVideo();
        if (!ensureDom()) return;
        renderMarkers();
        if (hover) renderDock(true);
    }

    // ===== Hover dock =====

    function nearbyIds(clientX, barRect, duration) {
        return items
            .map((item) => ({ id: item.id, distance: Math.abs(barRect.left + Math.min(1, item.timestampSec / duration) * barRect.width - clientX) }))
            .filter((entry) => entry.distance <= NEAR_PX)
            .sort((a, b) => a.distance - b.distance)
            .map((entry) => entry.id);
    }

    function onBarMove(event) {
        if (event.buttons || editing || !currentVideoId() || !player || isAdActive()) {
            if (event.buttons) hideDock();
            return;
        }
        const duration = durationSec();
        const barRect = bar && bar.getBoundingClientRect();
        if (!duration || !barRect || !barRect.width) return;
        const fraction = Math.max(0, Math.min(1, (event.clientX - barRect.left) / barRect.width));
        const seconds = Math.min(Core.MAX_BOOKMARK_SECONDS, Math.floor(fraction * duration));
        hover = { seconds, fraction, nearIds: nearbyIds(event.clientX, barRect, duration) };
        clearHideTimer();
        renderDock(false);
    }

    function onBarLeave(event) {
        if (dock && event.relatedTarget && dock.contains(event.relatedTarget)) return;
        scheduleHide();
    }

    function clearHideTimer() {
        if (hideTimer) clearTimeout(hideTimer);
        hideTimer = null;
    }

    function scheduleHide() {
        clearHideTimer();
        hideTimer = setTimeout(hideDock, DOCK_LINGER_MS);
    }

    function hideDock() {
        clearHideTimer();
        if (player) player.classList.remove('ta-bm-dock-visible');
        if (dockFrame !== null) global.cancelAnimationFrame(dockFrame);
        dockFrame = null;
        if (previewTooltip) previewTooltip.classList.remove('ta-bm-preview-held');
        previewTooltip = null;
        resetDeleteConfirm();
        hover = null;
        dockKey = '';
        if (dock && dock.parentNode) dock.parentNode.removeChild(dock);
        dock = null;
    }

    function button(className, text, ariaLabel, onClick) {
        const element = doc.createElement('button');
        element.type = 'button';
        element.className = className;
        element.textContent = text;
        if (ariaLabel) {
            element.setAttribute('aria-label', ariaLabel);
            element.title = ariaLabel;
        }
        element.addEventListener('click', (event) => {
            event.preventDefault();
            event.stopPropagation();
            onClick(event);
        });
        return element;
    }

    function preview(note) {
        const flat = note.replace(/\s+/g, ' ').trim();
        return flat.length > PREVIEW_CHARS ? `${flat.slice(0, PREVIEW_CHARS - 1)}…` : flat;
    }

    function renderDock(force) {
        if (!ensureDom() || !hover) return;
        const nearest = hover.nearIds.length ? items.find((item) => item.id === hover.nearIds[0]) : null;
        if (!nearest && !canCreate) {
            hideDock();
            return;
        }
        const key = [hover.seconds, hover.nearIds.join(','), canCreate, confirmDeleteId, nearest && nearest.updatedAt].join('|');
        if (!dock || dock.parentNode !== player) {
            dock = doc.createElement('div');
            dock.className = 'ta-bm-dock';
            stopPageEvents(dock, ['click', 'dblclick', 'mousedown', 'mouseup', 'pointerdown', 'pointerup', 'contextmenu', 'wheel']);
            dock.addEventListener('pointerenter', clearHideTimer);
            dock.addEventListener('pointerleave', (event) => {
                if (barContainer && event.relatedTarget && barContainer.contains(event.relatedTarget)) return;
                scheduleHide();
            });
            player.appendChild(dock);
            player.classList.add('ta-bm-dock-visible');
            dockKey = '';
        }
        if (force || key !== dockKey) {
            dockKey = key;
            if (controller && typeof controller.isRtl === 'function' && controller.isRtl()) dock.setAttribute('dir', 'rtl');
            else dock.removeAttribute('dir');
            const parts = [];
            if (nearest) {
                const card = doc.createElement('div');
                card.className = 'ta-bm-card';
                const jump = button('ta-bm-jump', '', t('proBookmarkPageJump'), () => seekTo(nearest.timestampSec));
                const time = doc.createElement('span');
                time.className = 'ta-bm-time';
                time.textContent = label(nearest.timestampSec);
                const text = doc.createElement('span');
                text.className = nearest.note.trim() ? 'ta-bm-preview' : 'ta-bm-preview is-empty';
                text.textContent = nearest.note.trim() ? preview(nearest.note) : t('proBookmarkPageNoNote');
                text.setAttribute('dir', 'auto');
                jump.append(time, text);
                if (hover.nearIds.length > 1) {
                    const more = doc.createElement('span');
                    more.className = 'ta-bm-more';
                    more.textContent = `+${hover.nearIds.length - 1}`;
                    jump.appendChild(more);
                }
                card.appendChild(jump);
                if (canCreate) {
                    card.appendChild(button('ta-bm-icon', '✎', t('proBookmarkPageEdit'), () => openEditor('edit', nearest)));
                }
                const confirming = confirmDeleteId === nearest.id;
                card.appendChild(button(confirming ? 'ta-bm-icon is-danger is-confirm' : 'ta-bm-icon is-danger',
                    confirming ? t('proBookmarkPageConfirmDelete') : '✕', t('proBookmarksDelete'),
                    () => requestDelete(nearest)));
                parts.push(card);
            }
            if (canCreate) {
                parts.push(button('ta-bm-add', `+ ${t('proBookmarkPageAdd')} · ${label(hover.seconds)}`, null,
                    () => openEditor('add', null)));
            }
            dock.replaceChildren(...parts);
        }
        positionDock();
        if (dockFrame === null) dockFrame = global.requestAnimationFrame(followPreview);
    }

    function seekTo(seconds) {
        const video = getVideo();
        if (!video || !Number.isFinite(seconds)) return;
        const duration = durationSec();
        video.currentTime = duration ? Math.min(seconds, Math.max(0, duration - 0.5)) : seconds;
    }

    function resetDeleteConfirm() {
        if (confirmTimer) clearTimeout(confirmTimer);
        confirmTimer = null;
        confirmDeleteId = null;
    }

    // Deleting is two deliberate clicks on the same control.
    async function requestDelete(item) {
        if (confirmDeleteId !== item.id) {
            resetDeleteConfirm();
            confirmDeleteId = item.id;
            confirmTimer = setTimeout(() => { resetDeleteConfirm(); renderDock(true); }, DELETE_CONFIRM_MS);
            renderDock(true);
            return;
        }
        resetDeleteConfirm();
        const id = identity();
        if (!id) return;
        const result = await mutate('pageBookmarkDelete', Object.assign(id, { id: item.id }));
        showToast(result.ok ? 'proBookmarksDeleted' : result.error.messageKey, !result.ok);
        if (hover) hover.nearIds = hover.nearIds.filter((nearId) => nearId !== item.id);
        render();
    }

    // ===== Note editor =====

    // atSeconds is set by the keyboard shortcut; otherwise an add uses the hovered moment.
    function openEditor(mode, item, atSeconds) {
        if (!canCreate || !ensureDom()) return;
        const metadata = Core.validateMetadata(currentMetadata());
        const duration = durationSec();
        const addAt = Number.isSafeInteger(atSeconds) ? atSeconds : hover && hover.seconds;
        if (mode === 'add' && (!Number.isSafeInteger(addAt) || !metadata || !duration)) return;
        const seconds = mode === 'add' ? Math.min(addAt, Core.MAX_BOOKMARK_SECONDS) : item.timestampSec;
        editing = {
            mode, seconds,
            fraction: duration ? Math.min(1, seconds / duration) : 0,
            id: item ? item.id : null,
            updatedAt: item ? item.updatedAt : null,
            metadata, durationSec: duration
        };
        hideDock();
        closeEditorDom();
        editor = doc.createElement('div');
        editor.className = 'ta-bm-editor';
        editor.setAttribute('role', 'dialog');
        const titleText = `${t(mode === 'add' ? 'proBookmarkPageNewTitle' : 'proBookmarkPageEdit')} · ${label(seconds)}`;
        editor.setAttribute('aria-label', titleText);
        if (controller && typeof controller.isRtl === 'function' && controller.isRtl()) editor.setAttribute('dir', 'rtl');
        stopPageEvents(editor, ['click', 'dblclick', 'mousedown', 'mouseup', 'pointerdown', 'pointerup', 'contextmenu', 'wheel', 'keydown', 'keyup', 'keypress']);

        const header = doc.createElement('div');
        header.className = 'ta-bm-editor-head';
        const title = doc.createElement('span');
        title.className = 'ta-bm-editor-title';
        title.textContent = titleText;
        header.append(title, button('ta-bm-icon', '✕', t('proBookmarkPageCancel'), closeEditor));

        const field = doc.createElement('textarea');
        field.className = 'ta-bm-field';
        field.rows = 3;
        field.maxLength = Core.MAX_BOOKMARK_NOTE;
        field.setAttribute('dir', 'auto');
        field.placeholder = t('proBookmarkPageNotePlaceholder');
        field.setAttribute('aria-label', titleText);
        field.value = item ? item.note : '';
        field.addEventListener('keydown', (event) => {
            if (event.key === 'Escape') { event.preventDefault(); closeEditor(); }
            else if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) { event.preventDefault(); saveEditor(field.value); }
        });

        const footer = doc.createElement('div');
        footer.className = 'ta-bm-editor-foot';
        const hint = doc.createElement('span');
        hint.className = 'ta-bm-hint';
        hint.textContent = t('proBookmarkPageHint');
        const actions = doc.createElement('div');
        actions.className = 'ta-bm-actions';
        actions.append(
            button('ta-bm-btn', t('proBookmarkPageCancel'), null, closeEditor),
            button('ta-bm-btn is-primary', t(mode === 'add' ? 'proBookmarkPageSave' : 'proBookmarksSaveEdit'), null, () => saveEditor(field.value))
        );
        footer.append(hint, actions);

        editor.append(header, field, footer);
        player.appendChild(editor);
        placeAt(editor, editing.fraction, 'above');
        field.focus({ preventScroll: true });
        field.setSelectionRange(field.value.length, field.value.length);
    }

    // Keyboard shortcut: open the editor at the current playback position.
    async function addAtCurrentTime() {
        if (!attached) return;
        const video = getVideo();
        if (!active()) return;
        // A command reaches every frame; an embedded player answers only while playing.
        if (global.top !== global && (!video || video.paused)) return;
        if (editing && editor) {
            const field = editor.querySelector('textarea');
            if (field) field.focus({ preventScroll: true });
            return;
        }
        if (!video || !currentVideoId() || !durationSec() || !Number.isFinite(video.currentTime) ||
            isAdActive()) {
            showToast('proBookmarksNoTarget', true);
            return;
        }
        if (!canCreate) await refresh();
        if (!canCreate) {
            showToast('proBookmarksNoTarget', true);
            return;
        }
        openEditor('add', null, Math.max(0, Math.floor(video.currentTime)));
    }

    function closeEditorDom() {
        if (editor && editor.parentNode) editor.parentNode.removeChild(editor);
        editor = null;
    }

    function closeEditor() {
        editing = null;
        saving = false;
        closeEditorDom();
    }

    async function saveEditor(note) {
        if (!editing || saving) return;
        const id = identity();
        if (!id) { showToast('proErrorContextGone', true); return; }
        saving = true;
        editor && editor.querySelectorAll('button, textarea').forEach((control) => { control.disabled = true; });
        const current = editing;
        let result;
        if (current.mode === 'add') {
            result = await mutate('pageBookmarkAdd', Object.assign(id, {
                metadata: current.metadata, timestampSec: current.seconds,
                durationSec: current.durationSec, note
            }));
        } else {
            result = await mutate('pageBookmarkEdit', Object.assign(id, { id: current.id, note }), (envelope) => {
                const fresh = envelope && Array.isArray(envelope.items) && envelope.items.find((item) => item.id === current.id);
                return Boolean(fresh) && fresh.updatedAt === current.updatedAt;
            });
        }
        if (editing !== current) return;   // closed or replaced while saving
        if (result.ok) {
            closeEditor();
            showToast(current.mode === 'add' ? 'proBookmarksSaved' : 'proBookmarksUpdated', false);
        } else {
            saving = false;
            editor && editor.querySelectorAll('button, textarea').forEach((control) => { control.disabled = false; });
            showToast(result.error.messageKey, true);
        }
        render();
    }

    function showToast(key, isError) {
        if (!ensureDom() || !toast) return;
        toast.textContent = t(key);
        toast.classList.toggle('is-error', Boolean(isError));
        toast.hidden = false;
        if (toastTimer) clearTimeout(toastTimer);
        toastTimer = setTimeout(() => { if (toast) toast.hidden = true; }, TOAST_MS);
    }

    // ===== Lifecycle =====

    function attach(contentController) {
        if (attached || !contentController || typeof contentController.getVideo !== 'function') return;
        controller = contentController;
        attached = true;
        if (global.TuneAudioPlayback && typeof TuneAudioPlayback.onPlayerChange === 'function') {
            cleanup.push(TuneAudioPlayback.onPlayerChange(() => {
                bindVideo();
                if (currentVideoId() !== listedVideoId) refresh();
                else render();
            }));
        }
        if (typeof controller.onModeChange === 'function') {
            cleanup.push(controller.onModeChange(() => render()));
        }
        if (global.chrome && chrome.storage && chrome.storage.sync) {
            const onSettingChange = (changes, namespace) => {
                if (namespace !== 'sync' || !changes[WITHOUT_AUDIO_MODE_KEY]) return;
                withoutAudioMode = changes[WITHOUT_AUDIO_MODE_KEY].newValue !== false;
                render();
            };
            chrome.storage.onChanged.addListener(onSettingChange);
            cleanup.push(() => chrome.storage.onChanged.removeListener(onSettingChange));
            try {
                chrome.storage.sync.get([WITHOUT_AUDIO_MODE_KEY], (result) => {
                    if (chrome.runtime.lastError || !attached) return;
                    withoutAudioMode = !result || result[WITHOUT_AUDIO_MODE_KEY] !== false;
                    render();
                });
            } catch (e) { /* extension context may have gone away */ }
        }
        refresh();
    }

    function teardown() {
        while (cleanup.length) cleanup.pop()();
        while (videoCleanup.length) videoCleanup.pop()();
        hideDock();
        detachDom();
        boundVideo = null;
        attached = false;
        controller = null;
    }

    if (global.chrome && chrome.runtime && chrome.runtime.onMessage) {
        chrome.runtime.onMessage.addListener((message) => {
            if (!message || !attached) return false;
            if (Core.matchesAction(message.action, 'bookmarkAddAtCurrent')) addAtCurrentTime();
            else if (Core.matchesAction(message.action, 'bookmarksChanged') && message.revision !== revision) refresh();
            return false;
        });
    }

    global.TuneAudioBookmarksPage = Object.freeze({
        attach, teardown, refresh, addAtCurrentTime,
        getState: () => ({ items: Core.clone(items), revision, canCreate, videoId: listedVideoId, editing: Boolean(editing) })
    });
})(globalThis);
