---
name: screencast
description: Record consistent, smooth 30fps 4K (3840x2160) product screencasts of SiteOrigin Builder showing the full interface with CPU-independent deterministic cursor rendering (Fitts's law, cubic Bézier arcs with quintic smoothstep, tip-anchored press/ripple clicks, humanized typing) and spotlight highlighting, piped straight into ffmpeg with zero temporary image files left on disk. Use whenever recording demo clips, YouTube footage, or feature walkthroughs of SiteOrigin Builder.
---

# SiteOrigin Builder Screencast Skill

Records real, headless interactions of the built SiteOrigin Builder Electron app into silky-smooth **30 fps**, **4K (`3840×2160`)** (`1920×1080` logical @ `2x` integer DPR, 16:9) **Apple ProRes 422 LT (`.mov`)** editing masters for DaVinci Resolve. Shows the full 3-pane interface cleanly and uses **spotlight highlighting** (`spotlightLocator` / `dismissSpotlight`) instead of zooming when drawing attention to a panel or control.

## Non-negotiable rules

1. **Zero leftover PNG/JPEG frames on disk.** `director.mjs` spools raw CDP JPEG frames into one temporary binary file in `workDir` during capture, composites every 30 fps output frame offline in memory straight into `ffmpeg` (`rawvideo`), and deletes `workDir` in `finally`. If you ever extract a verification frame with `ffmpeg`, write it to `.tmp/` and delete it immediately after inspecting it.
2. **Consistent capture & encode settings across every video:**
   - Logical viewport: `1920x1080`
   - DPR: `2` (native 4K `3840x2160`, exact 16:9)
   - Frame rate: `30 fps` (constant frame rate, all-intra mezzanine)
   - Default codec (DaVinci Resolve master): **Apple ProRes 422 LT (`.mov`)** via `prores_videotoolbox -profile:v 1 -allow_sw 1 -pix_fmt p210le` (`yuv422p10le`, 10-bit 4:2:2 all-intra — preserves vertical chroma on crisp UI lines and prevents banding on spotlight blur fades, native Apple Silicon hardware encode/decode, instant Resolve scrubbing, ~2.5 GB/min). Optional presets: `codec: 'prores422hq'` / `'prores4444'` (`.mov`) or `codec: 'h264'` (`.mp4`, `libx264 -crf 12 -g 30 -bf 0`).
   - Color pipeline: explicit SDR Rec.709 (`scale=out_color_matrix=bt709:out_range=tv`, `-colorspace bt709 -color_primaries bt709 -color_trc bt709 -color_range tv`, `-movflags +faststart`) so UI whites and accent colors match DaVinci Resolve and QuickTime with zero gamma/matrix drift.
   - Appearance: `light` by default (switch to `dark` only when demonstrating dark mode)
   - Full interface framing: showcase the full editor window rather than zooming into tiny regions; use `spotlightLocator()` to highlight a panel or control when focus is needed, then `dismissSpotlight()` before moving on.
   - Headless always (`SITEORIGIN_HEADLESS=1`, never steals focus or pops up windows).
3. **Verify output location and free disk space before recording.** Never assume a fixed external volume or path is mounted, and never save rendered video files inside the Git repo or cloud-synced folders (e.g. Dropbox). Before recording, confirm the destination path with the user (if not already given) and check available free space on the target volume (`df -h <target-dir>`) against the expected clip length (~`2–2.5 GB/min` for 4K 30fps ProRes 422 LT).

## Architecture (`scripts/director.mjs`)

Import `createScreencastDirector` from `.agents/skills/screencast/scripts/director.mjs`. It uses a **CPU-independent offline compositing pipeline** so cursor glides, clicks, and spotlight fades never stutter even when Chromium, Vite, or React spikes CPU:

1. **Clean UI capture (no DOM cursor or blur overhead):** CDP `Page.startScreencast` (`format: 'jpeg', quality: 96`) appends timestamped UI frames into a single temporary binary spool in `workDir` (deleted in `finally`) while real Playwright mouse events drive genuine hover/click states along the exact planned Bézier path.
2. **Deterministic offline 30 fps render (`stopRecording()`):** For every integer frame `n = 0..totalFrames-1` at exact mathematical time `t = n / 30`:
   - Selects the newest UI frame with `pts <= t` (decoded with `sharp` only when the UI frame changes).
   - Composites Daintree-style **spotlight highlighting** (`spotlightLocator` / `dismissSpotlight`, `300ms` smoothstep fade, blurred/dimmed rounded-rect cutout).
   - Composites expanding click ripples anchored to the click coordinates right at the bottom of the `80ms` press (simultaneous with the real UI click).
   - Composites the high-visibility **`36x45` CSS px (`72x90` @ 2x) dark-with-white-outline cursor** with a libvips-blurred solid-black silhouette shadow that moves closer and tightens during press-down, along Fitts's-law cubic Bézier arcs with quintic `smootherstep` easing (`6u^5 - 15u^4 + 10u^3`), sub-pixel SVG placement, and tip-anchored press scale — piped as packed RGBA directly into `ffmpeg` (`-f rawvideo -pixel_format rgba -framerate 30`) with backpressure-safe `drain` handling.
   - Optional `includeCursor: false` renders a clean cursor-free UI master while still exporting the full mathematical `timeline` (`initialCursor`, `moves`, `clicks`, `spotlights`) for post-production.
3. **Automatic `shots.json` cue & timeline log:** Every `click*`, `hover*`, `spotlight*`, and `cue()` records `{ tSec, label, box }` alongside the full deterministic `timeline`, `colorSpace`, `totalFrames`, `capturedUiFrames`, and `maxUiGapMs` diagnostics.

## Cursor & pacing mechanics

- **Arrive → brief settle → click:** `clickLocator` and `clickIframeLocator` default to `settleBeforeClickMs = 240` between cursor arrival and the `80ms` press-down so viewers localize the target and see genuine `:hover` feedback before the click fires.
- **Sequential motion:** Never move the cursor while a spotlight fade (`300ms`) or major panel transition is running — `spotlightLocator()` and `dismissSpotlight()` await their fade so only one motion happens at a time.
- **Clear & neutral parking:** Never leave the cursor tip covering text or controls being inspected, and after any destructive click (delete/remove) immediately move to a neutral spot (`parkCursor` / `parkOffLocator`) so the next row's hover or red delete action doesn't accidentally light up.
- **Caption safe-zone:** Keep active clicks, popovers, context menus, and spotlight targets above the bottom ~15% caption band (scroll the canvas/panel up first if a target sits near the bottom edge).
- **Clean state before capture:** Dismiss first-run dialogs, onboarding checklists, toasts, and any test/private paths before calling `startRecording()`.
- **Standard dwell helpers:** Use `dwell('state')` (`900ms` after a simple state change), `dwell('inspect')` (`1800ms` on a key panel/dialog/result), or `dwell('dense')` (`2800ms` on dense views like SEO or Settings).

## Quick workflow

1. **Build the app** if `out/` is stale:
   ```bash
   npm run build
   ```
2. **Write a short scene script** (temporary scripts go in `.tmp/` and are deleted afterwards):
   ```js
   import { createScreencastDirector } from '../.agents/skills/screencast/scripts/director.mjs';

   const d = await createScreencastDirector({
     outputPath: '/path/to/local/video-output/clip.mov',
     shotsPath: '/path/to/local/video-output/clip-shots.json',
   });
   try {
     // Prepare clean project state BEFORE startRecording() (dismiss checklists/toasts)
     await d.startRecording();
     await d.dwell('state');
     await d.clickLocator(d.win.locator('.dock-tab', { hasText: 'Site styles' }).first(), 'open-site-styles');
     await d.dwell('state');
     await d.spotlightLocator(d.win.locator('.dock'), 'highlight-site-styles', { padding: 8 });
     await d.dwell('inspect');
     await d.dismissSpotlight();
     await d.stopRecording();
   } finally {
     await d.close(); // Always closes Electron and deletes temp workDir + spool
   }
   ```
3. **Verify before finishing:**
   - Run `ffprobe` to confirm `3840x2160`, `30/1` fps, `prores` (`LT` / `yuv422p10le`), `bt709` color tags, and expected `totalFrames` / duration.
   - Optionally extract one temporary phone-width (`640px`) check frame into `.tmp/`, inspect legibility, and delete it immediately.
   - Confirm zero temporary PNG/JPEG files remain in the output folder or `.tmp/`.
