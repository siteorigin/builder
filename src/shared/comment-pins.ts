/**
 * Comment pins on the canvas (#4547): in Comment pin mode the author clicks elements of the page to drop numbered pins,
 * each anchored to the element it was dropped on at the width the canvas showed, with a crop of the canvas around it
 * (a canvas screenshot, kept privately with the project's conversations as #4538's are) and a comment. Unsent pins are
 * kept in the project's workspace state, so they come back after a reload; Send hands the included pins of the page to
 * the AI as one message, whose context carries each pin's element, width, place and crop.
 */
import type { ElementRef } from './types';
import { readScreenshot, type ChatScreenshot } from './chat-screenshots';
import { scopeForWidth } from './styles';
import { SCOPE_LABELS } from './responsive-scopes';

/** The site's breakpoint at the width a pin was dropped at. */
export type PinBreakpoint = ReturnType<typeof scopeForWidth>;

/** A point: in a pin's `offset`, shares (0 to 1) of its element's box; in its `point`, the page's CSS pixels. */
export interface PinPoint {
  x: number;
  y: number;
}

/** What a pin says: its words (with `@` mention tokens), the library images attached to it, and its crop. */
export interface PinContent {
  text: string;
  assetIds: string[];
  crop: ChatScreenshot | null;
}

/** A pin not yet sent, as the workspace state keeps it. */
export interface CommentPin {
  /** `pin_` and eight letters or digits. */
  id: string;
  /** Shown on its marker and in the message: kept through a move and a send. */
  number: number;
  /** The page it was dropped on. */
  pageId: string;
  /** The element it is anchored to, as the editor names it (its owner is the page, or the shared header or footer). */
  target: ElementRef;
  /**
   * Which copy of `target` it is on, in the page's order, when the page shows the element more than once with nothing
   * in the model to tell the copies apart (a part a code component repeats, such as a header's links): absent for the
   * first.
   */
  occurrence?: number;
  /** The element's name when it was dropped, for the message and the marker's label. */
  label: string;
  /** Where on the element it was dropped, as shares of the element's box, so it follows the element. */
  offset: PinPoint;
  /** Where it was dropped, in the page's CSS pixels from its top left corner (its scroll included). */
  point: PinPoint;
  /** The canvas's width when it was dropped, in CSS pixels: the pin shows at the breakpoint of that width. */
  viewport: number;
  /** Whether Send takes it: an excluded pin stays on the page for later. */
  included: boolean;
  /** When it was dropped (ISO 8601). */
  createdAt: string;
  /** What the author last kept (by clicking outside its editor or Done). Empty for a pin never kept. */
  saved: PinContent;
  /** What its open editor holds that is not kept yet, kept across a reload; Escape puts `saved` back. */
  draft?: PinContent;
  /**
   * The AI request it went with, once sent (#4548): the pin stays on the canvas with that request's status, read-only,
   * until it is cleared or reopened as a draft.
   */
  sent?: PinRun;
}

/**
 * Where a sent pin's request stands: `working` while it runs, `needs-you` while it waits on a question, then how it
 * ended: `done` (finished cleanly), `unfinished` (partial, nothing made, or waiting on a setting), `stopped`, `failed`,
 * or `interrupted` (it ended with no result, as when the app closed mid-run).
 */
export type PinStatus = 'working' | 'needs-you' | 'done' | 'unfinished' | 'stopped' | 'failed' | 'interrupted';

export const PIN_STATUSES: readonly PinStatus[] = ['working', 'needs-you', 'done', 'unfinished', 'stopped', 'failed', 'interrupted'];

/** A sent pin's request: the conversation it was sent in, its run, and where it stands. */
export interface PinRun {
  conversationId: string;
  runId: string;
  status: PinStatus;
}

/** Whether a sent pin's request is still going: its status can still change by itself. */
export const pinRunLive = (status: PinStatus): boolean => status === 'working' || status === 'needs-you';

/** The project's unsent pins, in the order dropped, and the number the next one takes. */
export interface CommentPinsState {
  next: number;
  pins: CommentPin[];
}

export const NO_COMMENT_PINS: CommentPinsState = { next: 1, pins: [] };

/** The most pins one Send takes, each with its crop: more than a message's own four screenshots, as each pin brings one. */
export const MAX_PIN_BATCH = 8;
/** The most unsent pins a project keeps. */
export const MAX_COMMENT_PINS = 100;
/** The most pins a page shows at one width: each is an element the page measures as it changes. */
export const MAX_SHOWN_PINS = 30;
/** The longest comment a pin keeps, in characters. */
export const MAX_PIN_TEXT = 4000;
/** The most library images one pin attaches. */
export const MAX_PIN_IMAGES = 4;

const PIN_ID = /^pin_[a-z0-9]{8}$/;
export const isPinId = (v: unknown): v is string => typeof v === 'string' && PIN_ID.test(v);

/** Whether `c` says anything: words, or an image attached. A crop alone is not a comment. */
export const hasComment = (c: PinContent | null | undefined): boolean => !!c && (!!c.text.trim() || c.assetIds.length > 0);

/** What a pin says now: its editor's, while it holds edits, else what was kept. */
export const pinContent = (p: CommentPin): PinContent => p.draft ?? p.saved;

/** The breakpoint a pin shows at. */
export const pinBreakpoint = (p: Pick<CommentPin, 'viewport'>): PinBreakpoint => scopeForWidth(p.viewport);

export const emptyContent = (): PinContent => ({ text: '', assetIds: [], crop: null });

// ---------------------------------------------------------------------------
// Reading what was saved
// ---------------------------------------------------------------------------

const isId = (v: unknown): v is string => typeof v === 'string' && v.length > 0 && v.length <= 200;
const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const share = (v: unknown): v is number => finite(v) && v >= 0 && v <= 1;

/** An element a pin is anchored to, read from a saved or sent pin: on a page, or in the shared header or footer. */
export function readPinTarget(v: unknown): ElementRef | null {
  if (!v || typeof v !== 'object') return null;
  const r = v as Record<string, unknown>;
  const owner = r.owner as Record<string, unknown> | null | undefined;
  if (!owner || typeof owner !== 'object' || (owner.kind !== 'page' && owner.kind !== 'shell') || !isId(owner.id)) return null;
  if (!Array.isArray(r.instancePath) || r.instancePath.length > 20 || !r.instancePath.every(isId) || !isId(r.nodeId)) return null;
  if (r.partId !== undefined && !isId(r.partId)) return null;
  if (r.slot !== undefined) return null;
  if (r.itemPath !== undefined && (!Array.isArray(r.itemPath) || r.itemPath.length > 20 || !r.itemPath.every(isId))) return null;
  return {
    owner: { kind: owner.kind, id: owner.id },
    instancePath: [...(r.instancePath as string[])],
    nodeId: r.nodeId,
    ...(r.partId ? { partId: r.partId as string } : {}),
    ...(Array.isArray(r.itemPath) && r.itemPath.length ? { itemPath: [...(r.itemPath as string[])] } : {})
  };
}

const readPoint = (v: unknown, each: (n: unknown) => n is number): PinPoint | null => {
  const p = v as Partial<PinPoint> | null;
  return p && typeof p === 'object' && each(p.x) && each(p.y) ? { x: p.x, y: p.y } : null;
};

function readContent(v: unknown): PinContent | null {
  const c = v as Partial<PinContent> | null;
  if (!c || typeof c !== 'object' || typeof c.text !== 'string') return null;
  const assetIds = Array.isArray(c.assetIds) ? [...new Set(c.assetIds.filter(isId))].slice(0, MAX_PIN_IMAGES) : [];
  return { text: c.text.slice(0, MAX_PIN_TEXT), assetIds, crop: c.crop ? readScreenshot(c.crop) : null };
}

/** One pin read back from the workspace file, or null when it is not one the editor kept. */
export function readCommentPin(v: unknown): CommentPin | null {
  const p = v as Partial<CommentPin> | null;
  if (!p || typeof p !== 'object' || !isPinId(p.id) || !Number.isInteger(p.number) || p.number! < 1 || !isId(p.pageId)) return null;
  const target = readPinTarget(p.target);
  const offset = readPoint(p.offset, share);
  const point = readPoint(p.point, finite);
  const saved = readContent(p.saved);
  if (!target || !offset || !point || !saved || !finite(p.viewport) || p.viewport <= 0) return null;
  const draft = p.draft === undefined ? null : readContent(p.draft);
  const sent = readPinRun(p.sent);
  return {
    id: p.id,
    number: p.number!,
    pageId: p.pageId,
    target,
    ...(Number.isInteger(p.occurrence) && p.occurrence! > 0 && p.occurrence! < 10000 ? { occurrence: p.occurrence } : {}),
    label: typeof p.label === 'string' && p.label.trim() ? p.label.slice(0, 200) : 'Element',
    offset,
    point,
    viewport: p.viewport,
    included: p.included !== false,
    createdAt: typeof p.createdAt === 'string' ? p.createdAt : '',
    saved,
    // A sent pin is read-only: it holds no editor's draft.
    ...(sent ? { sent } : draft ? { draft } : {})
  };
}

/** A sent pin's request read back from the workspace file, or null when it is not one the editor kept. */
export function readPinRun(v: unknown): PinRun | null {
  const r = v as Partial<PinRun> | null;
  if (!r || typeof r !== 'object' || !isId(r.conversationId) || !isId(r.runId)) return null;
  if (!PIN_STATUSES.includes(r.status as PinStatus)) return null;
  return { conversationId: r.conversationId, runId: r.runId, status: r.status as PinStatus };
}

/** The pins read from a workspace file: each well formed one once, by ID and number, at most MAX_COMMENT_PINS. */
export function cleanCommentPins(raw: unknown): CommentPinsState {
  const r = raw as Partial<CommentPinsState> | null;
  if (!r || typeof r !== 'object' || !Array.isArray(r.pins)) return NO_COMMENT_PINS;
  const pins: CommentPin[] = [];
  const ids = new Set<string>();
  const numbers = new Set<number>();
  for (const v of r.pins) {
    const p = readCommentPin(v);
    if (!p || ids.has(p.id) || numbers.has(p.number)) continue;
    ids.add(p.id);
    numbers.add(p.number);
    pins.push(p);
    if (pins.length >= MAX_COMMENT_PINS) break;
  }
  const highest = pins.reduce((n, p) => Math.max(n, p.number), 0);
  const next = Number.isInteger(r.next) && r.next! > highest ? r.next! : highest + 1;
  return pins.length ? { next, pins } : NO_COMMENT_PINS;
}

/**
 * Every screenshot ID a saved pin list names, its kept crop and its editor's, as the chat folder's sweep reads them:
 * read loosely, so a pin that no longer reads in full still keeps its pictures.
 */
export function pinScreenshotIds(raw: unknown): string[] {
  const r = raw as { pins?: unknown } | null;
  if (!r || typeof r !== 'object' || !Array.isArray(r.pins)) return [];
  const out: string[] = [];
  for (const p of r.pins as Array<{ saved?: { crop?: { id?: unknown } }; draft?: { crop?: { id?: unknown } } } | null>) {
    for (const c of [p?.saved?.crop, p?.draft?.crop]) if (typeof c?.id === 'string') out.push(c.id);
  }
  return out;
}

// ---------------------------------------------------------------------------
// What a Send carries
// ---------------------------------------------------------------------------

/** A pin as a sent message's context carries it: what it was anchored to, where, and what it said. */
export interface SentCommentPin {
  id: string;
  number: number;
  target: ElementRef;
  label: string;
  /** The canvas's width when it was dropped, and the breakpoint at that width. */
  viewport: number;
  breakpoint: PinBreakpoint;
  point: PinPoint;
  offset: PinPoint;
  /** Its words, as the message's text has them too. */
  text: string;
  /** The library images attached to it, by asset ID: each also one of the message's `assetIds`. */
  assetIds?: string[];
  /** Its crop, by screenshot ID: one of the message's `screenshots`. */
  screenshotId?: string;
}

/** A sent pin read back from a request's context, or null when it is not one the editor made. */
export function readSentPin(v: unknown): SentCommentPin | null {
  const p = v as Partial<SentCommentPin> | null;
  if (!p || typeof p !== 'object' || !isPinId(p.id) || !Number.isInteger(p.number) || p.number! < 1) return null;
  const target = readPinTarget(p.target);
  const point = readPoint(p.point, finite);
  const offset = readPoint(p.offset, share);
  if (!target || !point || !offset || !finite(p.viewport) || p.viewport <= 0 || typeof p.text !== 'string') return null;
  if (p.assetIds !== undefined && (!Array.isArray(p.assetIds) || !p.assetIds.every(isId))) return null;
  if (p.screenshotId !== undefined && typeof p.screenshotId !== 'string') return null;
  return {
    id: p.id,
    number: p.number!,
    target,
    label: typeof p.label === 'string' && p.label.trim() ? p.label.slice(0, 200) : 'Element',
    viewport: p.viewport,
    breakpoint: scopeForWidth(p.viewport),
    point,
    offset,
    text: p.text.slice(0, MAX_PIN_TEXT),
    ...(p.assetIds?.length ? { assetIds: [...new Set(p.assetIds)] } : {}),
    ...(p.screenshotId ? { screenshotId: p.screenshotId } : {})
  };
}

/**
 * A request's pins, each once by ID and number, in number order: null when there are none or any can't be read (the
 * request is then refused, never sent with some of its pins left out), or there are more than MAX_PIN_BATCH.
 */
export function readSentPins(raw: unknown): SentCommentPin[] | null {
  if (!Array.isArray(raw) || !raw.length || raw.length > MAX_PIN_BATCH) return null;
  const out: SentCommentPin[] = [];
  for (const v of raw) {
    const p = readSentPin(v);
    if (!p || out.some((o) => o.id === p.id || o.number === p.number)) return null;
    out.push(p);
  }
  return out.sort((a, b) => a.number - b.number);
}

const BREAKPOINT: Readonly<Record<PinBreakpoint, string>> = SCOPE_LABELS;

/** Where a pin shows, for the author: "Desktop (1280 px)". */
export const pinWidthLabel = (viewport: number): string => `${BREAKPOINT[scopeForWidth(viewport)]} (${Math.round(viewport)} px)`;

/** The message a Send writes: each pin's number, element and words, in number order, a paragraph each. */
export function pinBatchText(pins: readonly Pick<SentCommentPin, 'number' | 'label' | 'text' | 'assetIds'>[]): string {
  return pins
    .map((p) => {
      const words = p.text.trim() || (p.assetIds?.length ? 'See the attached image.' : '');
      return `Pin ${p.number} (${p.label.replace(/\s+/g, ' ').trim() || 'Element'}): ${words}`;
    })
    .join('\n\n');
}

/**
 * What the model is told of a pin, beside the message that names it by number: the element it was dropped on (by its
 * IDs), at what width and breakpoint, where on the page and on the element, its images, and its crop's picture:
 * `picture` is the number of the image it is sent as, "earlier" when it went with an earlier request, "missing" when
 * its file could not be read, or null when it has no crop.
 */
export function pinFacts(p: SentCommentPin, picture: number | 'earlier' | 'missing' | null): string {
  const q = (v: string) => JSON.stringify(v);
  const t = p.target;
  const where =
    `node ${q(t.nodeId)} of ${t.owner.kind === 'shell' ? 'the shared header or footer' : 'page'} ${q(t.owner.id)}` +
    (t.instancePath.length ? `, inside placement ${t.instancePath.map(q).join(' > ')}` : '') +
    (t.partId ? `, part ${q(t.partId)}` : '') +
    (t.itemPath?.length ? `, list item ${t.itemPath.map(q).join(' > ')}` : '');
  const pct = (n: number) => `${Math.round(n * 100)}%`;
  const images = p.assetIds?.length
    ? ` It attaches the library ${p.assetIds.length === 1 ? 'image' : 'images'} ${p.assetIds.map(q).join(', ')}.`
    : '';
  const crop =
    picture === null
      ? ' It has no crop.'
      : typeof picture === 'number'
        ? ` Its crop is shown as image ${picture}.`
        : picture === 'earlier'
          ? ' Its crop went with that request only.'
          : ' Its crop could not be read, so it is not shown.';
  return (
    `Pin ${p.number} is on ${q(p.label)} (${where}), dropped at ${Math.round(p.viewport)} px wide (the ${p.breakpoint} breakpoint), ` +
    `at x ${Math.round(p.point.x)}, y ${Math.round(p.point.y)} of the page (${pct(p.offset.x)} across and ${pct(p.offset.y)} down the element).` +
    images +
    crop
  );
}
