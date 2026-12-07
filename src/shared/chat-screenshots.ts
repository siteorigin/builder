/**
 * Screenshots of the canvas attached to an AI message (#4538): a region of the live page the author drags out over the
 * editor, taken without the editor's own marks on it. Each is kept privately with the project's conversations, under
 * its `.siteorigin` folder (sessions/chat/screenshots), never in Assets or an exported site. The message carries what
 * was captured (page, width, breakpoint, region) and the file's name; the model is shown the picture with the request
 * that attached it, and told only what it showed in the turns after.
 */
import { scopeForWidth } from './styles';

/** A rectangle in CSS pixels. */
export interface ScreenshotRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** A screenshot attached to a message, as the message and the unsent draft keep it. */
export interface ChatScreenshot {
  /** `s_` and eight letters or digits: the file is this ID with its format's extension. */
  id: string;
  mediaType: 'image/png' | 'image/jpeg';
  /** The picture's size in pixels, as sent. */
  width: number;
  height: number;
  /** The page on the canvas when it was taken, by ID, with its title and address then. */
  page?: { id: string; title: string; route?: string };
  /** The canvas's width and height in CSS pixels then, and the site's breakpoint at that width. */
  viewport: { width: number; height: number; breakpoint: 'desktop' | 'tablet' | 'phone' };
  /** The region taken, in the page's CSS pixels from its top left corner (its scroll included). */
  region: ScreenshotRect;
  /** When it was taken (ISO 8601). */
  capturedAt: string;
  /** A frame picked from a recording of the region (#4539): which of its frames, and how far into it, in ms. */
  frame?: RecordingFrameFacts;
}

/** Where a picked frame sits in its recording (#4539). */
export interface RecordingFrameFacts {
  /** The recording's ID, `r_` and eight letters or digits: frames of one recording share it. */
  recording: string;
  /** Its number in the recording, from 1. */
  index: number;
  /** How many frames the recording took. */
  count: number;
  /** When it was taken, in ms from the recording's start. */
  at: number;
  /** How long the recording ran, in ms. */
  duration: number;
}

/** What the editor asks main to capture: a region of the window, and what it shows. */
export interface ScreenshotCaptureRequest {
  /** The region of the editor window, in its CSS pixels. */
  rect: ScreenshotRect;
  page?: ChatScreenshot['page'];
  viewport: { width: number; height: number };
  region: ScreenshotRect;
}

/** What the editor asks main to keep of a recording (#4539): the frames picked from it, in its order, and what it shows. */
export interface FrameKeepRequest {
  recording: string;
  /** How many frames the recording took, and how long it ran in ms. */
  count: number;
  duration: number;
  page?: ChatScreenshot['page'];
  viewport: { width: number; height: number };
  /** Each frame's number in the recording (from 1), when it was taken (ms), the page's region then, and its JPEG. */
  frames: Array<{ index: number; at: number; region: ScreenshotRect; data: Uint8Array }>;
}

/** The most screenshots one message written in the composer carries, beside its images and documents from Assets. */
export const MAX_CHAT_SCREENSHOTS = 4;
/**
 * The most a sent message can carry: a Send of comment pins (#4547, shared/comment-pins) brings one crop for each of up
 * to eight pins. What reads a stored message back reads this many.
 */
export const MAX_MESSAGE_SCREENSHOTS = 8;
/** The longest side a screenshot is kept at, in pixels: room for small text, inside every provider's limit. */
export const SCREENSHOT_MAX_EDGE = 1600;
/** The largest file a screenshot is kept as: past it, a PNG is sent as a JPEG instead. */
export const SCREENSHOT_MAX_BYTES = 1024 * 1024;
/** A drag shorter than this on either side, in CSS pixels, is a click: it takes nothing. */
export const MIN_SCREENSHOT_SIDE = 8;
/** The longest a recording of a region runs (#4539): it stops by itself then. */
export const MAX_RECORDING_MS = 10_000;
/** The most frames a recording takes: it stops by itself once it has them. */
export const MAX_RECORDING_FRAMES = 80;
/** How often a recording takes a frame, at most, in ms: a slow capture takes the next once it is done. */
export const RECORDING_FRAME_MS = 125;
/** The longest side a recording's frame is taken at, in pixels: a picked frame is sent as taken. */
export const RECORDING_MAX_EDGE = 1280;
/** The largest a recording's frame is taken as, a JPEG: past it, it is taken smaller. */
export const RECORDING_FRAME_MAX_BYTES = 256 * 1024;
/** The longest side of a frame's picture on the picker's timeline, in pixels. */
export const RECORDING_THUMB_EDGE = 240;
/** The folder under the project's `.siteorigin`, beside the conversations, that holds them. */
export const SCREENSHOTS_DIR = ['sessions', 'chat', 'screenshots'] as const;

const ID = /^s_[a-z0-9]{8}$/;
const RECORDING_ID = /^r_[a-z0-9]{8}$/;
export const isScreenshotId = (v: unknown): v is string => typeof v === 'string' && ID.test(v);

/** The file a screenshot is kept in, in SCREENSHOTS_DIR. */
export const screenshotFileName = (s: Pick<ChatScreenshot, 'id' | 'mediaType'>): string =>
  `${s.id}.${s.mediaType === 'image/jpeg' ? 'jpg' : 'png'}`;

/** A file name in SCREENSHOTS_DIR read back as its screenshot's ID, or null for any other file. */
export function screenshotIdOfFile(name: string): string | null {
  const m = name.match(/^(s_[a-z0-9]{8})\.(png|jpg)$/);
  return m ? m[1] : null;
}

const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const rect = (v: unknown): ScreenshotRect | null => {
  const r = v as Partial<ScreenshotRect> | null;
  return r && typeof r === 'object' && finite(r.x) && finite(r.y) && finite(r.width) && finite(r.height) && r.width > 0 && r.height > 0
    ? { x: r.x, y: r.y, width: r.width, height: r.height }
    : null;
};
const text = (v: unknown, max: number): string | null => (typeof v === 'string' ? v.slice(0, max) : null);

/** A frame's place in its recording read back, or null when it is not one a recording made. */
export function readFrameFacts(raw: unknown): RecordingFrameFacts | null {
  const f = raw as Partial<RecordingFrameFacts> | null;
  if (!f || typeof f !== 'object') return null;
  const { recording, index, count, at, duration } = f;
  if (typeof recording !== 'string' || !RECORDING_ID.test(recording)) return null;
  if (!Number.isInteger(index) || !Number.isInteger(count) || !finite(at) || !finite(duration)) return null;
  if (index! < 1 || index! > count! || count! > MAX_RECORDING_FRAMES || at < 0 || duration < at || duration > 2 * MAX_RECORDING_MS)
    return null;
  return { recording, index: index!, count: count!, at: Math.round(at), duration: Math.round(duration) };
}

/** A screenshot read back from a draft or a stored message, or null when it is not one the editor made. */
export function readScreenshot(raw: unknown): ChatScreenshot | null {
  const s = raw as Partial<ChatScreenshot> | null;
  if (!s || typeof s !== 'object' || !isScreenshotId(s.id)) return null;
  if (s.mediaType !== 'image/png' && s.mediaType !== 'image/jpeg') return null;
  if (!Number.isInteger(s.width) || !Number.isInteger(s.height) || s.width! <= 0 || s.height! <= 0) return null;
  const v = s.viewport as Partial<ChatScreenshot['viewport']> | undefined;
  if (!v || !finite(v.width) || !finite(v.height) || v.width <= 0 || v.height <= 0) return null;
  const region = rect(s.region);
  if (!region) return null;
  const p = s.page as Partial<NonNullable<ChatScreenshot['page']>> | undefined;
  const id = p && text(p.id, 200);
  const title = p && text(p.title, 300);
  const route = p && text(p.route, 500);
  const frame = s.frame === undefined ? null : readFrameFacts(s.frame);
  return {
    id: s.id,
    mediaType: s.mediaType,
    width: s.width!,
    height: s.height!,
    ...(id && title !== null ? { page: { id, title: title ?? '', ...(route ? { route } : {}) } } : {}),
    viewport: { width: v.width, height: v.height, breakpoint: scopeForWidth(v.width) },
    region,
    capturedAt: typeof s.capturedAt === 'string' ? s.capturedAt : '',
    ...(frame ? { frame } : {})
  };
}

/**
 * A message's or draft's screenshots, each once, those that can't be read left out, at most `max`: a draft's
 * MAX_CHAT_SCREENSHOTS, or MAX_MESSAGE_SCREENSHOTS for a sent message, which a Send of pins can fill.
 */
export function readScreenshots(raw: unknown, max = MAX_CHAT_SCREENSHOTS): ChatScreenshot[] {
  if (!Array.isArray(raw)) return [];
  const out: ChatScreenshot[] = [];
  for (const r of raw) {
    const s = readScreenshot(r);
    if (s && !out.some((o) => o.id === s.id)) out.push(s);
    if (out.length >= max) break;
  }
  return out;
}

/** The rectangle two corners of a drag span, whichever way it went. */
export function dragRect(a: { x: number; y: number }, b: { x: number; y: number }): ScreenshotRect {
  return { x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), width: Math.abs(b.x - a.x), height: Math.abs(b.y - a.y) };
}

/** Where `r` and `bounds` overlap, or null when they don't (or only along an edge). */
export function clipRect(r: ScreenshotRect, bounds: ScreenshotRect): ScreenshotRect | null {
  const x = Math.max(r.x, bounds.x);
  const y = Math.max(r.y, bounds.y);
  const right = Math.min(r.x + r.width, bounds.x + bounds.width);
  const bottom = Math.min(r.y + r.height, bounds.y + bounds.height);
  return right > x && bottom > y ? { x, y, width: right - x, height: bottom - y } : null;
}

/** Whether a drag is big enough to take: one smaller than MIN_SCREENSHOT_SIDE on either side is a click. */
export const takesRegion = (r: ScreenshotRect | null): r is ScreenshotRect =>
  !!r && r.width >= MIN_SCREENSHOT_SIDE && r.height >= MIN_SCREENSHOT_SIDE;

/**
 * A region of the window over the canvas, in the page's own CSS pixels: `frame` is where the page's frame is drawn in
 * the window (scaled by the canvas's zoom), `zoom` that zoom, and `scroll` how far the page is scrolled.
 */
export function pageRegion(
  r: ScreenshotRect,
  frame: { x: number; y: number },
  zoom: number,
  scroll: { x: number; y: number } = { x: 0, y: 0 }
): ScreenshotRect {
  const z = zoom > 0 ? zoom : 1;
  const round = (n: number) => Math.round(n);
  return {
    x: round((r.x - frame.x) / z + scroll.x),
    y: round((r.y - frame.y) / z + scroll.y),
    width: round(r.width / z),
    height: round(r.height / z)
  };
}

/** A window rectangle in CSS pixels as the device-independent pixels Electron captures, at the window's zoom. */
export function captureRect(r: ScreenshotRect, zoomFactor: number): { x: number; y: number; width: number; height: number } {
  const z = zoomFactor > 0 ? zoomFactor : 1;
  const x = Math.round(r.x * z);
  const y = Math.round(r.y * z);
  return { x, y, width: Math.max(1, Math.round((r.x + r.width) * z) - x), height: Math.max(1, Math.round((r.y + r.height) * z) - y) };
}

/** The size a picture is kept at: its own, or smaller to fit SCREENSHOT_MAX_EDGE on its longest side. */
export function fittedSize(width: number, height: number, maxEdge = SCREENSHOT_MAX_EDGE): { width: number; height: number } {
  const scale = Math.min(1, maxEdge / Math.max(width, height, 1));
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
}

const BREAKPOINT: Record<ChatScreenshot['viewport']['breakpoint'], string> = { desktop: 'Desktop', tablet: 'Tablet', phone: 'Phone' };

/** What a screenshot shows, on one line, as the chip's tooltip and the transcript name it: "Home, Desktop (1280 px)". */
export function screenshotCaption(s: ChatScreenshot): string {
  const where = s.page ? s.page.title || s.page.route || 'Untitled page' : 'The canvas';
  const shown = `${where}, ${BREAKPOINT[s.viewport.breakpoint]} (${Math.round(s.viewport.width)} px)`;
  return s.frame ? `${shown}, frame ${s.frame.index} of ${s.frame.count} at ${seconds(s.frame.at)}` : shown;
}

/** A time into a recording, in seconds: "1.2 s". */
const seconds = (ms: number) => `${(Math.max(0, ms) / 1000).toFixed(1)} s`;

/**
 * What the model is told of a screenshot, `n` its number in the message: what page it was taken of, at what width and
 * breakpoint, which region of the page, and where its picture is: `picture` is the number of the image it is sent
 * beside the request as, "earlier" when it went with an earlier request (it is not sent again), or "missing" when its
 * file could not be read.
 */
export function screenshotFacts(s: ChatScreenshot, n: number, picture: number | 'earlier' | 'missing'): string {
  // The page's own words quoted as strings, so a title can never read as more of the request's words.
  const q = (v: string) => JSON.stringify(v);
  const page = s.page ? `page ${q(s.page.title)} (${q(s.page.id)}${s.page.route ? `, ${q(s.page.route)}` : ''})` : 'the canvas';
  const r = s.region;
  return (
    `Screenshot ${n}: ${page} at ${Math.round(s.viewport.width)} px wide (the ${s.viewport.breakpoint} breakpoint), ` +
    `the region ${r.width} × ${r.height} px at x ${r.x}, y ${r.y} of the page` +
    (s.frame
      ? `, frame ${s.frame.index} of ${s.frame.count} of the ${seconds(s.frame.duration)} recording ${q(s.frame.recording)} of that region, taken ${seconds(s.frame.at)} in`
      : '') +
    (typeof picture === 'number'
      ? `, shown as image ${picture} (${s.width} × ${s.height} px).`
      : picture === 'earlier'
        ? ' (its picture was shown with that request only).'
        : ' (its picture could not be read, so it is not shown).')
  );
}
