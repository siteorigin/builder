/**
 * The site as visitors get it: the published state of a project, with every draft left out.
 */
/**
 * Deterministic generator: canonical project documents in, SvelteKit source files out.
 *
 * The same inputs and generator version always produce the same bytes. When `instrument`
 * is set the output additionally carries editor identity attributes; those variants are only
 * ever served in memory to the editor's development server and never written into the
 * portable project source.
 */
import type { Collection, ComponentDefinition, EntryDoc, NodeTree, ProjectState, SiteRedirect } from '@shared/types';
import { resolveRedirects } from '@shared/redirects';
import { isDraftEntry } from '@shared/collections';
import { customTemplate, TEMPLATE_KINDS } from '@engine/storefront-templates';
import { isShopifyConnection } from '@shared/shopify/connection';
import { liveShell } from '@engine/tree';
import { isDraftPage } from './primitives';

/**
 * The site as visitors get it: every draft page and draft entry left out, with the old addresses that lead to one.
 * The old addresses are worked out as the website has them: an old address kept at a draft page's address keeps
 * sending visitors on until the draft is published (#1363), and one leading there goes on through it. Links to a draft
 * resolve as links to a missing page. A site without drafts is returned as it is.
 */
export function publishedState(state: ProjectState): ProjectState {
  const drafts = new Set(Object.values(state.pages).filter((p) => isDraftPage(state, p)).map((p) => p.id));
  // A damaged entry is never published either.
  const unpublished = (e: EntryDoc | undefined) => !e || typeof e !== 'object' || isDraftEntry(e);
  const entriesOf = (c: Collection | undefined) => (c?.entries && typeof c.entries === 'object' ? c.entries : {});
  const draftEntries = Object.values(state.collections ?? {}).some((c) => Object.values(entriesOf(c)).some(unpublished));
  // A language's own header or footer that only drafts show (shared/shell-languages.ts) is left out with them.
  const shell = liveShell(state, state.site.pageOrder.flatMap((id) => (Object.hasOwn(state.pages, id) && !drafts.has(id) ? [state.pages[id]] : [])));
  if (!drafts.size && !draftEntries && !shell) return state;
  // Each followed to where it ends, so one leading to a draft through other old addresses is left out with it, and kept
  // as leading straight there: what is left of a chain still arrives.
  // One that sends visitors on with a query or a section keeps them, so it names the address rather than what is there.
  const redirects = resolveRedirects(state, 'website').live.flatMap((r): SiteRedirect[] => {
    if (r.page ? drafts.has(r.page.id) : r.entry && unpublished(r.entry.entry)) return [];
    const temporary = r.temporary ? { temporary: true as const } : {};
    if (!r.query && !r.hash && r.page) return [{ from: r.from, pageId: r.page.id, ...temporary }];
    if (!r.query && !r.hash && r.entry) return [{ from: r.from, entryId: r.entry.entry.id, ...temporary }];
    return [{ from: r.from, to: r.to + r.query + r.hash, ...temporary, ...(r.rule.archiveOf !== undefined ? { archiveOf: r.rule.archiveOf } : {}) }];
  });
  const site = { ...state.site, pageOrder: state.site.pageOrder.filter((id) => !drafts.has(id)), ...(shell ? { shell } : {}) };
  if (redirects.length) site.redirects = redirects;
  else delete site.redirects;
  const collections = !draftEntries
    ? state.collections
    : Object.fromEntries(
        Object.entries(state.collections).map(([id, c]) => {
          const entries = Object.fromEntries(Object.entries(entriesOf(c)).filter(([, e]) => !unpublished(e)));
          const order = c?.settings?.entryOrder;
          const settings = Array.isArray(order) ? { ...c.settings, entryOrder: order.filter((e): e is string => typeof e === 'string' && Object.hasOwn(entries, e)) } : c?.settings;
          return [id, { ...c, settings, entries }];
        })
      );
  // Its redirects are every one the site keeps, worked out already: those an export delivered for a page that left them
  // among them (see shared/published). Worked out again from the record without the drafts, an address the author sent
  // to a draft would go back to the page it was exported for.
  const { published: _published, ...rest } = state;
  void _published;
  return { ...rest, site, collections, pages: Object.fromEntries(Object.entries(state.pages).filter(([id]) => !drafts.has(id))) };
}

/**
 * Managed components that only drafts place, directly or inside another component. The published site never imports
 * them, so what their files name (a default image, say) is nothing visitors are shown. A site without drafts has none.
 */
export function draftOnlyComponents(state: ProjectState): ComponentDefinition[] {
  const live = publishedState(state);
  if (live === state) return [];
  const placed = (s: ProjectState) => {
    const seen = new Set<string>();
    const walk = (tree: NodeTree) => {
      for (const n of Object.values(tree.nodes)) {
        if (n.kind !== 'instance' || seen.has(n.definitionId)) continue;
        seen.add(n.definitionId);
        const def = s.components[n.definitionId];
        if (def?.kind === 'managed' && def.tree) walk(def.tree);
      }
    };
    for (const id of s.site.pageOrder) if (s.pages[id]) walk(s.pages[id]);
    walk(s.site.shell.header);
    walk(s.site.shell.footer);
    // The storefront's templates are pages of the website too (#3219).
    for (const kind of TEMPLATE_KINDS) {
      const def = isShopifyConnection(s.site.shopify) ? customTemplate(s, kind) : null;
      if (def) seen.add(def.id), walk(def.tree!);
    }
    // A collection's layout is part of the site while it has an entry the site shows.
    for (const c of Object.values(s.collections ?? {})) if (c?.settings?.template?.nodes && Object.keys(c.entries ?? {}).length) walk(c.settings.template);
    for (const c of Object.values(s.collections ?? {})) if (c?.settings?.archiveTemplate?.nodes) walk(c.settings.archiveTemplate);
    return seen;
  };
  const published = placed(live);
  return [...placed(state)].filter((id) => !published.has(id)).map((id) => state.components[id]).filter((d) => d?.kind === 'managed');
}
