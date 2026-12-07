import type { ProjectState } from '@shared/types';
import { fold } from '@shared/fold';

/** One page as the toolbar switcher and the command menu list it: the title, and the address that tells same-title pages apart. */
export interface PageChoice {
  id: string;
  title: string;
  /** The address the page is published at: `/` for the home page, otherwise its route. */
  address: string;
  home: boolean;
}

/** Every page in site order, with the address it is currently published at. */
export function pageChoices(state: ProjectState): PageChoice[] {
  const homeId = state.site.homePageId;
  return state.site.pageOrder.flatMap((id) => {
    const page = state.pages[id];
    if (!page) return [];
    const home = id === homeId;
    return [{ id, title: page.title, address: home ? '/' : page.route, home }];
  });
}

/** A page switcher's row, in the shape of a menu item (components/ui MenuItem), which this file cannot import. */
export interface PageMenuRow {
  id: string;
  label: string;
  checked: boolean;
  hint: string;
  onSelect: () => void;
}

/**
 * The page rows of a page switcher (the toolbar's Page menu, Layers' switcher): every page in site order, with its
 * address as the hint, as one radio group in which `checked` is chosen (none while a component or layout is open).
 */
export function pageMenuItems(state: ProjectState, checked: string | null, open: (pageId: string) => void): PageMenuRow[] {
  return pageChoices(state).map((p) => ({
    id: p.id,
    label: p.title,
    checked: p.id === checked,
    hint: p.home ? 'Home page · /' : p.address,
    onSelect: () => open(p.id)
  }));
}

/** Whether every word of the query is in the text, in any order, case or accents ("zurich" finds Zürich, as the sidebar lists find it); an empty query matches everything. */
export function matchesWords(query: string, text: string): boolean {
  const hay = fold(text);
  const words = fold(query.trim()).split(/\s+/).filter(Boolean);
  // A search of accents alone (a pasted combining mark) matches nothing, not everything.
  return words.length ? words.every((w) => hay.includes(w)) : !query.trim();
}

/** Whether `a` and `b` differ by at most one letter wrong, missing or extra, or two neighbouring letters swapped. */
function withinOneEdit(a: string, b: string): boolean {
  if (a === b) return true;
  const la = a.length;
  const lb = b.length;
  if (Math.abs(la - lb) > 1) return false;
  let i = 0;
  while (i < la && i < lb && a[i] === b[i]) i++;
  if (la === lb) {
    if (a.slice(i + 1) === b.slice(i + 1)) return true;
    return a[i] === b[i + 1] && a[i + 1] === b[i] && a.slice(i + 2) === b.slice(i + 2);
  }
  return la > lb ? a.slice(i + 1) === b.slice(i) : a.slice(i) === b.slice(i + 1);
}

/** A word this short must match exactly: one slip would pull in unrelated rows ("faq", "hr"). */
export const NEAR_MIN_LENGTH = 4;
const NEAR_PREFIX_MIN_LENGTH = 6;

/**
 * Whether every word of the query is in the text, as `matchesWords` finds it, or is a near miss of one of its words (or of
 * the start of one, as the word is typed): one letter wrong, missing or extra, or two neighbouring letters swapped
 * ("stlyes" for Site styles). Words under four letters match only exactly. A query that matches exactly is a match here too;
 * callers keep the exact ones first.
 */
export function matchesNear(query: string, text: string): boolean {
  const hay = fold(text);
  const words = fold(query.trim()).split(/\s+/).filter(Boolean);
  if (!words.length) return !query.trim();
  const tokens = hay.split(/[^\p{L}\p{N}]+/u).filter(Boolean);
  const nearToken = (w: string) =>
    w.length >= NEAR_MIN_LENGTH &&
    tokens.some(
      (t) =>
        withinOneEdit(w, t) ||
        // The start of a longer word, as it is typed ("seting" for settings); only for a word long enough that a start is not another word's ("hide" is not the "side" of sidebar).
        (w.length >= NEAR_PREFIX_MIN_LENGTH && (withinOneEdit(w, t.slice(0, w.length)) || withinOneEdit(w, t.slice(0, w.length + 1))))
    );
  // A word with punctuation in it ("/contcat/", "robtos.txt") is found part by part, as the text is split.
  return words.every(
    (w) =>
      hay.includes(w) ||
      w
        .split(/[^\p{L}\p{N}]+/u)
        .filter(Boolean)
        .every((part) => hay.includes(part) || nearToken(part))
  );
}

/** The text a command is searched by: its label, then its detail (a page's address) when it has one. */
export const commandText = (label: string, detail?: string): string => (detail ? `${label} ${detail}` : label);

/** An address as typed or listed, compared: folded (only lower-cased when `literal`), and without a closing slash, so "/departments/transport" is the page at /departments/transport/. */
const addressKey = (s: string, literal = false): string => {
  const f = literal ? s.trim().normalize('NFC').toLowerCase() : fold(s.trim());
  return f.length > 1 ? f.replace(/\/+$/, '') || '/' : f;
};

/**
 * Whether a page's address is the query, in any case and with or without its closing slash; in any accents too unless
 * `literal`, which tells /が/ from /か/ when both are pages.
 */
export function isAddress(address: string | undefined, query: string, literal = false): boolean {
  const q = addressKey(query, literal);
  return !!q && address !== undefined && addressKey(address, literal) === q;
}

/** Puts the entries whose detail is exactly the query first (stable otherwise), so a page typed by its full address survives a result cap. */
export function exactDetailFirst<T extends { detail?: string }>(entries: T[], query: string): T[] {
  if (!query.trim()) return entries;
  const exact = (e: T) => isAddress(e.detail, query);
  return [...entries.filter(exact), ...entries.filter((e) => !exact(e))];
}
