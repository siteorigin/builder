/**
 * The rules of comment pins (#4547) as plain state, with no store or page behind them: keeping, discarding, moving and
 * sending pins, and where a click lands one. lib/comment-pins runs the mode with them.
 */
import type { BridgeDesc } from '@shared/model';
import { refExists, refFromDesc, refLabel, selectionFromChain } from '@shared/model';
import { refKey, type ElementRef, type ProjectState } from '@shared/types';
import type { ChatContext, ChatMention } from '@shared/api';
import { MAX_MENTIONS, mentionSpans, messageMentions, sameMention } from '@shared/chat-mentions';
import { normalizeNoteText, NOTE_TEXT_MAX } from '@shared/live/notes';
import { MAX_VIEWPORT_WIDTH, MIN_VIEWPORT_WIDTH } from '@shared/live/limits';
import type { ChatScreenshot } from '@shared/chat-screenshots';
import {
  emptyContent,
  hasComment,
  MAX_PIN_BATCH,
  NO_COMMENT_PINS,
  pinBatchText,
  pinBreakpoint,
  pinContent,
  type CommentPin,
  type CommentPinsState,
  pinRunLive,
  type PinContent,
  type PinRun,
  type PinStatus,
  type SentCommentPin
} from '@shared/comment-pins';
import type { ChatMessage, RunStatus } from '@shared/api';
import { newId } from '@shared/ids';
import { MAX_CHAT_IMAGES } from './chatDrafts';

/** A box in the page's CSS pixels, from the top left corner of the frame's view. */
export interface PageRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** Where a pin is anchored, as a key: its element (a part of one included) and which copy of it. */
const anchorKey = (p: Pick<CommentPin, 'target' | 'occurrence'>) => `${refKey(p.target)}|${p.target.partId ?? ''}#${p.occurrence ?? 0}`;

/**
 * What the page is asked to measure for a pin, among the canvas's tracked marks: a key no other mark's is, and another
 * once the pin moves, so a box the page measured where it was is never taken for where it is.
 */
export const pinKey = (p: Pick<CommentPin, 'id' | 'target' | 'occurrence'>) => `pin:${p.id}:${anchorKey(p)}`;

/** Whether two states of a pin are anchored to the same element. */
export const sameAnchor = (a: Pick<CommentPin, 'target' | 'occurrence'>, b: Pick<CommentPin, 'target' | 'occurrence'>) =>
  anchorKey(a) === anchorKey(b);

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

/**
 * The pins as one pin's editor opens (`opening`, or none) and another's closes (`closing`) as a click outside it would
 * close it. The opening one's editor starts from what it kept (or what it held when last open), so Escape puts back
 * everything changed in it, its crop too.
 */
export function withPinOpened(state: CommentPinsState, closing: string | null, opening: string | null): CommentPinsState {
  let next = closing ? keepPin(state, closing) : state;
  // A sent pin opens read-only: it has no editor to hold a draft.
  const pin = opening ? next.pins.find((p) => p.id === opening && !p.sent) : undefined;
  if (pin) next = withPinDraft(next, pin.id, pin.draft ?? pin.saved);
  return next;
}

/** The pins with one's editor holding `content`: never a sent pin's, which is read-only until it is reopened. */
export const withPinDraft = (state: CommentPinsState, id: string, content: PinContent): CommentPinsState =>
  change(state, id, (p) => (p.sent || (p.draft && same(p.draft, content)) ? p : { ...p, draft: content }));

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

/** The pins with one put back as it was (a pin taken off to be saved as a note that was refused, #5313), in number order. */
export const withPinRestored = (state: CommentPinsState, pin: CommentPin): CommentPinsState =>
  state.pins.some((p) => p.id === pin.id) ? state : { ...state, pins: [...state.pins, pin].sort((a, b) => a.number - b.number) };

/** The pins with one included in the next Send, or left out of it. */
export const withPinIncluded = (state: CommentPinsState, id: string, included: boolean): CommentPinsState =>
  change(state, id, (p) => (p.sent || p.included === included ? p : { ...p, included }));

/** The pins with one's crop replaced (or taken away): in its editor while it is open, else in what was kept. */
export const withPinCrop = (state: CommentPinsState, id: string, crop: ChatScreenshot | null): CommentPinsState =>
  change(state, id, (p) => (p.sent ? p : p.draft ? { ...p, draft: { ...p.draft, crop } } : { ...p, saved: { ...p.saved, crop } }));

/**
 * The pins with one moved onto another element (a drag of its marker): anchored there from now, at the place and width
 * it was dropped at. Its crop showed where it was, so it goes, from what was kept and from its editor alike.
 */
export const withPinMoved = (
  state: CommentPinsState,
  id: string,
  to: Pick<CommentPin, 'target' | 'occurrence' | 'label' | 'offset' | 'point' | 'viewport'>
): CommentPinsState =>
  change(state, id, (pin) => {
    // A sent pin stays where it was sent from until it is reopened.
    if (pin.sent) return pin;
    const { occurrence: _was, ...p } = pin;
    return {
      ...p,
      ...to,
      saved: { ...p.saved, crop: null },
      ...(p.draft ? { draft: { ...p.draft, crop: null } } : {})
    };
  });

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

/** The pins a Send of a page takes: its kept, included pins not sent already. */
export const sendablePins = (state: CommentPinsState, pageId: string | null | undefined): CommentPin[] =>
  pagePins(state, pageId).filter((p) => !p.sent && p.included && everKept(p));

/** What a pin was sent as, to tell whether it changed since: what it kept, where it was, and whether Send takes it. */
const sentKey = (p: CommentPin) =>
  JSON.stringify([p.saved.text, p.saved.assetIds, p.saved.crop?.id ?? null, anchorKey(p), p.offset, p.point, p.viewport, p.included]);

/**
 * The page's pins with what each editor holds kept, as a click outside keeps it: what Send takes, an editor left open
 * when the project last closed (its words came back with it) included.
 */
export function withDraftsKept(state: CommentPinsState, pageId: string | null | undefined): CommentPinsState {
  let next = state;
  for (const p of pagePins(state, pageId)) if (p.draft) next = keepPin(next, p.id);
  return next;
}

/** Whether its open editor holds something it didn't keep. */
const editing = (p: CommentPin) => !!p.draft && !same(p.draft, p.saved);

/**
 * The pins once a Send of `sent` is on its way as request `run`: each stays on the page, read-only, with that request's
 * status (#4548), unless it changed since it was sent, or its editor holds words not kept yet: that one stays a draft.
 */
export function afterSendPins(
  state: CommentPinsState,
  sent: ReadonlyArray<{ id: string; key: string }>,
  run: Pick<PinRun, 'conversationId' | 'runId'>
): CommentPinsState {
  let next = state;
  for (const s of sent)
    next = change(next, s.id, (p) =>
      !p.sent && sentKey(p) === s.key && !editing(p)
        ? { ...withoutDraft(p), sent: { conversationId: run.conversationId, runId: run.runId, status: 'working' } }
        : p
    );
  return next;
}

// ---------------------------------------------------------------------------
// Sent pins (#4548)
// ---------------------------------------------------------------------------

/** A sent pin's status while its request runs: waiting on a question needs the author, anything else is working. */
export const liveStatus = (status: RunStatus): PinStatus => (status === 'awaiting-input' ? 'needs-you' : 'working');

/** How a request ended, by its turn's result: only a cleanly finished one is done. */
export function endedStatus(result: NonNullable<ChatMessage['result']>): PinStatus {
  switch (result.status) {
    case 'completed':
      return result.incomplete || result.needs ? 'unfinished' : 'done';
    case 'partial':
    case 'no-changes':
      return 'unfinished';
    case 'cancelled':
      return 'stopped';
    case 'failed':
    case 'conflicted':
      return 'failed';
    default:
      // A turn's result always says how it ended; one that does not is read as interrupted.
      return 'interrupted';
  }
}

/**
 * The pins with request `runId`'s status: once it has ended, its status no longer moves with the run's live events
 * (an event that arrives late never takes an ended pin back to working).
 */
export const withRunStatus = (state: CommentPinsState, runId: string, status: PinStatus): CommentPinsState => {
  let next = state;
  for (const p of state.pins)
    if (p.sent?.runId === runId && p.sent.status !== status && (pinRunLive(p.sent.status) || !pinRunLive(status)))
      next = change(next, p.id, (x) => ({ ...x, sent: { ...x.sent!, status } }));
  return next;
};

/** The pins with one sent pin made a draft again (Reopen): its words, images and crop kept, and taken by the next Send. */
export const withPinReopened = (state: CommentPinsState, id: string): CommentPinsState =>
  change(state, id, (p) => {
    if (!p.sent) return p;
    const { sent: _sent, ...rest } = p;
    return { ...rest, included: true };
  });

/** The pins without the page's sent pins whose request is done. */
export const withoutDonePins = (state: CommentPinsState, pageId: string | null | undefined): CommentPinsState => {
  let next = state;
  for (const p of pagePins(state, pageId)) if (p.sent?.status === 'done') next = change(next, p.id, () => null);
  return next;
};

/** How many of `pins` are sent and working, need the author (a question, or an end short of done), or are done. */
export function pinTally(pins: readonly CommentPin[]): { working: number; needsYou: number; done: number } {
  const t = { working: 0, needsYou: 0, done: 0 };
  for (const p of pins) {
    if (!p.sent) continue;
    if (p.sent.status === 'working') t.working++;
    else if (p.sent.status === 'done') t.done++;
    else t.needsYou++;
  }
  return t;
}

/**
 * Whether a Send of pins waiting in the chat still says what the canvas does (`st` the project now): each of its pins
 * still there, still taken by Send, on an element the page still has, and not changed since. A batch that no longer
 * does is never sent: the author sends the pins again.
 */
export function pinsStillAsSent(state: CommentPinsState, st: ProjectState, sent: ReadonlyArray<{ id: string; key: string }>): boolean {
  return sent.every((s) => {
    const p = state.pins.find((x) => x.id === s.id);
    return !!p && !p.sent && sentKey(p) === s.key && !editing(p) && refExists(st, p.target);
  });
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

/** A pin's words as a note says them (#5313): each `@` mention as its name, as the pin's editor shows it. */
const mentionsAsNames = (text: string): string => {
  let out = '';
  let at = 0;
  for (const s of mentionSpans(text)) {
    out += `${text.slice(at, s.start)}@${s.mention.label}`;
    at = s.end;
  }
  return out + text.slice(at);
};

/** What a pin saved to Notes & tasks leaves there (#5313): a note on its element, at the width it was dropped at. */
export interface PinNoteDraft {
  text: string;
  pageId: string;
  target: ElementRef;
  viewportWidth?: number;
}

/**
 * The note a pin is saved as (#5313): its words (what its editor holds, as Send takes them) on one line, on its page
 * and element, at its width. A reason instead when it can't be one: a note keeps words alone, up to NOTE_TEXT_MAX
 * characters, so a pin with images, with nothing written, or with more to say is left to change first, never cut.
 */
export function pinNoteDraft(pin: CommentPin): PinNoteDraft | { error: string } {
  if (pin.sent) return { error: 'This pin was sent to the AI. Reopen it to save it as a note.' };
  const content = pinContent(pin);
  if (content.assetIds.length) return { error: 'A note keeps words only. Remove the attached images first.' };
  const words = mentionsAsNames(content.text);
  if (!words.trim()) return { error: 'Write a comment on the pin first.' };
  const text = normalizeNoteText(words);
  if (text === null) {
    const length = [...words.normalize('NFC').replace(/\s+/gu, ' ').trim()].length;
    return length > NOTE_TEXT_MAX
      ? { error: `A note says up to ${NOTE_TEXT_MAX} characters, and this comment has ${length}. Shorten it first.` }
      : { error: 'This comment has characters a note can’t keep. Change it first.' };
  }
  const width = Math.round(pin.viewport);
  return {
    text,
    pageId: pin.pageId,
    target: structuredClone(pin.target),
    ...(width >= MIN_VIEWPORT_WIDTH && width <= MAX_VIEWPORT_WIDTH ? { viewportWidth: width } : {})
  };
}

/**
 * The page's box for the pin's element in the chain the page reported (or the innermost one's), and which copy of its
 * element it is.
 */
function boxFor(
  st: ProjectState,
  target: ElementRef,
  chain: BridgeDesc[],
  rects: ReadonlyArray<PageRect | null>,
  nths: readonly number[]
): { box: PageRect | null; nth: number } {
  const key = `${refKey(target)}|${target.partId ?? ''}`;
  const at = chain.findIndex((d) => {
    const r = refFromDesc(st, d);
    return !!r && `${refKey(r)}|${r.partId ?? ''}` === key;
  });
  const box = (at >= 0 ? rects[at] : null) ?? rects.find(Boolean) ?? null;
  return { box, nth: at >= 0 && rects[at] ? (nths[at] ?? 0) : 0 };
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
  scroll: { x: number; y: number },
  nths: readonly number[] = []
): {
  target: ElementRef;
  occurrence?: number;
  label: string;
  box: PageRect;
  offset: { x: number; y: number };
  point: { x: number; y: number };
} | null {
  const target = selectionFromChain(st, chain, null, true);
  if (!target || target.slot !== undefined) return null;
  if (!(target.owner.kind === 'shell' || (target.owner.kind === 'page' && target.owner.id === pageId))) return null;
  const { box, nth } = boxFor(st, target, chain, rects, nths);
  if (!box || box.width <= 0 || box.height <= 0) return null;
  return {
    target,
    ...(nth > 0 ? { occurrence: nth } : {}),
    label: refLabel(st, target),
    box,
    offset: { x: clamp01((at.x - box.x) / box.width), y: clamp01((at.y - box.y) / box.height) },
    point: { x: Math.round(at.x + scroll.x), y: Math.round(at.y + scroll.y) }
  };
}
