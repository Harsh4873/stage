# Stage

Camera-enabled rehearsal studio, bottom Star Wars crawl, rolling captions, slide-synced scripts, 3MT pacing timer, and local video recording published at `https://harsh.bet/stage/`.

## Features

- **Live camera + audio meter:** Full-bleed preview with mirror toggle, rule-of-thirds & eye-line guides, camera/mic selector, and script-only fallback when no camera is active.
- **Three teleprompter modes:**
  1. **Star Wars Crawl (Bottom)** — receding 3D perspective crawl anchored over the lower video frame with adjustable tilt, opacity, width, font size, and gold/white ink.
  2. **Rolling Captions (Bottom)** — broadcast-style lower-third caption band highlighting the active sentence.
  3. **Classic Teleprompter** — vertical eye-level scrolling pane beneath the webcam.
- **On-device video recording:** Record clean camera takes or burn captions directly into the exported video using `MediaRecorder` + canvas compositing. Recorded clips never leave the browser.
- **Slide-synced scripts & `.pptx` import:** Split scripts by `## Heading` or `---`, attach local slide images per section, highlight `[PAUSE]` / `[SMILE]` / `[ADVANCE]` cues (excluded from WPM counts), and import PowerPoint slide text & speaker notes right in the browser.
- **3MT & interview pacing:** Free, 1:30 STAR, 3:00 3MT (with amber/red warnings and end chime), 5:00, and 10:00 timers with one-click target WPM matching.
- **Optional owner-vault sync:** Scripts and rehearsal logs work offline and optionally sync under `stage_users/{vaultId}`. Video files never sync.

## Verification

```bash
npm ci
npm test
npm run typecheck
npm run build
```
