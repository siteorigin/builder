import type { ProjectState } from '@shared/types';
import { fold } from './fold';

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
 * The page rows of a page switcher (the toolbar's project menu, Layers' switcher): every page in site order, with its
 * address as the hint, as one radio group in which `checked` is chosen (none while a component or layout is open).
 */
export function pageMenuItems(state: ProjectState, checked: string | null, open: (pageId: string) => void): PageMenuRow[] {
  return pageChoices(state).map((p) => ({ id: p.id, label: p.title, checked: p.id === checked, hint: p.home ? 'Home page · /' : p.address, onSelect: () => open(p.id) }));
}

/** Whether every word of the query is in the text, in any order, case or accents ("zurich" finds Zürich, as the sidebar lists find it); an empty query matches everything. */
export function matchesWords(query: string, text: string): boolean {
  const hay = fold(text);
  return fold(query.trim())
    .split(/\s+/)
    .filter(Boolean)
    .every((w) => hay.includes(w));
}

/** The text a command is searched by: its label, then its detail (a page's address) when it has one. */
export const commandText = (label: string, detail?: string): string => (detail ? `${label} ${detail}` : label);

/** An address as typed or listed, compared: folded, and without a closing slash, so "/departments/transport" is the page at /departments/transport/. */
const addressKey = (s: string): string => {
  const f = fold(s.trim());
  return f.length > 1 ? f.replace(/\/+$/, '') || '/' : f;
};

/** Whether a page's address is the query, in any case or accents and with or without its closing slash. */
export function isAddress(address: string | undefined, query: string): boolean {
  const q = addressKey(query);
  return !!q && address !== undefined && addressKey(address) === q;
}

/** Puts the entries whose detail is exactly the query first (stable otherwise), so a page typed by its full address survives a result cap. */
export function exactDetailFirst<T extends { detail?: string }>(entries: T[], query: string): T[] {
  if (!query.trim()) return entries;
  const exact = (e: T) => isAddress(e.detail, query);
  return [...entries.filter(exact), ...entries.filter((e) => !exact(e))];
}
