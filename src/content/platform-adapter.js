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

// Platform abstraction layer for YouTube (www.youtube.com) and YouTube Music (music.youtube.com).
// Centralizes DOM selectors, metadata extraction, overlay mounting, progress-bar
// discovery, ad detection, and canonical watch URLs so platform-specific logic
// stays cleanly separated from core audio/listening features.
(function initTuneAudioPlatform(global) {
    'use strict';

    if (global.TuneAudioPlatform) return;

    const VIDEO_ID_RE = /^[A-Za-z0-9_-]{11}$/;
    const CHANNEL_HREF_RE = /\/channel\/([A-Za-z0-9_-]{1,128})/;

    function detectPlatform(hostname) {
        const host = String(hostname || (global.location && global.location.hostname) || '').toLowerCase();
        if (host === 'music.youtube.com') return 'youtube-music';
        if (host === 'www.youtube.com' || host === 'youtube.com' || host === 'm.youtube.com') return 'youtube';
        return 'unknown';
    }

    function isYouTubeMusic(loc) {
        const host = loc && loc.hostname ? loc.hostname : (global.location && global.location.hostname);
        return detectPlatform(host) === 'youtube-music';
    }

    function isYouTube(loc) {
        const host = loc && loc.hostname ? loc.hostname : (global.location && global.location.hostname);
        return detectPlatform(host) === 'youtube';
    }

    function getVideoElement(doc = global.document) {
        if (!doc || typeof doc.querySelector !== 'function') return null;
        return doc.querySelector('video.html5-main-video') ||
            doc.querySelector('#movie_player video') ||
            doc.querySelector('ytmusic-player video') ||
            doc.querySelector('video');
    }

    function getPlayerElement(doc = global.document, video = null) {
        if (!doc) return null;
        const byId = typeof doc.getElementById === 'function' ? doc.getElementById('movie_player') : null;
        if (byId) return byId;
        if (video && typeof video.closest === 'function') {
            const closest = video.closest('.html5-video-player') || video.closest('ytmusic-player');
            if (closest) return closest;
        }
        return typeof doc.querySelector === 'function'
            ? (doc.querySelector('.html5-video-player') || doc.querySelector('ytmusic-player#player'))
            : null;
    }

    function getOverlayContainer(doc = global.document, video = null, loc = global.location) {
        if (!doc) return null;
        const player = getPlayerElement(doc, video);
        if (isYouTubeMusic(loc)) {
            return player ||
                (typeof doc.querySelector === 'function' && (
                    doc.querySelector('ytmusic-player#player') ||
                    doc.querySelector('#song-video') ||
                    doc.querySelector('.html5-video-container')
                )) ||
                (video && video.parentElement) ||
                null;
        }
        return player ||
            (typeof doc.querySelector === 'function' && doc.querySelector('.html5-video-container')) ||
            (video && video.parentElement) ||
            (typeof doc.querySelector === 'function' && doc.querySelector('#player-container')) ||
            null;
    }

    function getVideoIdFromUrl(loc = global.location) {
        if (!loc) return null;
        try {
            const fromQuery = new URLSearchParams(loc.search || '').get('v');
            if (fromQuery && VIDEO_ID_RE.test(fromQuery)) return fromQuery;
        } catch (e) { /* ignore malformed search */ }
        const path = String(loc.pathname || '');
        const fromPath = path.match(/^\/(?:embed|live|shorts)\/([A-Za-z0-9_-]{11})(?:[/?#]|$)/);
        return fromPath ? fromPath[1] : null;
    }

    function extractChannelIdFromAnchor(anchor) {
        if (!anchor || typeof anchor.getAttribute !== 'function') return null;
        const href = anchor.getAttribute('href') || '';
        const match = CHANNEL_HREF_RE.exec(href);
        return match ? match[1] : null;
    }

    function extractVideoIdFromLink(anchor) {
        if (!anchor || typeof anchor.getAttribute !== 'function') return null;
        const href = anchor.getAttribute('href') || '';
        const match = /[?&]v=([A-Za-z0-9_-]{11})/.exec(href);
        return match ? match[1] : null;
    }

    function getMetadataFromDom(doc = global.document, loc = global.location, video = null) {
        const ytm = isYouTubeMusic(loc);
        const media = video || getVideoElement(doc);
        let videoId = getVideoIdFromUrl(loc);
        let title = ytm ? 'YouTube Music' : 'YouTube Video';
        let channelName = ytm ? 'YouTube Music' : 'YouTube';
        let channelId = null;
        let thumbnailUrl = '';

        try {
            if (ytm && doc && typeof doc.querySelector === 'function') {
                const bar = doc.querySelector('ytmusic-player-bar');
                const titleEl = (bar && (bar.querySelector('.title.style-scope.ytmusic-player-bar') || bar.querySelector('.title'))) ||
                    doc.querySelector('.ytp-title-link');
                if (titleEl && titleEl.textContent && titleEl.textContent.trim()) {
                    title = titleEl.textContent.trim();
                } else if (doc.title) {
                    title = doc.title.replace(/\s*-\s*YouTube Music$/i, '').trim() || title;
                }

                const bylineLink = bar && (bar.querySelector('.byline a[href*="/channel/"]') || bar.querySelector('.byline a'));
                const bylineEl = bar && (bar.querySelector('.byline.style-scope.ytmusic-player-bar') || bar.querySelector('.byline'));
                if (bylineLink && bylineLink.textContent && bylineLink.textContent.trim()) {
                    channelName = bylineLink.textContent.trim();
                    channelId = extractChannelIdFromAnchor(bylineLink);
                } else if (bylineEl && bylineEl.textContent && bylineEl.textContent.trim()) {
                    // YouTube Music bylines format as "Artist • Album • Year".
                    const firstPart = bylineEl.textContent.split('•')[0].trim();
                    if (firstPart) channelName = firstPart;
                }

                if (!videoId) {
                    const linkEl = (bar && bar.querySelector('a[href*="watch?v="]')) ||
                        doc.querySelector('ytmusic-player a.ytp-title-link[href*="watch?v="]') ||
                        doc.querySelector('.ytp-title-link[href*="watch?v="]');
                    videoId = extractVideoIdFromLink(linkEl);
                }

                const artImg = bar && bar.querySelector('img.image, .thumbnail-image-wrapper img');
                const artSrc = artImg && artImg.getAttribute ? artImg.getAttribute('src') : (artImg && artImg.src);
                if (typeof artSrc === 'string' && /^https:\/\//.test(artSrc)) {
                    thumbnailUrl = artSrc;
                }
            } else if (doc && typeof doc.querySelector === 'function') {
                const titleEl = doc.querySelector('#title h1') ||
                    doc.querySelector('.ytd-video-primary-info-renderer h1') ||
                    doc.querySelector('h1.title') ||
                    doc.querySelector('.ytp-title-link');
                if (titleEl && titleEl.textContent && titleEl.textContent.trim()) {
                    title = titleEl.textContent.trim();
                } else if (doc.title) {
                    title = doc.title.replace(/\s*-\s*YouTube$/i, '').trim() || title;
                }

                const channelEl = doc.querySelector('#upload-info #channel-name a') ||
                    doc.querySelector('ytd-channel-name a') ||
                    doc.querySelector('.ytp-title-expanded-title');
                if (channelEl && channelEl.textContent && channelEl.textContent.trim()) {
                    channelName = channelEl.textContent.trim();
                    channelId = extractChannelIdFromAnchor(channelEl);
                }
            }
        } catch (e) { /* DOM may be mid-transition */ }

        if (!thumbnailUrl && videoId) {
            thumbnailUrl = `https://i.ytimg.com/vi/${encodeURIComponent(videoId)}/hqdefault.jpg`;
        }

        const isAudioOnly = Boolean(
            ytm && (
                (doc && typeof doc.querySelector === 'function' && doc.querySelector('ytmusic-player[playback-mode="ATV_PREFERRED"]')) ||
                (media && media.readyState >= 2 && !media.videoHeight)
            )
        );

        return {
            platform: ytm ? 'youtube-music' : 'youtube',
            videoId: videoId || null,
            title,
            channelName,
            channelId,
            thumbnailUrl,
            isAudioOnly
        };
    }

    // Returns the host element (for floating dock/editor/toast), the track bar
    // (for markers), and the hover container (for pointer events).
    function getProgressBarContext(doc = global.document, video = null, loc = global.location) {
        if (!doc || typeof doc.querySelector !== 'function') return null;
        if (isYouTubeMusic(loc)) {
            const playerBar = doc.querySelector('ytmusic-player-bar');
            const progressBar = playerBar && (playerBar.querySelector('#progress-bar') || playerBar.querySelector('tp-yt-paper-slider'));
            if (playerBar && progressBar) {
                const track = progressBar.querySelector('#sliderBar') || progressBar.querySelector('#progressContainer') || progressBar;
                return {
                    host: playerBar,
                    bar: track,
                    container: progressBar,
                    isMusicBar: true
                };
            }
        }
        const player = getPlayerElement(doc, video);
        const bar = player && player.querySelector('.ytp-progress-bar');
        const container = player && player.querySelector('.ytp-progress-bar-container');
        if (!player || !bar || !container) return null;
        return {
            host: player,
            bar,
            container,
            isMusicBar: false
        };
    }

    function buildWatchUrl(videoId, loc = global.location) {
        if (!VIDEO_ID_RE.test(String(videoId || ''))) return null;
        const origin = isYouTubeMusic(loc) ? 'https://music.youtube.com' : 'https://www.youtube.com';
        return `${origin}/watch?v=${videoId}`;
    }

    function isAdShowing(doc = global.document) {
        if (!doc || typeof doc.querySelector !== 'function') return false;
        return Boolean(
            doc.querySelector('.html5-video-player.ad-showing') ||
            doc.querySelector('ytmusic-player-bar[is-advertisement]')
        );
    }

    function canUseQualityUiFallback(doc = global.document) {
        if (!doc || typeof doc.querySelector !== 'function') return false;
        const button = doc.querySelector('.ytp-settings-button');
        return Boolean(button && button.offsetParent !== null);
    }

    function isActionableButton(el) {
        if (!el) return false;
        if (el.disabled === true) return false;
        if (typeof el.getAttribute === 'function' && el.getAttribute('aria-disabled') === 'true') return false;
        if (el.hidden === true) return false;
        if (el.style && el.style.display === 'none') return false;
        return true;
    }

    function getNavigationControls(doc = global.document, loc = global.location) {
        if (!doc || typeof doc.querySelector !== 'function') {
            return { prevBtn: null, nextBtn: null, canPrevious: false, canNext: false };
        }
        let prevBtn = null;
        let nextBtn = null;
        if (isYouTubeMusic(loc)) {
            const bar = doc.querySelector('ytmusic-player-bar');
            prevBtn = bar && (bar.querySelector('.previous-button') || bar.querySelector('[aria-label*="Previous" i]'));
            nextBtn = bar && (bar.querySelector('.next-button') || bar.querySelector('[aria-label*="Next" i]'));
        } else {
            prevBtn = doc.querySelector('.ytp-prev-button');
            nextBtn = doc.querySelector('.ytp-next-button');
        }
        return {
            prevBtn,
            nextBtn,
            canPrevious: isActionableButton(prevBtn),
            canNext: isActionableButton(nextBtn)
        };
    }

    global.TuneAudioPlatform = Object.freeze({
        detectPlatform,
        isYouTubeMusic,
        isYouTube,
        getVideoElement,
        getPlayerElement,
        getOverlayContainer,
        getVideoIdFromUrl,
        getMetadataFromDom,
        getProgressBarContext,
        buildWatchUrl,
        isAdShowing,
        canUseQualityUiFallback,
        getNavigationControls
    });
})(globalThis);
