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

// Content-side target lifecycle, bridge validation, and playback arbitration.
(function initTuneAudioPlayback(global) {
    'use strict';

    if (global.TuneAudioPlayback) return;
    const Core = global.TuneAudioCore;
    if (!Core) throw new Error('TuneAudioCore must load before TuneAudioPlayback');

    const controllerId = `controller-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
    const correlationId = `corr-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
    let controller = null;
    let attached = false;
    let videoGeneration = 0;
    let sequence = 0;
    let bridgeGeneration = -1;
    let metadata = {};
    let lastVideoId = null;
    let stop = null;
    let observedVideo = null;
    let activeTimer = null;
    let timerTick = null;
    let fadeBaseline = null;
    // The last volume the fade itself set. Its volumechange event arrives as a
    // later task, so it is recognized by value rather than by a flag.
    let fadeApplied = null;
    // YouTube stores volume in whole percent and may write it back rounded,
    // so the fade's own value is recognized within this tolerance.
    const FADE_ECHO_TOLERANCE = 0.02;
    // Timers this page has already completed. The background keeps a duration
    // timer until its alarm fires, and a snapshot in between must not re-arm it.
    const completedTimerIds = new Set();
    let automation = { rule: null, channelSpeed: null, available: false };
    let appliedRule = null;
    let appliedChannelSpeed = null;
    // A channel speed outlives its video: it stays on the player until a
    // video without one hands back to the reader's own preference.
    let channelSpeedActive = false;
    let manualLatch = false;
    let queueEpoch = null;
    let queueEntryId = null;
    let queueNavigationToken = null;
    let queuePendingToken = null;
    let audioProfile = null;
    let liveAudioStyle = 'none';
    let audioHandle = null;
    let audioAttachReason = null;
    let audioAttachInFlight = false;
    let audioAttachInFlightGeneration = 0;
    let pendingGestureAttach = false;
    let lastNotifiedAudioStatus = null;
    const cleanup = [];
    const playerListeners = [];

    // Lets page UI (the timeline bookmarks) follow video and player changes
    // without a second bridge listener.
    function notifyPlayerListeners() {
        playerListeners.slice().forEach((listener) => {
            try { listener(); } catch (e) { /* one listener never blocks another */ }
        });
    }

    function onPlayerChange(listener) {
        if (typeof listener !== 'function') return () => {};
        playerListeners.push(listener);
        return () => {
            const index = playerListeners.indexOf(listener);
            if (index >= 0) playerListeners.splice(index, 1);
        };
    }

    function send(operation, payload, onResponse) {
        if (!global.chrome || !chrome.runtime || !chrome.runtime.id) return;
        try {
            chrome.runtime.sendMessage(Core.makeRequest(operation, payload), (response) => {
                void chrome.runtime.lastError;
                if (typeof onResponse === 'function' && response && response.ok) onResponse(response);
            });
        } catch (e) { /* extension context may have gone away */ }
    }

    function safePlaybackState() {
        const video = controller && controller.getVideo ? controller.getVideo() : null;
        if (!video) return null;
        return {
            paused: Boolean(video.paused),
            ended: Boolean(video.ended),
            currentTime: Number.isFinite(video.currentTime) ? video.currentTime : 0,
            duration: Number.isFinite(video.duration) ? video.duration : 0,
            volume: Number.isFinite(video.volume) ? video.volume : 1,
            muted: Boolean(video.muted),
            speed: Number.isFinite(video.playbackRate) ? video.playbackRate : 1
        };
    }

    // A single user action can fire several of the player events at once: a seek
    // is a pause and a play, a fade is a run of volumechange. Each snapshot costs
    // a runtime round trip and two storage reads in the service worker, so bursts
    // collapse into the one send that carries the settled state. Matches the
    // 250ms the core playback broadcast already uses.
    const SNAPSHOT_COALESCE_MS = 250;
    let snapshotTimer = null;

    function scheduleSnapshot() {
        if (snapshotTimer) return;
        snapshotTimer = setTimeout(() => {
            snapshotTimer = null;
            snapshot();
        }, SNAPSHOT_COALESCE_MS);
    }

    function cancelScheduledSnapshot() {
        if (!snapshotTimer) return;
        clearTimeout(snapshotTimer);
        snapshotTimer = null;
    }

    function snapshot() {
        cancelScheduledSnapshot();
        const playback = safePlaybackState();
        if (!playback) return;
        const generation = videoGeneration;
        send('playerSnapshot', {
            controllerId,
            videoGeneration,
            sequence: ++sequence,
            metadata: Core.validateMetadata(metadata) || {},
            playback
        }, (response) => {
            const data = response.data || {};
            applyAutomation(data.automation, generation);
            applyAudioProfile(data.audio, generation);
            applyLiveAudioStyle(data.liveAudioStyle, generation);
            adoptTimer(data.timer);
        });
    }

    // ===== Listening queue runtime (US6) =====

    function sendQueueCompletion(reason) {
        if (!queueEpoch || !queueEntryId) return;
        const payload = { controllerId, videoGeneration, epoch: queueEpoch, entryId: queueEntryId, reason };
        if (queueNavigationToken) payload.navigationToken = queueNavigationToken;
        send('queueCompletion', payload);
    }

    // A grant or an advance arrives with the entry it expects to play and the
    // token that marks that navigation as queue-directed.
    function applyQueueState(state) {
        if (!Core.isPlainObject(state)) {
            queueEpoch = null;
            queueEntryId = null;
            queueNavigationToken = null;
            queuePendingToken = null;
            return;
        }
        if (!Number.isSafeInteger(state.epoch) || state.epoch < 1) return;
        if (queueEpoch && state.epoch < queueEpoch) return;   // a revoked lease cannot navigate
        queueEpoch = state.epoch;
        queueEntryId = state.entryId || null;
        queueNavigationToken = state.navigationToken || null;
        if (state.videoId && state.navigationToken && controller && typeof controller.navigateTo === 'function') {
            if (metadata.videoId === state.videoId) return;    // already on the right video
            queuePendingToken = state.navigationToken;
            if (!controller.navigateTo(state.videoId)) {
                queuePendingToken = null;
                sendQueueCompletion('unavailable');
            }
        }
    }

    // A video change that this queue did not ask for is a manual navigation: it
    // pauses ownership and leaves the saved position where it was.
    function noteVideoChange() {
        if (!queueEpoch) return;
        if (queuePendingToken) { queuePendingToken = null; return; }
        sendQueueCompletion('manualNavigation');
        queueEpoch = null;
        queueEntryId = null;
        queueNavigationToken = null;
    }

    // Rules and channel speed are advisory. A manual choice on the current video,
    // a newer video generation, or lost access all cancel a pending application,
    // and neither path ever writes the global mode or speed preference.
    function applyAutomation(next, generation) {
        if (!Core.isPlainObject(next) || next.available !== true) return;
        if (generation !== videoGeneration || !controller) return;
        automation = { available: true, rule: next.rule || null, channelSpeed: next.channelSpeed || null };
        if (manualLatch) return;
        // Every play, pause, volume and rate event brings a fresh answer. A
        // rule acts once per video: re-entering enable/disable on each of them
        // rebuilt the overlay, re-injected the page hook and reset quality.
        if (automation.rule && !(appliedRule && appliedRule.id === automation.rule.id && appliedRule.action === automation.rule.action)) {
            appliedRule = Core.clone(automation.rule);
            controller.setMode(automation.rule.action === 'audioOn', 'automation');
        }
        const speed = automation.channelSpeed;
        if (speed && speed.enabled === true && Number.isFinite(speed.speed)) {
            appliedChannelSpeed = Core.clone(speed);
            channelSpeedActive = true;
            controller.setSpeed(speed.speed, 'automation');
        } else if (channelSpeedActive && metadata.channelId && typeof controller.restoreGlobalSpeed === 'function') {
            // Only once the channel is known: the first metadata after a
            // navigation can lack it, and restoring then would flicker the
            // speed on a channel that does have one.
            channelSpeedActive = false;
            controller.restoreGlobalSpeed();
        }
    }

    function getAudioEngineStatus() {
        const video = controller && controller.getVideo ? controller.getVideo() : null;
        const existing = video && global.TuneAudioEngine ? TuneAudioEngine.getHandle(video) : null;
        const contextState = global.TuneAudioEngine && typeof TuneAudioEngine.getContextState === 'function'
            ? TuneAudioEngine.getContextState()
            : 'uninitialized';
        const enhancementWanted = Boolean(audioProfile && audioProfile.enabled && !audioProfile.bypass);

        let status = 'disabled';
        if (!enhancementWanted) {
            status = 'disabled';
        } else if (!global.TuneAudioEngine || !global.TuneAudioEngine.available) {
            status = 'unsupported';
        } else if (audioAttachInFlight) {
            status = 'connecting';
        } else if (existing) {
            const st = existing.getState ? existing.getState() : { bypassed: true, contextState };
            const ctxState = st.contextState || contextState;
            if (ctxState === 'running' && !st.bypassed) status = 'active';
            else if (ctxState === 'suspended') status = 'suspended';
            else if (ctxState === 'closed') status = 'unsupported';
            else status = 'disabled';
        } else if (audioAttachReason === 'cross_origin_unknown') {
            status = 'cross_origin_unknown';
        } else if (audioAttachReason === 'web_audio_unavailable') {
            status = 'unsupported';
        } else if (audioAttachReason === 'source_attach_failed' || audioAttachReason === 'unknown_source') {
            status = 'error';
        } else if (audioAttachReason === 'missing_media' || audioAttachReason === 'media_not_ready') {
            status = 'connecting';
        } else {
            status = 'pending_gesture';
        }

        return {
            status,
            reason: audioAttachReason,
            contextState,
            attached: Boolean(existing),
            videoGeneration
        };
    }

    function notifyAudioStatusChanged(force = false) {
        const current = getAudioEngineStatus();
        const key = `${current.status}|${current.reason || ''}|${current.contextState}|${current.videoGeneration}`;
        if (!force && key === lastNotifiedAudioStatus) return;
        lastNotifiedAudioStatus = key;
        if (!global.chrome || !chrome.runtime || !chrome.runtime.id) return;
        try {
            chrome.runtime.sendMessage({ action: 'taAudioStatusChanged', controllerId, status: current }, () => {
                void chrome.runtime.lastError;
            });
        } catch (e) { /* popup may be closed */ }
    }

    function dryAudio(reason = null) {
        const video = controller && controller.getVideo ? controller.getVideo() : null;
        if (video && global.TuneAudioEngine) TuneAudioEngine.teardown(video);
        audioHandle = null;
        audioAttachReason = reason;
        pendingGestureAttach = false;
        notifyAudioStatusChanged();
    }

    async function attemptAudioAttach(options = {}) {
        const userGesture = options.userGesture === true;
        const generation = Number.isInteger(options.generation) ? options.generation : videoGeneration;
        const visualizationWanted = liveAudioStyle !== 'none';
        const enhancementWanted = Boolean(audioProfile && audioProfile.enabled && !audioProfile.bypass);
        if ((!enhancementWanted && !visualizationWanted) || !global.TuneAudioEngine || !controller) return;
        if (generation !== videoGeneration) return;
        const video = controller.getVideo();
        if (!video) {
            audioAttachReason = 'missing_media';
            notifyAudioStatusChanged();
            return;
        }
        if (audioAttachInFlight && audioAttachInFlightGeneration === generation) return;

        audioAttachInFlight = true;
        audioAttachInFlightGeneration = generation;
        notifyAudioStatusChanged();
        let result;
        try {
            result = await TuneAudioEngine.beginFeasibility(video, { userGesture });
        } catch (e) {
            result = { ok: false, reason: 'source_attach_failed' };
        } finally {
            if (audioAttachInFlightGeneration === generation) {
                audioAttachInFlight = false;
            }
        }

        if (generation !== videoGeneration || controller.getVideo() !== video) {
            if (result && result.ok && !result.reused && result.handle) result.handle.teardown();
            notifyAudioStatusChanged();
            return;
        }
        if (!result || !result.ok) {
            audioAttachReason = (result && result.reason) || 'source_attach_failed';
            pendingGestureAttach = audioAttachReason === 'resume_blocked' || audioAttachReason === 'page_gesture_required';
            notifyAudioStatusChanged();
            return;
        }
        audioHandle = result.handle;
        audioAttachReason = null;
        pendingGestureAttach = false;
        // Always apply the latest audioProfile (never a stale closure copy).
        const latestProfile = audioProfile || Core.defaultAudioProfile();
        audioHandle.setProfile(latestProfile);
        notifyAudioStatusChanged(true);
    }

    async function attachAudioFromGesture() {
        return attemptAudioAttach({ userGesture: true, generation: videoGeneration });
    }

    function applyAudioProfile(next, generation) {
        if (generation !== videoGeneration) return;
        const enhancementAllowed = Core.isPlainObject(next) && next.available === true;
        const profile = enhancementAllowed ? Core.validateAudioProfile(next.value) : Core.defaultAudioProfile();
        audioProfile = profile;
        if ((!profile || !profile.enabled || profile.bypass) && liveAudioStyle === 'none') {
            dryAudio(profile ? null : 'unavailable');
            return;
        }
        const video = controller && controller.getVideo ? controller.getVideo() : null;
        const existing = video && global.TuneAudioEngine ? TuneAudioEngine.getHandle(video) : null;
        const ctxState = global.TuneAudioEngine && typeof TuneAudioEngine.getContextState === 'function'
            ? TuneAudioEngine.getContextState()
            : 'uninitialized';
        if (existing && ctxState === 'running') {
            audioHandle = existing;
            audioAttachReason = null;
            pendingGestureAttach = false;
            audioHandle.setProfile(profile);
            notifyAudioStatusChanged(true);
            return;
        }
        // Attempt safe automatic attachment (userGesture: false); Audio Engine enforces
        // autoplay/running AudioContext and cross-origin safety before touching native audio.
        attemptAudioAttach({ userGesture: false, generation });
    }

    function applyLiveAudioStyle(next, generation) {
        if (generation !== videoGeneration) return;
        const available = Core.isPlainObject(next) && next.available === true;
        const value = available ? Core.validateLiveAudioStyle(next.value) : Core.defaultLiveAudioStyle();
        liveAudioStyle = value ? value.style : 'none';
        if (controller && typeof controller.setAudioVisualization === 'function') {
            controller.setAudioVisualization(liveAudioStyle);
        }
        const video = controller && controller.getVideo ? controller.getVideo() : null;
        const existing = video && global.TuneAudioEngine ? TuneAudioEngine.getHandle(video) : null;
        if (existing) {
            audioHandle = existing;
            audioHandle.setProfile(audioProfile || Core.defaultAudioProfile());
        } else if (liveAudioStyle !== 'none') {
            // Saving from the extension popup cannot manufacture a trusted page
            // gesture. The next normal YouTube click/key press attaches the
            // analyser and the selected style is already painted in the overlay.
            audioAttachReason = 'page_gesture_required';
        }
    }

    function bindVideo() {
        const video = controller && controller.getVideo ? controller.getVideo() : null;
        if (!video || video === observedVideo) return;
        if (observedVideo && global.TuneAudioEngine) TuneAudioEngine.teardown(observedVideo);
        audioHandle = null;
        observedVideo = video;
        const events = ['play', 'pause', 'loadedmetadata', 'durationchange', 'volumechange', 'ratechange'];
        // The fade changes volume four times a second for ten seconds. Its own
        // changes carry nothing the background needs, so they send nothing.
        const onPlayerEvent = (event) => {
            if (event && event.type === 'play' && (pendingGestureAttach || (!audioHandle && audioProfile && audioProfile.enabled && !audioProfile.bypass))) {
                attemptAudioAttach({ userGesture: false, generation: videoGeneration });
            }
            if (event && event.type === 'volumechange' && fadeApplied !== null &&
                Math.abs(video.volume - fadeApplied) < FADE_ECHO_TOLERANCE) return;
            scheduleSnapshot();
        };
        events.forEach((name) => video.addEventListener(name, onPlayerEvent));
        cleanup.push(() => events.forEach((name) => video.removeEventListener(name, onPlayerEvent)));
        const ended = () => {
            // An ad ending is not the end of the video: it neither completes a
            // timer nor advances the queue.
            if (adShowing()) return;
            // Timer stop always wins. The page bridge reports the same boundary
            // later, so an end-of-video timer completes here, before the queue
            // can be told to advance.
            if (activeTimer && activeTimer.mode === 'video') {
                const transition = Core.timerTransition(activeTimer, { type: 'boundary', kind: 'video', revision: activeTimer.revision }, Date.now());
                if (transition.action === 'stop') completeTimer(transition.reason);
            }
            if (stop) controller.pause(stop.reason, stop.generation);
            send('playerBoundary', {
                controllerId,
                videoGeneration,
                sequence: ++sequence,
                kind: 'video',
                token: `${controllerId}-${videoGeneration}`
            });
            if (!stop) sendQueueCompletion('ended');
        };
        video.addEventListener('ended', ended);
        cleanup.push(() => video.removeEventListener('ended', ended));
        const trackVolume = () => {
            if (!activeTimer || !activeTimer.fade) return;
            if (fadeApplied !== null && Math.abs(video.volume - fadeApplied) < FADE_ECHO_TOLERANCE) return;
            fadeBaseline = video.volume;
        };
        const explicitPlay = () => {
            if (!stop) return;
            if (autoplayGuarded()) {
                controller.pause(stop.reason, stop.generation);
                return;
            }
            restoreFade();
            clearStopLatch();
        };
        // Starting playback from the YouTube player is a trusted page gesture
        // on normal play paths. It gives a selected live style a second chance
        // to attach its analyser even when the reader configured it in the
        // extension popup rather than first clicking the page itself.
        const activateAudioOnPlay = (event) => {
            if (event && event.isTrusted === false) return;
            attachAudioFromGesture();
        };
        video.addEventListener('volumechange', trackVolume);
        video.addEventListener('play', explicitPlay);
        video.addEventListener('play', activateAudioOnPlay);
        cleanup.push(() => {
            video.removeEventListener('volumechange', trackVolume);
            video.removeEventListener('play', explicitPlay);
            video.removeEventListener('play', activateAudioOnPlay);
        });
        // A caller that follows this with its own snapshot supersedes the
        // scheduled one rather than adding a second send.
        scheduleSnapshot();
    }

    function bridgeKeysValid(value) {
        return Core.hasExactKeys(value,
            ['namespace', 'version', 'type', 'controllerId', 'videoGeneration', 'correlationId', 'payload'],
            ['namespace', 'version', 'type', 'controllerId', 'videoGeneration', 'correlationId', 'payload']);
    }

    function handleBridge(event) {
        if (event.source !== global || event.origin !== global.location.origin) return;
        const value = event.data;
        if (!bridgeKeysValid(value) || !Core.isBridgeNamespace(value.namespace) || value.version !== Core.VERSION) return;
        if (value.controllerId !== controllerId || value.correlationId !== correlationId) return;
        if (!Number.isSafeInteger(value.videoGeneration) || value.videoGeneration < bridgeGeneration) return;
        if (!['metadata', 'boundary', 'playerChanged', 'autoplayState'].includes(value.type) || !Core.isPlainObject(value.payload)) return;
        bridgeGeneration = value.videoGeneration;

        if (value.type === 'metadata') {
            const validated = Core.validateMetadata(value.payload);
            if (!validated) return;
            if (validated.videoId && validated.videoId !== lastVideoId) {
                lastVideoId = validated.videoId;
                videoGeneration++;
                // YouTube autoplay moving on after a timer stop keeps the stop
                // and pauses; a video the reader picked releases it.
                if (autoplayGuarded()) controller.pause(stop.reason, stop.generation);
                else if (stop) clearStopLatch();
                // A new video clears the manual latch and the previously applied
                // automatic choices; late metadata may still refine this one.
                manualLatch = false;
                appliedRule = null;
                appliedChannelSpeed = null;
                automation = { rule: null, channelSpeed: null, available: false };
                noteVideoChange();
            }
            metadata = validated;
            bindVideo();
            snapshot();
            notifyPlayerListeners();
        } else if (value.type === 'playerChanged') {
            bindVideo();
            snapshot();
            notifyPlayerListeners();
        } else if (value.type === 'boundary') {
            const kind = value.payload.kind;
            const token = value.payload.token;
            if (!['video', 'playlist'].includes(kind) || !Core.boundedString(token, 128)) return;
            if (activeTimer) {
                const transition = Core.timerTransition(activeTimer, { type: 'boundary', kind, revision: activeTimer.revision }, Date.now());
                if (transition.action === 'stop') completeTimer(transition.reason);
            }
            if (stop) controller.pause(stop.reason, stop.generation);
            send('playerBoundary', { controllerId, videoGeneration, sequence: ++sequence, kind, token });
        }
    }

    function restoreFade() {
        fadeApplied = null;
        if (fadeBaseline === null || !controller) return;
        controller.setVolume(fadeBaseline, 'fade');
        fadeBaseline = null;
    }

    function adShowing() {
        const doc = global.document;
        if (global.TuneAudioPlatform && typeof TuneAudioPlatform.isAdShowing === 'function') {
            return TuneAudioPlatform.isAdShowing(doc);
        }
        return Boolean(doc && typeof doc.querySelector === 'function' && doc.querySelector('.html5-video-player.ad-showing'));
    }

    // After an end-of-video stop, YouTube's own autoplay may start another
    // video, possibly much later in a background tab. Any other video is held
    // until the reader starts playback with a page gesture or an explicit
    // extension play. The stopped video itself is held only briefly, so a
    // later replay (or a media key) on it still works.
    const AUTOPLAY_GUARD_MS = 20000;

    function autoplayGuarded() {
        if (!stop || !stop.guardVideoId) return false;
        if (controller && typeof controller.hasStopLatch === 'function' && !controller.hasStopLatch()) return false;
        const activation = global.navigator && global.navigator.userActivation;
        if (activation && activation.isActive) return false;
        // The page URL changes as soon as YouTube navigates, which can be
        // before the new video's metadata reaches this script; either source
        // naming another video means the play is not the stopped video's.
        const otherVideo = lastVideoId !== stop.guardVideoId
            || Boolean(pageVideoId() && pageVideoId() !== stop.guardVideoId);
        return otherVideo || Date.now() <= stop.guardUntil;
    }

    function pageVideoId() {
        try {
            const id = new URL(global.location.href).searchParams.get('v');
            return id && /^[A-Za-z0-9_-]{11}$/.test(id) ? id : null;
        } catch (e) { return null; }
    }

    function cancelTimer() {
        if (timerTick) clearInterval(timerTick);
        timerTick = null;
        activeTimer = null;
        restoreFade();
    }

    function completeTimer(reason) {
        if (!activeTimer) return;
        const generation = activeTimer.target && activeTimer.target.videoGeneration;
        if (activeTimer.timerId) completedTimerIds.add(activeTimer.timerId);
        if (timerTick) clearInterval(timerTick);
        timerTick = null;
        activeTimer = null;
        setStopLatch(`timer:${reason}`, generation);
        if (reason === 'boundary') {
            stop.guardVideoId = lastVideoId;
            stop.guardUntil = Date.now() + AUTOPLAY_GUARD_MS;
        }
    }

    function checkTimer() {
        if (!activeTimer || !controller) return;
        const transition = Core.timerTransition(activeTimer, { type: 'tick', revision: activeTimer.revision }, Date.now());
        if (transition.action === 'stop') {
            completeTimer(transition.reason);
            return;
        }
        if (transition.action === 'fade') {
            const video = controller.getVideo();
            if (!video) return;
            if (fadeBaseline === null) fadeBaseline = video.volume;
            fadeApplied = fadeBaseline * Core.fadeMultiplier(transition.remainingMs);
            controller.setVolume(fadeApplied, 'fade');
        }
    }

    // A reloaded page (a queue advance, or the reader refreshing) gets the
    // tab's timer back with its snapshot; the one already armed is kept.
    function adoptTimer(timer) {
        if (!Core.isPlainObject(timer) || !Core.isPlainObject(timer.target)) return;
        if (timer.target.controllerId !== controllerId) return;
        if (activeTimer && activeTimer.timerId === timer.timerId) return;
        if (completedTimerIds.has(timer.timerId)) return;
        armTimer(timer);
    }

    function armTimer(timer) {
        cancelTimer();
        if (!timer) return;
        activeTimer = Core.clone(timer);
        const video = controller && controller.getVideo();
        fadeBaseline = video ? video.volume : null;
        fadeApplied = null;
        checkTimer();
        if (activeTimer) timerTick = setInterval(checkTimer, 250);
    }

    function attach(contentController) {
        if (attached) return;
        if (!contentController || typeof contentController.getVideo !== 'function') return;
        controller = contentController;
        attached = true;
        global.addEventListener('message', handleBridge);
        cleanup.push(() => global.removeEventListener('message', handleBridge));
        const activateAudio = (event) => {
            if (event && event.isTrusted === false) return;
            attachAudioFromGesture();
        };
        global.addEventListener('pointerdown', activateAudio, { passive: true });
        global.addEventListener('keydown', activateAudio);
        cleanup.push(() => {
            global.removeEventListener('pointerdown', activateAudio);
            global.removeEventListener('keydown', activateAudio);
        });
        if (typeof contentController.onManualChange === 'function') {
            cleanup.push(contentController.onManualChange((kind) => {
                if (kind === 'mode' || kind === 'speed' || kind === 'quality') manualLatch = true;
                // The reader's own speed is now the one in effect.
                if (kind === 'speed') channelSpeedActive = false;
            }));
        }
        if (global.TuneAudioEngine && typeof TuneAudioEngine.onStateChange === 'function') {
            cleanup.push(TuneAudioEngine.onStateChange(() => notifyAudioStatusChanged(true)));
        }
        bindVideo();
        snapshot();
    }

    function setStopLatch(reason, generation = videoGeneration) {
        stop = { reason, generation };
        if (controller) controller.pause(reason, generation);
    }

    function clearStopLatch() {
        stop = null;
        if (controller) controller.clearStopLatch();
    }

    function teardown() {
        cancelTimer();
        cancelScheduledSnapshot();
        while (cleanup.length) cleanup.pop()();
        attached = false;
        controller = null;
        observedVideo = null;
    }

    global.TuneAudioPlayback = Object.freeze({
        ready: true,
        bridgeIdentity: Object.freeze({ controllerId, correlationId }),
        attach, teardown, snapshot, onPlayerChange, setStopLatch, clearStopLatch, armTimer, cancelTimer,
        getTargetState: () => ({ controllerId, videoGeneration, sequence, metadata: Core.clone(metadata), stopped: Boolean(stop), timer: Core.clone(activeTimer) }),
        applyAutomation, applyAudioProfile, applyLiveAudioStyle, attachAudioFromGesture, applyQueueState, sendQueueCompletion,
        getAutomationState: () => ({
            automation: Core.clone(automation),
            appliedRule: Core.clone(appliedRule),
            appliedChannelSpeed: Core.clone(appliedChannelSpeed),
            manualLatch
        }),
        getAudioAnalysisFrame: (kind) => audioHandle && typeof audioHandle.getAnalysisFrame === 'function'
            ? audioHandle.getAnalysisFrame(kind) : null,
        getAudioEngineStatus,
        setManualLatch: (value) => { manualLatch = Boolean(value); },
        getQueueEpoch: () => queueEpoch,
        getQueueState: () => ({ epoch: queueEpoch, entryId: queueEntryId, navigationToken: queueNavigationToken })
    });

    if (global.chrome && chrome.runtime && chrome.runtime.onMessage) {
        chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
            if (!message) return false;
            if (Core.matchesAction(message.action, 'queueState')) {
                if (message.target && message.target.controllerId !== controllerId) return false;
                applyQueueState(message.queue || null);
                return false;
            }
            if (Core.matchesAction(message.action, 'queuePause')) {
                if (message.target && message.target.controllerId !== controllerId) return false;
                applyQueueState(null);
                if (controller && typeof controller.getVideo === 'function') {
                    const video = controller.getVideo();
                    if (video && !video.paused) video.pause();
                }
                // The acknowledgement is what lets a transfer proceed.
                if (typeof sendResponse === 'function') sendResponse({ paused: true, controllerId });
                return false;
            }
            if (Core.matchesAction(message.action, 'listeningStateChanged')) {
                snapshot();
                return false;
            }
            if (message.action === 'taGetAudioStatus') {
                if (typeof sendResponse === 'function') sendResponse({ ok: true, status: getAudioEngineStatus() });
                return false;
            }
            if (!Core.matchesAction(message.action, 'timerState')) return false;
            if (message.timer && message.timer.target && message.timer.target.controllerId !== controllerId) return false;
            armTimer(message.timer || null);
            return false;
        });
    }
})(globalThis);
