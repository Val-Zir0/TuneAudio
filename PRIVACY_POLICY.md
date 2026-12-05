# Privacy Policy — TuneAudio

**Last Updated:** December 4, 2026  
**Extension Version:** 1.5.0  
**Official Repository:** [https://github.com/Val-Zir0/TuneAudio](https://github.com/Val-Zir0/TuneAudio)

---

## 1. Overview & Privacy Commitment

TuneAudio is designed with a **local-first, zero-tracking architecture**. TuneAudio does **not** collect, sell, rent, or transmit your personal information, browsing history, or listening activity to any developer-operated server or third-party analytics, advertising, or licensing service.

TuneAudio is free to use — there are no user accounts, no sign-ins, no subscriptions, no license servers, and no advertisements.

---

## 2. Data Stored by TuneAudio

All preferences, listening tools, bookmarks, and statistics are stored directly inside your browser using Chrome's built-in `chrome.storage` APIs. Depending on the type of data, TuneAudio uses three browser storage areas:

### A. Synced Preferences (`chrome.storage.sync`)
If browser profile sync is enabled in your browser, your browser may synchronize the following lightweight preferences across your signed-in devices:
- Global Audio Mode ON/OFF state (`audioMode`)
- Selected interface language (`language`) and popup Light/Dark theme (`themeMode`)
- Overlay appearance settings (`backgroundType`, `backgroundValue`, `thumbnailDefaultMigrated`, including any custom HTTPS image URL you enter)
- Playback preferences (`restoreQuality`, `playbackSpeed`, `userSetSpeed`, `volume`, `repeatMode`)
- Preference for displaying timeline bookmarks when Audio Mode is off (`taBookmarksWithoutAudio`)

### B. Local Device Data (`chrome.storage.local`)
Stored **strictly on your current device** and never synchronized externally:
- **Audio Enhancement Profile:** 10-band equalizer values, sound preset, bass lift, volume boost, mono mix, speech leveling, and bypass state
- **Live Audio Style:** Selected canvas visualizer style and overlay visual preferences
- **Smart Automation Rules & Channel Speeds:** Rules you define (by channel ID, playlist ID, or title keywords) and remembered playback speeds per channel
- **Listening Queue:** Video IDs, titles, and playback order you add to your queue
- **Timestamp Bookmarks & Notes:** Video references, timestamps, and private notes you create on YouTube or YouTube Music
- **Usage Statistics & Savings Goals:** Estimated data used, estimated data saved, listening time, active time (`statsLogs`, `activeLogs`, `savingsLogs`, `freeLifetimeTotals`), and optional MB savings goals
- **Detailed Listening History (Opt-In Only):** Disabled by default. When explicitly enabled by you, records daily and per-channel listening summaries locally on your device for up to **365 days**, after which older records are automatically pruned
- **Float Menu Position (`taFloatMenuPos`):** The last screen coordinates where you placed the in-page floating launcher
- **Local Review Prompt State (`reviewPrompt`):** Tracks locally whether the optional store review reminder was dismissed or snoozed

### C. Ephemeral Session Data (`chrome.storage.session` & In-Memory)
Stored temporarily for the current browser session only:
- Active per-tab sleep timers (`taTimers`) and listening queue lease (`taQueueLease`)
- Per-tab session activation and quality preferences (`taSessionPrefs`), which are **automatically deleted** when a tab is closed
- Real-time playback state (such as current playback position or buffering state) is kept **strictly in memory** and is never written to persistent storage

---

## 3. Network Requests & External Connections

TuneAudio does **not** connect to any developer-operated server, analytics platform, or telemetry endpoint.

Internal calls to `fetch(chrome.runtime.getURL('_locales/.../messages.json'))` read packaged localization files directly from inside the installed extension and do not leave your device.

External network requests occur **only** in the following specific situations:
1. **Listening Queue Link Lookup (`https://www.youtube.com/oembed`):** When you manually paste a YouTube video link into the Listening Queue, TuneAudio queries YouTube's public oEmbed endpoint solely to retrieve the video's title.
2. **YouTube Video Thumbnails (`https://i.ytimg.com/vi/...`):** When displaying video thumbnails in the Audio Mode overlay or popup player cards, your browser loads the video's thumbnail image directly from YouTube's image CDN.
3. **Custom Background Image URL:** If you manually enter an external `https://` image URL in Appearance settings, your browser requests that image directly from the host you specified.
4. **Explicitly Clicked Links:** External links (such as opening the TuneAudio GitHub repository or a browser store review page) are opened only if you click them.

No other external network connections are made by TuneAudio.

---

## 4. Browser Permissions Explained

TuneAudio requests only the permissions defined in `manifest.json` that are required for its features:

| Permission | Why It Is Needed |
|---|---|
| **`storage`** | Saves your preferences, equalizer profile, rules, queue, bookmarks, statistics, float menu position, and temporary session state inside your browser. |
| **`activeTab`** | Interacts with the currently active YouTube or YouTube Music tab when you open the popup or trigger keyboard shortcuts. |
| **`scripting`** | Dynamically injects TuneAudio's content scripts, styles, and page bridge (`src/content/inject.js`) into already-open YouTube or YouTube Music tabs when needed. |
| **`webNavigation`** | Detects single-page navigation changes on YouTube and YouTube Music so Audio Mode, smart rules, quality control, and session state stay synchronized as you switch videos or tracks. |
| **`alarms`** | Powers reliable background sleep timers (which continue working after the popup closes) and periodic cleanup of expired local listening history. |
| **`host_permissions`** (`https://www.youtube.com/*`, `https://music.youtube.com/*`) | Restricts TuneAudio strictly to YouTube and YouTube Music pages. TuneAudio does **not** run on, read, or modify any other website. |

---

## 5. What TuneAudio Never Does

TuneAudio does **NOT**:
- Collect personally identifiable information (PII)
- Track your browsing history outside YouTube/YouTube Music, or transmit any history off your device
- Access your Google or YouTube account credentials
- Use analytics, telemetry, crash-reporting beacons, or tracking cookies
- Display advertisements, sponsored content, or affiliate links
- Execute remote code (enforced by Manifest V3 CSP: `script-src 'self'; object-src 'self'`)
- Share or sell data to any third party

---

## 6. Your Data Controls & Deletion

You retain full control over your local data at all times:
- **Export Your Data:** Export your timestamp bookmarks and notes as **CSV** or **Markdown**, and export your detailed listening history as **CSV**, directly from TuneAudio.
- **Selective Deletion:** Delete individual bookmarks, video note collections, rules, queue items, savings goals, audio profiles, or detailed listening history directly within TuneAudio's interface.
- **Inspect Your Data:** Inspect all stored keys anytime via your browser's Developer Tools (Extension Storage inspector).
- **Complete Removal:** Uninstalling TuneAudio removes all locally stored extension data from your browser. If browser sync was enabled, you can also clear synced extension data via your browser's sync settings.

---

## 7. Changes to This Privacy Policy

If TuneAudio's features, permissions, or storage behavior change in future releases, this Privacy Policy will be updated with a revised **Last Updated** date and published in the official TuneAudio repository.

---

## 8. Contact

For questions, concerns, or requests regarding this Privacy Policy or TuneAudio's data practices, please open an issue on the official TuneAudio repository:

- **Official Repository:** [https://github.com/Val-Zir0/TuneAudio](https://github.com/Val-Zir0/TuneAudio)

---

Copyright (c) Fares Hamed. Project: TuneAudio.
