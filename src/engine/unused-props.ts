/**
 * The properties of a component's design that nothing in it shows any more (#6508): what Same everywhere leaves behind
 * when it fixes the last text, link, picture, icon or tag that showed one. Each placement's value stays stored, and
 * shows again once the design shows the property again. Until then a placement's Content leaves the field out
 * (placementHiddenProps), and nothing asks for a value there.
 *
 * Only managed designs are read: what a code component does with its properties is its code's to say. And only the
 * content and choices an element of a design shows through a binding: a yes/no, a number, a list or a site style can
 * count without one (a FAQ's structured data, an entry feed's count, a UI state's list), so those are always in use.
 */
import { isEmbedContract } from '@shared/embed';
import { ENTRY_QUERY_PROPS, listsEntries } from '@shared/entry-feed';
import { contentHiddenProps } from '@shared/hidden-fields';
import { ruleReaders } from '@shared/prop-rules';
import type { ComponentDefinition, ProjectState, PropSchema } from '@shared/types';
import { bindingSites } from './schema';

/** The property types that change nothing unless the design binds them. */
const BOUND_TYPES: ReadonlySet<PropSchema['type']> = new Set(['string', 'richtext', 'link', 'image', 'icon', 'enum', 'object']);

/**
 * Whether the site reads a property of this design by its name, bound or not: the shared header's and footer's brand
 * and menu (the logo of whatever component the shared header holds: the holding page shows it), an embed's address, and
 * what an entry feed chooses its entries with.
 */
function readByName(state: ProjectState, def: ComponentDefinition, prop: string): boolean {
  const contracts = [def.componentId, def.provenance?.componentId];
  if (contracts.some((id) => id === 'shell.header' || id === 'shell.footer' || isEmbedContract(id))) return true;
  const inHeader = () => Object.values(state.site.shell.header.nodes).some((n) => n.kind === 'instance' && n.definitionId === def.id);
  if (prop === 'logo' && def.properties.logo.type === 'image' && inHeader()) return true;
  return listsEntries(def) && (ENTRY_QUERY_PROPS as readonly string[]).includes(prop);
}

export function unusedProps(
  state: ProjectState,
  def: ComponentDefinition | undefined,
  // Worked out once per design; one still being worked out (a design placed inside itself, by hand) leaves nothing out.
  known = new Map<string, readonly string[]>()
): readonly string[] {
  if (!def || def.kind !== 'managed' || !def.tree) return [];
  const before = known.get(def.id);
  if (before) return before;
  known.set(def.id, []);
  const unused = new Set(
    Object.keys(def.properties ?? {}).filter((p) => BOUND_TYPES.has(def.properties[p]?.type) && !readByName(state, def, p))
  );
  for (const site of unused.size ? bindingSites(def) : []) {
    if (!('$prop' in site.binding) || !unused.has(site.binding.$prop)) continue;
    // Passed on to a component placed in the design, it shows only while that component shows what it is given.
    if (site.field === 'prop' && site.node.kind === 'instance') {
      const id = site.node.definitionId;
      const inner = Object.hasOwn(state.components, id) ? state.components[id] : undefined;
      if (unusedProps(state, inner, known).includes(site.prop!)) continue;
    }
    unused.delete(site.binding.$prop);
  }
  // One a used property's rules or conditional defaults test decides that property's field or value, and so on up.
  for (let found = true; found;) {
    found = false;
    for (const p of unused)
      if (ruleReaders(def, { prop: p }).some((r) => !unused.has(r))) {
        unused.delete(p);
        found = true;
      }
  }
  const out = [...unused];
  known.set(def.id, out);
  return out;
}

/** Every property a placement's Content leaves out: what its own settings leave idle, and what its design does not show. */
export const placementHiddenProps = (...[state, def, ...rest]: Parameters<typeof contentHiddenProps>): string[] => [
  ...contentHiddenProps(state, def, ...rest),
  ...unusedProps(state, def)
];
