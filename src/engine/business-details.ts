/**
 * The site's business details where its sections show them (#1368): the email address, telephone number, street
 * address and opening hours Site details keeps for the publisher (`SiteDoc.identity`), which search engines read from
 * the pages' structured data. A text or a link that shows one of them, or still shows the catalogue's sample for it
 * (shared/sample-contact.ts), follows the site's: changing the detail in Site details changes it there too, on every
 * page, in the shared header and footer, in the collections' layouts and in the project's own designs. A text or link
 * that shows anything else is the author's own and is kept.
 *
 * What a place shows decides, as for the site's name (shared/site-name.ts), so an edit made anywhere, by hand or by
 * the AI, gives a place its own value simply by showing another one. The one case the text cannot tell is a value of
 * the author's own that a change of the site's detail makes equal to it (a "press" address the site's email then
 * becomes): the placement keeps it through later changes (`InstanceNode.keepsText`, as `detail:`, the detail and its
 * field) until the author edits that field. Clearing a detail changes nothing on the pages: each place keeps what it
 * shows, as its own from then on. Site details says so of the opening hours, whose schedule and note are often changed
 * one after the other (clearingHoursNote, clearedHoursNote).
 *
 * Only placements' fields follow: their properties, objects and list items, where the theme's sections and the
 * project's designs show contact details. A primitive text or button holds only what the author typed into it. A
 * contact form's settings, submission keys and placeholders are never touched, nor a design's property that it hands
 * on to a form inside it.
 */
import type {
  ComponentDefinition,
  GraphNode,
  InstanceNode,
  LinkValue,
  ListItem,
  NodeTree,
  OwnerRef,
  ProjectState,
  PropSchema,
  SiteDoc
} from '@shared/types';
import { isBinding } from '@shared/types';
import { openingHoursText, patchIdentity, sitePublisher, type IdentityPatch } from '@shared/site-identity';
import { SAMPLE_CONTACT } from '@shared/sample-contact';
import { dialString, numberAt } from '@shared/contact-links';
import { siteLanguage } from '@shared/languages';
import { isFormContract, sendsFormMessages } from '@shared/form-contract';
import { isRichBlock, spanRuns } from '@shared/richtext';
import { SIZES } from '@shared/layer-visibility';
import { hiddenAncestor, ownVisibility } from '@shared/layers';
import type { EditorDestination } from '@shared/api/editor';
import { MAP_PLACE_PROPS, MAX_LAT, coordinateText, isMapContract, parseCoordinate, type MapPlaceProp } from '@shared/map';
import { formDestinationLookup, type FormDestinationLookup } from './form-destinations';
import { allTrees, displayName, itemLinkPairs, itemSharedTexts, propLinkPairs } from './tree';
import { clone } from './install';
import { DEFAULT_TEXT_MAX } from './values';

export type BusinessDetail = 'email' | 'telephone' | 'address' | 'openingHours';
export const BUSINESS_DETAILS: readonly BusinessDetail[] = ['email', 'telephone', 'address', 'openingHours'];

/** How each detail is named in what the editor says. */
export const DETAIL_NAMES: Record<BusinessDetail, string> = {
  email: 'email address',
  telephone: 'telephone number',
  address: 'address',
  openingHours: 'opening hours'
};

/** What the catalogue's sections show for each detail until the site has its own. */
const SAMPLES: Record<BusinessDetail, string> = {
  email: SAMPLE_CONTACT.email,
  telephone: SAMPLE_CONTACT.phone,
  address: SAMPLE_CONTACT.address,
  openingHours: SAMPLE_CONTACT.hours
};

/** The site's details as its sections show them, and its map position (`latitude`, `longitude`) as a map stores it. */
/** `hoursNote`: the note on its own, which a button may copy, as the opening hours join it to a schedule otherwise. */
type Texts = Partial<Record<BusinessDetail | 'latitude' | 'longitude' | 'hoursNote', string>>;

/**
 * The details an identity patch names: a field given a value, or cleared. The hours note is said as part of the
 * opening hours, so naming it names them.
 */
export function namedDetails(identity: Record<string, unknown> | null | undefined): BusinessDetail[] {
  if (!identity) return [];
  const given = (k: string) => Object.hasOwn(identity, k) && identity[k] !== undefined;
  return BUSINESS_DETAILS.filter((d) => given(d) || (d === 'openingHours' && given('hoursNote')));
}

/**
 * Each detail the site has, as its sections show it: the hours written out in the site's language, followed by the
 * hours note (“Monday to Friday, 9am – 5pm; Closed public holidays”), or the note alone (“By appointment only”).
 */
export function detailTexts(site: SiteDoc): Texts {
  const p = sitePublisher(site, () => true);
  const out: Texts = {};
  if (p.email) out.email = p.email;
  if (p.telephone) out.telephone = p.telephone;
  if (p.address) out.address = p.address;
  const hours = [p.openingHours.length ? openingHoursText(p.openingHours, siteLanguage(site)) : '', p.hoursNote ?? '']
    .filter(Boolean)
    .join('; ');
  if (hours) out.openingHours = hours;
  if (p.hoursNote) out.hoursNote = p.hoursNote;
  if (p.geo) {
    out.latitude = coordinateText(p.geo.latitude);
    out.longitude = coordinateText(p.geo.longitude);
  }
  return out;
}

/** Text on one line, as a field shows it. */
const oneLine = (t: string) => t.replace(/\s+/g, ' ').trim();
const squash = (t: string) => oneLine(t).toLowerCase();
/** A number written on its own: digits with a leading +, spaces, brackets, dots, hyphens or slashes. */
const PHONE_TEXT = /^\+?[\d\s().\-/    ‐‑]+$/;
/** The number a telephone text or link dials, or '' when it dials none. */
const dials = (t: string) => {
  const d = dialString(t);
  return /\d/.test(d) ? d : '';
};

/** Whether a text shows `value` as the detail: the same address or hours, however spaced or cased, or the number it dials. */
export function says(detail: BusinessDetail, text: string, value: string): boolean {
  if (detail === 'telephone') return PHONE_TEXT.test(text.trim()) && !!dials(text) && dials(text) === dials(value);
  return !!squash(value) && squash(text) === squash(value);
}

/** An address as mail hosts compare it: the mailbox as written, the domain in any case. */
const mailbox = (t: string) => t.trim().replace(/@[^@]*$/, (d) => d.toLowerCase());

/** Whether a link opens `value`: an email link to that one address (whatever it adds after it), or a call to that number. */
function opens(detail: BusinessDetail, link: LinkValue, value: string): boolean {
  if (detail === 'email') return link.type === 'email' && mailbox(link.target.split('?')[0]) === mailbox(value);
  if (detail === 'telephone') return link.type === 'tel' && !!dials(link.target) && dials(link.target) === dials(value);
  return false;
}

/** The link that opens `value` instead, keeping what the link adds: an email's ?subject=, its options. Null when no link can. */
function relinked(detail: BusinessDetail, link: LinkValue, value: string): LinkValue | null {
  if (detail === 'email') {
    const q = link.target.indexOf('?');
    return { ...link, target: value + (q < 0 ? '' : link.target.slice(q)) };
  }
  const target = dials(value);
  return target ? { ...link, target } : null;
}

const isLink = (v: unknown): v is LinkValue =>
  !!v && typeof v === 'object' && typeof (v as LinkValue).type === 'string' && typeof (v as LinkValue).target === 'string';
const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

/**
 * Where a call button's words show `value` among others ("Call +49 30/1234567"), as numberAt finds it, while the link
 * beside them (`link`) dials it too (#6075). Null for words that don't show it, show it twice or show another number,
 * and for a link that dials anything else: those are the author's, and a mismatch left between them is flagged.
 */
function numberIn(text: unknown, link: unknown, value: string): { start: number; end: number } | null {
  return isLink(link) && opens('telephone', link, value) ? numberAt(text, value) : null;
}

/** Whether `value`, a text or a link, shows `detail` as `as`; a text with a link beside it may show a number among its words. */
function shows(detail: BusinessDetail, kind: 'text' | 'link', value: unknown, as: string, link?: unknown): boolean {
  if (kind === 'link') return isLink(value) && opens(detail, value, as);
  if (typeof value !== 'string') return false;
  return says(detail, value, as) || (detail === 'telephone' && link !== undefined && !!numberIn(value, link, as));
}

/** Only an email address and a telephone number have links that open them. */
const linkable = (detail: BusinessDetail) => detail === 'email' || detail === 'telephone';

/** One detail changing: the values that follow it (the site's old value, the sample) and what they show next. */
export interface DetailSwap {
  detail: BusinessDetail;
  from: string[];
  to: string;
  /** Whether a value of the author's own that already shows `to` keeps it from now on: the site had another one before. */
  keepOwn: boolean;
  /** An email link opens `to` alone, leaving out the subject or copies it added (resetBusinessDetails). */
  fresh?: true;
}

/** One place that shows a detail: a text or a link, at a property, an object's field or a list item's field. */
export interface DetailPlace {
  owner: OwnerRef;
  /** Where it is: "Footer", or the page's title. */
  where: string;
  node: InstanceNode;
  /** The placement's property. */
  prop: string;
  itemId?: string;
  field?: string;
  detail: BusinessDetail;
  kind: 'text' | 'link';
  /** What it shows: the site's own value, or the catalogue's sample. */
  shows: 'site' | 'sample';
  /** A value of the author's own that is the site's too for now, kept when the site's changes. */
  kept?: boolean;
}

/** One text or link a node shows, as the walk finds it. */
interface Spot {
  /** Its name among the placement's kept values. */
  key: string;
  prop: string;
  itemId?: string;
  field?: string;
  kind: 'text' | 'link';
  value: unknown;
  /** For a text a link shows as its words (a call button's label), the link's value, and where the link is. */
  link?: unknown;
  linkAt?: { key: string; prop: string; itemId?: string; field?: string };
  /** The most characters it holds. */
  max: number;
  label: string;
}

/** A node's new value for one property, worked out on a copy and written only when the whole change can be made. */
interface Write {
  owner: OwnerRef;
  node: InstanceNode;
  prop: string;
  value: unknown;
}

const KEEP = 'detail:';
/** A kept value's name: the detail it matched, and the field that shows it (`items[i1].value`, `actionLink`). */
const keepKey = (detail: BusinessDetail, path: string) => `${KEEP}${detail}:${path}`;
/** The field a kept value's name names. */
const keptPath = (key: string) => key.slice(key.indexOf(':', KEEP.length) + 1);
/** A list item's field, its ID written so no ID can be read as more of the path. */
const itemPath = (prop: string, itemId: string, field: string) =>
  `${prop}[${itemId.replace(/[%[\]]/g, (c) => `%${c.charCodeAt(0).toString(16)}`)}].${field}`;
/** The property, item and field a path names. */
function parsePath(path: string): { prop: string; itemId?: string; field?: string } {
  const item = /^([^.[]+)\[([^\]]*)\]\.(.+)$/.exec(path);
  if (item)
    return {
      prop: item[1],
      itemId: item[2].replace(/%(25|5b|5d)/gi, (_, h: string) => String.fromCharCode(parseInt(h, 16))),
      field: item[3]
    };
  const dot = path.indexOf('.');
  return dot < 0 ? { prop: path } : { prop: path.slice(0, dot), field: path.slice(dot + 1) };
}
/** The property, and the list item and field, a kept value's name names; null for a name that is not a kept value's. */
export const keptField = (key: string): { prop: string; itemId?: string; field?: string } | null =>
  key.startsWith(KEEP) ? parsePath(keptPath(key)) : null;
/** What a property's value shows at a path (a field it leaves out, its design's), as text to compare. */
function valueAt(value: unknown, path: string, schema: PropSchema | undefined): string {
  const { itemId, field } = parsePath(path);
  const fields = schema && (schema.type === 'list' || schema.type === 'object') ? schema.fields : {};
  const shown = (holder: unknown, base: unknown) =>
    isRecord(holder) && Object.hasOwn(holder, field!)
      ? holder[field!]
      : isRecord(base) && Object.hasOwn(base, field!)
        ? base[field!]
        : fields[field!]?.default;
  let v: unknown = value;
  if (itemId !== undefined)
    v = Array.isArray(value)
      ? shown(
          value.find((it) => isRecord(it) && it.id === itemId),
          undefined
        )
      : undefined;
  else if (field !== undefined) v = shown(value, schema?.type === 'object' ? schema.default : undefined);
  return JSON.stringify(v ?? null);
}

/** The detail values a placement keeps through changes of the site's details. */
const keptOf = (node: InstanceNode): Set<string> =>
  new Set(Array.isArray(node.keepsText) ? node.keepsText.filter((k): k is string => typeof k === 'string' && k.startsWith(KEEP)) : []);

/** Sets which detail values a placement keeps, leaving what it keeps through renames of the site (shared/site-name.ts). */
function setKept(node: InstanceNode, keys: Set<string>) {
  const others = Array.isArray(node.keepsText) ? node.keepsText.filter((k) => typeof k === 'string' && !k.startsWith(KEEP)) : [];
  const list = [...others, ...[...keys].sort()];
  if (list.length) node.keepsText = list;
  else delete node.keepsText;
}

/**
 * Watches an edit of one property: call what it returns with the property's value after the edit. Each kept value the
 * edit changed (its text, its link, even a link that moved with its text) is the author's choice again, and follows
 * the site's details if it shows them; one it left as it was stays kept. `before` is the value the placement showed.
 */
export function watchDetailKeeps(node: InstanceNode, prop: string, before: unknown, schema?: PropSchema): (after: unknown) => void {
  const mine = [...keptOf(node)].filter((k) => parsePath(keptPath(k)).prop === prop);
  if (!mine.length) return () => {};
  const was = new Map(mine.map((k) => [k, valueAt(before, keptPath(k), schema)]));
  return (after) => {
    const kept = keptOf(node);
    let changed = false;
    for (const [k, v] of was) if (valueAt(after, keptPath(k), schema) !== v && kept.delete(k)) changed = true;
    if (changed) setKept(node, kept);
  };
}

/** A property removed from the design takes its kept values with it. */
export function dropDetailKeeps(node: InstanceNode, prop: string): void {
  const kept = keptOf(node);
  const mine = [...kept].filter((k) => parsePath(keptPath(k)).prop === prop);
  if (!mine.length) return;
  for (const k of mine) kept.delete(k);
  setKept(node, kept);
}

/** Properties renamed in the design (old name to new) keep their kept values; whatever was kept under a new name goes. */
export function renameDetailKeeps(node: InstanceNode, renamed: ReadonlyMap<string, string>): void {
  const kept = keptOf(node);
  if (!kept.size) return;
  const targets = new Set(renamed.values());
  const out = new Set<string>();
  for (const key of kept) {
    const path = keptPath(key);
    const { prop } = parsePath(path);
    const to = renamed.get(prop);
    if (to !== undefined) out.add(`${key.slice(0, key.length - path.length)}${to}${path.slice(prop.length)}`);
    else if (!targets.has(prop)) out.add(key);
  }
  setKept(node, out);
}

/** A copy's list items take new IDs (`before` holds its properties with the old ones): its kept values move with them. */
export function remapDetailKeeps(node: InstanceNode, before: Record<string, unknown>): void {
  const kept = keptOf(node);
  if (!kept.size) return;
  const out = new Set<string>();
  for (const key of kept) {
    const path = keptPath(key);
    const { prop, itemId, field } = parsePath(path);
    const from = before[prop];
    const to = node.props[prop];
    if (itemId === undefined || !Array.isArray(from) || !Array.isArray(to) || from === to) {
      out.add(key);
      continue;
    }
    const at = from.findIndex((it) => (it as ListItem | undefined)?.id === itemId);
    const id = at >= 0 ? (to[at] as ListItem | undefined)?.id : undefined;
    if (typeof id === 'string') out.add(`${key.slice(0, key.length - path.length)}${itemPath(prop, id, field!)}`);
  }
  setKept(node, out);
}

/**
 * A design's own properties it hands on to a contact form inside it, however deep: a form's settings, fields and
 * submission keys, which a change of the site's details must never rewrite.
 */
function formFed(state: ProjectState, def: ComponentDefinition, seen = new Map<string, Set<string>>()): Set<string> {
  const known = seen.get(def.id);
  if (known) return known;
  const out = new Set<string>();
  seen.set(def.id, out);
  for (const n of Object.values(def.tree?.nodes ?? {})) {
    if (n?.kind !== 'instance') continue;
    const inner = Object.hasOwn(state.components, n.definitionId) ? state.components[n.definitionId] : undefined;
    if (!inner) continue;
    const fed = isForm(inner) ? null : formFed(state, inner, seen);
    for (const [k, v] of Object.entries(n.props))
      if (isBinding(v) && '$prop' in v && typeof v.$prop === 'string' && (fed === null || fed.has(k))) out.add(v.$prop);
  }
  return out;
}

/** A text or link field, of a placement's property or of one of its objects or items. */
const textOrLink = (schema: PropSchema) => schema.type === 'string' || schema.type === 'link';
const maxOf = (schema: PropSchema) => (schema.type === 'string' ? (schema.maxLength ?? DEFAULT_TEXT_MAX) : Infinity);
const kindOf = (schema: PropSchema): 'text' | 'link' => (schema.type === 'link' ? 'link' : 'text');

/** A design whose settings are a form service's (an endpoint, an access key, a form name) and whose items are fields to fill in. */
const isForm = (def: ComponentDefinition) =>
  isFormContract(def.componentId) || isFormContract(def.provenance?.componentId) || sendsFormMessages(def);

/** The theme's Map section or Compact map, or a design made from one. */
const isMap = (def: ComponentDefinition) => isMapContract(def.componentId) || isMapContract(def.provenance?.componentId);

/** What a map placement shows in each place field: its own value, else its design's. */
function mapShown(def: ComponentDefinition, node: InstanceNode): Record<MapPlaceProp, unknown> {
  const out = {} as Record<MapPlaceProp, unknown>;
  for (const k of MAP_PLACE_PROPS) out[k] = Object.hasOwn(node.props, k) ? node.props[k] : def.properties[k]?.default;
  return out;
}

const blankText = (v: unknown) => v === undefined || v === null || (typeof v === 'string' && !v.trim());
/** The coordinate a map field shows, as a map stores it, or undefined. */
const coordOf = (v: unknown) => parseCoordinate(v, 180);

/**
 * Whether a map shows the site's place (#2124): each of its place fields empty, or showing the site's value as it was
 * (`site`). A map with a field of the author's own (another address, other coordinates) keeps its whole place.
 */
function mapFollows(shown: Record<MapPlaceProp, unknown>, site: Texts): boolean {
  return MAP_PLACE_PROPS.every((k) => {
    const v = shown[k];
    if (blankText(v)) return true;
    if (k === 'address') return typeof v === 'string' && !!site.address && says('address', v, site.address);
    return (typeof v === 'string' || typeof v === 'number') && coordOf(v) !== undefined && coordOf(v) === site[k];
  });
}

/** The keys under which a map keeps a place of its own that is the site's too for now: one per place field. */
const MAP_KEEPS = MAP_PLACE_PROPS.map((k) => `${KEEP}address:${k}`);
/** Whether a map keeps its place through changes of the site's (see `keepsText`): an edit of any place field ends it. */
const keepsPlace = (kept: Set<string>) => MAP_KEEPS.every((k) => kept.has(k));
const hasPlace = (t: Texts) => !!(t.address || t.latitude);

/** Whether the site's place differs between `a` and `b`: its address or its map position. */
const placeChanged = (a: Texts, b: Texts) =>
  (a.address ?? '') !== (b.address ?? '') || (a.latitude ?? '') !== (b.latitude ?? '') || (a.longitude ?? '') !== (b.longitude ?? '');

/**
 * The site's place as maps take it: a position past the north or south edge of a web map, which no map can show,
 * counts as none, so moving there leaves maps where they are, as clearing it does.
 */
function mapPlaceOf(site: Texts): Texts {
  if (!site.latitude || Math.abs(Number(site.latitude)) <= MAX_LAT) return site;
  const { latitude: _lat, longitude: _lon, ...rest } = site;
  return rest;
}

/** Whether the design's place field takes `value`: a text field that holds it. */
const takes = (def: ComponentDefinition, prop: MapPlaceProp, value: string) => {
  const schema = Object.hasOwn(def.properties, prop) ? def.properties[prop] : undefined;
  return schema?.type === 'string' && value.length <= (schema.maxLength ?? DEFAULT_TEXT_MAX);
};

/**
 * The writes that give a map placement following the site's place the site's `after` (as mapPlaceOf gives it): its
 * address on one line and its coordinates, each that the site has. One the site no longer has is left as the map
 * shows it. A design whose fields cannot take the whole place gets none of it, so it never shows half of two places.
 */
function mapWrites(
  def: ComponentDefinition,
  owner: OwnerRef,
  node: InstanceNode,
  shown: Record<MapPlaceProp, unknown>,
  after: Texts
): Write[] {
  const out: Write[] = [];
  const address = after.address ? oneLine(after.address) : '';
  if (address && !(typeof shown.address === 'string' && oneLine(shown.address) === address))
    out.push({ owner, node, prop: 'address', value: address });
  const { latitude, longitude } = after;
  if (latitude && longitude && (coordOf(shown.latitude) !== latitude || coordOf(shown.longitude) !== longitude)) {
    out.push({ owner, node, prop: 'latitude', value: latitude }, { owner, node, prop: 'longitude', value: longitude });
  }
  return out.every((w) => takes(def, w.prop as MapPlaceProp, w.value as string)) ? out : [];
}

/**
 * Visits every plain text and link a placement shows: its own properties, its objects' fields and each list item's
 * fields, using the design's defaults for what it leaves out.
 * `visit` returns the spot's new value, or undefined to leave it; the properties that change are returned with their
 * new values, each a copy, and nothing is written.
 */
/** A design's words and the link each shows them with: its own properties, an object's fields, a list's item fields. */
interface Pairing {
  props: Map<string, string>;
  objects: Map<string, Map<string, string>>;
  lists: Map<string, Map<string, string>>;
}

/** The pairs' text to link, from every pair: a text shown with two links, or a link two texts share, belongs to none. */
const linksOf = (pairs: Array<{ text: string; link: string }>) =>
  new Map(pairs.filter((p) => pairs.filter((q) => q.text === p.text || q.link === p.link).length === 1).map((p) => [p.text, p.link]));

/**
 * A design's pairing, read once per change (`cache`, by the design's ID). A code component's list pairs only when it is
 * a theme's own design, as with its own properties (propLinkPairs): a project's hand-written Svelte keeps its words.
 */
function pairingOf(def: ComponentDefinition, cache?: Map<string, Pairing>): Pairing {
  const known = cache?.get(def.id);
  if (known) return known;
  const out: Pairing = { props: new Map(propLinkPairs(def).map((p) => [p.text, p.link])), objects: new Map(), lists: new Map() };
  const read = !!def.tree || def.owner === 'theme';
  for (const [prop, schema] of Object.entries(def.properties)) {
    if (schema.type === 'object') out.objects.set(prop, linksOf(propLinkPairs(def, { object: prop })));
    else if (schema.type === 'list' && read) {
      const shared = itemSharedTexts(def, prop);
      out.lists.set(prop, linksOf(itemLinkPairs(def, prop, true).filter((p) => !shared.has(p.text))));
    }
  }
  cache?.set(def.id, out);
  return out;
}

function visitNode(
  state: ProjectState,
  owner: OwnerRef,
  node: InstanceNode,
  visit: (spot: Spot) => unknown,
  routing: FormDestinationLookup = formDestinationLookup(state),
  pairs?: Map<string, Pairing>
): Write[] {
  const writes: Write[] = [];
  const put = (prop: string, value: unknown) => writes.push({ owner, node, prop, value });
  const def = Object.hasOwn(state.components, node.definitionId) ? state.components[node.definitionId] : undefined;
  if (!def || isForm(def)) return writes;
  // A design's property it hands on to a form: where the form sends (engine/form-destinations.ts), or its fields.
  const fed = def.tree ? formFed(state, def) : null;
  const toForm = (prop: string) => !!fed?.has(prop) || routing(def.id, prop);
  // A map's place follows the site's as a whole (see mapWrites), never its address alone.
  const map = isMap(def);
  // A button's words and its destination, each a property of the design's own or two fields of a list's item.
  const pairing = pairingOf(def, pairs);
  const linkOf = pairing.props;
  const shownAt = (prop: string) => {
    const schema = def.properties[prop];
    return Object.hasOwn(node.props, prop) && node.props[prop] !== undefined ? node.props[prop] : schema?.default;
  };
  for (const [prop, schema] of Object.entries(def.properties)) {
    if (toForm(prop) || (map && (MAP_PLACE_PROPS as readonly string[]).includes(prop))) continue;
    const own = Object.hasOwn(node.props, prop) ? node.props[prop] : undefined;
    if (textOrLink(schema)) {
      const paired = linkOf.get(prop);
      const next = visit({
        key: prop,
        prop,
        kind: kindOf(schema),
        value: own === undefined ? schema.default : own,
        ...(paired !== undefined && !toForm(paired) ? { link: shownAt(paired), linkAt: { key: paired, prop: paired } } : {}),
        max: maxOf(schema),
        label: schema.label
      });
      if (next !== undefined) put(prop, next);
    } else if (schema.type === 'object') {
      // What the site build shows of each field: the placement's own, then the object's default, then the field's.
      const value = own === undefined ? schema.default : own;
      // An object handed in from the design around it is that design's to change.
      if (!isRecord(value) || isBinding(value)) continue;
      const base = isRecord(schema.default) ? schema.default : {};
      const fieldLinkOf = pairing.objects.get(prop) ?? new Map<string, string>();
      const shownField = (field: string) =>
        Object.hasOwn(value, field) ? value[field] : Object.hasOwn(base, field) ? base[field] : schema.fields[field]?.default;
      let copy: Record<string, unknown> | null = null;
      for (const [field, f] of Object.entries(schema.fields)) {
        if (!textOrLink(f)) continue;
        const paired = fieldLinkOf.get(field);
        const next = visit({
          key: `${prop}.${field}`,
          prop,
          field,
          kind: kindOf(f),
          value: shownField(field),
          ...(paired !== undefined ? { link: shownField(paired), linkAt: { key: `${prop}.${paired}`, prop, field: paired } } : {}),
          max: maxOf(f),
          label: `${schema.label} → ${f.label}`
        });
        if (next !== undefined) (copy ??= clone(value))[field] = next;
      }
      if (copy) put(prop, copy);
    } else if (schema.type === 'list' && !schema.feed && !Object.hasOwn(node.listSources ?? {}, prop)) {
      // A list the placement leaves to its design is copied as an edit of one of its items copies it: the items keep
      // the IDs the design gives them (see placedItemIndex), and so do their single-item styles.
      const items: ListItem[] | null = Array.isArray(own)
        ? (own as ListItem[])
        : own === undefined && Array.isArray(schema.default)
          ? (schema.default as ListItem[])
          : null;
      if (!items) continue;
      const itemLinkOf = pairing.lists.get(prop) ?? new Map<string, string>();
      let copy: ListItem[] | null = null;
      items.forEach((item, i) => {
        if (!isRecord(item)) return;
        for (const [field, f] of Object.entries(schema.fields)) {
          if (!textOrLink(f)) continue;
          const paired = itemLinkOf.get(field);
          const next = visit({
            key: itemPath(prop, item.id, field),
            prop,
            itemId: item.id,
            field,
            kind: kindOf(f),
            value: Object.hasOwn(item, field) ? item[field] : f.default,
            ...(paired !== undefined
              ? {
                  link: Object.hasOwn(item, paired) ? item[paired] : (schema.fields[paired]?.default as unknown),
                  linkAt: { key: itemPath(prop, item.id, paired), prop, itemId: item.id, field: paired }
                }
              : {}),
            max: maxOf(f),
            label: `${schema.label} → ${f.label}`
          });
          if (next === undefined) continue;
          copy ??= clone(items);
          copy[i][field] = next;
        }
      });
      if (copy) put(prop, copy);
    }
  }
  return writes;
}

/**
 * The trees whose nodes show the site's details to visitors: the pages, the shared header and footer, the
 * collections' layouts, and the project's own designs (a theme's designs are the theme's).
 */
function trees(state: ProjectState): Array<{ owner: OwnerRef; tree: NodeTree; label: string }> {
  return allTrees(state).filter((t) => t.owner.kind !== 'component' || state.components[t.owner.id]?.owner !== 'theme');
}

/** The nodes of the trees that show content (only `only`'s, when it is given), with where they are. */
function* nodesOf(
  state: ProjectState,
  only?: { owner: OwnerRef; node: GraphNode }
): Generator<{ owner: OwnerRef; where: string; node: InstanceNode }> {
  for (const { owner, tree, label } of trees(state)) {
    if (only && (only.owner.kind !== owner.kind || only.owner.id !== owner.id)) continue;
    for (const node of Object.values(tree.nodes))
      if (node?.kind === 'instance' && (!only || node === only.node)) yield { owner, where: label, node };
  }
}

/** A planned change: the writes, and the detail values each placement keeps after it. */
interface Plan {
  writes: Write[];
  keeps: Array<{ node: InstanceNode; keys: Set<string> }>;
}

/** What a spot that follows `s` shows next, or undefined when it already does or no link can open it. */
function nextValue(s: DetailSwap, spot: Spot): unknown {
  if (spot.kind === 'text') {
    const text = String(spot.value);
    // A number among a button's words: the words around it stay.
    const at = s.from.some((f) => says(s.detail, text, f)) ? null : s.from.map((f) => numberIn(text, spot.link, f)).find(Boolean);
    if (at)
      return text.slice(at.start, at.end) === oneLine(s.to) ? undefined : text.slice(0, at.start) + oneLine(s.to) + text.slice(at.end);
    return oneLine(text) === oneLine(s.to) ? undefined : s.to;
  }
  const link = spot.value as LinkValue;
  // An address corrected in case alone is corrected in its links too: a mail host may tell the two apart.
  if (s.detail === 'email' ? link.target.split('?')[0].trim() === s.to : shows(s.detail, 'link', link, s.to)) return undefined;
  if (s.fresh && s.detail === 'email') return { ...link, target: s.to };
  return relinked(s.detail, link, s.to) ?? undefined;
}

/**
 * The writes that carry `swaps` into every node (or `only`), or why they cannot be made: a text that would grow past
 * what its field holds. Nothing is changed.
 */
function planSwaps(
  state: ProjectState,
  swaps: readonly DetailSwap[],
  only?: { owner: OwnerRef; node: GraphNode },
  place?: { before: Texts; after: Texts }
): Plan | { problem: string } {
  const plan: Plan = { writes: [], keeps: [] };
  // The site's details as they now are: a text that shows one whole (an hours note that mentions the number) is that
  // detail's, even when the change leaves it as it was.
  const current = detailTexts(state.site);
  // The words of each detail as it was or now is, the hours note on its own too (a schedule joins it otherwise).
  const wholes = [
    ...BUSINESS_DETAILS.flatMap((d) => [current[d], place?.before[d]].filter((v): v is string => !!v).map((v) => ({ d, v }))),
    ...[current.hoursNote, place?.before.hoursNote].filter((v): v is string => !!v).map((v) => ({ d: 'openingHours' as const, v }))
  ];
  if (place) place = { before: mapPlaceOf(place.before), after: mapPlaceOf(place.after) };
  const moved = !!place && placeChanged(place.before, place.after);
  if (!swaps.length && !moved) return plan;
  const routing = formDestinationLookup(state);
  // Each design's pairing, read once for the whole change.
  const pairs = new Map<string, Pairing>();
  // A part of the site's place cleared (its address, or its position) leaves every map where it is, as with any
  // detail cleared: each keeps the place it shows, as its own from then on.
  const cleared = !!place && ((!!place.before.address && !place.after.address) || (!!place.before.latitude && !place.after.latitude));
  for (const { owner, where, node } of nodesOf(state, only)) {
    // One set of kept values per placement, which the map's place and its texts both change.
    const kept = keptOf(node);
    let keepsChanged = false;
    // A map showing the site's place moves with it (#2124).
    const def = Object.hasOwn(state.components, node.definitionId) ? state.components[node.definitionId] : undefined;
    if (moved && !cleared && def && isMap(def)) {
      const shown = mapShown(def, node);
      const blank = MAP_PLACE_PROPS.every((k) => blankText(shown[k]));
      if (keepsPlace(kept)) {
        // Its own place, the site's until now: kept, and the site's again only while they still match.
        if (!mapFollows(shown, place!.after)) {
          for (const k of MAP_KEEPS) kept.delete(k);
          keepsChanged = true;
        }
      } else if (mapFollows(shown, place!.before)) plan.writes.push(...mapWrites(def, owner, node, shown, place!.after));
      else if (!blank && hasPlace(place!.before) && mapFollows(shown, place!.after)) {
        // A place of the author's own that the site's new one happens to match stays the author's.
        for (const k of MAP_KEEPS) kept.add(k);
        keepsChanged = true;
      }
    }
    if (!swaps.length) {
      if (keepsChanged) plan.keeps.push({ node, keys: kept });
      continue;
    }
    const refused: { problem?: string } = {};
    // A link kept as the author's holds the words beside it: they follow the site's number only with their link.
    const keptLinks = new Set(kept);
    const writes = visitNode(
      state,
      owner,
      node,
      (found) => {
        if (refused.problem) return undefined;
        // A text that is a detail whole (hours that mention the number) follows that detail, never the number inside it.
        const whole =
          swaps.some((s) => [...s.from, s.to].some((f) => shows(s.detail, found.kind, found.value, f))) ||
          wholes.some(({ d, v }) => shows(d, found.kind, found.value, v));
        const spot =
          whole || (found.linkAt && keptLinks.has(keepKey('telephone', found.linkAt.key))) ? { ...found, link: undefined } : found;
        for (const s of swaps) {
          if (spot.kind === 'link' && !linkable(s.detail)) continue;
          const k = keepKey(s.detail, spot.key);
          const follows = s.from.some((f) => shows(s.detail, spot.kind, spot.value, f, spot.link));
          const already = shows(s.detail, spot.kind, spot.value, s.to, spot.link);
          if (!follows && !already) continue;
          if (kept.delete(k)) {
            // Kept until now: it keeps its value, which differs from the site's from here on unless it still matches.
            keepsChanged = true;
            if (already) kept.add(k);
            return undefined;
          }
          if (!follows) {
            // A value of the author's own that the site's new one happens to match stays the author's.
            if (s.keepOwn) {
              kept.add(k);
              keepsChanged = true;
            }
            continue;
          }
          const next = nextValue(s, spot);
          // Already as this detail has it: another detail may still change it.
          if (next === undefined) continue;
          if (typeof next === 'string' && next.length > spot.max) {
            // Words around the number that would grow too long stay as they are, flagged beside the link that moves.
            if (!s.from.some((f) => says(s.detail, String(spot.value), f))) return undefined;
            const name = DETAIL_NAMES[s.detail];
            const def = state.components[node.definitionId];
            const placed = owner.kind === 'shell' ? `The ${where.toLowerCase()}` : `${displayName(state, node, def)} in “${where}”`;
            refused.problem = `${placed} shows the site's ${name} in ${spot.label}, which holds at most ${spot.max} characters. Use a shorter ${name}, or give it its own text first.`;
            return undefined;
          }
          return next;
        }
        return undefined;
      },
      routing,
      pairs
    );
    if (refused.problem) return { problem: refused.problem };
    plan.writes.push(...writes);
    if (keepsChanged) plan.keeps.push({ node, keys: kept });
  }
  return plan;
}

function commit(plan: Plan): void {
  for (const w of plan.writes) w.node.props[w.prop] = w.value;
  for (const { node, keys } of plan.keeps) setKept(node, keys);
}

/**
 * The swaps that take the site's details from `before` to `after`: each detail given a new value, from its old one and
 * the sample. A detail in `samples` (one an edit names) that stays as it was still replaces any sample left (a
 * section pasted in).
 */
export function detailSwaps(before: Texts, after: Texts, samples: Iterable<BusinessDetail> = []): DetailSwap[] {
  const resent = new Set(samples);
  const out: DetailSwap[] = [];
  for (const detail of BUSINESS_DETAILS) {
    const to = after[detail];
    // A detail cleared leaves the places that showed it as they are.
    if (!to) continue;
    const was = before[detail];
    if (to !== was) out.push({ detail, from: [was, SAMPLES[detail]].filter((v): v is string => !!v), to, keepOwn: !!was });
    else if (resent.has(detail)) out.push({ detail, from: [SAMPLES[detail]], to, keepOwn: false });
  }
  return out;
}

/**
 * Carries a change of the site's details from `before` into every place that showed the old value or the sample. The
 * details in `samples` (those an edit names) also replace any sample still shown when their value stays as it was.
 * Returns why it cannot be carried, changing nothing, when a text would grow past what its field holds.
 */
export function carryBusinessDetails(state: ProjectState, before: Texts, samples: Iterable<BusinessDetail> = []): string | null {
  const after = detailTexts(state.site);
  const plan = planSwaps(state, detailSwaps(before, after, samples), undefined, { before, after });
  if ('problem' in plan) return plan.problem;
  commit(plan);
  return null;
}

/**
 * Puts the catalogue's samples back wherever the site's own details show (#2133): a site started from this project for
 * someone else keeps none of its publisher's contact details on its pages, and the samples are what Project health and
 * the export review flag until the new site's details are filled in. A value of the author's own (one kept as theirs,
 * or one that only happens to match) stays as it is. An email link starts afresh, without the subject or copies the
 * old one added. Returns why it cannot be done, changing nothing, when a sample would not fit its field.
 */
export function resetBusinessDetails(state: ProjectState): string | null {
  const before = detailTexts(state.site);
  const swaps = BUSINESS_DETAILS.filter((d) => before[d] && before[d] !== SAMPLES[d]).map((d): DetailSwap => ({
    detail: d,
    from: [before[d]!],
    to: SAMPLES[d],
    keepOwn: false
  }));
  const plan = planSwaps(
    state,
    swaps.map((s) => ({ ...s, fresh: true }))
  );
  if ('problem' in plan) return plan.problem;
  commit(plan);
  return null;
}

/**
 * Where the site's details becoming `site`'s would change what visitors see: the trees whose texts or links change.
 * Empty when nothing shows a detail that changes, or when the change would be refused.
 */
export function changedDetailOwners(state: ProjectState, site: SiteDoc, samples: Iterable<BusinessDetail> = []): OwnerRef[] {
  const before = detailTexts(state.site);
  const after = detailTexts(site);
  const plan = planSwaps(state, detailSwaps(before, after, samples), undefined, { before, after });
  if ('problem' in plan) return [];
  const seen = new Map<string, OwnerRef>();
  for (const w of plan.writes) seen.set(`${w.owner.kind}:${w.owner.id}`, w.owner);
  return [...seen.values()];
}

/**
 * A newly placed section shows the site's details where its design shows the samples, so a Contact section added
 * after Site details are filled in says the real ones from the start. The values the placement was `given` are its own
 * and stay as they are (an object's fields it was not given are its design's). A detail one of its fields has no room
 * for keeps its samples throughout the section, so no text says one address while its link opens another.
 */
export function fillBusinessDetails(state: ProjectState, owner: OwnerRef, node: InstanceNode, given: Record<string, unknown> = {}): void {
  const site = detailTexts(state.site);
  // A map placed with no place of its own shows the site's (#2124).
  const def = Object.hasOwn(state.components, node.definitionId) ? state.components[node.definitionId] : undefined;
  if (def && isMap(def) && !MAP_PLACE_PROPS.some((k) => Object.hasOwn(given, k))) {
    const shown = mapShown(def, node);
    if (mapFollows(shown, {})) commit({ writes: mapWrites(def, owner, node, shown, mapPlaceOf(site)), keeps: [] });
  }
  const all = BUSINESS_DETAILS.filter((d) => site[d]).map((d): DetailSwap => ({
    detail: d,
    from: [SAMPLES[d]],
    to: site[d]!,
    keepOwn: false
  }));
  if (!all.length) return;
  const own = (spot: Pick<Spot, 'prop' | 'itemId' | 'field'>) => {
    if (!Object.hasOwn(given, spot.prop)) return false;
    const v = given[spot.prop];
    return spot.itemId !== undefined || spot.field === undefined || !isRecord(v) || Object.hasOwn(v, spot.field);
  };
  const routing = formDestinationLookup(state);
  // Each design's pairing, read once for the whole change.
  const pairs = new Map<string, Pairing>();
  // Placed but not yet in its tree, so it is visited on its own; `tooLong` collects the details a field has no room for.
  const fill = (swaps: readonly DetailSwap[], tooLong?: Set<BusinessDetail>) =>
    visitNode(
      state,
      owner,
      node,
      (found) => {
        if (own(found)) return undefined;
        // Words beside a link the insert gives keep their number, as the link keeps its own.
        const whole =
          swaps.some((s) => s.from.some((f) => shows(s.detail, found.kind, found.value, f))) ||
          BUSINESS_DETAILS.some((d) => !!site[d] && shows(d, found.kind, found.value, site[d]!));
        const spot = whole || (found.linkAt && own(found.linkAt)) ? { ...found, link: undefined } : found;
        for (const s of swaps) {
          if (spot.kind === 'link' && !linkable(s.detail)) continue;
          if (!s.from.some((f) => shows(s.detail, spot.kind, spot.value, f, spot.link))) continue;
          const next = nextValue(s, spot);
          if (typeof next === 'string' && next.length > spot.max) {
            // Words around the number keep it when the new one has no room; the section's links still fill.
            if (!s.from.some((f) => says(s.detail, String(spot.value), f))) return undefined;
            tooLong?.add(s.detail);
          }
          return next;
        }
        return undefined;
      },
      routing,
      pairs
    );
  // A detail some field has no room for keeps its samples everywhere in the section, its links too; the others fill.
  const tooLong = new Set<BusinessDetail>();
  fill(all, tooLong);
  commit({ writes: fill(all.filter((s) => !tooLong.has(s.detail))), keeps: [] });
}

/**
 * Every place that shows one of the site's details or its sample (only in `only`, when it is given), in the trees'
 * order. `site` looks for other values than the site's own now, such as hours it no longer has.
 */
export function detailPlaces(
  state: ProjectState,
  only?: { owner: OwnerRef; node: GraphNode },
  site: Texts = detailTexts(state.site)
): DetailPlace[] {
  const out: DetailPlace[] = [];
  const routing = formDestinationLookup(state);
  // Each design's pairing, read once for the whole change.
  const pairs = new Map<string, Pairing>();
  for (const { owner, where, node } of nodesOf(state, only)) {
    const kept = keptOf(node);
    // A map that shows the site's place shows its address, and changes with it.
    const def = Object.hasOwn(state.components, node.definitionId) ? state.components[node.definitionId] : undefined;
    if (def && isMap(def) && site.address) {
      const shown = mapShown(def, node);
      if (mapFollows(shown, mapPlaceOf(site)) && typeof shown.address === 'string' && says('address', shown.address, site.address))
        out.push({
          owner,
          where,
          node,
          prop: 'address',
          detail: 'address',
          kind: 'text',
          shows: 'site',
          ...(keepsPlace(kept) ? { kept: true } : {})
        });
    }
    visitNode(
      state,
      owner,
      node,
      (spot) => {
        for (const detail of BUSINESS_DETAILS) {
          if (spot.kind === 'link' && !linkable(detail)) continue;
          const as =
            site[detail] && shows(detail, spot.kind, spot.value, site[detail]!, spot.link)
              ? 'site'
              : shows(detail, spot.kind, spot.value, SAMPLES[detail], spot.link)
                ? 'sample'
                : null;
          if (!as) continue;
          const own = as === 'site' && kept.has(keepKey(detail, spot.key));
          out.push({
            owner,
            where,
            node,
            prop: spot.prop,
            detail,
            kind: spot.kind,
            shows: as,
            ...(own ? { kept: true } : {}),
            ...(spot.itemId !== undefined ? { itemId: spot.itemId } : {}),
            ...(spot.field !== undefined ? { field: spot.field } : {})
          });
          break;
        }
        return undefined;
      },
      routing,
      pairs
    );
  }
  return out;
}

/**
 * "the footer and “Contact”": where places are, the shared parts first, then the rest by title. More than `most`
 * titles are only counted.
 */
function whereList(places: readonly DetailPlace[], most = 3): string {
  const shared = [...new Set(places.filter((p) => p.owner.kind === 'shell').map((p) => `the ${p.where.toLowerCase()}`))];
  const others = new Map<string, string>();
  for (const p of places) if (p.owner.kind !== 'shell') others.set(`${p.owner.kind}:${p.owner.id}`, p.where);
  const titles = [...others.values()];
  const parts = [...shared, ...(titles.length > most ? [`${titles.length} more places`] : titles.map((t) => `“${t}”`))];
  return parts.length < 2 ? parts.join('') : `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}`;
}

const capitalized = (t: string) => t.charAt(0).toUpperCase() + t.slice(1);

/**
 * What each Site details field says about where its detail shows: the places that follow it, the words that match it
 * for now but stay as they are, and, while the site has none, the samples it will replace. A field nothing follows says
 * who reads it. Links with a number or address of their own are named apart (ownLinksNote).
 */
export function publisherDetailNotes(state: ProjectState): Partial<Record<BusinessDetail, string>> {
  const all = detailPlaces(state);
  const out: Partial<Record<BusinessDetail, string>> = {};
  for (const detail of BUSINESS_DETAILS) {
    const places = all.filter((p) => p.detail === detail);
    const following = places.filter((p) => p.shows === 'site' && !p.kept);
    const kept = places.filter((p) => p.kept && p.kind === 'text');
    const samples = places.filter((p) => p.shows === 'sample');
    const it = detail === 'openingHours' ? 'them' : 'it';
    const lines: string[] = [];
    if (following.length) lines.push(`Shown in ${whereList(following)}. Changing ${it} here changes ${it} there too.`);
    else if (samples.length) lines.push(`Replaces the sample ${DETAIL_NAMES[detail]} in ${whereList(samples)}.`);
    else if (detail !== 'openingHours') lines.push(readBy(state, detail));
    if (following.length && samples.length) lines.push(`The sample is still in ${whereList(samples)}.`);
    if (kept.length) {
      const one = onePlace(kept);
      const those = one && detail !== 'openingHours' ? 'that one' : 'those';
      lines.push(
        `${capitalized(whereList(kept))} ${one ? 'has its' : 'have their'} own ${DETAIL_NAMES[detail]}, the same for now. Changing ${it} here won’t change ${those}.`
      );
    }
    if (lines.length) out[detail] = lines.join(' ');
  }
  return out;
}

/** Who reads a detail no page takes from Site details. Search engines take an address from its parts once it has any. */
function readBy(state: ProjectState, detail: BusinessDetail): string {
  const none = `No page takes its ${DETAIL_NAMES[detail]} from here.`;
  return detail === 'address' && sitePublisher(state.site, () => true).postalAddress
    ? `Search engines and AI answer engines read the address parts below instead. ${none}`
    : `Search engines and AI answer engines read it in the site’s business data. ${none}`;
}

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
 * link hidden at every size or in a design nothing places. Entries' own text is not read.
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
        const short = text.length > NAME_MAX ? `${text.slice(0, NAME_MAX - 1).trimEnd()}…` : text;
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
        const wordsOf = new Map<string, unknown>();
        visitNode(
          state,
          owner,
          node,
          (spot) => {
            if (spot.kind === 'link') links.push(spot);
            else if (spot.linkAt) wordsOf.set(spot.linkAt.key, spot.value);
            return undefined;
          },
          routing,
          pairs
        );
        for (const { key, prop, itemId, field, value } of links) {
          const moves = (['telephone', 'email'] as const).some(
            (d) => shows(d, 'link', value, SAMPLES[d]) || (!!site[d] && shows(d, 'link', value, site[d]!) && !kept.has(keepKey(d, key)))
          );
          if (!moves)
            add(value, wordsOf.get(key), { prop, ...(itemId !== undefined ? { itemId } : {}), ...(field !== undefined ? { field } : {}) });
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
    if (schema.type === 'richtext') out.push({ prop, value });
    else if (schema.type === 'object' && isRecord(value) && !isBinding(value)) {
      const base: Record<string, unknown> = isRecord(schema.default) ? schema.default : {};
      for (const [field, f] of Object.entries(schema.fields))
        if (f.type === 'richtext')
          out.push({ prop, field, value: Object.hasOwn(value, field) ? value[field] : (base[field] ?? f.default) });
    } else if (schema.type === 'list' && !schema.feed && !Object.hasOwn(node.listSources ?? {}, prop) && Array.isArray(value)) {
      for (const [field, f] of Object.entries(schema.fields)) {
        if (f.type !== 'richtext') continue;
        for (const item of value as ListItem[])
          if (isRecord(item)) out.push({ prop, itemId: item.id, field, value: Object.hasOwn(item, field) ? item[field] : f.default });
      }
    }
  }
  return out;
}

/** What Telephone or Email says of the links that keep their own: each as its name, a way to it, then where it goes. */
export interface OwnLinksNote {
  links: Array<OwnContactLink & { says: string }>;
  /** How many more there are, and that changing the field leaves them all. */
  closing: string;
}

/** The note under Telephone or Email on the links a change there leaves as they are; undefined when there is none. */
export function ownLinksNote(links: readonly OwnContactLink[], detail: 'telephone' | 'email', most = 3): OwnLinksNote | undefined {
  // The same words going to the same place from one page read as one link.
  const seen = new Map<string, OwnContactLink>();
  for (const l of links) {
    const key = JSON.stringify([l.name, l.opens]);
    if (l.detail === detail && !seen.has(key)) seen.set(key, l);
  }
  const all = [...seen.values()];
  if (!all.length) return undefined;
  const call = detail === 'telephone';
  const more = all.length - most;
  const rest =
    more > 0
      ? `${more} more ${call ? 'call' : 'email'} ${more === 1 ? 'link has' : 'links have'} ${more === 1 ? 'its' : 'their'} own ${call ? 'number' : 'address'}${more === 1 ? '' : call ? 's' : 'es'}. `
      : '';
  return {
    links: all.slice(0, most).map((l) => ({ ...l, says: `${call ? 'dials' : 'writes to'} ${l.opens}.` })),
    closing: `${rest}Changing ${call ? 'Telephone' : 'Email'} here won’t change ${all.length === 1 ? 'that link' : 'those links'}.`
  };
}

/**
 * The opening hours the site would no longer have once `patch` is saved, as its pages show them: null when it has none
 * now, or still has some after it (a schedule left when the note goes, or a note when the schedule does).
 */
function hoursCleared(site: SiteDoc, patch: IdentityPatch): string | null {
  const hours = detailTexts(site).openingHours;
  if (!hours) return null;
  const next = patchIdentity(site.identity, patch, () => true);
  return next.ok && !detailTexts({ ...site, identity: next.value }).openingHours ? hours : null;
}

/**
 * The places that show `hours` because they follow Site details, which clearing them there leaves as they are. A value
 * of the author's own is not one, nor is the sample, which the next hours replace wherever it shows.
 */
function hoursPlaces(state: ProjectState, hours: string): DetailPlace[] {
  if (says('openingHours', hours, SAMPLES.openingHours)) return [];
  return detailPlaces(state, undefined, { openingHours: hours }).filter(
    (p) => p.detail === 'openingHours' && p.shows === 'site' && !p.kept
  );
}

const onePlace = (places: readonly DetailPlace[]) => new Set(places.map((p) => `${p.owner.kind}:${p.owner.id}`)).size === 1;

/**
 * What emptying a field of Site details is about to do to the pages that follow the opening hours (#6528), said before
 * it is saved: the places that would keep the old words for good, and how to have them follow the new ones instead.
 * Undefined when the site keeps hours of some kind, or nothing follows them.
 */
export function clearingHoursNote(state: ProjectState, field: 'openingHours' | 'hoursNote'): string | undefined {
  const hours = hoursCleared(state.site, { [field]: null });
  const places = hours ? hoursPlaces(state, hours) : [];
  if (!places.length) return undefined;
  const instead =
    field === 'hoursNote'
      ? 'press Escape to keep the note, enter the opening hours, then clear the note'
      : 'press Escape to keep these hours, then type the new ones over them or add an hours note before clearing them';
  return `${capitalized(whereList(places, Infinity))} will go on saying “${hours}” and stop following Site details. To change ${onePlace(places) ? 'it' : 'them'} too, ${instead}.`;
}

/** Opening hours cleared from Site details, as the pages showed them, and the places that followed them until then. */
export interface ClearedHours {
  hours: string;
  places: string[];
}

const placeKey = (p: DetailPlace) => JSON.stringify([p.owner.kind, p.owner.id, p.node.id, p.prop, p.itemId, p.field]);

/** The opening hours a change from `before` to `after` cleared, with the places left saying them; null when it cleared none. */
export function clearedHoursIn(before: ProjectState, after: ProjectState): ClearedHours | null {
  const hours = detailTexts(before.site).openingHours;
  if (!hours || detailTexts(after.site).openingHours) return null;
  const places = hoursPlaces(before, hours).map(placeKey);
  return places.length ? { hours, places } : null;
}

/**
 * What is left of opening hours cleared from Site details earlier (#6528): the places that followed them and still say
 * them, and how to have each follow Site details again. Undefined once none does, or the site has those hours again.
 */
export function clearedHoursNote(state: ProjectState, { hours, places: followed }: ClearedHours): string | undefined {
  const now = detailTexts(state.site).openingHours;
  if (now && says('openingHours', now, hours)) return undefined;
  const places = hoursPlaces(state, hours).filter((p) => followed.includes(placeKey(p)));
  if (!places.length) return undefined;
  const one = onePlace(places);
  const again = one ? 'it follows again' : 'they follow again';
  const still = `${capitalized(whereList(places, Infinity))} still ${one ? 'says' : 'say'} “${hours}” and no longer ${one ? 'follows' : 'follow'} Site details.`;
  if (now) return `${still} Change that text to “${now}” there, and ${again}.`;
  return publishesLocalBusiness(state.site)
    ? `${still} Enter the new hours here and change that text to match them, and ${again}.`
    : `${still} Edit the text there if it is out of date.`;
}

/** Whether the site's publisher is a local business, the only kind whose Site details has an Opening hours field. */
export function publishesLocalBusiness(site: SiteDoc): boolean {
  const raw: unknown = site.identity;
  return !!raw && typeof raw === 'object' && !Array.isArray(raw) && (raw as Record<string, unknown>).kind === 'LocalBusiness';
}

/**
 * What the inspector says beside a field that shows one of the site's details, or its sample. `localBusiness` is whether
 * Site details offers the opening hours field (Published by is Local business); without it a sample's note says how to
 * get one rather than pointing at a field that isn't there.
 */
export function placeNote(place: DetailPlace, { localBusiness = true }: { localBusiness?: boolean } = {}): string {
  const name = DETAIL_NAMES[place.detail];
  const plural = place.detail === 'openingHours';
  const what = place.kind === 'link' ? 'Opens' : 'Shows';
  const one = plural ? name : `${/^[aeiou]/.test(name) ? 'an' : 'a'} ${name}`;
  if (place.kept)
    return `${what} ${one} of its own, the same as the site's for now. Changing the site's in Site details leaves ${plural ? 'them' : 'it'}.`;
  if (place.shows === 'site')
    return `${what} the site's ${name} from Site details, and ${plural ? 'changes with them' : 'changes with it'}.`;
  const sample = plural ? `sample ${name}` : `a sample ${name}`;
  if (place.detail === 'openingHours' && !localBusiness)
    return `${what} ${sample}. Set Published by to Local business in Site details to add the site's ${name}.`;
  return `${what} ${sample}. The site's ${name} in Site details ${plural ? 'replace them' : 'replaces it'}.`;
}
