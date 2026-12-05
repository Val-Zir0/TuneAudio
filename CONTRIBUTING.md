# Contributing to TuneAudio

Thank you for your interest in **TuneAudio**!

**Official Repository:** [https://github.com/Val-Zir0/TuneAudio](https://github.com/Val-Zir0/TuneAudio)

---

## Ways You Can Contribute

Community feedback and reports help keep TuneAudio reliable and accessible. You are welcome to submit:

### 1. Bug Reports
If you encounter unexpected behavior on YouTube or YouTube Music, please open an issue on the official repository including:
- **Browser & Version:** e.g., Chrome, Edge, or Brave version
- **TuneAudio Version:** Found in `manifest.json` or `chrome://extensions/`
- **Surface / URL Type:** YouTube Watch, YouTube Live, YouTube Playlist, YouTube Embed, or YouTube Music
- **Steps to Reproduce:** Clear steps leading to the issue
- **Expected vs. Actual Behavior:** What you expected to happen and what happened instead
- **Console / Service Worker Logs (if available):** Any relevant errors from the tab DevTools console or the extension service worker console

### 2. Feature Suggestions
When suggesting an enhancement, please keep TuneAudio's core principles in mind:
- **Free & Non-Commercial:** No paid tiers, subscriptions, accounts, licensing servers, or ads
- **Privacy-First & Local-First:** Zero tracking, zero telemetry, minimal permissions
- **Zero Dependencies:** Pure HTML5, CSS3, and ES6+ JavaScript with no bundler or external runtime frameworks
- **Non-Intrusive:** Respects manual user overrides and preserves YouTube Music audio streams

### 3. Localization Feedback
TuneAudio supports **7 languages** under `_locales/`:
- `ar` (Arabic — RTL), `en` (English), `es` (Spanish), `fr` (French), `hi` (Hindi), `id` (Indonesian), and `pt` (Portuguese)

If you notice awkward phrasing, truncated labels, RTL alignment issues, or missing context in any language, please report the locale code and the screen where it appears.

### 4. Security & Privacy Reports
If you discover a security vulnerability or privacy concern, please avoid posting sensitive exploit details publicly. Use GitHub's private vulnerability reporting (Security Advisories) on the official repository:
- [https://github.com/Val-Zir0/TuneAudio](https://github.com/Val-Zir0/TuneAudio)

---

## Testing Locally (Manual Inspection)

To inspect or test TuneAudio locally in a Chromium-based browser:
1. Open `chrome://extensions/` (or `edge://extensions/`).
2. Enable **Developer mode**.
3. Click **Load unpacked** and select the `TuneAudio` repository root folder.

---

## Licensing & Redistribution Compliance

All contributions, forks, modifications, and redistributions of TuneAudio must strictly comply with the terms of the [LICENSE](LICENSE) file:
- You may freely use, inspect, modify, and redistribute original or modified versions **at no charge**.
- You may **not** sell TuneAudio, sell modified versions or individual features, offer its features behind a paywall or subscription, or bundle it into a paid product.
- All copyright notices and third-party license notices (including the SIL Open Font License 1.1 for the bundled Cairo font) must be preserved intact.

---

## Community Expectations

Please keep all bug reports, suggestions, and discussions respectful, constructive, and clear.

---

Copyright (c) Fares Hamed. Project: TuneAudio.
