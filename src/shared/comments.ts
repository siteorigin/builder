/**
 * Comments under a collection's entries (#5742): the provider a collection chooses (Giscus, Hyvor Talk, Remark42,
 * Disqus, Cusdis, each an adapter), its settings, and whether visitors click to load them. This is the collection's
 * setting and its checks (#5768), and the contract each adapter's client meets on the entry pages that mount it
 * (#5779, generator/comments.ts). The adapters themselves come after it.
 *
 * An adapter describes its settings as fields. A field of kind `host` is the address of the author's own copy of the
 * service (a self-hosted Remark42 or Cusdis): code from an origin SiteOrigin Studio does not know, which loads in every
 * visitor's browser that opens an entry. So such an address is held to an https origin and nothing more, the assistant
 * changes it only with the author's say (engine/comment-review.ts), and SiteOrigin Studio's own hidden windows never
 * send a request to it (commentRequest, read by quietRequest in shared/integrations.ts).
 */
import type { CollectionComments, CollectionDoc, ProjectState } from './types';
import { hasDetailPages } from './collections';
import { CUSDIS_COMMENTS } from './comments-cusdis';
import { DISQUS_COMMENTS } from './comments-disqus';
import { GISCUS_COMMENTS } from './comments-giscus';
import { HYVOR_TALK_COMMENTS } from './comments-hyvor-talk';
import { REMARK42_COMMENTS } from './comments-remark42';
import { BLOCKED_PORTS } from './public-url';
import { hostRefusal } from './remote-url';

/** One of an adapter's settings, as Collection settings asks for it and the collection keeps it (by `key`). */
export interface CommentField {
  key: string;
  label: string;
  /** What the control says under it. */
  hint?: string;
  placeholder?: string;
  /** Without a value, the provider can't load. */
  required?: boolean;
  /** `host`: the https origin of the author's own copy of the service (commentHost). Absent: text. */
  kind?: 'text' | 'host';
  /** For a `host`: the provider's own origin (one of its `origins`) that it takes the place of, so with a value nothing loads from there. */
  replaces?: string;
  /** The only values it takes, as a menu. Without a value it is the first. `warning`: what choosing it risks, said under the menu. */
  options?: ReadonlyArray<{ value: string; label: string; warning?: string }>;
  /** The longest text it takes, in characters. Absent: COMMENT_VALUE_MAX. */
  max?: number;
  /** The value out of what an author may paste for it (the provider's embed code), or the text as it was. */
  paste?(value: string): string;
  /** Why a text value (trimmed, never empty) can't be used, or null. */
  problem?(value: string): string | null;
}

/** A comment provider: what Collection settings offers, what its settings are, and where its own code comes from. */
export interface CommentAdapter {
  /** Stable lowercase ID, as a collection names its provider: "giscus", "remark42". */
  id: string;
  name: string;
  /** Where the author sets the service up, offered under the provider's choice. */
  setup?: { label: string; url: string };
  /** What the author should know before choosing it (third-party tracking), said under the choice. */
  warning?: string;
  /** Its comments can carry advertising: on a site that asks about Marketing on its own, they wait for that yes too. */
  advertising?: boolean;
  /** What the handover README adds about the provider, a sentence or two of Markdown. */
  handover?: string;
  /**
   * Domains the service loads from under names that can't be listed ahead (a subdomain for each account): SiteOrigin
   * Studio's hidden windows send nothing to them or to any name under them.
   */
  domains?: readonly string[];
  /** The origins a collection's own settings add (the account's subdomain), counted by consent as the rest are. */
  settingOrigins?(settings: Readonly<Record<string, string>>): string[];
  fields: readonly CommentField[];
  /**
   * Every one of its settings out of the provider's whole embed code, pasted into any of its text fields, or null for
   * text that isn't that code. They take the place of all the settings there were (fillCommentSettings).
   */
  fill?(value: string): Record<string, string> | null;
  /** Where the service's own code is served from and talks to, whatever a collection's settings (never the author's own address). */
  origins: readonly string[];
  /**
   * The provider's client, as the website runs it: the source of a plain ES module, written into the website as
   * `runtime/comment-<id>.js` (generator/comments.ts) and loaded only once the visitor may see the comments. It exports
   * `mount(target, context)`, which loads the provider's comments into `target` (an empty element of the entry page's
   * comment region) and returns a CommentMount at once. Loading the module does nothing: all of the provider's work
   * starts in `mount`. The editor's preview never loads it.
   */
  client: string;
}

/** The palette a comment provider shows its comments in, as the page around them is drawn now. */
export type CommentScheme = 'light' | 'dark';

/**
 * What an adapter's `mount` is told of the entry whose comments it shows. The thread (`collectionId` and `entryId`, and
 * the two as one, `thread`) never changes for an entry, whatever its address becomes; `url` is the entry's canonical
 * address, which an address change does change.
 */
export interface CommentMountContext {
  collectionId: string;
  /** The entry's own ID, kept for its life: never its slug. */
  entryId: string;
  /** `collectionId` and `entryId` as one ID (commentThread), for a provider that keys a thread by one string. */
  thread: string;
  /** The entry's canonical address: its SEO canonical, else its public address, else its address where it is open. */
  url: string;
  /** The entry's title. */
  title: string;
  /** The language of the entry's page (a BCP 47 code). */
  language: string;
  colorScheme: CommentScheme;
  /** The collection's settings for the provider, by its fields' keys, as checkCollectionComments keeps them. */
  settings: Readonly<Record<string, string>>;
  /** Aborted as the comments are taken away: work still under way stops, and nothing more is added to the page. */
  signal: AbortSignal;
  /**
   * Says the comments could not load after all, once `mount` has returned (a service's script that never came): the
   * region takes them away and offers Load comments again. Nothing once the signal is aborted.
   */
  failed(error: unknown): void;
}

/**
 * What `mount` returns, at once, before anything it starts has finished: `dispose` takes everything it added away
 * (inside `target` and outside it: scripts, listeners, timers, globals) and may be called more than once;
 * `setColorScheme`, when there is one, moves the comments to the other palette in place. Without it, the region mounts
 * them again in the new palette.
 */
export interface CommentMount {
  dispose(): void;
  setColorScheme?(scheme: CommentScheme): void;
}

/** One ID for an entry's comment thread, from the collection's ID and the entry's own: never its slug. */
export const commentThread = (collectionId: string, entryId: string): string => `${collectionId}/${entryId}`;

/** The longest value a provider's setting takes, unless its field says otherwise. */
export const COMMENT_VALUE_MAX = 300;

/** The longest paste a field with `paste` takes in its box: what is kept of it has the field's own limit. */
export const COMMENT_PASTE_MAX = 2000;

const ADAPTER_ID = /^[a-z][a-z0-9-]{0,39}$/;

/** The providers SiteOrigin Studio offers. Each lands as its own adapter (#5798 to #5802). */
const COMMENT_ADAPTERS: readonly CommentAdapter[] = [
  CUSDIS_COMMENTS,
  REMARK42_COMMENTS,
  HYVOR_TALK_COMMENTS,
  GISCUS_COMMENTS,
  DISQUS_COMMENTS
];

const adapters: CommentAdapter[] = [...COMMENT_ADAPTERS];

/** The comment providers on offer, in the order Collection settings lists them. */
export const commentAdapters = (): readonly CommentAdapter[] => adapters;

/** The provider with this ID, or undefined when SiteOrigin Studio has none. */
export const commentAdapter = (id: unknown): CommentAdapter | undefined =>
  typeof id === 'string' ? adapters.find((a) => a.id === id) : undefined;

/**
 * Adds a provider to those on offer, for as long as it is needed: what it returns takes it away again. Tests register
 * a fixture provider this way; a provider SiteOrigin Studio ships is in COMMENT_ADAPTERS.
 */
export function registerCommentAdapter(adapter: CommentAdapter): () => void {
  if (!ADAPTER_ID.test(adapter.id)) throw new Error(`"${adapter.id}" is not a comment provider ID.`);
  if (commentAdapter(adapter.id)) throw new Error(`A comment provider "${adapter.id}" is already registered.`);
  adapters.push(adapter);
  return () => {
    const i = adapters.indexOf(adapter);
    if (i >= 0) adapters.splice(i, 1);
  };
}

/** A DNS name of two labels or more, each letters, digits and inner hyphens, ending in a name rather than a number. */
const DNS_NAME = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+(?:[a-z][a-z0-9-]{0,61}[a-z0-9]|[a-z]|xn--[a-z0-9-]{1,59})$/;

/**
 * The https origin of an address typed for the author's own copy of a comment service, as it is kept (the host in
 * lower case, an international name in its ASCII form, the default port left out), or null when it can't be one: it
 * needs https:// itself, a public name (no IP address, no name a network keeps to itself, no trailing dot, at most
 * 253 characters), a port browsers open, and nothing after the name but that port and a final slash (no user name or
 * password, path, query or fragment). The typed text is read before the browser's reading of it, which would quietly
 * drop some of that (`/a/..`, a bare `?`).
 */
export function commentHost(value: string): string | null {
  const parts = /^https:\/\/([^/?#\\@\s]+?)(?::(\d+))?\/?$/i.exec(value.trim());
  if (!parts) return null;
  const [, name, digits] = parts;
  if (name.startsWith('[') || name.endsWith('.') || name.includes(':')) return null;
  const port = digits === undefined ? undefined : Number(digits);
  if (port !== undefined && (port < 1 || port > 65535 || BLOCKED_PORTS.has(port))) return null;
  let url: URL;
  try {
    url = new URL(`https://${name}${port !== undefined ? `:${port}` : ''}/`);
  } catch {
    return null;
  }
  const host = url.hostname;
  if (host.length > 253 || !DNS_NAME.test(host) || hostRefusal(host)) return null;
  return url.origin;
}

/** Why an address can't be the author's own copy of `service`, in the words Collection settings shows under it. */
export const commentHostProblem = (service: string): string =>
  `Enter the https:// address your own ${service} is served from, such as https://comments.example.com, with no path after it.`;

/** A collection's comments as checked: the setting as it is kept, or why it can't be one (and the setting it is about). */
export type CommentsCheck = { ok: true; value: CollectionComments } | { ok: false; message: string; field?: string };

/** A provider's settings with embed code pasted into one of its text fields (its adapter's `fill`) read into all of them. */
export function fillCommentSettings(adapter: CommentAdapter, settings: Record<string, string>): Record<string, string> {
  for (const f of adapter.fields) {
    const value = f.options ? undefined : settings[f.key];
    const filled = typeof value === 'string' && value.length <= COMMENT_PASTE_MAX ? adapter.fill?.(value) : null;
    if (filled) return filled;
  }
  return settings;
}

const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

/**
 * A collection's comments setting as it is kept: its provider one SiteOrigin Studio offers, whether they are on and
 * load only on a click, and each of the provider's settings it has a value for, trimmed (an author's own address as
 * commentHost keeps it). Every setting is checked whether comments are on or off, so turning them on never meets a
 * problem saved while they were off.
 */
export function checkCollectionComments(input: unknown): CommentsCheck {
  if (!isRecord(input)) return { ok: false, message: 'Its comments setting is not a set of settings.' };
  const extra = Object.keys(input).find((k) => !['provider', 'enabled', 'clickToLoad', 'settings'].includes(k));
  if (extra !== undefined) return { ok: false, message: `Its comments setting has “${extra.slice(0, 40)}”, which it doesn’t take.` };
  const adapter = commentAdapter(input.provider);
  if (!adapter) {
    const offered = adapters.map((a) => a.id).join(', ');
    return {
      ok: false,
      message: `${typeof input.provider === 'string' ? `“${input.provider.slice(0, 40)}” is not a comment provider SiteOrigin Studio has` : 'Its comment provider is not one SiteOrigin Studio has'}${offered ? ` (${offered})` : ''}.`,
      field: 'provider'
    };
  }
  if (typeof input.enabled !== 'boolean') return { ok: false, message: 'Whether comments are on is not true or false.', field: 'enabled' };
  if (typeof input.clickToLoad !== 'boolean')
    return { ok: false, message: 'Whether comments load on a click is not true or false.', field: 'clickToLoad' };
  const given = input.settings === undefined ? {} : input.settings;
  if (!isRecord(given)) return { ok: false, message: `${adapter.name}’s settings are not a set of settings.`, field: 'settings' };
  const unknown = Object.keys(given).find((k) => !adapter.fields.some((f) => f.key === k));
  if (unknown !== undefined)
    return { ok: false, message: `${adapter.name} has no setting “${unknown.slice(0, 40)}”.`, field: `settings.${unknown.slice(0, 40)}` };
  const filled = fillCommentSettings(adapter, given as Record<string, string>);
  const settings: Record<string, string> = {};
  for (const f of adapter.fields) {
    const raw: unknown = Object.hasOwn(filled, f.key) ? filled[f.key] : undefined;
    const field = `settings.${f.key}`;
    if (raw !== undefined && typeof raw !== 'string') return { ok: false, message: `${adapter.name}’s ${f.label} is not text.`, field };
    const typed = (raw ?? '').trim();
    const value = typed && f.paste ? f.paste(typed) : typed;
    if (!value) {
      if (f.required) return { ok: false, message: `${adapter.name} needs its ${f.label}.`, field };
      continue;
    }
    const max = f.max ?? COMMENT_VALUE_MAX;
    const long = { ok: false as const, message: `${adapter.name}’s ${f.label} is longer than ${max} characters.`, field };
    if (value.length > max) return long;
    if (f.kind === 'host') {
      const host = commentHost(value);
      if (!host) return { ok: false, message: commentHostProblem(adapter.name), field };
      // As it is kept (an international name grows in its ASCII form), so what is saved passes the same check again.
      if (host.length > max) return long;
      settings[f.key] = host;
      continue;
    }
    if (f.options && !f.options.some((o) => o.value === value))
      return { ok: false, message: `${adapter.name}’s ${f.label} is one of ${f.options.map((o) => o.value).join(', ')}.`, field };
    const problem = f.problem?.(value) ?? (/[\u0000-\u001f\u007f]/.test(value) ? `${adapter.name}’s ${f.label} is not one line.` : null);
    if (problem) return { ok: false, message: problem, field };
    settings[f.key] = value;
  }
  return { ok: true, value: { provider: adapter.id, enabled: input.enabled, clickToLoad: input.clickToLoad, settings } };
}

/**
 * The addresses of the author's own copy of its provider that a collection's comments load from: none while they are
 * off, or while the setting can't be used (the website shows no comments then). The provider's own address, typed as
 * the author's, is the provider's.
 */
export function commentOwnOrigins(comments: unknown): string[] {
  const c = comments === undefined ? null : checkCollectionComments(comments);
  if (!c?.ok || !c.value.enabled) return [];
  const adapter = commentAdapter(c.value.provider)!;
  return [
    ...new Set(adapter.fields.flatMap((f) => (f.kind === 'host' && c.value.settings[f.key] ? [c.value.settings[f.key]] : [])))
  ].filter((origin) => !adapter.origins.includes(origin));
}

/**
 * Every address a collection's comments load from: the provider's own, less those the author's own copy takes the place
 * of, and the author's own. None while they are off or can't be used.
 */
export function commentOrigins(comments: unknown): string[] {
  const c = comments === undefined ? null : checkCollectionComments(comments);
  if (!c?.ok || !c.value.enabled) return [];
  const adapter = commentAdapter(c.value.provider)!;
  const own = commentOwnOrigins(c.value);
  const replaced = adapter.fields.flatMap((f) =>
    f.kind === 'host' && f.replaces && own.includes(c.value.settings[f.key]) ? [f.replaces] : []
  );
  const account = adapter.settingOrigins?.(c.value.settings) ?? [];
  return [...adapter.origins.filter((origin) => !replaced.includes(origin)), ...account, ...own];
}

/**
 * The comments a collection's entry pages show, with their provider, or null when they show none: no setting, comments
 * turned off, a setting that can't be used, or no entry pages to show them on.
 */
export function collectionComments(
  settings: Partial<Pick<CollectionDoc, 'pages' | 'comments'>> | undefined
): { adapter: CommentAdapter; comments: CollectionComments } | null {
  if (!settings || settings.comments === undefined || !hasDetailPages(settings)) return null;
  const c = checkCollectionComments(settings.comments);
  if (!c.ok || !c.value.enabled) return null;
  return { adapter: commentAdapter(c.value.provider)!, comments: c.value };
}

/**
 * The addresses of the author's own a collection's entry pages load comments from: its comments' (commentOwnOrigins)
 * while it has entry pages to show them on, and none without.
 */
export const collectionCommentOrigins = (settings: Partial<Pick<CollectionDoc, 'pages' | 'comments'>> | undefined): string[] =>
  settings && hasDetailPages(settings) ? commentOwnOrigins(settings.comments) : [];

/** The author's own comment addresses of the open project's builds, as its hidden windows opened them (rememberCommentHosts). */
const ownHosts = new Set<string>();

/**
 * Remembers the addresses of the author's own comment services every collection loads comments from, so SiteOrigin
 * Studio's hidden windows send nothing to them: called as a website is built to be opened there, beside
 * rememberOwnIntegrations. Kept while the project is open, so rechecking a build made before an address changed, or
 * before comments were turned off, is quiet too.
 */
export function rememberCommentHosts(collections: ProjectState['collections'] | undefined): void {
  for (const c of Object.values(collections ?? {})) for (const origin of collectionCommentOrigins(c?.settings)) ownHosts.add(origin);
}

/** Forgets the remembered addresses: their project closed, and the next one's builds remember their own. */
export function forgetCommentHosts(): void {
  ownHosts.clear();
}

/** Whether a request goes to a comment service: a provider's own, or the author's own copy of one a build loaded. */
export function commentRequest(url: string): boolean {
  let origin: string;
  let host: string;
  try {
    ({ origin, hostname: host } = new URL(url));
  } catch {
    return false;
  }
  // A final dot names the same host.
  host = host.replace(/\.$/, '');
  return (
    ownHosts.has(origin) ||
    adapters.some((a) => a.origins.includes(origin) || !!a.domains?.some((d) => host === d || host.endsWith(`.${d}`)))
  );
}
