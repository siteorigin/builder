import type { GraphNode, NodeTree } from './types';
import { isLanguageCode, languageKey } from './languages';

/**
 * The shared header and footer in each of the site's languages. Each part is one tree, as it always is, and its
 * top-level nodes may each be marked with a language (GraphNode.language): a page in a language with marked nodes
 * shows those, and every other page shows the nodes marked with none. A language's own header is a copy of the one
 * its pages showed before (shell.localize), edited like any other part of the header from a page in that language.
 */

/** The language a top-level node of the shared header or footer is marked with, or undefined for none. */
export const shellLanguage = (node: GraphNode | undefined): string | undefined =>
  node && typeof node.language === 'string' && node.language ? node.language : undefined;

/** A language mark as it is kept: the code in lower case, as visitor text keys its languages. */
export const shellLanguageMark = (code: string): string => code.trim().toLowerCase();

/** Whether `value` can be kept as a language mark: a language code, in lower case. */
export const isShellLanguageMark = (value: unknown): value is string =>
  typeof value === 'string' && isLanguageCode(value) && value === value.toLowerCase();

/** The languages a part's top-level nodes are marked with, each once, sorted. */
export function shellLanguages(tree: NodeTree): string[] {
  const out = new Set<string>();
  for (const id of tree.rootIds) {
    const mark = shellLanguage(Object.hasOwn(tree.nodes, id) ? tree.nodes[id] : undefined);
    if (mark) out.add(mark);
  }
  return [...out].sort();
}

/** The primary language of a code: "es" for "es-MX". */
const primary = (code: string) => code.toLowerCase().split('-')[0];

/**
 * Which of `marks` a page in `language` shows, on a site in the language `site`: the same code, else the same language
 * under another code ("iw" for "he"), else its primary language ("es" for a page in "es-MX"); '' for none, when it
 * shows the unmarked nodes. The site's own language shows the unmarked nodes unless one is marked with it: a site in
 * "pt-BR" keeps its own header beside one for pages in "pt".
 */
export function shellMarkFor(marks: readonly string[], language: string, site: string): string {
  const code = language.toLowerCase();
  const same = marks.find((m) => m === code) ?? marks.find((m) => languageKey(m) === languageKey(code));
  if (same) return same;
  if (languageKey(code) === languageKey(site)) return '';
  return marks.find((m) => m === primary(code)) ?? '';
}

/** The top-level nodes of a part that a page in `language` shows, on a site in the language `site`, in order. */
export function shownShellRoots(tree: NodeTree, language: string, site: string): string[] {
  const mark = shellMarkFor(shellLanguages(tree), language, site);
  return tree.rootIds.filter((id) => (shellLanguage(Object.hasOwn(tree.nodes, id) ? tree.nodes[id] : undefined) ?? '') === mark);
}

/** A language by its English name ("Spanish"), or by its code when it has none. */
export function englishLanguageName(code: string): string {
  try {
    const name = new Intl.DisplayNames(['en'], { type: 'language' }).of(code);
    return name && name.toLowerCase() !== code.toLowerCase() ? name : code;
  } catch {
    return code;
  }
}

/** The nodes inside a node, in every list it holds them in. */
const inside = (n: GraphNode | undefined): string[] => {
  if (!n) return [];
  if (n.kind === 'element' || n.kind === 'repeat') return Array.isArray(n.children) ? n.children : [];
  if (n.kind === 'slot') return Array.isArray(n.children) ? n.children : [];
  if (n.kind === 'instance') return Object.values(n.slots ?? {}).flatMap((ids) => (Array.isArray(ids) ? ids : []));
  return [];
};

/**
 * The language mark of the top-level node of a shared part that holds `nodeId` (itself, for one): '' for one marked
 * with none, and undefined for a node the part does not hold.
 */
export function shellMarkOf(tree: NodeTree, nodeId: string): string | undefined {
  for (const root of tree.rootIds) {
    const seen = new Set<string>();
    const stack = [root];
    while (stack.length) {
      const id = stack.pop()!;
      if (seen.has(id)) continue;
      seen.add(id);
      if (id === nodeId) return shellLanguage(Object.hasOwn(tree.nodes, root) ? tree.nodes[root] : undefined) ?? '';
      stack.push(...inside(Object.hasOwn(tree.nodes, id) ? tree.nodes[id] : undefined));
    }
  }
  return undefined;
}
