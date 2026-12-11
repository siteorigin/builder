import type { ProjectState } from './types';
import { sha256Hex } from './sha256';

// The parts of a site its kit made, as marks to tell one nobody has changed since by (#5507): what Personalize with AI
// may rewrite for the author's own business. Kept in shared, as the editor checks them where it writes a draft.

/** JSON with object keys in order and absent values left out, as a page is saved and read back. */
export const canonicalJson = (v: unknown): string =>
  JSON.stringify(v, (_k, x) =>
    x && typeof x === 'object' && !Array.isArray(x)
      ? Object.fromEntries(Object.entries(x).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
      : x
  ) ?? 'null';

/**
 * A part of the site its kit made (#5507): a section of a page (Home's too), a page's title with its search settings,
 * or the shared header or footer.
 */
export type StarterPart =
  { kind: 'section'; pageId: string; nodeId: string } | { kind: 'seo'; pageId: string } | { kind: 'shell'; part: 'header' | 'footer' };

/** The key a part's mark is kept under (ProjectManifest.starterParts). */
export const starterPartKey = (p: StarterPart): string =>
  p.kind === 'section' ? `section:${p.pageId}:${p.nodeId}` : p.kind === 'seo' ? `seo:${p.pageId}` : `shell:${p.part}`;

type Tree = { rootIds: string[]; nodes: Record<string, unknown> };

/** A node and every node under it (its children, its slots' content), in order: a section as a whole. */
function subtree(tree: Tree, rootId: string): unknown[] {
  const out: unknown[] = [];
  const seen = new Set<string>();
  const walk = (id: string) => {
    if (seen.has(id) || !Object.hasOwn(tree.nodes, id)) return;
    seen.add(id);
    const n = tree.nodes[id] as { kind?: string; children?: unknown; slots?: unknown };
    out.push(n);
    if (Array.isArray(n.children)) for (const c of n.children) if (typeof c === 'string') walk(c);
    if (n.kind === 'instance' && n.slots && typeof n.slots === 'object')
      for (const ids of Object.values(n.slots)) if (Array.isArray(ids)) for (const c of ids) if (typeof c === 'string') walk(c);
  };
  walk(rootId);
  return out;
}

/** What a part is now, as a mark; null when the site no longer has it. */
export function starterPartMark(state: ProjectState, p: StarterPart): string | null {
  let value: unknown;
  if (p.kind === 'shell') {
    const tree = state.site.shell?.[p.part];
    if (!tree || !Array.isArray(tree.rootIds)) return null;
    value = { rootIds: tree.rootIds, nodes: tree.rootIds.map((id) => subtree(tree, id)) };
  } else {
    const page = Object.hasOwn(state.pages, p.pageId) ? state.pages[p.pageId] : undefined;
    if (!page) return null;
    if (p.kind === 'seo') value = { title: page.title, seo: page.seo ?? {} };
    else {
      if (!page.rootIds.includes(p.nodeId) || !Object.hasOwn(page.nodes, p.nodeId)) return null;
      value = subtree(page, p.nodeId);
    }
  }
  return `sha256:${sha256Hex(canonicalJson(value))}`;
}

/** Every part a site has now, as starterPartMarks keeps them: each page's sections and search settings, then the header and footer. */
export function starterPartsOf(state: ProjectState): StarterPart[] {
  const out: StarterPart[] = [];
  for (const pageId of state.site.pageOrder) {
    const page = Object.hasOwn(state.pages, pageId) ? state.pages[pageId] : undefined;
    if (!page) continue;
    for (const nodeId of page.rootIds) out.push({ kind: 'section', pageId, nodeId });
    out.push({ kind: 'seo', pageId });
  }
  out.push({ kind: 'shell', part: 'header' }, { kind: 'shell', part: 'footer' });
  return out;
}

/** The marks of every part of a site as its kit made it (ProjectManifest.starterParts). */
export function starterPartMarks(state: ProjectState): Record<string, string> {
  const out: Record<string, string> = {};
  for (const p of starterPartsOf(state)) {
    const mark = starterPartMark(state, p);
    if (mark) out[starterPartKey(p)] = mark;
  }
  return out;
}

/** Whether a part of the site is still exactly as its kit made it (#5507): nothing in it written, styled, added or taken away. */
export function isUntouchedStarterPart(state: ProjectState, p: StarterPart): boolean {
  const marks = state.manifest.starterParts;
  if (!marks || typeof marks !== 'object') return false;
  const key = starterPartKey(p);
  return Object.hasOwn(marks, key) && typeof marks[key] === 'string' && marks[key] === starterPartMark(state, p);
}
