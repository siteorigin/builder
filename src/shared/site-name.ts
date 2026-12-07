/**
 * The site's name where the shared header and footer show it (#31). A brand label that says the site's name follows
 * it when the site is renamed, and so does the footer's copyright line while the holder it names right after the ©
 * and year is the site. A label or line that says something else is the author's own, and a rename keeps it.
 *
 * What a placement shows says whether it follows, so the editor can say so beside the field, and the engine applies
 * the rule to every rename alike, made by hand or by the AI. The one case the text cannot tell is the author's own
 * label that a rename makes equal to the site's name (a masthead the site is then named after): the placement keeps
 * that label through later renames (`InstanceNode.keepsText`) until the author edits it.
 */
import type { ComponentDefinition, InstanceNode, ProjectState } from './types';
import type { ShellPart } from './page-shell';

/** The property a shared header or footer shows the site's name in. */
export const BRAND_PROP = 'siteName';
/** The footer property that holds its copyright line. */
export const COPYRIGHT_PROP = 'copyright';
/**
 * A copyright line that says `{year}` in its year position (right after the ©, or ending a range there, as in
 * "© 2019–{year} Acme") shows the year the site is built in, so it never goes out of date (#828). The site build reads
 * the year when it runs; the project keeps the token.
 */
export const COPYRIGHT_YEAR = '{year}';
const YEAR_LINE = /^(©\s*(?:\d{4}\s*[-–—]\s*)?)\{year\}(?!\d)/;
/** The year position of a line as the site shows it: the year right after the ©, or a range's last year. */
const SHOWN_YEARS = [/^(©\s*)(\d{4})(?!\d)/, /^(©\s*\d{4}\s*[-–—]\s*)(\d{4})(?!\d)/];

/** A copyright line's words before and after its `{year}`, or null when it names no year that way. */
export function copyrightYearParts(line: string): [string, string] | null {
  const m = YEAR_LINE.exec(line);
  return m ? [m[1], line.slice(m[0].length)] : null;
}

/** A copyright line as the site shows it in `year`. Text without a `{year}` in its year position is shown as it is. */
export function shownCopyright(line: string, year: number = new Date().getFullYear()): string {
  const parts = copyrightYearParts(line);
  return parts ? `${parts[0]}${year}${parts[1]}` : line;
}

/**
 * What an edit of a copyright line typed over the words the site showed (`next`) stores, when the line says
 * `{year}`: the year the edit left where it was shown stays the token, so editing the rest (the words, the © and a
 * first year before it) keeps the year current. Typing another year in its place makes it that fixed year.
 */
export function keptCopyrightYear<T>(current: unknown, next: T, year: number = new Date().getFullYear()): T {
  if (typeof current !== 'string' || typeof next !== 'string') return next;
  if (!copyrightYearParts(current)) return next;
  // The first year shown is the one the line says first: a range's last year only when that first one is not this year.
  const shown = SHOWN_YEARS.map((shape) => shape.exec(next)).find((m) => m?.[2] === String(year));
  return (shown ? `${shown[1]}${COPYRIGHT_YEAR}${next.slice(shown[0].length)}` : next) as T;
}

/** The properties that follow the site's name. */
const BRAND_TEXT = [BRAND_PROP, COPYRIGHT_PROP] as const;

/** A property that holds plain text in this design. */
const textProp = (def: ComponentDefinition, prop: string) => Object.hasOwn(def.properties, prop) && def.properties[prop].type === 'string';

/** The text a placement shows for a property: its own, or the design's default (as the site build reads it). */
function shown(def: ComponentDefinition, node: InstanceNode, prop: string): string | undefined {
  const own = Object.hasOwn(node.props, prop) ? node.props[prop] : undefined;
  const v = own ?? def.properties[prop].default;
  return typeof v === 'string' ? v : undefined;
}

/** The most text a property holds (the engine's limit for text without one of its own). */
const maxLength = (def: ComponentDefinition, prop: string): number => {
  const schema = def.properties[prop];
  return (schema.type === 'string' && schema.maxLength) || 2000;
};

/** The brand label a placement shows. */
export const brandLabel = (p: { node: InstanceNode; def: ComponentDefinition }): string => (shown(p.def, p.node, BRAND_PROP) ?? '').trim();

/** A header showing its logo alone shows no name (the shared header's "Show site name" turned off). */
function nameHidden(def: ComponentDefinition, node: InstanceNode): boolean {
  const value = (prop: string) =>
    (Object.hasOwn(node.props, prop) ? node.props[prop] : undefined) ??
    (Object.hasOwn(def.properties, prop) ? def.properties[prop].default : undefined);
  return value('showSiteName') === false && !!(value('logo') as { assetId?: unknown } | null | undefined)?.assetId;
}

/** A site name as the site keeps it: one line, without spaces around it. */
export const siteNameText = (name: string): string => name.replace(/\s*[\r\n]+\s*/g, ' ').trim();

/** The shared header and footer themselves: each one's top-level placement whose design shows the site's name. */
export function brandPlacements(state: ProjectState): Array<{ part: ShellPart; node: InstanceNode; def: ComponentDefinition }> {
  const out: Array<{ part: ShellPart; node: InstanceNode; def: ComponentDefinition }> = [];
  for (const part of ['header', 'footer'] as const) {
    const tree = state.site.shell[part];
    for (const id of tree?.rootIds ?? []) {
      const node = Object.hasOwn(tree.nodes, id) ? tree.nodes[id] : undefined;
      if (node?.kind !== 'instance') continue;
      const def = Object.hasOwn(state.components, node.definitionId) ? state.components[node.definitionId] : undefined;
      if (def && textProp(def, BRAND_PROP)) out.push({ part, node, def });
    }
  }
  return out;
}

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * `text` with each `{siteName}` replaced by `name`. A name that ends in a full stop ("Crumb & Co.") shares it with a
 * full stop the template puts right after the placeholder, so "© {year} {siteName}. All rights reserved." reads
 * "© 2026 Crumb & Co. All rights reserved." rather than "Co..".
 */
export function fillSiteName(text: string, name: string): string {
  if (!text.includes('{siteName}')) return text;
  return text.replace(/\{siteName\}(\.?)/g, (_, stop: string) => (stop && name.endsWith('.') ? name : name + stop));
}

/**
 * The copyright line with `next` in place of `previous`, when the line gives `previous` as its holder: right after
 * the © and the year (or years, the last of which may be `{year}`), and ending there or at a full stop. Null for any
 * other line, such as one naming "Acme, Inc." or "Acme Photography" for a site called Acme. A name's own final full
 * stop ("Co.") and the sentence's full stop after the holder are one stop: the renamed line has exactly one.
 */
export function renamedCopyright(line: string, previous: string, next: string): string | null {
  if (!previous) return null;
  const years = '(?:\\d{4}(?:\\s*[-–—]\\s*(?:\\d{4}|\\{year\\}))?|\\{year\\})';
  const after = previous.endsWith('.') ? '(?=$|\\s)' : '(?=$|\\.(?:\\s|$))';
  const m = line.match(new RegExp(`^(©\\s*${years}\\s+)${escape(previous)}${after}`));
  if (!m) return null;
  let rest = line.slice(m[0].length);
  if (previous.endsWith('.')) {
    // The holder's own stop ended the sentence: the new holder keeps one.
    return `${m[1]}${next.endsWith('.') ? next : `${next}.`}${rest}`;
  }
  if (next.endsWith('.') && rest.startsWith('.')) rest = rest.slice(1);
  return `${m[1]}${next}${rest}`;
}

/** Whether a property's text says the site's name `name`: the whole brand label, or the copyright line's holder. */
function says(prop: string, text: string, name: string): boolean {
  return prop === BRAND_PROP ? text.trim() === name : renamedCopyright(text, name, name) !== null;
}

/** The brand properties a placement keeps through renames (see InstanceNode.keepsText). */
const kept = (node: InstanceNode): string[] =>
  Array.isArray(node.keepsText) ? node.keepsText.filter((p): p is string => typeof p === 'string') : [];

function setKept(node: InstanceNode, props: Iterable<string>) {
  const list = [...props];
  if (list.length) node.keepsText = list;
  else delete node.keepsText;
}

/** An edit of a property makes its text the author's choice again: it follows the site's name if it says it. */
export function releaseKept(node: InstanceNode, prop: string): void {
  if (kept(node).includes(prop))
    setKept(
      node,
      kept(node).filter((p) => p !== prop)
    );
}

/**
 * Whether a placement's property follows the site's name: `true` or `false` for the brand label and the copyright
 * line of the shared header or footer, `undefined` for any other property or placement.
 */
export function followsSiteName(state: ProjectState, node: InstanceNode, prop: string): boolean | undefined {
  const placed = brandPlacements(state).find((p) => p.node === node);
  if (!placed || !(BRAND_TEXT as readonly string[]).includes(prop) || !textProp(placed.def, prop)) return undefined;
  const text = shown(placed.def, node, prop);
  return text !== undefined && !kept(node).includes(prop) && says(prop, text, state.site.name);
}

/**
 * Carries a rename from `previous` to `next` into the shared header and footer: each brand label that says the old
 * name, and each copyright line that gives it as its holder, now says the new one. Everything else is kept, and an
 * author's label the new name happens to match is marked to stay as it is.
 *
 * Returns why the rename cannot be carried, changing nothing, when a following text would grow past what its
 * property holds: the author shortens the name, or gives that placement its own text first.
 */
export function carrySiteName(state: ProjectState, previous: string, next: string): string | null {
  if (previous === next) return null;
  const changes: Array<() => void> = [];
  for (const { part, node, def } of brandPlacements(state)) {
    const keep = new Set(kept(node));
    for (const prop of BRAND_TEXT) {
      if (!textProp(def, prop)) continue;
      const text = shown(def, node, prop);
      // Kept until now: it keeps its text, which differs from the site's name from here on.
      const wasKept = keep.delete(prop);
      if (text === undefined) continue;
      if (!wasKept && says(prop, text, previous)) {
        const renamed = prop === BRAND_PROP ? next : renamedCopyright(text, previous, next)!;
        const max = maxLength(def, prop);
        if (renamed.length > max)
          return `The ${part}'s ${def.properties[prop].label.toLowerCase()} follows the site name and holds at most ${max} characters. Use a shorter name, or give the ${part} its own text first.`;
        changes.push(() => (node.props[prop] = renamed));
      } else if (says(prop, text, next)) keep.add(prop);
    }
    changes.push(() => setKept(node, keep));
  }
  for (const change of changes) change();
  return null;
}

/** What a brand field says about the site's name: whether it follows it, and so changes with a rename. */
export function followNote(state: ProjectState, node: InstanceNode, prop: string): { follows: boolean; text: string } | undefined {
  if (prop === TAGLINE_PROP) return taglineNote(state, node);
  const follows = followsSiteName(state, node, prop);
  if (follows === undefined) return undefined;
  if (prop === BRAND_PROP)
    return {
      follows,
      text: follows ? 'Follows the site name: renaming the site changes it too.' : 'Its own name: renaming the site leaves it as it is.'
    };
  const said = follows ? 'Names the site, so renaming the site changes it too.' : 'Its own wording: renaming the site leaves it as it is.';
  const line = node.props[prop] ?? state.components[node.definitionId]?.properties[prop]?.default;
  return {
    follows,
    text: typeof line === 'string' && copyrightYearParts(line) ? `${said} {year} shows the year the site is built in.` : said
  };
}

/**
 * What the site's name field says about where else the name shows: the shared header and footer that follow it, and
 * each one that keeps a name of its own. Undefined when neither shows a name.
 */
export function siteNameNote(state: ProjectState): string | undefined {
  const placed = brandPlacements(state).filter((p) => !nameHidden(p.def, p.node));
  if (!placed.length) return undefined;
  const following = placed.filter((p) => followsSiteName(state, p.node, BRAND_PROP));
  const own = placed.filter((p) => !following.includes(p));
  const parts = (list: typeof placed) => [...new Set(list.map((p) => p.part))].join(' and ');
  const out: string[] = [];
  if (following.length) out.push(`The ${parts(following)} ${following.length === 1 ? 'shows' : 'show'} it too.`);
  for (const p of own) out.push(`The ${p.part} keeps its own name: “${brandLabel(p)}”`);
  return out.join(' ');
}

// ---------------------------------------------------------------------------
// The footer's tagline and the site's description (#1882)
// ---------------------------------------------------------------------------

/** The shared footer property that holds its tagline, which follows the site's description while it says it. */
export const TAGLINE_PROP = 'tagline';

/** The shared footer itself: its top-level placements whose design has a plain-text tagline. */
export function taglinePlacements(state: ProjectState): Array<{ node: InstanceNode; def: ComponentDefinition }> {
  const out: Array<{ node: InstanceNode; def: ComponentDefinition }> = [];
  const tree = state.site.shell.footer;
  for (const id of tree?.rootIds ?? []) {
    const node = Object.hasOwn(tree.nodes, id) ? tree.nodes[id] : undefined;
    if (node?.kind !== 'instance') continue;
    const def = Object.hasOwn(state.components, node.definitionId) ? state.components[node.definitionId] : undefined;
    if (def && textProp(def, TAGLINE_PROP)) out.push({ node, def });
  }
  return out;
}

/** A description and a tagline say the same thing when their words match, line breaks and spacing aside. */
const words = (t: string) => t.replace(/\s+/g, ' ').trim();
/** Whether a tagline says the description `description`: an empty one never does, so a hidden tagline stays hidden. */
const saysDescription = (text: string, description: string) => !!words(description) && words(text) === words(description);

/**
 * Whether a placement's tagline follows the site's description: `true` or `false` for the shared footer's tagline,
 * `undefined` for any other property or placement.
 */
export function followsSiteDescription(state: ProjectState, node: InstanceNode, prop: string): boolean | undefined {
  const placed = prop === TAGLINE_PROP ? taglinePlacements(state).find((p) => p.node === node) : undefined;
  if (!placed) return undefined;
  const text = shown(placed.def, node, TAGLINE_PROP);
  return text !== undefined && !kept(node).includes(TAGLINE_PROP) && saysDescription(text, state.site.description);
}

/** Under the footer's tagline: whether it follows the site's description. Nothing for an empty one. */
function taglineNote(state: ProjectState, node: InstanceNode): { follows: boolean; text: string } | undefined {
  const follows = followsSiteDescription(state, node, TAGLINE_PROP);
  if (follows === undefined) return undefined;
  if (follows) return { follows, text: 'Shows the site’s description, so changing it in Site details changes this too.' };
  const placed = taglinePlacements(state).find((p) => p.node === node)!;
  return words(shown(placed.def, node, TAGLINE_PROP) ?? '')
    ? { follows, text: 'Its own wording: changing the site’s description leaves it as it is.' }
    : undefined;
}

/** What the site's description field says about the footer: its tagline shows the description too. */
export function siteDescriptionNote(state: ProjectState): string | undefined {
  return taglinePlacements(state).some((p) => followsSiteDescription(state, p.node, TAGLINE_PROP))
    ? 'The footer’s tagline shows it too.'
    : undefined;
}

/**
 * Carries a change of the site's description from `previous` to `next` into the shared footer's tagline (#1882): a
 * tagline that says the old description says the new one, written as the field holds text (`fit`). A tagline of the
 * author's own is kept, and so is any tagline when the description is cleared, so clearing it never empties the
 * footer. An author's tagline the new description happens to match is marked to stay as it is, as a brand label is.
 *
 * Returns why the change cannot be carried, changing nothing, when a following tagline can't hold the new description
 * (a design whose tagline is shorter): the author shortens the description, or gives the footer its own tagline first.
 */
export function carrySiteDescription(
  state: ProjectState,
  previous: string,
  next: string,
  fit: (def: ComponentDefinition, node: InstanceNode, text: string) => { value: string } | { problem: string }
): string | null {
  if (previous === next) return null;
  const changes: Array<() => void> = [];
  for (const { node, def } of taglinePlacements(state)) {
    const keep = new Set(kept(node));
    const text = shown(def, node, TAGLINE_PROP);
    // Kept until now: it keeps its text, which differs from the description from here on.
    const wasKept = keep.delete(TAGLINE_PROP);
    if (text === undefined) continue;
    if (!wasKept && saysDescription(text, previous)) {
      if (words(next)) {
        const written = fit(def, node, next);
        if ('problem' in written)
          return `The footer’s tagline shows the site’s description and can’t hold this one: ${written.problem} Use a shorter description, or give the footer its own tagline first.`;
        changes.push(() => (node.props[TAGLINE_PROP] = written.value));
      }
    } else if (saysDescription(text, next)) keep.add(TAGLINE_PROP);
    changes.push(() => setKept(node, keep));
  }
  for (const change of changes) change();
  return null;
}
