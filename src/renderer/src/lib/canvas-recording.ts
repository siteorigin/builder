/**
 * Recording a region of the canvas for the AI (#4539): the region selector's Record choice (components/RegionCapture)
 * takes the region dragged out, and while the author works the page (hovers, scrolls, opens a menu) a frame of it is
 * taken every RECORDING_FRAME_MS, without the editor's marks over the page, until they stop it, MAX_RECORDING_MS
 * pass or MAX_RECORDING_FRAMES are taken. The Pick frames sheet (components/FramePicker) then shows the recording, and
 * the frames picked from it are kept as screenshots (main/chat-screenshots) and attached to the unsent message of the
 * conversation it was started in, each saying when it was taken.
 *
 * The recording lives here, in this window's memory, and nowhere else: main takes each frame and keeps none of them.
 * Cancelling, closing the sheet or attaching the picked frames drops it at once, with the object URLs that show it.
 */
import { newId } from '@shared/ids';
import {
  clipRect,
  MAX_CHAT_SCREENSHOTS,
  MAX_RECORDING_FRAMES,
  MAX_RECORDING_MS,
  pageRegion,
  RECORDING_FRAME_MS,
  takesRegion,
  type ChatScreenshot,
  type FrameKeepRequest,
  type ScreenshotRect
} from '@shared/chat-screenshots';
import { api, getState, setState, toast, useStore, type State } from '../store';
import {
  canvasArea,
  canvasFrame,
  frameLive,
  hideChrome,
  holdCapturing,
  nextFrame,
  pageScroll,
  sameRect,
  showChrome,
  shownPage,
  showsPage
} from './canvas-capture';
import { screenshotsFor, withScreenshots } from './chatDrafts';
import { openDialogs, openMenus, watchDialogs, watchMenus } from '../components/ui';

/** A frame of the recording: when it was taken, its picture and the timeline's, and the region of the page it shows. */
export interface RecordedFrame {
  /** When it was taken, in ms from the recording's start. */
  at: number;
  data: Uint8Array;
  width: number;
  height: number;
  /** Object URLs of its picture and of its small one, revoked as the recording goes. */
  url: string;
  thumb: string;
  /** The region of the page it shows, in the page's CSS pixels, as the page was scrolled when it was taken. */
  region: ScreenshotRect;
  /** Settles once the page has said where it was scrolled for this frame (or given up): `region` is then its own. */
  placed: Promise<unknown>;
}

interface Recording {
  id: string;
  workspaceKey: string;
  conversationId: string;
  /** The region of the window taken, in its CSS pixels. */
  rect: ScreenshotRect;
  /** The page's frame, and where it was in the window as the recording started. */
  frame: HTMLIFrameElement;
  frameBox: ScreenshotRect;
  viewport: { width: number; height: number };
  zoom: number;
  page: ChatScreenshot['page'];
  /** The address the page in Preview was at (a link followed to an archive leaves the page's ID as it was). */
  previewAt: string | null;
  /** When the first frame was asked for (performance.now()), and how long the recording ran once it stopped. */
  started: number | null;
  duration: number;
  frames: RecordedFrame[];
  /** Taking frames (false once stopped): a frame that comes back after is dropped. */
  taking: boolean;
  /** A frame being taken: the next waits for it. */
  inFlight: boolean;
  lastAsked: number;
  /** The page's scroll as it last said: asked again with each frame. */
  scroll: { x: number; y: number };
  timer: ReturnType<typeof setTimeout> | null;
  limit: ReturnType<typeof setTimeout> | null;
  /** Whether this recording holds the editor's marks hidden. */
  chrome: boolean;
  /** What stops listening to the store, for as long as the recording lasts. */
  off: Array<() => void>;
  /** What stops listening to the window, the dialogs and menus, for as long as frames are taken. */
  watching: Array<() => void>;
  /** The hold on a message's Send while the picked frames are kept: let go as the recording goes. */
  held: (() => void) | null;
}

let current: Recording | null = null;

/** The frames of the recording the Pick frames sheet shows: none when there is none. */
export const recordedFrames = (): readonly RecordedFrame[] => current?.frames ?? [];
/** How long the recording ran, in ms. */
export const recordingDuration = (): number => current?.duration ?? 0;

const CHANGED = 'The page on the canvas changed, so the recording stopped.';
const MOVED = 'The canvas moved, so the recording stopped.';
const COVERED = 'Something opened over the page, so the recording stopped.';
const LEFT = 'The window was left, so the recording stopped.';
const FULL = (n: number) =>
  `A message can carry up to ${MAX_CHAT_SCREENSHOTS} screenshots. ${n ? `Pick ${n} or fewer frames.` : 'Remove one from the message first.'}`;

/** Why the recording can't go on with the canvas as it is now, or null when it can. */
function interrupted(rec: Recording): string | null {
  const s = getState();
  if (s.modal || openDialogs.length || openMenus.count) return COVERED;
  if (s.commentMode) return CHANGED;
  const frame = canvasFrame();
  if (frame !== rec.frame || !frameLive(frame)) return CHANGED;
  if (shownPage()?.id !== rec.page?.id || s.sitePreviewAt !== rec.previewAt || (frame.offsetWidth || s.viewport) !== rec.viewport.width)
    return CHANGED;
  const area = canvasArea();
  if (!sameRect(frame.getBoundingClientRect(), rec.frameBox) || !sameRect(area && clipRect(rec.rect, area), rec.rect)) return MOVED;
  if (!showsPage(frame, rec.rect.x + rec.rect.width / 2, rec.rect.y + rec.rect.height / 2)) return COVERED;
  return null;
}

/** Let the recording go: its timers, its listeners, the editor's marks it hid and every URL of its frames. */
function release(rec: Recording) {
  rec.taking = false;
  if (rec.timer) clearTimeout(rec.timer);
  if (rec.limit) clearTimeout(rec.limit);
  rec.timer = rec.limit = null;
  if (rec.chrome) ((rec.chrome = false), showChrome());
  for (const stop of [...rec.watching.splice(0), ...rec.off.splice(0)]) stop();
  rec.held?.();
  rec.held = null;
  for (const f of rec.frames) {
    URL.revokeObjectURL(f.url);
    URL.revokeObjectURL(f.thumb);
  }
  rec.frames = [];
  if (current === rec) current = null;
}

/** `p`, or null once `ms` have passed without it. */
function within<T>(p: Promise<T>, ms: number): Promise<T | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([p, new Promise<null>((resolve) => (timer = setTimeout(() => resolve(null), ms)))]).finally(() =>
    clearTimeout(timer)
  );
}

/** One animation frame, or a tenth of a second in a window that paints seldom or not at all. */
const settle = () => within(nextFrame(), 100);

/** Ask for the next frame once RECORDING_FRAME_MS have passed since the last was asked for. */
function schedule(rec: Recording) {
  if (!rec.taking || rec.timer || current !== rec) return;
  rec.timer = setTimeout(() => takeFrame(rec), Math.max(0, rec.lastAsked + RECORDING_FRAME_MS - performance.now()));
}

function takeFrame(rec: Recording) {
  rec.timer = null;
  if (!rec.taking || current !== rec || rec.inFlight) return;
  const why = interrupted(rec);
  if (why) return void stopRecording(why);
  const now = performance.now();
  if (rec.started === null) {
    rec.started = now;
    rec.limit = setTimeout(() => stopRecording(), MAX_RECORDING_MS);
    const s = getState().canvasRecording;
    if (s?.id === rec.id) setState({ canvasRecording: { ...s, startedAt: now } });
  }
  const at = Math.round(now - rec.started);
  rec.inFlight = true;
  rec.lastAsked = now;
  // Where the page is scrolled, asked as the frame is: its answer places the region the frame names, whenever it comes
  // (a slow page answers late), and is the reading the next frames start from. Answers come in the order asked.
  const scrolled = pageScroll().then((at) => {
    if (at && current === rec) rec.scroll = at;
    return at;
  });
  void api.ai
    .captureFrame(rec.rect, rec.workspaceKey)
    .catch(() => ({ ok: false as const, message: 'The frame couldn’t be taken.' }))
    .then((r) => {
      rec.inFlight = false;
      // Stopped meanwhile: the recording is what it had then.
      if (!rec.taking || current !== rec) return;
      if (!r.ok) return void stopRecording(r.message);
      // The canvas changed while it was taken (a link followed in Preview, say): it may show what came after.
      const why = interrupted(rec);
      if (why) return void stopRecording(why);
      const frame: RecordedFrame = {
        at,
        data: r.data,
        width: r.width,
        height: r.height,
        url: URL.createObjectURL(new Blob([r.data as Uint8Array<ArrayBuffer>], { type: 'image/jpeg' })),
        thumb: URL.createObjectURL(new Blob([r.thumb as Uint8Array<ArrayBuffer>], { type: 'image/jpeg' })),
        region: pageRegion(rec.rect, rec.frameBox, rec.zoom, rec.scroll),
        placed: scrolled
      };
      rec.frames.push(frame);
      frame.placed = scrolled.then((at) => {
        if (at && current === rec) frame.region = pageRegion(rec.rect, rec.frameBox, rec.zoom, at);
      });
      const s = getState().canvasRecording;
      if (s?.id === rec.id) setState({ canvasRecording: { ...s, frames: rec.frames.length } });
      if (rec.frames.length >= MAX_RECORDING_FRAMES) return void stopRecording();
      schedule(rec);
    });
}

/**
 * Start recording the region `drag` (of the window, in its CSS pixels) for the conversation the selector was opened
 * for: the part of it over the page. The selector goes, the editor's marks are hidden, and frames are taken until the
 * recording stops. Says whether it started.
 */
export async function startRecording(drag: ScreenshotRect): Promise<boolean> {
  const asked = getState().regionCapture;
  const first = canvasArea();
  if (!asked || current || !first || !takesRegion(clipRect(drag, first))) return false;
  const scroll = await pageScroll();
  const s = getState();
  if (s.regionCapture !== asked || current) return false;
  if (s.snapshot?.workspaceKey !== asked.workspaceKey || s.conversation?.id !== asked.conversationId || s.settings?.ai?.enabled === false)
    return false;
  if (!scroll) return (toast('The page didn’t answer in time, so the recording didn’t start. Try again.', 'info'), false);
  const area = canvasArea();
  const rect = area && clipRect(drag, area);
  const frame = canvasFrame();
  if (!frame || !rect || !takesRegion(rect)) return false;
  const f = frame.getBoundingClientRect();
  const width = frame.offsetWidth || s.viewport;
  const rec: Recording = {
    id: newId('r'),
    workspaceKey: asked.workspaceKey,
    conversationId: asked.conversationId,
    rect,
    frame,
    frameBox: { x: f.x, y: f.y, width: f.width, height: f.height },
    viewport: { width, height: frame.offsetHeight || f.height },
    zoom: width ? f.width / width : 1,
    page: shownPage(),
    previewAt: s.sitePreviewAt,
    started: null,
    duration: 0,
    frames: [],
    taking: true,
    inFlight: false,
    lastAsked: 0,
    scroll,
    timer: null,
    limit: null,
    chrome: true,
    off: [],
    watching: [],
    held: null
  };
  current = rec;
  hideChrome();
  setState({
    regionCapture: null,
    canvasRecording: {
      id: rec.id,
      conversationId: rec.conversationId,
      workspaceKey: rec.workspaceKey,
      phase: 'recording',
      frames: 0,
      rect,
      startedAt: performance.now()
    }
  });
  rec.off.push(useStore.subscribe((next) => watch(rec, next)));
  // Leaving the window stops it: clicking into the page's frame moves the keyboard there, which is not leaving.
  const blur = () =>
    setTimeout(() => {
      if (current === rec && !document.hasFocus()) stopRecording(LEFT);
    });
  const hidden = () => document.visibilityState === 'hidden' && stopRecording(LEFT);
  window.addEventListener('blur', blur);
  document.addEventListener('visibilitychange', hidden);
  const covered = () => (openDialogs.length || openMenus.count) && stopRecording(COVERED);
  rec.watching.push(
    () => window.removeEventListener('blur', blur),
    () => document.removeEventListener('visibilitychange', hidden),
    watchDialogs(covered),
    watchMenus(covered)
  );
  // Two frames, for the window to be drawn without the selector and the editor's marks, before the first is taken.
  await settle();
  await settle();
  // The window left while the recording started (before it listened for that): nothing is taken.
  if (current === rec && rec.taking && (!document.hasFocus() || document.visibilityState === 'hidden')) stopRecording(LEFT);
  if (current === rec && rec.taking) takeFrame(rec);
  return current === rec;
}

/** The recording ends when the project, the conversation or the AI it is for does; a sheet of it closes. */
function watch(rec: Recording, s: State) {
  if (current !== rec) return;
  // Set aside by the editor (a project opened or closed): nothing more is said.
  if (s.canvasRecording?.id !== rec.id) return release(rec);
  if (s.snapshot?.workspaceKey !== rec.workspaceKey || s.settings?.ai?.enabled === false) return cancelRecording();
  if (s.conversation?.id !== rec.conversationId) {
    cancelRecording();
    toast('The conversation changed, so the recording was discarded.', 'info');
  }
}

/**
 * Stop taking frames and open the Pick frames sheet on those taken, saying `why` when it stopped by itself for a
 * reason the author should hear. A frame still being taken is left out. Nothing taken closes it.
 */
export function stopRecording(why?: string) {
  const rec = current;
  const s = getState().canvasRecording;
  if (!rec || !rec.taking || s?.id !== rec.id || s.phase !== 'recording') return;
  rec.taking = false;
  if (rec.timer) clearTimeout(rec.timer);
  if (rec.limit) clearTimeout(rec.limit);
  rec.timer = rec.limit = null;
  if (rec.chrome) ((rec.chrome = false), showChrome());
  for (const off of rec.watching.splice(0)) off();
  const last = rec.frames.at(-1)?.at ?? 0;
  rec.duration = Math.max(last, Math.min(MAX_RECORDING_MS, rec.started === null ? 0 : Math.round(performance.now() - rec.started)));
  if (!rec.frames.length) {
    release(rec);
    setState({ canvasRecording: null });
    toast(why ?? 'Nothing was recorded.', 'info');
    return;
  }
  setState({ canvasRecording: { ...s, phase: 'picking', frames: rec.frames.length } });
  if (why) toast(why, 'info');
}

/** Drop the recording, whatever it is doing: nothing of it is attached, and its memory goes at once. */
export function cancelRecording() {
  const rec = current;
  if (rec) release(rec);
  if (getState().canvasRecording) setState({ canvasRecording: null });
}

/** How many more screenshots the recording's message can carry now. */
export function freeSlots(s: Pick<State, 'chatScreenshots'>, conversationId: string): number {
  return Math.max(0, MAX_CHAT_SCREENSHOTS - screenshotsFor(s.chatScreenshots, conversationId).length);
}

/**
 * Keep the frames `picks` (indices into the recording, in order) and attach them to the unsent message of the
 * conversation the recording was started in, all of them or none; the recording then goes. Refused, it stays open to
 * pick again. Says whether they were attached.
 */
export async function attachPicked(picks: readonly number[]): Promise<boolean> {
  const rec = current;
  const s = getState();
  const state = s.canvasRecording;
  if (!rec || state?.id !== rec.id || state.phase !== 'picking') return false;
  const frames = [...new Set(picks)].sort((a, b) => a - b).filter((i) => i >= 0 && i < rec.frames.length);
  if (!frames.length) return false;
  const free = freeSlots(s, rec.conversationId);
  if (frames.length > free) return (toast(FULL(free), 'info'), false);
  setState({ canvasRecording: { ...state, phase: 'keeping' } });
  // A message sent meanwhile would leave without them; discarded meanwhile, the recording lets it go.
  const held = holdCapturing();
  rec.held = held;
  try {
    // Each frame's region is placed by the page's own answer for it: one still to come is waited for (the page answers,
    // or gives up, within half a second).
    await Promise.all(frames.map((i) => rec.frames[i].placed));
    if (current !== rec || getState().canvasRecording?.id !== rec.id) return false;
    const request: FrameKeepRequest = {
      recording: rec.id,
      count: rec.frames.length,
      duration: rec.duration,
      ...(rec.page ? { page: rec.page } : {}),
      viewport: rec.viewport,
      frames: frames.map((i) => ({ index: i + 1, at: rec.frames[i].at, region: rec.frames[i].region, data: rec.frames[i].data }))
    };
    const r = await api.ai.keepFrames(request, rec.workspaceKey).catch((e: unknown) => ({
      ok: false as const,
      message: e instanceof Error && e.message ? e.message : 'The frames couldn’t be added.'
    }));
    const now = getState();
    // Cancelled, or the project or conversation changed meanwhile: whatever was kept is left for the folder's pruning.
    if (current !== rec || now.canvasRecording?.id !== rec.id) return false;
    const back = () => setState({ canvasRecording: { ...now.canvasRecording!, phase: 'picking' } });
    if (!r.ok) return (back(), toast(r.message, 'error'), false);
    const free = freeSlots(now, rec.conversationId);
    if (r.screenshots.length > free) return (back(), toast(FULL(free), 'info'), false);
    const list = [...screenshotsFor(now.chatScreenshots, rec.conversationId), ...r.screenshots];
    release(rec);
    setState({ chatScreenshots: withScreenshots(now.chatScreenshots, rec.conversationId, list), canvasRecording: null, aiOpen: true });
    requestAnimationFrame(() => {
      if (getState().conversation?.id === rec.conversationId)
        document.querySelector<HTMLTextAreaElement>('#editor-ai .composer textarea')?.focus();
    });
    return true;
  } finally {
    held();
  }
}
