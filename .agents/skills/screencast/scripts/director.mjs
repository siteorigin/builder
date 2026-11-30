import { _electron as electron } from 'playwright';
import sharp from 'sharp';
import { spawn } from 'node:child_process';
import { closeSync, createWriteStream, mkdirSync, mkdtempSync, openSync, readSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, extname, join, resolve } from 'node:path';

export const DEFAULT_WIDTH = 1920;
export const DEFAULT_HEIGHT = 1080;
export const DEFAULT_DPR = 2;
export const DEFAULT_FPS = 30;
const VALID_CODECS = new Set(['prores422lt', 'prores422hq', 'prores4444', 'h264']);

// Daintree pointer geometry, scaled to crisp 36x45 CSS px (72x90 @ 2x) for 4K / mobile readability.
const CURSOR_SVG_PATH = 'M2.5 1L17.5 13.5H9.5L14 22L11 23.5L6.5 15L2.5 19.5V1Z';
const CURSOR_TIP_X = 2.5;
const CURSOR_TIP_Y = 1.0;
const CURSOR_SCALE_CSS = 1.8; // 20x25 * 1.8 = 36x45 CSS px

const FITTS_A = 120;
const FITTS_B = 190;
const FITTS_DEFAULT_W = 40;
const TWO_PHASE_THRESHOLD = 300;
const SETTLE_BEFORE_CLICK_MS = 240;
const PRESS_DOWN_MS = 80;
const RELEASE_UP_MS = 120;
const RIPPLE_MS = 400;
const SPOTLIGHT_FADE_MS = 300;
const SPOTLIGHT_RADIUS = 12;

export const DWELL_MS = {
  state: 900,
  inspect: 1800,
  dense: 2800
};

function fittsDuration(dist, targetWidth) {
  const w = targetWidth ?? FITTS_DEFAULT_W;
  const t = FITTS_A + FITTS_B * Math.log2(1 + dist / Math.max(8, w));
  return Math.min(2200, Math.max(240, t));
}

function cubicBezier(t, p0, p1, p2, p3) {
  const u = 1 - t;
  return u * u * u * p0 + 3 * u * u * t * p1 + 3 * u * t * t * p2 + t * t * t * p3;
}

/** Quintic smoothstep: C2-continuous, zero velocity and zero acceleration at both endpoints. */
function smootherstep(u) {
  const t = Math.min(1, Math.max(0, u));
  return t * t * t * (t * (t * 6 - 15) + 10);
}

/** Plan one deterministic curved cubic Bézier path in CSS pixels (shared by live mouse & offline renderer). */
function planBezierMove(fromX, fromY, toX, toY, startMs, durationMs) {
  const dx = toX - fromX;
  const dy = toY - fromY;
  const dist = Math.sqrt(dx * dx + dy * dy);
  const perpX = dist > 0 ? -dy / dist : 0;
  const perpY = dist > 0 ? dx / dist : 0;

  // Deterministic gentle bow direction derived from coordinates so moves feel natural and varied
  const sign = Math.sin(fromX * 0.013 + toY * 0.017 + dist * 0.007) >= 0 ? 1 : -1;
  const p1Dist = Math.min(Math.sqrt(dist) * 1.9, 68);
  const isSCurve = dist > TWO_PHASE_THRESHOLD && Math.abs(Math.cos(fromY * 0.019 + toX * 0.011)) > 0.85;

  let p1t, p2t, p2Dist, p2Sign;
  if (isSCurve) {
    p1t = 0.24;
    p2t = 0.66;
    p2Dist = p1Dist * 0.55;
    p2Sign = -sign;
  } else {
    p1t = 0.30;
    p2t = 0.88;
    p2Dist = p1Dist * 0.16;
    p2Sign = sign;
  }

  return {
    startMs,
    endMs: startMs + durationMs,
    fromX,
    fromY,
    toX,
    toY,
    p1x: fromX + dx * p1t + perpX * p1Dist * sign,
    p1y: fromY + dy * p1t + perpY * p1Dist * sign,
    p2x: fromX + dx * p2t + perpX * p2Dist * p2Sign,
    p2y: fromY + dy * p2t + perpY * p2Dist * p2Sign
  };
}

function evalMoveAt(move, tMs) {
  if (tMs <= move.startMs) return { x: move.fromX, y: move.fromY };
  if (tMs >= move.endMs) return { x: move.toX, y: move.toY };
  const u = (tMs - move.startMs) / (move.endMs - move.startMs);
  const e = smootherstep(u);
  return {
    x: cubicBezier(e, move.fromX, move.p1x, move.p2x, move.toX),
    y: cubicBezier(e, move.fromY, move.p1y, move.p2y, move.toY)
  };
}

function gaussianRandom(mean, stdev) {
  const u = 1 - Math.random();
  const v = Math.random();
  const z = Math.sqrt(-2.0 * Math.log(u)) * Math.cos(2.0 * Math.PI * v);
  return Math.max(20, z * stdev + mean);
}

function getTypingDelay(char, prevChar, baseMean) {
  if (Math.random() < 0.01) return gaussianRandom(850, 220);
  let mean = baseMean;
  let stdev = baseMean * 0.18;
  if (/[.!?,;:]/.test(prevChar)) {
    mean = baseMean * 3.0;
    stdev = baseMean * 0.9;
  } else if (prevChar === ' ') {
    mean = baseMean * 2.0;
    stdev = baseMean * 0.5;
  } else if (/[a-zA-Z]/.test(char) && /[a-zA-Z]/.test(prevChar)) {
    mean = baseMean * 0.72;
    stdev = baseMean * 0.12;
  }
  return gaussianRandom(mean, stdev);
}

/** Alpha-blend a small straight-RGBA tile onto a full-frame RGBA buffer at integer (dstX, dstY). */
function blendTileOntoFrame(frameBuf, frameW, frameH, tileBuf, tileW, tileH, dstX, dstY, globalAlpha = 1) {
  const x0 = Math.max(0, dstX);
  const y0 = Math.max(0, dstY);
  const x1 = Math.min(frameW, dstX + tileW);
  const y1 = Math.min(frameH, dstY + tileH);
  if (x0 >= x1 || y0 >= y1) return;

  for (let y = y0; y < y1; y++) {
    const sy = y - dstY;
    let dstOff = (y * frameW + x0) * 4;
    let srcOff = (sy * tileW + (x0 - dstX)) * 4;
    for (let x = x0; x < x1; x++) {
      const saRaw = tileBuf[srcOff + 3];
      if (saRaw !== 0) {
        const a = (saRaw * globalAlpha) / 255;
        if (a >= 0.996) {
          frameBuf[dstOff] = tileBuf[srcOff];
          frameBuf[dstOff + 1] = tileBuf[srcOff + 1];
          frameBuf[dstOff + 2] = tileBuf[srcOff + 2];
          frameBuf[dstOff + 3] = 255;
        } else {
          const inv = 1 - a;
          frameBuf[dstOff] = (tileBuf[srcOff] * a + frameBuf[dstOff] * inv + 0.5) | 0;
          frameBuf[dstOff + 1] = (tileBuf[srcOff + 1] * a + frameBuf[dstOff + 1] * inv + 0.5) | 0;
          frameBuf[dstOff + 2] = (tileBuf[srcOff + 2] * a + frameBuf[dstOff + 2] * inv + 0.5) | 0;
          frameBuf[dstOff + 3] = 255;
        }
      }
      dstOff += 4;
      srcOff += 4;
    }
  }
}

/**
 * Evaluate exact cursor position, press scale, active ripples, and spotlight state at mathematical time tMs.
 * 100% deterministic and independent of CPU load or frame capture jitter.
 */
function evaluateOverlayState(timeline, tMs) {
  // 1. Cursor position
  let x = timeline.initialCursor.x;
  let y = timeline.initialCursor.y;
  for (const m of timeline.moves) {
    if (tMs < m.startMs) break;
    const p = evalMoveAt(m, tMs);
    x = p.x;
    y = p.y;
  }

  // 2. Press scale (anchored to cursor tip) & independent ripples (anchored to click coordinates)
  let pressScale = 1.0;
  const ripples = [];
  for (const c of timeline.clicks) {
    // Press down: [tClick - PRESS_DOWN_MS, tClick] -> 1.0 -> 0.85
    const pressStart = c.tMs - PRESS_DOWN_MS;
    const releaseEnd = c.tMs + RELEASE_UP_MS;
    if (tMs >= pressStart && tMs < c.tMs) {
      const u = (tMs - pressStart) / PRESS_DOWN_MS;
      pressScale = 1.0 - 0.15 * (u * u); // ease-in press
    } else if (tMs >= c.tMs && tMs <= releaseEnd) {
      const u = (tMs - c.tMs) / RELEASE_UP_MS;
      const e = 1 - (1 - u) * (1 - u); // ease-out release
      pressScale = 0.85 + 0.15 * e;
    }
    // Ripple starts right at c.tMs (exact bottom of press, simultaneous with UI click)
    if (tMs >= c.tMs && tMs <= c.tMs + RIPPLE_MS) {
      const u = (tMs - c.tMs) / RIPPLE_MS;
      const e = 1 - Math.pow(1 - u, 3);
      ripples.push({
        x: c.x,
        y: c.y,
        radiusCss: 10 + 30 * e,
        opacity: 0.55 * (1 - e)
      });
    }
  }

  // 3. Spotlight state (smooth 300ms fade in/out)
  let spotlight = null;
  for (const sp of timeline.spotlights) {
    if (tMs < sp.startMs) continue;
    const fadeInEnd = sp.startMs + SPOTLIGHT_FADE_MS;
    const endMs = sp.endMs ?? Infinity;
    const fadeOutEnd = endMs + SPOTLIGHT_FADE_MS;
    if (tMs <= fadeOutEnd) {
      let alpha = 1;
      if (tMs < fadeInEnd) {
        alpha = smootherstep((tMs - sp.startMs) / SPOTLIGHT_FADE_MS);
      } else if (tMs > endMs) {
        alpha = 1 - smootherstep((tMs - endMs) / SPOTLIGHT_FADE_MS);
      }
      if (alpha > 0.005) spotlight = { rect: sp.rect, alpha };
    }
  }

  return { x, y, pressScale, ripples, spotlight };
}

/** Rasterize a tiny sub-pixel-accurate SVG tile for the cursor tip at (xPx, yPx) with scale. */
async function renderCursorTile(xPx, yPx, pressScale, dpr) {
  // Generous padding so the Gaussian shadow blur decays cleanly to zero well inside the tile edge.
  const pad = Math.ceil(30 * dpr);
  const scale = CURSOR_SCALE_CSS * dpr * pressScale;
  const tileW = Math.ceil(24 * CURSOR_SCALE_CSS * dpr) + pad * 2;
  const tileH = Math.ceil(28 * CURSOR_SCALE_CSS * dpr) + pad * 2;

  // Keep sub-pixel fractional placement inside the SVG transform while placing the tile at integer pixels
  const dstX = Math.floor(xPx - pad);
  const dstY = Math.floor(yPx - pad);
  const fracX = xPx - dstX;
  const fracY = yPx - dstY;
  // Physical elevation: as the cursor presses down toward the surface (pressDepth 0 -> 1),
  // its shadow moves closer, tightens in blur radius, and gets slightly crisper.
  const pressDepth = Math.min(1, Math.max(0, (1 - pressScale) / 0.15));
  const shadowDy = (3.2 - 2.4 * pressDepth) * dpr;
  const shadowDx = (0.6 - 0.45 * pressDepth) * dpr;
  const shadowBlur = Math.max(0.6, (3.2 - 2.1 * pressDepth) * dpr);
  const shadowOpacity = (0.34 + 0.08 * pressDepth).toFixed(3);

  const shadowSvg = Buffer.from(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${tileW}" height="${tileH}" viewBox="0 0 ${tileW} ${tileH}">
      <g transform="translate(${(fracX + shadowDx).toFixed(3)}, ${(fracY + shadowDy).toFixed(3)}) scale(${scale.toFixed(4)}) translate(${-CURSOR_TIP_X}, ${-CURSOR_TIP_Y})">
        <path d="${CURSOR_SVG_PATH}" fill="rgba(0,0,0,${shadowOpacity})" stroke="rgba(0,0,0,${shadowOpacity})" stroke-width="1.8" stroke-linejoin="round"/>
      </g>
    </svg>`
  );

  const cursorSvg = Buffer.from(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${tileW}" height="${tileH}" viewBox="0 0 ${tileW} ${tileH}">
      <g transform="translate(${fracX.toFixed(3)}, ${fracY.toFixed(3)}) scale(${scale.toFixed(4)}) translate(${-CURSOR_TIP_X}, ${-CURSOR_TIP_Y})">
        <path d="${CURSOR_SVG_PATH}" fill="#111318" stroke="#FFFFFF" stroke-width="1.8" stroke-linejoin="round"/>
      </g>
    </svg>`
  );

  // Blur the solid-black silhouette cleanly in libvips (avoids librsvg feDropShadow box clipping),
  // then composite the crisp vector cursor on top.
  const data = await sharp(shadowSvg)
    .ensureAlpha()
    .blur(shadowBlur)
    .composite([{ input: cursorSvg, blend: 'over' }])
    .raw()
    .toBuffer();
  return { data, width: tileW, height: tileH, dstX, dstY };
}

/** Rasterize a small click ripple tile centered at (cxPx, cyPx). */
async function renderRippleTile(cxPx, cyPx, radiusPx, opacity, dpr, isDark) {
  const pad = Math.ceil(6 * dpr);
  const half = Math.ceil(radiusPx) + pad;
  const size = half * 2;
  const dstX = Math.floor(cxPx - half);
  const dstY = Math.floor(cyPx - half);
  const localCx = cxPx - dstX;
  const localCy = cyPx - dstY;

  const fill = isDark ? '255,255,255' : '15,23,42';
  const strokeW = (2 * dpr).toFixed(1);
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 ${size} ${size}">
    <circle cx="${localCx.toFixed(2)}" cy="${localCy.toFixed(2)}" r="${radiusPx.toFixed(2)}" fill="rgba(${fill},${(opacity * 0.34).toFixed(3)})" stroke="rgba(${fill},${(opacity * 0.78).toFixed(3)})" stroke-width="${strokeW}"/>
  </svg>`;
  const data = await sharp(Buffer.from(svg)).ensureAlpha().raw().toBuffer();
  return { data, width: size, height: size, dstX, dstY };
}

/** Build a blurred, dimmed, rounded-rect-cutout full-frame RGBA overlay for a UI frame + spotlight rect. */
async function buildSpotlightOverlay(baseRgba, outW, outH, rectCss, dpr, isDark) {
  const dimAlpha = isDark ? 0.56 : 0.36;
  const dimColor = isDark ? { r: 0, g: 0, b: 0, alpha: dimAlpha } : { r: 15, g: 23, b: 42, alpha: dimAlpha };

  const rx = Math.round(rectCss.x * dpr);
  const ry = Math.round(rectCss.y * dpr);
  const rw = Math.round(rectCss.width * dpr);
  const rh = Math.round(rectCss.height * dpr);
  const rad = Math.max(0, Math.min(Math.round(SPOTLIGHT_RADIUS * dpr), Math.floor(rw / 2), Math.floor(rh / 2)));
  const x2 = rx + rw;
  const y2 = ry + rh;

  const hole =
    `M${rx + rad} ${ry} H${x2 - rad} A${rad} ${rad} 0 0 1 ${x2} ${ry + rad} ` +
    `V${y2 - rad} A${rad} ${rad} 0 0 1 ${x2 - rad} ${y2} ` +
    `H${rx + rad} A${rad} ${rad} 0 0 1 ${rx} ${y2 - rad} ` +
    `V${ry + rad} A${rad} ${rad} 0 0 1 ${rx + rad} ${ry} Z`;
  const maskSvg = Buffer.from(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${outW}" height="${outH}"><path fill-rule="evenodd" fill="#ffffff" d="M0 0 H${outW} V${outH} H0 Z ${hole}"/></svg>`
  );

  // Blur + dim the UI frame, then punch the rounded cutout with dest-in so the spotlighted area stays razor sharp
  const blurredDim = await sharp(baseRgba, { raw: { width: outW, height: outH, channels: 4 } })
    .blur(5 * dpr)
    .composite([
      {
        input: { create: { width: outW, height: outH, channels: 4, background: dimColor } },
        blend: 'over'
      },
      {
        input: maskSvg,
        blend: 'dest-in'
      }
    ])
    .ensureAlpha()
    .raw()
    .toBuffer();

  return blurredDim;
}

export async function createScreencastDirector({
  outputPath,
  shotsPath,
  width = DEFAULT_WIDTH,
  height = DEFAULT_HEIGHT,
  dpr = DEFAULT_DPR,
  fps = DEFAULT_FPS,
  appearance = 'light',
  codec = 'prores422lt', // 'prores422lt' (.mov, DaVinci Resolve default) | 'prores422hq' | 'prores4444' | 'h264' (.mp4)
  crf = 12,
  jpegQuality = 98,
  includeCursor = true,
  includeSpotlights = true
}) {
  if (!outputPath || typeof outputPath !== 'string') {
    throw new Error('createScreencastDirector requires a valid outputPath');
  }
  if (!VALID_CODECS.has(codec)) {
    throw new Error(`Unsupported codec "${codec}". Expected one of: ${[...VALID_CODECS].join(', ')}`);
  }
  if (!(width > 0 && height > 0 && dpr > 0 && fps > 0)) {
    throw new Error(`Invalid capture geometry/rate: ${width}x${height} @ ${dpr}x, ${fps} fps`);
  }

  const resolvedOutput = resolve(outputPath);
  const resolvedShots = resolve(
    shotsPath ??
      (/\.(mov|mp4)$/i.test(resolvedOutput)
        ? resolvedOutput.replace(/\.(mov|mp4)$/i, '-shots.json')
        : `${resolvedOutput}-shots.json`)
  );
  if (resolvedShots === resolvedOutput) {
    throw new Error(`shotsPath must differ from outputPath ("${resolvedOutput}")`);
  }

  mkdirSync(dirname(resolvedOutput), { recursive: true });
  mkdirSync(dirname(resolvedShots), { recursive: true });
  const workDir = realpathSync(mkdtempSync(join(tmpdir(), 'so-screencast-')));
  const spoolPath = join(workDir, 'ui-frames.bin');

  let app = null;
  let win = null;
  let cdp = null;
  try {
    app = await electron.launch({
      args: ['.'],
      env: {
        ...process.env,
        SITEORIGIN_HEADLESS: '1',
        SITEORIGIN_USER_DATA: join(workDir, 'userdata'),
        OPENAI_API_KEY: '',
        ANTHROPIC_API_KEY: ''
      }
    });

    win = await app.firstWindow();
    const initPause = (ms) => win.waitForTimeout(ms);

    await win.waitForSelector('.welcome');
    await app.evaluate(
      ({ BrowserWindow }, [w, h]) => {
        const bw = BrowserWindow.getAllWindows()[0];
        bw.unmaximize();
        bw.setContentSize(w, h);
      },
      [width, height]
    );
    await initPause(450);

    await win.evaluate((mode) => window.builder.app.setSettings({ appearance: mode }), appearance);
    await win.emulateMedia({ colorScheme: appearance });
    await win.reload();
    await win.waitForSelector('.welcome');
    await initPause(350);

    cdp = await win.context().newCDPSession(win);
    await cdp.send('Emulation.setDeviceMetricsOverride', {
      width,
      height,
      deviceScaleFactor: dpr,
      mobile: false
    });
  } catch (err) {
    if (cdp) await cdp.detach().catch(() => {});
    if (app) await app.close().catch(() => {});
    rmSync(workDir, { recursive: true, force: true });
    throw err;
  }

  const pause = (ms) => win.waitForTimeout(ms);

  // Explicit single-take lifecycle: 'idle' -> 'recording' -> 'stopped' -> 'closed'
  let state = 'idle';
  let epochAnchorMs = 0;
  let perfAnchorMs = 0;
  let spoolStream = null;
  let spoolOffset = 0;
  let spoolErr = null;
  const frameIndex = []; // { ptsMs, offset, length }
  const shots = [];

  const timeline = {
    initialCursor: { x: width * 0.40, y: height * 0.44 },
    moves: [],
    clicks: [],
    spotlights: []
  };
  const cursorPos = { x: timeline.initialCursor.x, y: timeline.initialCursor.y };
  let activeSpotlight = null;

  const nowMs = () => (state === 'recording' ? performance.now() - perfAnchorMs : 0);

  function requireRecording(opName) {
    if (state !== 'recording') {
      throw new Error(
        `${opName}() can only be called while recording (current state: "${state}"). Use d.win Playwright actions for preparation before startRecording().`
      );
    }
  }

  function cue(label, box = null) {
    if (state !== 'recording') return;
    const tMs = nowMs();
    shots.push({
      tSec: Number((tMs / 1000).toFixed(3)),
      frame: Math.round((tMs / 1000) * fps),
      label,
      box
    });
  }

  function appendSpoolFrame(buf, ptsMs) {
    if (!spoolStream || spoolErr) return;
    const offset = spoolOffset;
    spoolOffset += buf.length;
    frameIndex.push({ ptsMs, offset, length: buf.length });
    spoolStream.write(buf);
  }

  const onScreencastFrame = ({ data, metadata, sessionId }) => {
    cdp.send('Page.screencastFrameAck', { sessionId }).catch(() => {});
    if (state !== 'recording') return;
    const buf = Buffer.from(data, 'base64');
    // CDP metadata.timestamp is epoch seconds; fall back to monotonic clock if absent
    const ptsMs =
      typeof metadata?.timestamp === 'number'
        ? Math.max(0, metadata.timestamp * 1000 - epochAnchorMs)
        : nowMs();
    appendSpoolFrame(buf, ptsMs);
  };

  async function startRecording({ initialCursor = [width * 0.40, height * 0.44] } = {}) {
    if (state !== 'idle') {
      throw new Error(`startRecording() can only be called once per director instance (current state: "${state}")`);
    }
    timeline.initialCursor = { x: initialCursor[0], y: initialCursor[1] };
    cursorPos.x = initialCursor[0];
    cursorPos.y = initialCursor[1];
    await win.mouse.move(cursorPos.x, cursorPos.y);
    await pause(120);

    spoolStream = createWriteStream(spoolPath);
    spoolStream.on('error', (err) => { spoolErr = err; });
    spoolOffset = 0;
    frameIndex.length = 0;

    // Seed t=0 with a guaranteed clean UI frame
    const firstShot = await cdp.send('Page.captureScreenshot', { format: 'jpeg', quality: jpegQuality });
    const firstBuf = Buffer.from(firstShot.data, 'base64');

    // Anchor wall-clock epoch & monotonic clock right when recording starts
    epochAnchorMs = Date.now();
    perfAnchorMs = performance.now();
    state = 'recording';
    appendSpoolFrame(firstBuf, 0);

    cdp.on('Page.screencastFrame', onScreencastFrame);
    await cdp.send('Page.startScreencast', {
      format: 'jpeg',
      quality: jpegQuality,
      maxWidth: width * dpr,
      maxHeight: height * dpr,
      everyNthFrame: 1
    });
  }

  /**
   * Move along a smooth curved cubic Bézier arc. Records the exact mathematical curve for offline
   * 30fps rendering while also driving real Playwright mouse moves so genuine UI hover states work.
   */
  async function moveTo(targetX, targetY, { durationMs, targetWidth } = {}) {
    requireRecording('moveTo');
    const dx = targetX - cursorPos.x;
    const dy = targetY - cursorPos.y;
    const dist = Math.sqrt(dx * dx + dy * dy);
    if (dist < 0.5) return;

    const dur = durationMs ?? fittsDuration(dist, targetWidth);
    const startMs = nowMs();
    const move = planBezierMove(cursorPos.x, cursorPos.y, targetX, targetY, startMs, dur);
    timeline.moves.push(move);

    // Send real hover updates along the exact same planned path against absolute deadlines
    const stepMs = 40;
    let nextSample = startMs + stepMs;
    while (true) {
      const t = nowMs();
      if (t >= move.endMs) break;
      const p = evalMoveAt(move, t);
      await win.mouse.move(p.x, p.y);
      const wait = Math.max(0, Math.min(move.endMs, nextSample) - nowMs());
      if (wait > 4) await pause(Math.round(wait));
      nextSample += stepMs;
    }
    await win.mouse.move(targetX, targetY);
    cursorPos.x = targetX;
    cursorPos.y = targetY;
  }

  async function dwell(kind = 'state') {
    const ms = typeof kind === 'number' ? kind : (DWELL_MS[kind] ?? DWELL_MS.state);
    await pause(ms);
  }

  async function parkCursor(x, y, { durationMs } = {}) {
    requireRecording('parkCursor');
    await moveTo(x, y, { durationMs });
  }

  async function parkOffLocator(locator, { side = 'right', gap = 56, durationMs } = {}) {
    requireRecording('parkOffLocator');
    const box = await locator.boundingBox();
    if (!box) return;
    let tx = box.x + box.width + gap;
    let ty = box.y + box.height / 2;
    if (side === 'left') tx = box.x - gap;
    else if (side === 'below') {
      tx = box.x + box.width / 2;
      ty = box.y + box.height + gap;
    } else if (side === 'above') {
      tx = box.x + box.width / 2;
      ty = box.y - gap;
    }
    tx = Math.min(width - 48, Math.max(48, tx));
    ty = Math.min(height - 48, Math.max(48, ty));
    await moveTo(tx, ty, { durationMs });
  }

  /** Shared real-pointer click helper with post-settle target re-validation (works for main frame & iframes). */
  async function clickTarget(
    locator,
    label,
    { durationMs, offsetX = 0, offsetY = 0, settleBeforeClickMs = SETTLE_BEFORE_CLICK_MS, xRatio = 0.5 } = {}
  ) {
    requireRecording('clickLocator');
    const box = await locator.boundingBox();
    if (!box) throw new Error(`Locator missing bounding box for "${label}"`);
    let tx = box.x + box.width * xRatio + offsetX;
    let ty = box.y + box.height / 2 + offsetY;
    await moveTo(tx, ty, { durationMs, targetWidth: Math.min(box.width, box.height) });

    // Brief settle so viewers localize the target and see real :hover feedback before the press
    if (settleBeforeClickMs > 0) await pause(settleBeforeClickMs);

    // Re-validate geometry right before clicking in case hover/layout shifted the target
    const latestBox = await locator.boundingBox();
    if (!latestBox) throw new Error(`Target disappeared before click for "${label}"`);
    const latestTx = latestBox.x + latestBox.width * xRatio + offsetX;
    const latestTy = latestBox.y + latestBox.height / 2 + offsetY;
    if (Math.hypot(latestTx - tx, latestTy - ty) > 2) {
      await moveTo(latestTx, latestTy, { durationMs: 140, targetWidth: Math.min(latestBox.width, latestBox.height) });
      tx = latestTx;
      ty = latestTy;
    }

    // Pause 80ms for the visual press-down to hit bottom, then fire real pointer click & record timestamp
    await pause(PRESS_DOWN_MS);
    const clickMs = nowMs();
    timeline.clicks.push({ tMs: clickMs, x: tx, y: ty });
    cue(label, latestBox);
    await win.mouse.click(tx, ty);
    await pause(RELEASE_UP_MS);
  }

  async function clickLocator(locator, label, opts = {}) {
    await clickTarget(locator, label, { ...opts, xRatio: 0.5 });
  }

  /** Uses real main-frame pointer coordinates (Playwright boundingBox maps child frames to viewport coordinates). */
  async function clickIframeLocator(locator, label, opts = {}) {
    await clickTarget(locator, label, { ...opts, xRatio: 0.45 });
  }

  async function hoverLocator(locator, label, { durationMs, offsetX = 0, offsetY = 0 } = {}) {
    requireRecording('hoverLocator');
    const box = await locator.boundingBox();
    if (!box) throw new Error(`Locator missing bounding box for "${label}"`);
    const tx = box.x + box.width / 2 + offsetX;
    const ty = box.y + box.height / 2 + offsetY;
    await moveTo(tx, ty, { durationMs, targetWidth: Math.min(box.width, box.height) });
    cue(label, box);
  }

  async function spotlightLocator(locator, label = 'spotlight', { padding = 10 } = {}) {
    requireRecording('spotlightLocator');
    const box = await locator.boundingBox();
    if (!box) throw new Error(`Spotlight locator missing bounding box for "${label}"`);
    const rx = Math.max(0, box.x - padding);
    const ry = Math.max(0, box.y - padding);
    const rect = {
      x: rx,
      y: ry,
      width: Math.min(width - rx, box.width + padding * 2),
      height: Math.min(height - ry, box.height + padding * 2)
    };
    const t = nowMs();
    if (activeSpotlight && activeSpotlight.endMs === null) activeSpotlight.endMs = t;
    activeSpotlight = { startMs: t, endMs: null, rect };
    timeline.spotlights.push(activeSpotlight);
    cue(label, rect);
    await pause(SPOTLIGHT_FADE_MS);
  }

  async function dismissSpotlight() {
    requireRecording('dismissSpotlight');
    if (activeSpotlight && activeSpotlight.endMs === null) {
      activeSpotlight.endMs = nowMs();
      activeSpotlight = null;
      await pause(SPOTLIGHT_FADE_MS);
    }
  }

  async function typeHuman(text, cps = 12) {
    requireRecording('typeHuman');
    const baseMean = 1000 / Math.max(1, cps);
    let prev = '';
    for (const ch of text) {
      await win.keyboard.type(ch);
      await pause(Math.round(getTypingDelay(ch, prev, baseMean)));
      prev = ch;
    }
  }

  /**
   * Stop live UI capture, then deterministically render every integer frame n = 0..totalFrames-1
   * at exact mathematical time t = n / fps, compositing spotlight + ripples + sub-pixel cursor
   * directly into ffmpeg rawvideo stdin with atomic output finalization.
   */
  async function stopRecording() {
    if (state !== 'recording') {
      throw new Error(`stopRecording() requires an active recording (current state: "${state}")`);
    }

    // Capture a guaranteed final UI frame so the terminal visible state is never dropped in-flight
    const finalPtsMs = nowMs();
    const finalShot = await cdp.send('Page.captureScreenshot', { format: 'jpeg', quality: jpegQuality }).catch(() => null);
    if (finalShot?.data) {
      appendSpoolFrame(Buffer.from(finalShot.data, 'base64'), finalPtsMs);
    }

    const durationMs = nowMs();
    state = 'stopped';
    cdp.off('Page.screencastFrame', onScreencastFrame);
    await cdp.send('Page.stopScreencast').catch(() => {});

    if (spoolStream) {
      await new Promise((resolveEnd, rejectEnd) => {
        spoolStream.end((err) => (err ? rejectEnd(err) : resolveEnd()));
      });
    }
    if (spoolErr) throw spoolErr;

    // Sort captured UI frames by presentation timestamp
    frameIndex.sort((a, b) => a.ptsMs - b.ptsMs);
    if (frameIndex.length === 0) throw new Error('No UI frames were captured');

    // Measure max UI capture gap & final-frame age for diagnostics
    let maxUiGapMs = 0;
    for (let i = 1; i < frameIndex.length; i++) {
      maxUiGapMs = Math.max(maxUiGapMs, frameIndex[i].ptsMs - frameIndex[i - 1].ptsMs);
    }
    const finalFrameAgeMs = Math.max(0, Math.round(durationMs - frameIndex[frameIndex.length - 1].ptsMs));

    const fd = openSync(spoolPath, 'r');
    const readSpoolBuf = (idx) => {
      const entry = frameIndex[idx];
      const b = Buffer.allocUnsafe(entry.length);
      readSync(fd, b, 0, entry.length, entry.offset);
      return b;
    };

    const expectedW = Math.round(width * dpr);
    const expectedH = Math.round(height * dpr);
    const capturedRasters = new Set();
    const ext = extname(resolvedOutput) || (codec === 'h264' ? '.mp4' : '.mov');
    const tempOutputPath = `${resolvedOutput}.part${ext}`;

    let ffmpeg = null;
    let stdinErr = null;
    let renderSucceeded = false;

    try {
      // Inspect actual captured pixel dimensions from frame 0
      const firstMeta = await sharp(readSpoolBuf(0)).metadata();
      const outW = firstMeta.width || expectedW;
      const outH = firstMeta.height || expectedH;
      capturedRasters.add(`${outW}x${outH}`);
      if (outW !== expectedW || outH !== expectedH) {
        throw new Error(`Unexpected source raster ${outW}x${outH} (expected ${expectedW}x${expectedH})`);
      }

      const scaleX = outW / width;
      const scaleY = outH / height;
      const isDark = appearance === 'dark';

      const encodeArgs =
        codec === 'h264'
          ? [
              '-c:v', 'libx264',
              '-crf', String(crf),
              '-preset', 'medium',
              '-g', String(fps),
              '-bf', '0',
              '-pix_fmt', 'yuv420p'
            ]
          : codec === 'prores4444'
            ? [
                '-c:v', 'prores_videotoolbox',
                '-profile:v', '4',
                '-allow_sw', '1',
                '-pix_fmt', 'p410le',
                '-vendor', 'apl0'
              ]
            : codec === 'prores422hq'
              ? [
                  '-c:v', 'prores_videotoolbox',
                  '-profile:v', '3',
                  '-allow_sw', '1',
                  '-pix_fmt', 'p210le',
                  '-vendor', 'apl0'
                ]
              : [
                  // Default: Apple ProRes 422 LT (10-bit 4:2:2, all-intra, DaVinci Resolve mezzanine)
                  '-c:v', 'prores_videotoolbox',
                  '-profile:v', '1',
                  '-allow_sw', '1',
                  '-pix_fmt', 'p210le',
                  '-vendor', 'apl0'
                ];

      ffmpeg = spawn(
        'ffmpeg',
        [
          '-y',
          '-f', 'rawvideo',
          '-pixel_format', 'rgba',
          '-video_size', `${outW}x${outH}`,
          '-framerate', String(fps),
          '-i', 'pipe:0',
          '-vf', 'scale=out_color_matrix=bt709:out_range=tv',
          ...encodeArgs,
          '-colorspace', 'bt709',
          '-color_primaries', 'bt709',
          '-color_trc', 'bt709',
          '-color_range', 'tv',
          '-movflags', '+faststart',
          tempOutputPath
        ],
        { stdio: ['pipe', 'ignore', 'pipe'] }
      );
      let stderr = '';
      ffmpeg.stderr.on('data', (d) => { stderr += d.toString(); });
      ffmpeg.stdin.on('error', (err) => { stdinErr = err; });
      const ffmpegDone = new Promise((resolveDone, rejectDone) => {
        ffmpeg.on('close', (code) =>
          code === 0 ? resolveDone() : rejectDone(new Error(`ffmpeg exited ${code}: ${stderr.slice(-500)}`))
        );
        ffmpeg.on('error', rejectDone);
      });

      const waitForDrain = () =>
        new Promise((resolveDrain, rejectDrain) => {
          if (stdinErr) return rejectDrain(stdinErr);
          const cleanup = () => {
            ffmpeg.stdin.off('drain', onDrain);
            ffmpeg.stdin.off('error', onErr);
            ffmpeg.off('close', onClose);
          };
          const onDrain = () => { cleanup(); resolveDrain(); };
          const onErr = (err) => { cleanup(); rejectDrain(err); };
          const onClose = (code) => {
            cleanup();
            rejectDrain(new Error(`ffmpeg closed early (${code}) while draining stdin: ${stderr.slice(-300)}`));
          };
          ffmpeg.stdin.once('drain', onDrain);
          ffmpeg.stdin.once('error', onErr);
          ffmpeg.once('close', onClose);
        });

      const totalFrames = Math.max(1, Math.ceil((durationMs / 1000) * fps));
      const frameBuf = Buffer.allocUnsafe(outW * outH * 4);
      let uiCursor = 0;
      let decodedUiIdx = -1;
      let baseUiRgba = null;
      let cachedSpotlightKey = '';
      let cachedSpotlightRgba = null;

      for (let n = 0; n < totalFrames; n++) {
        if (stdinErr) throw stdinErr;
        const tMs = (n / fps) * 1000;

        // Advance to newest UI frame with ptsMs <= tMs
        while (uiCursor + 1 < frameIndex.length && frameIndex[uiCursor + 1].ptsMs <= tMs) {
          uiCursor++;
        }

        if (decodedUiIdx !== uiCursor) {
          const decoded = await sharp(readSpoolBuf(uiCursor))
            .ensureAlpha()
            .raw()
            .toBuffer({ resolveWithObject: true });
          const rasterKey = `${decoded.info.width}x${decoded.info.height}`;
          capturedRasters.add(rasterKey);
          if (decoded.info.width !== outW || decoded.info.height !== outH) {
            throw new Error(
              `Captured UI frame ${uiCursor} raster changed to ${rasterKey} (expected ${outW}x${outH})`
            );
          }
          baseUiRgba = decoded.data;
          decodedUiIdx = uiCursor;
          cachedSpotlightKey = '';
          cachedSpotlightRgba = null;
        }

        // Start from clean UI frame
        frameBuf.set(baseUiRgba);

        const overlay = evaluateOverlayState(timeline, tMs);

        // 1. Spotlight (cached blurred/masked layer per UI frame + rect, blended at exact fade alpha)
        if (includeSpotlights && overlay.spotlight) {
          const r = overlay.spotlight.rect;
          const spKey = `${decodedUiIdx}:${r.x},${r.y},${r.width},${r.height}`;
          if (cachedSpotlightKey !== spKey) {
            cachedSpotlightRgba = await buildSpotlightOverlay(baseUiRgba, outW, outH, r, scaleX, isDark);
            cachedSpotlightKey = spKey;
          }
          blendTileOntoFrame(frameBuf, outW, outH, cachedSpotlightRgba, outW, outH, 0, 0, overlay.spotlight.alpha);
        }

        if (includeCursor) {
          // 2. Click ripples (anchored at click coordinates, independent of cursor movement)
          for (const rip of overlay.ripples) {
            const tile = await renderRippleTile(rip.x * scaleX, rip.y * scaleY, rip.radiusCss * scaleX, rip.opacity, scaleX, isDark);
            blendTileOntoFrame(frameBuf, outW, outH, tile.data, tile.width, tile.height, tile.dstX, tile.dstY, 1);
          }

          // 3. Sub-pixel vector cursor (anchored at pointer tip, scaled cleanly on press)
          const curTile = await renderCursorTile(overlay.x * scaleX, overlay.y * scaleY, overlay.pressScale, scaleX);
          blendTileOntoFrame(frameBuf, outW, outH, curTile.data, curTile.width, curTile.height, curTile.dstX, curTile.dstY, 1);
        }

        // Write exact frame to ffmpeg stdin, awaiting backpressure safely against encoder failures
        if (!ffmpeg.stdin.write(frameBuf)) {
          await waitForDrain();
        }
      }

      ffmpeg.stdin.end();
      await ffmpegDone;
      renameSync(tempOutputPath, resolvedOutput);
      renderSucceeded = true;

      const meta = {
        schemaVersion: 2,
        width: outW,
        height: outH,
        logical: `${width}x${height}`,
        dpr,
        fps,
        codec,
        includeCursor,
        includeSpotlights,
        colorSpace: 'bt709',
        durationSec: Number((totalFrames / fps).toFixed(2)),
        totalFrames,
        capturedUiFrames: frameIndex.length,
        capturedRasters: [...capturedRasters],
        maxUiGapMs: Math.round(maxUiGapMs),
        finalFrameAgeMs,
        shots,
        timeline
      };
      writeFileSync(resolvedShots, JSON.stringify(meta, null, 2));
      return meta;
    } finally {
      closeSync(fd);
      if (!renderSucceeded) {
        if (ffmpeg) {
          ffmpeg.stdin?.destroy();
          if (ffmpeg.exitCode === null) ffmpeg.kill('SIGKILL');
        }
        rmSync(tempOutputPath, { force: true });
      }
    }
  }

  async function close() {
    if (state === 'closed') return;
    state = 'closed';
    cdp.off('Page.screencastFrame', onScreencastFrame);
    await cdp.send('Page.stopScreencast').catch(() => {});
    if (spoolStream && !spoolStream.destroyed) spoolStream.destroy();
    await app.close().catch(() => {});
    rmSync(workDir, { recursive: true, force: true });
  }

  return {
    app,
    win,
    cdp,
    workDir,
    pause,
    dwell,
    cue,
    startRecording,
    stopRecording,
    moveTo,
    parkCursor,
    parkOffLocator,
    clickLocator,
    clickIframeLocator,
    hoverLocator,
    spotlightLocator,
    dismissSpotlight,
    typeHuman,
    close
  };
}
