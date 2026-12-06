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
import type { ComponentDefinition, NodeTree, ProjectState } from '@shared/types';
import { customTemplate, TEMPLATE_KINDS } from '@engine/storefront-templates';
import { isShopifyConnection } from '@shared/shopify/connection';
import { publishedState } from '@engine/published-state';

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
      if (def) (seen.add(def.id), walk(def.tree!));
    }
    // A collection's layout is part of the site while it has an entry the site shows.
    for (const c of Object.values(s.collections ?? {}))
      if (c?.settings?.template?.nodes && Object.keys(c.entries ?? {}).length) walk(c.settings.template);
    for (const c of Object.values(s.collections ?? {})) if (c?.settings?.archiveTemplate?.nodes) walk(c.settings.archiveTemplate);
    return seen;
  };
  const published = placed(live);
  return [...placed(state)]
    .filter((id) => !published.has(id))
    .map((id) => state.components[id])
    .filter((d) => d?.kind === 'managed');
}
