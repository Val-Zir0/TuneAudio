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

// Single-source Web Audio processor for TuneAudio equalizer and enhancement profiles.
(function initTuneAudioEngine(global) {
    'use strict';

    if (global.TuneAudioEngine) return;
    const Core = global.TuneAudioCore;
    if (!Core) throw new Error('TuneAudioCore must load before TuneAudioEngine');

    const sources = new WeakMap();
    const stateListeners = new Set();
    let context = null;
    let stateChangeBoundContext = null;

    function notifyContextStateChange() {
        const state = context ? context.state : 'uninitialized';
        stateListeners.forEach((cb) => {
            try { cb(state); } catch (e) { /* listener errors must not break engine */ }
        });
    }

    function bindContextStateListener(audioContext) {
        if (!audioContext || stateChangeBoundContext === audioContext) return;
        stateChangeBoundContext = audioContext;
        if (typeof audioContext.addEventListener === 'function') {
            audioContext.addEventListener('statechange', notifyContextStateChange);
        }
    }

    function getContext() {
        const Constructor = global.AudioContext || global.webkitAudioContext;
        if (!Constructor) return null;
        if (!context || context.state === 'closed') {
            context = new Constructor({ latencyHint: 'playback' });
            bindContextStateListener(context);
        }
        return context;
    }

    async function ensureContextRunning(audioContext) {
        if (!audioContext) return { ok: false, reason: 'web_audio_unavailable' };
        if (audioContext.state === 'running') return { ok: true };
        if (audioContext.state === 'closed') return { ok: false, reason: 'web_audio_unavailable' };
        try {
            if (typeof audioContext.resume === 'function') {
                await audioContext.resume();
            }
        } catch (e) {
            return { ok: false, reason: 'resume_blocked' };
        }
        // Never assume resume() succeeded just because it did not throw.
        if (audioContext.state !== 'running') {
            return { ok: false, reason: 'resume_blocked' };
        }
        return { ok: true };
    }

    function eligibility(media, options = {}) {
        if (!media || typeof media.play !== 'function') return { ok: false, reason: 'missing_media' };
        if (media.readyState < 1 || !media.currentSrc) return { ok: false, reason: 'media_not_ready' };
        const hasGesture = options.userGesture === true;
        const isActivelyPlaying = media.paused === false && media.readyState >= 2;
        if (!hasGesture && !isActivelyPlaying) return { ok: false, reason: 'page_gesture_required' };
        if (sources.has(media)) return { ok: true, reused: true };
        let sourceUrl;
        try { sourceUrl = new URL(media.currentSrc, global.location && global.location.href); } catch (e) { return { ok: false, reason: 'unknown_source' }; }
        // Capturing unknown cross-origin media can irreversibly silence an
        // element. Leave it on the native route instead of probing after attach.
        if (sourceUrl.protocol !== 'blob:' && global.location && sourceUrl.origin !== global.location.origin && media.crossOrigin !== 'anonymous') {
            return { ok: false, reason: 'cross_origin_unknown' };
        }
        return { ok: true, reused: false };
    }

    function smooth(param, value, audioContext, seconds = 0.025) {
        const now = audioContext.currentTime;
        if (typeof param.cancelAndHoldAtTime === 'function') param.cancelAndHoldAtTime(now);
        else param.cancelScheduledValues(now);
        param.setTargetAtTime(value, now, seconds);
    }

    function connectMonoStage(audioContext, input) {
        const splitter = audioContext.createChannelSplitter(2);
        const left = audioContext.createGain();
        const right = audioContext.createGain();
        const merger = audioContext.createChannelMerger(2);
        left.gain.value = 0.5;
        right.gain.value = 0.5;
        input.connect(splitter);
        splitter.connect(left, 0);
        splitter.connect(left, 1);
        splitter.connect(right, 0);
        splitter.connect(right, 1);
        left.connect(merger, 0, 0);
        right.connect(merger, 0, 1);
        return { splitter, left, right, merger };
    }

    function buildGraph(media, audioContext) {
        const source = audioContext.createMediaElementSource(media);
        const dry = audioContext.createGain();
        dry.gain.value = 1;
        // Connect the dry direct-to-destination route immediately after source creation
        // so original audio is never left silenced even if a downstream DSP node throws.
        source.connect(dry);
        dry.connect(audioContext.destination);

        const wet = audioContext.createGain();
        const input = audioContext.createGain();
        const bands = Core.BAND_FREQUENCIES.map((frequency) => {
            const filter = audioContext.createBiquadFilter();
            filter.type = 'peaking';
            filter.frequency.value = Math.min(frequency, audioContext.sampleRate * 0.45);
            filter.Q.value = 1.1;
            filter.gain.value = 0;
            return filter;
        });
        const bass = audioContext.createBiquadFilter();
        bass.type = 'lowshelf';
        bass.frequency.value = 160;
        bass.gain.value = 0;
        const mono = connectMonoStage(audioContext, bass);
        const stereo = audioContext.createGain();
        const monoMix = audioContext.createGain();
        const level = audioContext.createGain();
        const compressor = audioContext.createDynamicsCompressor();
        const boost = audioContext.createGain();
        const analyser = audioContext.createAnalyser();

        wet.gain.value = 0;
        stereo.gain.value = 1;
        monoMix.gain.value = 0;
        level.gain.value = 1;
        boost.gain.value = 1;
        analyser.fftSize = 2048;
        analyser.smoothingTimeConstant = 0.72;
        compressor.threshold.value = -3;
        compressor.knee.value = 6;
        compressor.ratio.value = 10;
        compressor.attack.value = 0.003;
        compressor.release.value = 0.18;

        source.connect(input);
        let cursor = input;
        bands.forEach((filter) => { cursor.connect(filter); cursor = filter; });
        cursor.connect(bass);
        bass.connect(stereo);
        stereo.connect(level);
        mono.merger.connect(monoMix);
        monoMix.connect(level);
        level.connect(compressor);
        compressor.connect(boost);
        boost.connect(analyser);
        analyser.connect(wet);
        wet.connect(audioContext.destination);

        return {
            media, source, dry, wet, input, bands, bass, mono, stereo, monoMix,
            level, compressor, boost, analyser, profile: Core.defaultAudioProfile(),
            bypassed: true, normalizationTimer: null, normalizationBuffer: new Float32Array(analyser.fftSize)
        };
    }

    function stopNormalization(state) {
        if (state.normalizationTimer) clearInterval(state.normalizationTimer);
        state.normalizationTimer = null;
        smooth(state.level.gain, 1, context, 0.08);
    }

    function normalizationTick(state) {
        if (!state.profile.normalization || state.bypassed || state.media.paused || global.document?.hidden) return;
        state.analyser.getFloatTimeDomainData(state.normalizationBuffer);
        let sum = 0;
        let peak = 0;
        for (const sample of state.normalizationBuffer) {
            sum += sample * sample;
            peak = Math.max(peak, Math.abs(sample));
        }
        // The analyser sits after this stage and the boost, so it hears their
        // gain too. Divide it back out: correcting the measured output as if it
        // were the source only closed about half the gap and undid the boost.
        const applied = Math.max(1e-3, state.level.gain.value * state.boost.gain.value);
        const rms = Math.sqrt(sum / state.normalizationBuffer.length) / applied;
        const sourcePeak = peak / applied;
        // Silence gate prevents noise pumping. Target quiet speech conservatively,
        // while the peak limiter below remains the final protection stage.
        if (rms < 0.008) return smooth(state.level.gain, 1, context, 0.3);
        const desired = Math.min(2.2, Math.max(0.72, 0.16 / rms));
        const peakSafe = sourcePeak > 0 ? Math.min(desired, 0.92 / sourcePeak) : desired;
        smooth(state.level.gain, peakSafe, context, peakSafe > state.level.gain.value ? 0.22 : 0.06);
    }

    function updateNormalization(state) {
        stopNormalization(state);
        if (!state.profile.normalization || state.bypassed) return;
        state.normalizationTimer = setInterval(() => normalizationTick(state), 100);
    }

    function applyProfile(state, value) {
        const profile = Core.validateAudioProfile(value);
        if (!profile) return false;
        state.profile = profile;
        state.bands.forEach((filter, index) => smooth(filter.gain, profile.eqEnabled ? profile.bandsDb[index] : 0, context));
        smooth(state.bass.gain, profile.bassEnabled ? profile.bassDb : 0, context);
        smooth(state.stereo.gain, profile.mono ? 0 : 1, context);
        smooth(state.monoMix.gain, profile.mono ? 1 : 0, context);
        smooth(state.boost.gain, profile.boostEnabled ? profile.boost : 1, context);
        state.bypassed = !profile.enabled || profile.bypass;
        smooth(state.dry.gain, state.bypassed ? 1 : 0, context);
        smooth(state.wet.gain, state.bypassed ? 0 : 1, context);
        updateNormalization(state);
        return true;
    }

    function publicHandle(state) {
        return Object.freeze({
            setProfile: (profile) => applyProfile(state, profile),
            setBypass(enabled) {
                return applyProfile(state, Object.assign({}, state.profile, { bypass: Boolean(enabled) }));
            },
            getState: () => ({ bypassed: state.bypassed, contextState: context.state, profile: Core.clone(state.profile) }),
            getAnalysisFrame(kind = 'spectrum') {
                if (state.media.paused || global.document?.hidden) return null;
                const length = kind === 'waveform' ? state.analyser.fftSize : state.analyser.frequencyBinCount;
                const data = new Uint8Array(length);
                if (kind === 'waveform') state.analyser.getByteTimeDomainData(data);
                else state.analyser.getByteFrequencyData(data);
                return data;
            },
            teardown() {
                state.bypassed = true;
                stopNormalization(state);
                smooth(state.dry.gain, 1, context, 0.01);
                smooth(state.wet.gain, 0, context, 0.01);
            }
        });
    }

    async function beginFeasibility(media, options = {}) {
        const eligible = eligibility(media, options);
        if (!eligible.ok) return eligible;
        const audioContext = getContext();
        const running = await ensureContextRunning(audioContext);
        const existing = sources.get(media);
        if (existing) {
            if (!running.ok) {
                return { ok: false, reason: running.reason, reused: true, handle: existing.handle };
            }
            return { ok: true, reused: true, handle: existing.handle };
        }
        // CRITICAL SAFETY: Never call createMediaElementSource() before AudioContext
        // is verified running; otherwise a blocked context can silence native audio.
        if (!running.ok) return running;
        try {
            const state = buildGraph(media, audioContext);
            state.handle = publicHandle(state);
            sources.set(media, state);
            return { ok: true, reused: false, handle: state.handle };
        } catch (e) { return { ok: false, reason: 'source_attach_failed' }; }
    }

    function getHandle(media) {
        const state = media && sources.get(media);
        return state ? state.handle : null;
    }

    function teardown(media) {
        const handle = getHandle(media);
        if (handle) handle.teardown();
    }

    function onStateChange(callback) {
        if (typeof callback !== 'function') return () => {};
        stateListeners.add(callback);
        return () => stateListeners.delete(callback);
    }

    global.TuneAudioEngine = Object.freeze({
        available: true,
        eligibility, beginFeasibility, getHandle, teardown,
        getContextState: () => (context ? context.state : 'uninitialized'),
        onStateChange
    });
})(globalThis);
