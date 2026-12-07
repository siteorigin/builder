/**
 * A new site started from a project's structure and styles (#2133): Duplicate project's second choice, for a designer
 * who reuses one client's site for the next. The pages, designs, styles, collections and media stay; what belonged to
 * the first client goes: the site's name (the copy's own now), its public address, its publisher and their contact
 * details, analytics, search engine verification, the addresses kept working for old links and the ones the website
 * was exported with, where its contact forms send, the private brief and to-do list, and the author directory with
 * every post's credit to one of its authors (#4327).
 *
 * What is cleared is left for Project health to ask for again: the publisher and the public address are missing, the
 * places that showed the old contact details show the catalogue's samples, and each form still names its service but
 * not the account it sends to. Text the author wrote into a page, their own head code and code components are theirs
 * to review: nothing here reads them.
 */
import type { ComponentDefinition, GraphNode, NodeTree, ProjectState, PropSchema } from '@shared/types';
import { isBinding } from '@shared/types';
import { FORM_DESTINATIONS, TURNSTILE_PROP, isFormContract, sendsFormMessages } from '@shared/form-contract';
import { carrySiteName, siteNameText } from '@shared/site-name';
import { isProfileCredit } from '@shared/authors';
import { resetBusinessDetails } from './business-details';
import { enclosingRepeatProp, templateTrees } from './tree';

const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

/**
 * Turns `state` (a copy the caller owns) into a new site named `name`, in place. Returns why it cannot, with `state`
 * left part way, when the new name or a sample detail does not fit a field that follows it.
 */
export function startFreshSite(state: ProjectState, name: string): string | null {
  const site = state.site;
  const next = siteNameText(name.replace(/\s+/g, ' '));
  if (!next) return 'The site needs a name.';
  // Before the publisher goes: the places that show their details are found by the details themselves.
  const details = resetBusinessDetails(state);
  if (details) return details;
  // The shared header and footer that showed the old name show the new one; a label of the author's own stays.
  const named = carrySiteName(state, site.name, next);
  if (named) return named;
  site.name = next;
  // The first client's name and description in the site's other languages go with its name.
  delete site.siteText;
  delete site.baseUrl;
  delete site.identity;
  // Said of the publisher too, where the identity names no account.
  delete site.twitterSite;
  delete site.integrations;
  delete site.verification;
  delete site.redirects;
  delete site.droppedAddresses;
  // The addresses the first client's website was exported with: the new site has never been exported.
  delete state.published;
  // Nor was any page of it live on the website the first client's pages were imported from.
  for (const page of Object.values(state.pages)) delete page.liveAddress;
  delete state.brief;
  delete state.tasks;
  // The first client's writers are theirs, as their publisher is (#4325): no post is credited to one, nor any
  // collection's new posts (#4327). A name a post wrote out stays with its words.
  delete state.authors;
  for (const c of Object.values(state.collections ?? {})) {
    if (!isRecord(c)) continue;
    if (isRecord(c.settings)) delete c.settings.defaultAuthorId;
    for (const entry of Object.values(isRecord(c.entries) ? c.entries : {})) {
      if (!isRecord(entry) || !Array.isArray(entry.authors)) continue;
      const written = entry.authors.filter((credit) => !isProfileCredit(credit));
      if (written.length) entry.authors = written;
      else delete entry.authors;
    }
  }
  clearFormDestinations(state);
  return null;
}

/** Where a form's destination is set on a design: a property, one field of an object property, or a field of each item of a list. */
export type Target = { prop: string; field?: string; item?: string };
const keyOf = (t: Target) => `${t.prop}\u0000${t.field ?? ''}\u0000${t.item ?? ''}`;

/**
 * Where each design sets a form's destination (FORM_DESTINATIONS) or its Turnstile site key, by design id: a form's own
 * settings, and every property of a design that hands one on to a form inside it, however deep.
 */
export function formDestinationTargets(defs: ComponentDefinition[]): Map<string, Map<string, Target>> {
  const targets = new Map<string, Map<string, Target>>();
  const add = (id: string, t: Target): boolean => {
    const set = targets.get(id) ?? new Map<string, Target>();
    targets.set(id, set);
    if (set.has(keyOf(t))) return false;
    set.set(keyOf(t), t);
    return true;
  };
  // Only a form's own settings, and what is handed on to them: a property that only shares a name (another code
  // component's API address) is someone else's. A form is the theme's, a copy of it (by where it came from, whatever
  // its code now looks like), or code that reads the settings as the theme's does.
  const isForm = (d: ComponentDefinition) =>
    isFormContract(d.componentId) || isFormContract(d.provenance?.componentId) || sendsFormMessages(d);
  for (const d of defs)
    if (isForm(d)) for (const k of [...FORM_DESTINATIONS, TURNSTILE_PROP]) if (Object.hasOwn(d.properties, k)) add(d.id, { prop: k });
  // A design that hands one of its own values on to a destination: that value is one too.
  for (let changed = true; changed;) {
    changed = false;
    for (const d of defs) {
      for (const n of Object.values(d.tree?.nodes ?? {})) {
        if (n.kind !== 'instance') continue;
        for (const t of targets.get(n.definitionId)?.values() ?? []) {
          const v = n.props?.[t.prop];
          if (!isRecord(v)) continue;
          let passed: Target | null = null;
          if (typeof v.$prop === 'string' && Object.hasOwn(d.properties, v.$prop)) {
            const field = typeof v.field === 'string' ? v.field : undefined;
            // A whole value handed on keeps the part the form reads; a field handed on is that field.
            if (field === undefined) passed = { ...t, prop: v.$prop };
            else if (!t.field && !t.item) passed = { prop: v.$prop, field };
          } else if (typeof v.$item === 'string' && !t.field && !t.item) {
            const list = enclosingRepeatProp(d, n.id);
            if (list && Object.hasOwn(d.properties, list)) passed = { prop: list, item: v.$item };
          }
          if (passed && add(d.id, passed)) changed = true;
        }
      }
    }
  }
  return targets;
}

const destinations = new WeakMap<object, Map<string, Map<string, Target>>>();
/** Whether a design's property sets a form's destination or Turnstile key, itself or by handing it on (a whole value, one
 *  field of it, or a field of each item), however deep. Worked out once per set of designs. */
export function formDestinationProp(components: ProjectState['components'], defId: string, prop: string): boolean {
  let targets = destinations.get(components);
  if (!targets) destinations.set(components, (targets = formDestinationTargets(Object.values(components))));
  for (const t of targets.get(defId)?.values() ?? []) if (t.prop === prop) return true;
  return false;
}

/**
 * Empties every setting that sends a contact form's messages to someone's account (FORM_DESTINATIONS: an endpoint, a
 * Web3Forms key), and its Turnstile site key, which only works with its owner's service account, on forms and on every design that passes one on to a form inside it, however deep: the placements'
 * own values, and the defaults of the project's own designs. A form keeps its service, so Project health asks for the
 * new site's setting; a Netlify form's name sends to whichever site it is published on, and stays.
 */
export function clearFormDestinations(state: ProjectState): void {
  const defs = Object.values(state.components);
  const targets = formDestinationTargets(defs);
  // A theme's designs are the theme's: their defaults never name anyone's account.
  for (const d of defs) {
    if (d.owner === 'theme') continue;
    for (const t of targets.get(d.id)?.values() ?? []) {
      const schema = d.properties[t.prop] as PropSchema & { default?: unknown; fields?: Record<string, { default?: unknown }> };
      if (!schema) continue;
      if ('default' in schema) (schema as { default?: unknown }).default = cleared(schema.default, t, true);
      // The field's own default too: a new item of a list, or an object that leaves the field out, starts with it.
      const field = t.field ?? t.item;
      const own = field && schema.fields && Object.hasOwn(schema.fields, field) ? schema.fields[field] : undefined;
      if (own && typeof own.default === 'string') own.default = '';
    }
  }
  for (const tree of treesOf(state))
    for (const n of Object.values(tree.nodes) as GraphNode[]) {
      if (n?.kind !== 'instance' || !n.props) continue;
      for (const t of targets.get(n.definitionId)?.values() ?? []) {
        if (!Object.hasOwn(n.props, t.prop)) continue;
        const v = n.props[t.prop];
        // A value handed in from the design around it is cleared there.
        if (isBinding(v)) continue;
        if (!t.field && !t.item) delete n.props[t.prop];
        else n.props[t.prop] = cleared(v, t, false);
      }
    }
}

/** `value` with the target's setting emptied: the whole value (only a default is kept, as ""), or the field it names. */
function cleared(value: unknown, t: Target, isDefault: boolean): unknown {
  if (!t.field && !t.item) return isDefault && typeof value === 'string' ? '' : value;
  if (t.field) {
    if (!isRecord(value) || isBinding(value) || !Object.hasOwn(value, t.field) || isBinding(value[t.field])) return value;
    return { ...value, [t.field]: '' };
  }
  if (!Array.isArray(value)) return value;
  return value.map((item) =>
    isRecord(item) && Object.hasOwn(item, t.item!) && !isBinding(item[t.item!]) ? { ...item, [t.item!]: '' } : item
  );
}

/** Every tree that places a design: each page (in the menu or not), the shared header and footer, the collections' layouts and the designs' own. */
function treesOf(state: ProjectState): NodeTree[] {
  return [
    state.site.shell.header,
    state.site.shell.footer,
    ...Object.values(state.pages),
    ...templateTrees(state).map((t) => t.tree),
    ...Object.values(state.components).flatMap((d: ComponentDefinition) => (d.tree ? [d.tree] : []))
  ];
}
