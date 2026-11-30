---
name: screencast
description: Record repeatable 4K 30fps product screencasts of SiteOrigin Builder for demos, feature walkthroughs, tutorials, and DaVinci Resolve editing. Prepare a controlled demo scene, drive the headless Electron app through scripts/director.mjs, verify the visible action and result, and validate the finished ProRes editing master before delivery.
---

# SiteOrigin Builder Screencast Skill

Records silent, headless editing footage of the built SiteOrigin Builder Electron app into **30 fps**, **4K (`3840×2160`)** (`1920×1080` logical @ `2x` integer DPR, 16:9) **Apple ProRes 422 LT (`.mov`)** masters for DaVinci Resolve, using `scripts/director.mjs`. Keeps the full 3-pane interface as the default framing and uses **spotlight highlighting** (`spotlightLocator` / `dismissSpotlight`) instead of automatic zooming.

## Required constraints & project defaults

- **Zero leftover image frames on disk.** `director.mjs` spools CDP JPEG frames (`quality: 98`) into one temporary binary file in `workDir`, composites every 30 fps output frame offline in memory straight into `ffmpeg` (`rawvideo`), finalizes atomically via a `.part` rename, and deletes `workDir` in `finally`. Any temporary verification frame goes in `.tmp/` and is deleted immediately after inspection.
- **Verify destination and free disk space before recording.** Never assume a fixed external volume is mounted, and never save rendered video files inside the Git repo or cloud-synced folders (e.g. Dropbox). Confirm the output path with the user (if not already given) and check free space (`df -h <target-dir>`) against the expected clip length (~`2–3.1 GB/min` for 4K 30p ProRes 422 LT).
- **Default capture & encode profile:**
  - Headless always (`SITEORIGIN_HEADLESS=1`, never steals focus or pops up windows).
  - Logical viewport `1920x1080` at `dpr: 2` (`3840x2160` native 4K, verified per decoded frame).
  - Constant `30 fps`, Light appearance by default (`dark` only when demonstrating dark mode).
  - Default codec: **Apple ProRes 422 LT (`.mov`)** via `prores_videotoolbox -profile:v 1 -allow_sw 1 -pix_fmt p210le` (`yuv422p10le`, 10-bit 4:2:2 all-intra for Resolve). Optional validated presets: `'prores422hq'`, `'prores4444'` (`.mov`), or `'h264'` (`.mp4`, `libx264 -crf 12 -g 30 -bf 0`).
  - Documented SDR Rec.709 pipeline (`scale=out_color_matrix=bt709:out_range=tv`, `-colorspace bt709 -color_primaries bt709 -color_trc bt709 -color_range tv`, `-movflags +faststart`). Re-verify color in DaVinci Resolve whenever capture, FFmpeg, or delivery settings change.
- **Clean vs composited plates:** `includeCursor: false` disables the cursor and click ripples; `includeSpotlights: false` disables spotlight overlays. Set both to `false` for a completely effect-free clean UI plate.

## Architecture (`scripts/director.mjs`)

1. **Clean UI capture:** CDP `Page.startScreencast` (`format: 'jpeg', quality: 98`) spools timestamped UI frames into one temp binary file while real Playwright pointer/keyboard events drive genuine hover and click states (including child `<iframe>` targets via viewport-mapped `win.mouse.click`).
2. **Deterministic 30 fps overlay compositing (`stopRecording()`):** Samples authored overlays at exact mathematical `t = n / 30` (note: authored cursor/click/spotlight motion is deterministic at 30 fps, while actual app UI animation depends on captured renderer frames):
   - Validates every decoded UI frame matches the expected `3840x2160` raster (fails instead of silently upscaling) and captures a final screenshot right before stopping so the terminal result state is never dropped.
   - Composites `300ms` smoothstep spotlights, tip-anchored click ripples synced to the bottom of the `80ms` press, and the `36x45` CSS px (`72x90` @ 2x) dark-with-white-outline cursor with a libvips-blurred silhouette shadow that moves closer and tightens on press.
3. **Frame-accurate `shots.json` sidecar (`schemaVersion: 2`):** Records `{ tSec, frame, label, box }` cues, full `timeline` (`initialCursor`, `moves`, `clicks`, `spotlights`), `capturedRasters`, `capturedUiFrames`, `maxUiGapMs`, and `finalFrameAgeMs`.

## Plan → Prepare → Record → Verify

1. **Plan (outcome contract):** Before writing a scene script, define: (a) starting state, (b) real user action, (c) observable result that proves it worked, (d) essential text/values that must be legible at the intended player size, and (e) clean exit state. Default to one clear outcome per clip.
2. **Prepare (before `startRecording()`):**
   - Rebuild the app (`npm run build`) if `out/` is stale.
   - Use ordinary Playwright calls on `d.win` to load a clean disposable project, wait for fonts/images/preview hydration, and dismiss onboarding checklists, toasts, and unrelated chrome. Timed director helpers (`moveTo`, `click*`, `hover*`, `spotlight*`, `park*`, `typeHuman`) are **recording-only** and throw if called before `startRecording()`.
   - Use one director instance per take and always wrap in `try / finally { await d.close(); }`.
3. **Record (`Locate → move → settle → act → verify result → dwell`):**
   - **Real input & target re-validation:** `clickLocator` and `clickIframeLocator` both move along a curved Bézier arc, pause `settleBeforeClickMs = 240` for target localization and `:hover` paint, re-check target geometry, press down (`80ms`), and dispatch a real `win.mouse.click`.
   - **Dwell is audience hold, not readiness:** Always assert/wait for the visible UI result (`waitFor`, text/style check) *before* calling `dwell('state' | 'inspect' | 'dense' | ms)` (`900` / `1800` / `2800` ms starting points).
   - **Cause-and-effect spotlight discipline:** Highlight a control while explaining the input, then call `dismissSpotlight()` *before* showing a preview result if the spotlight would blur or dim the preview. Never replace an active spotlight without dismissing it first.
   - **One independent focus of attention:** Avoid moving the cursor during spotlight fades or unrelated panel transitions.
   - **Clear & neutral parking:** Never leave the cursor tip covering text or controls being read; after any destructive click (delete/remove), move to a neutral spot (`parkCursor` / `parkOffLocator`) so the next row's hover or red delete button doesn't light up.
   - **Caption safe-zone:** Keep active clicks, popovers, context menus, and spotlight targets above the bottom ~15% caption band.
   - **Semantic cues:** Call `d.cue('action:...')` and `d.cue('result:...')` at observed milestones for frame-accurate editing markers.
4. **Verify before delivery:**
   - Run `ffprobe -v error -select_streams v:0 -count_frames -show_entries stream=codec_name,profile,width,height,pix_fmt,r_frame_rate,avg_frame_rate,nb_read_frames,color_space,color_transfer,color_primaries,color_range -show_entries format=duration,size -of json <output>` and verify dimensions, codec/profile, `nb_read_frames`, duration, and `bt709` tags.
   - Check `capturedRasters` in `shots.json` confirms native `["3840x2160"]` capture (no silent downscale/upscale) and inspect `maxUiGapMs` / `finalFrameAgeMs`.
   - Extract temporary verification frames at the intended player width (e.g. `640px` for mobile checks) into `.tmp/`, confirm essential text/controls and before/result states are readable and unobstructed, and delete `.tmp/` frames immediately.
   - Confirm zero leftover PNG/JPEG files remain in the output folder or `.tmp/`.

## Minimal scene pattern

```js
import { createScreencastDirector } from '../.agents/skills/screencast/scripts/director.mjs';

const d = await createScreencastDirector({
  outputPath: '/path/to/local/video-output/clip.mov',
  shotsPath: '/path/to/local/video-output/clip-shots.json',
});
try {
  // 1. Prepare clean fixture state with d.win BEFORE startRecording()
  await d.startRecording({ initialCursor: [780, 460] });
  await d.dwell('state');

  // 2. Act -> verify real visible result -> hold for viewer
  await d.clickLocator(d.win.locator('.dock-tab', { hasText: 'Site styles' }).first(), 'open-site-styles');
  await d.win.locator('.ss-color').first().waitFor({ state: 'visible', timeout: 5000 });
  d.cue('result:site-styles-ready');
  await d.dwell('state');

  await d.spotlightLocator(d.win.locator('.dock').first(), 'highlight-site-styles', { padding: 8 });
  await d.dwell('inspect');
  await d.dismissSpotlight();
  await d.stopRecording();
} finally {
  await d.close();
}
```
