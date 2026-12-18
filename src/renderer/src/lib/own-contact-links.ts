/**
 * The call and email links on the site that go to a number or address of their own, whatever Site details says (#6856),
 * and the note Site details shows of them under Telephone and Email. Apart from business-details.ts, which the editor
 * loads before any project opens: reading what hides a link needs far more of the editor.
 */
import type { InstanceNode, LinkValue, ListItem, ProjectState, PropSchema } from '@shared/types';
import { isBinding } from '@shared/types';
import type { EditorDestination } from '@shared/api/editor';
import { codeTakesBlocks } from '@shared/component-props';
import { SIZES } from '@shared/layer-visibility';
import { hiddenAncestor, ownVisibility } from '@shared/layers';
import { isRichBlock, spanRuns } from '@shared/richtext';
import {
  SAMPLES,
  blankText,
  detailTexts,
  dials,
  isLink,
  isRecord,
  keepKey,
  keptOf,
  leftKey,
  oneLine,
  says,
  shows,
  trees,
  visitNode,
  type Pairing,
  type Spot
} from '@engine/business-details';
import { formDestinationLookup } from '@engine/form-destinations';
import { allTrees, itemLinkPairs, propLinkPairs } from '@engine/tree';

/** A call or email link that goes to a number or address of its own, whatever Site details says (#6856). */
export interface OwnContactLink {
  detail: 'telephone' | 'email';
  /** The link and where it is, as a sentence begins: "“Call to book” on “Home”", "A call link in the footer". */
  name: string;
  /** The number it dials or the address it writes to, as the link holds it. */
  opens: string;
  /** The field that holds the link. */
  place: Extract<EditorDestination, { kind: 'prop' }>;
}

/** The most characters of a link's words its name shows. */
const NAME_MAX = 40;

/**
 * The call and email links a change of the site's details leaves as they are, in the trees' order: a placement's link to
 * a number or address other than the site's, or one that only matches it for now, and any link of a button, a linked text
 * or words in rich text, which never follow Site details. A sample the site's detail will replace is not one, nor is a
 * link hidden at every size, one whose words are emptied (which takes its button away) or one in a design nothing places.
 * Nor is one left behind when its detail was cleared, which the field names apart (#6841). Entries' own text and tables
 * are not read.
 */
export function ownContactLinks(state: ProjectState): OwnContactLink[] {
  const out: OwnContactLink[] = [];
  const site = detailTexts(state.site);
  const routing = formDestinationLookup(state);
  const pairs = new Map<string, Pairing>();
  let placed: Set<string> | undefined;
  for (const { owner, tree, label } of trees(state)) {
    if (owner.kind === 'component') {
      placed ??= new Set(
        allTrees(state).flatMap((t) => Object.values(t.tree.nodes).map((n) => (n?.kind === 'instance' ? n.definitionId : '')))
      );
      if (!placed.has(owner.id)) continue;
    }
    const where = owner.kind === 'shell' ? `in the ${label.toLowerCase()}` : `${owner.kind === 'page' ? 'on' : 'in'} “${label}”`;
    for (const node of Object.values(tree.nodes)) {
      if (!node) continue;
      const found: OwnContactLink[] = [];
      const add = (link: unknown, words: unknown, at: { prop: string; itemId?: string; field?: string }) => {
        const own = isLink(link) ? ownTarget(link) : null;
        if (!own) return;
        const text = typeof words === 'string' ? oneLine(words) : '';
        // Words that are the number or address itself would only say it twice.
        const named = text && !says(own.detail, text, own.opens);
        const letters = [...text];
        const short =
          letters.length > NAME_MAX
            ? `${letters
                .slice(0, NAME_MAX - 1)
                .join('')
                .trimEnd()}…`
            : text;
        const name = `${named ? `“${short}”` : own.detail === 'telephone' ? 'A call link' : 'An email link'} ${where}`;
        found.push({ ...own, name, place: { kind: 'prop', owner, nodeId: node.id, ...at } });
      };
      const addRich = (value: unknown, at: { prop: string; itemId?: string; field?: string }) => {
        for (const block of Array.isArray(value) ? value : []) {
          if (!isRichBlock(block)) continue;
          for (const run of spanRuns(block)) for (const { link, words } of linkedWords(run)) add(link, words, at);
        }
      };
      if (node.kind === 'link') add(node.link, node.label, { prop: 'link' });
      else if (node.kind === 'text') {
        if (node.rich) addRich(node.text, { prop: 'text' });
        else add(node.link, node.text, { prop: 'link' });
      } else if (node.kind === 'instance') {
        const kept = keptOf(node);
        const links: Spot[] = [];
        const texts = new Map<string, unknown>();
        visitNode(
          state,
          owner,
          node,
          (spot) => {
            if (spot.kind === 'text') texts.set(textKey(spot), spot.value);
            else if (isLink(spot.value) && ownTarget(spot.value)) links.push(spot);
            return undefined;
          },
          routing,
          pairs
        );
        for (const link of links) {
          const { key, prop, itemId, field, value } = link;
          const moves = (['telephone', 'email'] as const).some(
            (d) =>
              kept.has(leftKey(d, key)) ||
              shows(d, 'link', value, SAMPLES[d]) ||
              (!!site[d] && shows(d, 'link', value, site[d]!) && !kept.has(keepKey(d, key)))
          );
          const words = moves ? undefined : wordsOn(state, node, link, texts);
          if (moves || words === '') continue;
          add(value, words, { prop, ...(itemId !== undefined ? { itemId } : {}), ...(field !== undefined ? { field } : {}) });
        }
        for (const { value, ...at } of richValues(state, node)) addRich(value, at);
      }
      // Asked only of a node with such a link: whether any size shows it.
      if (
        found.length &&
        SIZES.some((size) => !ownVisibility(state, node).hiddenAt.includes(size) && !hiddenAncestor(state, tree, node.id, size))
      )
        out.push(...found);
    }
  }
  return out;
}

/**
 * The words a placement's design shows on one of its links, of the texts it shows (`texts`, by textKey): undefined when
 * the design names none for it, or different ones (which of them shows may be its own choice), '' when all are empty.
 */
function wordsOn(state: ProjectState, node: InstanceNode, link: Spot, texts: ReadonlyMap<string, unknown>): string | undefined {
  const def = Object.hasOwn(state.components, node.definitionId) ? state.components[node.definitionId] : undefined;
  if (!def) return undefined;
  const { prop, itemId, field } = link;
  const pairs =
    itemId !== undefined
      ? itemLinkPairs(def, prop, true)
      : propLinkPairs(def, { ...(field !== undefined ? { object: prop } : {}), every: true });
  const words = pairs
    .filter((p) => p.link === (field ?? prop))
    .map((p) => texts.get(field === undefined ? textKey({ prop: p.text }) : textKey({ prop, itemId, field: p.text })))
    .filter((t): t is string => typeof t === 'string');
  const said = new Set(words.filter((t) => !blankText(t)));
  return said.size === 1 ? [...said][0] : words.length && !said.size ? '' : undefined;
}
const textKey = ({ prop, itemId, field }: Pick<Spot, 'prop' | 'itemId' | 'field'>) => JSON.stringify([prop, itemId ?? null, field ?? null]);

/** The number a link dials or the address it writes to; null for any other link, or one that holds none. */
function ownTarget(link: LinkValue): Pick<OwnContactLink, 'detail' | 'opens'> | null {
  if (link.type === 'tel') return dials(link.target) ? { detail: 'telephone', opens: oneLine(link.target) } : null;
  if (link.type !== 'email') return null;
  const opens = oneLine(link.target.split('?')[0]);
  return opens ? { detail: 'email', opens } : null;
}

/** Each link in a run of rich text with all the words it covers, however they are styled. */
function linkedWords(run: ReturnType<typeof spanRuns>[number]): Array<{ link: LinkValue; words: string }> {
  const out: Array<{ link: LinkValue; words: string }> = [];
  let last: { link: LinkValue; words: string } | undefined;
  for (const span of Array.isArray(run) ? run : []) {
    const link = span?.link;
    if (!isLink(link)) last = undefined;
    else if (last && last.link.type === link.type && last.link.target === link.target) last.words += span.text;
    else out.push((last = { link, words: span.text }));
  }
  return out;
}

/** The rich text a placement shows in its properties, its objects' fields and its items' fields, as visitNode reads the rest. */
function richValues(state: ProjectState, node: InstanceNode): Array<{ prop: string; itemId?: string; field?: string; value: unknown }> {
  const def = Object.hasOwn(state.components, node.definitionId) ? state.components[node.definitionId] : undefined;
  const out: Array<{ prop: string; itemId?: string; field?: string; value: unknown }> = [];
  for (const [prop, schema] of Object.entries(def?.properties ?? {})) {
    const value = Object.hasOwn(node.props, prop) && node.props[prop] !== undefined ? node.props[prop] : schema.default;
    // A code component that takes its text as strings shows the words of a link alone.
    const links = (s: PropSchema) => s.type === 'richtext' && (def!.kind !== 'code' || codeTakesBlocks(s));
    if (schema.type === 'richtext') {
      if (links(schema)) out.push({ prop, value });
    } else if (schema.type === 'object' && isRecord(value) && !isBinding(value)) {
      const base: Record<string, unknown> = isRecord(schema.default) ? schema.default : {};
      for (const [field, f] of Object.entries(schema.fields))
        if (links(f)) out.push({ prop, field, value: Object.hasOwn(value, field) ? value[field] : (base[field] ?? f.default) });
    } else if (schema.type === 'list' && !schema.feed && !Object.hasOwn(node.listSources ?? {}, prop) && Array.isArray(value)) {
      for (const [field, f] of Object.entries(schema.fields)) {
        if (!links(f)) continue;
        for (const item of value as ListItem[])
          if (isRecord(item)) out.push({ prop, itemId: item.id, field, value: Object.hasOwn(item, field) ? item[field] : f.default });
      }
    }
  }
  return out;
}

/** What Telephone or Email says of the links that keep their own: each one's name, then where it goes, then the closing. */
export interface OwnLinksNote {
  links: OwnContactLink[];
  /** What each link does with what it opens: "dials", "writes to". */
  verb: string;
  /** Asks for the links past the first few, by how many there are; undefined when every one is listed. */
  more?: string;
  /** That changing the field leaves them all. */
  closing: string;
}

/**
 * The note under Telephone or Email on the links a change there leaves as they are, the first `most` of them listed;
 * undefined when there is none.
 */
export function ownLinksNote(links: readonly OwnContactLink[], detail: 'telephone' | 'email', most = 3): OwnLinksNote | undefined {
  const all = links.filter((l) => l.detail === detail);
  if (!all.length) return undefined;
  const call = detail === 'telephone';
  const left = all.length - most;
  return {
    links: all.slice(0, most),
    verb: call ? 'dials' : 'writes to',
    ...(left > 0 ? { more: `Show ${left} more ${call ? 'call' : 'email'} ${left === 1 ? 'link' : 'links'}` } : {}),
    closing: `Changing ${call ? 'Telephone' : 'Email'} here won’t change ${all.length === 1 ? 'that link' : 'those links'}.`
  };
}
