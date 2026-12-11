/**
 * Personalize with AI for the whole site (#5507): which words of a new starter a draft rewrites for the author's own
 * business. Only a part of the site still exactly as its kit made it (catalogue/starter-mark.ts starterParts) is
 * rewritten: each page's sections, Home's included, each page's search title and description, and the shared header and
 * footer. Within one, only the words the website shows (generator/checks.ts renderedContentKnown): its text and rich
 * text properties, and the titles and descriptions of its list items. A section whose words are facts only the author
 * has (testimonials, team members, figures, questions and answers) is left for them, as is anything that names the site
 * or shows a contact detail (set in Site details instead), and navigation.
 */
import type { ComponentDefinition, InstanceNode, LinkValue, NodeTree, ProjectState, PropSchema } from '@shared/types';
import { isBinding } from '@shared/types';
import { renderedContentKnown } from '@generator/checks';
import { isUntouchedStarterPart, starterPartKey, starterPartsOf } from '@shared/starter-parts';
import { SAMPLE_CONTACT, holdsSampleContact } from '@shared/sample-contact';
import { linkWords, personalizeLanguage, type SiteSectionDraft, type SiteSkips } from '@shared/personalize';

/** One piece of a section's words a draft is asked to rewrite, under a key of its own in the request. */
export interface SiteJobField {
  key: string;
  prop: string;
  itemId?: string;
  field?: string;
  /** What it is, in words: "Heading", "Items 2, Title". */
  name: string;
  /** What it says now: text, or a rich text's paragraphs. */
  current: string | string[];
  /** The longest the new words may be, in characters (each paragraph's, for rich text). */
  max: number;
  /** For a button's label: where it leads, in words, so the label never promises something else. */
  leadsTo?: string;
}

/** A section (or the shared header or footer's) words, for one request. */
export interface SiteJob {
  part: SiteSectionDraft['part'];
  nodeId: string;
  /** Where it is, in words: "the “About” page", "the shared footer, on every page". */
  where: string;
  /** The language its words are written in, as a code. */
  language: string;
  fields: SiteJobField[];
}

/** A page's search title and description, for one request. */
export interface SiteSeoJob {
  pageId: string;
  title: string;
  language: string;
  current: { seoTitle: string; description: string };
}

export interface SitePlan {
  jobs: SiteJob[];
  seo: SiteSeoJob[];
  skipped: SiteSkips;
}

/** The longest search title and description a draft writes: what search results show. */
export const SEO_TITLE_MAX = 60;
export const SEO_DESCRIPTION_MAX = 160;

/** The most pieces one request asks for: a longer section is asked for in parts. */
const JOB_FIELDS_MAX = 12;

/** The list item fields a draft rewrites: a card's title and description, a point's text. */
const LIST_FIELDS: ReadonlySet<string> = new Set(['title', 'description', 'text']);

/** A list item field that holds a fact only the author has: a quote, a person's or client's name, a figure, a question. */
const FACT_FIELDS: ReadonlySet<string> = new Set(['quote', 'name', 'value', 'question', 'answer']);

const own = <T>(map: Record<string, T> | undefined, k: string): T | undefined => (map && Object.hasOwn(map, k) ? map[k] : undefined);

const stored = (n: InstanceNode, schema: PropSchema, prop: string): unknown =>
  Object.hasOwn(n.props, prop) ? n.props[prop] : (schema as { default?: unknown }).default;

/**
 * A rich text's paragraphs, when it is only plain paragraphs: no headings, lists, links or pictures, and no bold or
 * other marks, which new words written as plain text would lose. Else null.
 */
function plainParagraphs(v: unknown): string[] | null {
  if (!Array.isArray(v) || !v.length) return null;
  const out: string[] = [];
  for (const b of v) {
    if (!b || typeof b !== 'object' || (b as { type?: unknown }).type !== 'p') return null;
    const spans = (b as { spans?: unknown }).spans;
    if (!Array.isArray(spans)) return null;
    let text = '';
    for (const s of spans) {
      if (!s || typeof s !== 'object' || typeof (s as { text?: unknown }).text !== 'string') return null;
      if (Object.keys(s).some((k) => k !== 'text')) return null;
      text += (s as { text: string }).text;
    }
    if (text.trim()) out.push(text.replace(/\s+/g, ' ').trim());
  }
  return out.length ? out : null;
}

/** An item's field, as stored. */
const itemValue = (it: unknown, field: string): unknown =>
  it && typeof it === 'object' ? (it as Record<string, unknown>)[field] : undefined;

/** A contact row's value: empty, or a sample contact detail or the sample hours. A figure, of any type, is not one. */
const contactValue = (v: unknown): boolean =>
  v === undefined || v === '' || (typeof v === 'string' && (holdsSampleContact(v.trim()) || v.trim() === SAMPLE_CONTACT.hours));

/**
 * A section whose words are facts only the author has: one of its lists holds quotes, names, figures or questions.
 * A list of contact rows (each value a sample contact detail or the hours beside them) isn't: Site details fills those
 * in, and the words around them are rewritten.
 */
function factBound(n: InstanceNode, def: ComponentDefinition): boolean {
  return Object.entries(def.properties).some(([prop, schema]) => {
    if (schema.type !== 'list' || schema.feed) return false;
    const list = stored(n, schema, prop);
    if (!Array.isArray(list) || !list.length) return false;
    const facts = Object.keys(schema.fields).filter((f) => FACT_FIELDS.has(f));
    if (!facts.length) return false;
    const contactRows =
      facts.length === 1 &&
      facts[0] === 'value' &&
      list.every((it) => contactValue(itemValue(it, 'value'))) &&
      list.some((it) => typeof itemValue(it, 'value') === 'string' && itemValue(it, 'value') !== '');
    return !contactRows;
  });
}

/** Where a button's label leads: the link property beside it (`primaryLabel` and `primaryLink`, `linkLabel` and `link`). */
function labelLeadsTo(state: ProjectState, n: InstanceNode, def: ComponentDefinition, prop: string): string | undefined {
  if (!prop.endsWith('Label')) return undefined;
  const base = prop.slice(0, -'Label'.length);
  for (const k of [`${base}Link`, base]) {
    const schema = own(def.properties, k);
    if (schema?.type !== 'link') continue;
    const v = stored(n, schema, k) as LinkValue | undefined;
    return v && typeof v === 'object' && v.type !== 'none' && v.target ? linkWords(state, v) : undefined;
  }
  return undefined;
}

/** The longest new words for a piece now `length` long: room to say it differently, never past the design's own limit. */
const roomFor = (length: number, limit = 2000) => Math.min(limit, Math.max(80, length * 2));

/** The pieces of one placement's words a draft rewrites, in the order its section shows them. */
function placementFields(
  state: ProjectState,
  tree: NodeTree,
  nodeIds: ReadonlySet<string>,
  content: ReturnType<typeof renderedContentKnown>,
  page: { title: string } | undefined
): Map<string, Omit<SiteJobField, 'key'>[]> {
  const out = new Map<string, Omit<SiteJobField, 'key'>[]>();
  const seen = new Set<string>();
  const siteName = state.site.name.trim();
  const pageTitle = (page?.title ?? '').trim().toLowerCase() || null;
  for (const c of content.content) {
    if (c.kind !== 'text' || c.computed || c.custom || c.source?.kind !== 'prop' || !content.known.has(c) || !nodeIds.has(c.nodeId))
      continue;
    const n = own(tree.nodes, c.nodeId);
    const def = n?.kind === 'instance' ? own(state.components, n.definitionId) : undefined;
    if (n?.kind !== 'instance' || !def || !n.props || typeof n.props !== 'object') continue;
    const { prop, itemId, field } = c.source;
    const schema = own(def.properties, prop);
    if (!schema || isBinding(stored(n, schema, prop))) continue;
    const at = JSON.stringify([c.nodeId, prop, itemId ?? null, field ?? null]);
    if (seen.has(at)) continue;
    seen.add(at);
    let piece: Omit<SiteJobField, 'key'> | null = null;
    if (itemId === undefined && field === undefined) {
      if (schema.type === 'string' && !schema.format) {
        const v = typeof c.value === 'string' ? c.value.replace(/\s+/g, ' ').trim() : '';
        // The site's name, a filled-in name ("© {year} …") and a contact detail follow Site details, never the model; a
        // heading that names its page ("About") says what the menu does.
        if (!v || v === siteName || /\{[a-zA-Z]+\}/.test(v) || holdsSampleContact(v) || v.toLowerCase() === pageTitle) continue;
        const leadsTo = labelLeadsTo(state, n, def, prop);
        piece = { prop, name: schema.label, current: v, max: roomFor(v.length, schema.maxLength), ...(leadsTo ? { leadsTo } : {}) };
      } else if (schema.type === 'richtext') {
        const v = plainParagraphs(c.value);
        if (!v || v.some(holdsSampleContact)) continue;
        piece = { prop, name: schema.label, current: v, max: roomFor(Math.max(...v.map((p) => p.length))) };
      }
    } else if (itemId !== undefined && field !== undefined && schema.type === 'list' && !schema.feed && LIST_FIELDS.has(field)) {
      if (Object.hasOwn(n.listSources ?? {}, prop)) continue;
      const f = own(schema.fields, field);
      const v = typeof c.value === 'string' ? c.value.replace(/\s+/g, ' ').trim() : '';
      if (f?.type !== 'string' || f.format || !v || holdsSampleContact(v)) continue;
      const list = stored(n, schema, prop);
      const index = Array.isArray(list) ? list.findIndex((it) => (it as { id?: unknown } | null)?.id === itemId) : -1;
      if (index < 0) continue;
      piece = { prop, itemId, field, name: `${schema.label} ${index + 1}, ${f.label}`, current: v, max: roomFor(v.length, f.maxLength) };
    }
    if (piece) out.set(c.nodeId, [...(out.get(c.nodeId) ?? []), piece]);
  }
  return out;
}

/** The root nodes of a part, and the tree they are in; null when the site no longer has it. */
function partTree(state: ProjectState, part: SiteSectionDraft['part']): { tree: NodeTree; roots: string[] } | null {
  if (part.kind === 'shell') {
    const tree = state.site.shell?.[part.part];
    return tree && Array.isArray(tree.rootIds) ? { tree, roots: tree.rootIds } : null;
  }
  const page = own(state.pages, part.pageId);
  return page && Object.hasOwn(page.nodes, part.nodeId) ? { tree: page, roots: [part.nodeId] } : null;
}

/** Every node of a tree under `rootId`, itself included. */
function under(tree: NodeTree, rootId: string): Set<string> {
  const out = new Set<string>();
  const walk = (id: string) => {
    const n = own(tree.nodes, id);
    if (!n || out.has(id)) return;
    out.add(id);
    if ((n.kind === 'element' || n.kind === 'repeat' || n.kind === 'slot') && Array.isArray(n.children)) n.children.forEach(walk);
    if (n.kind === 'instance') for (const ids of Object.values(n.slots ?? {})) if (Array.isArray(ids)) ids.forEach(walk);
  };
  walk(rootId);
  return out;
}

/**
 * What a whole-site draft of `state` rewrites: a request's worth of words for each part still exactly as the kit made
 * it, each page's search settings while they are, and how many parts are left and why.
 */
export function planSitePersonalization(state: ProjectState): SitePlan {
  const marks = state.manifest.starterParts;
  const jobs: SiteJob[] = [];
  const seo: SiteSeoJob[] = [];
  const skipped: SiteSkips = { edited: 0, details: 0, failed: 0 };
  if (!marks || typeof marks !== 'object') return { jobs, seo, skipped };
  const contents = new Map<NodeTree, ReturnType<typeof renderedContentKnown>>();
  const contentOf = (tree: NodeTree) => {
    let c = contents.get(tree);
    if (!c) contents.set(tree, (c = renderedContentKnown(state, tree)));
    return c;
  };
  for (const part of starterPartsOf(state)) {
    if (!Object.hasOwn(marks, starterPartKey(part))) continue;
    if (part.kind === 'seo') {
      const page = own(state.pages, part.pageId);
      if (!page || !isUntouchedStarterPart(state, part)) continue;
      seo.push({
        pageId: part.pageId,
        title: page.title,
        language: personalizeLanguage(state, part.pageId),
        current: { seoTitle: page.seo?.title ?? '', description: page.seo?.description ?? '' }
      });
      continue;
    }
    const at = partTree(state, part);
    if (!at) continue;
    if (!isUntouchedStarterPart(state, part)) {
      skipped.edited++;
      continue;
    }
    // Every placement in the part, however deep (a section may be an element holding placements), shown or not: what
    // the website shows can't be told for every placement (a code component's figures give no text content), and a
    // section left alone only costs the draft that section, where one written beside sample figures misleads.
    const roots = at.roots.map((id) => ({ id, nodes: under(at.tree, id) }));
    const placed = roots.flatMap((r) =>
      [...r.nodes].flatMap((id) => {
        const n = own(at.tree.nodes, id);
        const def = n?.kind === 'instance' ? own(state.components, n.definitionId) : undefined;
        return n?.kind === 'instance' && def ? [{ n, def }] : [];
      })
    );
    if (placed.some((r) => factBound(r.n, r.def))) {
      skipped.details++;
      continue;
    }
    const where =
      part.kind === 'shell'
        ? `the site’s shared ${part.part}, on every page`
        : `the site’s “${own(state.pages, part.pageId)?.title ?? ''}” page`;
    const language = part.kind === 'shell' ? state.site.language || 'en' : personalizeLanguage(state, part.pageId);
    for (const r of roots) {
      const page = part.kind === 'section' ? own(state.pages, part.pageId) : undefined;
      const found = placementFields(state, at.tree, r.nodes, contentOf(at.tree), page);
      for (const [nodeId, pieces] of found)
        for (let i = 0; i < pieces.length; i += JOB_FIELDS_MAX)
          jobs.push({
            part,
            nodeId,
            where,
            language,
            fields: pieces.slice(i, i + JOB_FIELDS_MAX).map((p, k) => ({ ...p, key: `k${k + 1}` }))
          });
    }
  }
  return { jobs, seo, skipped };
}
