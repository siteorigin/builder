/**
 * The titles a page's own content shows (#6420): its H1s, in the order the page shows them, each with where its words
 * are written. One may be a heading placed on the page, at any depth of its groups and of what its sections hold; a
 * section's own heading, in one property or several; or the title of an entry a section lists.
 */
import type { ComponentDefinition, GraphNode, InstanceNode, PageDoc, ProjectState } from './types';
import { isBinding, slotChildren } from './types';
import { SCREEN_SIZES } from './responsive-scopes';
import { ownVisibility } from './layers';
import { findEntry } from './collections';
import { codeTitles } from './code-titles';
import { placementValue } from './prop-rules';
import { richTextToPlain, type RichText } from './richtext';
import { designTag, shownProps } from './section-heading';

export interface PageTitle {
  /** The node on the page: the heading itself, or the section showing it. */
  nodeId: string;
  /** `text` for a heading's own words, else the section's property: the first of them when it has `parts`. Empty when no
   *  property holds them (the section's code writes or works them out). */
  prop: string;
  /** The words a visitor reads (headingText), all of them. Empty when the title shows none now. */
  value: string;
  /** The properties that make up the title together, when more than one has words. */
  parts?: string[];
  /** The entry whose title it is, when a section shows one there. */
  entry?: { collectionId: string; entryId: string };
}

/**
 * A heading as a visitor reads it: its words with the spacing evened out, so a stray space is no change while case and
 * punctuation are. Rich text reads as its plain text.
 */
export function headingText(value: unknown): string {
  let text = '';
  if (typeof value === 'string') text = value;
  else if (Array.isArray(value)) {
    try {
      text = richTextToPlain(value as RichText);
    } catch {
      text = '';
    }
  }
  return text.replace(/\s+/g, ' ').trim();
}

type Row = Record<string, unknown>;
const own = <T>(record: Record<string, T> | undefined, key: string): T | undefined =>
  record && Object.hasOwn(record, key) ? record[key] : undefined;

/** The H1s a page's own content shows, in order. The shared header and footer are not the page's. */
export function* pageTitles(state: ProjectState, page: PageDoc): Generator<PageTitle> {
  const seen = new Set<string>();
  const hidden = (n: GraphNode, part?: string) => ownVisibility(state, n, part).hiddenAt.length === SCREEN_SIZES.length;
  function* walk(ids: readonly string[]): Generator<PageTitle> {
    for (const id of ids) {
      const n = own(page.nodes, id);
      if (!n || seen.has(id)) continue;
      seen.add(id);
      if (hidden(n)) continue;
      if (n.kind === 'element') yield* walk(n.children);
      else if (n.kind === 'text') {
        // Text an entry's field fills is not written here.
        if (n.tag === 'h1' && !isBinding(n.text)) yield { nodeId: id, prop: 'text', value: headingText(n.text) };
      } else if (n.kind === 'instance') {
        const def = own(state.components, n.definitionId);
        if (def?.tree) yield* designed(n, def, def.tree);
        else {
          if (def) yield* coded(n, def);
          for (const slot of Object.keys(def?.slots ?? n.slots ?? {})) yield* walk(slotChildren(n, slot));
        }
      }
    }
  }
  /** A managed design's H1s whose words are one of its properties, and what the placement puts in its slots. */
  function* designed(n: InstanceNode, def: ComponentDefinition, tree: NonNullable<ComponentDefinition['tree']>): Generator<PageTitle> {
    const props = Object.fromEntries(Object.keys(def.properties).map((name) => [name, placementValue(def, n, name)]));
    const inner = new Set<string>();
    function* within(ids: readonly string[]): Generator<PageTitle> {
      for (const id of ids) {
        const d: GraphNode | undefined = own(tree.nodes, id);
        const tag = d && !inner.has(id) ? designTag(state, def, tree, props, d) : undefined;
        if (!d || !tag) continue;
        inner.add(id);
        if (d.kind === 'element') yield* within(d.children);
        else if (d.kind === 'slot') yield* walk(slotChildren(n, d.slot));
        else if (d.kind === 'text' && tag === 'h1') {
          const prop = isBinding(d.text) && '$prop' in d.text && Object.keys(d.text).length === 1 ? d.text.$prop : undefined;
          if (prop) yield { nodeId: n.id, prop, value: headingText(props[prop]) };
        }
      }
    }
    yield* within(tree.rootIds);
  }
  /** A code component's H1s, as its source shows them for this placement's values. */
  function* coded(n: InstanceNode, def: ComponentDefinition): Generator<PageTitle> {
    const { titles, lead } = codeTitles(def);
    for (const t of titles) {
      if (t.level && placementValue(def, n, t.level) !== 'h1') continue;
      if (t.part && hidden(n, t.part)) continue;
      const words = t.props.map((prop) => ({ prop, value: headingText(placementValue(def, n, prop)) }));
      const said = words.filter((w) => w.value);
      if (said.length) {
        const value = said.map((w) => w.value).join(' ');
        yield { nodeId: n.id, prop: said[0].prop, value, ...(said.length > 1 ? { parts: said.map((w) => w.prop) } : {}) };
        continue;
      }
      const led = t.item || (lead && lead.level === t.level && t.props.includes(lead.heading)) ? listed(n, def) : undefined;
      if (led) yield led;
      else if (!t.item) yield { nodeId: n.id, prop: words[0]?.prop ?? '', value: headingText(t.text) };
    }
  }
  /**
   * The title of the first entry a section lists; none when it lists nothing. Told of no property when it can't be said
   * whose it is: the section has more than one such list, or the words are not an entry's own title.
   */
  function listed(n: InstanceNode, def: ComponentDefinition): PageTitle | undefined {
    const lists = Object.keys(def.properties).filter((name) => def.properties[name].type === 'list');
    const props = lists.length ? shownProps(state, def, n, page) : {};
    const rows = lists.flatMap<Row>((name) => (props[name] as Row[])?.find?.((row) => headingText(row?.title)) ?? []);
    if (!rows.length) return undefined;
    const value = headingText(rows[0].title);
    const found = rows.length === 1 && typeof rows[0].id === 'string' ? findEntry(state, rows[0].id) : undefined;
    if (!found || headingText(found.entry.title) !== value) return { nodeId: n.id, prop: '', value: '' };
    return { nodeId: n.id, prop: 'title', value, entry: { collectionId: found.collection.settings.id, entryId: found.entry.id } };
  }
  yield* walk(page.rootIds);
}
