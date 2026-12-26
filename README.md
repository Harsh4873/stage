# Stage

Camera-enabled rehearsal studio, bottom Star Wars crawl, rolling captions, slide-synced scripts, 3MT pacing timer, and local video recording published at `https://harsh.bet/stage/`.

## Features

- **Live camera + audio meter:** Full-bleed preview with mirror toggle, rule-of-thirds & eye-line guides, camera/mic selector, and script-only fallback when no camera is active.
- **Four teleprompter layouts:**
  1. **Split Call (default)** — Skype-style 60/40 split with scrolling script text taking 60% on the left (with active reading band, wheel scrubbing, and click-to-jump slides) and your live camera occupying 40% on the top right above the current slide card.
  2. **Star Wars Crawl (Bottom)** — receding 3D perspective crawl over the lower video frame using an outer perspective wrapper with a clean top fade gradient.
  3. **Rolling Captions (Bottom)** — broadcast-style lower-third caption band highlighting the active sentence.
  4. **Overlay** — centered scrolling pane over the video feed.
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
