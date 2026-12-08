/**
 * What a History step changed, in the editor's words, for reviewing an earlier AI turn (issue 164): each document the
 * step wrote is named by what it holds (a page by its title, the site settings, the header), and each property that
 * changed there by the name the Inspector gives it, with the value it had and the value it was given.
 */
import type { AiTurnRow, AiTurnRowKind, ChatChange, StepChange } from '@shared/api';
import type { GraphNode, NodeTree, ProjectState, SiteDoc } from '@shared/types';
import { keptPublishedAddresses } from '@shared/collections';
import { displayName } from '@engine/tree';
import { codeImports } from '@engine/code-imports';
import { publicUrl } from '@shared/public-url';
import { BRIEF_FILE } from '@shared/brief';
import { HANDOVER_FILE } from '@shared/handover-note';
import { isNotFoundTextKey } from '@shared/visitor-text';
import { TASKS_FILE } from '@shared/tasks';
import { AUTHORS_FILE } from '@shared/authors';
import { NOTE_CHANGE_SCHEMA } from '@shared/live/notes';
import { endpointRoute, isApiEndpointFile } from '@shared/endpoints';
import { ENV_DECLARATIONS_FILE, ENV_NAMES_FILE } from '@shared/endpoint-env';
import {
  CUSTOM_SOURCE_RE,
  DOC_DIR,
  MANIFEST_FILE,
  collectionDocPath,
  collectionPathOf,
  componentDocPath,
  converterPathOf,
  entryDocPath,
  sourceDocPath,
  sourcePathOf
} from './documents';

/** A document's two versions: absent (null) when the step added or deleted it. Each is the parsed document. */
export interface DocVersions {
  path: string;
  before: unknown;
  after: unknown;
}

/** Changes listed for one document before the rest are summed up in one line. */
const MAX_PER_DOC = 12;

export const PAGE_DOC = new RegExp(`^${DOC_DIR}/pages/([^/]+)\\.json$`);
export const COMPONENT_DOC = new RegExp(`^${DOC_DIR}/components/([^/]+)/component\\.json$`);

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => !!v && typeof v === 'object' && !Array.isArray(v);
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const clip = (s: string) => (s.length > 120 ? `${s.slice(0, 119)}…` : s);
const words = (v: unknown): string | undefined => (typeof v === 'string' && v.trim() ? clip(v.replace(/\s+/g, ' ').trim()) : undefined);

/** One value as it is shown: text as written, a yes or no, a number. Undefined for none, or one with no single value. */
function shown(v: unknown): string | undefined {
  if (typeof v === 'string') return v === '' ? undefined : clip(v);
  if (typeof v === 'boolean') return v ? 'Yes' : 'No';
  if (typeof v === 'number' && Number.isFinite(v)) return String(v);
  return undefined;
}

/** A property's change from `a` to `b`, with its values when each is one; null when it did not change. */
function valueChange(owner: string, property: string, a: unknown, b: unknown): StepChange | null {
  const none = (v: unknown) => v === undefined || v === null || v === '';
  if (same(a, b) || (none(a) && none(b))) return null;
  const [before, after] = [shown(a), shown(b)];
  // A value with no single form (a list, an image) is said to have changed, never shown as a different one.
  // So is one whose two values only differ past what is shown of them.
  if ((!none(a) && before === undefined) || (!none(b) && after === undefined) || before === after)
    return { owner, property, change: 'changed' };
  return {
    owner,
    property,
    change: before === undefined ? 'added' : after === undefined ? 'removed' : 'changed',
    ...(before !== undefined ? { before } : {}),
    ...(after !== undefined ? { after } : {})
  };
}

const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;

/** What the text or label an element shows says, when it is plain text. */
function nodeText(n: GraphNode): unknown {
  if (n.kind === 'text') return n.rich ? undefined : n.text;
  if (n.kind === 'link') return n.label;
  return undefined;
}

/** A list item's name: its label or title, the way the Inspector's list rows name it. */
const itemName = (item: unknown) =>
  isObj(item) ? (words(item.label) ?? words(item.title) ?? words(item.text) ?? words(item.name)) : undefined;

/**
 * What changed in a tree of elements (a page's content, the header or footer): an element's text with its two
 * values, a list item added or removed by its name (a menu link), a property's value, and how many elements were
 * added, removed or otherwise changed. `state` names components and their properties.
 */
function treeChanges(owner: string, a: NodeTree | undefined, b: NodeTree | undefined, state: ProjectState): StepChange[] {
  const before = isObj(a?.nodes) ? (a.nodes as Record<string, GraphNode>) : {};
  const after = isObj(b?.nodes) ? (b.nodes as Record<string, GraphNode>) : {};
  const out: StepChange[] = [];
  let added = 0;
  let removed = 0;
  let other = 0;
  for (const id of Object.keys(after)) if (!Object.hasOwn(before, id)) added++;
  for (const id of Object.keys(before)) if (!Object.hasOwn(after, id)) removed++;
  for (const id of Object.keys(after)) {
    const [x, y] = [before[id], after[id]];
    if (!x || !isObj(y) || same(x, y)) continue;
    const name = displayName(state, y as GraphNode);
    let said = false;
    const text = valueChange(owner, name, nodeText(x), nodeText(y));
    if (text) {
      out.push(text);
      said = true;
    }
    if (x.kind === 'instance' && y.kind === 'instance' && isObj(x.props) && isObj(y.props)) {
      const schemas = state.components[y.definitionId]?.properties ?? {};
      for (const key of new Set([...Object.keys(x.props), ...Object.keys(y.props)])) {
        const [p, q] = [x.props[key], y.props[key]];
        if (same(p, q)) continue;
        const schema = Object.hasOwn(schemas, key) ? schemas[key] : undefined;
        const label = schema?.label || key;
        said = true;
        if (Array.isArray(p) || Array.isArray(q)) {
          const [ps, qs] = [Array.isArray(p) ? p : [], Array.isArray(q) ? q : []];
          const keys = (list: unknown[]) => new Set(list.map((i) => JSON.stringify(i)));
          const [pk, qk] = [keys(ps), keys(qs)];
          const item = (schema?.type === 'list' && schema.itemLabel) || label;
          const goneNames = ps.filter((i) => !qk.has(JSON.stringify(i))).map(itemName);
          const comeNames = qs.filter((i) => !pk.has(JSON.stringify(i))).map(itemName);
          const [gone, come] = [new Set(goneNames), new Set(comeNames)];
          // An item edited in place keeps its name: it is one item changed, not one removed and one added.
          const added = comeNames.filter((n): n is string => !!n && !gone.has(n));
          const dropped = goneNames.filter((n): n is string => !!n && !come.has(n));
          for (const n of added) out.push({ owner, property: item, change: 'added', after: n });
          for (const n of dropped) out.push({ owner, property: item, change: 'removed', before: n });
          const edited = Math.max(comeNames.length - added.length, goneNames.length - dropped.length);
          if (edited) out.push({ owner, property: label, change: 'changed', detail: `${plural(edited, 'item')} changed` });
          // The same items in another order.
          else if (!added.length && !dropped.length) out.push({ owner, property: label, change: 'changed', detail: 'Order changed' });
          continue;
        }
        out.push(valueChange(owner, label, p, q) ?? { owner, property: label, change: 'changed' });
      }
    }
    if (!said) other++;
  }
  // Sections moved on the page, the same ones still there.
  if (!added && !removed && !same(a?.rootIds, b?.rootIds))
    out.push({ owner, property: 'Sections', change: 'changed', detail: 'Order changed' });
  const counts = [
    added && `${plural(added, 'element')} added`,
    removed && `${plural(removed, 'element')} removed`,
    other && `${plural(other, 'element')} changed`
  ].filter(Boolean);
  if (counts.length) out.push({ owner, property: 'Content', change: 'changed', detail: counts.join(', ') });
  return out;
}

const PAGE_FIELDS: Array<[string, (p: Obj) => unknown]> = [
  ['Title', (p) => p.title],
  ['Address', (p) => p.route],
  ['Menu label', (p) => p.navLabel],
  ['Browser title', (p) => (isObj(p.seo) ? p.seo.title : undefined)],
  ['Description', (p) => (isObj(p.seo) ? p.seo.description : undefined)],
  ['Shows the header', (p) => p.showHeader],
  ['Shows the footer', (p) => p.showFooter],
  // Unset loads the site's scripts.
  ['Prefers static HTML', (p) => p.preferStaticHtml === true],
  // Unset is published.
  ['Draft', (p) => p.draft === true],
  ['Language', (p) => p.language]
];

/**
 * What the rest of a step tells one of its documents (#2275): `names`, the name of each definition the step wrote, as
 * it wrote it; `placed`, the theme definitions the step brought in for a section it placed (with the definitions those
 * need), which that placement says.
 */
export interface StepContext {
  names: ReadonlyMap<string, string>;
  placed: ReadonlySet<string>;
}
const NO_CONTEXT: StepContext = { names: new Map(), placed: new Set() };

/** Every definition an element placed in a document names, at any depth. */
function placedIn(doc: unknown, out: Set<string>): void {
  if (Array.isArray(doc)) for (const v of doc) placedIn(v, out);
  else if (isObj(doc)) {
    if (doc.kind === 'instance' && typeof doc.definitionId === 'string') out.add(doc.definitionId);
    for (const v of Object.values(doc)) placedIn(v, out);
  }
}

/** The context `docs` give each other: see StepContext. */
function stepContext(docs: DocVersions[]): StepContext {
  const names = new Map<string, string>();
  const added = new Map<string, Obj>();
  const used = new Set<string>();
  for (const { path, before, after } of docs) {
    // Elements are placed on pages and in the header and footer; nothing else a step writes places one.
    if (PAGE_DOC.test(path) && isObj(after)) placedIn(after.nodes, used);
    if (path === `${DOC_DIR}/site.json` && isObj(after)) placedIn(after.shell, used);
    if (!COMPONENT_DOC.test(path)) continue;
    const def = isObj(after) ? after : isObj(before) ? before : null;
    if (def && typeof def.id === 'string' && typeof def.name === 'string') names.set(def.id, def.name);
    if (before === null && isObj(after) && after.owner === 'theme' && typeof after.id === 'string') added.set(after.id, after);
  }
  // A theme definition brought in counts as placed when an element the step placed names it, or one placed needs it.
  const placed = new Set<string>();
  const take = (id: string) => {
    const def = added.get(id);
    if (!def || placed.has(id)) return;
    placed.add(id);
    for (const dep of Array.isArray(def.dependencies) ? def.dependencies : []) if (typeof dep === 'string') take(dep);
  };
  for (const id of used) take(id);
  return { names, placed };
}

/**
 * A new page's sections, in page order, each by the name the editor gives it (#2275): the step's own name for a
 * definition it wrote, so a later rename or the turn taken back since doesn't change what it said.
 */
function sectionsAdded(owner: string, page: Obj, state: ProjectState, names: ReadonlyMap<string, string>): StepChange[] {
  const nodes = isObj(page.nodes) ? (page.nodes as Record<string, GraphNode>) : {};
  const roots = Array.isArray(page.rootIds) ? page.rootIds : [];
  return roots.flatMap((id): StepChange[] => {
    const n = typeof id === 'string' && Object.hasOwn(nodes, id) ? nodes[id] : undefined;
    if (!isObj(n)) return [];
    const recorded = n.kind === 'instance' && !n.name ? names.get(n.definitionId) : undefined;
    return [{ owner, property: 'Section', change: 'added', after: recorded ?? displayName(state, n) }];
  });
}

function pageChanges(a: Obj | null, b: Obj | null, state: ProjectState, names: ReadonlyMap<string, string>): StepChange[] {
  const owner = words((b ?? a)?.title) ?? 'A page';
  if (!a)
    return [
      { owner, property: 'Page', change: 'added', ...(typeof b?.route === 'string' ? { after: b.route } : {}) },
      ...(b ? sectionsAdded(owner, b, state, names) : [])
    ];
  if (!b) return [{ owner, property: 'Page', change: 'removed', ...(typeof a.route === 'string' ? { before: a.route } : {}) }];
  const out = PAGE_FIELDS.map(([name, read]) => valueChange(owner, name, read(a), read(b))).filter((c): c is StepChange => !!c);
  const seo = (p: Obj) => (isObj(p.seo) ? { ...p.seo, title: undefined, description: undefined } : p.seo);
  if (!same(seo(a), seo(b))) out.push({ owner, property: 'Sharing and search', change: 'changed' });
  if (!same(a.rootIds, b.rootIds) || !same(a.nodes, b.nodes))
    out.push(...treeChanges(owner, a as unknown as NodeTree, b as unknown as NodeTree, state));
  return out;
}

/** Whether every piece of visitor text that changed, in any language, is the not-found page's. */
function notFoundWordingOnly(a: unknown, b: unknown): boolean {
  const all = (v: unknown) => (isObj(v) ? (v as Record<string, unknown>) : {});
  const [x, y] = [all(a), all(b)];
  const changed: string[] = [];
  for (const code of new Set([...Object.keys(x), ...Object.keys(y)])) {
    const [p, q] = [all(x[code]), all(y[code])];
    for (const key of new Set([...Object.keys(p), ...Object.keys(q)])) if (!same(p[key], q[key])) changed.push(key);
  }
  return changed.length > 0 && changed.every(isNotFoundTextKey);
}

const SITE_FIELDS: Array<[string, string]> = [
  ['name', 'Site name'],
  ['description', 'Description'],
  ['language', 'Language'],
  ['direction', 'Text direction'],
  ['baseUrl', 'Website address'],
  ['notFoundSearch', 'Not-found search box']
];

/** Null when all that changed is the page order gaining or losing a page, which that page's own document says (#2275). */
function siteChanges(a: Obj, b: Obj, state: ProjectState): StepChange[] | null {
  const owner = 'Site settings';
  const out = SITE_FIELDS.map(([key, name]) => valueChange(owner, name, a[key], b[key])).filter((c): c is StepChange => !!c);
  if (!same(a.favicon, b.favicon)) out.push({ owner, property: 'Site icon', change: 'changed' });
  if (!same(a.socialImage, b.socialImage)) out.push({ owner, property: 'Sharing image', change: 'changed' });
  if (!same(a.search, b.search)) out.push({ owner, property: 'Site search', change: 'changed' });
  if (!same(a.notFoundLinks, b.notFoundLinks)) out.push({ owner, property: 'Not-found recovery links', change: 'changed' });
  if (!same(a.verification, b.verification)) out.push({ owner, property: 'Search engine verification', change: 'changed' });
  if (!same(a.siteText, b.siteText)) out.push({ owner, property: 'Site name and description in other languages', change: 'changed' });
  if (!same(a.integrations, b.integrations)) out.push({ owner, property: 'Integrations', change: 'changed' });
  if (a.homePageId !== b.homePageId) out.push({ owner, property: 'Home page', change: 'changed' });
  if (!same(a.pageOrder, b.pageOrder)) {
    const [p, q] = [Array.isArray(a.pageOrder) ? a.pageOrder : [], Array.isArray(b.pageOrder) ? b.pageOrder : []];
    // A page added or removed is said by its own document; only a new order is news here, and so is a page added
    // anywhere but at the end.
    const kept = (x: unknown[], y: unknown[]) => x.filter((id) => y.includes(id));
    const stayed = kept(q, p);
    if (!same(kept(p, q), stayed) || !same(q.slice(0, stayed.length), stayed))
      out.push({ owner, property: 'Page order', change: 'changed' });
  }
  if (!same(a.redirects, b.redirects)) out.push({ owner, property: 'Old addresses', change: 'changed' });
  if (!same(a.visitorText, b.visitorText))
    out.push({
      owner,
      property: notFoundWordingOnly(a.visitorText, b.visitorText) ? 'Not-found page wording' : 'Site wording',
      change: 'changed'
    });
  if (!same(a.deployTarget, b.deployTarget)) out.push({ owner, property: 'Deployment', change: 'changed' });
  if (!same(a.storefront, b.storefront)) out.push({ owner, property: 'Storefront', change: 'changed' });
  if (!same(a.languageSelector, b.languageSelector)) out.push({ owner, property: 'Language selector', change: 'changed' });
  const shell = (s: Obj, part: 'header' | 'footer') =>
    isObj(s.shell) && isObj(s.shell[part]) ? (s.shell[part] as unknown as NodeTree) : undefined;
  for (const [part, name] of [
    ['header', 'Header'],
    ['footer', 'Footer']
  ] as const)
    if (!same(shell(a, part), shell(b, part))) out.push(...treeChanges(name, shell(a, part), shell(b, part), state));
  if (!out.length && !same(a.pageOrder, b.pageOrder) && same({ ...a, pageOrder: undefined }, { ...b, pageOrder: undefined })) return null;
  return out;
}

/**
 * Whether a theme lock's change only pins what the step brought in of the same theme (#2275): a built-in section
 * placed for the first time is pinned as it is written, which is no change to the site's styles. A different theme,
 * or a pin changed or taken out, is.
 */
function pinsAdded(a: Obj, b: Obj, placed: ReadonlySet<string>): boolean {
  if (
    !isObj(a.theme) ||
    !isObj(a.components) ||
    !isObj(b.components) ||
    !same({ ...a, components: undefined }, { ...b, components: undefined })
  )
    return false;
  const [p, q] = [a.components, b.components];
  const added = Object.keys(q).filter((id) => !Object.hasOwn(p, id));
  return (
    added.length > 0 &&
    added.every((id) => placed.has(id) && isObj(q[id])) &&
    Object.keys(p).every((id) => Object.hasOwn(q, id) && same(p[id], q[id]))
  );
}

/**
 * What one document's change was, in the editor's words. Null when there is nothing to say of it apart from what
 * another document of the step says: a built-in section's definition and pin written the first time it is placed, or
 * a page added at the end of the page order. `context` is what the step's other documents say (see StepContext).
 */
export function docChanges(
  { path, before, after }: DocVersions,
  state: ProjectState,
  context: StepContext = NO_CONTEXT
): StepChange[] | null {
  const a = isObj(before) ? before : null;
  const b = isObj(after) ? after : null;
  if (PAGE_DOC.test(path)) return pageChanges(a, b, state, context.names);
  if (path === `${DOC_DIR}/site.json` && a && b) return siteChanges(a, b, state);
  const existence = (owner: string, property: string): StepChange[] => [
    { owner, property, change: !a && before === null ? 'added' : !b && after === null ? 'removed' : 'changed' }
  ];
  if (path === `${DOC_DIR}/tokens.json`) return existence('Site styles', 'Colors, fonts and spacing');
  if (path === `${DOC_DIR}/theme-lock.json`) return a && b && pinsAdded(a, b, context.placed) ? null : existence('Site styles', 'Theme');
  if (path === MANIFEST_FILE) return existence('Project', 'Project details');
  // The brief's text is the author's own: History names the field that changed, never what it says.
  if (path === BRIEF_FILE) {
    const text = (d: Obj | null, f: string) => (typeof d?.[f] === 'string' ? (d[f] as string) : '');
    const fields: Array<[string, string]> = [
      ['description', 'Description'],
      ['notes', 'Working notes']
    ];
    const out = fields
      .filter(([f]) => text(a, f) !== text(b, f))
      .map(([f, property]): StepChange => ({
        owner: 'Project brief',
        property,
        change: !text(a, f) ? 'added' : !text(b, f) ? 'removed' : 'changed'
      }));
    return out.length ? out : existence('Project brief', 'Details');
  }
  if (path === TASKS_FILE) return taskChanges(a, b);
  if (path === HANDOVER_FILE) return existence('Project', 'Handover note');
  // The site's authors (#4325), each by name: added, removed, or its profile changed.
  if (path === AUTHORS_FILE) {
    const profiles = (d: Obj | null) =>
      new Map(
        Object.values(isObj(d?.authors) ? d.authors : {}).flatMap((x) => (isObj(x) && typeof x.id === 'string' ? [[x.id, x] as const] : []))
      );
    // A profile is the same whatever order its fields are stored in; a list (its profile links) keeps its order.
    const sorted = (v: unknown): unknown =>
      Array.isArray(v)
        ? v.map(sorted)
        : isObj(v)
          ? Object.fromEntries(
              Object.keys(v)
                .sort()
                .map((k) => [k, sorted(v[k])])
            )
          : v;
    const [p, q] = [profiles(a), profiles(b)];
    const out: StepChange[] = [];
    for (const [id, x] of q)
      if (!p.has(id)) out.push({ owner: 'Authors', property: 'Author', change: 'added', after: words(x.name) ?? id });
      else if (JSON.stringify(sorted(p.get(id))) !== JSON.stringify(sorted(x)))
        out.push({ owner: words(x.name) ?? id, property: 'Author profile', change: 'changed' });
    for (const [id, x] of p)
      if (!q.has(id)) out.push({ owner: 'Authors', property: 'Author', change: 'removed', before: words(x.name) ?? id });
    return out.length ? out : existence('Authors', 'Author directory');
  }
  if (path === `${DOC_DIR}/assets.json`) {
    const names = (d: Obj | null) =>
      new Map(
        Object.values(isObj(d?.assets) ? d.assets : {}).flatMap((x) =>
          isObj(x) && typeof x.id === 'string' ? [[x.id, words(x.name) ?? x.id] as const] : []
        )
      );
    const [p, q] = [names(a), names(b)];
    const out: StepChange[] = [];
    for (const [id, name] of q) if (!p.has(id)) out.push({ owner: 'Library', property: 'File', change: 'added', after: name });
    for (const [id, name] of p) if (!q.has(id)) out.push({ owner: 'Library', property: 'File', change: 'removed', before: name });
    return out.length ? out : existence('Library', 'Image and file details');
  }
  const component = path.match(COMPONENT_DOC);
  // The placement that brought it in says it.
  if (component && before === null && b?.owner === 'theme' && typeof b.id === 'string' && context.placed.has(b.id)) return null;
  if (component) return existence(words((b ?? a)?.name) ?? component[1], 'Component');
  if (CUSTOM_SOURCE_RE.test(path))
    return existence(
      Object.values(state.components).find((d) => d.sourcePath === path)?.name ??
        path
          .split('/')
          .at(-1)!
          .replace(/\.svelte$/, ''),
      'Component code'
    );
  const collection = collectionPathOf(path);
  if (collection)
    return existence(
      words((b ?? a)?.title) ?? words((b ?? a)?.name) ?? collection.entryId ?? collection.collectionId,
      collection.entryId ? 'Entry' : 'Collection'
    );
  const source = sourcePathOf(path);
  if (source !== null) return existence(words((b ?? a)?.name) ?? source, 'External source');
  return existence(path, 'File');
}

/**
 * How the project's to-do list changed (#1927): how many tasks were added, removed, ticked off, opened again or edited,
 * and whether they were reordered. Like the brief, never what a task says or where it leads.
 */
function taskChanges(a: Obj | null, b: Obj | null): StepChange[] {
  const items = (d: Obj | null) => new Map((Array.isArray(d?.items) ? d.items : []).filter(isObj).map((t) => [String(t.id), t] as const));
  const [p, q] = [items(a), items(b)];
  const owner = 'Project tasks';
  const count = (n: number) => (n === 1 ? '1 task' : `${n} tasks`);
  const out: StepChange[] = [];
  const added = [...q.keys()].filter((id) => !p.has(id)).length;
  const removed = [...p.keys()].filter((id) => !q.has(id)).length;
  const kept = [...q.keys()].filter((id) => p.has(id));
  const was = (id: string, f: string) => JSON.stringify(p.get(id)![f] ?? null) !== JSON.stringify(q.get(id)![f] ?? null);
  const done = kept.filter((id) => was(id, 'done') && q.get(id)!.done === true).length;
  const reopened = kept.filter((id) => was(id, 'done') && q.get(id)!.done !== true).length;
  const edited = kept.filter((id) => was(id, 'title') || was(id, 'note') || was(id, 'target')).length;
  if (added) out.push({ owner, property: added === 1 ? 'Task' : count(added), change: 'added' });
  if (removed) out.push({ owner, property: removed === 1 ? 'Task' : count(removed), change: 'removed' });
  if (done) out.push({ owner, property: 'Done', change: 'changed', detail: `${count(done)} ticked off` });
  if (reopened) out.push({ owner, property: 'Done', change: 'changed', detail: `${count(reopened)} to do again` });
  if (edited) out.push({ owner, property: edited === 1 ? 'Task' : count(edited), change: 'changed' });
  const order = (m: Map<string, Obj>, other: Map<string, Obj>) => [...m.keys()].filter((id) => other.has(id));
  if (JSON.stringify(order(p, q)) !== JSON.stringify(order(q, p))) out.push({ owner, property: 'Order', change: 'changed' });
  return out.length ? out : [{ owner, property: 'To-do list', change: !a ? 'added' : !b ? 'removed' : 'changed' }];
}

/** What a document holds, by name, when nothing more can be said of how it changed. */
function docOwner({ path, before, after }: DocVersions): string {
  const doc = isObj(after) ? after : isObj(before) ? before : null;
  if (PAGE_DOC.test(path)) return words(doc?.title) ?? 'A page';
  if (path === `${DOC_DIR}/site.json`) return 'Site settings';
  return words(doc?.name) ?? words(doc?.title) ?? path;
}

/**
 * What a History step changed across its documents, each document's list capped and the rest summed up. A document
 * whose change has no words here (its versions are not in the form the editor writes, or differ only in ways no row
 * names) is still listed, as changed; one whose change another of the step's documents says (see docChanges) is not.
 */
export function stepChanges(docs: DocVersions[], state: ProjectState): StepChange[] {
  const out: StepChange[] = [];
  const context = stepContext(docs);
  for (const d of docs) {
    let list: StepChange[] | null;
    try {
      list = docChanges(d, state, context);
    } catch {
      list = [];
    }
    if (list === null) continue;
    if (!list.length)
      list = [{ owner: docOwner(d), property: 'Details', change: d.before === null ? 'added' : d.after === null ? 'removed' : 'changed' }];
    out.push(...list.slice(0, MAX_PER_DOC));
    if (list.length > MAX_PER_DOC)
      out.push({ owner: list[0].owner, property: 'Other changes', change: 'changed', detail: `${list.length - MAX_PER_DOC} more` });
  }
  return out;
}

/**
 * One change of an AI turn as its card lists it (#4549, AiTurnRow), with what it is made of: the documents it puts back
 * when it is undone on its own (`paths`), the project files (`files`, an API endpoint's), and the turn's pinned notes.
 */
export interface TurnRowPlan extends AiTurnRow {
  paths: string[];
  files: string[];
  notes: boolean;
}

/** The key of a change that is a project file an AI run wrote (#1974), told apart from a document's path. */
const fileKey = (path: string) => `file:${path}`;
/** The key of the turn's pinned notes (#2000). */
export const NOTES_KEY = 'notes';

/** What a document of these kinds is called on a card, whatever changed in it. */
const FIXED_NAMES: Record<string, [AiTurnRowKind, string, ChatChange['view']?]> = {
  [`${DOC_DIR}/site.json`]: ['site', 'Site settings', { kind: 'siteSettings', group: 'details' }],
  [`${DOC_DIR}/tokens.json`]: ['styles', 'Site styles', { kind: 'siteStyles', section: 'tok-basics' }],
  [`${DOC_DIR}/theme-lock.json`]: ['styles', 'Site styles', { kind: 'siteStyles', section: 'tok-basics' }],
  [`${DOC_DIR}/assets.json`]: ['library', 'Library', { kind: 'assets' }],
  [MANIFEST_FILE]: ['project', 'Project details', { kind: 'brief' }],
  [BRIEF_FILE]: ['project', 'Project brief', { kind: 'brief' }],
  [HANDOVER_FILE]: ['project', 'Handover note', { kind: 'brief', field: 'handover' }],
  [TASKS_FILE]: ['project', 'To-do list', { kind: 'tasks' }],
  [AUTHORS_FILE]: ['project', 'Authors']
};

/**
 * An AI turn's changes, one row each (#4549), from its History step's documents (`docs`, each parsed), the project
 * files it wrote (`files`, each version's text, null for none) and its pinned notes (`notes`, sideChanges' rows for
 * them). A row is one document, as History puts documents back whole, but for a code component, whose definition and
 * code go together (one can't be put back without the other), and an external source with its converter. `skip` are
 * documents whose change is no row of the turn's (a page whose translation review alone it flagged, #2127).
 *
 * A document whose change another document of the step says (a theme component an element it placed brought in, a
 * page's place in the page order, a theme pin) is no row: `silent` lists those, which only taking the whole turn back
 * puts back.
 */
export function turnRows(
  docs: DocVersions[],
  files: Record<string, { before: string | null; after: string | null }>,
  notes: StepChange[],
  state: ProjectState,
  skip: ReadonlySet<string> = new Set()
): { rows: TurnRowPlan[]; silent: string[] } {
  const context = stepContext(docs);
  const byPath = new Map(docs.map((d) => [d.path, d]));
  const taken = new Set<string>();
  const rows: TurnRowPlan[] = [];
  const silent: string[] = [];
  /** A code component's definition, as the step has it, else as the project has it now. */
  const defOf = (path: string): Obj | null => {
    const d = byPath.get(path);
    const doc = isObj(d?.after) ? d.after : isObj(d?.before) ? d.before : null;
    if (doc) return doc;
    const id = path.match(COMPONENT_DOC)?.[1];
    const now = id ? state.components[id] : undefined;
    return now ? (now as unknown as Obj) : null;
  };
  /** The definition document whose code is at `path`: one of the step's, else one of the project's. */
  const ownerOf = (path: string): string | null => {
    for (const d of docs) {
      if (!COMPONENT_DOC.test(d.path)) continue;
      const v = [d.before, d.after].find((x) => isObj(x) && x.sourcePath === path);
      if (v) return d.path;
    }
    const def = Object.values(state.components).find((x) => x.sourcePath === path);
    return def ? componentDocPath(def.id) : null;
  };
  const change = (list: DocVersions[]): AiTurnRow['change'] =>
    list.every((d) => d.before === null) ? 'added' : list.every((d) => d.after === null) ? 'removed' : 'changed';
  const textOf = (v: unknown) => (typeof v === 'string' ? v : '');
  for (const d of docs) {
    if (taken.has(d.path) || skip.has(d.path)) continue;
    // A row's documents: a code component's definition and code, a source's settings and converter, or the one.
    let group = [d];
    let key = d.path;
    const code = CUSTOM_SOURCE_RE.test(d.path) ? ownerOf(d.path) : null;
    const component = d.path.match(COMPONENT_DOC)?.[1] ?? code?.match(COMPONENT_DOC)?.[1];
    if (component) {
      const defPath = componentDocPath(component);
      const sourcePath = defOf(defPath)?.sourcePath;
      key = defPath;
      group = [defPath, typeof sourcePath === 'string' ? sourcePath : null]
        .flatMap((p) => (p && byPath.has(p) && !skip.has(p) ? [byPath.get(p)!] : []))
        .filter((x, i, all) => all.indexOf(x) === i);
      if (!group.length) group = [d];
      if (!group.some((x) => x.path === defPath)) key = group[0].path;
    }
    const source = sourcePathOf(d.path) ?? converterPathOf(d.path);
    if (source !== null) {
      key = sourceDocPath(source);
      group = docs.filter((x) => !skip.has(x.path) && (sourcePathOf(x.path) ?? converterPathOf(x.path)) === source);
      if (!group.some((x) => x.path === key)) key = group[0].path;
    }
    for (const x of group) taken.add(x.path);
    const said = group.flatMap((x) => {
      let list: StepChange[] | null;
      try {
        list = docChanges(x, state, context);
      } catch {
        list = [];
      }
      if (list === null) return [];
      return list.length
        ? list
        : [
            {
              owner: docOwner(x),
              property: 'Details',
              change: x.before === null ? 'added' : x.after === null ? 'removed' : 'changed'
            } as StepChange
          ];
    });
    // Said by another document of the step: put back only with the whole turn.
    if (!said.length) {
      silent.push(...group.map((x) => x.path));
      continue;
    }
    const changes =
      said.length > MAX_PER_DOC
        ? [
            ...said.slice(0, MAX_PER_DOC),
            { owner: said[0].owner, property: 'Other changes', change: 'changed' as const, detail: `${said.length - MAX_PER_DOC} more` }
          ]
        : said;
    const primary = group.find((x) => x.path === key) ?? group[0];
    const doc = isObj(primary.after) ? primary.after : isObj(primary.before) ? primary.before : null;
    const there = group.some((x) => x.after !== null);
    let kind: AiTurnRowKind = 'project';
    let name = docOwner(primary);
    let target: ChatChange | undefined;
    const page = key.match(PAGE_DOC)?.[1];
    const fixed = FIXED_NAMES[key];
    const collection = collectionPathOf(key);
    const codeDoc = group.find((x) => CUSTOM_SOURCE_RE.test(x.path) || converterPathOf(x.path) !== null);
    if (page) {
      kind = 'page';
      name = words(doc?.title) ?? 'A page';
      if (there) target = { label: name, pageId: page };
    } else if (component) {
      const def = defOf(componentDocPath(component));
      kind = codeDoc || typeof def?.sourcePath === 'string' ? 'code' : 'component';
      name = words(def?.name) ?? component;
      if (there) target = { label: name, definitionId: component, owner: { kind: 'component', id: component } };
    } else if (source !== null) {
      kind = 'source';
      const settings = byPath.get(sourceDocPath(source));
      const named = isObj(settings?.after) ? settings.after : isObj(settings?.before) ? settings.before : null;
      name = words(named?.name) ?? words(state.sources?.[source]?.name) ?? source;
    } else if (collection) {
      kind = collection.entryId ? 'entry' : 'collection';
      name = words(doc?.title) ?? words(doc?.name) ?? collection.entryId ?? collection.collectionId;
      if (there)
        target = { label: name, collectionId: collection.collectionId, ...(collection.entryId ? { entryId: collection.entryId } : {}) };
    } else if (fixed) {
      [kind, name] = fixed;
      if (fixed[2]) target = { label: name, view: fixed[2] };
    }
    rows.push({
      key,
      kind,
      name,
      change: change(group),
      changes,
      ...(codeDoc ? { text: { before: textOf(codeDoc.before), after: textOf(codeDoc.after) } } : {}),
      ...(target ? { target } : {}),
      paths: group.map((x) => x.path),
      files: [],
      notes: false
    });
  }
  // The project files it wrote (an API endpoint's code, the environment variables it declares), each a row.
  for (const [path, f] of Object.entries(files)) {
    if (f.before === f.after) continue;
    const said = fileChange(path, f.before === null ? 'added' : f.after === null ? 'removed' : 'changed');
    const endpoint = isApiEndpointFile(path);
    rows.push({
      key: fileKey(path),
      kind: 'endpoint',
      name: said.owner,
      change: said.change,
      changes: [said],
      // An endpoint's code is shown; the environment's files are named only.
      ...(endpoint ? { text: { before: f.before ?? '', after: f.after ?? '' } } : {}),
      ...(endpoint && f.after !== null
        ? {
            target: {
              label: said.owner,
              view: { kind: 'siteSettings' as const, group: 'deployment' as const, section: 'site-endpoints' as const }
            }
          }
        : {}),
      paths: [],
      files: [path],
      notes: false
    });
  }
  if (notes.length)
    rows.push({
      key: NOTES_KEY,
      kind: 'notes',
      name: 'Pinned notes',
      change: 'changed',
      changes: notes,
      paths: [],
      files: [],
      notes: true
    });
  return { rows, silent };
}

/** A project file an AI run wrote (#1974), named by what it is: an endpoint by its route. */
function fileChange(path: string, change: StepChange['change']): StepChange {
  if (isApiEndpointFile(path)) return { owner: `API endpoint ${endpointRoute(path)}`, property: 'Code', change };
  if (path === ENV_NAMES_FILE) return { owner: 'Environment variables', property: 'Names', change };
  if (path === ENV_DECLARATIONS_FILE) return { owner: 'Environment variables', property: 'Declarations', change };
  return { owner: path, property: 'File', change };
}

/**
 * What a History step did besides its documents: the project files an AI run wrote (#1974), each named by what it is,
 * an endpoint by its route; and the pinned notes it pinned, resolved or reopened (#2000), counted the way the to-do
 * list is, in the direction the step makes them (`notesBack`: a step that takes a turn back takes them back).
 */
export function sideChanges(step: {
  files?: Record<string, { before: string | null; after: string | null }>;
  notes?: unknown;
  notesBack?: true;
}): StepChange[] {
  const out: StepChange[] = [];
  for (const [path, f] of Object.entries(step.files ?? {})) {
    if (!f || f.before === f.after) continue;
    out.push(fileChange(path, f.before === null ? 'added' : f.after === null ? 'removed' : 'changed'));
  }
  const notes = (Array.isArray(step.notes) ? step.notes : []).flatMap((c) => {
    const r = NOTE_CHANGE_SCHEMA.safeParse(c);
    return r.success ? [r.data] : [];
  });
  const back = step.notesBack === true;
  const owner = 'Pinned notes';
  const count = (n: number) => (n === 1 ? '1 note' : `${n} notes`);
  const pinned = notes.filter((c) => c.kind === 'pin').length;
  // A resolve taken back reopens the note, and a reopen taken back resolves it.
  const resolved = notes.filter((c) => c.kind === 'resolve' && c.resolved !== back).length;
  const reopened = notes.filter((c) => c.kind === 'resolve' && c.resolved === back).length;
  if (pinned) out.push({ owner, property: pinned === 1 ? 'Note' : count(pinned), change: back ? 'removed' : 'added' });
  if (resolved) out.push({ owner, property: 'Resolved', change: 'changed', detail: `${count(resolved)} resolved` });
  if (reopened) out.push({ owner, property: 'Resolved', change: 'changed', detail: `${count(reopened)} reopened` });
  return out;
}

/** An address the site answers, written the one way routes are: with a slash at each end. */
export const asRoute = (path: string) => `/${path.replace(/^\/+|\/+$/g, '')}/`.replace(/^\/\/$/, '/');

/** Every address the site answers: its pages' routes and the old addresses kept for them. */
export function siteAddresses(state: ProjectState): Set<string> {
  const out = new Set<string>();
  for (const p of Object.values(state.pages)) if (typeof p.route === 'string') out.add(asRoute(p.route));
  for (const r of Array.isArray(state.site.redirects) ? state.site.redirects : [])
    if (typeof r?.from === 'string') out.add(asRoute(r.from));
  // And those exports delivered for pages that have left them, which the site keeps working too (#1382).
  for (const r of keptPublishedAddresses(state)) out.add(asRoute(r.from));
  return out;
}

/** The site's public URLs that a typed link can name one of its own addresses by: each site settings' given. */
export function siteBases(...sites: Array<Pick<SiteDoc, 'baseUrl'> | null | undefined>): URL[] {
  const out = new Map<string, URL>();
  for (const site of sites) {
    const base = site ? publicUrl(site) : undefined;
    if (!base) continue;
    try {
      const u = new URL(base);
      out.set(u.href, u);
    } catch {
      // Not a URL: it names no address.
    }
  }
  return [...out.values()];
}

/**
 * The site addresses a typed web address opens, on each of the site's own public URLs `bases` it is on: as routes,
 * lowercased, the way a static host serves them ("/winter/index.html" is "/winter/"). Empty for any other address.
 */
export function ownAddresses(target: string, bases: readonly URL[]): string[] {
  let url: URL;
  try {
    url = new URL(target);
  } catch {
    return [];
  }
  const out: string[] = [];
  for (const base of bases) {
    if (url.origin !== base.origin) continue;
    const prefix = base.pathname.replace(/\/+$/, '');
    if (prefix && url.pathname !== prefix && !url.pathname.startsWith(`${prefix}/`)) continue;
    let path = url.pathname.slice(prefix.length) || '/';
    try {
      path = decodeURI(path);
    } catch {
      // Kept as typed: a malformed escape names no page.
    }
    out.push(asRoute(path.replace(/\/index\.html$/i, '/')).toLowerCase());
  }
  return out;
}

/** The first site address a typed web address opens (see ownAddresses), or null. */
export const ownAddress = (target: string, bases: readonly URL[]): string | null => ownAddresses(target, bases)[0] ?? null;

/**
 * The links a document holds into what a turn made, counted by where they go: links to one of the pages `pageIds`,
 * and links typed as the site's own web address of one of `addresses` (lowercased routes). Counted per version, so a
 * change that adds one is told from one that only kept it.
 */
export function linksInto(
  doc: unknown,
  pageIds: ReadonlySet<string>,
  addresses: ReadonlySet<string>,
  bases: readonly URL[]
): Map<string, number> {
  const out = new Map<string, number>();
  const count = (to: string) => out.set(to, (out.get(to) ?? 0) + 1);
  const walk = (x: unknown) => {
    if (Array.isArray(x)) return x.forEach(walk);
    if (!isObj(x)) return;
    if (x.type === 'page' && typeof x.target === 'string' && pageIds.has(x.target)) count(`page:${x.target}`);
    else if (x.type === 'url' && typeof x.target === 'string' && addresses.size) {
      const to = ownAddresses(x.target, bases).find((a) => addresses.has(a));
      if (to) count(`url:${to}`);
    }
    for (const y of Object.values(x)) walk(y);
  };
  walk(doc);
  return out;
}

/**
 * Every placement of one of the components `defIds` in a document, by node ID, as text to compare versions by: the
 * placement with everything inside it (its slots' content too), which is what the component's design shows.
 */
export function placementsOf(doc: unknown, defIds: ReadonlySet<string>): Map<string, string> {
  const out = new Map<string, string>();
  if (!defIds.size) return out;
  const trees: Array<Record<string, unknown>> = [];
  const find = (x: unknown) => {
    if (Array.isArray(x)) return x.forEach(find);
    if (!isObj(x)) return;
    if (isObj(x.nodes)) trees.push(x.nodes);
    for (const y of Object.values(x)) find(y);
  };
  find(doc);
  for (const nodes of trees)
    for (const [id, n] of Object.entries(nodes)) {
      if (!isObj(n) || n.kind !== 'instance' || typeof n.definitionId !== 'string' || !defIds.has(n.definitionId)) continue;
      const inside: unknown[] = [];
      const seen = new Set<string>([id]);
      const queue = [n];
      while (queue.length) {
        const x = queue.shift()!;
        const kids = [
          ...(Array.isArray(x.children) ? x.children : []),
          ...Object.values(isObj(x.slots) ? x.slots : {}).flatMap((v) => (Array.isArray(v) ? v : []))
        ];
        for (const k of kids) {
          if (typeof k !== 'string' || seen.has(k) || !isObj(nodes[k])) continue;
          seen.add(k);
          inside.push(nodes[k]);
          queue.push(nodes[k] as Obj);
        }
      }
      out.set(id, JSON.stringify([n, ...inside]));
    }
  return out;
}

/**
 * Links typed as the site's own web address (https://books.example/staff-picks/) to one of `addresses` (lowercased
 * routes), wherever the site holds them: by where they are, and the document that holds them. Such a link names no
 * page, so nothing else notices when its page goes.
 */
export function ownUrlLinks(
  state: ProjectState,
  addresses: ReadonlySet<string>,
  bases: readonly URL[]
): Array<{ where: string; path: string; url: string }> {
  if (!addresses.size || !bases.length) return [];
  const out: Array<{ where: string; path: string; url: string }> = [];
  const walk = (x: unknown, where: string, path: string) => {
    if (Array.isArray(x)) return x.forEach((y) => walk(y, where, path));
    if (!isObj(x)) return;
    if (x.type === 'url' && typeof x.target === 'string' && ownAddresses(x.target, bases).some((a) => addresses.has(a)))
      out.push({ where, path, url: x.target });
    for (const y of Object.values(x)) walk(y, where, path);
  };
  const site = `${DOC_DIR}/site.json`;
  walk(state.site.shell.header, 'Header', site);
  walk(state.site.shell.footer, 'Footer', site);
  for (const p of Object.values(state.pages)) walk(p, p.title, `${DOC_DIR}/pages/${p.id}.json`);
  for (const def of Object.values(state.components)) walk(def, def.name, componentDocPath(def.id));
  for (const [id, c] of Object.entries(state.collections ?? {})) {
    walk(c.settings, c.settings.name, collectionDocPath(id));
    for (const [eid, e] of Object.entries(c.entries)) walk(e, words((e as unknown as Obj).title) ?? c.settings.name, entryDocPath(id, eid));
  }
  return out;
}

/**
 * Components that render one another in a loop, as the IDs along it (the first repeated at the end), or null. A design
 * renders what it places, and code what it imports, read from its source as well as what it declares: the check the
 * project itself makes reads only the declarations, which code written by hand does not always make.
 */
export function componentCycle(state: ProjectState): string[] | null {
  const defs = Object.values(state.components);
  const deps = (id: string): string[] => {
    const d = state.components[id];
    if (!d) return [];
    if (d.kind === 'code') return defs.filter((t) => codeImports(state, d, t.id)).map((t) => t.id);
    return Object.values(d.tree?.nodes ?? {}).flatMap((n) => (n.kind === 'instance' ? [n.definitionId] : []));
  };
  const seen = new Map<string, 'open' | 'done'>();
  const visit = (id: string, path: string[]): string[] | null => {
    if (seen.get(id) === 'done') return null;
    if (seen.get(id) === 'open') return [...path.slice(path.indexOf(id)), id];
    seen.set(id, 'open');
    for (const dep of deps(id)) {
      const c = visit(dep, [...path, id]);
      if (c) return c;
    }
    seen.set(id, 'done');
    return null;
  };
  for (const id of Object.keys(state.components).sort()) {
    const c = visit(id, []);
    if (c) return c;
  }
  return null;
}

/**
 * The page order with each page the turn added or deleted (`versions`, its step's documents) in it while the project
 * (`pages`) has it, and out of it once it does not (#4549): one that stays keeps the place it has now (`now`, the
 * order before this undo), and one coming back takes the place it had before the turn. Every other page stays where it
 * is. The very order when nothing moves.
 */
export function pageOrderWith(order: string[], pages: Record<string, unknown>, versions: DocVersions[], now: string[] = []): string[] {
  const turnPages = new Set<string>();
  let before: string[] = [];
  for (const v of versions) {
    const id = v.path.match(PAGE_DOC)?.[1];
    if (id && (v.before === null || v.after === null)) turnPages.add(id);
    const site = v.path === `${DOC_DIR}/site.json` && v.before && typeof v.before === 'object' ? (v.before as Partial<SiteDoc>) : null;
    if (site && Array.isArray(site.pageOrder)) before = site.pageOrder;
  }
  let out = order.filter((id) => !turnPages.has(id) || Object.hasOwn(pages, id));
  // In the order they have now, so each finds the one before it already placed.
  const rank = (id: string) => (now.includes(id) ? now.indexOf(id) : now.length + Math.max(0, before.indexOf(id)));
  const missing = [...turnPages].filter((id) => Object.hasOwn(pages, id) && !out.includes(id)).sort((a, b) => rank(a) - rank(b));
  // The turn's pages placed by where they are now keep their order among themselves, wherever the pages around them
  // went back to.
  let last = -1;
  for (const id of missing) {
    // After the nearest page before it that is still in the order, else first; at the end when it had no place.
    const place = (list: string[]) => {
      const at = list.indexOf(id);
      if (at < 0) return undefined;
      const prev = list
        .slice(0, at)
        .reverse()
        .find((p) => out.includes(p));
      return prev === undefined ? 0 : out.indexOf(prev) + 1;
    };
    const here = place(now);
    const i = here !== undefined ? Math.max(here, last + 1) : (place(before) ?? out.length);
    out = [...out.slice(0, i), id, ...out.slice(i)];
    if (here !== undefined) last = i;
  }
  return out.length === order.length && out.every((id, i) => id === order[i]) ? order : out;
}
