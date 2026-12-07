/**
 * Comment pin mode on the canvas (#4547, shared/comment-pins). While it is on, a click on the page drops a numbered pin
 * on the element under the pointer (the page's bridge reports the click as `commentPoint` instead of selecting), takes
 * a crop of the canvas around the element (lib/canvas-capture) and opens the pin's editor beside it. The pins of the
 * open project are the store's `commentPins`, saved in its workspace state as they change. Send hands the included pins
 * of the page to the AI chat as one message (the store's `chatRequest`), and they leave the page once it is sent.
 *
 * The editing rules: what the editor holds is the pin's `draft` until it is kept. Clicking outside the editor (or Done)
 * keeps a draft that says something; one that says nothing leaves the pin as it was, and takes away a pin never kept.
 * Escape puts back what was kept, and takes away a pin never kept.
 */
import { aiFeaturesOn } from './ai-features';
import type { BridgeDesc } from '@shared/model';
import { descOf, refExists, refFromDesc, refLabel, selectionFromChain } from '@shared/model';
import { refKey, type ElementRef, type ProjectState } from '@shared/types';
import type { ChatContext, ChatMention } from '@shared/api';
import { isRemoteOpening } from '@shared/remote-snapshot';
import { MAX_MENTIONS, messageMentions, sameMention } from '@shared/chat-mentions';
import type { ChatScreenshot } from '@shared/chat-screenshots';
import {
  emptyContent,
  hasComment,
  MAX_COMMENT_PINS,
  MAX_PIN_BATCH,
  NO_COMMENT_PINS,
  pinBatchText,
  pinBreakpoint,
  type CommentPin,
  type CommentPinsState,
  type PinContent,
  type SentCommentPin
} from '@shared/comment-pins';
import { scopeForWidth } from '@shared/styles';
import { newId } from '@shared/ids';
import { api, getOverlay, getState, setState, toast, type State } from '../store';
import { activeWorkspace } from './workspace';
import { captureCanvasRect, canvasFrame } from './canvas-capture';
import { MAX_CHAT_IMAGES } from './chatDrafts';

/** A box in the page's CSS pixels, from the top left corner of the frame's view. */
export interface PageRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** What the page is asked to measure for a pin, among the canvas's tracked marks: a key no other mark's is. */
export const pinKey = (id: string) => `pin:${id}`;

// ---------------------------------------------------------------------------
// The pins, as plain state
// ---------------------------------------------------------------------------

const same = (a: PinContent, b: PinContent) =>
  a.text === b.text && a.assetIds.join('\n') === b.assetIds.join('\n') && (a.crop?.id ?? null) === (b.crop?.id ?? null);

const change = (state: CommentPinsState, id: string, fn: (p: CommentPin) => CommentPin | null): CommentPinsState => {
  const i = state.pins.findIndex((p) => p.id === id);
  if (i < 0) return state;
  const next = fn(state.pins[i]);
  if (next === state.pins[i]) return state;
  const pins = next ? state.pins.with(i, next) : state.pins.toSpliced(i, 1);
  // Numbers start again from 1 once no pin is left.
  return pins.length ? { ...state, pins } : NO_COMMENT_PINS;
};

/** The pins with one more, dropped where `pin` says: its number the next one, its editor open with nothing in it. */
export function withNewPin(
  state: CommentPinsState,
  pin: Omit<CommentPin, 'id' | 'number' | 'saved' | 'draft' | 'included' | 'createdAt'>,
  id = newId('pin'),
  now = new Date()
): { state: CommentPinsState; pin: CommentPin } {
  const made: CommentPin = {
    ...pin,
    id,
    number: state.next,
    included: true,
    createdAt: now.toISOString(),
    saved: emptyContent(),
    draft: emptyContent()
  };
  return { state: { next: state.next + 1, pins: [...state.pins, made] }, pin: made };
}

/** The pins with one's editor holding `content`. */
export const withPinDraft = (state: CommentPinsState, id: string, content: PinContent): CommentPinsState =>
  change(state, id, (p) => (p.draft && same(p.draft, content) ? p : { ...p, draft: content }));

/** Whether a pin was ever kept: one never kept goes when its editor closes with nothing kept. */
export const everKept = (p: CommentPin): boolean => hasComment(p.saved);

/**
 * The pins once one's editor closes by a click outside it (or Done): what it holds is kept when it says something;
 * otherwise the pin stays as it was kept, or goes when it never was.
 */
export const keepPin = (state: CommentPinsState, id: string): CommentPinsState =>
  change(state, id, (p) => {
    if (!p.draft) return everKept(p) ? p : null;
    if (hasComment(p.draft)) return { ...withoutDraft(p), saved: p.draft };
    return everKept(p) ? withoutDraft(p) : null;
  });

/** The pins once one's editor closes with Escape: what was kept comes back, and a pin never kept goes. */
export const discardPinEdits = (state: CommentPinsState, id: string): CommentPinsState =>
  change(state, id, (p) => (everKept(p) ? (p.draft ? withoutDraft(p) : p) : null));

const withoutDraft = (p: CommentPin): CommentPin => {
  const { draft: _draft, ...rest } = p;
  return rest;
};

/** The pins without one. */
export const withoutPin = (state: CommentPinsState, id: string): CommentPinsState => change(state, id, () => null);

/** The pins with one included in the next Send, or left out of it. */
export const withPinIncluded = (state: CommentPinsState, id: string, included: boolean): CommentPinsState =>
  change(state, id, (p) => (p.included === included ? p : { ...p, included }));

/** The pins with one's crop replaced (or taken away): in its editor while it is open, else in what was kept. */
export const withPinCrop = (state: CommentPinsState, id: string, crop: ChatScreenshot | null): CommentPinsState =>
  change(state, id, (p) => (p.draft ? { ...p, draft: { ...p.draft, crop } } : { ...p, saved: { ...p.saved, crop } }));

/**
 * The pins with one moved onto another element (a drag of its marker): anchored there from now, at the place and width
 * it was dropped at. Its crop showed where it was, so it goes, from what was kept and from its editor alike.
 */
export const withPinMoved = (
  state: CommentPinsState,
  id: string,
  to: Pick<CommentPin, 'target' | 'label' | 'offset' | 'point' | 'viewport'>
): CommentPinsState =>
  change(state, id, (p) => ({
    ...p,
    ...to,
    saved: { ...p.saved, crop: null },
    ...(p.draft ? { draft: { ...p.draft, crop: null } } : {})
  }));

/** The pins with every crop taken away: Clear history removes the chat folder their pictures are in. */
export const withoutCrops = (state: CommentPinsState): CommentPinsState =>
  state.pins.some((p) => p.saved.crop || p.draft?.crop)
    ? {
        ...state,
        pins: state.pins.map((p) => ({
          ...p,
          saved: { ...p.saved, crop: null },
          ...(p.draft ? { draft: { ...p.draft, crop: null } } : {})
        }))
      }
    : state;

/** The pins dropped on a page, in number order. */
export const pagePins = (state: CommentPinsState, pageId: string | null | undefined): CommentPin[] =>
  pageId ? state.pins.filter((p) => p.pageId === pageId).sort((a, b) => a.number - b.number) : [];

/** The pins a Send of a page takes: its kept, included pins. */
export const sendablePins = (state: CommentPinsState, pageId: string | null | undefined): CommentPin[] =>
  pagePins(state, pageId).filter((p) => p.included && everKept(p));

/** What a pin was sent as, to tell whether it changed since: the content it had and where it was. */
const sentKey = (p: CommentPin) => JSON.stringify([p.saved.text, p.saved.assetIds, p.saved.crop?.id ?? null, refKey(p.target), p.offset]);

/** The pins once a Send of `sent` is on its way: each leaves the page, unless it changed since it was sent. */
export function afterSendPins(state: CommentPinsState, sent: ReadonlyArray<{ id: string; key: string }>): CommentPinsState {
  let next = state;
  for (const s of sent) next = change(next, s.id, (p) => (sentKey(p) === s.key ? null : p));
  return next;
}

/**
 * The message a Send of `pins` (kept, in number order) makes, and the context it carries: an edit of `pageId`, with
 * each pin's element, place, words, images and crop. An error says why it can't be sent.
 */
export function pinBatch(
  st: ProjectState,
  pageId: string,
  pins: readonly CommentPin[],
  viewport: number
): { text: string; context: ChatContext; sent: Array<{ id: string; key: string }> } | { error: string } {
  if (!pins.length) return { error: 'Add a comment to a pin first.' };
  if (pins.length > MAX_PIN_BATCH)
    return { error: `Up to ${MAX_PIN_BATCH} pins can be sent together. Leave some out of this send, then send them after.` };
  const page = Object.hasOwn(st.pages, pageId) ? st.pages[pageId] : undefined;
  if (!page) return { error: 'The page these pins are on is no longer in the project.' };
  const gone = pins.find((p) => !refExists(st, p.target));
  if (gone)
    return { error: `Pin ${gone.number} is on an element that is no longer on the page. Move it onto another element, or leave it out.` };
  const sentPins: SentCommentPin[] = pins.map((p) => ({
    id: p.id,
    number: p.number,
    target: structuredClone(p.target),
    label: p.label,
    viewport: p.viewport,
    breakpoint: pinBreakpoint(p),
    point: { ...p.point },
    offset: { ...p.offset },
    text: p.saved.text.trim(),
    ...(p.saved.assetIds.length ? { assetIds: [...p.saved.assetIds] } : {}),
    ...(p.saved.crop ? { screenshotId: p.saved.crop.id } : {})
  }));
  const assetIds = [...new Set(pins.flatMap((p) => p.saved.assetIds))];
  if (assetIds.length > MAX_CHAT_IMAGES)
    return { error: `The pins sent together can attach up to ${MAX_CHAT_IMAGES} images. Remove some, or send fewer pins.` };
  const mentions: ChatMention[] = [];
  for (const m of pins.flatMap((p) => messageMentions(p.saved.text))) if (!mentions.some((n) => sameMention(n, m))) mentions.push(m);
  if (mentions.length > MAX_MENTIONS)
    return { error: `The pins sent together can name up to ${MAX_MENTIONS} items with @. Remove some, or send fewer pins.` };
  const screenshots = pins.flatMap((p) => (p.saved.crop ? [structuredClone(p.saved.crop)] : []));
  const context: ChatContext = {
    pageId,
    pageTitle: page.title,
    selection: null,
    selectionLabel: null,
    scope: 'page',
    viewport,
    ...(assetIds.length ? { assetIds } : {}),
    ...(screenshots.length ? { screenshots } : {}),
    pins: sentPins,
    ...(mentions.length ? { mentions } : {}),
    mode: 'edit'
  };
  return { text: pinBatchText(sentPins), context, sent: pins.map((p) => ({ id: p.id, key: sentKey(p) })) };
}

// ---------------------------------------------------------------------------
// The mode
// ---------------------------------------------------------------------------

/** Why Comment pin mode can't be on now, or null when it can: as a screenshot, a pin's crop needs the AI and a project of the author's own. */
export function commentModeRefusal(s: State = getState()): string | null {
  if (!s.snapshot || !aiFeaturesOn(s)) return 'AI features are off.';
  if (isRemoteOpening(s.snapshot.workspaceKey)) return 'Comment pins can be added in your own projects only.';
  if (s.snapshot.readOnly) return 'This project is open read-only, so comment pins can’t be kept with it.';
  if (s.mode !== 'edit' || s.templateMode || s.definitionMode || activeWorkspace(s) || !s.pageId)
    return 'Comment pins go on a page being edited on the canvas.';
  return null;
}

/** Whether Comment pin mode is on in the open project. */
export const commentModeOn = (s: Pick<State, 'commentMode' | 'snapshot'>): boolean =>
  !!s.commentMode && s.commentMode.workspaceKey === s.snapshot?.workspaceKey;

/** Turn Comment pin mode on, or say why it can't be. */
export function startCommentMode(): boolean {
  const s = getState();
  if (commentModeOn(s)) return true;
  const refused = commentModeRefusal(s);
  if (refused) return (toast(refused, 'info'), false);
  // What was selected steps aside: a click now drops a pin, and the selection's controls would take it instead.
  setState({ commentMode: { workspaceKey: s.snapshot!.workspaceKey }, regionCapture: null, selection: null, layerSet: null });
  return true;
}

/** Turn Comment pin mode off: an open pin's editor closes as a click outside it would close it. */
export function exitCommentMode() {
  const s = getState();
  if (!s.commentMode) return;
  setState({
    commentMode: null,
    openPin: null,
    ...(s.openPin ? { commentPins: keepPin(s.commentPins, s.openPin) } : {})
  });
}

export const toggleCommentMode = () => (commentModeOn(getState()) ? exitCommentMode() : startCommentMode());

/** Open a pin's editor, closing another's as a click outside it would. */
export function openPin(id: string | null) {
  const s = getState();
  if (s.openPin === id) return;
  setState({
    openPin: id,
    ...(s.openPin ? { commentPins: keepPin(s.commentPins, s.openPin) } : {})
  });
}

/** Close the open pin's editor: kept as a click outside it keeps it, or with Escape (`discard`), put back as it was kept. */
export function closePin(discard = false) {
  const s = getState();
  if (!s.openPin) return;
  setState({
    openPin: null,
    commentPins: discard ? discardPinEdits(s.commentPins, s.openPin) : keepPin(s.commentPins, s.openPin)
  });
}

/**
 * Turn the mode off when it can no longer be on: the AI turned off, another project opened, Preview, a layout or a
 * component's design shown, or a workspace over the canvas. The pins stay.
 */
export function settleCommentMode(s: State, prev: State) {
  if (!s.commentMode) return;
  if (s.commentMode.workspaceKey !== s.snapshot?.workspaceKey) return void setState({ commentMode: null, openPin: null });
  if (commentModeRefusal(s)) return exitCommentMode();
  // Another page, or a width where the open pin doesn't show: its editor closes as a click outside it would close it.
  const open = s.openPin ? s.commentPins.pins.find((p) => p.id === s.openPin) : undefined;
  if (s.openPin && (prev.pageId !== s.pageId || !open || pinBreakpoint(open) !== scopeForWidth(s.viewport))) closePin();
}

/** Save the open project's pins to its workspace state as they change, and turn the mode off when it can't stay on. */
export function persistCommentPins(s: State, prev: State) {
  const key = s.snapshot?.workspaceKey;
  if (key && s.commentPins !== prev.commentPins && key === prev.snapshot?.workspaceKey && !s.snapshot?.readOnly && !isRemoteOpening(key))
    void api.project.saveLocalState({ commentPins: s.commentPins }, key);
  // After the save: what settling changes is saved after it, by the call its own change makes.
  settleCommentMode(s, prev);
}

// ---------------------------------------------------------------------------
// Dropping, moving and cropping
// ---------------------------------------------------------------------------

/** The page's box for the pin's element in the chain the page reported, or the innermost one's. */
function boxFor(st: ProjectState, target: ElementRef, chain: BridgeDesc[], rects: ReadonlyArray<PageRect | null>): PageRect | null {
  const key = `${refKey(target)}|${target.partId ?? ''}`;
  const at = chain.findIndex((d) => {
    const r = refFromDesc(st, d);
    return !!r && `${refKey(r)}|${r.partId ?? ''}` === key;
  });
  return (at >= 0 ? rects[at] : null) ?? rects.find(Boolean) ?? null;
}

const clamp01 = (n: number) => (Number.isFinite(n) ? Math.min(1, Math.max(0, n)) : 0.5);

/**
 * Where a click (or a drop) at `at` on the page lands a pin: the innermost element there the editor can select, as a
 * double-click would select it, on the page shown or its shared header or footer; with its box, and the place in it.
 */
export function pinPlace(
  st: ProjectState,
  pageId: string,
  chain: BridgeDesc[],
  rects: ReadonlyArray<PageRect | null>,
  at: { x: number; y: number },
  scroll: { x: number; y: number }
): { target: ElementRef; label: string; box: PageRect; offset: { x: number; y: number }; point: { x: number; y: number } } | null {
  const target = selectionFromChain(st, chain, null, true);
  if (!target || target.slot !== undefined) return null;
  if (!(target.owner.kind === 'shell' || (target.owner.kind === 'page' && target.owner.id === pageId))) return null;
  const box = boxFor(st, target, chain, rects);
  if (!box || box.width <= 0 || box.height <= 0) return null;
  return {
    target,
    label: refLabel(st, target),
    box,
    offset: { x: clamp01((at.x - box.x) / box.width), y: clamp01((at.y - box.y) / box.height) },
    point: { x: Math.round(at.x + scroll.x), y: Math.round(at.y + scroll.y) }
  };
}

/** What the page is asked to track for the pins the canvas shows: the page's own, at the width they were dropped at. */
export function trackedPins(
  s: Pick<State, 'commentPins' | 'pageId' | 'viewport' | 'snapshot'>
): Array<{ key: string; desc: BridgeDesc; point: null }> {
  const st = s.snapshot?.state;
  if (!st) return [];
  const here = scopeForWidth(s.viewport);
  return pagePins(s.commentPins, s.pageId)
    .filter((p) => pinBreakpoint(p) === here)
    .slice(0, 30)
    .flatMap((p) => {
      try {
        return refExists(st, p.target) ? [{ key: pinKey(p.id), desc: descOf(st, p.target), point: null }] : [];
      } catch {
        return [];
      }
    });
}

/** Whether a click on the page drops pins now: the mode is on, and no editor of a pin is open (that click closes it). */
const dropsPins = (s: State) => commentModeOn(s) && !commentModeRefusal(s);

/**
 * A click on the page in Comment pin mode (the bridge's `commentPoint`): with a pin's editor open, it closes that editor
 * as any click outside it does; otherwise a pin is dropped on the element under it, its crop taken, and its editor
 * opened.
 */
export function dropPin(
  chain: BridgeDesc[],
  rects: ReadonlyArray<PageRect | null>,
  at: { x: number; y: number },
  scroll: { x: number; y: number }
) {
  const s = getState();
  if (!dropsPins(s)) return;
  if (s.openPin) return closePin();
  const st = s.snapshot!.state;
  const place = pinPlace(st, s.pageId!, chain, rects, at, scroll);
  if (!place) return void toast('Pins go on the page’s own elements. Click a heading, a picture or a section.', 'info');
  if (s.commentPins.pins.length >= MAX_COMMENT_PINS)
    return void toast(`A project keeps up to ${MAX_COMMENT_PINS} pins. Send or delete some first.`, 'info');
  const { box, ...where } = place;
  const added = withNewPin(s.commentPins, { pageId: s.pageId!, viewport: s.viewport, ...where });
  setState({ commentPins: added.state, openPin: added.pin.id });
  void cropPin(added.pin.id, box);
}

/**
 * A pin's marker let go over the page at `at` (in the page's pixels): the pin moves onto the element there, and a new
 * crop is taken. False when nothing there can take it, which leaves it where it was.
 */
export function movePin(
  id: string,
  chain: BridgeDesc[],
  rects: ReadonlyArray<PageRect | null>,
  at: { x: number; y: number },
  scroll: { x: number; y: number }
): boolean {
  const s = getState();
  const pin = s.commentPins.pins.find((p) => p.id === id);
  if (!pin || !commentModeOn(s) || !s.snapshot || pin.pageId !== s.pageId) return false;
  const place = pinPlace(s.snapshot.state, pin.pageId, chain, rects, at, scroll);
  if (!place) return (toast('A pin can be moved onto another element of the page.', 'info'), false);
  const { box, ...where } = place;
  setState({ commentPins: withPinMoved(s.commentPins, id, { ...where, viewport: s.viewport }) });
  void cropPin(id, box);
  return true;
}

/** The pins whose crop is being taken: a Send waits for them. */
const cropping = new Map<string, symbol>();
export const isCroppingPins = (): boolean => cropping.size > 0;

/**
 * Take a crop of the canvas around a pin's element: `box` where the page has it (from the click), or where it last
 * measured it. Kept with the pin while it is still there and still on that element; a failed one says why.
 */
export async function cropPin(id: string, box?: PageRect | null): Promise<boolean> {
  const s = getState();
  const pin = s.commentPins.pins.find((p) => p.id === id);
  if (!pin || !s.snapshot) return false;
  const opening = s.snapshot.workspaceKey;
  const measured = box ?? (Object.hasOwn(getOverlay().marks, pinKey(id)) ? getOverlay().marks[pinKey(id)] : null);
  if (!measured) return (toast('The pin’s element doesn’t show on the canvas now, so no crop was taken.', 'info'), false);
  const where = refKey(pin.target);
  const token = Symbol(id);
  cropping.set(id, token);
  setState({ pinCrops: { ...getState().pinCrops, [id]: true } });
  try {
    const frame = canvasFrame();
    if (!frame) return false;
    const f = frame.getBoundingClientRect();
    const zoom = frame.offsetWidth ? f.width / frame.offsetWidth : 1;
    // A little of what is around the element, so the crop shows where it sits.
    const pad = 12;
    const rect = {
      x: f.x + (measured.x - pad) * zoom,
      y: f.y + (measured.y - pad) * zoom,
      width: (measured.width + pad * 2) * zoom,
      height: (measured.height + pad * 2) * zoom
    };
    const still = () => {
      const now = getState();
      const p = now.commentPins.pins.find((x) => x.id === id);
      return cropping.get(id) === token && now.snapshot?.workspaceKey === opening && !!p && refKey(p.target) === where;
    };
    const r = await captureCanvasRect(rect, still);
    if (!still()) return false;
    if (!r.ok) return (r.message && toast(r.message, 'info'), false);
    setState({ commentPins: withPinCrop(getState().commentPins, id, r.screenshot) });
    return true;
  } finally {
    if (cropping.get(id) === token) {
      cropping.delete(id);
      const { [id]: _done, ...rest } = getState().pinCrops;
      setState({ pinCrops: rest });
    }
  }
}

/** Take a pin's crop away (the editor's remove button): kept with the pin as its editor's other changes are. */
export function removePinCrop(id: string) {
  setState({ commentPins: withPinCrop(getState().commentPins, id, null) });
}

// ---------------------------------------------------------------------------
// Send
// ---------------------------------------------------------------------------

/**
 * Hand the page's included pins to the AI chat as one message, sent as soon as the chat can send it (or held by its
 * composer until the author sends it). They leave the page once it is sent.
 */
export function sendPins(): boolean {
  let s = getState();
  if (!s.snapshot || !s.pageId) return false;
  // The editor open is closed as a click outside it would close it, so what it holds goes too.
  if (s.openPin) {
    closePin();
    s = getState();
  }
  if (isCroppingPins()) return (toast('A pin’s crop is still being taken. Send once it shows.', 'info'), false);
  if (s.chatRequest && !s.chatRequest.pins)
    return (toast('Another request is waiting to be sent in the AI chat. Send or discard it first.', 'info'), false);
  const pins = sendablePins(s.commentPins, s.pageId);
  const batch = pinBatch(s.snapshot.state, s.pageId, pins, s.viewport);
  if ('error' in batch) return (toast(batch.error, 'info'), false);
  setState({
    chatRequest: {
      id: newId('req'),
      text: batch.text,
      context: batch.context,
      workspaceKey: s.snapshot.workspaceKey,
      pins: batch.sent
    },
    aiOpen: true
  });
  return true;
}

/** Once the chat has sent a request of pins: they leave the page, unless changed since. */
export function pinsSent(sent: ReadonlyArray<{ id: string; key: string }> | undefined) {
  if (!sent?.length) return;
  const s = getState();
  const next = afterSendPins(s.commentPins, sent);
  if (next !== s.commentPins)
    setState({ commentPins: next, ...(s.openPin && sent.some((p) => p.id === s.openPin) ? { openPin: null } : {}) });
}
