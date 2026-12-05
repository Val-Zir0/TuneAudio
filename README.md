# TuneAudio

**Free Forever — Precision audio enhancement, multi-player control, in-page float menu, and distraction-free listening for YouTube and YouTube Music.**

![Manifest V3](https://img.shields.io/badge/Manifest-V3-4285F4?style=flat-square)
![Version](https://img.shields.io/badge/Version-1.5.0-10B981?style=flat-square)
![Platforms](https://img.shields.io/badge/Platforms-YouTube%20%26%20YouTube%20Music-FF0000?style=flat-square)
![Languages](https://img.shields.io/badge/Languages-7%20Locales%20(RTL%20Ready)-8B5CF6?style=flat-square)
![Zero Dependencies](https://img.shields.io/badge/Build-Zero%20Dependencies-F59E0B?style=flat-square)

TuneAudio is a lightweight, privacy-first browser extension (Manifest V3) that turns **YouTube** and **YouTube Music** into a dedicated, bandwidth-saving audio workstation. Built with pure HTML5, CSS3, and ES6+ JavaScript — with **no accounts, no subscriptions, no ads, no tracking, and no external build step**.

**Official Repository:** [https://github.com/Val-Zir0/TuneAudio](https://github.com/Val-Zir0/TuneAudio)

---

## Key Features

### Audio-Only Mode & Smart Bandwidth Saving
- **One-Click Audio Mode:** Switch instantly to distraction-free audio playback across YouTube (`watch`, `live`, `playlist`, `embed`) and YouTube Music via the popup toggle, the in-page Float Menu, or the keyboard shortcut (`Alt+Shift+A`).
- **Automatic Low-Data Streaming:** Lowers video quality to **144p** on YouTube streams while keeping audio clear, reducing data usage.
- **Safe Quality Ownership & Restoration:** Records your original video quality before intervening and restores it automatically when Audio Mode is turned off. Manual quality changes made in the YouTube player are respected.
- **YouTube Music Native Compatibility:** Runs seamlessly on `music.youtube.com` without interfering with YouTube Music's audio streams.

### In-Page Float Menu
- **Session-Aware Floating Controls:** A draggable floating launcher and compact control panel directly on YouTube and YouTube Music pages.
- **Per-Tab Controls:** Toggle TuneAudio for the current tab, control play/pause, seek forward/backward, scrub the timeline, and adjust playback speed without opening the toolbar popup.
- **Quick Global Audio Profile Access:** Toggle audio enhancement, switch sound presets, and view live audio engine status directly from the page.
- **Non-Intrusive UX:** Remembers launcher position locally, auto-hides in fullscreen, and can be collapsed to an edge restore tab on any tab.

### Multi-Player Control & Independent Session Management
- **Player Sessions Dashboard:** View and control all active YouTube and YouTube Music tabs from one popup with live playback status, thumbnails, platform badges, and one-click tab focus.
- **Independent Per-Tab Activation:** Enable or disable TuneAudio per tab without affecting other open tabs, governed by a deterministic `GlobalEnabled AND SessionEnabled` rule.
- **Per-Session Quality Control:** Choose a target video quality (`Original`, `Auto`, `144p` through `4K`) independently for each YouTube tab.
- **Player Quick Menu (`⋮`):** Access per-player actions directly from each player card — **Sleep Timer**, **Quick Bookmark** (with duplicate prevention), **Repeat Mode** (`Off` / `One`), and **Audio Information** (Copy Video ID / Copy URL).

### 10-Band Web Audio Equalizer & Sound Shaping
- **10-Band Equalizer:** Precision gain control from **−12 dB to +12 dB** across `31.25 Hz`, `62.5 Hz`, `125 Hz`, `250 Hz`, `500 Hz`, `1 kHz`, `2 kHz`, `4 kHz`, `8 kHz`, and `16 kHz`.
- **Sound Presets:** Built-in `Neutral`, `Rock`, `Pop`, `Jazz`, `Classical`, `Speech`, and `Custom` profiles.
- **Audio Processing Pipeline:** Includes **Bass Lift**, **Extra Volume Boost**, **Mono Mix**, **Speech Leveling** (dynamic range balancing/limiter), and an instant **Bypass Effects** toggle.

### Live Audio Styles & Visual Customization
- **8 Real-Time Audio-Reactive Visualizers:** `Spectrum`, `Waveform`, `Radial`, `Mirror Spectrum`, `Pulse Rings`, `Audio Ribbon`, `Aurora`, and `Halo` rendered on HTML5 Canvas using live Web Audio analysis.
- **Flexible Backgrounds:** Choose from 6 color themes (`Default`, `Sunset`, `Ocean`, `Midnight`, `Fire`, `Minimal Dark`), a custom color picker, the current **Video Thumbnail**, or a custom HTTPS image URL — with optional background blur and frosted glass styling.
- **Light & Dark Popup Themes:** Side-rail popup shell with RTL layout support and bundled local Cairo typography.

### Built-In Listening Tools
- **Sleep Timer:** Stop playback on a specific tab after a custom duration (1–1440 minutes, with optional 10-second fade-out) or at the end of the current finite video/playlist. Backed by Chrome Alarms so timers survive closing the popup.
- **Smart Automation Rules & Channel Speeds:** Create ordered rules to automatically turn Audio Mode ON or OFF by **Channel**, **Playlist**, or **Title keywords** (always yielding to manual overrides), and remember playback speeds per channel.
- **Cross-Tab Listening Queue:** Queue the current video or paste a YouTube link/ID to build a persistent listening queue with play, pause, skip, and reorder controls.
- **Timestamp Bookmarks & Full-Page Notes Manager:** Drop private timestamped notes on the YouTube or YouTube Music progress bar (optionally even when Audio Mode is off). Browse, search, edit, sort, and export notes to **CSV** or **Markdown** in `pages/bookmarks.html`.
- **Usage Statistics, Listening History & Savings Goals:** View listening time, estimated data saved, 7/30/90-day charts, daily averages, opt-in local listening history (stored locally for up to 365 days), configurable MB savings goals, and CSV export.

### Multilingual Support
Full localization across **7 languages**:
- English (`en`)
- العربية / Arabic (`ar` — full RTL layout)
- Español (`es`)
- Français (`fr`)
- हिन्दी (`hi`)
- Bahasa Indonesia (`id`)
- Português (`pt`)

---

## Technologies Used

- **Extension Platform:** Chrome Extension Manifest V3 (Service Worker, Declarative & Dynamic Content Scripts, Alarms, Storage, WebNavigation)
- **Frontend:** Pure HTML5, CSS3, ES6+ JavaScript (zero runtime dependencies, zero bundler)
- **Audio & Graphics:** Web Audio API (`BiquadFilterNode`, `GainNode`, `DynamicsCompressorNode`, `AnalyserNode`), HTML5 Canvas 2D
- **Typography:** Bundled local Cairo Variable font (`SIL Open Font License 1.1`)

---

## Supported Platforms & Browsers

### Supported Surfaces
| Platform | URL Pattern | Notes |
|---|---|---|
| **YouTube Watch** | `https://www.youtube.com/watch*` | Full Audio Mode, Float Menu, EQ, quality control, visualizers, tools |
| **YouTube Live** | `https://www.youtube.com/live/*` | Audio Mode, Float Menu, EQ, visualizers, live stream handling |
| **YouTube Playlists** | `https://www.youtube.com/playlist*` | Playlist rule matching, Float Menu, and playback support |
| **YouTube Embeds** | `https://www.youtube.com/embed/*` | Follows saved Audio Mode preference automatically |
| **YouTube Music** | `https://music.youtube.com/*` | Full Float Menu, EQ, visualizers, bookmarks, sleep timer, multi-player control |

### Supported Browsers
- **Google Chrome**, **Microsoft Edge**, **Brave**, and other Chromium-based browsers supporting **Manifest V3**.

---

## Manual Installation (Developer Mode)

1. Clone or download the official repository:
   ```bash
   git clone https://github.com/Val-Zir0/TuneAudio.git
   ```
2. Open your browser and go to `chrome://extensions/` (or `edge://extensions/`).
3. Enable **Developer mode** in the top-right corner.
4. Click **Load unpacked**.
5. Select the root folder of the repository (`TuneAudio`).

---

## Usage & Quick Start

1. Open any YouTube video or YouTube Music track.
2. Click the **TuneAudio** icon in your browser toolbar (or press `Ctrl+Shift+A` / `Command+Shift+A`).
3. Toggle **Audio Only** to **ON** (or press `Alt+Shift+A` / `Option+Shift+A`).
4. Use the **in-page Float Menu** for quick per-tab playback, session activation, and Audio Profile controls without leaving the video.
5. Open the side navigation rail in the popup to access **Listening Tools** (Audio Profile / EQ, Live Audio Style, Sleep Timer, Smart Rules, Listening Queue, Listening History, Bookmarks & Notes), **Usage Statistics**, and **Settings**.
6. When multiple YouTube or YouTube Music tabs are open, control or toggle each tab independently from **Player Sessions**.

### Keyboard Shortcuts

| Action | Default Shortcut (Windows / Linux / macOS) |
|---|---|
| **Open TuneAudio Popup** | `Ctrl + Shift + A` (`Command + Shift + A` on macOS) |
| **Toggle Audio Mode** | `Alt + Shift + A` (`Option + Shift + A` on macOS) |
| **Add Bookmark Note** | Unassigned by default — configure at `chrome://extensions/shortcuts` |

---

## Permissions Overview

TuneAudio requests only the permissions required for its features:

- **`storage`**: Stores preferences, equalizer profiles, rules, queue, bookmarks, statistics, and temporary session state locally in your browser.
- **`activeTab`**: Interacts with the active YouTube or YouTube Music tab when you open the popup or use keyboard shortcuts.
- **`scripting`**: Injects content scripts and the page bridge (`src/content/inject.js`) into open YouTube or YouTube Music tabs when needed.
- **`webNavigation`**: Detects single-page navigation on YouTube and YouTube Music so Audio Mode, rules, quality control, and sessions stay synchronized.
- **`alarms`**: Powers background sleep timers and periodic cleanup of expired local listening history.
- **Host permissions (`https://www.youtube.com/*`, `https://music.youtube.com/*`)**: Restricts TuneAudio strictly to YouTube and YouTube Music.

---

## Project Structure

```text
TuneAudio/
├── manifest.json                         # Manifest V3 configuration, permissions, CSP, shortcuts
├── popup.html / popup.js / popup.css     # Main popup app shell & UI controller
├── popup-panels.js                       # Accessible dialog/panel lifecycle manager
├── _locales/                             # 7 localized message catalogs (ar, en, es, fr, hi, id, pt)
├── src/
│   ├── core/
│   │   └── core-schema.js                # Schemas, validators, actions, wire contracts
│   ├── storage/
│   │   └── storage-store.js              # Local/session persistence, migration, reducers
│   ├── background/
│   │   ├── background.js                 # MV3 service worker: router, alarms, commands, injection
│   │   └── session-registry.js           # Authoritative multi-player session registry
│   ├── player/
│   │   ├── audio-engine.js               # Web Audio 10-band EQ & DSP pipeline
│   │   ├── playback-controller.js        # Rules, sleep timers, queue coordination
│   │   └── session-model.js              # Session states & quality transitions
│   ├── content/
│   │   ├── platform-adapter.js           # Unified YouTube & YouTube Music DOM adapter
│   │   ├── content.js                    # Overlay, visualizers, quality & usage tracking
│   │   └── inject.js                     # MAIN-world page bridge
│   ├── tools/
│   │   ├── float-menu-context.js         # Float Menu session context & profile bridge
│   │   ├── float-menu.js                 # In-page floating launcher & control panel
│   │   ├── session-manager.js            # Per-tab session toggles & quality selector UI
│   │   ├── multi-player-dashboard.js     # Multi-player state & command coordination
│   │   ├── player-menu.js                # Per-player three-dot (⋮) quick actions menu
│   │   ├── timeline-bookmarks.js         # In-page progress-bar markers & note editor
│   │   └── tools-popup.js                # Listening-tools popup UI controller
│   └── styles/
│       ├── overlay.css                   # Injected audio-mode overlay & bookmark styles
│       └── float-menu.css                # Isolated in-page Float Menu styles
├── pages/
│   └── bookmarks.{html,js,css}           # Full-page timestamp bookmarks & notes manager
├── assets/
│   ├── icons/                            # PNG icons (16/32/48/128) & SVG brand assets
│   └── fonts/                            # Bundled local Cairo variable font (SIL OFL 1.1)
├── PRIVACY_POLICY.md                     # Detailed privacy policy
├── CONTRIBUTING.md                       # Feedback, bug report, and localization guidelines
└── LICENSE                               # TuneAudio Non-Commercial Free Distribution License
```

---

## Privacy Policy Summary

TuneAudio follows a **local-first, zero-tracking** model:
- No analytics, telemetry, ads, or developer-operated servers.
- All settings, EQ profiles, bookmarks, rules, queues, and statistics stay in your browser's `chrome.storage`.
- External network requests occur only for YouTube video thumbnails (`i.ytimg.com`), optional user-pasted Listening Queue title lookups (`youtube.com/oembed`), or an optional custom `https://` background image URL you specify.

Read the full policy in [PRIVACY_POLICY.md](PRIVACY_POLICY.md).

---

## License & Distribution Terms

TuneAudio is distributed under the custom **TuneAudio Non-Commercial Free Distribution License** (see [LICENSE](LICENSE)):
- **Permitted (Free of Charge):** Viewing, downloading, using, modifying, creating derivative versions, and sharing/redistributing original or modified versions **for free**.
- **Prohibited:** Selling the source code, selling original or modified copies, selling any individual feature, offering TuneAudio features as a paid service or subscription, charging for access, or bundling it inside a paid product.
- **Third-Party Components:** The bundled Cairo font remains licensed under the **SIL Open Font License 1.1**.

---

Copyright (c) Fares Hamed. Project: TuneAudio.
