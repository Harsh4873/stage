# Stage

Camera-enabled rehearsal studio, bottom Star Wars crawl, rolling captions, slide-synced scripts, 3MT pacing timer, and local video recording published at `https://harsh.bet/stage/`.

## Features

Five hash-routed tabs (`#studio`, `#editor`, `#slides`, `#takes`, `#settings`) plus documentation at `https://harsh.bet/stage/documentation/`:

- **Minimal single-bar interface:** One slim header combines navigation (`Studio`, `Script`, `Slides`, `Takes`, `Settings`) with no permanent sidebar squeezing the prompter. Pick or edit scripts directly from the quiet bar above the stage.
- **Native smooth scrolling & clearer typography:** Full-width reading measure, soft top/bottom fade masks, calm eye-line guide, muted inline cues, and labeled `Speed` / `Text` controls with live numbers.
- **Switchable & resizable Split view:** Flip the camera between `Left` and `Right`, drag the vertical divider to resize script vs. camera (`35%–78%`), and drag the horizontal divider to resize camera height above the slide card (double-click any divider to reset).
- **Reliable one-click recording:** Clicking `Record` turns on the camera automatically if off (falling back to video-only when no mic is found), lets you cancel during countdown, shows a live `REC` timer and glowing border across tabs, flushes final frames before saving, validates non-empty blobs, and opens an instant playback/download modal (with a count badge on `Takes`).
- **Four teleprompter layouts:**
  1. **Split Call (default)** — Skype-style 60/40 split with scrolling script text taking 60% on the left (with live Pace Coach badge, active reading band, wheel scrubbing, and click-to-jump slides) and your live camera occupying 40% on the top right above the current slide card.
  2. **Star Wars Crawl (Bottom)** — receding 3D perspective crawl over the lower video frame using an outer perspective wrapper with a clean top fade gradient.
  3. **Rolling Captions (Bottom)** — broadcast-style lower-third caption band highlighting the active sentence.
  4. **Overlay** — centered scrolling pane over the video feed.
- **Editor & readability:** Cue quick-insert buttons, Find & Replace, speaking readability panel (120/145/165 WPM estimates + >28-word sentence warnings), and Markdown export.
- **Clean script tools & exports:** Import `.txt`, `.md`, or `.pptx` speaker notes, duplicate scripts, undo deletes via toast, choose `Sans` or `Serif` and line spacing, and export `.md`, clean plain `.txt`, or timed `.srt` subtitles.
- **Clip review, persistence & shortcuts:** Click the progress bar to jump anywhere in Split mode, review recorded clips at `1×–2×` speed, keep clips across refreshes locally in `IndexedDB` (never uploaded), discard or clear clips anytime, restore scripts/logs from JSON backups, optionally auto-pause on `[PAUSE]` cues, drag slides to reorder, and press `?` in Studio for shortcuts (`[`/`]` resize text).
- **Fast local-first loading:** Firebase sync code is lazy-loaded only when signed in or when clicking Sync.
- **Takes & history library:** Rehearsal KPIs, filter by script, inline notes, delete, CSV export, and multi-clip in-session video playback (clips stay local).
- **3MT & interview pacing:** Free, 0:30 Elevator, 1:30 STAR, 3:00 3MT (with amber/red warnings and end chime), 5:00, 10:00, and 20:00 Defense timers with one-click target WPM matching and optional per-slide time budgets.
- **Persistent slide images, fullscreen pill, silence pause & flags:** Store slide images locally in `IndexedDB` (with batch upload and remove), use an auto-fading control pill in fullscreen, optionally pause scrolling when you stop speaking (local mic level only), and press `B` to flag moments for clickable jump-to review inside Takes.
- **Optional owner-vault sync:** Scripts and rehearsal logs work offline and optionally sync under `stage_users/{vaultId}`. Video files never sync.

## Verification

```bash
npm ci
npm test
npm run typecheck
npm run build
```
