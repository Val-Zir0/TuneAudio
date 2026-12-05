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

// Narrow main-world YouTube adapter. It emits bounded data and accepts one
// bounded command (volume); it never owns persistence or arbitrary page-method
// dispatch.
(function initTuneAudioPageBridge() {
    'use strict';

    // The background sets this one-shot handoff in the main world immediately
    // before running this file, and it is consumed here.
    const identity = window.__tuneAudioBridgeIdentity || null;
    delete window.__tuneAudioBridgeIdentity;
    const controllerId = identity && identity.controllerId;
    const correlationId = identity && identity.correlationId;
    // Only the structured metadata stream needs a controller identity. The quality hook
    // predates it and must keep working without one, so a missing identity mutes
    // the bridge instead of returning and taking quality restore down with it.
    const bridgeReady = Boolean(controllerId && correlationId);

    const marker = `__tuneAudioBridge_${controllerId || 'base'}`;
    if (window[marker]) return;
    window[marker] = true;

    // Signals this adapter runs on, and why each one is here.
    //
    // The media element is the reliable source. Measured on a live watch page, a
    // video transition reuses the same <video> node and fires loadedmetadata,
    // durationchange and playing on it, so listeners registered once keep
    // working for the life of the document. The player's own API listeners do
    // NOT survive every transition: after an autoplay advance, a handler
    // registered through movie_player.addEventListener stopped being called
    // while a freshly registered one worked. So they are re-registered on each
    // refresh rather than assumed live, which also keeps manual-quality
    // detection working past the first navigation.
    //
    // This replaced a childList+subtree MutationObserver on documentElement.
    // That fired 2 to 15 times a second on an ordinary watch page, and each
    // callback read the player, posted a message, and cost the service worker
    // two storage reads. The observer that remains has one job: notice that the
    // movie_player element itself was swapped.
    const VIDEO_EVENTS = ['loadedmetadata', 'durationchange', 'playing', 'emptied'];
    const IS_YTM = location.hostname === 'music.youtube.com';

    let player = null;
    let observedVideo = null;
    let generation = 0;
    let lastVideoId = null;
    let lastSignature = null;
    let qualityHandler = null;
    let stateHandler = null;
    let observer = null;
    let observedNode = null;
    let refreshScheduled = false;
    // The popup's volume, in the player's whole percent. It is set through the
    // player rather than on the <video>: a direct element write is invisible to
    // YouTube, whose own volume then comes back on the next video, which is how
    // a playlist lost the popup's volume. null leaves the player's volume alone.
    let desiredVolume = null;

    function bounded(value, max) {
        return typeof value === 'string' ? value.slice(0, max) : null;
    }

    function emit(type, payload) {
        if (!bridgeReady) return;
        window.postMessage({
            namespace: 'TUNEAUDIO_V1',
            version: 1,
            type,
            controllerId,
            videoGeneration: generation,
            correlationId,
            payload
        }, window.location.origin);
    }

    function readYtmBarFallback() {
        if (!IS_YTM) return {};
        try {
            const bar = document.querySelector('ytmusic-player-bar');
            if (!bar) return {};
            const titleEl = bar.querySelector('.title.style-scope.ytmusic-player-bar, .title');
            const bylineLink = bar.querySelector('.byline a[href*="/channel/"], .byline a');
            const bylineEl = bar.querySelector('.byline.style-scope.ytmusic-player-bar, .byline');
            const href = bylineLink ? (bylineLink.getAttribute('href') || '') : '';
            const chMatch = /\/channel\/([A-Za-z0-9_-]{1,128})/.exec(href);
            const author = (bylineLink && bylineLink.textContent.trim()) ||
                (bylineEl && bylineEl.textContent.split('•')[0].trim()) || null;
            return {
                title: titleEl ? titleEl.textContent.trim() : null,
                channelId: chMatch ? chMatch[1] : null,
                channelName: author
            };
        } catch (e) { return {}; }
    }

    function readMetadata() {
        let data = {};
        try { data = player && player.getVideoData ? player.getVideoData() || {} : {}; } catch (e) { data = {}; }
        const params = new URLSearchParams(location.search);
        const ytm = readYtmBarFallback();
        const videoId = bounded(data.video_id || params.get('v'), 128);
        let duration = NaN;
        try { duration = Number(player && player.getDuration ? player.getDuration() : NaN); } catch (e) { /* unknown */ }
        if (!Number.isFinite(duration) || duration <= 0) {
            const media = observedVideo || document.querySelector('video');
            if (media && Number.isFinite(media.duration) && media.duration > 0) duration = media.duration;
        }
        const payload = {
            videoId,
            channelId: bounded(data.channel_id || data.author_id || ytm.channelId, 128),
            channelName: bounded(data.author || ytm.channelName, 512),
            playlistId: bounded(params.get('list'), 128),
            title: bounded(data.title || ytm.title, 512),
            finiteVideo: Number.isFinite(duration) && duration > 0,
            finitePlaylist: false,
            queueOwned: false
        };
        // Several of the signals above can report the same video. An identical
        // payload would cost a structured clone here, a runtime message in the
        // content script and two storage reads in the service worker, so an
        // unchanged read stops at this comparison.
        const signature = JSON.stringify(payload);
        if (signature === lastSignature) return;
        lastSignature = signature;
        if (videoId && videoId !== lastVideoId) {
            lastVideoId = videoId;
            generation++;
        }
        emit('metadata', payload);
    }

    // The player's own volume, without YouTube's per-video loudness
    // normalization, which is folded into the element's volume and differs
    // from one video to the next.
    function playerVolume() {
        try {
            const value = Number(player && player.getVolume ? player.getVolume() : NaN);
            return Number.isFinite(value) && value >= 0 && value <= 100 ? value : null;
        } catch (e) { return null; }
    }

    function applyVolume(unmute) {
        if (desiredVolume === null || !player || !player.setVolume) return;
        try {
            const current = playerVolume();
            if (current === null || Math.abs(current - desiredVolume) >= 1) player.setVolume(desiredVolume);
            if (unmute && desiredVolume > 0 && player.isMuted && player.isMuted() && player.unMute) player.unMute();
        } catch (e) { /* player replacement */ }
    }

    // A change made with YouTube's own slider or keys carries a user gesture
    // and replaces the popup's volume, so the next video keeps it instead of
    // being pulled back. Without the gesture API every change is the reader's.
    function onVolumeChange() {
        const volume = playerVolume();
        if (volume === null) return;
        const activation = navigator.userActivation;
        if (desiredVolume !== null && Math.abs(volume - desiredVolume) >= 1 && (!activation || activation.isActive)) {
            desiredVolume = volume;
        }
        window.postMessage({ type: 'TA_PLAYER_VOLUME', volume: volume / 100 }, window.location.origin);
    }

    function unhook() {
        if (!player || !player.removeEventListener) return;
        try {
            if (qualityHandler) player.removeEventListener('onPlaybackQualityChange', qualityHandler);
            if (stateHandler) player.removeEventListener('onStateChange', stateHandler);
        } catch (e) { /* player replacement */ }
    }

    // Removes before adding, so a re-registration cannot stack duplicates on a
    // player that did keep the previous pair.
    function attachPlayerListeners() {
        if (!player || !player.addEventListener) return;
        unhook();
        qualityHandler = (quality) => {
            window.postMessage({ type: 'TA_QUALITY_CHANGE', quality: bounded(String(quality), 64) }, window.location.origin);
        };
        stateHandler = (state) => {
            if (state === 0) emit('boundary', { kind: 'video', token: `${controllerId}-${generation}` });
        };
        try {
            player.addEventListener('onPlaybackQualityChange', qualityHandler);
            player.addEventListener('onStateChange', stateHandler);
        } catch (e) { /* player replacement */ }
    }

    function bindVideo() {
        const video = document.querySelector('video');
        if (!video || video === observedVideo) return;
        if (observedVideo) {
            VIDEO_EVENTS.forEach((name) => observedVideo.removeEventListener(name, scheduleRefresh));
            observedVideo.removeEventListener('volumechange', onVolumeChange);
        }
        observedVideo = video;
        VIDEO_EVENTS.forEach((name) => video.addEventListener(name, scheduleRefresh));
        video.addEventListener('volumechange', onVolumeChange);
    }

    function refresh() {
        const next = document.getElementById('movie_player');
        if (next && next.addEventListener) {
            const replaced = next !== player;
            player = next;
            attachPlayerListeners();
            if (replaced) emit('playerChanged', {});
            retarget();
            // Every video transition passes through here, so a volume YouTube
            // reset on the way is put back before it is heard for long.
            applyVolume(false);
        }
        bindVideo();
        readMetadata();
    }

    // The observer's only job is noticing that YouTube swapped the
    // movie_player element. Once a player exists, its parent's direct children
    // are the only place a replacement can appear, so a childList watch there
    // is both sufficient and near-silent. Before the player exists there is
    // nothing narrower to watch.
    function retarget() {
        // A parent that has been detached can no longer report the replacement,
        // so the watch widens back out until the next player is found.
        const parent = player && player.parentNode;
        const target = (parent && parent.isConnected) ? parent : document.documentElement;
        if (observer && observedNode === target) return;
        if (observer) observer.disconnect();
        observedNode = target;
        observer = new MutationObserver(scheduleRefresh);
        observer.observe(target, target === document.documentElement
            ? { childList: true, subtree: true }
            : { childList: true });
    }

    // One transition fires several of the signals above. They can only ever
    // produce one refresh between them.
    function scheduleRefresh() {
        if (refreshScheduled) return;
        refreshScheduled = true;
        Promise.resolve().then(() => {
            refreshScheduled = false;
            refresh();
        });
    }

    // The one command this bridge accepts. The page could post it too, but the
    // page already controls its own player, so it gains nothing.
    window.addEventListener('message', (event) => {
        if (event.source !== window || event.origin !== window.location.origin) return;
        const data = event.data;
        if (!data || (data.type !== 'TA_SET_VOLUME' && data.type !== 'AM_SET_VOLUME')) return;
        const volume = Number(data.volume);
        if (!Number.isFinite(volume) || volume < 0 || volume > 1) return;
        desiredVolume = Math.round(volume * 100);
        applyVolume(data.unmute === true);
    });

    refresh();
    document.addEventListener('yt-navigate-finish', scheduleRefresh);
    document.addEventListener('yt-page-data-updated', scheduleRefresh);
    retarget();
})();
