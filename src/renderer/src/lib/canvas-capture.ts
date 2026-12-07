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

/** What a capture reads of the canvas. */
export interface CanvasSurface {
  /** The page's frame on the canvas, or null while none shows. */
  frame(): HTMLIFrameElement | null;
  /** The part of the window the canvas shows the page in (its scroll view), or null. */
  view(): DOMRect | null;
  /** How far the page in the frame is scrolled, as it reports it; null when it can't say in time. */
  scroll(): Promise<{ x: number; y: number } | null>;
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
  if (screenshotsFor(s.chatScreenshots, s.conversation.id).length >= MAX_CHAT_SCREENSHOTS)
    return `A message can carry up to ${MAX_CHAT_SCREENSHOTS} screenshots. Remove one from the message first.`;
  if (s.modal || openDialogs.length || openMenus.count) return 'Close the open dialog first.';
  if (!canvasArea()) return 'Open a page on the canvas to capture part of it.';
  return null;
}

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
  if (!getState().regionCapture) return;
  setState({ regionCapture: null });
  const back = returnFocus;
  returnFocus = null;
  if (back instanceof HTMLElement && back.isConnected) back.focus({ preventScroll: true });
}

const nextFrame = () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));

/** The page on the canvas, as the screenshot names it: its ID, title and address. */
function shownPage(): ChatScreenshot['page'] {
  const s = getState();
  const page = s.snapshot && s.pageId && Object.hasOwn(s.snapshot.state.pages, s.pageId) ? s.snapshot.state.pages[s.pageId] : undefined;
  if (!page) return undefined;
  return { id: page.id, title: page.title, ...(page.route ? { route: page.route } : {}) };
}

/**
 * Capture `drag` (a region of the window, in its CSS pixels) for the conversation the selector was opened for: the
 * part of it over the page, taken once the selector and the editor's marks have gone from the window, then attached to
 * that conversation's unsent message. Says why when nothing is attached. `hide` and `show` take the selector and the
 * marks away and put them back.
 */
export async function captureRegion(drag: ScreenshotRect, hide: () => void, show: () => void): Promise<boolean> {
  const asked = getState().regionCapture;
  const area = canvasArea();
  const rect = area && clipRect(drag, area);
  if (!asked || !takesRegion(rect)) return false;
  const frame = surface!.frame()!;
  const f = frame.getBoundingClientRect();
  // The page's own width and height, and the scale the canvas draws it at.
  const width = frame.offsetWidth || getState().viewport;
  const height = frame.offsetHeight || f.height;
  const zoom = width ? f.width / width : 1;
  const scroll = (await surface?.scroll()) ?? { x: 0, y: 0 };
  const request: ScreenshotCaptureRequest = {
    rect,
    page: shownPage(),
    viewport: { width, height },
    region: pageRegion(rect, { x: f.x, y: f.y }, zoom, scroll)
  };
  capturing++;
  let r: Awaited<ReturnType<typeof api.ai.captureScreenshot>>;
  try {
    hide();
    document.documentElement.classList.add('region-capturing');
    // Two frames: one for the editor to draw the window without them, one for it to reach the screen.
    await nextFrame();
    await nextFrame();
    r = await api.ai
      .captureScreenshot(request, asked.workspaceKey)
      .catch((e: unknown) => ({
        ok: false as const,
        message: e instanceof Error && e.message ? e.message : 'The screenshot couldn’t be taken.'
      }));
  } finally {
    document.documentElement.classList.remove('region-capturing');
    show();
    capturing--;
  }
  const s = getState();
  // Only into the opening it was taken in, for the selector it was taken from.
  if (s.snapshot?.workspaceKey !== asked.workspaceKey || s.regionCapture !== asked) return false;
  setState({ regionCapture: null });
  returnFocus = null;
  if (!r.ok) return (toast(r.message, 'error'), false);
  const added = attachScreenshot(s.chatScreenshots, asked.conversationId, r.screenshot);
  if (added.outcome === 'full') {
    toast(`A message can carry up to ${MAX_CHAT_SCREENSHOTS} screenshots. Remove one from the message first.`, 'info');
    return false;
  }
  setState({ chatScreenshots: added.shots, aiOpen: true });
  requestAnimationFrame(() => document.querySelector<HTMLTextAreaElement>('#editor-ai .composer textarea')?.focus());
  return true;
}
