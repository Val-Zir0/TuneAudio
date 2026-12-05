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

// Notes manager: the full-page home for every timestamp bookmark, grouped by
// video. Bookmarks are created on the YouTube timeline only; this page reads,
// edits, opens, exports and deletes them through the same background store
// the popup uses (the background grants this page the popup's role).
(function initTuneAudioNotesManager(global) {
    'use strict';

    const Core = global.TuneAudioCore;
    if (!Core) throw new Error('TuneAudioCore must load before the notes manager');

    const doc = global.document;
    const SUPPORTED_LANGUAGES = ['en', 'ar', 'es', 'pt', 'fr', 'hi', 'id'];
    const RTL_LANGUAGES = new Set(['ar']);
    const CONFIRM_MS = 3000;
    const TOAST_MS = 2400;
    const NARROW = global.matchMedia('(max-width: 820px)');

    let messages = {};
    let lang = 'en';
    let items = [];
    let revision = 0;
    let loaded = false;
    let selectedVideo = null;
    let sort = 'recent';
    let confirmKey = null;
    let confirmTimer = null;
    let toastTimer = null;
    const drafts = new Map();          // bookmark id -> unsaved note text

    // ===== Locale and theme (mirrors the popup's stored choices) =====

    function t(key) {
        const entry = messages[key];
        if (entry && typeof entry.message === 'string') return entry.message;
        try { return chrome.i18n.getMessage(key) || key; } catch (e) { return key; }
    }

    function countLabel(count, oneKey, manyKey) {
        return t(count === 1 ? oneKey : manyKey).replace('{count}', String(count));
    }

    function resolveLanguage(value) {
        const base = String(value || '').toLowerCase().split('-')[0];
        return SUPPORTED_LANGUAGES.includes(base) ? base : 'en';
    }

    async function loadLanguage(value) {
        lang = resolveLanguage(value);
        try {
            const response = await fetch(chrome.runtime.getURL(`_locales/${lang}/messages.json`));
            messages = await response.json();
        } catch (e) {
            messages = {};
        }
        doc.documentElement.lang = lang;
        doc.documentElement.dir = RTL_LANGUAGES.has(lang) ? 'rtl' : 'ltr';
        doc.querySelectorAll('[data-i18n]').forEach((element) => { element.textContent = t(element.dataset.i18n); });
        doc.querySelectorAll('[data-i18n-placeholder]').forEach((element) => { element.placeholder = t(element.dataset.i18nPlaceholder); });
        doc.querySelectorAll('[data-i18n-aria-label]').forEach((element) => element.setAttribute('aria-label', t(element.dataset.i18nAriaLabel)));
        if (loaded) render();
    }

    function applyTheme(mode) {
        doc.body.classList.toggle('light-mode', mode === 'light');
    }

    function formatDate(ms) {
        try {
            return new Intl.DateTimeFormat(lang, { dateStyle: 'medium' }).format(new Date(ms));
        } catch (e) {
            return new Date(ms).toISOString().slice(0, 10);
        }
    }

    // ===== Store messaging =====

    function send(operation, payload = {}, options = {}) {
        return new Promise((resolve) => {
            const message = Core.makeRequest(operation, payload, options);
            const gone = () => resolve(Core.response(message.requestId, Core.error('CONTEXT_GONE')));
            if (!chrome.runtime || !chrome.runtime.id) { gone(); return; }
            try {
                chrome.runtime.sendMessage(message, (result) => {
                    if (chrome.runtime.lastError || !result || result.requestId !== message.requestId) { gone(); return; }
                    resolve(result);
                });
            } catch (e) {
                gone();
            }
        });
    }

    async function refresh() {
        const result = await send('getSnapshot');
        if (!result.ok || !result.data) {
            if (!loaded) toast('proErrorContextGone', true);
            return;
        }
        const state = result.data.bookmarks || {};
        const valid = Core.validateBookmarkCollection({ items: Array.isArray(state.items) ? state.items : [] });
        items = valid ? valid.items : [];
        revision = Number.isSafeInteger(state.revision) ? state.revision : 0;
        // Drop drafts whose bookmark no longer exists.
        Array.from(drafts.keys()).forEach((id) => { if (!items.some((item) => item.id === id)) drafts.delete(id); });
        loaded = true;
        render();
    }

    // A collection revision moves with every bookmark anywhere, so a conflict
    // is usually an unrelated change in another tab. Retry once on the fresh
    // revision, unless the record this change is about changed too.
    async function mutate(operation, payload, stillValid) {
        let result = await send(operation, payload, { expectedRevision: revision });
        if (!result.ok && result.error && result.error.code === 'STALE_REVISION' && Number.isSafeInteger(result.revision)) {
            const fresh = result.data && Array.isArray(result.data.items) ? result.data.items : null;
            if (!stillValid || stillValid(fresh)) {
                result = await send(operation, payload, { expectedRevision: result.revision });
            }
        }
        await refresh();
        return result;
    }

    // ===== Derived views =====

    function sortGroups(groups) {
        const byTitle = (a, b) => a.title.localeCompare(b.title, lang, { sensitivity: 'base' });
        if (sort === 'count') return groups.sort((a, b) => b.items.length - a.items.length || b.updatedAt - a.updatedAt);
        if (sort === 'title') return groups.sort((a, b) => byTitle(a, b) || b.updatedAt - a.updatedAt);
        return groups;   // groupBookmarksByVideo already orders by recent activity
    }

    function query() {
        const input = doc.getElementById('nm-search');
        return input ? input.value : '';
    }

    function visibleGroups() {
        return sortGroups(Core.groupBookmarksByVideo(Core.filterBookmarks(items, query())));
    }

    function allGroupsById() {
        return new Map(Core.groupBookmarksByVideo(items).map((group) => [group.videoId, group]));
    }

    // ===== DOM helpers =====

    function el(tag, className, text) {
        const node = doc.createElement(tag);
        if (className) node.className = className;
        if (text !== undefined) node.textContent = text;
        return node;
    }

    const ICONS = {
        edit: 'M4 20h4L19 9l-4-4L4 16v4ZM13.5 6.5l4 4',
        link: 'M10 14a4 4 0 0 0 5.66 0l3-3a4 4 0 0 0-5.66-5.66l-1 1M14 10a4 4 0 0 0-5.66 0l-3 3a4 4 0 0 0 5.66 5.66l1-1',
        trash: 'M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3',
        play: 'M8 5v14l11-7L8 5Z',
        external: 'M14 4h6v6M20 4l-9 9M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5',
        back: 'M15 18l-6-6 6-6',
        download: 'M12 4v11M7 10l5 5 5-5M5 20h14'
    };

    function icon(name) {
        const ns = 'http://www.w3.org/2000/svg';
        const svg = doc.createElementNS(ns, 'svg');
        svg.setAttribute('viewBox', '0 0 24 24');
        svg.setAttribute('aria-hidden', 'true');
        const path = doc.createElementNS(ns, 'path');
        path.setAttribute('d', ICONS[name]);
        svg.appendChild(path);
        return svg;
    }

    function button(className, label, onClick, options = {}) {
        const node = el('button', className);
        node.type = 'button';
        if (options.icon) node.appendChild(icon(options.icon));
        if (options.iconOnly) {
            node.setAttribute('aria-label', label);
            node.title = label;
        } else {
            node.appendChild(el('span', '', label));
        }
        if (options.disabled) node.disabled = true;
        node.addEventListener('click', onClick);
        return node;
    }

    function videoInitial(title) {
        const first = Array.from(String(title || '').trim())[0];
        return first ? first.toLocaleUpperCase() : '▶';
    }

    function toast(key, isError, raw) {
        const node = doc.getElementById('nm-toast');
        if (!node) return;
        node.textContent = raw ? key : t(key);
        node.classList.toggle('is-error', Boolean(isError));
        node.hidden = false;
        if (toastTimer) clearTimeout(toastTimer);
        toastTimer = setTimeout(() => { node.hidden = true; }, TOAST_MS);
    }

    // Destructive actions take two deliberate clicks on the same control.
    function armed(key) {
        return confirmKey === key;
    }

    function arm(key) {
        if (confirmTimer) clearTimeout(confirmTimer);
        confirmKey = key;
        confirmTimer = setTimeout(() => { confirmKey = null; render(); }, CONFIRM_MS);
        render();
    }

    function disarm() {
        if (confirmTimer) clearTimeout(confirmTimer);
        confirmTimer = null;
        confirmKey = null;
    }

    // ===== Rendering =====

    function render() {
        const empty = items.length === 0;
        doc.getElementById('nm-empty').hidden = !loaded || !empty;
        doc.getElementById('nm-main').hidden = !loaded || empty;
        doc.querySelector('.nm-stats').hidden = !loaded || empty;
        doc.getElementById('nm-clear-all').hidden = empty;
        doc.getElementById('nm-export-all').hidden = empty;
        doc.getElementById('nm-search-wrap').hidden = empty;
        renderStats();
        renderClearAll();
        if (!loaded || empty) return;
        const groups = visibleGroups();
        if (!groups.some((group) => group.videoId === selectedVideo)) {
            selectedVideo = NARROW.matches ? null : (groups[0] ? groups[0].videoId : null);
        }
        doc.getElementById('nm-main').classList.toggle('has-selection', Boolean(selectedVideo));
        renderSidebar(groups);
        renderDetail(groups.find((group) => group.videoId === selectedVideo) || null);
    }

    function renderStats() {
        doc.getElementById('nm-stat-videos').textContent = String(new Set(items.map((item) => item.videoId)).size);
        doc.getElementById('nm-stat-bookmarks').textContent = String(items.length);
        doc.getElementById('nm-stat-noted').textContent = String(items.filter((item) => item.note.trim()).length);
    }

    function renderSidebar(groups) {
        const list = doc.getElementById('nm-videos');
        list.replaceChildren();
        if (!groups.length) {
            list.appendChild(el('li', 'nm-no-match', t('proBookmarksEmpty')));
            return;
        }
        groups.forEach((group) => {
            const li = el('li');
            const card = el('button', group.videoId === selectedVideo ? 'nm-video is-selected' : 'nm-video');
            card.type = 'button';
            if (group.videoId === selectedVideo) card.setAttribute('aria-current', 'true');
            const tile = el('span', 'nm-tile', videoInitial(group.title));
            tile.setAttribute('aria-hidden', 'true');
            const text = el('span', 'nm-video-text');
            const title = el('span', 'nm-video-title', group.title);
            title.setAttribute('dir', 'auto');
            // The channel keeps its own direction so a date after it is not reordered.
            const meta = el('span', 'nm-video-meta');
            meta.append(el('bdi', '', group.channelName || group.videoId), ` · ${formatDate(group.updatedAt)}`);
            text.append(title, meta);
            const badge = el('span', 'nm-badge', String(group.items.length));
            badge.setAttribute('aria-label', countLabel(group.items.length, 'proBookmarksCountOne', 'proBookmarksCount'));
            card.append(tile, text, badge);
            card.addEventListener('click', () => selectVideo(group.videoId, true));
            li.appendChild(card);
            list.appendChild(li);
        });
    }

    function selectVideo(videoId, focusDetail) {
        selectedVideo = videoId;
        disarm();
        try { history.replaceState(null, '', videoId ? `#v=${videoId}` : '#'); } catch (e) { /* cosmetic */ }
        render();
        if (focusDetail) {
            const heading = doc.querySelector('#nm-detail h2');
            if (heading) heading.focus({ preventScroll: !NARROW.matches });
        }
    }

    function renderDetail(group) {
        const detail = doc.getElementById('nm-detail');
        // Keep the caret in a note being edited across a background refresh.
        const active = doc.activeElement;
        const focusId = active && active.classList && active.classList.contains('nm-field') ? active.dataset.id : null;
        const selection = focusId ? [active.selectionStart, active.selectionEnd] : null;
        detail.replaceChildren();
        if (!group) {
            detail.appendChild(el('p', 'nm-placeholder', t('proNotesSelectVideo')));
            return;
        }
        const full = allGroupsById().get(group.videoId) || group;

        const head = el('div', 'nm-detail-head');
        const back = button('nm-icon-btn nm-back', t('proNotesBack'), () => selectVideo(null, false), { icon: 'back', iconOnly: true });
        const titles = el('div', 'nm-detail-titles');
        const heading = el('h2', '', group.title);
        heading.tabIndex = -1;
        heading.setAttribute('dir', 'auto');
        const sub = el('p', 'nm-detail-sub');
        const channel = el('bdi', '', group.channelName || group.videoId);
        sub.append(channel, el('span', 'nm-dot', '·'),
            el('span', '', countLabel(full.items.length, 'proBookmarksCountOne', 'proBookmarksCount')),
            el('span', 'nm-dot', '·'),
            el('span', '', `${t('proNotesFirstSaved')} ${formatDate(full.createdAt)}`));
        titles.append(heading, sub);

        const actions = el('div', 'nm-detail-actions');
        const open = el('a', 'nm-btn');
        open.href = `https://www.youtube.com/watch?v=${group.videoId}`;
        open.target = '_blank';
        open.rel = 'noopener noreferrer';
        open.append(icon('external'), el('span', '', t('proNotesOpenVideo')));
        const exportMenu = el('details', 'nm-menu');
        const summary = el('summary', 'nm-btn');
        summary.append(icon('download'), el('span', '', t('proNotesExport')));
        const menu = el('div', 'nm-menu-list');
        menu.setAttribute('role', 'menu');
        [['markdown', 'proBookmarksExportMarkdown'], ['csv', 'proBookmarksExportCsv']].forEach(([format, key]) => {
            const item = button('', t(key), () => { exportMenu.open = false; exportItems(full.items, format, group.videoId); });
            item.setAttribute('role', 'menuitem');
            menu.appendChild(item);
        });
        exportMenu.append(summary, menu);
        const deleteKey = `video:${group.videoId}`;
        const remove = button(armed(deleteKey) ? 'nm-btn nm-btn-danger is-armed' : 'nm-btn nm-btn-danger',
            armed(deleteKey) ? t('proNotesConfirm') : t('proNotesDeleteVideo'),
            () => deleteVideo(group.videoId), { icon: 'trash' });
        actions.append(open, exportMenu, remove);
        head.append(back, titles, actions);
        detail.appendChild(head);

        if (group.items.length < full.items.length) {
            const filtered = el('p', 'nm-filtered');
            filtered.append(el('span', '', t('proNotesFiltered')
                .replace('{shown}', String(group.items.length)).replace('{total}', String(full.items.length))));
            filtered.appendChild(button('nm-link', t('proNotesClearSearch'), clearSearch));
            detail.appendChild(filtered);
        }

        const list = el('ol', 'nm-moments');
        group.items.forEach((item) => list.appendChild(renderMoment(item)));
        detail.appendChild(list);

        if (focusId) {
            const field = detail.querySelector(`.nm-field[data-id="${CSS.escape(focusId)}"]`);
            if (field) {
                field.focus({ preventScroll: true });
                if (selection) field.setSelectionRange(selection[0], selection[1]);
            }
        }
    }

    function renderMoment(item) {
        const li = el('li', 'nm-moment');
        const stamp = Core.bookmarkTimestampLabel(item.timestampSec);
        const time = button('nm-time', stamp, () => openBookmark(item), { icon: 'play' });
        time.setAttribute('aria-label', `${t('proBookmarksOpen')} ${stamp}`);
        time.title = t('proBookmarkPageJump');

        const body = el('div', 'nm-moment-body');
        if (drafts.has(item.id)) {
            const field = el('textarea', 'nm-field');
            field.dataset.id = item.id;
            field.rows = 4;
            field.maxLength = Core.MAX_BOOKMARK_NOTE;
            field.value = drafts.get(item.id);
            field.placeholder = t('proBookmarkPageNotePlaceholder');
            field.setAttribute('dir', 'auto');
            field.setAttribute('aria-label', `${t('proBookmarkPageEdit')} · ${stamp}`);
            field.addEventListener('input', () => drafts.set(item.id, field.value));
            field.addEventListener('keydown', (event) => {
                if (event.key === 'Escape') { event.preventDefault(); cancelEdit(item.id); }
                else if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) { event.preventDefault(); saveEdit(item); }
            });
            const foot = el('div', 'nm-editor-foot');
            foot.append(el('span', 'nm-muted', t('proNotesEditHint')));
            const buttons = el('div', 'nm-editor-actions');
            buttons.append(
                button('nm-btn', t('proBookmarkPageCancel'), () => cancelEdit(item.id)),
                button('nm-btn nm-btn-primary', t('proBookmarksSaveEdit'), () => saveEdit(item))
            );
            foot.appendChild(buttons);
            body.append(field, foot);
        } else if (item.note.trim()) {
            const note = el('p', 'nm-note', item.note);
            note.setAttribute('dir', 'auto');
            body.appendChild(note);
        } else {
            body.appendChild(el('p', 'nm-note is-empty', t('proBookmarkPageNoNote')));
        }
        const meta = el('p', 'nm-moment-meta', `${t('proNotesSaved')} ${formatDate(item.createdAt)}`);
        if (item.updatedAt > item.createdAt) meta.textContent += ` · ${t('proNotesEdited')} ${formatDate(item.updatedAt)}`;
        body.appendChild(meta);

        const actions = el('div', 'nm-moment-actions');
        if (!drafts.has(item.id)) {
            actions.appendChild(button('nm-icon-btn', item.note.trim() ? t('proBookmarkPageEdit') : t('proNotesAddNote'),
                () => startEdit(item), { icon: 'edit', iconOnly: true }));
        }
        actions.appendChild(button('nm-icon-btn', t('proNotesCopyLink'), () => copyLink(item), { icon: 'link', iconOnly: true }));
        const deleteKey = `item:${item.id}`;
        actions.appendChild(armed(deleteKey)
            ? button('nm-btn nm-btn-danger is-armed nm-confirm', t('proBookmarkPageConfirmDelete'), () => deleteItem(item))
            : button('nm-icon-btn is-danger', t('proBookmarksDelete'), () => deleteItem(item), { icon: 'trash', iconOnly: true }));

        li.append(time, body, actions);
        return li;
    }

    // ===== Actions =====

    function clearSearch() {
        const input = doc.getElementById('nm-search');
        input.value = '';
        render();
        input.focus();
    }

    function startEdit(item) {
        drafts.set(item.id, item.note);
        render();
        const field = doc.querySelector(`.nm-field[data-id="${CSS.escape(item.id)}"]`);
        if (field) {
            field.focus();
            field.setSelectionRange(field.value.length, field.value.length);
        }
    }

    function cancelEdit(id) {
        drafts.delete(id);
        render();
    }

    async function saveEdit(item) {
        const note = drafts.has(item.id) ? drafts.get(item.id) : item.note;
        const result = await mutate('bookmarkEdit', { id: item.id, note }, (fresh) => {
            const current = fresh && fresh.find((entry) => entry.id === item.id);
            return Boolean(current) && current.updatedAt === item.updatedAt;
        });
        if (result.ok) {
            drafts.delete(item.id);
            render();
            toast('proBookmarksUpdated');
        } else {
            toast(result.error.messageKey, true);
        }
    }

    async function deleteItem(item) {
        const key = `item:${item.id}`;
        if (!armed(key)) { arm(key); return; }
        disarm();
        drafts.delete(item.id);
        const result = await mutate('bookmarkDelete', { id: item.id });
        toast(result.ok ? 'proBookmarksDeleted' : result.error.messageKey, !result.ok);
    }

    async function deleteVideo(videoId) {
        const key = `video:${videoId}`;
        if (!armed(key)) { arm(key); return; }
        disarm();
        const result = await mutate('bookmarkDeleteVideo', { videoId });
        toast(result.ok ? 'proNotesVideoDeleted' : result.error.messageKey, !result.ok);
    }

    async function clearAll() {
        if (!armed('all')) { arm('all'); return; }
        disarm();
        drafts.clear();
        const result = await mutate('bookmarkClear', {});
        toast(result.ok ? 'proDeleted' : result.error.messageKey, !result.ok);
    }

    function renderClearAll() {
        const node = doc.getElementById('nm-clear-all');
        node.textContent = armed('all') ? t('proNotesConfirm') : t('proBookmarksClear');
        node.classList.toggle('is-armed', armed('all'));
    }

    async function openBookmark(item) {
        const result = await send('bookmarkOpen', { id: item.id });
        if (!result.ok) toast(result.error.messageKey, true);
    }

    async function copyLink(item) {
        const url = Core.bookmarkUrl(item);
        try {
            await navigator.clipboard.writeText(url);
            toast('proNotesCopied');
        } catch (e) {
            toast(url, false, true);
        }
    }

    function download(text, type, filename) {
        const url = URL.createObjectURL(new Blob([text], { type }));
        const link = el('a');
        link.href = url;
        link.download = filename;
        doc.body.appendChild(link);
        link.click();
        link.remove();
        setTimeout(() => URL.revokeObjectURL(url), 10000);
    }

    // Exports keep each video's moments together and in timeline order.
    function exportItems(list, format, videoId) {
        const date = new Date().toISOString().slice(0, 10);
        const stem = videoId ? `TuneAudio-notes-${videoId}-${date}` : `TuneAudio-bookmarks-${date}`;
        if (format === 'csv') {
            const csv = Core.buildBookmarkCsv(list);
            if (!csv) { toast('proErrorInvalidInput', true); return; }
            download(csv, 'text/csv;charset=utf-8', `${stem}.csv`);
        } else {
            const markdown = Core.buildBookmarkMarkdown(list, {
                title: t('proBookmarksMarkdownTitle'), empty: t('proBookmarksEmpty'), channel: t('proBookmarksChannel')
            });
            if (!markdown) { toast('proErrorInvalidInput', true); return; }
            download(markdown, 'text/markdown;charset=utf-8', `${stem}.md`);
        }
        toast('proBookmarksExported');
    }

    function exportAll(format) {
        const ordered = [];
        visibleGroups().forEach((group) => ordered.push(...group.items));
        exportItems(ordered, format, null);
    }

    function renderShortcut() {
        const set = doc.getElementById('nm-shortcut-set');
        const unset = doc.getElementById('nm-shortcut-unset');
        const keys = doc.getElementById('nm-shortcut-keys');
        if (!chrome.commands || typeof chrome.commands.getAll !== 'function') return;
        try {
            chrome.commands.getAll((commands) => {
                void chrome.runtime.lastError;
                const command = Array.isArray(commands) && commands.find((entry) => entry.name === 'add-bookmark-note');
                keys.textContent = command && command.shortcut ? command.shortcut : '';
                set.hidden = !keys.textContent;
                unset.hidden = !set.hidden;
                doc.getElementById('nm-empty-shortcut-keys').textContent = keys.textContent;
                doc.getElementById('nm-empty-shortcut').hidden = !keys.textContent;
            });
        } catch (e) { /* hint only */ }
    }

    function openShortcutSettings() {
        try {
            if (chrome.commands && typeof chrome.commands.openShortcutSettings === 'function') {
                chrome.commands.openShortcutSettings();   // Firefox
                return;
            }
            chrome.tabs.create({ url: 'chrome://extensions/shortcuts' }, () => { void chrome.runtime.lastError; });
        } catch (e) { /* settings page unavailable */ }
    }

    // ===== Startup =====

    function readHash() {
        const match = /^#v=([A-Za-z0-9_-]{11})$/.exec(global.location.hash);
        return match ? match[1] : null;
    }

    function init() {
        selectedVideo = readHash();
        doc.getElementById('nm-search').addEventListener('input', () => { disarm(); render(); });
        doc.getElementById('nm-sort').addEventListener('change', (event) => { sort = event.target.value; render(); });
        doc.getElementById('nm-clear-all').addEventListener('click', clearAll);
        doc.getElementById('nm-shortcut-edit').addEventListener('click', openShortcutSettings);
        doc.querySelectorAll('[data-export-scope="all"]').forEach((node) => node.addEventListener('click', () => {
            doc.getElementById('nm-export-all').open = false;
            exportAll(node.dataset.exportFormat);
        }));
        // Close an open export menu on an outside click.
        doc.addEventListener('click', (event) => {
            doc.querySelectorAll('details.nm-menu[open]').forEach((menu) => { if (!menu.contains(event.target)) menu.open = false; });
        });
        doc.addEventListener('keydown', (event) => {
            const typing = /^(INPUT|TEXTAREA|SELECT)$/.test(doc.activeElement && doc.activeElement.tagName);
            if (event.key === '/' && !typing) {
                event.preventDefault();
                doc.getElementById('nm-search').focus();
            } else if (event.key === 'Escape' && doc.activeElement && doc.activeElement.id === 'nm-search' && doc.activeElement.value) {
                clearSearch();
            }
        });
        global.addEventListener('hashchange', () => { const id = readHash(); if (id) selectVideo(id, false); });
        NARROW.addEventListener('change', render);
        chrome.runtime.onMessage.addListener((message) => {
            if (message && Core.matchesAction(message.action, 'listeningStateChanged') && message.scope === 'bookmarks') refresh();
            return false;
        });
        chrome.storage.onChanged.addListener((changes, area) => {
            if (area !== 'sync') return;
            if (changes.language) loadLanguage(changes.language.newValue || chrome.i18n.getUILanguage());
            if (changes.themeMode) applyTheme(changes.themeMode.newValue);
        });
        chrome.storage.sync.get(['language', 'themeMode'], async (stored) => {
            applyTheme(stored && stored.themeMode);
            await loadLanguage((stored && stored.language) || chrome.i18n.getUILanguage());
            renderShortcut();
            await refresh();
        });
        // Refresh shortcut hints and stored bookmarks when the tab returns.
        doc.addEventListener('visibilitychange', () => { if (!doc.hidden) { renderShortcut(); refresh(); } });
        render();
    }

    if (doc.readyState === 'loading') doc.addEventListener('DOMContentLoaded', init, { once: true });
    else init();
})(globalThis);
