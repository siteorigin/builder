/**
 * Canvas screenshots for AI messages (#4538): the region of the editor window the author dragged out, captured as the
 * window shows it, kept in the project's private chat folder (`.siteorigin/sessions/chat/screenshots`), never in Assets,
 * the site's files or an export, and read back for the chips that show them and the run that sends them. The window's
 * capture is passed in, so everything here is unit tested without Electron.
 */
import { promises as fs } from 'node:fs';
import { join } from 'node:path';
import { newId } from '@shared/ids';
import {
  captureRect,
  fittedSize,
  isScreenshotId,
  MIN_SCREENSHOT_SIDE,
  SCREENSHOT_MAX_BYTES,
  SCREENSHOTS_DIR,
  screenshotFileName,
  screenshotIdOfFile,
  type ChatScreenshot,
  type ScreenshotCaptureRequest,
  type ScreenshotRect
} from '@shared/chat-screenshots';
import { scopeForWidth } from '@shared/styles';
import { privateFolder } from '@agent/orchestrator-conversations';
import { atomicWrite } from './project/fsutil';

/** The part of Electron's NativeImage a capture is kept with. */
export interface CapturedImage {
  isEmpty(): boolean;
  getSize(): { width: number; height: number };
  resize(options: { width: number; height: number; quality?: 'good' | 'better' | 'best' }): CapturedImage;
  toPNG(): Buffer;
  toJPEG(quality: number): Buffer;
}

/** The window a screenshot is taken of: its zoom, its content's size in device-independent pixels, and its capture. */
export interface CaptureWindow {
  zoomFactor: number;
  size: { width: number; height: number };
  capture(rect: { x: number; y: number; width: number; height: number }): Promise<CapturedImage>;
}

const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const readRect = (v: unknown): ScreenshotRect | null => {
  const r = v as Partial<ScreenshotRect> | null;
  return r && typeof r === 'object' && finite(r.x) && finite(r.y) && finite(r.width) && finite(r.height) && r.width > 0 && r.height > 0
    ? { x: r.x, y: r.y, width: r.width, height: r.height }
    : null;
};

/** The request as the editor sent it, or null when it is not one: a region too small, or facts that can't be read. */
export function readCaptureRequest(raw: unknown): ScreenshotCaptureRequest | null {
  const r = raw as Partial<ScreenshotCaptureRequest> | null;
  if (!r || typeof r !== 'object') return null;
  const rect = readRect(r.rect);
  const region = readRect(r.region);
  const v = r.viewport as Partial<ScreenshotCaptureRequest['viewport']> | undefined;
  if (!rect || !region || rect.width < MIN_SCREENSHOT_SIDE || rect.height < MIN_SCREENSHOT_SIDE) return null;
  if (!v || !finite(v.width) || !finite(v.height) || v.width <= 0 || v.height <= 0) return null;
  const p = r.page as Partial<NonNullable<ScreenshotCaptureRequest['page']>> | undefined;
  if (
    p !== undefined &&
    (!p || typeof p.id !== 'string' || typeof p.title !== 'string' || (p.route !== undefined && typeof p.route !== 'string'))
  )
    return null;
  return {
    rect,
    region,
    viewport: { width: v.width, height: v.height },
    ...(p ? { page: { id: p.id!.slice(0, 200), title: p.title!.slice(0, 300), ...(p.route ? { route: p.route.slice(0, 500) } : {}) } } : {})
  };
}

/**
 * The picture as it is kept: no larger than SCREENSHOT_MAX_EDGE on its longest side, as a PNG (sharp for text) unless
 * that is larger than SCREENSHOT_MAX_BYTES, then as a JPEG, made smaller again until it fits.
 */
export function encodeScreenshot(
  image: CapturedImage
): { mediaType: ChatScreenshot['mediaType']; data: Buffer; width: number; height: number } | null {
  const own = image.getSize();
  let size = fittedSize(own.width, own.height);
  let img = size.width === own.width && size.height === own.height ? image : image.resize({ ...size, quality: 'best' });
  const png = img.toPNG();
  if (png.length <= SCREENSHOT_MAX_BYTES) return { mediaType: 'image/png', data: png, ...size };
  for (let i = 0; i < 4; i++) {
    const jpeg = img.toJPEG(85);
    if (jpeg.length <= SCREENSHOT_MAX_BYTES) return { mediaType: 'image/jpeg', data: jpeg, ...size };
    size = { width: Math.max(1, Math.round(size.width * 0.75)), height: Math.max(1, Math.round(size.height * 0.75)) };
    img = image.resize({ ...size, quality: 'best' });
  }
  return null;
}

/**
 * Make SCREENSHOTS_DIR under `local()` one folder at a time, never through a link: each part already there must be a
 * folder of its own, so nothing is created or written inside another project's folder or anywhere else a link leads.
 * Says whether the folder is the project's own now.
 */
async function ensurePrivateDir(local: (...parts: string[]) => string): Promise<boolean> {
  for (let i = 0; i <= SCREENSHOTS_DIR.length; i++) {
    const path = local(...SCREENSHOTS_DIR.slice(0, i));
    const stat = await fs.lstat(path).catch(() => null);
    if (stat && !stat.isDirectory()) return false;
    if (!stat) await fs.mkdir(path).catch((e: NodeJS.ErrnoException) => (e.code === 'EEXIST' ? undefined : Promise.reject(e)));
  }
  return privateFolder(local(), '', [...SCREENSHOTS_DIR]);
}

/** Runs a change to the project's files only while this app still owns it (the session's whileOwner); says whether it ran. */
export type WhileOwner = (fn: () => Promise<unknown>) => Promise<boolean>;
const anyway: WhileOwner = async (fn) => (await fn(), true);

/**
 * Take the region `request` names of `win` and keep it in the project's private chat folder (`local` joins a path under
 * its `.siteorigin`). The region is clipped to the window, and the part of the page it names with it; one wholly
 * outside the window, an empty capture, or a folder that is not the project's own (reached through a link) takes
 * nothing. `still` is asked before the file is written, and the write runs under `own`: a capture for an opening that
 * has ended, or for a project another app has taken over, keeps nothing.
 */
export async function captureChatScreenshot(
  win: CaptureWindow,
  request: ScreenshotCaptureRequest,
  local: (...parts: string[]) => string,
  { still = () => true, own = anyway, now = new Date() }: { still?: () => boolean; own?: WhileOwner; now?: Date } = {}
): Promise<{ ok: true; screenshot: ChatScreenshot } | { ok: false; message: string }> {
  const nothing = { ok: false as const, message: 'The screenshot couldn’t be taken. Try again.' };
  const want = captureRect(request.rect, win.zoomFactor);
  const x = Math.max(0, want.x);
  const y = Math.max(0, want.y);
  const right = Math.min(win.size.width, want.x + want.width);
  const bottom = Math.min(win.size.height, want.y + want.height);
  if (right - x < 1 || bottom - y < 1) return nothing;
  const image = await win.capture({ x, y, width: right - x, height: bottom - y });
  if (image.isEmpty()) return nothing;
  const kept = encodeScreenshot(image);
  if (!kept) return { ok: false, message: 'The screenshot is too large to attach. Capture a smaller region.' };
  // The page's pixels per captured pixel, each way: what the window cut off the region is cut off what it names.
  const sx = request.region.width / want.width;
  const sy = request.region.height / want.height;
  const region = {
    x: Math.round(request.region.x + (x - want.x) * sx),
    y: Math.round(request.region.y + (y - want.y) * sy),
    width: Math.max(1, Math.round((right - x) * sx)),
    height: Math.max(1, Math.round((bottom - y) * sy))
  };
  const screenshot: ChatScreenshot = {
    id: newId('s'),
    mediaType: kept.mediaType,
    width: kept.width,
    height: kept.height,
    ...(request.page ? { page: request.page } : {}),
    viewport: { ...request.viewport, breakpoint: scopeForWidth(request.viewport.width) },
    region,
    capturedAt: now.toISOString()
  };
  if (!still()) return nothing;
  let written = false;
  const ran = await own(async () => {
    // Only into the project's own private folder: never through a link to the site's files or elsewhere.
    if (!still() || !(await ensurePrivateDir(local))) return;
    await atomicWrite(join(local(...SCREENSHOTS_DIR), screenshotFileName(screenshot)), kept.data, { durable: false });
    written = true;
  });
  return ran && written ? { ok: true, screenshot } : nothing;
}

/** A screenshot's picture as a data URL, read from the project's private chat folder; null when it can't be. */
export async function screenshotDataUrl(local: (...parts: string[]) => string, raw: unknown): Promise<string | null> {
  const s = raw as Partial<ChatScreenshot> | null;
  if (!s || !isScreenshotId(s.id) || (s.mediaType !== 'image/png' && s.mediaType !== 'image/jpeg')) return null;
  try {
    // Never through a link: the folder must be this project's own, or another project's pictures could be read.
    if (!(await privateFolder(local(), '', [...SCREENSHOTS_DIR]))) return null;
    const path = join(local(...SCREENSHOTS_DIR), screenshotFileName({ id: s.id, mediaType: s.mediaType }));
    const stat = await fs.lstat(path);
    if (!stat.isFile() || stat.size > 2 * SCREENSHOT_MAX_BYTES) return null;
    return `data:${s.mediaType};base64,${(await fs.readFile(path)).toString('base64')}`;
  } catch {
    return null;
  }
}

/** How long a screenshot no message or draft names is kept: it may be one being captured or sent as the folder is read. */
export const UNNAMED_SCREENSHOT_MS = 60 * 60 * 1000;

/**
 * Remove the screenshots in the project's private chat folder that no stored conversation, no unsent draft (`drafts`,
 * the workspace state's) and no unsent comment pin (`pinned`, the IDs the workspace state's pins name, #4547) names,
 * once they are older than UNNAMED_SCREENSHOT_MS: one removed from its message or pin before it was sent, or whose
 * conversation was deleted. Nothing is removed unless every name could be read: `drafts` null (the workspace state
 * could not be read), a chat folder that can't be listed, or a conversation that can't be read keeps every screenshot.
 * The removals run under `own`, while this app still owns the project.
 */
export async function pruneChatScreenshots(
  local: (...parts: string[]) => string,
  drafts: Record<string, unknown> | null,
  { now = Date.now(), own = anyway, pinned = [] }: { now?: number; own?: WhileOwner; pinned?: readonly string[] } = {}
): Promise<number> {
  if (!drafts || typeof drafts !== 'object' || Array.isArray(drafts)) return 0;
  const chat = local('sessions', 'chat');
  const dir = local(...SCREENSHOTS_DIR);
  const files = await fs.readdir(dir).catch(() => [] as string[]);
  if (!files.length || !(await privateFolder(local(), '', [...SCREENSHOTS_DIR]))) return 0;
  // Every id a saved list names keeps its file, a descriptor that no longer reads in full included: what is removed
  // is only what nothing names.
  const named = new Set<string>();
  const name = (list: unknown) => {
    if (Array.isArray(list)) for (const s of list) if (typeof s?.id === 'string') named.add(s.id);
  };
  for (const list of Object.values(drafts)) name(list);
  for (const id of pinned) named.add(id);
  const stored = await fs.readdir(chat).catch(() => null);
  if (!stored) return 0;
  for (const f of stored) {
    if (!/^c_[a-z0-9]+\.json$/.test(f)) continue;
    try {
      const conv = JSON.parse(await fs.readFile(join(chat, f), 'utf8')) as { messages?: unknown } | null;
      if (!conv || typeof conv !== 'object' || !Array.isArray(conv.messages)) return 0;
      for (const m of conv.messages as Array<{ context?: { screenshots?: unknown } } | null>) name(m?.context?.screenshots);
    } catch {
      return 0;
    }
  }
  let removed = 0;
  await own(async () => {
    for (const f of files) {
      const id = screenshotIdOfFile(f);
      if (!id || named.has(id)) continue;
      const path = join(dir, f);
      const stat = await fs.lstat(path).catch(() => null);
      if (!stat?.isFile() || now - stat.mtimeMs < UNNAMED_SCREENSHOT_MS) continue;
      await fs.rm(path, { force: true }).catch(() => undefined);
      removed++;
    }
  });
  return removed;
}
