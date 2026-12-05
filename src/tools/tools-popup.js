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

// Accessible popup shell and acknowledged messaging for listening features.
(function initTuneAudioPopup(global) {
    'use strict';

    if (global.TuneAudioPopup) return;
    const Core = global.TuneAudioCore;
    if (!Core) throw new Error('TuneAudioCore must load before TuneAudioPopup');

    let snapshot = null;
    let opener = null;
    let activePanel = null;
    let localeMessages = {};
    const pending = new Map();
    let domInitialized = false;

    // Serialized Save Queue & Real Engine Status for Audio Profile Live Apply
    const AUDIO_SLIDER_DEBOUNCE_MS = 200;
    let audioSaveDebounceTimer = null;
    let audioSaveInFlight = false;
    let audioSaveQueued = null; // { payload, seq }
    let audioSaveSequence = 0;
    let lastSavedAudioSignature = null;
    let latestAudioEngineStatus = null;

    const AUDIO_STATUS_LABELS = Object.freeze({
        active: 'Audio processing active',
        pending_gesture: 'Click or press a key in the YouTube tab to activate audio processing',
        connecting: 'Connecting audio processor…',
        suspended: 'Audio context suspended — interact with the YouTube tab to resume',
        unsupported: 'Audio processing is unavailable for this player',
        cross_origin_unknown: 'Original audio preserved (cross-origin source)',
        error: 'Audio processor error — original audio preserved',
        disabled: 'Audio enhancement disabled'
    });

    function t(key) {
        const entry = localeMessages[key];
        if (entry && typeof entry.message === 'string') return entry.message;
        try { return chrome.i18n.getMessage(key) || key; } catch (e) { return key; }
    }

    async function setLocale(messages) {
        localeMessages = Core.isPlainObject(messages) ? messages : {};
        document.querySelectorAll('[data-ta-i18n]').forEach((element) => {
            element.textContent = t(element.dataset.taI18n);
        });
        // Dynamic rows, state messages and target labels are also localized by
        // t(). Re-render them when the popup language changes.
        if (snapshot) renderAvailability();
    }

    function send(operation, payload = {}, options = {}) {
        if (!chrome.runtime || !chrome.runtime.id) return Promise.resolve(Core.response('', Core.error('CONTEXT_GONE')));
        const message = Core.makeRequest(operation, payload, options);
        return new Promise((resolve) => {
            pending.set(message.requestId, true);
            chrome.runtime.sendMessage(message, (result) => {
                pending.delete(message.requestId);
                if (chrome.runtime.lastError || !result || result.requestId !== message.requestId) {
                    resolve(Core.response(message.requestId, Core.error('CONTEXT_GONE')));
                    return;
                }
                resolve(result);
            });
        });
    }

    async function refresh() {
        const result = await send('getSnapshot');
        if (result.ok) {
            snapshot = result.data;
            renderAvailability();
        }
        return result;
    }

    function capability() {
        return { available: true };
    }

    function renderHubVisibility() {
        document.querySelectorAll('[data-ta-capability]').forEach((button) => {
            button.hidden = false;
        });
        const hub = document.querySelector('.ta-hub');
        if (hub) hub.hidden = false;
    }

    function renderAvailability() {
        renderHubVisibility();
        document.querySelectorAll('[data-ta-capability]').forEach((button) => {
            const status = button.querySelector('.ta-entry-status');
            if (status) status.textContent = t('proStatusAvailable');
            button.dataset.taState = 'available';
        });
        renderTimer();
        renderAudioProfile();
        renderRules();
        renderHistoryControls();
        renderQueue();
        renderBookmarks();
        // Last, so the rows these renderers just built are covered too.
        document.querySelectorAll('[data-ta-panel-capability]').forEach(renderPanelAccess);
    }

    function renderPanelAccess(panel) {
        panel.dataset.taAccess = 'available';
        // data-ta-blocked marks a control disabled for its own reason (the
        // first row cannot move up), which access must not undo.
        panel.querySelectorAll('[data-ta-exec]').forEach((control) => {
            control.disabled = control.dataset.taBlocked === 'true';
        });
    }

    // ===== Audio profile (US1) =====

    const AUDIO_PRESETS = Object.freeze({
        neutral: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
        Rock: [5, 4, 2, 0, -1, 0, 2, 4, 5, 5],
        Pop: [-1, 1, 3, 4, 2, 0, -1, 1, 3, 4],
        Jazz: [4, 3, 1, 2, -1, -1, 0, 2, 3, 4],
        Classical: [4, 3, 2, 1, -1, -1, 0, 2, 3, 4],
        Speech: [-6, -4, -2, 0, 3, 5, 4, 2, 0, -2]
    });

    function formatFrequency(value) {
        if (value >= 1000) return `${value / 1000}k`;
        return Number.isInteger(value) ? String(value) : String(value).replace('.25', '');
    }

    function ensureAudioBands() {
        const root = document.getElementById('ta-audio-bands');
        if (!root || root.children.length) return;
        Core.BAND_FREQUENCIES.forEach((frequency, index) => {
            const label = document.createElement('label');
            label.className = 'ta-eq-band';
            const output = document.createElement('output');
            output.id = `ta-audio-band-value-${index}`;
            output.textContent = '0';
            const input = document.createElement('input');
            input.type = 'range';
            input.min = '-12';
            input.max = '12';
            input.step = '0.5';
            input.value = '0';
            input.dataset.audioBand = String(index);
            input.dataset.taExec = '';
            input.setAttribute('aria-label', `${formatFrequency(frequency)} Hz`);
            const caption = document.createElement('small');
            caption.textContent = formatFrequency(frequency);
            label.append(output, input, caption);
            root.appendChild(label);
        });
    }

    function audioProfileValue() {
        const stored = snapshot && snapshot.audioProfile ? snapshot.audioProfile.value : null;
        return Core.validateAudioProfile(stored) || Core.defaultAudioProfile();
    }

    function liveAudioStyleValue() {
        const stored = snapshot && snapshot.liveAudioStyle ? snapshot.liveAudioStyle.value : null;
        return Core.validateLiveAudioStyle(stored) || Core.defaultLiveAudioStyle();
    }

    function setAudioRangeOutput(input) {
        const index = input.dataset.audioBand;
        if (index !== undefined) {
            const output = document.getElementById(`ta-audio-band-value-${index}`);
            if (output) output.textContent = `${Number(input.value) > 0 ? '+' : ''}${Number(input.value)}`;
        }
        if (input.id === 'ta-audio-bass') document.getElementById('ta-audio-bass-value').textContent = `${Number(input.value)} dB`;
        if (input.id === 'ta-audio-boost') document.getElementById('ta-audio-boost-value').textContent = `${Math.round(Number(input.value) * 100)}%`;
    }

    function updateAudioControlState() {
        const enabled = document.getElementById('ta-audio-enabled')?.checked;
        const form = document.querySelector('.ta-audio-form');
        if (form) form.dataset.disabled = String(!enabled);
        const eqEnabled = document.getElementById('ta-audio-eq')?.checked;
        document.querySelectorAll('[data-audio-band]').forEach((input) => { input.disabled = !enabled || !eqEnabled; });
        const bassEnabled = document.getElementById('ta-audio-bass-enabled')?.checked;
        const boostEnabled = document.getElementById('ta-audio-boost-enabled')?.checked;
        const bass = document.getElementById('ta-audio-bass');
        const boost = document.getElementById('ta-audio-boost');
        if (bass) bass.disabled = !enabled || !bassEnabled;
        if (boost) boost.disabled = !enabled || !boostEnabled;
    }

    function renderAudioProfile() {
        const enabled = document.getElementById('ta-audio-enabled');
        if (!enabled || !snapshot) return;
        ensureAudioBands();
        const value = audioProfileValue();
        lastSavedAudioSignature = JSON.stringify(value);
        // Do not clobber in-progress user slider/checkbox edits while a live save is queued or in flight.
        if (!audioSaveInFlight && !audioSaveQueued && !audioSaveDebounceTimer) {
            enabled.checked = value.enabled;
            document.getElementById('ta-audio-bypass').checked = value.bypass;
            document.getElementById('ta-audio-preset').value = value.preset;
            document.getElementById('ta-audio-eq').checked = value.eqEnabled;
            document.getElementById('ta-audio-bass-enabled').checked = value.bassEnabled;
            document.getElementById('ta-audio-bass').value = String(value.bassDb);
            document.getElementById('ta-audio-boost-enabled').checked = value.boostEnabled;
            document.getElementById('ta-audio-boost').value = String(value.boost);
            document.getElementById('ta-audio-mono').checked = value.mono;
            document.getElementById('ta-audio-normalization').checked = value.normalization;
            document.querySelectorAll('[data-audio-band]').forEach((input) => {
                input.value = String(value.bandsDb[Number(input.dataset.audioBand)]);
                setAudioRangeOutput(input);
            });
            setAudioRangeOutput(document.getElementById('ta-audio-bass'));
            setAudioRangeOutput(document.getElementById('ta-audio-boost'));
            updateAudioControlState();
        }
        renderLiveAudioStyle();
        pollAudioEngineStatus();
    }

    function readAudioProfile() {
        return {
            enabled: document.getElementById('ta-audio-enabled').checked,
            bypass: document.getElementById('ta-audio-bypass').checked,
            preset: document.getElementById('ta-audio-preset').value,
            bandsDb: Array.from(document.querySelectorAll('[data-audio-band]')).map((input) => Number(input.value)),
            eqEnabled: document.getElementById('ta-audio-eq').checked,
            bassEnabled: document.getElementById('ta-audio-bass-enabled').checked,
            bassDb: Number(document.getElementById('ta-audio-bass').value),
            boostEnabled: document.getElementById('ta-audio-boost-enabled').checked,
            boost: Number(document.getElementById('ta-audio-boost').value),
            mono: document.getElementById('ta-audio-mono').checked,
            normalization: document.getElementById('ta-audio-normalization').checked
        };
    }

    function showAudioMessage(key) {
        const status = document.getElementById('ta-audio-status');
        if (status) status.textContent = t(key);
    }

    function renderAudioEngineStatus(statusObj) {
        const el = document.getElementById('ta-audio-status');
        if (!el || !statusObj || typeof statusObj.status !== 'string') return;
        latestAudioEngineStatus = statusObj;
        const code = AUDIO_STATUS_LABELS[statusObj.status] ? statusObj.status : 'error';
        el.dataset.audioEngineStatus = code;
        el.textContent = AUDIO_STATUS_LABELS[code];
    }

    function resolveActiveAudioTabId() {
        if (global.TuneAudioSessionManager && typeof global.TuneAudioSessionManager.getSelectedTabId === 'function') {
            const sid = global.TuneAudioSessionManager.getSelectedTabId();
            if (Number.isInteger(sid)) return sid;
        }
        const targetSelect = document.getElementById('player-target');
        if (targetSelect && targetSelect.value) {
            const parsed = Number(targetSelect.value);
            if (Number.isInteger(parsed)) return parsed;
        }
        if (snapshot && Array.isArray(snapshot.targets) && snapshot.targets.length > 0) {
            const first = snapshot.targets[0];
            if (first && first.target && Number.isInteger(first.target.tabId)) return first.target.tabId;
        }
        return null;
    }

    function pollAudioEngineStatus() {
        const tabId = resolveActiveAudioTabId();
        if (!Number.isInteger(tabId) || !global.chrome || !chrome.tabs || typeof chrome.tabs.sendMessage !== 'function') {
            return Promise.resolve(null);
        }
        return new Promise((resolve) => {
            try {
                chrome.tabs.sendMessage(tabId, { action: 'taGetAudioStatus' }, { frameId: 0 }, (res) => {
                    if (chrome.runtime.lastError || !res || !res.ok || !res.status) {
                        resolve(null);
                        return;
                    }
                    renderAudioEngineStatus(res.status);
                    resolve(res.status);
                });
            } catch (e) {
                resolve(null);
            }
        });
    }

    async function drainAudioSaveQueue() {
        if (audioSaveInFlight) return;
        audioSaveInFlight = true;
        try {
            while (audioSaveQueued) {
                const job = audioSaveQueued;
                audioSaveQueued = null;
                let expectedRevision = snapshot && snapshot.audioProfile ? snapshot.audioProfile.revision : 0;
                let payloadToSave = job.payload;
                let result = await send('saveAudioProfile', payloadToSave, { expectedRevision });

                // Safe CONFLICT / STALE_REVISION recovery without losing the user's latest edit
                if (!result.ok && result.error && result.error.code === 'STALE_REVISION') {
                    let freshRevision = Number.isSafeInteger(result.error.currentRevision)
                        ? result.error.currentRevision
                        : null;
                    if (freshRevision === null) {
                        const freshSnap = await send('getSnapshot');
                        if (freshSnap.ok && freshSnap.data && freshSnap.data.audioProfile) {
                            snapshot = freshSnap.data;
                            freshRevision = freshSnap.data.audioProfile.revision;
                        }
                    }
                    if (freshRevision !== null) {
                        if (audioSaveQueued) {
                            payloadToSave = audioSaveQueued.payload;
                            job.seq = audioSaveQueued.seq;
                            audioSaveQueued = null;
                        }
                        result = await send('saveAudioProfile', payloadToSave, { expectedRevision: freshRevision });
                    }
                }

                if (result.ok) {
                    if (!snapshot) snapshot = {};
                    snapshot.audioProfile = {
                        revision: result.revision,
                        value: Core.clone(payloadToSave)
                    };
                    lastSavedAudioSignature = JSON.stringify(payloadToSave);
                    if (job.seq === audioSaveSequence) {
                        pollAudioEngineStatus();
                    }
                } else if (job.seq === audioSaveSequence && result.error && result.error.messageKey) {
                    showAudioMessage(result.error.messageKey);
                }
            }
        } finally {
            audioSaveInFlight = false;
        }
    }

    function enqueueAudioProfileSave(payload) {
        const validated = Core.validateAudioProfile(payload);
        if (!validated) {
            showAudioMessage('proErrorInvalidInput');
            return Promise.resolve({ ok: false });
        }
        const seq = ++audioSaveSequence;
        audioSaveQueued = { payload: validated, seq };
        return drainAudioSaveQueue();
    }

    function scheduleAudioProfileSave(options = {}) {
        const immediate = options.immediate === true;
        const manual = options.manual === true;
        const payload = readAudioProfile();
        if (!Core.validateAudioProfile(payload)) {
            showAudioMessage('proErrorInvalidInput');
            return Promise.resolve({ ok: false });
        }
        const sig = JSON.stringify(payload);
        if (manual && sig === lastSavedAudioSignature && !audioSaveInFlight && !audioSaveQueued && !audioSaveDebounceTimer) {
            pollAudioEngineStatus();
            return Promise.resolve({ ok: true, skipped: true });
        }
        if (audioSaveDebounceTimer) {
            clearTimeout(audioSaveDebounceTimer);
            audioSaveDebounceTimer = null;
        }
        if (immediate) {
            return enqueueAudioProfileSave(payload);
        }
        audioSaveDebounceTimer = setTimeout(() => {
            audioSaveDebounceTimer = null;
            enqueueAudioProfileSave(readAudioProfile());
        }, AUDIO_SLIDER_DEBOUNCE_MS);
        return Promise.resolve({ ok: true, debounced: true });
    }

    async function saveAudioProfile() {
        return scheduleAudioProfileSave({ immediate: true, manual: true });
    }

    function renderLiveAudioStyle() {
        const select = document.getElementById('ta-live-audio-style');
        if (select && snapshot) select.value = liveAudioStyleValue().style;
    }

    async function saveLiveAudioStyle() {
        const select = document.getElementById('ta-live-audio-style');
        const payload = Core.validateLiveAudioStyle({ style: select ? select.value : 'none' });
        if (!payload) { showLiveAudioStyleMessage('proErrorInvalidInput'); return; }
        const revision = snapshot && snapshot.liveAudioStyle ? snapshot.liveAudioStyle.revision : 0;
        const result = await send('saveLiveAudioStyle', payload, { expectedRevision: revision });
        showLiveAudioStyleMessage(result.ok ? 'proLiveAudioStyleSaved' : result.error.messageKey);
        if (result.ok) await refresh();
    }

    function showLiveAudioStyleMessage(key) {
        const status = document.getElementById('ta-live-audio-style-status');
        if (status) status.textContent = t(key);
    }

    function selectAudioPreset(name) {
        const bands = AUDIO_PRESETS[name];
        if (!bands) return;
        document.querySelectorAll('[data-audio-band]').forEach((input) => {
            input.value = String(bands[Number(input.dataset.audioBand)]);
            setAudioRangeOutput(input);
        });
        document.getElementById('ta-audio-eq').checked = name !== 'neutral';
        updateAudioControlState();
    }

    function targetValue(target) {
        return encodeURIComponent(JSON.stringify(target));
    }

    function selectedTarget(selectId = 'ta-timer-target') {
        const select = document.getElementById(selectId);
        if (!select || !select.value) return null;
        try { return Core.validateTarget(JSON.parse(decodeURIComponent(select.value))); } catch (e) { return null; }
    }

    function showTimerMessage(key) {
        const status = document.getElementById('ta-timer-status');
        if (status) status.textContent = t(key);
    }

    function renderTimer() {
        const select = document.getElementById('ta-timer-target');
        if (!select || !snapshot) return;
        const previous = select.value;
        select.replaceChildren();
        const rawTargets = snapshot.targets || [];
        const activeTargets = rawTargets.filter((entry) => {
            const meta = entry.snapshot && entry.snapshot.metadata;
            const hasIdentity = Boolean(meta && (meta.title || meta.videoId));
            return hasIdentity || !entry.target || entry.target.frameId === 0;
        });
        const displayTargets = activeTargets.length > 0 ? activeTargets : rawTargets;
        displayTargets.forEach((entry) => {
            const option = document.createElement('option');
            option.value = targetValue(entry.target);
            const label = entry.snapshot && entry.snapshot.metadata && (entry.snapshot.metadata.title || entry.snapshot.metadata.videoId);
            option.textContent = label || `${t('proTimerTarget')} ${entry.target.tabId}`;
            select.appendChild(option);
        });
        if (Array.from(select.options).some((option) => option.value === previous)) select.value = previous;
        const target = selectedTarget();
        const timer = target && snapshot.timers && snapshot.timers.items[String(target.tabId)];
        showTimerMessage(timer ? 'proTimerActive' : 'proTimerInactive');
        renderTimerRemaining();
    }

    // The countdown sits outside the live status region so a screen reader is
    // not interrupted every second; the status line still announces changes.
    let timerCountdown = null;

    function formatCountdown(ms) {
        const total = Math.max(0, Math.ceil(ms / 1000));
        const hours = Math.floor(total / 3600);
        const minutes = Math.floor((total % 3600) / 60);
        const seconds = total % 60;
        const pad = (value) => String(value).padStart(2, '0');
        return hours > 0 ? `${hours}:${pad(minutes)}:${pad(seconds)}` : `${minutes}:${pad(seconds)}`;
    }

    function renderTimerRemaining() {
        const line = document.getElementById('ta-timer-remaining');
        if (!line) return;
        const target = selectedTarget();
        const timer = target && snapshot && snapshot.timers && snapshot.timers.items[String(target.tabId)];
        clearInterval(timerCountdown);
        timerCountdown = null;
        if (!timer) { line.hidden = true; line.textContent = ''; return; }
        line.hidden = false;
        if (timer.mode !== 'duration' || !Number.isFinite(timer.deadlineMs)) {
            line.textContent = t('proTimerAtVideoEnd');
            return;
        }
        const paint = () => {
            const remaining = timer.deadlineMs - Date.now();
            line.textContent = t('proTimerRemaining').replace('{time}', formatCountdown(remaining));
            if (remaining <= 0) { clearInterval(timerCountdown); timerCountdown = null; }
        };
        paint();
        timerCountdown = setInterval(paint, 1000);
    }

    async function submitTimer(event) {
        event.preventDefault();
        const target = selectedTarget();
        if (!target) { showTimerMessage('proErrorStaleTarget'); return; }
        const mode = document.getElementById('ta-timer-mode').value;
        const payload = { mode, fade: document.getElementById('ta-timer-fade').checked };
        if (mode === 'duration') payload.minutes = Number(document.getElementById('ta-timer-minutes').value);
        else payload.finiteBoundary = true;
        const revision = snapshot && snapshot.timers ? snapshot.timers.revision : 0;
        const result = await send('setTimer', payload, { target, expectedRevision: revision });
        showTimerMessage(result.ok ? 'proTimerSaved' : result.error.messageKey);
        if (result.ok) await refresh();
    }

    async function cancelTimer() {
        const target = selectedTarget();
        if (!target) { showTimerMessage('proErrorStaleTarget'); return; }
        const revision = snapshot && snapshot.timers ? snapshot.timers.revision : 0;
        const result = await send('cancelTimer', {}, { target, expectedRevision: revision });
        showTimerMessage(result.ok ? 'proTimerCancelled' : result.error.messageKey);
        if (result.ok) await refresh();
    }

    // ===== Smart rules and channel speed (US3) =====

    function currentRules() {
        return snapshot && snapshot.rules && Array.isArray(snapshot.rules.items) ? snapshot.rules.items : [];
    }

    function rulesRevision() {
        return snapshot && snapshot.rules ? snapshot.rules.revision : 0;
    }

    function showRulesMessage(key) {
        const status = document.getElementById('ta-rules-status');
        if (status) status.textContent = t(key);
    }

    const RULE_KIND_KEYS = Object.freeze({ channel: 'proRulesKindChannel', playlist: 'proRulesKindPlaylist', title: 'proRulesKindTitle' });
    const RULE_PLACEHOLDER_KEYS = Object.freeze({ channel: 'proRulesPlaceholderChannel', playlist: 'proRulesPlaceholderPlaylist', title: 'proRulesPlaceholderTitle' });
    const RULE_ICONS = Object.freeze({
        up: 'M6 15l6-6 6 6',
        down: 'M6 9l6 6 6-6',
        remove: 'M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13'
    });

    function ruleName(rule) {
        // The stable identity stays in the record; the reader sees the label.
        return rule.displayName && rule.displayName.trim() ? rule.displayName : rule.value;
    }

    function ruleLabel(rule) {
        const actionKey = rule.action === 'audioOn' ? 'proRulesAudioOn' : 'proRulesAudioOff';
        return `${t(RULE_KIND_KEYS[rule.kind])}: ${ruleName(rule)} → ${t(actionKey)}`;
    }

    function ruleIconButton(icon, label, rule, onClick) {
        return rowToolButton(RULE_ICONS[icon], label, ruleLabel(rule), onClick);
    }

    function rowToolButton(pathData, label, rowName, onClick) {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'ta-rule-tool';
        // Every row has the same icons, so the accessible name says which row.
        button.setAttribute('aria-label', `${label}: ${rowName}`);
        button.title = label;
        const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
        svg.setAttribute('viewBox', '0 0 24 24');
        svg.setAttribute('aria-hidden', 'true');
        const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
        path.setAttribute('d', pathData);
        svg.appendChild(path);
        button.appendChild(svg);
        button.addEventListener('click', onClick);
        return button;
    }

    function renderRules() {
        const list = document.getElementById('ta-rules-list');
        if (!list || !snapshot) return;
        const rules = currentRules();
        const metadata = liveMetadata();
        const applied = metadata ? Core.matchRule(rules, metadata) : null;
        list.replaceChildren();
        if (!rules.length) {
            const empty = document.createElement('li');
            empty.className = 'ta-empty';
            empty.textContent = t('proRulesEmpty');
            list.appendChild(empty);
        }
        rules.forEach((rule, index) => {
            const item = document.createElement('li');
            item.className = 'ta-list-item ta-rule';
            item.dataset.ruleId = rule.id;
            item.dataset.enabled = String(rule.enabled);
            const isApplied = Boolean(applied && applied.id === rule.id);
            if (isApplied) item.dataset.applied = 'true';

            const toggleWrap = document.createElement('label');
            toggleWrap.className = 'ta-switch';
            const toggle = document.createElement('input');
            toggle.type = 'checkbox';
            toggle.checked = rule.enabled;
            toggle.dataset.taExec = '';
            toggle.setAttribute('aria-label', `${t('proRulesEnabledLabel')}: ${ruleLabel(rule)}`);
            toggle.addEventListener('change', () => setRuleEnabled(rule.id, toggle.checked));
            const track = document.createElement('span');
            track.setAttribute('aria-hidden', 'true');
            toggleWrap.append(toggle, track);

            const body = document.createElement('div');
            body.className = 'ta-rule-body';
            const name = document.createElement('span');
            name.className = 'ta-rule-name';
            name.setAttribute('dir', 'auto');
            name.textContent = rule.kind === 'title' ? `“${ruleName(rule)}”` : ruleName(rule);
            const meta = document.createElement('span');
            meta.className = 'ta-rule-meta';
            const kind = document.createElement('span');
            kind.textContent = t(RULE_KIND_KEYS[rule.kind]);
            const action = document.createElement('span');
            action.className = `ta-rule-action is-${rule.action === 'audioOn' ? 'on' : 'off'}`;
            action.textContent = t(rule.action === 'audioOn' ? 'proRulesAudioOn' : 'proRulesAudioOff');
            meta.append(kind, action);
            body.append(name, meta);
            if (isApplied) {
                const badge = document.createElement('span');
                badge.className = 'ta-rule-badge';
                badge.textContent = t('proRulesApplied');
                body.appendChild(badge);
            }

            const tools = document.createElement('div');
            tools.className = 'ta-rule-tools';
            if (rules.length > 1) {
                const up = ruleIconButton('up', t('proRulesMoveUp'), rule, () => moveRule(rule.id, -1));
                const down = ruleIconButton('down', t('proRulesMoveDown'), rule, () => moveRule(rule.id, 1));
                up.dataset.taExec = '';
                down.dataset.taExec = '';
                up.dataset.move = 'up';
                down.dataset.move = 'down';
                up.disabled = index === 0;
                down.disabled = index === rules.length - 1;
                up.dataset.taBlocked = String(up.disabled);
                down.dataset.taBlocked = String(down.disabled);
                tools.append(up, down);
            }
            const remove = ruleIconButton('remove', t('proRulesRemove'), rule, () => deleteRule(rule.id));
            remove.classList.add('is-danger');
            tools.appendChild(remove);

            item.append(toggleWrap, body, tools);
            list.appendChild(item);
        });
        renderRuleForm();
        renderChannelSpeed();
    }

    function liveEntry() {
        const target = selectedTarget();
        if (!target || !snapshot) return null;
        return (snapshot.targets || []).find((entry) => entry.target.tabId === target.tabId
            && entry.target.controllerId === target.controllerId) || null;
    }

    function liveMetadata() {
        const entry = liveEntry();
        return entry && entry.snapshot && entry.snapshot.metadata ? entry.snapshot.metadata : null;
    }

    // What "Use this video" would fill in for the selected kind, if anything.
    function currentRuleSource(kind) {
        const metadata = liveMetadata();
        if (!metadata) return null;
        if (kind === 'channel' && metadata.channelId) {
            return { value: metadata.channelId, displayName: metadata.channelName || metadata.channelId };
        }
        if (kind === 'playlist' && metadata.playlistId) return { value: metadata.playlistId, displayName: metadata.playlistId };
        return null;
    }

    // The form remembers the friendly name that goes with a value filled in
    // from the current video; typing a different value drops it.
    let ruleDraftName = null;

    function renderRuleForm() {
        const kind = document.getElementById('ta-rule-kind');
        const input = document.getElementById('ta-rule-value');
        const use = document.getElementById('ta-rule-use-current');
        if (!kind || !input || !use) return;
        input.placeholder = t(RULE_PLACEHOLDER_KEYS[kind.value]);
        const source = currentRuleSource(kind.value);
        use.hidden = !source;
        if (source) {
            use.textContent = t('proRulesUseCurrent');
            use.title = source.displayName;
        }
    }

    function useCurrentForRule() {
        const source = currentRuleSource(document.getElementById('ta-rule-kind').value);
        if (!source) return;
        const input = document.getElementById('ta-rule-value');
        input.value = source.displayName;
        ruleDraftName = source;
        input.focus();
    }

    // Accept a pasted YouTube link as well as a bare channel or playlist ID.
    function ruleValueFrom(kind, raw) {
        const text = raw.trim();
        if (kind === 'title') return text;
        if (ruleDraftName && text === ruleDraftName.displayName) return ruleDraftName.value;
        let url = null;
        try { url = new URL(/^https?:\/\//i.test(text) ? text : `https://${text}`); } catch (e) { /* bare ID */ }
        if (url && /(^|\.)youtube\.com$|(^|\.)youtu\.be$/i.test(url.hostname)) {
            if (kind === 'playlist' && url.searchParams.get('list')) return url.searchParams.get('list');
            const channel = url.pathname.match(/^\/channel\/([A-Za-z0-9_-]+)/);
            if (kind === 'channel' && channel) return channel[1];
        }
        return text;
    }

    async function saveRules(items) {
        const result = await send('saveRules', { items }, { expectedRevision: rulesRevision() });
        showRulesMessage(result.ok ? 'proSaved' : result.error.messageKey);
        // A rejected edit leaves the acknowledged order on screen untouched.
        if (result.ok) await refresh();
        return result.ok;
    }

    function moveRule(id, direction) {
        const items = currentRules().map((rule) => Core.clone(rule));
        const index = items.findIndex((rule) => rule.id === id);
        const next = index + direction;
        if (index < 0 || next < 0 || next >= items.length) return Promise.resolve(false);
        const [moved] = items.splice(index, 1);
        items.splice(next, 0, moved);
        return saveRules(items).then((ok) => {
            // The list is rebuilt, so keep keyboard focus on the moved rule.
            const row = document.querySelector(`.ta-rule[data-rule-id="${CSS.escape(id)}"]`);
            const same = row && row.querySelector(`[data-move="${direction < 0 ? 'up' : 'down'}"]`);
            const focus = same && !same.disabled ? same : row && row.querySelector('[data-move]:not(:disabled)');
            if (focus) focus.focus();
            return ok;
        });
    }

    function setRuleEnabled(id, enabled) {
        const items = currentRules().map((rule) => Object.assign(Core.clone(rule), rule.id === id ? { enabled } : {}));
        return saveRules(items);
    }

    async function deleteRule(id) {
        const result = await send('deleteRule', { id }, { expectedRevision: rulesRevision() });
        showRulesMessage(result.ok ? 'proDeleted' : result.error.messageKey);
        if (result.ok) await refresh();
    }

    function newRuleId() {
        return `rule-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
    }

    async function submitRule(event) {
        event.preventDefault();
        const kind = document.getElementById('ta-rule-kind').value;
        const input = document.getElementById('ta-rule-value');
        const value = ruleValueFrom(kind, input.value);
        const rule = { id: newRuleId(), enabled: true, kind, value, action: document.getElementById('ta-rule-action').value };
        if (ruleDraftName && ruleDraftName.value === value && ruleDraftName.displayName !== value) rule.displayName = ruleDraftName.displayName;
        if (!Core.validateRule(rule)) {
            showRulesMessage(kind === 'title' ? 'proErrorInvalidInput' : 'proRulesInvalidId');
            return;
        }
        const same = (other) => other.kind === kind && (kind === 'title'
            ? other.value.trim().toLocaleLowerCase() === value.toLocaleLowerCase() : other.value === value);
        if (currentRules().some(same)) { showRulesMessage('proRulesDuplicate'); return; }
        if (await saveRules(currentRules().concat(rule))) {
            input.value = '';
            ruleDraftName = null;
        }
    }

    function savedSpeeds() {
        return snapshot && snapshot.channelSpeeds && Array.isArray(snapshot.channelSpeeds.items)
            ? snapshot.channelSpeeds.items : [];
    }

    function currentChannel() {
        const metadata = liveMetadata();
        if (!metadata || !metadata.channelId) return null;
        return { channelId: metadata.channelId, displayName: metadata.channelName || metadata.channelId };
    }

    function showSpeedMessage(key) {
        const status = document.getElementById('ta-speed-status');
        if (status) status.textContent = t(key);
    }

    function renderChannelSpeed() {
        const label = document.getElementById('ta-speed-channel');
        const value = document.getElementById('ta-speed-value');
        const clear = document.getElementById('ta-speed-clear');
        if (!label || !value) return;
        const channel = currentChannel();
        const saved = channel ? savedSpeeds().find((item) => item.channelId === channel.channelId && item.enabled) : null;
        label.textContent = channel
            ? (saved ? `${channel.displayName} · ${saved.speed}×` : channel.displayName)
            : t('proSpeedNoChannel');
        label.dataset.empty = String(!channel);
        if (saved && Number.isFinite(saved.speed)) value.value = String(saved.speed);
        if (clear) clear.hidden = !saved;
    }

    async function saveChannelSpeed() {
        const channel = currentChannel();
        if (!channel) { showSpeedMessage('proSpeedNoChannel'); return; }
        const payload = Object.assign({}, channel, { enabled: true, speed: Number(document.getElementById('ta-speed-value').value) });
        const revision = snapshot && snapshot.channelSpeeds ? snapshot.channelSpeeds.revision : 0;
        const result = await send('setChannelSpeed', payload, { expectedRevision: revision });
        showSpeedMessage(result.ok ? 'proSaved' : result.error.messageKey);
        if (result.ok) await refresh();
    }

    async function clearChannelSpeed() {
        const channel = currentChannel();
        if (!channel) { showSpeedMessage('proSpeedNoChannel'); return; }
        const revision = snapshot && snapshot.channelSpeeds ? snapshot.channelSpeeds.revision : 0;
        const result = await send('deleteChannelSpeed', { id: channel.channelId }, { expectedRevision: revision });
        showSpeedMessage(result.ok ? 'proDeleted' : result.error.messageKey);
        if (result.ok) await refresh();
    }

    // ===== Listening history, export and goal (US5) =====

    let lastHistory = null;
    let historyRequest = 0;

    function historyControl() {
        return snapshot && snapshot.historyControl ? snapshot.historyControl : null;
    }

    function showHistoryMessage(key) {
        const status = document.getElementById('ta-history-status');
        if (status) status.textContent = key ? t(key) : '';
    }

    function setText(id, text) {
        const element = document.getElementById(id);
        if (element) element.textContent = text;
    }

    function formatSeconds(seconds) {
        const total = Math.max(0, Math.round(seconds));
        const hours = Math.floor(total / 3600);
        const minutes = Math.floor((total % 3600) / 60);
        return hours > 0 ? `${hours}h ${minutes}m` : `${minutes}m`;
    }

    function formatMb(mb) {
        return mb >= 1024 ? `${(mb / 1024).toFixed(2)} GB` : `${Math.round(mb)} MB`;
    }

    // Dates are local YYYY-MM-DD strings; noon avoids a DST edge shifting the day.
    function formatDate(date, withYear) {
        try {
            const options = withYear ? { year: 'numeric', month: 'short', day: 'numeric' } : { month: 'short', day: 'numeric' };
            return new Date(`${date}T12:00:00`).toLocaleDateString(document.documentElement.lang || undefined, options);
        } catch (e) { return date; }
    }

    function localToday() {
        const now = new Date();
        return new Date(now.getTime() - now.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
    }

    function presetRange(days) {
        const endDate = localToday();
        return { startDate: Core.shiftDate(endDate, -(days - 1)), endDate };
    }

    function selectedRange() {
        const start = document.getElementById('ta-history-start');
        const end = document.getElementById('ta-history-end');
        if (!start || !end) return null;
        return Core.validateDateRange({ startDate: start.value, endDate: end.value });
    }

    // A preset is only "pressed" while the date inputs still match it exactly.
    function syncPresetButtons() {
        const range = selectedRange();
        document.querySelectorAll('[data-ta-range]').forEach((button) => {
            const preset = presetRange(Number(button.dataset.taRange));
            const pressed = !!range && range.startDate === preset.startDate && range.endDate === preset.endDate;
            button.setAttribute('aria-pressed', String(pressed));
        });
    }

    function applyPreset(days) {
        const range = presetRange(days);
        document.getElementById('ta-history-start').value = range.startDate;
        document.getElementById('ta-history-end').value = range.endDate;
        loadHistory();
    }

    function fillTable(id, rows) {
        const table = document.getElementById(id);
        if (!table) return;
        const body = table.querySelector('tbody');
        body.replaceChildren();
        rows.forEach((cells) => {
            const tr = document.createElement('tr');
            cells.forEach((text) => {
                const td = document.createElement('td');
                td.textContent = text;
                tr.appendChild(td);
            });
            body.appendChild(tr);
        });
    }

    // The chart and the tables read the same query result, so they cannot
    // disagree. The chart is decorative (the tables carry the numbers) and it
    // spans every date in range, so a day without a record reads as a gap
    // rather than being silently squeezed out.
    function renderChart(data) {
        const chart = document.getElementById('ta-history-chart');
        if (!chart) return;
        chart.replaceChildren();
        const range = data.effectiveRange;
        setText('ta-history-axis-start', range ? formatDate(range.startDate) : '');
        setText('ta-history-axis-end', range && range.endDate !== range.startDate ? formatDate(range.endDate) : '');
        if (!range) return;
        // The day history is turned on can hold both a legacy (UTC) record and
        // a recorded local one; the bar shows their sum, as the table does.
        const byDate = new Map();
        data.daily.forEach((day) => {
            const existing = byDate.get(day.date);
            byDate.set(day.date, { listenedSeconds: (existing ? existing.listenedSeconds : 0) + day.listenedSeconds });
        });
        const peak = Array.from(byDate.values()).reduce((max, day) => Math.max(max, day.listenedSeconds), 0);
        for (let date = range.startDate; date && date <= range.endDate; date = Core.shiftDate(date, 1)) {
            const day = byDate.get(date);
            const bar = document.createElement('span');
            bar.className = day ? 'ta-chart-bar' : 'ta-chart-bar is-empty';
            bar.style.height = day && peak > 0 ? `${Math.max(3, Math.round((day.listenedSeconds / peak) * 100))}%` : '';
            bar.title = `${formatDate(date, true)} — ${day ? formatSeconds(day.listenedSeconds) : '–'}`;
            chart.appendChild(bar);
        }
    }

    function renderGoal(goal) {
        const status = document.getElementById('ta-goal-status');
        const meter = document.getElementById('ta-goal-meter');
        if (meter) {
            meter.hidden = !goal;
            if (goal) meter.firstElementChild.style.width = `${Math.min(100, (goal.savedMb / goal.targetSavedMb) * 100)}%`;
        }
        if (!status) return;
        if (!goal) { status.textContent = ''; return; }
        const parts = [`${t('proGoalProgress')}: ${formatMb(goal.savedMb)} / ${formatMb(goal.targetSavedMb)}`];
        if (goal.reached) parts.push(t('proGoalReached'));
        if (goal.incompleteCoverage) parts.push(t('proGoalIncomplete'));
        status.textContent = parts.join(' — ');
    }

    function renderHistory(data) {
        lastHistory = data;
        const hasRows = data.rows.length > 0;
        setText('ta-history-total-listened', formatSeconds(data.totalListenedSeconds));
        setText('ta-history-total-saved', formatMb(data.totalEstimatedSavedMb));
        setText('ta-history-active-days', String(new Set(data.daily.filter((day) => day.listenedSeconds > 0).map((day) => day.date)).size));
        const report = document.getElementById('ta-history-report');
        if (report) report.hidden = !hasRows;
        const empty = document.getElementById('ta-history-empty');
        if (empty) {
            empty.hidden = hasRows;
            empty.textContent = t(data.enabled ? 'proHistoryEmptyRange' : 'proHistoryEmptyOff');
        }
        // Newest first, and the busiest channels at the top.
        fillTable('ta-history-daily', data.daily.slice().reverse().map((day) => [
            day.dateBasis === 'legacy-utc' ? `${formatDate(day.date, true)} (UTC)` : formatDate(day.date, true),
            formatSeconds(day.listenedSeconds),
            formatMb(day.estimatedSavedMb)
        ]));
        fillTable('ta-history-channels', data.channels.slice()
            .sort((a, b) => b.listenedSeconds - a.listenedSeconds)
            .map((channel) => [
                channel.displayName || channel.channelId || t('proHistoryUnknownChannel'),
                formatSeconds(channel.listenedSeconds),
                formatMb(channel.estimatedSavedMb)
            ]));
        renderChart(data);
        const basis = document.getElementById('ta-history-basis');
        if (basis) basis.hidden = !data.daily.some((day) => day.dateBasis === 'legacy-utc');
        const gaps = document.getElementById('ta-history-gaps');
        // An absent day is stated here rather than drawn as a zero-listening row.
        if (gaps) gaps.hidden = !(hasRows && data.coverageGaps && data.coverageGaps.length);
        renderGoal(data.goal);
    }

    async function loadHistory() {
        const start = document.getElementById('ta-history-start');
        const end = document.getElementById('ta-history-end');
        if (start && end && !start.value && !end.value) {
            const range = presetRange(30);
            start.value = range.startDate;
            end.value = range.endDate;
        }
        syncPresetButtons();
        const range = selectedRange();
        if (!range) { showHistoryMessage('proErrorInvalidInput'); return null; }
        // Only the latest request may paint, so quick preset clicks cannot
        // leave an older range on screen.
        const request = ++historyRequest;
        const result = await send('queryHistory', range);
        if (request !== historyRequest) return null;
        if (!result.ok) { showHistoryMessage(result.error.messageKey); return null; }
        showHistoryMessage('');
        renderHistory(result.data);
        return result.data;
    }

    async function setHistoryEnabled(enabled) {
        const control = historyControl();
        const result = await send('setHistoryEnabled', { enabled }, { expectedRevision: control ? control.revision : 0 });
        if (!result.ok) showHistoryMessage(result.error.messageKey);
        await refresh();
        if (result.ok) await loadHistory();
    }

    // A local Blob only. No network request and no downloads permission.
    async function exportCsv() {
        const data = lastHistory || await loadHistory();
        if (!data) return;
        const csv = Core.buildCsv(data, t('proHistoryUnknownChannel'));
        const name = Core.csvFilename(data.range);
        if (!csv || !name) { showHistoryMessage('proErrorInvalidInput'); return; }
        const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
        const link = document.createElement('a');
        link.href = url;
        link.download = name;
        document.body.appendChild(link);
        link.click();
        link.remove();
        setTimeout(() => URL.revokeObjectURL(url), 10000);
        showHistoryMessage('proHistoryExported');
    }

    async function saveGoal() {
        const status = document.getElementById('ta-goal-status');
        const payload = {
            id: (snapshot && snapshot.goal && snapshot.goal.value && snapshot.goal.value.id) || `goal-${Date.now().toString(36)}`,
            targetSavedMb: Number(document.getElementById('ta-goal-target').value),
            startDate: document.getElementById('ta-goal-start').value,
            endDate: document.getElementById('ta-goal-end').value
        };
        if (!Core.validateGoal(payload) || payload.targetSavedMb <= 0) {
            if (status) status.textContent = t('proErrorInvalidInput');
            return;
        }
        const revision = snapshot && snapshot.goal ? snapshot.goal.revision : 0;
        const result = await send('saveGoal', payload, { expectedRevision: revision });
        if (!result.ok) { if (status) status.textContent = t(result.error.messageKey); return; }
        await refresh();
        await loadHistory();
    }

    function renderHistoryControls() {
        const enabled = document.getElementById('ta-history-enabled');
        const control = historyControl();
        if (enabled && control) enabled.checked = control.enabled === true;
        const goal = snapshot && snapshot.goal ? snapshot.goal.value : null;
        const goalStart = document.getElementById('ta-goal-start');
        const goalEnd = document.getElementById('ta-goal-end');
        if (goal) {
            document.getElementById('ta-goal-target').value = String(goal.targetSavedMb);
            goalStart.value = goal.startDate;
            goalEnd.value = goal.endDate;
        } else if (goalStart && goalEnd && !goalStart.value && !goalEnd.value) {
            // Suggest the current calendar month rather than two blank pickers.
            const today = localToday();
            goalStart.value = `${today.slice(0, 8)}01`;
            goalEnd.value = Core.shiftDate(`${Core.shiftDate(`${today.slice(0, 8)}28`, 4).slice(0, 8)}01`, -1);
        }
    }

    // ===== Listening queue (US6) =====

    function queueState() {
        return snapshot && snapshot.queue ? snapshot.queue : null;
    }

    function queueRevision() {
        return snapshot && snapshot.queue ? snapshot.queue.revision : 0;
    }

    // Each message appears beside the control that caused it: the card, the
    // list or the add form. Showing one clears the others, and a success
    // fades on its own while a refusal stays until the next action.
    const QUEUE_STATUS = Object.freeze({ now: 'ta-queue-now-status', list: 'ta-queue-status', add: 'ta-queue-add-status' });
    let queueMessageTimer = null;

    function showQueueMessage(key, area = 'list', transient = false) {
        clearTimeout(queueMessageTimer);
        Object.entries(QUEUE_STATUS).forEach(([name, id]) => {
            const status = document.getElementById(id);
            if (status) status.textContent = name === area && key ? t(key) : '';
        });
        if (key && transient) queueMessageTimer = setTimeout(() => showQueueMessage(null), 4000);
    }

    function queueLease() {
        return snapshot && snapshot.queueLease ? snapshot.queueLease.value : null;
    }

    function queueEntryName(entry) {
        return entry.title && entry.title.trim() ? entry.title : entry.videoId;
    }

    // Links are saved with the video id as their title until the video plays.
    function queueEntryIsBare(entry) {
        return !entry.title || entry.title === entry.videoId;
    }

    function setBlocked(control, blocked) {
        if (!control) return;
        control.dataset.taBlocked = String(blocked);
        control.disabled = blocked;
    }

    // Mirrors how the background moves through the queue, so "Up next" names
    // the entry Play or the next completion will really open. The stored
    // nextEntryId goes stale after a reorder, so order decides, except when
    // the current entry was removed and handed its place to a successor.
    function queueView(queue, lease) {
        const byId = (id) => queue.entries.findIndex((entry) => entry.entryId === id);
        const cursorIndex = byId(queue.currentEntryId);
        const resumeIndex = cursorIndex >= 0 ? cursorIndex : Math.max(byId(queue.nextEntryId), 0);
        // A cursor without an owner (after a browser restart) is only where
        // Play will start, not something that is playing.
        const currentIndex = lease ? cursorIndex : -1;
        let nextIndex = -1;
        if (!lease) nextIndex = resumeIndex;
        else if (lease.state !== 'stopped') nextIndex = cursorIndex >= 0 ? cursorIndex + 1 : resumeIndex;
        // Play on a finished queue continues past the last entry it played,
        // or starts over from the top.
        else if (cursorIndex >= 0) nextIndex = cursorIndex + 1 < queue.entries.length ? cursorIndex + 1 : 0;
        else nextIndex = Math.max(byId(queue.nextEntryId), 0);
        return {
            cursorIndex, currentIndex,
            nextEntryId: queue.entries[nextIndex] ? queue.entries[nextIndex].entryId : null,
            shownIndex: currentIndex >= 0 ? currentIndex : resumeIndex
        };
    }

    function renderQueue() {
        const list = document.getElementById('ta-queue-list');
        const queue = queueState();
        if (!list || !queue) return;
        const lease = queueLease();
        const view = queueView(queue, lease);
        const currentIndex = view.currentIndex;
        const playing = Boolean(lease && lease.state === 'active');
        const focus = queueFocusKey(list);
        const currentKey = playing ? 'proQueueCurrent' : (lease && lease.state === 'stopped' ? 'proQueueStateFinished' : 'proQueueStatePaused');
        list.replaceChildren();
        if (!queue.entries.length) {
            const empty = document.createElement('li');
            empty.className = 'ta-empty ta-queue-empty';
            const title = document.createElement('strong');
            title.textContent = t('proQueueEmpty');
            const hint = document.createElement('span');
            hint.textContent = t('proQueueEmptyHint');
            empty.append(title, hint);
            list.appendChild(empty);
        }
        queue.entries.forEach((entry, index) => {
            const item = document.createElement('li');
            item.className = 'ta-list-item ta-rule ta-queue-entry';
            item.dataset.entryId = entry.entryId;
            // Buttons are named after what the row shows, id included for links.
            const name = queueEntryIsBare(entry) ? `${t('proQueueLinkedVideo')} ${entry.videoId}` : queueEntryName(entry);
            const isCurrent = index === currentIndex;
            const isNext = entry.entryId === view.nextEntryId;
            if (isCurrent) item.dataset.current = playing ? 'playing' : 'paused';
            // Only a queue that has started has a "played" part.
            if (lease && currentIndex >= 0 && index < currentIndex) item.dataset.played = 'true';

            const lead = document.createElement('span');
            lead.className = 'ta-queue-index';
            lead.setAttribute('aria-hidden', 'true');
            if (isCurrent) {
                lead.classList.add('is-current');
                for (let bar = 0; bar < 3; bar += 1) lead.appendChild(document.createElement('i'));
            } else {
                lead.textContent = String(index + 1);
            }

            const body = document.createElement('div');
            body.className = 'ta-rule-body';
            const title = document.createElement('span');
            title.className = 'ta-rule-name';
            title.setAttribute('dir', 'auto');
            title.textContent = queueEntryIsBare(entry) ? t('proQueueLinkedVideo') : name;
            title.title = name;
            const meta = document.createElement('span');
            meta.className = 'ta-queue-meta';
            if (isCurrent || isNext) {
                const badge = document.createElement('span');
                badge.className = `ta-queue-badge${isCurrent ? ' is-current' : ''}`;
                badge.textContent = t(isCurrent ? currentKey : 'proQueueNext');
                meta.appendChild(badge);
            }
            if (queueEntryIsBare(entry)) {
                const id = document.createElement('span');
                id.className = 'ta-queue-video-id';
                id.textContent = entry.videoId;
                meta.appendChild(id);
            }
            body.appendChild(title);
            if (meta.childNodes.length) body.appendChild(meta);

            const tools = document.createElement('div');
            tools.className = 'ta-rule-tools';
            if (queue.entries.length > 1) {
                const up = rowToolButton(RULE_ICONS.up, t('proRulesMoveUp'), name, () => moveQueueEntry(entry.entryId, -1));
                const down = rowToolButton(RULE_ICONS.down, t('proRulesMoveDown'), name, () => moveQueueEntry(entry.entryId, 1));
                up.dataset.queueTool = 'up';
                down.dataset.queueTool = 'down';
                [[up, index === 0], [down, index === queue.entries.length - 1]].forEach(([button, blocked]) => {
                    button.dataset.taExec = '';
                    button.dataset.taBlocked = String(blocked);
                    button.disabled = blocked;
                });
                tools.append(up, down);
            }
            const remove = rowToolButton(RULE_ICONS.remove, t('proQueueRemove'), name, () => removeQueueEntry(entry.entryId));
            remove.classList.add('is-danger');
            remove.dataset.queueTool = 'remove';
            remove.dataset.taExec = '';
            tools.appendChild(remove);

            item.append(lead, body, tools);
            list.appendChild(item);
        });
        const count = document.getElementById('ta-queue-count');
        if (count) count.textContent = queue.entries.length ? countLabel(queue.entries.length, 'proQueueCountOne', 'proQueueCount') : '';
        const danger = document.getElementById('ta-queue-danger');
        if (danger) {
            const lostFocus = !queue.entries.length && danger.contains(document.activeElement);
            danger.hidden = !queue.entries.length;
            // Clearing hides its own button; continue where adding starts.
            if (lostFocus) document.getElementById('ta-queue-link').focus();
        }
        renderQueueNow(queue, lease, view);
        renderQueueAdd();
        restoreQueueFocus(list, focus);
    }

    // The list is rebuilt on every snapshot, including the broadcast that
    // follows the reader's own edit, so keyboard focus is carried across by
    // entry rather than by element.
    function queueFocusKey(list) {
        const active = document.activeElement;
        const row = active && list.contains(active) ? active.closest('.ta-queue-entry') : null;
        if (!row) return null;
        return { entryId: row.dataset.entryId, tool: active.dataset.queueTool, index: Array.from(list.children).indexOf(row) };
    }

    function restoreQueueFocus(list, key) {
        if (!key) return;
        const rows = Array.from(list.querySelectorAll('.ta-queue-entry'));
        // A removed entry hands focus to the row that took its place.
        const row = rows.find((candidate) => candidate.dataset.entryId === key.entryId) || rows[Math.min(key.index, rows.length - 1)];
        const target = row
            ? [row.querySelector(`[data-queue-tool="${key.tool}"]`), row.querySelector('[data-queue-tool]:not(:disabled)')].find((button) => button && !button.disabled)
            : null;
        (target || document.getElementById('ta-queue-link')).focus();
    }

    function queueTargetLabel(target) {
        if (!target || !snapshot) return null;
        const entry = (snapshot.targets || []).find((candidate) => candidate.target.tabId === target.tabId
            && candidate.target.controllerId === target.controllerId);
        const metadata = entry && entry.snapshot ? entry.snapshot.metadata : null;
        return metadata ? (metadata.title || metadata.videoId) : null;
    }

    // The card at the top answers "what is happening" and holds the controls
    // that change it, so the reader never has to scroll to pause.
    function renderQueueNow(queue, lease, view) {
        const card = document.getElementById('ta-queue-now');
        if (!card) return;
        const total = queue.entries.length;
        card.hidden = !total;
        if (!total) return;
        const stateName = !lease ? 'idle' : ({ active: 'playing', stopped: 'finished' }[lease.state] || 'paused');
        card.dataset.state = stateName;
        const shownIndex = view.shownIndex;
        const shown = queue.entries[shownIndex];

        // The video playing was removed from the queue: it finishes, and the
        // card already names what follows it.
        const removedPlaying = stateName === 'playing' && view.currentIndex < 0;
        document.getElementById('ta-queue-now-label').textContent = t(removedPlaying ? 'proQueueNext' : {
            idle: 'proQueueStateReady', playing: 'proQueueCurrent', paused: 'proQueueStatePaused', finished: 'proQueueStateFinished'
        }[stateName]);
        const position = document.getElementById('ta-queue-position');
        position.textContent = t('proQueuePosition').replace('{index}', String(shownIndex + 1)).replace('{count}', String(total));
        const title = document.getElementById('ta-queue-now-title');
        title.textContent = queueEntryIsBare(shown) ? `${t('proQueueLinkedVideo')} · ${shown.videoId}` : queueEntryName(shown);
        const progress = document.querySelector('#ta-queue-progress span');
        if (progress) progress.style.width = `${Math.round(((stateName === 'finished' ? total : shownIndex + (view.currentIndex >= 0 ? 1 : 0)) / total) * 100)}%`;

        const reasonKey = !lease ? 'proQueueNeedsResume'
            : lease.state === 'active' ? null
                : ({ unavailable: 'proQueuePausedUnavailable', manualNavigation: 'proQueuePausedManual' }[lease.pauseReason]
                    || (lease.state === 'stopped' ? 'proQueuePausedEnded' : null));
        const reason = document.getElementById('ta-queue-state');
        reason.textContent = reasonKey ? t(reasonKey) : '';
        reason.hidden = !reasonKey;

        // Play and pause share one place: only the action that applies shows.
        const target = selectedTarget();
        const resume = document.getElementById('ta-queue-resume');
        const pause = document.getElementById('ta-queue-pause');
        const toggledFocus = document.activeElement === resume || document.activeElement === pause;
        resume.hidden = stateName === 'playing';
        pause.hidden = stateName !== 'playing';
        // Play and Pause swap places; the keyboard stays on whichever shows.
        if (toggledFocus) (resume.hidden ? pause : resume).focus();
        document.getElementById('ta-queue-resume-label').textContent = t(stateName === 'paused' ? 'proQueueResumeAction' : 'proQueueResume');
        setBlocked(resume, !target);
        // Skip goes past the saved position, so there is nothing after the last.
        const atEnd = view.cursorIndex === total - 1;
        setBlocked(document.getElementById('ta-queue-skip'), !target || atEnd);

        const where = document.getElementById('ta-queue-target');
        const owner = stateName === 'playing' ? queueTargetLabel(lease.ownerTarget) : null;
        const label = owner || queueTargetLabel(target);
        where.dataset.empty = String(!label);
        where.textContent = label ? `${t('proQueuePlaysIn')}: ${label}` : t('proQueueNoPlayer');
    }

    function renderQueueAdd() {
        const video = currentVideo();
        const button = document.getElementById('ta-queue-add-current');
        const title = document.getElementById('ta-queue-current-title');
        if (!button || !title) return;
        const queued = Boolean(video && isQueued(video.videoId));
        title.textContent = video ? (queued ? `${t('proQueueAlreadyIn')} · ${video.title}` : video.title) : t('proQueueNoVideo');
        title.dataset.empty = String(!video || queued);
        setBlocked(button, !video || queued);
        const input = document.getElementById('ta-queue-link');
        if (input) input.placeholder = t('proQueueLinkPlaceholder');
    }

    // A video is queued once; moving it is how it plays again sooner.
    function isQueued(videoId) {
        const queue = queueState();
        return Boolean(queue && queue.entries.some((entry) => entry.videoId === videoId));
    }

    const QUEUE_DONE_KEYS = Object.freeze({ queueAdd: 'proQueueAdded', queueRemove: 'proQueueRemoved' });

    // One queue change at a time: a second click sent before the first is
    // acknowledged would carry a stale revision and report a false failure.
    let queueBusy = false;

    async function queueTask(work) {
        if (queueBusy) return false;
        queueBusy = true;
        const panel = document.getElementById('ta-queue-panel');
        if (panel) panel.setAttribute('aria-busy', 'true');
        try {
            return await work();
        } finally {
            queueBusy = false;
            if (panel) panel.removeAttribute('aria-busy');
        }
    }

    function commitQueue(operation, payload, options = {}) {
        return queueTask(() => sendQueueChange(operation, payload, options));
    }

    async function sendQueueChange(operation, payload, options = {}) {
        const result = await send(operation, payload, Object.assign({ expectedRevision: queueRevision() }, options));
        // Only an acknowledged save is shown; a refused edit leaves the list as
        // the background last confirmed it.
        showQueueMessage(result.ok ? (QUEUE_DONE_KEYS[operation] || 'proSaved') : result.error.messageKey,
            operation === 'queueAdd' ? 'add' : 'list', result.ok);
        // A stale revision means another window changed the queue: show it.
        if (result.ok || result.error.code === 'STALE_REVISION') await refresh();
        return result.ok;
    }

    const TITLE_LOOKUP_MS = 4000;
    const TITLE_LOOKUP_MAX_BYTES = 16384;

    // The title of a pasted link, from YouTube's public oEmbed endpoint. Only
    // the video's own URL is sent: no cookies, no referrer, no redirects. A
    // private or removed video, a timeout or being offline all return null,
    // and the link is then saved under its video id as before.
    async function lookupVideoTitle(url) {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), TITLE_LOOKUP_MS);
        try {
            const response = await fetch(`https://www.youtube.com/oembed?format=json&url=${encodeURIComponent(url)}`, {
                credentials: 'omit', redirect: 'error', referrerPolicy: 'no-referrer', cache: 'no-store', signal: controller.signal
            });
            if (!response.ok) return null;
            const text = await response.text();
            if (text.length > TITLE_LOOKUP_MAX_BYTES) return null;
            const data = JSON.parse(text);
            const title = Core.isPlainObject(data) && typeof data.title === 'string' ? data.title.trim().slice(0, 512) : '';
            return title || null;
        } catch (e) {
            return null;
        } finally {
            clearTimeout(timer);
        }
    }

    // Accepts a full link, one without a scheme ("youtu.be/…"), an http link,
    // or a bare 11-character video id. The saved link is always the canonical
    // https one.
    function parseQueueLink(text) {
        if (/^[A-Za-z0-9_-]{11}$/.test(text)) return Core.parseVideoLink(`https://www.youtube.com/watch?v=${text}`);
        return Core.parseVideoLink(/^[a-z][a-z0-9+.-]*:/i.test(text) ? text.replace(/^http:/i, 'https:') : `https://${text}`);
    }

    function currentVideo() {
        const entry = liveEntry();
        const metadata = entry && entry.snapshot ? entry.snapshot.metadata : null;
        if (!metadata || !metadata.videoId) return null;
        return { videoId: metadata.videoId, title: metadata.title || metadata.videoId };
    }

    async function addCurrentVideo() {
        const video = currentVideo();
        if (!video) { showQueueMessage('proQueueNoVideo', 'add'); return; }
        if (isQueued(video.videoId)) { showQueueMessage('proQueueDuplicate', 'add'); return; }
        await commitQueue('queueAdd', video);
    }

    async function addQueueLink(event) {
        event.preventDefault();
        const input = document.getElementById('ta-queue-link');
        const text = input.value.trim();
        if (!text) { showQueueMessage(null); input.focus(); return; }
        const parsed = parseQueueLink(text);
        // A rejected link is explained without touching the saved queue.
        input.setAttribute('aria-invalid', String(!parsed));
        if (!parsed) { showQueueMessage('proQueueBadLink', 'add'); return; }
        if (isQueued(parsed.videoId)) { showQueueMessage('proQueueDuplicate', 'add'); return; }
        const submit = document.querySelector('#ta-queue-form button[type="submit"]');
        const added = await queueTask(async () => {
            if (submit) submit.disabled = true;
            showQueueMessage('proQueueLookingUp', 'add');
            try {
                const title = await lookupVideoTitle(parsed.url);
                return await sendQueueChange('queueAdd', { url: parsed.url, title: title || parsed.videoId });
            } finally {
                if (submit) submit.disabled = false;
            }
        });
        if (added) input.value = '';
    }

    function moveQueueEntry(entryId, direction) {
        const queue = queueState();
        if (!queue) return Promise.resolve(false);
        const entryIds = queue.entries.map((entry) => entry.entryId);
        const index = entryIds.indexOf(entryId);
        const next = index + direction;
        if (index < 0 || next < 0 || next >= entryIds.length) return Promise.resolve(false);
        entryIds.splice(next, 0, entryIds.splice(index, 1)[0]);
        return commitQueue('queueReorder', { entryIds });
    }

    function removeQueueEntry(entryId) {
        return commitQueue('queueRemove', { id: entryId });
    }

    function queueLeaseAction(operation) {
        return queueTask(async () => {
            const target = selectedTarget();
            if (!target) { showQueueMessage('proErrorStaleTarget', 'now'); return false; }
            const lease = snapshot && snapshot.queueLease ? snapshot.queueLease.revision : 0;
            const result = await send(operation, {}, { target, expectedRevision: lease });
            // The card already shows the new state; only a refusal needs words.
            showQueueMessage(result.ok ? null : result.error.messageKey, 'now');
            if (result.ok || result.error.code === 'STALE_REVISION') await refresh();
            return result.ok;
        });
    }

    // ===== Timestamp bookmarks (feature 006) =====
    // Bookmarks are created on the YouTube timeline only. The popup explains
    // how, shows the shortcut, and browses what exists grouped by video; the
    // notes manager page does the editing, exporting and bulk deletion.

    const expandedVideos = new Set();

    function bookmarkState() {
        return snapshot && snapshot.bookmarks ? snapshot.bookmarks : null;
    }

    function bookmarkItems() {
        const state = bookmarkState();
        const valid = Core.validateBookmarkCollection({ items: state && Array.isArray(state.items) ? state.items : [] });
        return valid ? valid.items : [];
    }

    function showBookmarkMessage(key) {
        const status = document.getElementById('ta-bookmark-status');
        if (status) status.textContent = key ? t(key) : '';
    }

    function countLabel(count, oneKey, manyKey) {
        return t(count === 1 ? oneKey : manyKey).replace('{count}', String(count));
    }

    function videoInitial(title) {
        const first = Array.from(String(title || '').trim())[0];
        return first ? first.toLocaleUpperCase() : '▶';
    }

    function renderBookmarks() {
        const list = document.getElementById('ta-bookmark-list');
        if (!list) return;
        const all = bookmarkItems();
        const search = document.getElementById('ta-bookmark-search');
        const query = search ? search.value : '';
        const groups = Core.groupBookmarksByVideo(Core.filterBookmarks(all, query));

        const count = document.getElementById('ta-bookmark-count');
        if (count) {
            const videos = new Set(all.map((item) => item.videoId)).size;
            count.textContent = all.length
                ? `${countLabel(videos, 'proBookmarksVideoCountOne', 'proBookmarksVideoCount')} · ${countLabel(all.length, 'proBookmarksCountOne', 'proBookmarksCount')}`
                : '';
        }

        list.replaceChildren();
        if (!groups.length) {
            const empty = document.createElement('li');
            empty.className = 'ta-empty';
            empty.textContent = t(all.length ? 'proBookmarksEmpty' : 'proBookmarksNone');
            list.appendChild(empty);
            return;
        }
        // A search opens every matching video so the matching moments show.
        const searching = query.trim().length > 0;
        groups.forEach((group) => {
            const open = searching || expandedVideos.has(group.videoId);
            const row = document.createElement('li');
            row.className = open ? 'ta-bm-video is-open' : 'ta-bm-video';

            const toggle = document.createElement('button');
            toggle.type = 'button';
            toggle.className = 'ta-bm-video-toggle';
            toggle.setAttribute('aria-expanded', String(open));
            const tile = document.createElement('span');
            tile.className = 'ta-bm-tile';
            tile.setAttribute('aria-hidden', 'true');
            tile.textContent = videoInitial(group.title);
            const text = document.createElement('span');
            text.className = 'ta-bm-video-text';
            const title = document.createElement('span');
            title.className = 'ta-bm-video-title';
            title.setAttribute('dir', 'auto');
            title.textContent = group.title;
            const meta = document.createElement('span');
            meta.className = 'ta-bm-video-meta';
            meta.setAttribute('dir', 'auto');
            meta.textContent = group.channelName || group.videoId;
            text.append(title, meta);
            const badge = document.createElement('span');
            badge.className = 'ta-bm-badge';
            badge.textContent = String(group.items.length);
            badge.setAttribute('aria-label', countLabel(group.items.length, 'proBookmarksCountOne', 'proBookmarksCount'));
            toggle.append(tile, text, badge);
            toggle.addEventListener('click', () => {
                if (expandedVideos.has(group.videoId)) expandedVideos.delete(group.videoId);
                else expandedVideos.add(group.videoId);
                renderBookmarks();
            });
            row.appendChild(toggle);

            if (open) {
                const moments = document.createElement('ol');
                moments.className = 'ta-bm-moments';
                group.items.forEach((item) => {
                    const li = document.createElement('li');
                    const moment = document.createElement('button');
                    moment.type = 'button';
                    moment.className = 'ta-bm-moment';
                    const stamp = Core.bookmarkTimestampLabel(item.timestampSec);
                    moment.setAttribute('aria-label', `${t('proBookmarksOpen')}: ${group.title}, ${stamp}`);
                    const time = document.createElement('span');
                    time.className = 'ta-bm-time';
                    time.textContent = stamp;
                    const note = document.createElement('span');
                    note.className = item.note.trim() ? 'ta-bm-note' : 'ta-bm-note is-empty';
                    note.setAttribute('dir', 'auto');
                    note.textContent = item.note.trim() || t('proBookmarkPageNoNote');
                    moment.append(time, note);
                    moment.addEventListener('click', () => openBookmark(item.id));
                    li.appendChild(moment);
                    moments.appendChild(li);
                });
                const manage = document.createElement('button');
                manage.type = 'button';
                manage.className = 'ta-bm-manage-video';
                manage.textContent = t('proBookmarksManageVideo');
                manage.addEventListener('click', () => openBookmarkManager(group.videoId));
                row.append(moments, manage);
            }
            list.appendChild(row);
        });
    }

    // Opening seeks a tab already playing that video; otherwise a new tab.
    async function openBookmark(id) {
        const item = bookmarkItems().find((entry) => entry.id === id);
        const live = item && snapshot && (snapshot.targets || []).find((entry) =>
            entry.snapshot && entry.snapshot.metadata && entry.snapshot.metadata.videoId === item.videoId);
        const result = await send('bookmarkOpen', { id }, live ? { target: live.target } : {});
        if (!result.ok) showBookmarkMessage(result.error.messageKey);
    }

    function openBookmarkManager(videoId) {
        const hash = videoId && /^[A-Za-z0-9_-]{11}$/.test(videoId) ? `#v=${videoId}` : '';
        const url = chrome.runtime.getURL(`pages/bookmarks.html${hash}`);
        try {
            chrome.tabs.create({ url }, () => { void chrome.runtime.lastError; global.close(); });
        } catch (e) {
            global.open(url, '_blank');
        }
    }

    function openPanel(panel, source) {
        if (!panel) return;
        closePanel(false);
        opener = source || document.activeElement;
        activePanel = panel;
        if (global.TuneAudioPanels) { global.TuneAudioPanels.open(panel, opener); return; }
        panel.hidden = false;
        panel.classList.add('open');
        const focusable = panel.querySelector('button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])');
        if (focusable) focusable.focus();
    }

    function closePanel(restore = true) {
        if (!activePanel) return;
        if (global.TuneAudioPanels) {
            global.TuneAudioPanels.close(activePanel, restore);
            activePanel = null;
            opener = null;
            return;
        }
        activePanel.classList.remove('open');
        activePanel.hidden = true;
        activePanel = null;
        if (restore && opener && document.contains(opener)) opener.focus();
        opener = null;
    }

    function activateEntry(button) {
        const panel = document.getElementById(button.dataset.taPanel);
        if (panel) renderPanelAccess(panel);
        openPanel(panel, button);
        if (panel && panel.id === 'ta-history-panel') loadHistory();
    }

    const DELETE_CONFIRM_MS = 4000;
    const deleteTimers = new WeakMap();

    function armDeletion(button) {
        button.dataset.taArmed = 'true';
        button.textContent = t('proNotesConfirm');
        deleteTimers.set(button, setTimeout(() => disarmDeletion(button), DELETE_CONFIRM_MS));
    }

    function disarmDeletion(button) {
        clearTimeout(deleteTimers.get(button));
        if (button.dataset.taArmed !== 'true') return;
        delete button.dataset.taArmed;
        button.textContent = t(button.dataset.taI18n);
    }

    async function runDeletion(button) {
        const scope = button.dataset.taDelete;
        const revision = snapshot && snapshot[scope] ? snapshot[scope].revision : 0;
        const payload = button.dataset.taDeleteId ? { id: button.dataset.taDeleteId } : {};
        const result = await send(button.dataset.taDeleteOp, payload, { expectedRevision: revision });
        const status = button.dataset.taDeleteStatus
            ? document.getElementById(button.dataset.taDeleteStatus)
            : button.closest('.ta-panel') && button.closest('.ta-panel').querySelector('[role="status"]');
        if (status) status.textContent = result.ok ? t('proDeleted') : t(result.error.messageKey);
        if (!result.ok) return;
        await refresh();
        if (button.closest('#ta-history-panel')) {
            if (scope === 'goal') ['ta-goal-target', 'ta-goal-start', 'ta-goal-end'].forEach((id) => { document.getElementById(id).value = ''; });
            renderHistoryControls();
            await loadHistory();
            if (status) status.textContent = t('proDeleted');
        }
    }

    // The note shortcut is a browser command the reader can remap (or that the
    // browser may have left unassigned on a conflict), so show whatever is
    // actually assigned rather than the suggested default.
    function renderBookmarkShortcut() {
        const set = document.getElementById('ta-bookmark-shortcut-set');
        const unset = document.getElementById('ta-bookmark-shortcut-unset');
        const keys = document.getElementById('ta-bookmark-shortcut-keys');
        if (!set || !unset || !keys || !global.chrome || !chrome.commands || typeof chrome.commands.getAll !== 'function') return;
        try {
            chrome.commands.getAll((commands) => {
                void chrome.runtime.lastError;
                const command = Array.isArray(commands) && commands.find((entry) => entry.name === 'add-bookmark-note');
                keys.textContent = command && command.shortcut ? command.shortcut : '';
                set.hidden = !keys.textContent;
                unset.hidden = !set.hidden;
            });
        } catch (e) { /* hint only */ }
    }

    // Local display preference, read by the timeline script on each page.
    const BOOKMARKS_WITHOUT_AUDIO_KEY = 'bookmarksWithoutAudioMode';

    function initBookmarkAvailability() {
        const toggle = document.getElementById('ta-bookmark-without-audio');
        if (!toggle || !global.chrome || !chrome.storage || !chrome.storage.sync) return;
        try {
            chrome.storage.sync.get([BOOKMARKS_WITHOUT_AUDIO_KEY], (result) => {
                void chrome.runtime.lastError;
                toggle.checked = !result || result[BOOKMARKS_WITHOUT_AUDIO_KEY] !== false;
            });
        } catch (e) { /* keep the default */ }
        toggle.addEventListener('change', () => {
            try { chrome.storage.sync.set({ [BOOKMARKS_WITHOUT_AUDIO_KEY]: toggle.checked }); } catch (e) { /* context gone */ }
        });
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

    function initDom() {
        if (domInitialized) return;
        domInitialized = true;
        renderBookmarkShortcut();
        initBookmarkAvailability();
        document.querySelectorAll('[data-ta-capability]').forEach((button) => {
            button.addEventListener('click', () => activateEntry(button));
        });
        document.querySelectorAll('[data-ta-close]').forEach((button) => {
            button.addEventListener('click', () => closePanel(true));
        });
        const toolsBannerBtn = document.getElementById('ta-banner-btn');
        if (toolsBannerBtn) {
            const openToolsHub = () => {
                const panel = document.getElementById('ta-hub-panel');
                if (panel) openPanel(panel, toolsBannerBtn);
            };
            toolsBannerBtn.addEventListener('click', openToolsHub);
            toolsBannerBtn.addEventListener('keydown', (e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    openToolsHub();
                }
            });
        }
        const toolsRailMoreBtn = document.querySelector('[data-ta-open-hub]');
        if (toolsRailMoreBtn) {
            toolsRailMoreBtn.addEventListener('click', () => {
                const panel = document.getElementById('ta-hub-panel');
                if (panel) openPanel(panel, toolsRailMoreBtn);
            });
        }
        document.querySelectorAll('[data-ta-delete]').forEach((button) => {
            button.addEventListener('click', () => {
                // An opted-in deletion asks for a second click before anything
                // is lost, the same way the notes manager does.
                if (button.hasAttribute('data-ta-confirm') && button.dataset.taArmed !== 'true') {
                    armDeletion(button);
                    return;
                }
                disarmDeletion(button);
                runDeletion(button);
            });
            if (button.hasAttribute('data-ta-confirm')) button.addEventListener('blur', () => disarmDeletion(button));
        });
        document.addEventListener('keydown', (event) => {
            if (!global.TuneAudioPanels && event.key === 'Escape' && activePanel) closePanel(true);
        });
        const timerForm = document.getElementById('ta-timer-form');
        if (timerForm) timerForm.addEventListener('submit', submitTimer);
        const timerCancel = document.getElementById('ta-timer-cancel');
        if (timerCancel) timerCancel.addEventListener('click', cancelTimer);
        const queueForm = document.getElementById('ta-queue-form');
        if (queueForm) queueForm.addEventListener('submit', addQueueLink);
        const queueLink = document.getElementById('ta-queue-link');
        if (queueLink) {
            queueLink.setAttribute('aria-describedby', 'ta-queue-add-status');
            queueLink.addEventListener('input', () => queueLink.removeAttribute('aria-invalid'));
        }
        const queueAddCurrent = document.getElementById('ta-queue-add-current');
        if (queueAddCurrent) queueAddCurrent.addEventListener('click', addCurrentVideo);
        [['ta-queue-resume', 'queueResume'], ['ta-queue-skip', 'queueSkip'], ['ta-queue-pause', 'queuePause']]
            .forEach(([id, operation]) => {
                const button = document.getElementById(id);
                if (button) button.addEventListener('click', () => queueLeaseAction(operation));
            });
        const bookmarkSearch = document.getElementById('ta-bookmark-search');
        if (bookmarkSearch) bookmarkSearch.addEventListener('input', renderBookmarks);
        const bookmarkShortcut = document.getElementById('ta-bookmark-shortcut-edit');
        if (bookmarkShortcut) bookmarkShortcut.addEventListener('click', openShortcutSettings);
        const bookmarkManager = document.getElementById('ta-bookmark-manager');
        if (bookmarkManager) bookmarkManager.addEventListener('click', () => openBookmarkManager(null));
        const historyEnabled = document.getElementById('ta-history-enabled');
        if (historyEnabled) historyEnabled.addEventListener('change', () => setHistoryEnabled(historyEnabled.checked));
        ['ta-history-start', 'ta-history-end'].forEach((id) => {
            const input = document.getElementById(id);
            if (input) input.addEventListener('change', loadHistory);
        });
        document.querySelectorAll('[data-ta-range]').forEach((button) => {
            button.addEventListener('click', () => applyPreset(Number(button.dataset.taRange)));
        });
        const historyExport = document.getElementById('ta-history-export');
        if (historyExport) historyExport.addEventListener('click', exportCsv);
        const goalSave = document.getElementById('ta-goal-save');
        if (goalSave) goalSave.addEventListener('click', saveGoal);
        ensureAudioBands();
        const audioSave = document.getElementById('ta-audio-save');
        if (audioSave) audioSave.addEventListener('click', saveAudioProfile);
        const liveAudioStyleSave = document.getElementById('ta-live-audio-style-save');
        if (liveAudioStyleSave) liveAudioStyleSave.addEventListener('click', saveLiveAudioStyle);
        const audioPreset = document.getElementById('ta-audio-preset');
        if (audioPreset) audioPreset.addEventListener('change', () => {
            selectAudioPreset(audioPreset.value);
            scheduleAudioProfileSave({ immediate: true });
        });
        document.querySelectorAll('.ta-audio-form input[type="checkbox"]').forEach((input) => input.addEventListener('change', () => {
            updateAudioControlState();
            scheduleAudioProfileSave({ immediate: true });
        }));
        document.querySelectorAll('.ta-audio-form input[type="range"]').forEach((input) => input.addEventListener('input', () => {
            setAudioRangeOutput(input);
            if (input.dataset.audioBand !== undefined) document.getElementById('ta-audio-preset').value = 'custom';
            scheduleAudioProfileSave({ immediate: false });
        }));
        const rulesForm = document.getElementById('ta-rules-form');
        if (rulesForm) rulesForm.addEventListener('submit', submitRule);
        const ruleKind = document.getElementById('ta-rule-kind');
        if (ruleKind) ruleKind.addEventListener('change', () => { ruleDraftName = null; renderRuleForm(); });
        const ruleUse = document.getElementById('ta-rule-use-current');
        if (ruleUse) ruleUse.addEventListener('click', useCurrentForRule);
        const speedSave = document.getElementById('ta-speed-save');
        if (speedSave) speedSave.addEventListener('click', saveChannelSpeed);
        const speedClear = document.getElementById('ta-speed-clear');
        if (speedClear) speedClear.addEventListener('click', clearChannelSpeed);
        const timerTarget = document.getElementById('ta-timer-target');
        if (timerTarget) timerTarget.addEventListener('change', () => { renderTimer(); renderRules(); renderQueue(); });
        const timerMode = document.getElementById('ta-timer-mode');
        if (timerMode) timerMode.addEventListener('change', () => {
            const row = document.getElementById('ta-timer-minutes-row');
            if (row) row.hidden = timerMode.value !== 'duration';
        });
        // Before the first snapshot, so the hub is never briefly visible in a
        // build that ships no capability.
        renderHubVisibility();
        // Opening the popup asks every YouTube tab to report, and each new one
        // is announced. Coalesce a burst into one snapshot read and one render.
        let refreshTimer = null;
        chrome.runtime.onMessage.addListener((message) => {
            if (!message) return;
            if (message.action === 'taAudioStatusChanged' && message.status) {
                renderAudioEngineStatus(message.status);
                return;
            }
            if (!Core.matchesAction(message.action, 'listeningStateChanged')) return;
            clearTimeout(refreshTimer);
            refreshTimer = setTimeout(refresh, 80);
        });
        refresh();
        requestPlayerSnapshots();
        consumePendingPopupPanel();
    }

    function consumePendingPopupPanel() {
        if (!global.chrome || !chrome.runtime || typeof chrome.runtime.sendMessage !== 'function') return;
        try {
            chrome.runtime.sendMessage({ action: 'taConsumePendingPopupPanel' }, (res) => {
                if (chrome.runtime.lastError || !res || !res.ok || !res.panelId) return;
                const panel = document.getElementById(res.panelId);
                if (!panel) return;
                const trigger = document.querySelector(`.ta-rail-action[data-ta-panel="${res.panelId}"]`)
                    || document.querySelector(`.ta-entry[data-ta-panel="${res.panelId}"]`);
                renderPanelAccess(panel);
                openPanel(panel, trigger);
                if (res.panelId === 'ta-audio-panel') pollAudioEngineStatus();
                else if (res.panelId === 'ta-history-panel') loadHistory();
            });
        } catch (e) { /* ignore */ }
    }

    // The background keeps its list of players in memory, which is empty after
    // the service worker sleeps, and a player only reports on its own events.
    // Ask every open YouTube player to report now; each new one is announced
    // back with taListeningStateChanged, which refreshes this popup.
    function requestPlayerSnapshots() {
        if (!global.chrome || !chrome.tabs || typeof chrome.tabs.query !== 'function') return;
        try {
            chrome.tabs.query({ url: ['https://www.youtube.com/*', 'https://music.youtube.com/*'] }, (tabs) => {
                if (chrome.runtime.lastError || !Array.isArray(tabs)) return;
                tabs.forEach((tab) => {
                    if (!tab || !Number.isSafeInteger(tab.id)) return;
                    chrome.tabs.sendMessage(tab.id, { action: Core.ACTIONS.listeningStateChanged, scope: 'popupOpened' }, () => {
                        void chrome.runtime.lastError;
                    });
                });
            });
        } catch (e) { /* the popup still shows what the background already knows */ }
    }

    global.TuneAudioPopup = Object.freeze({
        ready: true, send, refresh, getSnapshot: () => Core.clone(snapshot),
        capability, renderHubVisibility,
        openPanel, closePanel, setLocale, t, renderPanelAccess, runDeletion,
        renderRules, moveRule, setRuleEnabled, saveChannelSpeed, clearChannelSpeed,
        renderAudioProfile, saveAudioProfile, scheduleAudioProfileSave,
        pollAudioEngineStatus, renderAudioEngineStatus,
        getLatestAudioEngineStatus: () => latestAudioEngineStatus,
        renderLiveAudioStyle, saveLiveAudioStyle,
        loadHistory, exportCsv, saveGoal, setHistoryEnabled,
        renderQueue, addCurrentVideo, addQueueLink, moveQueueEntry, removeQueueEntry, queueLeaseAction,
        renderBookmarks, openBookmark, openBookmarkManager,
        pendingCount: () => pending.size
    });

    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', initDom, { once: true });
    else initDom();
})(globalThis);
