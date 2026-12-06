/**
 * What the AI assistant learns of a public website's design when it inspects it (#3273): the colours, fonts, type
 * scale and surfaces the page computes once it has loaded and been scrolled through, read by main/website-inspection
 * and handed to the AI by its inspect_website tool, beside a small picture of the page when the model can see one.
 */

/** A colour as #rrggbb, and what the page uses it for. */
export interface DesignColor {
  color: string;
  roles: string[];
}

/** How a kind of text is set: its first family and whole stack, size in CSS pixels, weight, line height and colour. */
export interface DesignText {
  family: string;
  stack: string;
  size: number;
  weight: number;
  lineHeight: string;
  color: string;
  letterSpacing?: string;
  transform?: string;
  /** How many there are on the page (headings). */
  count?: number;
  /** The first one's words, cut short. */
  sample?: string;
}

/**
 * A band of the page: its header, hero, a section or its footer, from the top down, with where it sits, what it is
 * painted with (a colour, a gradient's colours, a picture, an overlay over it) and the colour of the text on it.
 */
export interface DesignSurface {
  role: 'header' | 'hero' | 'section' | 'footer';
  top: number;
  height: number;
  background: string;
  dark: boolean;
  gradient?: { kind: string; colors: string[] };
  image?: boolean;
  overlay?: string;
  text?: string;
  heading?: string;
  /** The header stays on screen while the page scrolls (fixed or sticky). */
  pinned?: boolean;
  /** The header paints nothing of its own: what is under it shows through. */
  transparent?: boolean;
}

export interface DesignButton {
  background: string;
  text: string;
  radius: string;
  border?: string;
  sample?: string;
}

export interface WebsiteDesign {
  title: string;
  lang?: string;
  /** The page's width and full height in CSS pixels, and how far down it was scrolled through. */
  page: { width: number; height: number; revealed: number };
  colors: { background: string; text: string; primary: string | null; accent: string | null; links: string | null; palette: DesignColor[] };
  fonts: { loaded: string[]; body: string; headings: string };
  type: { body: DesignText | null; headings: Partial<Record<'h1' | 'h2' | 'h3' | 'h4' | 'h5' | 'h6', DesignText>> };
  surfaces: DesignSurface[];
  buttons: DesignButton[];
}

/** The most characters any one text of a design keeps, and items any one list keeps. */
const MAX_TEXT = 200;
const MAX_ITEMS = 16;

/** A value from the page as a design may hold it: strings cut short, lists and nesting bounded, numbers finite. */
function bounded(v: unknown, depth: number): unknown {
  if (typeof v === 'string') return v.length > MAX_TEXT ? `${v.slice(0, MAX_TEXT)}…` : v;
  if (typeof v === 'number') {
    const r = Math.round(v * 100) / 100;
    return Number.isFinite(r) ? r : 0;
  }
  if (typeof v === 'boolean' || v === null) return v;
  if (depth <= 0 || typeof v !== 'object') return undefined;
  if (Array.isArray(v)) return v.slice(0, MAX_ITEMS).map((x) => bounded(x, depth - 1));
  const out: Record<string, unknown> = {};
  for (const k of Object.keys(v as Record<string, unknown>).slice(0, 24)) {
    // A key that would change what the object is, never a field of a design.
    if (k === '__proto__' || k === 'constructor' || k === 'prototype' || k.length > 40) continue;
    const b = bounded((v as Record<string, unknown>)[k], depth - 1);
    if (b !== undefined) out[k] = b;
  }
  return out;
}

const HEX = /^#[0-9a-f]{6}$/;
const isColor = (v: unknown): v is string => typeof v === 'string' && HEX.test(v);

/** What the page's design script returned, as a design, or null when it is not one: every text and list bounded. */
export function readWebsiteDesign(raw: unknown): WebsiteDesign | null {
  const d = bounded(raw, 6) as Partial<WebsiteDesign> | undefined;
  if (!d || typeof d !== 'object' || typeof d.title !== 'string') return null;
  const c = d.colors;
  if (!c || !isColor(c.background) || !isColor(c.text) || !Array.isArray(c.palette)) return null;
  if (
    !d.page ||
    typeof d.page.height !== 'number' ||
    !d.fonts ||
    !Array.isArray(d.fonts.loaded) ||
    !d.type ||
    !Array.isArray(d.surfaces) ||
    !Array.isArray(d.buttons)
  )
    return null;
  return d as WebsiteDesign;
}

/** A small JPEG of the page from the top, as base64, its size, and how far down the page it shows in CSS pixels. */
export interface WebsitePicture {
  mediaType: 'image/jpeg';
  data: string;
  width: number;
  height: number;
  bytes: number;
  shows: number;
}

/** Why a page could not be inspected: refused (a private address), not found, an error status, no web page, too slow, stopped, or anything else. */
export type WebsiteInspectionFailure = 'blocked' | 'unreachable' | 'status' | 'not-html' | 'timeout' | 'stopped' | 'failed';

/** A page as it was inspected (its address once redirects were followed, its design, picture and notes), or why it could not be. */
export type WebsitePageResult =
  | { ok: true; url: string; status: number; design: WebsiteDesign; picture: WebsitePicture | null; notes: string[] }
  | { ok: false; reason: WebsiteInspectionFailure; message: string; url?: string };
