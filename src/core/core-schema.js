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

// Shared contracts, validators, and reducers for TuneAudio listening features.
(function initTuneAudioCore(global) {
    'use strict';

    if (global.TuneAudioCore) return;

    const VERSION = 1;
    const NAMESPACE = 'TUNEAUDIO_V1';
    const LEGACY_NAMESPACE = 'YAM_PRO_V1';
    const ACTIONS = Object.freeze({
        listening: 'taListening',
        listeningStateChanged: 'taListeningStateChanged',
        timerState: 'taTimerState',
        queueState: 'taQueueState',
        queuePause: 'taQueuePause',
        bookmarksChanged: 'taBookmarksChanged',
        bookmarkAddAtCurrent: 'taBookmarkAddAtCurrent'
    });
    const LEGACY_ACTIONS = Object.freeze({
        listening: 'proListening',
        listeningStateChanged: 'proListeningStateChanged',
        timerState: 'proTimerState',
        queueState: 'proQueueState',
        queuePause: 'proQueuePause',
        bookmarksChanged: 'proBookmarksChanged',
        bookmarkAddAtCurrent: 'proBookmarkAddAtCurrent'
    });

    function isBridgeNamespace(value) {
        return value === NAMESPACE || value === LEGACY_NAMESPACE;
    }

    function matchesAction(action, key) {
        if (typeof action !== 'string') return false;
        return action === ACTIONS[key] || action === LEGACY_ACTIONS[key];
    }
    const MAX_STRING = 512;
    const MAX_RULES = 500;
    const MAX_QUEUE_ENTRIES = 2000;
    const MAX_BOOKMARKS = 2000;
    const MAX_BOOKMARK_NOTE = 2000;
    const MAX_BOOKMARK_SECONDS = 86400;
    const CAPABILITIES = Object.freeze([
        'audioEnhancement', 'liveAudioStyle', 'sleepTimer', 'smartRules',
        'advancedStats', 'listeningQueue', 'timestampBookmarks'
    ]);
    const ERRORS = Object.freeze([
        'INVALID_INPUT', 'STALE_REVISION',
        'STALE_TARGET', 'SAVE_FAILED', 'CONTEXT_GONE'
    ]);
    const ERROR_MESSAGE_KEYS = Object.freeze({
        INVALID_INPUT: 'proErrorInvalidInput',
        STALE_REVISION: 'proErrorStaleRevision',
        STALE_TARGET: 'proErrorStaleTarget',
        SAVE_FAILED: 'proErrorSaveFailed',
        CONTEXT_GONE: 'proErrorContextGone'
    });
    const OPERATIONS = Object.freeze({
        getSnapshot: { role: 'popup', read: true },
        saveAudioProfile: { role: 'popup', capability: 'audioEnhancement', validator: 'audioProfile' },
        deleteAudioProfile: { role: 'popup', deletion: true },
        saveLiveAudioStyle: { role: 'popup', capability: 'liveAudioStyle', validator: 'liveAudioStyle' },
        deleteLiveAudioStyle: { role: 'popup', deletion: true },
        setTimer: { role: 'popup', capability: 'sleepTimer', validator: 'timer' },
        cancelTimer: { role: 'popup', deletion: true },
        saveRules: { role: 'popup', capability: 'smartRules', validator: 'rules' },
        deleteRule: { role: 'popup', deletion: true, validator: 'id' },
        setChannelSpeed: { role: 'popup', capability: 'smartRules', validator: 'channelSpeed' },
        deleteChannelSpeed: { role: 'popup', deletion: true, validator: 'id' },
        setHistoryEnabled: { role: 'popup', capability: 'advancedStats', validator: 'historyEnabled' },
        queryHistory: { role: 'popup', read: true, validator: 'dateRange' },
        clearHistory: { role: 'popup', deletion: true },
        saveGoal: { role: 'popup', capability: 'advancedStats', validator: 'goal' },
        deleteGoal: { role: 'popup', deletion: true },
        queueAdd: { role: 'popup', capability: 'listeningQueue', validator: 'queueAdd' },
        queueReorder: { role: 'popup', capability: 'listeningQueue', validator: 'queueReorder' },
        queueRemove: { role: 'popup', capability: 'listeningQueue', validator: 'id' },
        queueClear: { role: 'popup', deletion: true },
        queueResume: { role: 'popup', capability: 'listeningQueue', validator: 'empty' },
        queueSkip: { role: 'popup', capability: 'listeningQueue', validator: 'empty' },
        queuePause: { role: 'popup', capability: 'listeningQueue', validator: 'empty' },
        // Bookmarks are created only from the YouTube timeline (page operations
        // below). Extension pages - the popup and the notes manager - browse,
        // edit, open, export and delete them.
        bookmarkAdd: { role: 'popup', capability: 'timestampBookmarks', validator: 'bookmarkAdd' },
        bookmarkEdit: { role: 'popup', capability: 'timestampBookmarks', validator: 'bookmarkEdit' },
        bookmarkDelete: { role: 'popup', deletion: true, validator: 'id' },
        bookmarkDeleteVideo: { role: 'popup', deletion: true, validator: 'videoId' },
        bookmarkClear: { role: 'popup', deletion: true, validator: 'empty' },
        bookmarkOpen: { role: 'popup', read: true, validator: 'id' },
        // The same collection, reached from the timeline on the YouTube page.
        pageBookmarkList: { role: 'content', read: true, validator: 'pageBookmarkList' },
        pageBookmarkAdd: { role: 'content', capability: 'timestampBookmarks', validator: 'pageBookmarkAdd' },
        pageBookmarkEdit: { role: 'content', capability: 'timestampBookmarks', validator: 'pageBookmarkEdit' },
        pageBookmarkDelete: { role: 'content', deletion: true, validator: 'pageBookmarkDelete' },
        queueCompletion: { role: 'content', validator: 'queueCompletion' },
        playerSnapshot: { role: 'content', read: true, validator: 'playerSnapshot' },
        playerBoundary: { role: 'content', read: true, validator: 'playerBoundary' },
        usageSegment: { role: 'content', read: true, validator: 'usageSegment' }
    });

    const PRESETS = Object.freeze(['neutral', 'Rock', 'Pop', 'Jazz', 'Classical', 'Speech', 'custom']);
    const BAND_FREQUENCIES = Object.freeze([31.25, 62.5, 125, 250, 500, 1000, 2000, 4000, 8000, 16000]);
    const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
    const ID = /^[A-Za-z0-9_-]{1,128}$/;
    const VIDEO_ID = /^[A-Za-z0-9_-]{11}$/;

    function own(obj, key) {
        return Object.prototype.hasOwnProperty.call(obj, key);
    }

    function isPlainObject(value) {
        if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
        const proto = Object.getPrototypeOf(value);
        return proto === Object.prototype || proto === null;
    }

    function hasExactKeys(value, allowed, required) {
        if (!isPlainObject(value)) return false;
        const allowedSet = new Set(allowed);
        if (Object.keys(value).some((key) => !allowedSet.has(key))) return false;
        return required.every((key) => own(value, key));
    }

    function boundedString(value, max = MAX_STRING, allowEmpty = false) {
        return typeof value === 'string' && value.length <= max && (allowEmpty || value.trim().length > 0);
    }

    function finiteBetween(value, min, max) {
        return typeof value === 'number' && Number.isFinite(value) && value >= min && value <= max;
    }

    function clone(value) {
        return value === undefined ? undefined : JSON.parse(JSON.stringify(value));
    }

    function error(code, revision, data) {
        const result = { ok: false, error: { code, messageKey: ERROR_MESSAGE_KEYS[code] } };
        if (Number.isSafeInteger(revision) && revision >= 0) result.revision = revision;
        if (data !== undefined) result.data = data;
        return result;
    }

    function response(requestId, result) {
        return Object.assign({ requestId }, result);
    }

    function validateTarget(target) {
        if (!hasExactKeys(target,
            ['tabId', 'frameId', 'documentId', 'controllerId', 'videoGeneration'],
            ['tabId', 'frameId', 'controllerId', 'videoGeneration'])) return null;
        if (!Number.isSafeInteger(target.tabId) || target.tabId < 0) return null;
        if (!Number.isSafeInteger(target.frameId) || target.frameId < 0) return null;
        if (own(target, 'documentId') && !boundedString(target.documentId, 256)) return null;
        if (!boundedString(target.controllerId, 128)) return null;
        if (!Number.isSafeInteger(target.videoGeneration) || target.videoGeneration < 0) return null;
        return clone(target);
    }

    function validateEnvelope(value) {
        const keys = ['action', 'version', 'requestId', 'operation', 'expectedRevision', 'target', 'payload'];
        if (!hasExactKeys(value, keys, ['action', 'version', 'requestId', 'operation', 'payload'])) {
            return { ok: false, code: 'INVALID_INPUT' };
        }
        if (!matchesAction(value.action, 'listening') || value.version !== VERSION) return { ok: false, code: 'INVALID_INPUT' };
        if (!boundedString(value.requestId, 128) || !own(OPERATIONS, value.operation)) return { ok: false, code: 'INVALID_INPUT' };
        if (own(value, 'expectedRevision') && (!Number.isSafeInteger(value.expectedRevision) || value.expectedRevision < 0)) {
            return { ok: false, code: 'INVALID_INPUT' };
        }
        if (own(value, 'target') && value.target !== null && !validateTarget(value.target)) return { ok: false, code: 'INVALID_INPUT' };
        if (!isPlainObject(value.payload)) return { ok: false, code: 'INVALID_INPUT' };
        return { ok: true, value: clone(value), operation: OPERATIONS[value.operation] };
    }

    function defaultEnvelope(data) {
        return Object.assign({ schemaVersion: VERSION, revision: 0, savedAt: null }, clone(data));
    }

    function validateStoredEnvelope(value) {
        if (!isPlainObject(value)) return { state: 'corrupt', original: clone(value) };
        if (!Number.isSafeInteger(value.schemaVersion) || value.schemaVersion < 1) return { state: 'corrupt', original: clone(value) };
        if (value.schemaVersion > VERSION) return { state: 'future', original: clone(value) };
        if (!Number.isSafeInteger(value.revision) || value.revision < 0) return { state: 'corrupt', original: clone(value) };
        if (value.savedAt !== null && !boundedString(value.savedAt, 64)) return { state: 'corrupt', original: clone(value) };
        return { state: 'valid', value: clone(value) };
    }

    function nextRevision(envelope, patch, now = Date.now()) {
        return Object.assign({}, clone(envelope), clone(patch), {
            schemaVersion: VERSION,
            revision: envelope.revision + 1,
            savedAt: new Date(now).toISOString()
        });
    }

    function validateAudioProfile(value) {
        const keys = ['enabled', 'bypass', 'preset', 'bandsDb', 'eqEnabled', 'bassEnabled', 'bassDb',
            'boostEnabled', 'boost', 'mono', 'normalization', 'visualization'];
        const required = keys.filter((key) => key !== 'visualization');
        if (!hasExactKeys(value, keys, required)) return null;
        const boolKeys = ['enabled', 'bypass', 'eqEnabled', 'bassEnabled', 'boostEnabled', 'mono', 'normalization'];
        if (boolKeys.some((key) => typeof value[key] !== 'boolean')) return null;
        if (!PRESETS.includes(value.preset)) return null;
        if (!Array.isArray(value.bandsDb) || value.bandsDb.length !== BAND_FREQUENCIES.length ||
            value.bandsDb.some((gain) => !finiteBetween(gain, -12, 12))) return null;
        if (!finiteBetween(value.bassDb, 0, 12) || !finiteBetween(value.boost, 1, 2)) return null;
        // `visualization` lived here in an earlier development build. Read it
        // harmlessly so that the dedicated Live Audio Style record can migrate
        // it, but never keep it coupled to the effects profile again.
        const normalized = clone(value);
        delete normalized.visualization;
        return normalized;
    }

    function defaultAudioProfile() {
        return {
            enabled: false, bypass: true, preset: 'neutral', bandsDb: BAND_FREQUENCIES.map(() => 0),
            eqEnabled: false, bassEnabled: false, bassDb: 0, boostEnabled: false, boost: 1,
            mono: false, normalization: false
        };
    }

    function validateLiveAudioStyle(value) {
        if (!hasExactKeys(value, ['style'], ['style'])) return null;
        if (!['none', 'spectrum', 'waveform', 'radial', 'mirror', 'pulse', 'ribbon', 'aurora', 'halo'].includes(value.style)) return null;
        return clone(value);
    }

    function defaultLiveAudioStyle() {
        return { style: 'none' };
    }

    function validateTimer(value) {
        const keys = ['mode', 'minutes', 'fade', 'finiteBoundary'];
        if (!hasExactKeys(value, keys, ['mode', 'fade'])) return null;
        if (!['duration', 'video', 'playlist'].includes(value.mode) || typeof value.fade !== 'boolean') return null;
        if (value.mode === 'duration') {
            if (!Number.isInteger(value.minutes) || value.minutes < 1 || value.minutes > 1440) return null;
            if (own(value, 'finiteBoundary')) return null;
        } else {
            if (own(value, 'minutes') || value.finiteBoundary !== true) return null;
        }
        return clone(value);
    }

    function timerTransition(timer, event, at = Date.now()) {
        if (!isPlainObject(timer) || !isPlainObject(event)) return { action: 'ignore', state: timer && timer.state };
        if (event.revision !== undefined && timer.revision !== undefined && event.revision !== timer.revision) return { action: 'ignore', state: timer.state };
        if (event.videoGeneration !== undefined && timer.target && event.videoGeneration !== timer.target.videoGeneration && timer.mode !== 'duration') {
            return { action: 'cancel', state: 'cancelled', reason: 'navigation' };
        }
        if (event.type === 'cancel' || event.type === 'accessLost') return { action: 'cancel', state: 'cancelled', reason: event.type };
        if (timer.mode === 'duration' && Number.isFinite(timer.deadlineMs)) {
            const remainingMs = timer.deadlineMs - at;
            if (remainingMs <= 0) return { action: 'stop', state: 'completed', reason: 'deadline' };
            if (timer.fade && remainingMs <= 10000) return { action: 'fade', state: 'fading', remainingMs };
            return { action: 'wait', state: 'armed', remainingMs };
        }
        if (event.type === 'boundary' && event.kind === timer.mode) return { action: 'stop', state: 'completed', reason: 'boundary' };
        return { action: 'wait', state: timer.state || 'armed' };
    }

    function fadeMultiplier(remainingMs) {
        if (!Number.isFinite(remainingMs)) return 1;
        return Math.max(0, Math.min(1, remainingMs / 10000));
    }

    function validateRule(rule) {
        const keys = ['id', 'enabled', 'kind', 'value', 'displayName', 'action'];
        if (!hasExactKeys(rule, keys, ['id', 'enabled', 'kind', 'value', 'action'])) return null;
        if (!ID.test(rule.id) || typeof rule.enabled !== 'boolean') return null;
        if (!['channel', 'playlist', 'title'].includes(rule.kind) || !boundedString(rule.value, MAX_STRING)) return null;
        if (rule.kind !== 'title' && !ID.test(rule.value)) return null;
        if (own(rule, 'displayName') && !boundedString(rule.displayName, MAX_STRING, true)) return null;
        if (!['audioOn', 'audioOff'].includes(rule.action)) return null;
        return clone(rule);
    }

    function validateRules(value) {
        if (!hasExactKeys(value, ['items'], ['items']) || !Array.isArray(value.items) || value.items.length > MAX_RULES) return null;
        const items = value.items.map(validateRule);
        if (items.some((item) => !item) || new Set(items.map((item) => item.id)).size !== items.length) return null;
        return { items };
    }

    function matchRule(rules, metadata) {
        if (!Array.isArray(rules) || !isPlainObject(metadata)) return null;
        for (const rule of rules) {
            const valid = validateRule(rule);
            if (!valid || !valid.enabled) continue;
            let matched = false;
            if (valid.kind === 'channel') matched = boundedString(metadata.channelId, 128) && metadata.channelId === valid.value;
            if (valid.kind === 'playlist') matched = boundedString(metadata.playlistId, 128) && metadata.playlistId === valid.value;
            if (valid.kind === 'title') matched = boundedString(metadata.title, MAX_STRING, true) &&
                metadata.title.toLocaleLowerCase().includes(valid.value.trim().toLocaleLowerCase());
            if (matched) return valid;
        }
        return null;
    }

    function validateChannelSpeed(value) {
        const keys = ['channelId', 'displayName', 'enabled', 'speed'];
        if (!hasExactKeys(value, keys, ['channelId', 'displayName', 'enabled'])) return null;
        if (!ID.test(value.channelId) || !boundedString(value.displayName, MAX_STRING, true) || typeof value.enabled !== 'boolean') return null;
        if (value.enabled) {
            if (!finiteBetween(value.speed, 0.25, 2) || Math.abs(value.speed * 4 - Math.round(value.speed * 4)) > 1e-9) return null;
        } else if (own(value, 'speed') && value.speed !== null && !finiteBetween(value.speed, 0.25, 2)) return null;
        return clone(value);
    }

    function validDate(value) {
        if (!ISO_DATE.test(value)) return false;
        const date = new Date(`${value}T00:00:00Z`);
        return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
    }

    function validateDateRange(value) {
        if (!hasExactKeys(value, ['startDate', 'endDate'], ['startDate', 'endDate'])) return null;
        if (!validDate(value.startDate) || !validDate(value.endDate) || value.startDate > value.endDate) return null;
        return clone(value);
    }

    function validateGoal(value) {
        if (!hasExactKeys(value, ['id', 'targetSavedMb', 'startDate', 'endDate'], ['id', 'targetSavedMb', 'startDate', 'endDate'])) return null;
        if (!ID.test(value.id) || !finiteBetween(value.targetSavedMb, Number.MIN_VALUE, Number.MAX_VALUE)) return null;
        if (!validateDateRange({ startDate: value.startDate, endDate: value.endDate })) return null;
        return clone(value);
    }

    // ===== Timestamp bookmarks (feature 006) =====

    function validateBookmark(value) {
        const keys = ['id', 'videoId', 'timestampSec', 'title', 'channelId', 'channelName', 'note', 'createdAt', 'updatedAt'];
        if (!hasExactKeys(value, keys, ['id', 'videoId', 'timestampSec', 'title', 'note', 'createdAt', 'updatedAt'])) return null;
        if (!ID.test(value.id) || !VIDEO_ID.test(value.videoId)) return null;
        if (!Number.isSafeInteger(value.timestampSec) || value.timestampSec < 0 || value.timestampSec > MAX_BOOKMARK_SECONDS) return null;
        if (!boundedString(value.title, MAX_STRING)) return null;
        if (own(value, 'channelId') && value.channelId !== null && !ID.test(value.channelId)) return null;
        if (own(value, 'channelName') && value.channelName !== null && !boundedString(value.channelName, MAX_STRING, true)) return null;
        if (!boundedString(value.note, MAX_BOOKMARK_NOTE, true)) return null;
        const createdDate = new Date(value.createdAt);
        const updatedDate = new Date(value.updatedAt);
        if (!Number.isFinite(value.createdAt) || value.createdAt <= 0 ||
            !Number.isFinite(value.updatedAt) || value.updatedAt < value.createdAt ||
            Number.isNaN(createdDate.getTime()) || Number.isNaN(updatedDate.getTime()) ||
            value.createdAt > 8640000000000000 || value.updatedAt > 8640000000000000) return null;
        return clone(value);
    }

    function validateBookmarkCollection(value) {
        if (!isPlainObject(value) || !Array.isArray(value.items) || value.items.length > MAX_BOOKMARKS) return null;
        const items = value.items.map(validateBookmark);
        if (items.some((item) => !item) || new Set(items.map((item) => item.id)).size !== items.length) return null;
        return { items };
    }

    function validateBookmarkEdit(value) {
        if (!hasExactKeys(value, ['id', 'note'], ['id', 'note']) || !ID.test(value.id) ||
            !boundedString(value.note, MAX_BOOKMARK_NOTE, true)) return null;
        return clone(value);
    }

    function validPageController(value) {
        return boundedString(value.controllerId, 128) && Number.isSafeInteger(value.videoGeneration) && value.videoGeneration >= 0;
    }

    function validatePageBookmarkList(value) {
        if (!hasExactKeys(value, ['controllerId', 'videoGeneration', 'videoId'], ['controllerId', 'videoGeneration', 'videoId']) ||
            !validPageController(value) || !VIDEO_ID.test(value.videoId)) return null;
        return clone(value);
    }

    function validateBookmarkAdd(value) {
        const keys = ['videoId', 'timestampSec', 'title', 'channelName', 'channelId', 'durationSec', 'note'];
        if (!hasExactKeys(value, keys, ['videoId', 'timestampSec', 'title'])) return null;
        if (!VIDEO_ID.test(value.videoId || '')) return null;
        if (!Number.isSafeInteger(value.timestampSec) || value.timestampSec < 0 || value.timestampSec > MAX_BOOKMARK_SECONDS) return null;
        if (own(value, 'durationSec') && value.durationSec !== null &&
            (!finiteBetween(value.durationSec, 0, MAX_BOOKMARK_SECONDS + 1) || value.timestampSec > Math.ceil(value.durationSec))) return null;
        if (!boundedString(value.title, MAX_STRING)) return null;
        if (own(value, 'channelName') && value.channelName !== null && !boundedString(value.channelName, MAX_STRING, true)) return null;
        if (own(value, 'channelId') && value.channelId !== null && !boundedString(value.channelId, 128, true)) return null;
        if (own(value, 'note') && !boundedString(value.note, MAX_BOOKMARK_NOTE, true)) return null;
        return clone(value);
    }

    // The page chooses the moment (the hovered timeline position), but it is
    // still bounded by the finite duration the same page reports for the video.
    function validatePageBookmarkAdd(value) {
        const keys = ['controllerId', 'videoGeneration', 'metadata', 'timestampSec', 'durationSec', 'note'];
        if (!hasExactKeys(value, keys, keys) || !validPageController(value)) return null;
        const metadata = validateMetadata(value.metadata);
        if (!metadata || metadata.finiteVideo !== true || !VIDEO_ID.test(metadata.videoId || '')) return null;
        if (!finiteBetween(value.durationSec, 0, MAX_BOOKMARK_SECONDS + 1) || !Number.isSafeInteger(value.timestampSec) ||
            value.timestampSec < 0 || value.timestampSec > MAX_BOOKMARK_SECONDS || value.timestampSec > Math.ceil(value.durationSec)) return null;
        if (!boundedString(value.note, MAX_BOOKMARK_NOTE, true)) return null;
        return clone(value);
    }

    function validatePageBookmarkEdit(value) {
        const keys = ['controllerId', 'videoGeneration', 'id', 'note'];
        if (!hasExactKeys(value, keys, keys) || !validPageController(value) || !ID.test(value.id) ||
            !boundedString(value.note, MAX_BOOKMARK_NOTE, true)) return null;
        return clone(value);
    }

    function validatePageBookmarkDelete(value) {
        const keys = ['controllerId', 'videoGeneration', 'id'];
        if (!hasExactKeys(value, keys, keys) || !validPageController(value) || !ID.test(value.id)) return null;
        return clone(value);
    }

    // Timeline order for one video: by moment, then by capture order.
    function bookmarksForVideo(items, videoId) {
        if (!Array.isArray(items) || !VIDEO_ID.test(videoId || '')) return [];
        return items.map(validateBookmark).filter((item) => item && item.videoId === videoId).sort((a, b) =>
            a.timestampSec - b.timestampSec || a.createdAt - b.createdAt || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    }

    function sortBookmarks(items) {
        if (!Array.isArray(items)) return [];
        return items.map(validateBookmark).filter(Boolean).sort((a, b) => {
            if (a.createdAt !== b.createdAt) return b.createdAt - a.createdAt;
            return a.id < b.id ? 1 : a.id > b.id ? -1 : 0;
        });
    }

    function filterBookmarks(items, query) {
        const ordered = sortBookmarks(items);
        const needle = typeof query === 'string' ? query.trim().toLocaleLowerCase() : '';
        if (!needle) return ordered;
        return ordered.filter((item) => [item.title, item.channelName || '', item.note]
            .some((text) => text.toLocaleLowerCase().includes(needle)));
    }

    // One entry per video, most recently touched first; each video's moments in
    // timeline order. Title and channel come from the newest record, since a
    // video can be renamed between two captures.
    function groupBookmarksByVideo(items) {
        const groups = new Map();
        sortBookmarks(items).forEach((item) => {
            let group = groups.get(item.videoId);
            if (!group) {
                group = {
                    videoId: item.videoId, title: item.title, channelName: item.channelName || null,
                    items: [], createdAt: item.createdAt, updatedAt: item.updatedAt, notedCount: 0
                };
                groups.set(item.videoId, group);
            }
            group.items.push(item);
            if (item.note.trim()) group.notedCount++;
            group.createdAt = Math.min(group.createdAt, item.createdAt);
            group.updatedAt = Math.max(group.updatedAt, item.updatedAt);
        });
        return Array.from(groups.values()).map((group) => Object.assign(group, {
            items: group.items.sort((a, b) =>
                a.timestampSec - b.timestampSec || a.createdAt - b.createdAt || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
        })).sort((a, b) => b.updatedAt - a.updatedAt || (a.videoId < b.videoId ? -1 : 1));
    }

    function bookmarkTimestampLabel(seconds) {
        if (!Number.isSafeInteger(seconds) || seconds < 0 || seconds > MAX_BOOKMARK_SECONDS) return null;
        const hours = Math.floor(seconds / 3600);
        const minutes = Math.floor((seconds % 3600) / 60);
        const secs = seconds % 60;
        return hours > 0
            ? `${hours}:${String(minutes).padStart(2, '0')}:${String(secs).padStart(2, '0')}`
            : `${minutes}:${String(secs).padStart(2, '0')}`;
    }

    function bookmarkUrl(bookmark) {
        const valid = validateBookmark(bookmark);
        return valid ? `https://www.youtube.com/watch?v=${valid.videoId}&t=${valid.timestampSec}s` : null;
    }

    const BOOKMARK_CSV_COLUMNS = Object.freeze([
        'bookmark_id', 'video_id', 'video_title', 'channel_id', 'channel_name',
        'timestamp_seconds', 'timestamp_label', 'timestamp_url', 'note', 'created_at', 'updated_at'
    ]);

    function buildBookmarkCsv(items) {
        const ordered = Array.isArray(items) ? items.map(validateBookmark) : null;
        if (!ordered || ordered.some((item) => !item)) return null;
        const lines = [BOOKMARK_CSV_COLUMNS.join(',')];
        ordered.forEach((item) => lines.push([
            csvQuote(item.id), csvQuote(item.videoId), csvQuote(item.title),
            csvQuote(item.channelId || ''), csvQuote(item.channelName || ''), String(item.timestampSec),
            csvQuote(bookmarkTimestampLabel(item.timestampSec)), csvQuote(bookmarkUrl(item)), csvQuote(item.note),
            csvQuote(new Date(item.createdAt).toISOString()), csvQuote(new Date(item.updatedAt).toISOString())
        ].join(',')));
        return `\uFEFF${lines.join('\r\n')}\r\n`;
    }

    function markdownEscape(text) {
        return String(text || '')
            .replace(/</g, '&lt;').replace(/>/g, '&gt;')
            .replace(/\\/g, '\\\\')
            .replace(/([`*_[\]{}()#+.!|>~-])/g, '\\$1');
    }

    function buildBookmarkMarkdown(items, labels = {}) {
        const ordered = Array.isArray(items) ? items.map(validateBookmark) : null;
        if (!ordered || ordered.some((item) => !item)) return null;
        const lines = [`# ${labels.title || 'TuneAudio Bookmarks'}`, ''];
        if (!ordered.length) {
            lines.push(labels.empty || 'No bookmarks match the current view.', '');
            return lines.join('\n');
        }
        let currentVideo = null;
        ordered.forEach((item) => {
            if (currentVideo !== item.videoId) {
                currentVideo = item.videoId;
                lines.push(`## ${markdownEscape(item.title)}`, '');
                if (item.channelName) lines.push(`${markdownEscape(labels.channel || 'Channel')}: ${markdownEscape(item.channelName)}`, '');
            }
            lines.push(`- [${bookmarkTimestampLabel(item.timestampSec)}](${bookmarkUrl(item)}) — ${new Date(item.createdAt).toISOString()}`);
            if (item.note) item.note.split(/\r?\n/).forEach((line) => lines.push(`  > ${markdownEscape(line)}`));
            lines.push('');
        });
        return lines.join('\n');
    }

    // ===== Local listening history (US5) =====
    // The savings figure matches the core UI estimate: the difference
    // between its 18.75 and 0.75 MB-per-minute rates. It is not measured traffic.
    const SAVED_MB_PER_MINUTE = 18;
    const HISTORY_RETENTION_DAYS = 365;   // today plus the preceding 364 local dates
    const UNKNOWN_CHANNEL_KEY = '__unknown__';
    const DATE_BASES = Object.freeze(['local', 'legacy-utc']);

    function estimatedSavedMb(listenedSeconds) {
        if (!Number.isFinite(listenedSeconds) || listenedSeconds <= 0) return 0;
        return (listenedSeconds / 60) * SAVED_MB_PER_MINUTE;
    }

    function shiftDate(date, days) {
        if (!validDate(date) || !Number.isSafeInteger(days)) return null;
        const moment = new Date(`${date}T00:00:00Z`);
        moment.setUTCDate(moment.getUTCDate() + days);
        return moment.toISOString().slice(0, 10);
    }

    function retentionFloor(today) {
        return shiftDate(today, -(HISTORY_RETENTION_DAYS - 1));
    }

    function isRetained(date, today) {
        const floor = retentionFloor(today);
        return Boolean(floor) && validDate(date) && date >= floor && date <= today;
    }

    function validateHistoryControl(value) {
        const keys = ['enabled', 'cutoverAt', 'legacySnapshotAt', 'coverageIntervals', 'gaps', 'historyGeneration'];
        if (!hasExactKeys(value, keys, ['enabled', 'historyGeneration'])) return null;
        if (typeof value.enabled !== 'boolean') return null;
        if (!Number.isSafeInteger(value.historyGeneration) || value.historyGeneration < 0) return null;
        for (const key of ['cutoverAt', 'legacySnapshotAt']) {
            if (own(value, key) && value[key] !== null && !boundedString(value[key], 64)) return null;
        }
        for (const key of ['coverageIntervals', 'gaps']) {
            if (own(value, key) && !Array.isArray(value[key])) return null;
        }
        return clone(value);
    }

    function validateChannelAggregate(value) {
        const keys = ['channelId', 'displayName', 'listenedSeconds'];
        if (!hasExactKeys(value, keys, keys)) return null;
        if (value.channelId !== null && !boundedString(value.channelId, 128)) return null;
        if (value.displayName !== null && !boundedString(value.displayName, MAX_STRING, true)) return null;
        // Amounts are finite and nonnegative; an invented duration is worse than
        // an honest gap, so nothing here is ever filled in.
        if (!finiteBetween(value.listenedSeconds, 0, 86400)) return null;
        return clone(value);
    }

    function validateHistoryDay(value) {
        // The envelope fields travel with the record, so they are allowed here
        // rather than making a stored day fail its own validator.
        const keys = ['schemaVersion', 'revision', 'savedAt',
            'date', 'dateBasis', 'channels', 'source', 'highWater', 'historyGeneration'];
        if (!hasExactKeys(value, keys, ['date', 'dateBasis', 'channels', 'source'])) return null;
        if (!validDate(value.date) || !DATE_BASES.includes(value.dateBasis)) return null;
        if (!['recorded', 'legacy'].includes(value.source) || !isPlainObject(value.channels)) return null;
        if (Object.values(value.channels).some((entry) => !validateChannelAggregate(entry))) return null;
        if (own(value, 'highWater') && !isPlainObject(value.highWater)) return null;
        if (own(value, 'historyGeneration') && (!Number.isSafeInteger(value.historyGeneration) || value.historyGeneration < 0)) return null;
        return clone(value);
    }

    function channelKey(channelId) {
        return boundedString(channelId, 128) ? channelId : UNKNOWN_CHANNEL_KEY;
    }

    function addChannelSeconds(channels, channelId, displayName, listenedSeconds) {
        const key = channelKey(channelId);
        const existing = channels[key] || { channelId: key === UNKNOWN_CHANNEL_KEY ? null : channelId, displayName: null, listenedSeconds: 0 };
        const total = existing.listenedSeconds + listenedSeconds;
        if (!finiteBetween(total, 0, 86400)) return null;
        const next = Object.assign({}, channels);
        next[key] = {
            channelId: existing.channelId,
            displayName: boundedString(displayName, MAX_STRING) ? displayName : existing.displayName,
            listenedSeconds: total
        };
        return next;
    }

    // One normalized inclusive query backs the table, the chart, the export and
    // the goal, so those four can never disagree with each other.
    function queryHistory(days, range, today) {
        const bounds = validateDateRange(range);
        if (!bounds) return null;
        const floor = retentionFloor(today);
        const startDate = floor && bounds.startDate < floor ? floor : bounds.startDate;
        const endDate = bounds.endDate > today ? today : bounds.endDate;
        const rows = [];
        const daily = [];
        let totalSeconds = 0;
        if (startDate <= endDate) {
            const ordered = (Array.isArray(days) ? days : [])
                .map(validateHistoryDay)
                .filter((day) => day && day.date >= startDate && day.date <= endDate)
                .sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
            ordered.forEach((day) => {
                let daySeconds = 0;
                Object.keys(day.channels).sort().forEach((key) => {
                    const entry = day.channels[key];
                    daySeconds += entry.listenedSeconds;
                    rows.push({
                        date: day.date,
                        dateBasis: day.dateBasis,
                        channelId: entry.channelId,
                        displayName: entry.displayName,
                        listenedSeconds: entry.listenedSeconds,
                        estimatedSavedMb: estimatedSavedMb(entry.listenedSeconds)
                    });
                });
                totalSeconds += daySeconds;
                daily.push({
                    date: day.date,
                    dateBasis: day.dateBasis,
                    listenedSeconds: daySeconds,
                    estimatedSavedMb: estimatedSavedMb(daySeconds)
                });
            });
        }
        const byChannel = new Map();
        rows.forEach((row) => {
            const key = channelKey(row.channelId);
            const existing = byChannel.get(key) || { channelId: row.channelId, displayName: row.displayName, listenedSeconds: 0 };
            existing.listenedSeconds += row.listenedSeconds;
            if (!existing.displayName && row.displayName) existing.displayName = row.displayName;
            byChannel.set(key, existing);
        });
        const channels = Array.from(byChannel.values())
            .map((entry) => Object.assign({}, entry, { estimatedSavedMb: estimatedSavedMb(entry.listenedSeconds) }))
            .sort((a, b) => (channelKey(a.channelId) < channelKey(b.channelId) ? -1 : 1));
        return {
            range: { startDate: bounds.startDate, endDate: bounds.endDate },
            effectiveRange: startDate <= endDate ? { startDate, endDate } : null,
            rows: rows.sort((a, b) => (a.date === b.date
                ? (channelKey(a.channelId) < channelKey(b.channelId) ? -1 : 1)
                : (a.date < b.date ? -1 : 1))),
            daily,
            channels,
            totalListenedSeconds: totalSeconds,
            totalEstimatedSavedMb: estimatedSavedMb(totalSeconds)
        };
    }

    // Coverage is reported beside the numbers rather than folded into them: a
    // missing interval is stated, never drawn as a zero-listening day.
    function coverageGaps(result, control) {
        if (!result || !result.effectiveRange) return [];
        const recorded = new Set(result.daily.map((day) => day.date));
        const declared = Array.isArray(control && control.gaps) ? control.gaps : [];
        const gaps = [];
        let cursor = result.effectiveRange.startDate;
        while (cursor && cursor <= result.effectiveRange.endDate) {
            if (!recorded.has(cursor)) gaps.push({ date: cursor, reason: 'no_record' });
            cursor = shiftDate(cursor, 1);
        }
        declared.forEach((gap) => {
            if (isPlainObject(gap) && validDate(gap.date)) gaps.push({ date: gap.date, reason: 'incomplete' });
        });
        return gaps;
    }

    function goalProgress(goal, days, today) {
        const valid = validateGoal(goal);
        if (!valid) return null;
        const result = queryHistory(days, { startDate: valid.startDate, endDate: valid.endDate }, today);
        if (!result) return null;
        return {
            goal: valid,
            savedMb: result.totalEstimatedSavedMb,
            targetSavedMb: valid.targetSavedMb,
            reached: result.totalEstimatedSavedMb >= valid.targetSavedMb,
            incompleteCoverage: result.daily.length < 1 || result.effectiveRange === null
                || result.effectiveRange.startDate !== valid.startDate
        };
    }

    // ===== CSV export (US5, FR-015) =====
    const CSV_COLUMNS = Object.freeze([
        'date', 'date_basis', 'channel_id', 'channel_name',
        'listened_seconds', 'estimated_saved_mb', 'estimate_basis'
    ]);
    const CSV_ESTIMATE_BASIS = 'legacy_18_mb_per_minute';
    // Leading characters a spreadsheet may treat as the start of a formula,
    // including the full-width variants and the characters Excel accepts after
    // a leading separator.
    const CSV_FORMULA_TRIGGERS = Object.freeze(['=', '+', '-', '@', '\uFF1D', '\uFF0B', '\uFF0D', '\uFF20']);

    function csvNeutralize(text) {
        const value = typeof text === 'string' ? text : '';
        // Leading whitespace and control characters can hide a trigger from a
        // naive check while a spreadsheet still parses the formula.
        const firstVisible = value.replace(/^[\s\u0000-\u001F\u007F]+/, '').charAt(0);
        if (firstVisible && CSV_FORMULA_TRIGGERS.includes(firstVisible)) return `'${value}`;
        return value;
    }

    function csvQuote(text) {
        return `"${csvNeutralize(text).replace(/"/g, '""')}"`;
    }

    // A decimal dot regardless of UI locale, finite and nonnegative, with enough
    // places that the displayed rounding always reconciles.
    function csvNumber(value) {
        if (!Number.isFinite(value) || value < 0) return '0';
        const fixed = value.toFixed(6);
        return fixed.replace(/\.?0+$/, '') || '0';
    }

    function csvFilename(range) {
        const bounds = validateDateRange(range);
        if (!bounds) return null;
        return `TuneAudio-${bounds.startDate}-to-${bounds.endDate}.csv`;
    }

    function buildCsv(result, unknownChannelLabel) {
        if (!result || !Array.isArray(result.rows)) return null;
        const lines = [CSV_COLUMNS.join(',')];
        result.rows.forEach((row) => {
            const known = boundedString(row.channelId, 128);
            lines.push([
                csvQuote(row.date),
                csvQuote(row.dateBasis),
                csvQuote(known ? row.channelId : ''),
                csvQuote(known ? (row.displayName || row.channelId) : (unknownChannelLabel || 'Unknown channel')),
                csvNumber(row.listenedSeconds),
                csvNumber(row.estimatedSavedMb),
                csvQuote(CSV_ESTIMATE_BASIS)
            ].join(','));
        });
        // UTF-8 BOM plus CRLF rows, and the header is present even for an empty
        // range. A trailing CRLF keeps the last row terminated.
        return `\uFEFF${lines.join('\r\n')}\r\n`;
    }

    function parseVideoLink(input) {
        if (!boundedString(input, 2048)) return null;
        let url;
        try { url = new URL(input); } catch (e) { return null; }
        if (url.protocol !== 'https:' || url.username || url.password || url.port) return null;
        const host = url.hostname.toLowerCase();
        let videoId = null;
        if (host === 'www.youtube.com' || host === 'youtube.com' || host === 'm.youtube.com' || host === 'music.youtube.com') {
            if (url.pathname !== '/watch') return null;
            videoId = url.searchParams.get('v');
        } else if (host === 'youtu.be') {
            const parts = url.pathname.split('/').filter(Boolean);
            if (parts.length !== 1) return null;
            videoId = parts[0];
        } else return null;
        if (!VIDEO_ID.test(videoId || '')) return null;
        return { videoId, url: `https://www.youtube.com/watch?v=${videoId}` };
    }

    function validateQueueAdd(value) {
        const keys = ['url', 'videoId', 'title'];
        if (!hasExactKeys(value, keys, ['title']) || !boundedString(value.title, MAX_STRING, true)) return null;
        let parsed = null;
        if (own(value, 'url')) parsed = parseVideoLink(value.url);
        else if (own(value, 'videoId') && VIDEO_ID.test(value.videoId)) parsed = { videoId: value.videoId, url: `https://www.youtube.com/watch?v=${value.videoId}` };
        if (!parsed || (own(value, 'url') && own(value, 'videoId'))) return null;
        return Object.assign(parsed, { title: value.title.trim().slice(0, MAX_STRING) });
    }

    function validateQueueReorder(value) {
        if (!hasExactKeys(value, ['entryIds'], ['entryIds']) || !Array.isArray(value.entryIds) || value.entryIds.length > MAX_QUEUE_ENTRIES) return null;
        if (value.entryIds.some((id) => typeof id !== 'string' || !ID.test(id)) || new Set(value.entryIds).size !== value.entryIds.length) return null;
        return clone(value);
    }

    function reorderQueue(queue, entryIds) {
        if (!queue || !Array.isArray(queue.entries) || !validateQueueReorder({ entryIds }) || queue.entries.length !== entryIds.length) return null;
        const byId = new Map(queue.entries.map((entry) => [entry.entryId, entry]));
        if (entryIds.some((id) => !byId.has(id))) return null;
        return Object.assign({}, clone(queue), { entries: entryIds.map((id) => clone(byId.get(id))) });
    }

    function removeQueueEntry(queue, entryId) {
        if (!queue || !Array.isArray(queue.entries) || !ID.test(entryId)) return null;
        const index = queue.entries.findIndex((entry) => entry.entryId === entryId);
        if (index < 0) return clone(queue);
        const removed = queue.entries[index];
        const entries = queue.entries.filter((entry) => entry.entryId !== entryId);
        const result = Object.assign({}, clone(queue), { entries });
        if (queue.currentEntryId === entryId) {
            result.removedCurrentVideoId = removed.videoId;
            result.currentEntryId = null;
            result.nextEntryId = entries[index] ? entries[index].entryId : null;
        } else if (queue.nextEntryId === entryId) result.nextEntryId = entries[index] ? entries[index].entryId : null;
        return result;
    }

    const QUEUE_COMPLETION_REASONS = Object.freeze(['ended', 'unavailable', 'manualNavigation']);

    // The completion token is (ownerEpoch, controllerId, videoGeneration, entryId).
    // Anything else cannot advance the queue.
    function validateQueueCompletion(value) {
        const keys = ['controllerId', 'videoGeneration', 'epoch', 'entryId', 'reason', 'navigationToken'];
        if (!hasExactKeys(value, keys, ['controllerId', 'videoGeneration', 'epoch', 'entryId', 'reason'])) return null;
        if (!boundedString(value.controllerId, 128)) return null;
        if (!Number.isSafeInteger(value.videoGeneration) || value.videoGeneration < 0) return null;
        if (!Number.isSafeInteger(value.epoch) || value.epoch < 1) return null;
        if (!ID.test(value.entryId) || !QUEUE_COMPLETION_REASONS.includes(value.reason)) return null;
        if (own(value, 'navigationToken') && !boundedString(value.navigationToken, 128)) return null;
        return clone(value);
    }

    function completionToken(payload) {
        return `${payload.epoch}:${payload.controllerId}:${payload.videoGeneration}:${payload.entryId}`;
    }

    // The entry that follows entryId, or null at the end of the queue. An entry
    // that is no longer present ends the run rather than restarting it.
    function nextQueueEntry(queue, entryId) {
        if (!queue || !Array.isArray(queue.entries) || !queue.entries.length) return null;
        if (!entryId) return clone(queue.entries[0]);
        const index = queue.entries.findIndex((entry) => entry.entryId === entryId);
        if (index < 0 || index + 1 >= queue.entries.length) return null;
        return clone(queue.entries[index + 1]);
    }

    function validateMetadata(value) {
        const keys = ['videoId', 'channelId', 'channelName', 'playlistId', 'title', 'finiteVideo', 'finitePlaylist', 'queueOwned'];
        if (!hasExactKeys(value, keys, [])) return null;
        for (const key of ['videoId', 'channelId', 'playlistId']) {
            if (own(value, key) && value[key] !== null && !boundedString(value[key], 128)) return null;
        }
        for (const key of ['channelName', 'title']) {
            if (own(value, key) && value[key] !== null && !boundedString(value[key], MAX_STRING, true)) return null;
        }
        for (const key of ['finiteVideo', 'finitePlaylist', 'queueOwned']) {
            if (own(value, key) && typeof value[key] !== 'boolean') return null;
        }
        return clone(value);
    }

    function validatePlayerSnapshot(value) {
        if (!hasExactKeys(value, ['controllerId', 'videoGeneration', 'sequence', 'metadata', 'playback'],
            ['controllerId', 'videoGeneration', 'sequence', 'metadata', 'playback'])) return null;
        if (!boundedString(value.controllerId, 128) || !Number.isSafeInteger(value.videoGeneration) || value.videoGeneration < 0 ||
            !Number.isSafeInteger(value.sequence) || value.sequence < 0 || !validateMetadata(value.metadata)) return null;
        if (!hasExactKeys(value.playback, ['paused', 'ended', 'currentTime', 'duration', 'volume', 'muted', 'speed'],
            ['paused', 'ended', 'currentTime', 'duration', 'volume', 'muted', 'speed'])) return null;
        if (typeof value.playback.paused !== 'boolean' || typeof value.playback.ended !== 'boolean' || typeof value.playback.muted !== 'boolean') return null;
        if (![value.playback.currentTime, value.playback.duration, value.playback.volume, value.playback.speed].every(Number.isFinite)) return null;
        return clone(value);
    }

    function validatePlayerBoundary(value) {
        if (!hasExactKeys(value, ['controllerId', 'videoGeneration', 'sequence', 'kind', 'token'],
            ['controllerId', 'videoGeneration', 'sequence', 'kind', 'token'])) return null;
        if (!boundedString(value.controllerId, 128) || !Number.isSafeInteger(value.videoGeneration) || value.videoGeneration < 0 ||
            !Number.isSafeInteger(value.sequence) || value.sequence < 0 || !['video', 'playlist'].includes(value.kind) || !boundedString(value.token, 128)) return null;
        return clone(value);
    }

    function validateUsageSegment(value) {
        const keys = ['controllerId', 'videoGeneration', 'streamId', 'sequence', 'date', 'localDate', 'listenedSeconds', 'activeSeconds', 'lowQualitySeconds', 'channelId', 'channelName', 'historyGeneration'];
        if (!hasExactKeys(value, keys, ['controllerId', 'videoGeneration', 'streamId', 'sequence', 'date', 'listenedSeconds', 'activeSeconds'])) return null;
        // The legacy daily bucket keeps its UTC label; detailed history carries a
        // separate local label captured when the time was recorded.
        if (own(value, 'localDate') && !validDate(value.localDate)) return null;
        if (!boundedString(value.controllerId, 128) || !Number.isSafeInteger(value.videoGeneration) || value.videoGeneration < 0) return null;
        if (!ID.test(value.streamId) || !Number.isSafeInteger(value.sequence) || value.sequence < 0 || !validDate(value.date)) return null;
        if (!finiteBetween(value.listenedSeconds, 0, 86400) || !finiteBetween(value.activeSeconds, 0, 86400)) return null;
        if (own(value, 'lowQualitySeconds') && !finiteBetween(value.lowQualitySeconds, 0, value.listenedSeconds)) return null;
        if (own(value, 'channelId') && value.channelId !== null && !boundedString(value.channelId, 128)) return null;
        if (own(value, 'channelName') && value.channelName !== null && !boundedString(value.channelName, MAX_STRING, true)) return null;
        if (own(value, 'historyGeneration') && (!Number.isSafeInteger(value.historyGeneration) || value.historyGeneration < 0)) return null;
        return clone(value);
    }

    function validatePayload(operation, payload) {
        const validator = OPERATIONS[operation] && OPERATIONS[operation].validator;
        if (!validator || validator === 'empty') return Object.keys(payload).length === 0 ? {} : null;
        if (validator === 'audioProfile') return validateAudioProfile(payload);
        if (validator === 'liveAudioStyle') return validateLiveAudioStyle(payload);
        if (validator === 'timer') return validateTimer(payload);
        if (validator === 'rules') return validateRules(payload);
        if (validator === 'channelSpeed') return validateChannelSpeed(payload);
        if (validator === 'dateRange') return validateDateRange(payload);
        if (validator === 'goal') return validateGoal(payload);
        if (validator === 'queueAdd') return validateQueueAdd(payload);
        if (validator === 'queueReorder') return validateQueueReorder(payload);
        if (validator === 'bookmarkAdd') return validateBookmarkAdd(payload);
        if (validator === 'bookmarkEdit') return validateBookmarkEdit(payload);
        if (validator === 'pageBookmarkList') return validatePageBookmarkList(payload);
        if (validator === 'pageBookmarkAdd') return validatePageBookmarkAdd(payload);
        if (validator === 'pageBookmarkEdit') return validatePageBookmarkEdit(payload);
        if (validator === 'pageBookmarkDelete') return validatePageBookmarkDelete(payload);
        if (validator === 'videoId') return hasExactKeys(payload, ['videoId'], ['videoId']) && VIDEO_ID.test(payload.videoId) ? clone(payload) : null;
        if (validator === 'id') return hasExactKeys(payload, ['id'], ['id']) && ID.test(payload.id) ? clone(payload) : null;
        if (validator === 'historyEnabled') return hasExactKeys(payload, ['enabled'], ['enabled']) && typeof payload.enabled === 'boolean' ? clone(payload) : null;
        if (validator === 'playerSnapshot') return validatePlayerSnapshot(payload);
        if (validator === 'playerBoundary') return validatePlayerBoundary(payload);
        if (validator === 'usageSegment') return validateUsageSegment(payload);
        if (validator === 'queueCompletion') return validateQueueCompletion(payload);
        return null;
    }

    function makeRequest(operation, payload, options = {}) {
        const message = {
            action: ACTIONS.listening, version: VERSION,
            requestId: options.requestId || `${Date.now()}-${Math.random().toString(36).slice(2)}`,
            operation, payload: payload || {}
        };
        if (options.expectedRevision !== undefined) message.expectedRevision = options.expectedRevision;
        if (options.target !== undefined) message.target = options.target;
        return message;
    }

    global.TuneAudioCore = Object.freeze({
        VERSION, NAMESPACE, LEGACY_NAMESPACE, ACTIONS, LEGACY_ACTIONS,
        isBridgeNamespace, matchesAction,
        MAX_STRING, MAX_BOOKMARKS, MAX_BOOKMARK_NOTE, MAX_BOOKMARK_SECONDS,
        CAPABILITIES, ERRORS,
        ERROR_MESSAGE_KEYS, OPERATIONS, PRESETS, BAND_FREQUENCIES,
        own, isPlainObject, hasExactKeys, boundedString, finiteBetween, clone, error, response,
        validateTarget, validateEnvelope, validateStoredEnvelope, defaultEnvelope, nextRevision,
        defaultAudioProfile, validateAudioProfile, defaultLiveAudioStyle, validateLiveAudioStyle,
        validateTimer, timerTransition, fadeMultiplier, validateRule, validateRules, matchRule,
        validateChannelSpeed, validDate, validateDateRange, validateGoal,
        validateBookmark, validateBookmarkCollection, validateBookmarkAdd, validateBookmarkEdit,
        validatePageBookmarkList, validatePageBookmarkAdd, validatePageBookmarkEdit, validatePageBookmarkDelete,
        bookmarksForVideo, sortBookmarks, filterBookmarks, groupBookmarksByVideo, bookmarkTimestampLabel, bookmarkUrl,
        BOOKMARK_CSV_COLUMNS, buildBookmarkCsv, markdownEscape, buildBookmarkMarkdown,
        parseVideoLink, validateQueueAdd, validateQueueReorder, reorderQueue, removeQueueEntry,
        validatePayload, validateMetadata, validatePlayerSnapshot, validatePlayerBoundary,
        validateUsageSegment, makeRequest,
        SAVED_MB_PER_MINUTE, HISTORY_RETENTION_DAYS, UNKNOWN_CHANNEL_KEY, DATE_BASES,
        estimatedSavedMb, shiftDate, retentionFloor, isRetained, validateHistoryControl,
        validateChannelAggregate, validateHistoryDay, channelKey, addChannelSeconds,
        queryHistory, coverageGaps, goalProgress,
        CSV_COLUMNS, CSV_ESTIMATE_BASIS, csvNeutralize, csvQuote, csvNumber, csvFilename, buildCsv,
        QUEUE_COMPLETION_REASONS, validateQueueCompletion, completionToken, nextQueueEntry
    });
})(globalThis);
