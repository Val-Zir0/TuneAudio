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

// Background-owned persistence and dispatch coordinator for TuneAudio listening features.
(function initTuneAudioStore(global) {
    'use strict';

    if (global.TuneAudioStore) return;

    const Core = global.TuneAudioCore;
    if (!Core) throw new Error('TuneAudioCore must load before TuneAudioStore');

    const DURABLE = Object.freeze({
        audioProfile: 'taAudioProfile',
        liveAudioStyle: 'taLiveAudioStyle',
        rules: 'taRules',
        channelSpeeds: 'taChannelSpeeds',
        historyControl: 'taHistoryControl',
        goal: 'taSavingsGoal',
        queue: 'taQueue',
        bookmarks: 'taTimestampBookmarks'
    });
    const LEGACY_DURABLE = Object.freeze({
        audioProfile: 'proAudioProfile',
        liveAudioStyle: 'proLiveAudioStyle',
        rules: 'proRules',
        channelSpeeds: 'proChannelSpeeds',
        historyControl: 'proHistoryControl',
        goal: 'proSavingsGoal',
        queue: 'proQueue',
        bookmarks: 'proTimestampBookmarks'
    });
    const SESSION = Object.freeze({ timers: 'taTimers', queueLease: 'taQueueLease' });
    const LEGACY_SESSION = Object.freeze({ timers: 'proTimers', queueLease: 'proQueueLease' });
    const AUX_LOCAL = Object.freeze({
        usageHighWater: 'taUsageHighWater',
        legacySnapshotAt: 'taLegacySnapshotAt'
    });
    const LEGACY_AUX_LOCAL = Object.freeze({
        usageHighWater: 'proUsageHighWater',
        legacySnapshotAt: 'proLegacySnapshotAt'
    });
    const MIGRATION_KEY = 'taStorageMigration';
    // Recorded local-date detail and the one-time legacy UTC snapshot live under
    // separate prefixes, so a single day record never mixes two date bases.
    const HISTORY_PREFIX = 'taHistory:';
    const HISTORY_LEGACY_PREFIX = 'taHistoryLegacy:';
    const LEGACY_HISTORY_PREFIX = 'proHistory:';
    const LEGACY_HISTORY_LEGACY_PREFIX = 'proHistoryLegacy:';

    function isHistoryKey(key) {
        return key.startsWith(HISTORY_PREFIX) || key.startsWith(HISTORY_LEGACY_PREFIX);
    }

    function historyDateOf(key) {
        return key.startsWith(HISTORY_LEGACY_PREFIX)
            ? key.slice(HISTORY_LEGACY_PREFIX.length)
            : key.slice(HISTORY_PREFIX.length);
    }
    const DEFAULTS = Object.freeze({
        audioProfile: Core.defaultEnvelope({ value: Core.defaultAudioProfile() }),
        liveAudioStyle: Core.defaultEnvelope({ value: Core.defaultLiveAudioStyle() }),
        rules: Core.defaultEnvelope({ items: [] }),
        channelSpeeds: Core.defaultEnvelope({ items: [] }),
        historyControl: Core.defaultEnvelope({ enabled: false, cutoverAt: null, legacySnapshotAt: null, coverageIntervals: [], gaps: [], historyGeneration: 0 }),
        goal: Core.defaultEnvelope({ value: null }),
        queue: Core.defaultEnvelope({ entries: [], currentEntryId: null, nextEntryId: null }),
        bookmarks: Core.defaultEnvelope({ items: [] }),
        timers: Core.defaultEnvelope({ items: {} }),
        queueLease: Core.defaultEnvelope({ value: null }),
        historyDay: Core.defaultEnvelope({ date: null, dateBasis: 'local', source: 'recorded', channels: {}, highWater: {}, historyGeneration: 0 })
    });

    function chromeCall(api, method, ...args) {
        return new Promise((resolve, reject) => {
            let returned;
            try {
                returned = api[method](...args, (result) => {
                    const lastError = global.chrome && chrome.runtime && chrome.runtime.lastError;
                    if (lastError) reject(new Error(lastError.message));
                    else resolve(result);
                });
            } catch (error) {
                reject(error);
                return;
            }
            if (returned && typeof returned.then === 'function') returned.then(resolve, reject);
        });
    }

    function browserStorageArea(area) {
        return {
            get: (keys) => chromeCall(area, 'get', keys),
            set: (value) => chromeCall(area, 'set', value),
            remove: (keys) => chromeCall(area, 'remove', keys),
            getBytesInUse: typeof area.getBytesInUse === 'function'
                ? (keys) => chromeCall(area, 'getBytesInUse', keys)
                : async () => 0,
            quotaBytes: area.QUOTA_BYTES || Number.MAX_SAFE_INTEGER
        };
    }

    function createMemoryArea(seed = {}, quotaBytes = Number.MAX_SAFE_INTEGER) {
        const data = Core.clone(seed);
        return {
            async get(keys) {
                if (keys === null || keys === undefined) return Core.clone(data);
                const result = {};
                const list = Array.isArray(keys) ? keys : [keys];
                list.forEach((key) => { if (Core.own(data, key)) result[key] = Core.clone(data[key]); });
                return result;
            },
            async set(values) {
                const next = Object.assign({}, data, Core.clone(values));
                if (JSON.stringify(next).length > quotaBytes) throw new Error('QUOTA_BYTES exceeded');
                Object.assign(data, Core.clone(values));
            },
            async remove(keys) {
                (Array.isArray(keys) ? keys : [keys]).forEach((key) => delete data[key]);
            },
            async getBytesInUse() { return JSON.stringify(data).length; },
            quotaBytes,
            dump() { return Core.clone(data); }
        };
    }

    function createStore(options = {}) {
        const local = options.local || (global.chrome && chrome.storage && browserStorageArea(chrome.storage.local));
        const session = options.session || (global.chrome && chrome.storage && chrome.storage.session
            ? browserStorageArea(chrome.storage.session) : createMemoryArea());
        const now = options.now || Date.now;
        const randomId = options.randomId || (() => `${now()}-${Math.random().toString(36).slice(2, 12)}`);
        const broadcast = options.broadcast || (async () => {});
        // Injected by the background so an ownership transfer can actually ask
        // the previous owner to pause. Returns true only on acknowledgement.
        const requestPause = options.requestPause || (async () => false);
        const navigate = options.navigate || (async () => false);
        const liveTargets = new Map();
        let mutationChain = Promise.resolve();
        let migrationPromise = null;

        if (!local) throw new Error('A local storage adapter is required');

        function serialize(work) {
            const run = mutationChain.then(work, work);
            mutationChain = run.catch(() => {});
            return run;
        }

        // Idempotent, crash-safe, non-destructive migration from legacy pro* keys
        // to ta* keys across local and session storage areas. Verifies each copied
        // key by reading it back and never deletes legacy keys.
        async function migrateAreaPairs(area, pairs) {
            const migrated = [];
            if (!pairs.length) return migrated;
            const allKeys = [];
            pairs.forEach(([oldKey, newKey]) => { allKeys.push(oldKey, newKey); });
            const existing = await area.get(allKeys);
            const writes = {};
            const pendingKeys = [];
            for (const [oldKey, newKey] of pairs) {
                if (Core.own(existing, newKey) && existing[newKey] !== undefined) continue;
                if (Core.own(existing, oldKey) && existing[oldKey] !== undefined) {
                    writes[newKey] = Core.clone(existing[oldKey]);
                    pendingKeys.push(newKey);
                }
            }
            if (!pendingKeys.length) return migrated;
            await area.set(writes);
            const verified = await area.get(pendingKeys);
            for (const key of pendingKeys) {
                if (Core.own(verified, key) && verified[key] !== undefined) migrated.push(key);
            }
            return migrated;
        }

        async function runLegacyMigration() {
            const localPairs = [
                ...Object.keys(DURABLE).map((name) => [LEGACY_DURABLE[name], DURABLE[name]]),
                [LEGACY_AUX_LOCAL.usageHighWater, AUX_LOCAL.usageHighWater],
                [LEGACY_AUX_LOCAL.legacySnapshotAt, AUX_LOCAL.legacySnapshotAt]
            ];
            const allLocal = await local.get(null);
            for (const key of Object.keys(allLocal || {})) {
                if (key.startsWith(LEGACY_HISTORY_PREFIX)) {
                    localPairs.push([key, `${HISTORY_PREFIX}${key.slice(LEGACY_HISTORY_PREFIX.length)}`]);
                } else if (key.startsWith(LEGACY_HISTORY_LEGACY_PREFIX)) {
                    localPairs.push([key, `${HISTORY_LEGACY_PREFIX}${key.slice(LEGACY_HISTORY_LEGACY_PREFIX.length)}`]);
                }
            }
            const sessionPairs = Object.keys(SESSION).map((name) => [LEGACY_SESSION[name], SESSION[name]]);
            const migratedLocal = await migrateAreaPairs(local, localPairs);
            const migratedSession = await migrateAreaPairs(session, sessionPairs);
            const migratedKeys = migratedLocal.concat(migratedSession);
            const markerExisting = await local.get([MIGRATION_KEY]);
            if (migratedKeys.length > 0 || !Core.own(markerExisting, MIGRATION_KEY)) {
                const prev = Core.isPlainObject(markerExisting[MIGRATION_KEY]) ? markerExisting[MIGRATION_KEY] : null;
                const combined = Array.from(new Set([...(prev && Array.isArray(prev.migratedKeys) ? prev.migratedKeys : []), ...migratedKeys]));
                await local.set({
                    [MIGRATION_KEY]: {
                        version: Core.VERSION,
                        completedAt: now(),
                        migratedKeys: combined
                    }
                });
            }
            return { migratedKeys, localCount: migratedLocal.length, sessionCount: migratedSession.length };
        }

        function ensureMigrated() {
            if (!migrationPromise) {
                migrationPromise = serialize(() => runLegacyMigration()).catch((err) => {
                    migrationPromise = null;
                    throw err;
                });
            }
            return migrationPromise;
        }

        function targetKey(target) {
            return target ? `${target.tabId}:${target.frameId}:${target.controllerId}` : '';
        }

        function deriveContentTarget(sender, payload) {
            if (!sender || !sender.tab || !Number.isSafeInteger(sender.tab.id) || !Number.isSafeInteger(sender.frameId)) return null;
            const target = {
                tabId: sender.tab.id,
                frameId: sender.frameId,
                controllerId: payload.controllerId,
                videoGeneration: payload.videoGeneration
            };
            if (typeof sender.documentId === 'string' && sender.documentId) target.documentId = sender.documentId;
            return Core.validateTarget(target);
        }

        function isLiveTarget(target) {
            if (!target) return false;
            const live = liveTargets.get(targetKey(target));
            if (!live || live.target.videoGeneration !== target.videoGeneration) return false;
            if (target.documentId && live.target.documentId && target.documentId !== live.target.documentId) return false;
            return true;
        }

        // A key carries the controllerId, which is new for every document, so a
        // tab that is reloaded leaves its previous entry behind until the tab
        // closes. Each entry holds a cloned snapshot, so they are evicted on
        // age as well: any controller that has not reported in this long has
        // been replaced or gone away.
        const TARGET_TTL_MS = 10 * 60 * 1000;

        function evictStaleTargets(at) {
            for (const [key, value] of liveTargets) {
                if (at - value.seenAt > TARGET_TTL_MS) liveTargets.delete(key);
            }
        }

        function noteTarget(target, payload) {
            const key = targetKey(target);
            const previous = liveTargets.get(key);
            if (previous && payload.sequence <= previous.sequence) return false;
            const at = now();
            // A frame runs one player at a time. A new controller there means
            // the page reloaded, and the old one would still offer the video
            // the tab used to show.
            for (const [otherKey, value] of liveTargets) {
                if (otherKey !== key && value.target.tabId === target.tabId && value.target.frameId === target.frameId) liveTargets.delete(otherKey);
            }
            liveTargets.set(key, { target: Core.clone(target), sequence: payload.sequence, seenAt: at, snapshot: Core.clone(payload) });
            evictStaleTargets(at);
            return true;
        }

        async function safeRead(area, key, fallbackName) {
            const raw = (await area.get([key]))[key];
            if (raw === undefined) return { state: 'default', value: Core.clone(DEFAULTS[fallbackName]) };
            const checked = Core.validateStoredEnvelope(raw);
            if (checked.state === 'valid') {
                if (fallbackName === 'bookmarks' && !Core.validateBookmarkCollection({ items: checked.value.items })) {
                    return { state: 'corrupt', value: Core.clone(DEFAULTS.bookmarks), original: Core.clone(raw) };
                }
                return { state: 'valid', value: checked.value };
            }
            return { state: checked.state, value: Core.clone(DEFAULTS[fallbackName]), original: checked.original };
        }

        async function preserveCorrupt(area, key, original) {
            if (original === undefined) return;
            const recoveryKey = `proRecovery:${key}:${now()}`;
            try { await area.set({ [recoveryKey]: original }); } catch (e) { /* never destroy the source */ }
        }

        async function checkedWrite(area, key, value) {
            const serialized = JSON.stringify(value);
            if (serialized.length > 5 * 1024 * 1024) throw new Error('record too large');
            const used = await area.getBytesInUse(null);
            if (Number.isFinite(area.quotaBytes) && used + serialized.length > area.quotaBytes) throw new Error('quota exceeded');
            await area.set({ [key]: value });
        }

        function requireExpected(message, revision) {
            return Core.own(message, 'expectedRevision') && message.expectedRevision === revision;
        }

        async function mutate(name, message, transform, area = local) {
            const key = area === session ? SESSION[name] : DURABLE[name];
            const current = await safeRead(area, key, name);
            if (current.state === 'future') return Core.error('SAVE_FAILED', current.original && current.original.revision);
            if (!requireExpected(message, current.value.revision)) {
                return Core.error('STALE_REVISION', current.value.revision, Core.clone(current.value));
            }
            const patch = transform(Core.clone(current.value));
            if (!patch) return Core.error('INVALID_INPUT', current.value.revision);
            const next = Core.nextRevision(current.value, patch, now());
            try {
                if (current.state === 'corrupt') await preserveCorrupt(area, key, current.original);
                await checkedWrite(area, key, next);
            } catch (e) {
                return Core.error('SAVE_FAILED', current.value.revision);
            }
            await broadcast({ action: Core.ACTIONS.listeningStateChanged, scope: name, revision: next.revision });
            return { ok: true, revision: next.revision, data: Core.clone(next) };
        }

        async function snapshot() {
            await ensureMigrated();
            const names = Object.keys(DURABLE);
            const entries = await Promise.all(names.map(async (name) => [name, await safeRead(local, DURABLE[name], name)]));
            const timer = await safeRead(session, SESSION.timers, 'timers');
            const lease = await safeRead(session, SESSION.queueLease, 'queueLease');
            const data = {};
            const recovery = {};
            entries.forEach(([name, result]) => {
                data[name] = result.value;
                if (result.state === 'corrupt' || result.state === 'future') recovery[name] = result.state;
            });
            data.timers = timer.value;
            data.queueLease = lease.value;
            data.capabilities = Object.fromEntries(Core.CAPABILITIES.map((key) => [key, { available: true }]));
            data.recovery = recovery;
            data.targets = Array.from(liveTargets.values()).map((entry) => Core.clone(entry));
            return data;
        }

        async function automationFor(metadata) {
            const rulesState = await safeRead(local, DURABLE.rules, 'rules');
            const speedsState = await safeRead(local, DURABLE.channelSpeeds, 'channelSpeeds');
            const rule = Core.matchRule(rulesState.value.items, metadata);
            const channelSpeed = metadata.channelId
                ? speedsState.value.items.find((item) => item.enabled && item.channelId === metadata.channelId) || null
                : null;
            return { available: true, rule, channelSpeed: Core.clone(channelSpeed) };
        }

        async function audioFor() {
            const state = await safeRead(local, DURABLE.audioProfile, 'audioProfile');
            return { available: true, value: Core.clone(state.value.value) };
        }

        async function liveAudioStyleFor() {
            // Development builds before the feature split persisted this value
            // in the audio profile. Honor that retained choice until the reader
            // saves the dedicated control, without writing on their behalf.
            const raw = await local.get([DURABLE.liveAudioStyle, DURABLE.audioProfile]);
            if (raw[DURABLE.liveAudioStyle] === undefined) {
                const legacyStyle = raw[DURABLE.audioProfile] && raw[DURABLE.audioProfile].value && raw[DURABLE.audioProfile].value.visualization;
                if (typeof legacyStyle === 'string') {
                    const migrated = Core.validateLiveAudioStyle({ style: legacyStyle });
                    if (migrated) return { available: true, value: migrated };
                }
            }
            const state = await safeRead(local, DURABLE.liveAudioStyle, 'liveAudioStyle');
            return { available: true, value: Core.clone(state.value.value) };
        }

        function pruneLegacyLogs(logs, referenceDate) {
            const cutoff = new Date(`${referenceDate}T00:00:00Z`);
            cutoff.setUTCDate(cutoff.getUTCDate() - 89);
            const cutoffKey = cutoff.toISOString().slice(0, 10);
            const next = {};
            Object.keys(logs || {}).forEach((date) => {
                if (Core.validDate(date) && date >= cutoffKey && Number.isFinite(logs[date]) && logs[date] >= 0) next[date] = logs[date];
            });
            return next;
        }

        async function recordUsage(payload) {
            return serialize(async () => {
                const keys = ['statsLogs', 'activeLogs', 'savingsLogs', 'freeLifetimeTotals', AUX_LOCAL.usageHighWater];
                const stored = await local.get(keys);
                const highWater = Core.isPlainObject(stored[AUX_LOCAL.usageHighWater]) ? stored[AUX_LOCAL.usageHighWater] : {};
                const last = Number.isSafeInteger(highWater[payload.streamId]) ? highWater[payload.streamId] : -1;
                if (payload.sequence <= last) {
                    const seenControl = (await safeRead(local, DURABLE.historyControl, 'historyControl')).value;
                    return { ok: true, revision: last, data: { duplicate: true, historyGeneration: seenControl.historyGeneration } };
                }
                const statsLogs = pruneLegacyLogs(stored.statsLogs || {}, payload.date);
                const activeLogs = pruneLegacyLogs(stored.activeLogs || {}, payload.date);
                const savingsLogs = pruneLegacyLogs(stored.savingsLogs || {}, payload.date);
                const sum = logs => Object.values(logs || {}).reduce((total, value) => total + (Number.isFinite(value) && value > 0 ? value : 0), 0);
                const previous = stored.freeLifetimeTotals;
                const validTotals = previous && ['listenedSeconds', 'activeSeconds', 'lowQualitySeconds'].every(key => Number.isFinite(previous[key]) && previous[key] >= 0);
                // Seed before pruning: retain every surviving older daily bucket.
                // Already discarded history cannot be reconstructed.
                const totals = validTotals ? Core.clone(previous) : {
                    listenedSeconds: sum(stored.statsLogs), activeSeconds: sum(stored.activeLogs),
                    lowQualitySeconds: sum(stored.savingsLogs), coverage: 'retained-history'
                };
                statsLogs[payload.date] = (statsLogs[payload.date] || 0) + payload.listenedSeconds;
                activeLogs[payload.date] = (activeLogs[payload.date] || 0) + payload.activeSeconds;
                savingsLogs[payload.date] = (savingsLogs[payload.date] || 0) + (payload.lowQualitySeconds || 0);
                totals.listenedSeconds += payload.listenedSeconds;
                totals.activeSeconds += payload.activeSeconds;
                totals.lowQualitySeconds += payload.lowQualitySeconds || 0;
                highWater[payload.streamId] = payload.sequence;
                try {
                    const write = { statsLogs, activeLogs, savingsLogs, freeLifetimeTotals: totals, [AUX_LOCAL.usageHighWater]: highWater };
                    const used = await local.getBytesInUse(null);
                    if (Number.isFinite(local.quotaBytes) && used + JSON.stringify(write).length > local.quotaBytes) {
                        throw new Error('quota exceeded');
                    }
                    // One storage.set commits aggregates and their deduplication
                    // high-water mark together; acknowledgement follows it.
                    await local.set(write);
                } catch (e) {
                    return Core.error('SAVE_FAILED', last < 0 ? 0 : last);
                }

                // Detailed history is a separate opt-in dataset. A failure here
                // never rolls back the core daily totals that were just committed.
                const control = (await safeRead(local, DURABLE.historyControl, 'historyControl')).value;
                let detail = { recorded: false, reason: 'disabled' };
                if (control.enabled === true) {
                    const expected = control.historyGeneration;
                    if (Core.own(payload, 'historyGeneration') && payload.historyGeneration !== expected) {
                        detail = { recorded: false, reason: 'stale_generation' };
                    } else {
                        try { detail = await recordDetailedSegment(payload, control); } catch (e) { detail = { recorded: false, reason: 'save_failed' }; }
                    }
                }
                return {
                    ok: true, revision: payload.sequence,
                    data: { duplicate: false, detail, historyGeneration: control.historyGeneration }
                };
            });
        }

        async function reconcileTimerTarget(target, playerPayload) {
            return serialize(async () => {
                const current = await safeRead(session, SESSION.timers, 'timers');
                if (current.state === 'future') return null;
                const items = Object.assign({}, current.value.items);
                const timer = items[String(target.tabId)];
                if (!timer) return null;
                if (timer.target.frameId !== target.frameId) return null;
                // A new controller in the timer's frame is the same tab after a
                // reload (a queue advance, or the reader refreshing). Its video
                // generation restarts, so the video id says whether the video
                // changed. Without this the timer keeps addressing a document
                // that no longer exists and never stops anything.
                const reloaded = timer.target.controllerId !== target.controllerId
                    || Boolean(timer.target.documentId && target.documentId && timer.target.documentId !== target.documentId);
                const videoId = playerPayload.metadata.videoId || null;
                // A snapshot can precede the page's metadata, so the video id
                // decides when both sides know it and the generation otherwise.
                const videoChanged = timer.videoId && videoId
                    ? timer.videoId !== videoId
                    : !reloaded && timer.target.videoGeneration !== target.videoGeneration;
                const playlistChanged = timer.playlistId !== (playerPayload.metadata.playlistId || null);
                let changed = false;
                if (timer.mode === 'video' && videoChanged) {
                    delete items[String(target.tabId)];
                    changed = true;
                } else if (timer.mode === 'playlist' && videoChanged && playlistChanged) {
                    delete items[String(target.tabId)];
                    changed = true;
                } else if (reloaded || timer.target.videoGeneration !== target.videoGeneration) {
                    timer.target = Core.clone(target);
                    if (videoId) timer.videoId = videoId;
                    items[String(target.tabId)] = timer;
                    changed = true;
                }
                if (!changed) return sameTarget(timer.target, target) ? Core.clone(timer) : null;
                const next = Core.nextRevision(current.value, { items }, now());
                try { await checkedWrite(session, SESSION.timers, next); } catch (e) { return null; }
                await broadcast({ action: Core.ACTIONS.listeningStateChanged, scope: 'timers', revision: next.revision });
                const kept = items[String(target.tabId)];
                return kept ? Core.clone(kept) : null;
            });
        }

        function localToday() {
            const at = new Date(now());
            const offset = at.getTimezoneOffset() * 60000;
            return new Date(at.getTime() - offset).toISOString().slice(0, 10);
        }

        function historyKey(date) {
            return `${HISTORY_PREFIX}${date}`;
        }

        // chrome.storage has no prefix query, so enumerating history means
        // deserializing the whole local area. Callers that need both the sweep
        // and the report therefore enumerate once and pass the result down.
        async function readHistoryRecords() {
            const all = await local.get(null);
            const records = new Map();
            Object.keys(all).forEach((key) => { if (isHistoryKey(key)) records.set(key, all[key]); });
            return records;
        }

        function historyDaysFrom(records) {
            return Array.from(records.values())
                .filter((record) => Core.validateStoredEnvelope(record).state === 'valid')
                .map(Core.validateHistoryDay)
                .filter(Boolean);
        }

        // Retention runs on every recording, query, startup and maintenance pass.
        // Nothing unexpired is evicted.
        // Pruned keys are dropped from the caller's map so a shared enumeration
        // cannot report a row this pass just deleted.
        async function pruneHistory(today = localToday(), records = null) {
            const entries = records || await readHistoryRecords();
            const expired = Array.from(entries.keys())
                .filter((key) => !Core.isRetained(historyDateOf(key), today));
            if (!expired.length) return 0;
            expired.forEach((key) => entries.delete(key));
            await local.remove(expired);
            return expired.length;
        }

        // First opt-in only: snapshot the legacy UTC daily totals once, as
        // unknown attribution, up to the cutover instant. Re-enabling later must
        // never snapshot them again, and core totals are never summed over
        // detailed rows.
        async function migrateLegacyHistory(cutoverAt) {
            const stored = await local.get(['statsLogs']);
            const logs = Core.isPlainObject(stored.statsLogs) ? stored.statsLogs : {};
            const today = localToday();
            const writes = {};
            Object.keys(logs).forEach((date) => {
                const seconds = logs[date];
                if (!Core.validDate(date) || !Number.isFinite(seconds) || seconds <= 0) return;
                if (!Core.isRetained(date, today)) return;
                writes[`${HISTORY_LEGACY_PREFIX}${date}`] = Core.nextRevision(Core.defaultEnvelope({}), {
                    date,
                    dateBasis: 'legacy-utc',
                    source: 'legacy',
                    channels: { [Core.UNKNOWN_CHANNEL_KEY]: { channelId: null, displayName: null, listenedSeconds: seconds } },
                    highWater: {},
                    historyGeneration: 0
                }, now());
            });
            writes[AUX_LOCAL.legacySnapshotAt] = cutoverAt;
            await local.set(writes);
            return Object.keys(writes).length - 1;
        }

        async function setHistoryEnabled(message, payload) {
            const cutoverAt = new Date(now()).toISOString();
            let migrate = false;
            const result = await mutate('historyControl', message, (state) => {
                // The serialized accumulator has already committed every
                // acknowledged pre-cutover segment, so no interval overlaps the
                // snapshot this transition takes.
                migrate = payload.enabled === true && !state.legacySnapshotAt;
                if (!payload.enabled) return { enabled: false };
                return {
                    enabled: true,
                    cutoverAt: state.cutoverAt || cutoverAt,
                    legacySnapshotAt: state.legacySnapshotAt || cutoverAt
                };
            }, local);
            if (result.ok && migrate) {
                try { await migrateLegacyHistory(cutoverAt); } catch (e) { /* the opt-in itself is committed */ }
                await pruneHistory();
            }
            return result;
        }

        async function clearDetailedHistory(message) {
            // Deletes detailed records and the legacy snapshot only. Free
            // statsLogs/activeLogs and every unrelated listening record are untouched.
            const all = await local.get(null);
            const keys = Object.keys(all).filter(isHistoryKey);
            keys.push(AUX_LOCAL.legacySnapshotAt);
            const result = await mutate('historyControl', message, (state) => ({
                enabled: false,
                cutoverAt: null,
                // Kept, so turning history back on later does not re-import the
                // core daily totals the reader has just asked to delete.
                legacySnapshotAt: state.legacySnapshotAt || null,
                coverageIntervals: [],
                gaps: [],
                historyGeneration: state.historyGeneration + 1
            }), local, null);
            if (result.ok) await local.remove(keys);
            return result;
        }

        async function runHistoryQuery(range) {
            const today = localToday();
            // One enumeration serves both the sweep and the report. Doing them
            // separately deserialized every stored record twice per query.
            const records = await readHistoryRecords();
            await pruneHistory(today, records);
            const days = historyDaysFrom(records);
            const control = (await safeRead(local, DURABLE.historyControl, 'historyControl')).value;
            const goalState = (await safeRead(local, DURABLE.goal, 'goal')).value;
            const result = Core.queryHistory(days, range, today);
            if (!result) return Core.error('INVALID_INPUT');
            return {
                ok: true,
                revision: control.revision,
                data: Object.assign({}, result, {
                    today,
                    enabled: control.enabled === true,
                    historyGeneration: control.historyGeneration,
                    coverageGaps: Core.coverageGaps(result, control),
                    goal: Core.goalProgress(goalState.value, days, today)
                })
            };
        }

        // One day envelope carries its aggregate and its consumed sequence, so a
        // retried delivery is idempotent and a lost acknowledgement cannot
        // double-count.
        async function recordDetailedSegment(payload, control) {
            const localDate = payload.localDate;
            if (!Core.validDate(localDate)) return { recorded: false, reason: 'no_local_date' };
            const today = localToday();
            if (!Core.isRetained(localDate, today)) return { recorded: false, reason: 'expired' };
            if (control.cutoverAt && new Date(control.cutoverAt).getTime() > now()) return { recorded: false, reason: 'pre_cutover' };
            const key = historyKey(localDate);
            const current = await safeRead(local, key, 'historyDay');
            const base = current.state === 'valid' && Core.validateHistoryDay(current.value)
                ? current.value
                : Core.defaultEnvelope({
                    date: localDate, dateBasis: 'local', source: 'recorded',
                    channels: {}, highWater: {}, historyGeneration: control.historyGeneration
                });
            if (current.state === 'future') return { recorded: false, reason: 'future_schema' };
            const highWater = Object.assign({}, base.highWater);
            const seen = Number.isSafeInteger(highWater[payload.streamId]) ? highWater[payload.streamId] : -1;
            if (payload.sequence <= seen) return { recorded: false, reason: 'duplicate' };
            const channels = Core.addChannelSeconds(base.channels, payload.channelId, payload.channelName, payload.listenedSeconds);
            if (!channels) return { recorded: false, reason: 'invalid' };
            highWater[payload.streamId] = payload.sequence;
            const next = Core.nextRevision(base, {
                date: localDate, dateBasis: 'local', source: base.source === 'legacy' ? 'legacy' : 'recorded',
                channels, highWater, historyGeneration: control.historyGeneration
            }, now());
            await checkedWrite(local, key, next);
            return { recorded: true, date: localDate };
        }

        function sameTarget(a, b) {
            return Boolean(a && b) && targetKey(a) === targetKey(b);
        }

        // Where the queue continues after an entry. An entry removed from the
        // queue hands its place to the successor removeQueueEntry recorded.
        function queueSuccessor(queue, entryId) {
            if (queue.entries.some((entry) => entry.entryId === entryId)) return Core.nextQueueEntry(queue, entryId);
            const handoff = queue.entries.find((entry) => entry.entryId === queue.nextEntryId);
            return handoff ? Core.clone(handoff) : null;
        }

        // The entry a resume plays: the saved position, else the successor of a
        // removed current entry, else the top of the queue.
        function queueResumeEntry(queue) {
            const byId = (id) => queue.entries.find((entry) => entry.entryId === id);
            const entry = byId(queue.currentEntryId) || byId(queue.nextEntryId) || queue.entries[0];
            return entry ? Core.clone(entry) : null;
        }

        // Only an explicit resume or skip creates ownership, and a transfer must
        // revoke the previous lease first: either the old owner acknowledges the
        // pause, or its target is confirmed gone. A refused acknowledgement must
        // never allow a competing start.
        async function grantQueueLease(message, advanceCursor) {
            const current = await safeRead(session, SESSION.queueLease, 'queueLease');
            const previous = current.value.value;
            if (previous && previous.state === 'active' && !sameTarget(previous.ownerTarget, message.target)) {
                if (isLiveTarget(previous.ownerTarget)) {
                    const acknowledged = await requestPause(previous.ownerTarget, previous.epoch);
                    if (!acknowledged) return Core.error('STALE_TARGET', current.value.revision);
                }
            }
            const queueState = await safeRead(local, DURABLE.queue, 'queue');
            const queue = queueState.value;
            // A finished queue does not replay its last entry: it continues
            // with anything added since, or starts over from the top.
            const finished = Boolean(previous && previous.state === 'stopped');
            const startEntry = advanceCursor && queue.currentEntryId
                ? queueSuccessor(queue, queue.currentEntryId)
                : finished
                    ? (queueSuccessor(queue, queue.currentEntryId) || (queue.entries[0] ? Core.clone(queue.entries[0]) : null))
                    : queueResumeEntry(queue);
            if (!startEntry) return Core.error('INVALID_INPUT', current.value.revision);
            const epoch = (previous && Number.isSafeInteger(previous.epoch) ? previous.epoch : 0) + 1;
            const navigationToken = `nav-${epoch}-${randomId()}`;

            // Persist the cursor BEFORE navigating, so a crash between the two
            // resumes at the right entry instead of restarting the queue.
            const cursorWrite = Core.nextRevision(queue, {
                currentEntryId: startEntry.entryId,
                nextEntryId: (Core.nextQueueEntry(queue, startEntry.entryId) || { entryId: null }).entryId
            }, now());
            try { await checkedWrite(local, DURABLE.queue, cursorWrite); } catch (e) { return Core.error('SAVE_FAILED', queue.revision); }

            const lease = Core.nextRevision(current.value, {
                value: {
                    ownerTarget: Core.clone(message.target),
                    epoch,
                    state: 'active',
                    entryId: startEntry.entryId,
                    expectedNavigationToken: navigationToken,
                    lastConsumedCompletion: previous ? previous.lastConsumedCompletion || null : null
                }
            }, now());
            try { await checkedWrite(session, SESSION.queueLease, lease); } catch (e) { return Core.error('SAVE_FAILED', current.value.revision); }
            await broadcast({ action: Core.ACTIONS.listeningStateChanged, scope: 'queueLease', revision: lease.revision });
            await navigate(message.target, { epoch, entryId: startEntry.entryId, videoId: startEntry.videoId, navigationToken });
            return { ok: true, revision: lease.revision, data: Core.clone(lease) };
        }

        async function pauseQueueLease(message, reason = 'paused') {
            return mutate('queueLease', message, (state) => {
                const previous = state.value;
                if (!previous) return { value: null };
                return { value: Object.assign({}, previous, { state: reason, expectedNavigationToken: null }) };
            }, session, null);
        }

        async function queueLeaseOperation(message) {
            if (message.operation === 'queuePause') return pauseQueueLease(message);
            return grantQueueLease(message, message.operation === 'queueSkip');
        }

        // Exactly one completion advances the queue. A replay, a stale epoch, or
        // a completion from a controller that is not the owner is consumed
        // without moving the cursor.
        async function consumeQueueCompletion(target, payload) {
            return serialize(async () => {
                const current = await safeRead(session, SESSION.queueLease, 'queueLease');
                const lease = current.value.value;
                if (!lease || lease.state !== 'active') return { ok: true, revision: 0, data: { advanced: false, reason: 'no_owner' } };
                if (!sameTarget(lease.ownerTarget, target) || lease.epoch !== payload.epoch) {
                    return { ok: true, revision: 0, data: { advanced: false, reason: 'stale_epoch' } };
                }
                const token = Core.completionToken(payload);
                if (lease.lastConsumedCompletion === token) {
                    return { ok: true, revision: 0, data: { advanced: false, reason: 'already_consumed' } };
                }
                const queueState = await safeRead(local, DURABLE.queue, 'queue');
                const queue = queueState.value;
                const advance = payload.reason === 'ended';
                const next = advance ? queueSuccessor(queue, lease.entryId) : null;
                const navigationToken = next ? `nav-${lease.epoch}-${randomId()}` : null;

                if (next) {
                    const cursorWrite = Core.nextRevision(queue, {
                        currentEntryId: next.entryId,
                        nextEntryId: (Core.nextQueueEntry(queue, next.entryId) || { entryId: null }).entryId
                    }, now());
                    try { await checkedWrite(local, DURABLE.queue, cursorWrite); } catch (e) { /* the lease still records the consumption */ }
                }
                const leaseWrite = Core.nextRevision(current.value, {
                    value: Object.assign({}, lease, {
                        lastConsumedCompletion: token,
                        entryId: next ? next.entryId : lease.entryId,
                        expectedNavigationToken: navigationToken,
                        // The final item stops; anything else that did not
                        // advance pauses and keeps its saved position.
                        state: next ? 'active' : (payload.reason === 'ended' ? 'stopped' : 'paused'),
                        pauseReason: next ? null : payload.reason
                    })
                }, now());
                try { await checkedWrite(session, SESSION.queueLease, leaseWrite); } catch (e) { return Core.error('SAVE_FAILED', current.value.revision); }
                await broadcast({ action: Core.ACTIONS.listeningStateChanged, scope: 'queueLease', revision: leaseWrite.revision });
                if (next) await navigate(target, { epoch: lease.epoch, entryId: next.entryId, videoId: next.videoId, navigationToken });
                return {
                    ok: true, revision: leaseWrite.revision,
                    data: { advanced: Boolean(next), reason: payload.reason, next: next ? Core.clone(next) : null, navigationToken }
                };
            });
        }

        // A queue-directed navigation reloads the page, so the owning tab comes
        // back with a new controller id. Re-point the lease at it when it landed
        // on the entry the queue expected, and pause otherwise.
        async function reconcileQueueTarget(target, playerPayload) {
            return serialize(async () => {
                const current = await safeRead(session, SESSION.queueLease, 'queueLease');
                const lease = current.value.value;
                if (!lease || lease.state !== 'active') return;
                if (!lease.ownerTarget || lease.ownerTarget.tabId !== target.tabId) return;
                if (lease.ownerTarget.controllerId === target.controllerId) return;

                const queueState = await safeRead(local, DURABLE.queue, 'queue');
                const expected = queueState.value.entries.find((entry) => entry.entryId === lease.entryId);
                const landed = Boolean(expected) && playerPayload.metadata.videoId === expected.videoId;
                const patch = landed
                    ? { value: Object.assign({}, lease, { ownerTarget: Core.clone(target), expectedNavigationToken: null }) }
                    : { value: Object.assign({}, lease, { state: 'paused', pauseReason: 'manualNavigation', expectedNavigationToken: null }) };
                const next = Core.nextRevision(current.value, patch, now());
                try { await checkedWrite(session, SESSION.queueLease, next); } catch (e) { return; }
                await broadcast({ action: Core.ACTIONS.listeningStateChanged, scope: 'queueLease', revision: next.revision });
                if (landed) {
                    // No videoId: the controller adopts the epoch and entry
                    // without navigating again.
                    await navigate(target, { epoch: lease.epoch, entryId: lease.entryId });
                }
            });
        }

        // Capture from the page timeline (the hovered moment or, through the
        // shortcut, the current one). The stored record is rebuilt here from
        // validated metadata, never taken as given.
        function appendBookmark(state, meta, seconds, note) {
            const collection = Core.validateBookmarkCollection({ items: state.items });
            if (!collection || collection.items.length >= Core.MAX_BOOKMARKS || !meta ||
                meta.finiteVideo !== true || !/^[A-Za-z0-9_-]{11}$/.test(meta.videoId || '') ||
                !Number.isFinite(seconds)) return null;
            const timestampSec = Math.floor(seconds);
            if (timestampSec < 0 || timestampSec > Core.MAX_BOOKMARK_SECONDS) return null;
            const createdAt = now();
            const item = {
                id: randomId(), videoId: meta.videoId, timestampSec,
                title: (meta.title || meta.videoId).trim().slice(0, Core.MAX_STRING),
                note, createdAt, updatedAt: createdAt
            };
            if (meta.channelId) item.channelId = meta.channelId;
            if (meta.channelName !== null && meta.channelName !== undefined) item.channelName = meta.channelName;
            const valid = Core.validateBookmark(item);
            return valid ? { items: collection.items.concat(valid) } : null;
        }

        async function dispatch(message, role, sender = {}) {
            await ensureMigrated();
            const envelope = Core.validateEnvelope(message);
            const requestId = message && typeof message.requestId === 'string' ? message.requestId.slice(0, 128) : '';
            if (!envelope.ok) return Core.response(requestId, Core.error(envelope.code));
            const definition = envelope.operation;
            if (role !== definition.role) return Core.response(message.requestId, Core.error('INVALID_INPUT'));
            const payload = Core.validatePayload(message.operation, message.payload);
            if (!payload) return Core.response(message.requestId, Core.error('INVALID_INPUT'));

            if (role === 'content') {
                const target = deriveContentTarget(sender, payload);
                if (!target) return Core.response(message.requestId, Core.error('STALE_TARGET'));
                if (message.target && targetKey(message.target) !== targetKey(target)) return Core.response(message.requestId, Core.error('STALE_TARGET'));
                if (message.operation === 'playerSnapshot') {
                    const firstSeen = !liveTargets.has(targetKey(target));
                    if (!noteTarget(target, payload)) return Core.response(message.requestId, Core.error('STALE_TARGET'));
                    const timer = await reconcileTimerTarget(target, payload);
                    await reconcileQueueTarget(target, payload);
                    // An open popup lists players; tell it one has appeared.
                    if (firstSeen) await broadcast({ action: Core.ACTIONS.listeningStateChanged, scope: 'targets', revision: payload.sequence });
                    const automation = await automationFor(payload.metadata);
                    const [audio, liveAudioStyle] = await Promise.all([audioFor(), liveAudioStyleFor()]);
                    return Core.response(message.requestId, { ok: true, revision: payload.sequence, data: { target, automation, audio, liveAudioStyle, timer } });
                }
                if (message.operation === 'playerBoundary') {
                    // A boundary timer has done its job once its boundary is
                    // reached. Left in place it would show as active and be
                    // handed back to the page if the tab reloads. This runs
                    // before the liveness check: the in-memory player list is
                    // empty whenever the worker has slept, which is exactly when
                    // a bedtime video ends. The sender is this tab's content
                    // script and must match the timer's own target.
                    const current = await safeRead(session, SESSION.timers, 'timers');
                    const timer = current.value.items[String(target.tabId)];
                    if (timer && timer.mode === payload.kind && sameTarget(timer.target, target)) {
                        await expireTimer(target.tabId, timer.timerId);
                    }
                    if (!isLiveTarget(target)) return Core.response(message.requestId, Core.error('STALE_TARGET'));
                    return Core.response(message.requestId, { ok: true, revision: payload.sequence, data: { accepted: true } });
                }
                if (message.operation === 'queueCompletion') {
                    if (!isLiveTarget(target)) return Core.response(message.requestId, Core.error('STALE_TARGET'));
                    return Core.response(message.requestId, await consumeQueueCompletion(target, payload));
                }
                if (message.operation === 'usageSegment') {
                    // Deliberately NOT gated on isLiveTarget. liveTargets is an
                    // in-memory map, so it is empty every time the worker wakes
                    // from suspension, and a tab playing with no user input
                    // sends no snapshot to repopulate it. Gating here therefore
                    // rejected the core statsLogs/activeLogs totals - a baseline
                    // feature - for the whole walk-away listening session. The
                    // sender is already proven to be this extension's content
                    // script on a YouTube tab, and recordUsage deduplicates on
                    // streamId plus a persisted sequence high-water mark, so
                    // replay and forgery stay covered without the liveness read.
                    return Core.response(message.requestId, await recordUsage(payload));
                }
            }

            if (message.target && !isLiveTarget(message.target)) return Core.response(message.requestId, Core.error('STALE_TARGET'));
            const targetOperations = ['setTimer', 'cancelTimer', 'queueResume', 'queueSkip', 'queuePause'];
            if (targetOperations.includes(message.operation) && !message.target) {
                return Core.response(message.requestId, Core.error('STALE_TARGET'));
            }
            if (message.operation === 'getSnapshot') return Core.response(message.requestId, { ok: true, revision: 0, data: await snapshot() });
            if (message.operation === 'queryHistory') return Core.response(message.requestId, await serialize(() => runHistoryQuery(payload)));
            if (message.operation === 'bookmarkOpen') {
                const current = await safeRead(local, DURABLE.bookmarks, 'bookmarks');
                const collection = Core.validateBookmarkCollection({ items: current.value.items });
                const bookmark = collection && collection.items.find((item) => item.id === payload.id);
                if (!bookmark) return Core.response(message.requestId, Core.error('INVALID_INPUT', current.value.revision));
                const url = Core.bookmarkUrl(bookmark);
                const opened = url && await navigate(message.target, { bookmark: true, url });
                return Core.response(message.requestId, opened
                    ? { ok: true, revision: current.value.revision, data: { bookmark: Core.clone(bookmark), url } }
                    : Core.error('CONTEXT_GONE', current.value.revision));
            }

            if (message.operation === 'pageBookmarkList') {
                const current = await safeRead(local, DURABLE.bookmarks, 'bookmarks');
                return Core.response(message.requestId, {
                    ok: true, revision: current.value.revision,
                    data: {
                        items: Core.bookmarksForVideo(current.value.items, payload.videoId),
                        canCreate: true
                    }
                });
            }

            const execute = async () => {
                switch (message.operation) {
                    case 'saveAudioProfile': return mutate('audioProfile', message, () => ({ value: payload }), local);
                    case 'deleteAudioProfile': return mutate('audioProfile', message, () => ({ value: Core.defaultAudioProfile() }));
                    case 'saveLiveAudioStyle': return mutate('liveAudioStyle', message, () => ({ value: payload }), local);
                    case 'deleteLiveAudioStyle': return mutate('liveAudioStyle', message, () => ({ value: Core.defaultLiveAudioStyle() }));
                    case 'saveRules': return mutate('rules', message, () => ({ items: payload.items }), local);
                    case 'deleteRule': return mutate('rules', message, (state) => ({ items: state.items.filter((item) => item.id !== payload.id) }));
                    case 'setChannelSpeed': return mutate('channelSpeeds', message, (state) => {
                        const items = state.items.filter((item) => item.channelId !== payload.channelId);
                        items.push(payload);
                        return { items };
                    }, local);
                    case 'deleteChannelSpeed': return mutate('channelSpeeds', message, (state) => ({ items: state.items.filter((item) => item.channelId !== payload.id) }));
                    case 'setHistoryEnabled': return setHistoryEnabled(message, payload);
                    case 'clearHistory': return clearDetailedHistory(message);
                    case 'saveGoal': return mutate('goal', message, () => ({ value: payload }), local);
                    case 'deleteGoal': return mutate('goal', message, () => ({ value: null }));
                    case 'queueAdd': return mutate('queue', message, (state) => ({ entries: state.entries.concat({ entryId: randomId(), videoId: payload.videoId, title: payload.title }) }), local);
                    case 'queueReorder': return mutate('queue', message, (state) => Core.reorderQueue(state, payload.entryIds), local);
                    case 'queueRemove': return mutate('queue', message, (state) => Core.removeQueueEntry(state, payload.id), local);
                    case 'queueClear': return mutate('queue', message, () => ({ entries: [], currentEntryId: null, nextEntryId: null, removedCurrentVideoId: null }));
                    case 'bookmarkAdd': {
                        const existingState = await safeRead(local, DURABLE.bookmarks, 'bookmarks');
                        const existingCol = Core.validateBookmarkCollection({ items: existingState.value.items });
                        if (existingCol) {
                            const dup = existingCol.items.find((item) => item.videoId === payload.videoId && item.timestampSec === payload.timestampSec);
                            if (dup) {
                                return { ok: true, revision: existingState.value.revision, data: { duplicate: true, item: Core.clone(dup), items: Core.clone(existingCol.items) } };
                            }
                        }
                        const meta = {
                            videoId: payload.videoId,
                            title: payload.title,
                            channelName: payload.channelName || null,
                            channelId: payload.channelId || null,
                            finiteVideo: true
                        };
                        return mutate('bookmarks', message,
                            (state) => appendBookmark(state, meta, payload.timestampSec, payload.note || ''), local);
                    }
                    case 'pageBookmarkAdd': return mutate('bookmarks', message,
                        (state) => appendBookmark(state, payload.metadata, payload.timestampSec, payload.note), local);
                    case 'bookmarkEdit':
                    case 'pageBookmarkEdit': return mutate('bookmarks', message, (state) => {
                        const collection = Core.validateBookmarkCollection({ items: state.items });
                        if (!collection) return null;
                        const index = collection.items.findIndex((item) => item.id === payload.id);
                        if (index < 0) return null;
                        const items = collection.items.slice();
                        items[index] = Object.assign({}, items[index], { note: payload.note, updatedAt: now() });
                        return Core.validateBookmark(items[index]) ? { items } : null;
                    }, local);
                    case 'bookmarkDelete':
                    case 'pageBookmarkDelete': return mutate('bookmarks', message, (state) => {
                        const collection = Core.validateBookmarkCollection({ items: state.items });
                        return collection ? { items: collection.items.filter((item) => item.id !== payload.id) } : null;
                    });
                    case 'bookmarkDeleteVideo': return mutate('bookmarks', message, (state) => {
                        const collection = Core.validateBookmarkCollection({ items: state.items });
                        return collection ? { items: collection.items.filter((item) => item.videoId !== payload.videoId) } : null;
                    });
                    case 'bookmarkClear': return mutate('bookmarks', message, () => ({ items: [] }));
                    case 'setTimer': return mutate('timers', message, (state) => {
                        const live = liveTargets.get(targetKey(message.target));
                        const meta = live && live.snapshot && live.snapshot.metadata;
                        if (payload.mode === 'video' && (!meta || meta.finiteVideo !== true)) return null;
                        if (payload.mode === 'playlist' && (!meta || meta.finitePlaylist !== true || meta.queueOwned === true)) return null;
                        const tabId = String(message.target.tabId);
                        const timer = Object.assign({}, payload, {
                            timerId: randomId(), target: Core.clone(message.target), state: 'armed',
                            playlistId: (meta && meta.playlistId) || null,
                            videoId: (meta && meta.videoId) || null,
                            deadlineMs: payload.mode === 'duration' ? now() + payload.minutes * 60000 : undefined
                        });
                        return { items: Object.assign({}, state.items, { [tabId]: timer }) };
                    }, session);
                    case 'cancelTimer': return mutate('timers', message, (state) => {
                        const items = Object.assign({}, state.items);
                        if (message.target) delete items[String(message.target.tabId)];
                        return { items };
                    }, session);
                    case 'queueResume':
                    case 'queueSkip':
                    case 'queuePause': return queueLeaseOperation(message);
                    default: return Core.error('INVALID_INPUT');
                }
            };
            return Core.response(message.requestId, await serialize(execute));
        }

        function forgetTab(tabId) {
            for (const [key, value] of liveTargets) if (value.target.tabId === tabId) liveTargets.delete(key);
        }

        async function expireTimer(tabId, expectedTimerId) {
            return serialize(async () => {
                const current = await safeRead(session, SESSION.timers, 'timers');
                const items = Object.assign({}, current.value.items);
                const timer = items[String(tabId)];
                if (!timer || (expectedTimerId && timer.timerId !== expectedTimerId)) return false;
                delete items[String(tabId)];
                const next = Core.nextRevision(current.value, { items }, now());
                try { await checkedWrite(session, SESSION.timers, next); } catch (e) { return false; }
                await broadcast({ action: Core.ACTIONS.listeningStateChanged, scope: 'timers', revision: next.revision });
                return true;
            });
        }

        return Object.freeze({
            dispatch, snapshot, recordUsage, expireTimer, forgetTab, isLiveTarget, createMemoryArea,
            pruneHistory, runHistoryQuery, localToday, consumeQueueCompletion, ensureMigrated, _liveTargets: liveTargets
        });
    }

    let defaultStore = null;
    function getDefaultStore() {
        if (!defaultStore && global.chrome && chrome.storage) {
            defaultStore = createStore({
                broadcast: async (message) => {
                    if (!chrome.runtime || !chrome.runtime.id) return;
                    try { await chromeCall(chrome.runtime, 'sendMessage', message); } catch (e) { /* popup may be closed */ }
                },
                // Supplied by the background, which owns tab messaging. Absent
                // in tests and in any context without it, where a transfer then
                // refuses rather than starting a competing owner.
                requestPause: (target) => (typeof global.requestQueuePauseOnTarget === 'function'
                    ? global.requestQueuePauseOnTarget(target) : Promise.resolve(false)),
                navigate: async (target, instruction) => {
                    if (instruction && instruction.bookmark === true) {
                        return typeof global.openBookmarkInTarget === 'function'
                            ? global.openBookmarkInTarget(target, instruction.url) : false;
                    }
                    return typeof global.sendQueueStateToTarget === 'function'
                        ? global.sendQueueStateToTarget(target, instruction) : false;
                }
            });
        }
        return defaultStore;
    }

    global.TuneAudioStore = Object.freeze({
        DURABLE, LEGACY_DURABLE, SESSION, LEGACY_SESSION, AUX_LOCAL, LEGACY_AUX_LOCAL,
        MIGRATION_KEY, DEFAULTS, createMemoryArea, createStore, getDefaultStore
    });
})(globalThis);
