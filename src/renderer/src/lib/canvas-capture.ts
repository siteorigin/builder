/**
 * Canvas screenshots for the AI (#4538): Cmd/Ctrl+Shift+S or the composer's camera button covers the window with a
 * region selector (components/RegionCapture), the author drags out a region of the page on the canvas, and the
 * region is captured as the window shows it, without the selector or the editor's marks over the page, then attached
 * to the unsent message of the conversation it was asked in. The picture is kept in the project's private chat folder
 * (main/chat-screenshots), never in Assets.
 *
 * The canvas registers what a capture reads of it (`registerCanvasSurface`): its page frame, the part of the window
 * the page shows in, and how far the page is scrolled.
 */
import { isRemoteOpening } from '@shared/remote-snapshot';
import type { BridgeDesc } from '@shared/model';
import {
  clipRect,
  MAX_CHAT_SCREENSHOTS,
  pageRegion,
  takesRegion,
  type ChatScreenshot,
  type ScreenshotCaptureRequest,
  type ScreenshotRect
} from '@shared/chat-screenshots';
import { api, getState, setState, toast } from '../store';
import { attachScreenshot, screenshotsFor } from './chatDrafts';
import { openDialogs, openMenus } from '../components/ui';
import { presenceOf } from './live-host';

/** What a capture reads of the canvas. */
export interface CanvasSurface {
  /** The page's frame on the canvas, or null while none shows. */
  frame(): HTMLIFrameElement | null;
  /** The part of the window the canvas shows the page in (its scroll view), or null. */
  view(): DOMRect | null;
  /** How far the page in the frame is scrolled, as it reports it; null when it can't say in time. */
  scroll(): Promise<{ x: number; y: number } | null>;
  /**
   * What is at a point of the page (in its own pixels from the frame's view), as a comment pin let go there lands on it
   * (#4547): the elements there, innermost first, with their boxes and which copy of their descriptor's elements each
   * is, and how far the page is scrolled. Null when it can't say in time.
   */
  pointPin?(
    x: number,
    y: number
  ): Promise<{
    chain: BridgeDesc[];
    rects: Array<ScreenshotRect | null>;
    nths: number[];
    scroll: { x: number; y: number };
  } | null>;
}

let surface: CanvasSurface | null = null;

/** Make `s` the canvas a capture reads; the function returned takes it away again. */
export function registerCanvasSurface(s: CanvasSurface): () => void {
  surface = s;
  return () => {
    if (surface === s) surface = null;
  };
}

/** The part of the window where the page shows on the canvas now: its frame inside the canvas's scroll view. */
export function canvasArea(): ScreenshotRect | null {
  const frame = surface?.frame();
  if (!frame?.isConnected) return null;
  const f = frame.getBoundingClientRect();
  const view = surface?.view();
  const shown = view ? clipRect(f, view) : { x: f.x, y: f.y, width: f.width, height: f.height };
  return shown && clipRect(shown, { x: 0, y: 0, width: window.innerWidth, height: window.innerHeight });
}

/** The element focused when the selector opened, given focus back when it closes without a capture. */
let returnFocus: Element | null = null;
/** Captures under way: a message sent meanwhile would leave the screenshot behind, so it waits. */
let capturing = 0;
export const isCapturingScreenshot = (): boolean => capturing > 0;
/** Hold a message's Send while what it should carry is still being kept (a recording's picked frames, #4539). */
export function holdCapturing(): () => void {
  capturing++;
  let held = true;
  return () => {
    if (held) ((held = false), capturing--);
  };
}
export const CAPTURING = 'The screenshot is still being added. Send once it shows under your message.';

/**
 * Why a region can't be captured now, or null when it can: the AI is off, the project is another computer's or open
 * read-only, no conversation is loaded yet, a dialog or menu is open, or no page shows on the canvas.
 */
export function captureRefusal(): string | null {
  const s = getState();
  if (!s.snapshot || s.settings?.ai?.enabled === false) return 'AI features are off.';
  if (isRemoteOpening(s.snapshot.workspaceKey)) return 'Screenshots can be attached in your own projects only.';
  if (s.snapshot.readOnly) return 'This project is open read-only, so screenshots can’t be kept with it.';
  if (!s.conversation) return 'The AI conversation is still loading. Try again in a moment.';
  if (s.canvasRecording) return 'Finish the recording first.';
  if (screenshotsFor(s.chatScreenshots, s.conversation.id).length >= MAX_CHAT_SCREENSHOTS)
    return `A message can carry up to ${MAX_CHAT_SCREENSHOTS} screenshots. Remove one from the message first.`;
  if (s.modal || openDialogs.length || openMenus.count) return 'Close the open dialog first.';
  if (!canvasArea() || !canvasUncovered()) return 'Open a page on the canvas to capture part of it.';
  return null;
}

/**
 * Whether the page's frame shows the page the canvas names: not one leaving while the next loads, which takes no
 * pointer then (Canvas's `staleFrame`), nor one mid-drag.
 */
export const frameLive = (frame: HTMLIFrameElement | null | undefined): frame is HTMLIFrameElement =>
  !!frame?.isConnected && frame.style.pointerEvents !== 'none';

/**
 * Whether the page's frame is what the window shows in the middle of its area: live, and not under another view (the
 * post writer, say) or the picture kept of a page while the next one loads. The editor's own marks over it count as it.
 */
function canvasUncovered(): boolean {
  const frame = surface?.frame();
  const area = canvasArea();
  return frameLive(frame) && !!area && showsPage(frame, area.x + area.width / 2, area.y + area.height / 2);
}

/** Whether the window shows `frame` at the point, or the editor's marks over it: the selector itself looked through. */
export function showsPage(frame: HTMLIFrameElement, x: number, y: number): boolean {
  const hit = document.elementsFromPoint(x, y).find((el) => !el.closest('.region-capture'));
  const wrap = frame.closest('.frame-wrap');
  return !!hit && (hit === frame || (!!wrap && wrap.contains(hit) && !hit.closest('.kept-page')));
}

export const sameRect = (a: ScreenshotRect | null, b: ScreenshotRect | null) =>
  !!a && !!b && a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height;

/** Open the region selector for the open conversation's message, or say why it can't open. */
export function startRegionCapture(): boolean {
  const s = getState();
  if (s.regionCapture) return true;
  const refused = captureRefusal();
  if (refused) return (toast(refused, 'info'), false);
  returnFocus = document.activeElement;
  setState({ regionCapture: { conversationId: s.conversation!.id, workspaceKey: s.snapshot!.workspaceKey } });
  return true;
}

/** Close the selector without capturing, giving focus back where it was. */
export function cancelRegionCapture() {
  // A region being taken finishes first: the selector closes when it does.
  if (!getState().regionCapture || capturing > 0) return;
  setState({ regionCapture: null });
  const back = returnFocus;
  returnFocus = null;
  if (back instanceof HTMLElement && back.isConnected) back.focus({ preventScroll: true });
}

export const nextFrame = () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));

/**
 * The editor's marks over the page hidden while a region is taken (`html.region-capturing`), counted, so a capture
 * that ends never brings them back over another still being taken.
 */
let hidingChrome = 0;
export function hideChrome() {
  if (hidingChrome++ === 0) document.documentElement.classList.add('region-capturing');
}
export function showChrome() {
  if (--hidingChrome === 0) document.documentElement.classList.remove('region-capturing');
}

/** The page on the canvas, as the screenshot names it: the page the canvas shows (not a post or a layout), by ID, title and address. */
export function shownPage(): ChatScreenshot['page'] {
  const s = getState();
  const pageId = presenceOf(s).pageId;
  const page = s.snapshot && pageId && Object.hasOwn(s.snapshot.state.pages, pageId) ? s.snapshot.state.pages[pageId] : undefined;
  if (!page) return undefined;
  return { id: page.id, title: page.title, ...(page.route ? { route: page.route } : {}) };
}

const DROPPED = 'The conversation changed, so the screenshot was not added.';
const MOVED = 'The canvas changed while the screenshot was being taken, so nothing was taken. Try again.';
const COVERED = 'Something opened over the page while the screenshot was being taken, so nothing was taken.';
/** How long the selector waits for a capture to be kept (another project write can be ahead of it) before it goes. */
export const CAPTURE_WAIT_MS = 15_000;
const SLOW = 'The screenshot is taking a while to keep. It’s added to your message once it is.';

type Taken = Awaited<ReturnType<typeof api.ai.captureScreenshot>>;
type Asked = NonNullable<ReturnType<typeof getState>['regionCapture']>;

/** `p`, or what `late` says once `ms` have passed without it. */
function within<T, L>(p: Promise<T>, ms: number, late: () => L): Promise<T | L> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([p, new Promise<L>((resolve) => (timer = setTimeout(() => resolve(late()), ms)))]).finally(() => clearTimeout(timer));
}

/**
 * Attach what was taken to the unsent message of the conversation it was asked in, while that project and
 * conversation are still the open ones and the AI is on. `focus` (a capture kept while the selector waited) also shows
 * the AI and gives the message box the keyboard; one kept later leaves the panels and the keyboard where they are.
 */
function attach(asked: Asked, r: Taken, focus: boolean): boolean {
  if (!r.ok) return (toast(r.message, 'error'), false);
  const s = getState();
  if (s.snapshot?.workspaceKey !== asked.workspaceKey || s.settings?.ai?.enabled === false) return false;
  if (s.conversation?.id !== asked.conversationId) return (toast(DROPPED, 'info'), false);
  const added = attachScreenshot(s.chatScreenshots, asked.conversationId, r.screenshot);
  if (added.outcome === 'full') {
    toast(`A message can carry up to ${MAX_CHAT_SCREENSHOTS} screenshots. Remove one from the message first.`, 'info');
    return false;
  }
  setState(focus ? { chatScreenshots: added.shots, aiOpen: true } : { chatScreenshots: added.shots });
  if (focus)
    requestAnimationFrame(() => {
      if (getState().conversation?.id === asked.conversationId)
        document.querySelector<HTMLTextAreaElement>('#editor-ai .composer textarea')?.focus();
    });
  return true;
}

/**
 * Capture `drag` (a region of the window, in its CSS pixels) for the conversation the selector was opened for: the
 * part of it over the page, taken once the selector and the editor's marks have gone from the window, then attached to
 * that conversation's unsent message. Says why when nothing is attached. `hide` and `show` take the selector and the
 * marks away and put them back. Each step checks the selector is still the one it was taken from: a project closed, a
 * selector closed and opened again, a conversation changed or the AI turned off meanwhile keeps nothing.
 */
export async function captureRegion(drag: ScreenshotRect, hide: () => void, show: () => void): Promise<boolean> {
  const asked = getState().regionCapture;
  const first = canvasArea();
  if (!asked || !first || !takesRegion(clipRect(drag, first))) return false;
  const current = () => {
    const s = getState();
    return s.regionCapture === asked && s.snapshot?.workspaceKey === asked.workspaceKey;
  };
  // A message sent from here on would leave without it.
  capturing++;
  let taking: Promise<Taken> | null = null;
  let r: Taken | null = null;
  /** Still being kept when the selector stopped waiting: a message sent meanwhile still waits for it, until it is. */
  let late = false;
  /** A dialog or menu opened over the canvas while it was taken: the selector goes, leaving it to the author. */
  let covered = false;
  try {
    // Where the page is scrolled, as it says; then the canvas measured again, as it is once it has said.
    const scroll = await surface?.scroll();
    if (!current()) return false;
    if (!scroll) return (toast('The page didn’t answer in time, so nothing was taken. Try again.', 'info'), false);
    const area = canvasArea();
    const rect = area && clipRect(drag, area);
    const frame = surface?.frame();
    if (!frameLive(frame) || !rect || !takesRegion(rect)) return false;
    const f = frame.getBoundingClientRect();
    // The page's own width and height, and the scale the canvas draws it at.
    const width = frame.offsetWidth || getState().viewport;
    const height = frame.offsetHeight || f.height;
    const zoom = width ? f.width / width : 1;
    const request: ScreenshotCaptureRequest = {
      rect,
      page: shownPage(),
      viewport: { width, height },
      region: pageRegion(rect, { x: f.x, y: f.y }, zoom, scroll)
    };
    hide();
    hideChrome();
    try {
      // Two frames: one for the editor to draw the window without them, one for it to reach the screen.
      await nextFrame();
      await nextFrame();
      if (!current()) return false;
      // What is taken is what was measured, and only the page: nothing opened over it (Settings from the application
      // menu, say), and the same frame, where it was, at its width, showing the same page, in as much of the canvas.
      // An AI turn showing another page or width, a panel opening beside the canvas or the window resized meanwhile
      // takes nothing.
      const s = getState();
      if (s.modal || openDialogs.length || openMenus.count || !showsPage(frame, rect.x + rect.width / 2, rect.y + rect.height / 2)) {
        covered = true;
        return (toast(COVERED, 'info'), false);
      }
      const now = surface?.frame();
      const g = now?.getBoundingClientRect() ?? null;
      const areaNow = canvasArea();
      if (
        now !== frame ||
        !frameLive(now) ||
        !sameRect(g, f) ||
        (now.offsetWidth || s.viewport) !== width ||
        shownPage()?.id !== request.page?.id ||
        !sameRect(areaNow && clipRect(drag, areaNow), rect)
      )
        return (toast(MOVED, 'info'), false);
      taking = api.ai.captureScreenshot(request, asked.workspaceKey).catch((e: unknown) => ({
        ok: false as const,
        message: e instanceof Error && e.message ? e.message : 'The screenshot couldn’t be taken.'
      }));
      r = await within(taking, CAPTURE_WAIT_MS, () => null);
      if (!r) {
        late = true;
        void taking.finally(() => capturing--);
      }
    } finally {
      showChrome();
      show();
    }
  } finally {
    if (!late) capturing--;
    // Closed without giving the keyboard back: what opened over it has it now.
    if (covered && current()) (setState({ regionCapture: null }), (returnFocus = null));
  }
  if (!current() || taking === null) return false;
  setState({ regionCapture: null });
  returnFocus = null;
  if (r) return attach(asked, r, true);
  // Taken, but still being kept: the selector goes now, and the screenshot joins the message once it is kept.
  toast(SLOW, 'info');
  return attach(asked, await taking, false);
}

/** How far the page on the canvas is scrolled, as it says; null when it can't say in time, or no canvas shows. */
export const pageScroll = (): Promise<{ x: number; y: number } | null> => surface?.scroll() ?? Promise.resolve(null);

/** The page's frame on the canvas while one shows and takes the pointer: what a pin's crop is measured against. */
export const canvasFrame = (): HTMLIFrameElement | null => {
  const frame = surface?.frame();
  return frameLive(frame) ? frame : null;
};

/**
 * Capture `rect` (a region of the window, in its CSS pixels) as it shows the page on the canvas, for a comment pin's
 * crop (#4547, lib/comment-pins): the part of it over the page, taken without the editor's marks and the pins' own, as
 * a region dragged out is. Nothing is taken when `still` turns false meanwhile (the pin moved or went, the project
 * closed), or the canvas moved or something opened over it; `message` says why, when the author should hear it.
 */
export async function captureCanvasRect(
  rect: ScreenshotRect | (() => ScreenshotRect | null),
  still: () => boolean
): Promise<{ ok: true; screenshot: ChatScreenshot } | { ok: false; message: string | null }> {
  const opening = getState().snapshot?.workspaceKey;
  const live = () => still() && getState().snapshot?.workspaceKey === opening;
  if (!opening) return { ok: false, message: null };
  const scroll = await surface?.scroll();
  if (!live()) return { ok: false, message: null };
  if (!scroll) return { ok: false, message: 'The page didn’t answer in time, so no crop was taken.' };
  // Where it is now, with the frame as it is measured below: given as a function, read once the page has answered.
  const want = typeof rect === 'function' ? rect() : rect;
  const area = canvasArea();
  const clip = area && want && clipRect(want, area);
  const frame = surface?.frame();
  if (!frameLive(frame) || !clip || !takesRegion(clip))
    return { ok: false, message: 'The pin’s element doesn’t show on the canvas now, so no crop was taken.' };
  const s = getState();
  const f = frame.getBoundingClientRect();
  const width = frame.offsetWidth || s.viewport;
  const height = frame.offsetHeight || f.height;
  const zoom = width ? f.width / width : 1;
  const request: ScreenshotCaptureRequest = {
    rect: clip,
    page: shownPage(),
    viewport: { width, height },
    region: pageRegion(clip, { x: f.x, y: f.y }, zoom, scroll)
  };
  hideChrome();
  try {
    await nextFrame();
    await nextFrame();
    if (!live()) return { ok: false, message: null };
    const now = getState();
    // Something over the page is in the picture instead of it: a dialog or menu, or another view.
    if (now.modal || openDialogs.length || openMenus.count || !showsPage(frame, clip.x + clip.width / 2, clip.y + clip.height / 2))
      return { ok: false, message: 'Something opened over the page while the crop was being taken, so no crop was taken.' };
    const g = surface?.frame()?.getBoundingClientRect() ?? null;
    const areaNow = canvasArea();
    if (
      surface?.frame() !== frame ||
      !frameLive(frame) ||
      !sameRect(g, f) ||
      (frame.offsetWidth || now.viewport) !== width ||
      shownPage()?.id !== request.page?.id ||
      !sameRect(areaNow && clipRect(want!, areaNow), clip) ||
      // What it is of moved on the page meanwhile (the page scrolled under it).
      (typeof rect === 'function' && !sameRect(rect(), want))
    )
      return { ok: false, message: 'The canvas changed while the crop was being taken, so no crop was taken. Take it again from the pin.' };
    const r = await api.ai.captureScreenshot(request, opening).catch((e: unknown) => ({
      ok: false as const,
      message: e instanceof Error && e.message ? e.message : 'The crop couldn’t be taken.'
    }));
    return r.ok ? { ok: true, screenshot: r.screenshot } : { ok: false, message: r.message };
  } finally {
    showChrome();
  }
}

/**
 * Wait, a few frames at most, for the page's frame to hold still on the canvas (it moves as the canvas makes room for
 * something, such as the comment pins' bar, #4547) while `ready` holds. True once it has.
 */
export async function frameSettled(ready: () => boolean = () => true, frames = 30): Promise<boolean> {
  let last: ScreenshotRect | null = null;
  // A window that paints seldom (or not at all, hidden) waits a second at most.
  const until = performance.now() + 1000;
  for (let i = 0, held = 0; i < frames && performance.now() < until; i++) {
    await Promise.race([nextFrame(), new Promise<void>((resolve) => setTimeout(resolve, 100))]);
    const f = surface?.frame();
    const r = frameLive(f) ? f.getBoundingClientRect() : null;
    held = r && last && sameRect(r, last) && ready() ? held + 1 : 0;
    if (held >= 2) return true;
    last = r;
  }
  return false;
}

/**
 * What a comment pin let go at a point of the window would land on (#4547): the page's elements there with their boxes,
 * where the point is in the page's own pixels, and how far it is scrolled. Null off the page shown on the canvas.
 */
export async function pointPin(
  clientX: number,
  clientY: number
): Promise<{
  chain: BridgeDesc[];
  rects: Array<ScreenshotRect | null>;
  nths: number[];
  at: { x: number; y: number };
  scroll: { x: number; y: number };
} | null> {
  const frame = canvasFrame();
  const area = canvasArea();
  if (!frame || !area || !clipRect({ x: clientX, y: clientY, width: 1, height: 1 }, area) || !showsPage(frame, clientX, clientY))
    return null;
  const f = frame.getBoundingClientRect();
  const zoom = frame.offsetWidth ? f.width / frame.offsetWidth : 1;
  const at = { x: (clientX - f.x) / zoom, y: (clientY - f.y) / zoom };
  const hit = await surface?.pointPin?.(at.x, at.y);
  return hit ? { ...hit, at } : null;
}
