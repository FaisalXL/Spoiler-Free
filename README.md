# Spoiler Free

A lightweight Chrome extension that intelligently detects and hides web spoilers. Unlike simple keyword blockers, Spoiler Free uses smart DOM traversal to find and blur entire content containers — thumbnails, text, metadata, everything — so nothing slips through.

## Features

- **Blast Radius Algorithm** — Detects a keyword in a text node, then walks up the DOM to find the nearest semantic container (`<article>`, `<li>`, `.post`, YouTube renderers, etc.) and blurs the entire block.
- **Entity + Alias System** — Add a subject like "Resident Evil 9" and the extension auto-fetches aliases from Wikidata (RE9, Biohazard Requiem, Resident Evil IX, etc.). Manual aliases are supported too.
- **Full Blur with Reveal** — Hidden content is blurred in-place with a minimal eye-off icon overlay. Click anywhere to reveal. Original layout and dimensions are preserved.
- **Accessibility** — Adds `aria-hidden` to blurred containers and injects screen-reader announcements. Reveal overlays are keyboard-navigable.
- **Dynamic Content** — A `MutationObserver` with `requestAnimationFrame` batching catches new nodes from infinite-scroll sites (YouTube, Reddit, X/Twitter, news feeds).
- **Light & Dark Themes** — Minimalist popup UI with a theme toggle. Preference is persisted.

## Install from Chrome Web Store

1. Visit the [Spoiler Free listing](https://chrome.google.com/webstore) on the Chrome Web Store.
2. Click **Add to Chrome**.
3. Pin the extension from the toolbar puzzle-piece icon for quick access.

## Install from Source (Development)

1. Clone this repository.
2. Open `chrome://extensions/` in Chrome.
3. Enable **Developer mode** (top-right toggle).
4. Click **Load unpacked** and select the project folder.

## Usage

1. Click the extension icon to open the popup.
2. Enter a subject (e.g. "Resident Evil 9") and optionally add comma-separated aliases. Press **Enter** or click **+**.
3. Wikidata aliases are fetched automatically and merged in the background.
4. Browse normally — any content matching your subjects or their aliases is blurred with an eye-off icon.
5. Click a blurred block to reveal it.
6. Use the master toggle to pause/resume protection without losing your list.

## How It Works

### Blast Radius

When a keyword is found in a text node, the algorithm walks up the DOM (max 12 levels) looking for the nearest meaningful container:

```
Text node: "I can't wait for the RE9 ending…"
            │
            ▼
    Walk up DOM tree
            │
            ├─ <span>          skip (inline)
            ├─ <p>             fallback candidate ✓
            ├─ <div>           skip (no semantic signal)
            └─ <article>       ★ semantic match → BLUR THIS
```

Detected containers include:
- Semantic tags: `<article>`, `<section>`, `<blockquote>`, `<li>`, `<tr>`, `<figure>`, `<details>`, `<aside>`
- Class patterns: `post`, `comment`, `card`, `entry`, `tweet`, `item`, `result`, `snippet`, `story`, `thread`, `reply`, `message`
- ARIA roles: `article`, `listitem`, `comment`, `row`, `treeitem`
- Web Components: YouTube (`ytd-*-renderer`) and Reddit (`shreddit-*`) custom elements

A size guard prevents accidentally hiding the entire page if a container exceeds 70% of the viewport.

### Matching Engine

Matching uses regex word boundaries (`\b`) on every term to prevent false positives:

- Subject: **Resident Evil 9** — matches "Resident Evil 9" but not "Resident Evil 3"
- Alias: **RE9** — matches "RE9" but not "RE90" or "CORE9"

A fast combined regex pre-screens text nodes in O(1). Only on a hit does it iterate individual matchers to resolve the parent entity.

### Wikidata Integration

On submit, the popup queries the free Wikidata API (`wbsearchentities` → `wbgetentities`) to fetch up to 5 known aliases for the subject. These are merged with any manual aliases and saved. If the fetch fails, the extension silently falls back to manual aliases only.

## File Structure

```
├── manifest.json      Manifest V3 configuration
├── content.js         Blast radius + blur overlay + MutationObserver
├── popup.html         Extension popup markup
├── popup.css          Light/dark theme styles
├── popup.js           Entity management + Wikidata fetch
├── icons/
│   ├── icon16.png     Toolbar icon
│   ├── icon48.png     Extensions page icon
│   └── icon128.png    Chrome Web Store icon
└── README.md
```

## Permissions

| Permission | Reason |
|---|---|
| `storage` | Persist subjects, aliases, toggle state, and theme preference. |

No host permissions are required. The Wikidata API is accessed via standard CORS (`origin=*`). The content script runs on all URLs to scan page content.

## Browser Compatibility

Built for Chromium-based browsers supporting Manifest V3:
- Google Chrome 88+
- Microsoft Edge 88+
- Brave, Vivaldi, Opera (recent versions)

## Privacy

Spoiler Free does not collect, transmit, or store any personal data. All subjects and settings are stored locally on your device via `chrome.storage.local`. The only network request is an optional Wikidata API call when adding a new subject, which sends only the subject name you entered.

## License

MIT
