import type { Diagnostic } from '@pipeline/validate';
import type { OwnerRef, ProjectState } from '@shared/types';
import { treeFor } from '@shared/model';

/**
 * Pictures a run leaves without alt text (#3967). The model cannot see a picture, so one the author picked by sight
 * whose library entry suggests no alt text is placed blank unless the author is asked what it shows. The validator's
 * ALT_MISSING warning never stops a run, so the run says so itself: it asks the model once to ask the author, and names
 * what is still blank on the result.
 */

/** The library picture a node image's warning is about, read from the field it names: '' when it names none. */
function assetAt(state: ProjectState, d: Diagnostic): string {
  if (!d.owner || !d.nodeId || !d.at) return '';
  const tree = treeFor(state, d.owner as OwnerRef);
  const node = tree && Object.hasOwn(tree.nodes, d.nodeId) ? tree.nodes[d.nodeId] : undefined;
  if (!node) return '';
  // A placement with no value of its own shows its component's default, as the validator reads it.
  const def =
    node.kind === 'instance' && Object.hasOwn(state.components, node.definitionId) ? state.components[node.definitionId] : undefined;
  let v: unknown =
    node.kind === 'image'
      ? node.image
      : node.kind !== 'instance'
        ? undefined
        : Object.hasOwn(node.props, d.at.prop)
          ? node.props[d.at.prop]
          : def && Object.hasOwn(def.properties, d.at.prop)
            ? def.properties[d.at.prop].default
            : undefined;
  const { itemId, field } = d.at;
  if (itemId !== undefined)
    v = Array.isArray(v) ? (v as Array<Record<string, unknown>>).find((x) => x && typeof x === 'object' && x.id === itemId) : undefined;
  if (field !== undefined) v = v && typeof v === 'object' ? (v as Record<string, unknown>)[field] : undefined;
  const id = v && typeof v === 'object' ? (v as { assetId?: unknown }).assetId : undefined;
  return typeof id === 'string' ? id : '';
}

/**
 * Where a missing description is, and of which picture: its owner, node and field (or its site), and the library
 * picture there, so a blank photo swapped for another blank one is new. Never its words, which name a page's title.
 */
const placeOf = (state: ProjectState, d: Diagnostic) =>
  `${d.owner?.kind ?? ''}:${d.owner?.id ?? ''}|${d.nodeId ?? ''}|${d.site ?? ''}|${d.at ? `${d.at.prop}|${d.at.itemId ?? ''}|${d.at.field ?? ''}` : ''}|${assetAt(state, d)}`;

/** The ALT_MISSING warnings in `after` (of `afterState`) that `before` (of `beforeState`) did not have, each place matched once. */
export function introducedMissingAlt(
  before: readonly Diagnostic[],
  after: readonly Diagnostic[],
  beforeState: ProjectState,
  afterState: ProjectState
): Diagnostic[] {
  const left = new Map<string, number>();
  for (const d of before) if (d.code === 'ALT_MISSING') left.set(placeOf(beforeState, d), (left.get(placeOf(beforeState, d)) ?? 0) + 1);
  return after.filter((d) => {
    if (d.code !== 'ALT_MISSING') return false;
    const key = placeOf(afterState, d);
    const n = left.get(key) ?? 0;
    left.set(key, n - 1);
    return n <= 0;
  });
}

/** How many pictures one nudge names; the rest are counted. */
const NUDGE_LIMIT = 8;

/**
 * Sent once when a run finishes with pictures it left without alt text. With `described` (#4267), the run has
 * describe_image: each picture is named by its assetId where the warning's field shows one, and is described first.
 */
export function missingAltNudge(found: readonly Diagnostic[], described?: { state: ProjectState }): string {
  const where = (d: Diagnostic) =>
    [
      d.owner ? `${d.owner.kind} ${d.owner.id}` : '',
      d.nodeId ? `node ${d.nodeId}` : '',
      d.at ? `prop ${d.at.prop}${d.at.itemId ? `, item ${d.at.itemId}` : ''}${d.at.field ? `, field ${d.at.field}` : ''}` : '',
      described && assetAt(described.state, d) ? `assetId ${assetAt(described.state, d)}` : ''
    ]
      .filter(Boolean)
      .join(', ');
  const lines = found.slice(0, NUDGE_LIMIT).map((d) => `- ${d.message}${where(d) ? ` (${where(d)})` : ''}`);
  if (found.length > NUDGE_LIMIT) lines.push(`- …and ${found.length - NUDGE_LIMIT} more like these.`);
  return [
    'Pictures this request placed have no alt text, so screen readers and search engines get nothing for them:',
    ...lines,
    described
      ? "Use a picture's altSuggestion when it has one. Otherwise call describe_image for it and write the alt text it returns, and name that alt text in your reply so the author can check it. Where it fails, or says a picture looks decorative, ask the author with request_clarification what each such picture shows (one question, with a choice to set it later, and for one that looks decorative a choice to mark it decorative), then write their words as its alt text, or mark it decorative only when they choose that. Never use a picture's description, a private note. Never ask again about a picture the author already chose to set later: leave it, and say in your reply that its alt text still needs writing."
      : "You cannot see them. Use a picture's altSuggestion when it has one. Otherwise ask the author with request_clarification what each shows (one question, with a choice to set it later), then write their words as its alt text, or mark a picture decorative when they say it shows nothing a visitor needs. Never use a picture's description, a private note. Never ask again about a picture the author already chose to set later: leave it, and say in your reply that its alt text still needs writing."
  ].join('\n');
}

/** What the image describer made of a library picture in this run (#4267): alt text it gave, or its decorative verdict. */
export interface Described {
  /** Each alt text it gave, with the model that wrote it, as the result card names it. */
  alts: Map<string, string>;
  /** The model that found it purely decorative, or null when none did. */
  decorative: string | null;
}

/** Records one description of `assetId` by model `by` in `described` (#4267). */
export function noteDescription(
  described: Map<string, Described>,
  assetId: string,
  description: { kind: 'alt'; text: string } | { kind: 'decorative' },
  by: string
): void {
  const d = described.get(assetId) ?? { alts: new Map<string, string>(), decorative: null };
  if (description.kind === 'alt') d.alts.set(plain(description.text), by);
  else d.decorative = by;
  described.set(assetId, d);
}

/** Where an element keeps its style rules (see isBackgroundPath in engine/image-uses.ts). */
const STYLE_KEYS = new Set(['styles', 'overrides', 'itemOverrides', 'variant']);

/** Alt text as it is compared: spaces run together and trimmed, as the edits that write it keep it. */
const plain = (alt: unknown): string => (typeof alt === 'string' ? alt.replace(/\s+/g, ' ').trim() : '');

/**
 * Every place `state` shows library picture `assetId`, each as its alt text and whether it is decorative: an image
 * value anywhere in the pages, the shared header and footer, the components' defaults and the posts (a picture in a
 * post's text included), and a post's featured image, whose words the post holds beside it.
 */
function pictureTexts(state: ProjectState, assetId: string): Array<{ alt: string; decorative: boolean }> {
  const out: Array<{ alt: string; decorative: boolean }> = [];
  const seen = new Set<unknown>();
  // `styled`: inside an element's style rules, where a backgroundImage is painted behind it (isBackgroundPath) and has
  // no words of its own to write. A content property that happens to be called backgroundImage is a picture like any.
  const walk = (v: unknown, styled: boolean): void => {
    if (!v || typeof v !== 'object' || seen.has(v)) return;
    seen.add(v);
    if (Array.isArray(v)) {
      for (const x of v) walk(x, styled);
      return;
    }
    const o = v as Record<string, unknown>;
    if (o.assetId === assetId) out.push({ alt: plain(o.alt), decorative: o.decorative === true });
    if (o.featuredImage === assetId) out.push({ alt: plain(o.featuredImageAlt), decorative: o.featuredImageDecorative === true });
    for (const k of Object.keys(o)) if (!(styled && k === 'backgroundImage')) walk(o[k], styled || STYLE_KEYS.has(k));
  };
  walk(state.pages, false);
  walk(state.site, false);
  walk(state.components, false);
  walk(state.collections, false);
  return out;
}

/** The places in `after` showing the picture that `before` did not, each told apart by its words and decorative mark. */
function introducedTexts(before: ProjectState, after: ProjectState, assetId: string) {
  const key = (t: { alt: string; decorative: boolean }) => `${t.decorative ? 'd' : 'a'}|${t.alt}`;
  const left = new Map<string, number>();
  for (const t of pictureTexts(before, assetId)) left.set(key(t), (left.get(key(t)) ?? 0) + 1);
  return pictureTexts(after, assetId).filter((t) => {
    const n = left.get(key(t)) ?? 0;
    left.set(key(t), n - 1);
    return n <= 0;
  });
}

/**
 * The first picture the describer found decorative (#4267) that `next` marks decorative in more places than `before`
 * did, or null. The verdict is only an offer: a run marks such a picture decorative only when the author said so.
 */
export function newlyDecorative(before: ProjectState, next: ProjectState, described: ReadonlyMap<string, Described>): string | null {
  for (const [assetId, d] of described) {
    if (!d.decorative) continue;
    const count = (s: ProjectState) => pictureTexts(s, assetId).filter((t) => t.decorative).length;
    if (count(next) > count(before)) return assetId;
  }
  return null;
}

/**
 * Whether words the author wrote ask for a picture to be decorative: "decorative", with no word of refusal anywhere in
 * them ("no", "not", "never", "without", "non-", "-n't", "instead", "rather", "unless", "avoid"). It errs towards no: a run it refuses asks the author, and one
 * it lets through publishes a picture with no words.
 */
export const asksDecorative = (text: string): boolean =>
  /\bdecorative\b/i.test(text) && !/\b(?:no|not|never|without|non|nope|instead|rather|unless|except|avoid|stop)\b|n['’]t\b/i.test(text);

/**
 * The result card's rows for pictures the run described (#4267): alt text it wrote from a description, named for the
 * author to check, and a picture the describer found decorative that the run placed or changed without marking it so,
 * offered to be marked decorative. A picture placed with other words, or put back as it was, has no row.
 */
export function describedAltChecks(
  before: ProjectState,
  after: ProjectState,
  described: ReadonlyMap<string, Described>
): Array<{ status: 'unverified'; text: string }> {
  const rows: Array<{ status: 'unverified'; text: string }> = [];
  for (const [assetId, d] of described) {
    const asset = Object.hasOwn(after.assets.assets, assetId) ? after.assets.assets[assetId] : undefined;
    if (!asset) continue;
    const added = introducedTexts(before, after, assetId).filter((t) => !t.decorative);
    for (const alt of new Set(added.map((t) => t.alt)))
      if (alt && d.alts.has(alt))
        rows.push({
          status: 'unverified',
          text: `The alt text of ${asset.name}, “${alt}”, was written from a description by ${d.alts.get(alt)}. Check that it says what matters.`
        });
    if (d.decorative && added.length)
      rows.push({
        status: 'unverified',
        text: `${d.decorative} found ${asset.name} purely decorative. If it adds nothing the words around it don’t say, mark it decorative where it is placed.`
      });
  }
  return rows;
}

/** The result card's row for a picture the run left without alt text. */
// The node image's warning says only what is missing; the others already say what to do.
export const missingAltCheck = (d: Diagnostic): string =>
  /has no alt text\.$/.test(d.message) ? `${d.message} Add a few words saying what it shows.` : d.message;
