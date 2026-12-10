/**
 * Design directions (#5179): when the author asks the assistant for distinct looks to try ("three visual directions for
 * this architecture studio"), its reply can carry two or three cards, each a direction the author can branch into a
 * variation of its own (Branch variation) or try beside the others (Compare all directions). The AI proposes them
 * through propose_design_directions; the reply keeps them in its result (`directions`), so they come back with the
 * conversation and with every fork of it. Read back through `storedDirections`, which keeps only cards it can show.
 */
import type { DesignDirection, DesignSwatch } from './api';
import { newId } from './ids';

/** How many directions a reply proposes: two or three, as Try variations tries. */
export const MIN_DIRECTIONS = 2;
export const MAX_DIRECTIONS = 3;
/** How many colours a direction's palette shows. */
export const MIN_SWATCHES = 2;
export const MAX_SWATCHES = 6;
/** The longest each part of a card is, in characters: short enough to read in the chat's narrowest column. */
export const DIRECTION_LIMITS = {
  title: 48,
  rationale: 360,
  font: 48,
  emphasis: 220,
  swatchName: 32
} as const;

/** A card's ID: made by the assistant's tool, kept in its reply and in the lineage of each branch made from it. */
export const DIRECTION_ID = /^dd_[A-Za-z0-9_-]{4,32}$/;
/** A palette colour as cards keep it: six hex digits, lowercase. */
const HEX = /^#[0-9a-f]{6}$/;

const oneLine = (raw: unknown, max: number): string | null => {
  if (typeof raw !== 'string') return null;
  const t = raw.normalize('NFC').replace(/\s+/g, ' ').trim();
  return t && Array.from(t).length <= max ? t : null;
};

/** A palette colour as cards keep it (`#3a5f7d`), or null when `raw` is not six hex digits after a `#`. */
export function swatchColor(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const c = raw.trim().toLowerCase();
  return HEX.test(c) ? c : null;
}

function readSwatch(raw: unknown): DesignSwatch | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const s = raw as Record<string, unknown>;
  const color = swatchColor(s.color);
  if (!color) return null;
  const name = oneLine(s.name, DIRECTION_LIMITS.swatchName);
  return name ? { color, name } : { color };
}

/** One stored card as it can be shown, or null when any part it needs is missing or not what a card holds. */
export function readDirection(raw: unknown): DesignDirection | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const d = raw as Record<string, unknown>;
  if (typeof d.id !== 'string' || !DIRECTION_ID.test(d.id)) return null;
  const title = oneLine(d.title, DIRECTION_LIMITS.title);
  const rationale = oneLine(d.rationale, DIRECTION_LIMITS.rationale);
  const headingFont = oneLine(d.headingFont, DIRECTION_LIMITS.font);
  const bodyFont = oneLine(d.bodyFont, DIRECTION_LIMITS.font);
  const emphasis = oneLine(d.emphasis, DIRECTION_LIMITS.emphasis);
  if (!title || !rationale || !headingFont || !bodyFont || !emphasis || !Array.isArray(d.palette)) return null;
  const palette = d.palette.flatMap((s) => readSwatch(s) ?? []).slice(0, MAX_SWATCHES);
  if (palette.length < MIN_SWATCHES) return null;
  return { id: d.id, title, rationale, palette, headingFont, bodyFont, emphasis };
}

/**
 * A reply's design directions as the chat shows them (#5179): each card it can show, in order, the first of any two
 * with the same ID or name, and never more than MAX_DIRECTIONS. Anything else in a stored conversation (a damaged card,
 * an older shape) shows nothing: an ordinary reply has none.
 */
export function storedDirections(list: unknown): DesignDirection[] {
  if (!Array.isArray(list)) return [];
  const out: DesignDirection[] = [];
  const ids = new Set<string>();
  const titles = new Set<string>();
  for (const raw of list) {
    const d = readDirection(raw);
    if (!d || ids.has(d.id) || titles.has(d.title.toLowerCase())) continue;
    ids.add(d.id);
    titles.add(d.title.toLowerCase());
    out.push(d);
    if (out.length === MAX_DIRECTIONS) break;
  }
  return out;
}

/** A palette colour's name for a reader who can't see it: the name the AI gave it, then its hex value. */
export const swatchLabel = (s: DesignSwatch): string => (s.name ? `${s.name}, ${s.color}` : s.color);

/** A direction as the AI proposes it (propose_design_directions), before it is a card. */
export interface ProposedDirection {
  title: string;
  rationale: string;
  palette: Array<{ color: string; name?: string }>;
  headingFont: string;
  bodyFont: string;
  emphasis: string;
}

/**
 * The cards the AI's proposed directions make (#5179), each given its own ID, or what is wrong with them for the AI to
 * correct: two or three, each named differently, every part within its length and every colour six hex digits.
 */
export function makeDirections(raw: readonly ProposedDirection[]): { list: DesignDirection[] } | { error: string } {
  if (raw.length < MIN_DIRECTIONS || raw.length > MAX_DIRECTIONS)
    return { error: `Propose ${MIN_DIRECTIONS} or ${MAX_DIRECTIONS} directions, each clearly different from the others.` };
  const list: DesignDirection[] = [];
  const titles = new Set<string>();
  for (const [i, p] of raw.entries()) {
    const d = readDirection({ ...p, id: newId('dd', 10) });
    const which = `Direction ${i + 1}`;
    if (!d || d.palette.length !== p.palette.length)
      return {
        error: `${which} could not be read: give it a title (up to ${DIRECTION_LIMITS.title} characters), a rationale, ${MIN_SWATCHES} to ${MAX_SWATCHES} colours as six-digit hex values like #1f3a5c, a heading font, a body font and its layout emphasis, each on one line.`
      };
    if (titles.has(d.title.toLowerCase())) return { error: `${which} has the same title as another. Give each direction its own name.` };
    titles.add(d.title.toLowerCase());
    list.push(d);
  }
  return { list };
}
