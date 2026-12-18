/**
 * Which crawlers the website asks to stay away, as its robots.txt says it (RFC 9309, https://www.rfc-editor.org/rfc/rfc9309.html),
 * and whether its pages also ask AI services not to train on them (`<meta name="robots" content="noai, noimageai">`).
 *
 * The author picks a preset: everyone in (the default, the robots.txt the website always had), AI training crawlers
 * out, or every AI crawler out. Or Custom, which starts from one of those and changes it: a whole kind of listed crawler
 * let in or kept out at once, a crawler let in or kept out by name (whatever its kind's choice), and paths no crawler
 * may fetch. Every crawler not named follows the `User-agent: *` group, which lets it in,
 * so search engines, link previews and crawlers no list has heard of keep working whatever is chosen, unless a path
 * closes the whole site to all of them.
 *
 * The site keeps only what differs from the default (`SiteDoc.crawlerPolicy`, see `storedCrawlerPolicy`), and reads a
 * hand-edited value as far as it can be used (`crawlerRules`), keeping a crawler out when in doubt, so a damaged entry
 * never crashes the website or lets in a crawler the rest of the policy keeps out.
 */
import type { SiteDoc } from './types';
import type { Checked } from './site-identity';
import { publicUrl, siteMount } from './public-url';
import { crawlerPathMatches } from './storefront/crawler-paths';

export const CRAWLER_KINDS = ['search', 'ai-search', 'ai-assistant', 'ai-training'] as const;
export type CrawlerKind = (typeof CRAWLER_KINDS)[number];
export type CrawlerAction = 'allow' | 'disallow';

export interface KnownCrawler {
  /** Its product token, as robots.txt names it. Crawlers match it whatever its case. */
  token: string;
  /** Who runs it. */
  operator: string;
  kind: CrawlerKind;
  /** What it fetches pages for, in a few words. */
  purpose: string;
}

/**
 * The crawlers the presets name, and Site settings lists. Search engines first, then the crawlers AI answer engines
 * cite pages from, the fetchers AI assistants open a page with when a person asks them to, and those that gather
 * pages to train AI models.
 */
export const KNOWN_CRAWLERS: readonly KnownCrawler[] = [
  { token: 'Googlebot', operator: 'Google', kind: 'search', purpose: 'Google Search' },
  { token: 'Bingbot', operator: 'Microsoft', kind: 'search', purpose: 'Bing, and the search results of assistants built on it' },
  { token: 'DuckDuckBot', operator: 'DuckDuckGo', kind: 'search', purpose: 'DuckDuckGo search results' },
  { token: 'Applebot', operator: 'Apple', kind: 'search', purpose: 'Spotlight, Siri and Safari suggestions' },
  { token: 'OAI-SearchBot', operator: 'OpenAI', kind: 'ai-search', purpose: 'ChatGPT search results' },
  { token: 'Claude-SearchBot', operator: 'Anthropic', kind: 'ai-search', purpose: 'Claude search results' },
  { token: 'PerplexityBot', operator: 'Perplexity', kind: 'ai-search', purpose: 'Perplexity search results' },
  { token: 'ChatGPT-User', operator: 'OpenAI', kind: 'ai-assistant', purpose: 'Pages ChatGPT opens when a person asks it to' },
  { token: 'Claude-User', operator: 'Anthropic', kind: 'ai-assistant', purpose: 'Pages Claude opens when a person asks it to' },
  { token: 'Perplexity-User', operator: 'Perplexity', kind: 'ai-assistant', purpose: 'Pages Perplexity opens when a person asks it to' },
  { token: 'GPTBot', operator: 'OpenAI', kind: 'ai-training', purpose: 'Training OpenAI’s models' },
  { token: 'ClaudeBot', operator: 'Anthropic', kind: 'ai-training', purpose: 'Training Anthropic’s models' },
  { token: 'Google-Extended', operator: 'Google', kind: 'ai-training', purpose: 'Training Gemini models, and grounding their answers' },
  { token: 'Applebot-Extended', operator: 'Apple', kind: 'ai-training', purpose: 'Training Apple’s models on pages Applebot fetched' },
  { token: 'CCBot', operator: 'Common Crawl', kind: 'ai-training', purpose: 'The Common Crawl archive many models are trained on' },
  { token: 'Bytespider', operator: 'ByteDance', kind: 'ai-training', purpose: 'Training ByteDance’s models' },
  { token: 'Meta-ExternalAgent', operator: 'Meta', kind: 'ai-training', purpose: 'Training Meta’s models, and indexing for its AI' }
];

export const FIXED_CRAWLER_PRESETS = ['allow-all', 'block-ai-training', 'search-engines-only'] as const;
export type FixedCrawlerPreset = (typeof FIXED_CRAWLER_PRESETS)[number];
export const CRAWLER_PRESETS = [...FIXED_CRAWLER_PRESETS, 'custom'] as const;
export type CrawlerPreset = (typeof CRAWLER_PRESETS)[number];

export const CRAWLER_PRESET_LABELS: Record<CrawlerPreset, string> = {
  'allow-all': 'Allow search and AI',
  'block-ai-training': 'Allow AI search and citations, block AI training',
  'search-engines-only': 'Traditional search engines only',
  custom: 'Custom'
};

/** The kinds of crawler each fixed preset keeps out by name. */
const PRESET_BLOCKS: Record<FixedCrawlerPreset, readonly CrawlerKind[]> = {
  'allow-all': [],
  'block-ai-training': ['ai-training'],
  'search-engines-only': ['ai-search', 'ai-assistant', 'ai-training']
};

/**
 * The most named crawlers and paths a policy keeps, and the longest of each, inside what crawlers read of a robots.txt.
 * A path is counted as robots.txt writes it, percent-encoded, and has room for the exact address of any page: four
 * levels of 120 bytes each are about 1,450 characters once encoded (see shared/routes.ts).
 */
export const CRAWLER_LIMITS = { overrides: 64, paths: 64, token: 128, path: 1600 } as const;
/**
 * The most a hand-edited policy is read with, past what an edit may save, so a crawler kept out or a path closed is not
 * dropped from one that went over, while robots.txt stays inside the 500 KiB crawlers read. `pathBytes` is what the
 * paths' own lines may come to (see pathCost): all an edit may save fits.
 */
const READ_LIMITS = { overrides: 256, paths: 256, pathBytes: 456 * 1024 } as const;
/** A sub-path as long as the longest public address (200 characters) can name. */
const LONGEST_MOUNT = `/${'m'.repeat(199)}`;

/** The policy as the site keeps it: only what differs from the default, the rules of its own only for Custom. */
export interface CrawlerPolicy {
  preset: CrawlerPreset;
  /** Custom: the preset its rules start from. Absent: Allow search and AI. */
  base?: FixedCrawlerPreset;
  /** Custom: each kind of listed crawler let in or kept out as a whole, whatever the base does with it. Absent: the base's. */
  groups?: Partial<Record<CrawlerKind, CrawlerAction>>;
  /** Custom: crawlers let in or kept out by name, whatever the base does with them, by their product token. */
  overrides?: Record<string, CrawlerAction>;
  /** Custom: paths of the website no crawler may fetch, from its root ("/private/"), in robots.txt's pattern syntax. */
  disallowPaths?: string[];
  /** Whether pages carry the noai meta, once the author says. Absent: on while the base keeps AI training out. */
  noAiMeta?: boolean;
}

/** A change to the policy, as `site.update` makes it: only the parts given change. */
export interface CrawlerPolicyPatch {
  preset?: CrawlerPreset;
  /** null: back to Allow search and AI. */
  base?: FixedCrawlerPreset | null;
  /** Each kind given, let in or kept out as a whole; null leaves it to the base again. */
  groups?: Partial<Record<CrawlerKind, CrawlerAction | null>>;
  /** Each crawler named, let in or kept out; null takes it off the list. */
  overrides?: Record<string, CrawlerAction | null>;
  /**
   * The crawlers no list names that are kept out, as Site settings' "Also block" lists them: replaces that list. A
   * listed crawler is refused here: its own entry in `overrides` sets it. Applied before `overrides`.
   */
  alsoBlock?: string[];
  /** Replaces the list. */
  disallowPaths?: string[];
  /** Kept through later presets; null: back to the default, which follows the base. */
  noAiMeta?: boolean | null;
}

/** The policy as the website follows it. */
export interface CrawlerRules {
  preset: CrawlerPreset;
  /** The fixed preset whose rules apply: the preset itself, or Custom's starting point. */
  base: FixedCrawlerPreset;
  /** The kinds of listed crawler Custom lets in or keeps out as a whole, over the base. */
  groups: Readonly<Partial<Record<CrawlerKind, CrawlerAction>>>;
  /** Crawlers named by Custom, by their token folded to lower case, with the spelling kept. */
  overrides: ReadonlyMap<string, { token: string; action: CrawlerAction }>;
  /** Custom's paths, checked and in order. */
  paths: readonly string[];
  noAiMeta: boolean;
  /** Whether the author chose the noai meta, rather than it following the base. */
  noAiMetaSet: boolean;
}

const ok = <T>(value: T): Checked<T> => ({ ok: true, value });
const no = <T>(message: string): Checked<T> => ({ ok: false, message });

const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
/** A product token as crawlers compare it (RFC 9309 matches them whatever their case). */
export const foldToken = (token: string) => token.toLowerCase();
const KNOWN_BY_TOKEN = new Map(KNOWN_CRAWLERS.map((c) => [foldToken(c.token), c]));
/** The listed crawler a token names, whatever its case. */
export const knownCrawler = (token: string): KnownCrawler | undefined => KNOWN_BY_TOKEN.get(foldToken(token));
const isFixed = (v: unknown): v is FixedCrawlerPreset => (FIXED_CRAWLER_PRESETS as readonly unknown[]).includes(v);
const isPreset = (v: unknown): v is CrawlerPreset => (CRAWLER_PRESETS as readonly unknown[]).includes(v);
const isAction = (v: unknown): v is CrawlerAction => v === 'allow' || v === 'disallow';
const isKind = (v: unknown): v is CrawlerKind => (CRAWLER_KINDS as readonly unknown[]).includes(v);
/** Names an object's own machinery uses, which no crawler is called. */
const RESERVED_TOKENS = new Set(['__proto__', 'constructor', 'prototype']);
/** Tokens in the order robots.txt lists them: by their letters, whatever the case. */
const byToken = (a: string, b: string) => (foldToken(a) < foldToken(b) ? -1 : foldToken(a) > foldToken(b) ? 1 : a < b ? -1 : a > b ? 1 : 0);

/** What a fixed preset does with a crawler: a listed one of a kind it keeps out is kept out; everyone else is let in. */
export function presetAction(preset: FixedCrawlerPreset, token: string): CrawlerAction {
  const known = knownCrawler(token);
  return known && PRESET_BLOCKS[preset].includes(known.kind) ? 'disallow' : 'allow';
}

/** Whether a preset's pages carry the noai meta unless the author says otherwise: while it keeps AI training out. */
export const presetNoAiMeta = (preset: FixedCrawlerPreset) => PRESET_BLOCKS[preset].includes('ai-training');

/**
 * Check a crawler's name as robots.txt names it: a product token, letters, hyphens and underscores only ("GPTBot",
 * "Meta-ExternalAgent"). Gives back a listed crawler's own spelling, else the token as typed.
 */
export function checkCrawlerToken(input: string): Checked<string> {
  const token = input.trim();
  if (!token) return no('Give the crawler’s name, as robots.txt names it.');
  if (token === '*') return no('“*” is every crawler: to keep all of them off a path, add the path instead.');
  if (/^user-agent\s*:/i.test(token)) return no('Give the crawler’s name alone, without “User-agent:”.');
  if (token.length > CRAWLER_LIMITS.token) return no(`A crawler’s name is at most ${CRAWLER_LIMITS.token} characters.`);
  if (!/^[A-Za-z_-]+$/.test(token))
    return no(
      `“${token}” is not a crawler’s name as robots.txt takes it: letters, hyphens and underscores only, with no version or spaces (GPTBot, not GPTBot/1.2).`
    );
  if (RESERVED_TOKENS.has(foldToken(token))) return no(`“${token}” is not a crawler’s name.`);
  return ok(knownCrawler(token)?.token ?? token);
}

const UNRESERVED = /[A-Za-z0-9\-._~]/;
/** Every character a path pattern may hold once its other characters are percent-encoded. */
const PATH_CHARS = /^[A-Za-z0-9\-._~!&'()+,;=:@/?*$%]*$/;

/**
 * Check a path no crawler may fetch, from the root of the website: it starts with "/", ends with "$" to match only
 * that address, and "*" stands for any characters. Letters of other alphabets are percent-encoded as browsers send
 * them, escapes are written the one way ("%2f" is "%2F", "%41" is "A"), and the rest of the characters an address
 * can't hold are refused.
 */
export function checkCrawlerPath(input: string): Checked<string> {
  // Only the spaces and tabs around a line go: a space of another alphabet is part of the path, and encoded with it.
  const raw = input.replace(/^[ \t\r\n]+|[ \t\r\n]+$/g, '');
  if (!raw) return no('Give the path, starting with “/”.');
  if (/[ \t\r\n\f\v]/.test(raw)) return no(`“${raw}” has a space in it: write a space in an address as %20.`);
  if (!raw.startsWith('/')) return no(`“${raw}” is not a path of the website: start it with “/”, as in /private/.`);
  if (raw.startsWith('//')) return no(`“${raw}” starts with “//”, which names another site: give the path from this site’s root.`);
  if (raw.includes('#')) return no(`“${raw}” has a “#” in it: crawlers never send the part of an address after “#”.`);
  // Letters outside ASCII, as UTF-8 escapes, the way crawlers send them.
  let path = '';
  try {
    for (const ch of raw) path += ch.charCodeAt(0) > 0x7e ? encodeURIComponent(ch) : ch;
  } catch {
    return no(`“${raw}” has a character no address can hold.`);
  }
  if (!PATH_CHARS.test(path)) {
    const bad = [...path].find((ch) => !/[A-Za-z0-9\-._~!&'()+,;=:@/?*$%]/.test(ch));
    return no(`“${raw}” has a “${bad}” in it, which an address can’t hold: percent-encode it.`);
  }
  // Escapes written one way: hex in capitals, and a letter, digit or -._~ as itself.
  let bad = false;
  path = path.replace(/%(.{0,2})/g, (whole, hex: string) => {
    if (!/^[0-9A-Fa-f]{2}$/.test(hex)) {
      bad = true;
      return whole;
    }
    const ch = String.fromCharCode(parseInt(hex, 16));
    return UNRESERVED.test(ch) ? ch : `%${hex.toUpperCase()}`;
  });
  if (bad) return no(`“${raw}” has a “%” that is not followed by two hexadecimal digits: write a “%” itself as %25.`);
  const dollar = path.indexOf('$');
  if (dollar !== -1 && dollar !== path.length - 1)
    return no(`“${raw}” has a “$” before its end: “$” only marks where the address ends. Write a “$” itself as %24.`);
  const segments = path.split('?')[0].split('/');
  if (segments.some((s) => s === '.' || s === '..' || s === '.$' || s === '..$'))
    return no(`“${raw}” has a “.” or “..” part, which browsers resolve away: give the path it leads to.`);
  if (path.length > CRAWLER_LIMITS.path)
    return no(
      `A path is at most ${CRAWLER_LIMITS.path} characters as robots.txt writes it, where a letter of another alphabet is percent-encoded and takes several (“é” takes 6, “あ” 9). This one takes ${path.length}.`
    );
  return ok(path);
}

/** A path pattern that matches every address of the website: "/", "/*" or "/*$". "/$" is the home page alone. */
export const isWholeSitePattern = (path: string) => /^\/(\*+\$?)?$/.test(path);

export { crawlerPathMatches };

/**
 * Whether robots.txt closes an address of the website to every crawler: one of the paths Custom closes matches it.
 * Every crawler robots.txt lets in is kept off those paths, so the sitemap, llms.txt and the Markdown copies leave out
 * what is there rather than send crawlers to addresses robots.txt forbids.
 */
export const crawlerPathClosed = (rules: Pick<CrawlerRules, 'paths'>, address: string) =>
  rules.paths.some((p) => crawlerPathMatches(p, address));

/** Paths checked, without repeats, in the order robots.txt lists them (by their characters). */
function checkPathList(list: readonly string[]): Checked<string[]> {
  const out = new Set<string>();
  for (const line of list) {
    const c = checkCrawlerPath(line);
    if (!c.ok) return c;
    out.add(c.value);
  }
  if (out.size > CRAWLER_LIMITS.paths) return no(`A policy keeps at most ${CRAWLER_LIMITS.paths} paths.`);
  return ok([...out].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)));
}

/** Text with one path per line, as Site settings takes it: blank lines are left out. */
export function checkCrawlerPathLines(text: string): Checked<string[]> {
  return checkPathList(text.split(/\r?\n/).filter((l) => l.trim()));
}

/** Text with one crawler's name per line, as Site settings takes it: blank lines are left out, and a repeat is one. */
export function checkCrawlerTokenLines(text: string): Checked<string[]> {
  const out = new Map<string, string>();
  for (const line of text.split(/\r?\n/)) {
    if (!line.trim()) continue;
    const c = checkCrawlerToken(line);
    if (!c.ok) return c;
    if (!out.has(foldToken(c.value))) out.set(foldToken(c.value), c.value);
  }
  return ok([...out.values()].sort(byToken));
}

/** The default policy, as the website follows it: every crawler let in, no paths closed, no noai meta. */
const DEFAULT_RULES: CrawlerRules = {
  preset: 'allow-all',
  base: 'allow-all',
  groups: {},
  overrides: new Map(),
  paths: [],
  noAiMeta: false,
  noAiMetaSet: false
};

/**
 * The policy as the website follows it. A value written by hand is read as far as it can be used: an unknown base is
 * Allow search and AI, a path or a crawler's entry that can't be used is left out on its own, and the lists stop at
 * their limits, so one damaged line never opens the site to a crawler the rest keeps out. An unknown preset with rules
 * of Custom's beside it is Custom; without them, the default. A crawler named twice (in two spellings) with different
 * actions is kept out.
 */
export function crawlerRules(site: Pick<SiteDoc, 'crawlerPolicy'>): CrawlerRules {
  const raw: unknown = site.crawlerPolicy;
  if (!isRecord(raw)) return DEFAULT_RULES;
  const hasRules =
    isFixed(raw.base) ||
    (isRecord(raw.groups) && Object.keys(raw.groups).length > 0) ||
    (isRecord(raw.overrides) && Object.keys(raw.overrides).length > 0) ||
    (Array.isArray(raw.disallowPaths) && raw.disallowPaths.length > 0);
  const preset: CrawlerPreset = isPreset(raw.preset) ? raw.preset : hasRules ? 'custom' : 'allow-all';
  const custom = preset === 'custom';
  const base: FixedCrawlerPreset = custom ? (isFixed(raw.base) ? raw.base : 'allow-all') : (preset as FixedCrawlerPreset);
  const groups: Partial<Record<CrawlerKind, CrawlerAction>> = {};
  if (custom && isRecord(raw.groups))
    for (const kind of CRAWLER_KINDS) {
      const action = Object.hasOwn(raw.groups, kind) ? raw.groups[kind] : undefined;
      if (isAction(action)) groups[kind] = action;
    }
  const named = new Map<string, { token: string; action: CrawlerAction }>();
  if (custom && isRecord(raw.overrides))
    for (const [name, action] of Object.entries(raw.overrides)) {
      const token = checkCrawlerToken(name);
      if (!token.ok || !isAction(action)) continue;
      const key = foldToken(token.value);
      const had = named.get(key);
      if (!had || (had.action !== action && action === 'disallow')) named.set(key, { token: had?.token ?? token.value, action });
    }
  // Past the limit, the crawlers kept out come first.
  const kept = [...named]
    .sort((a, b) => (a[1].action === b[1].action ? 0 : a[1].action === 'disallow' ? -1 : 1) || byToken(a[1].token, b[1].token))
    .slice(0, READ_LIMITS.overrides);
  const overrides = new Map(kept.sort((a, b) => byToken(a[1].token, b[1].token)));
  const found = new Set<string>();
  if (custom && Array.isArray(raw.disallowPaths))
    for (const p of raw.disallowPaths) {
      const c = typeof p === 'string' ? checkCrawlerPath(p) : null;
      if (c?.ok) found.add(c.value);
    }
  // Past the limits, a pattern closing the whole site comes first.
  let bytes = 0;
  const ascii = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
  const paths = [...found]
    .sort((a, b) => Number(isWholeSitePattern(b)) - Number(isWholeSitePattern(a)) || ascii(a, b))
    .slice(0, READ_LIMITS.paths)
    .filter((p) => (bytes += pathCost(p)) <= READ_LIMITS.pathBytes)
    .sort(ascii);
  const set = typeof raw.noAiMeta === 'boolean';
  return {
    preset,
    base,
    groups,
    overrides,
    paths,
    noAiMeta: set ? (raw.noAiMeta as boolean) : presetNoAiMeta(base),
    noAiMetaSet: set
  };
}

/** Where a crawler's action comes from: Custom names it, its kind's choice in Custom, or the base preset. */
export type CrawlerActionSource = 'own' | 'group' | 'preset';

/** What the policy does with a crawler, and why: Custom names it, Custom chose for its whole kind, or its base does. */
export function crawlerAction(rules: CrawlerRules, token: string): { action: CrawlerAction; from: CrawlerActionSource } {
  const own = rules.overrides.get(foldToken(token));
  if (own) return { action: own.action, from: 'own' };
  const kind = knownCrawler(token)?.kind;
  const group = kind && rules.groups[kind];
  return group ? { action: group, from: 'group' } : { action: presetAction(rules.base, token), from: 'preset' };
}

/** What a kind of listed crawler follows when Custom chooses nothing for it: what the base does with that kind. */
export const groupPresetAction = (base: FixedCrawlerPreset, kind: CrawlerKind): CrawlerAction =>
  PRESET_BLOCKS[base].includes(kind) ? 'disallow' : 'allow';

/**
 * The crawlers Custom lets in by name or with their kind, whatever its base would do: each has a group of its own, with
 * Custom's paths.
 */
export function allowedCrawlers(rules: CrawlerRules): string[] {
  const out = new Map<string, string>();
  for (const c of KNOWN_CRAWLERS) {
    const { action, from } = crawlerAction(rules, c.token);
    if (action === 'allow' && from === 'group') out.set(foldToken(c.token), c.token);
  }
  for (const [key, o] of rules.overrides) if (o.action === 'allow') out.set(key, o.token);
  return [...out.values()].sort(byToken);
}

/** The crawlers kept out of the whole site by name: the base's, less those Custom lets in, with those it keeps out. */
export function blockedCrawlers(rules: CrawlerRules): string[] {
  const out = new Map<string, string>();
  for (const c of KNOWN_CRAWLERS) if (crawlerAction(rules, c.token).action === 'disallow') out.set(foldToken(c.token), c.token);
  for (const [key, o] of rules.overrides) if (o.action === 'disallow') out.set(key, o.token);
  return [...out.values()].sort(byToken);
}

/** The kinds of crawler that read a website for AI tools' answers: AI search, and AI assistants opening a page. */
const AI_READER_KINDS: readonly CrawlerKind[] = ['ai-search', 'ai-assistant'];

/**
 * Whether robots.txt keeps every listed AI search and AI assistant crawler out by name, as Traditional search engines
 * only does: the website has opted out of AI tools reading it, so it offers them no llms.txt unless the author turns it
 * on, and the audit does not ask for one. A policy that keeps only some of them out still has AI readers.
 */
export function blocksAiReaders(rules: CrawlerRules): boolean {
  return KNOWN_CRAWLERS.filter((c) => AI_READER_KINDS.includes(c.kind)).every((c) => crawlerAction(rules, c.token).action === 'disallow');
}

/**
 * The policy as the site keeps it (see CrawlerPolicy): nothing for the default, and for Custom only the base, the
 * crawlers it names and its paths, each in the order robots.txt lists them, and the noai meta once the author chose it.
 */
export function storedCrawlerPolicy(rules: CrawlerRules): CrawlerPolicy | undefined {
  const policy: CrawlerPolicy = { preset: rules.preset };
  if (rules.preset === 'custom') {
    if (rules.base !== 'allow-all') policy.base = rules.base;
    const groups = CRAWLER_KINDS.flatMap((k) => (rules.groups[k] ? [[k, rules.groups[k]] as const] : []));
    if (groups.length) policy.groups = Object.fromEntries(groups);
    const named = [...rules.overrides.values()].sort((a, b) => byToken(a.token, b.token));
    if (named.length) policy.overrides = Object.fromEntries(named.map((o) => [o.token, o.action]));
    if (rules.paths.length) policy.disallowPaths = [...rules.paths];
  }
  if (rules.noAiMetaSet) policy.noAiMeta = rules.noAiMeta;
  return policy.preset === 'allow-all' && policy.noAiMeta === undefined ? undefined : policy;
}

/**
 * The policy a `site.update` leaves: `patch` over the stored one, or the default for null. Choosing a fixed preset
 * drops Custom's own rules; choosing Custom from a fixed preset starts from that preset. Base, crawlers and paths
 * belong to Custom alone, and are refused for any other preset. A crawler's name or a path that can't be used is
 * refused with the reason, as is a crawler named twice. Gives back the policy to keep, or nothing for the default.
 */
export function patchCrawlerPolicy(stored: unknown, patch: CrawlerPolicyPatch | null): Checked<CrawlerPolicy | undefined> {
  if (patch === null) return ok(undefined);
  const current = crawlerRules({ crawlerPolicy: stored as SiteDoc['crawlerPolicy'] });
  const preset = patch.preset ?? current.preset;
  const custom = preset === 'custom';
  if (
    !custom &&
    (patch.base !== undefined ||
      patch.groups !== undefined ||
      patch.overrides !== undefined ||
      patch.alsoBlock !== undefined ||
      patch.disallowPaths !== undefined)
  )
    return no(
      'Only a Custom crawler policy has a base, kinds of crawler, crawlers named on their own and paths: set preset to "custom" with them.'
    );
  // Leaving Custom drops its rules; coming to it starts from the preset left.
  const was = current.preset === 'custom';
  let base: FixedCrawlerPreset = custom ? (was ? current.base : (current.preset as FixedCrawlerPreset)) : (preset as FixedCrawlerPreset);
  if (patch.base !== undefined) base = patch.base ?? 'allow-all';
  const groups: Partial<Record<CrawlerKind, CrawlerAction>> = custom && was ? { ...current.groups } : {};
  if (patch.groups) {
    if (!isRecord(patch.groups)) return no('groups: give each kind of crawler "allow" or "disallow", or null to follow the base.');
    for (const [kind, action] of Object.entries(patch.groups)) {
      if (!isKind(kind)) return no(`“${kind}” is not a kind of crawler: ${CRAWLER_KINDS.join(', ')}.`);
      if (action === undefined) continue;
      if (action === null) delete groups[kind];
      else if (!isAction(action)) return no(`${kind}: say "allow" or "disallow", or null to follow the base.`);
      else groups[kind] = action;
    }
  }
  const overrides = new Map(custom && was ? current.overrides : []);
  if (patch.alsoBlock) {
    // The crawlers no list names that were kept out make way for the new list. A listed crawler has its own row.
    for (const [key, o] of overrides) if (o.action === 'disallow' && !knownCrawler(o.token)) overrides.delete(key);
    for (const name of patch.alsoBlock) {
      const token = checkCrawlerToken(name);
      if (!token.ok) return token;
      if (knownCrawler(token.value)) return no(`${token.value} is listed with the crawlers above: choose Block on its own row.`);
      overrides.set(foldToken(token.value), { token: token.value, action: 'disallow' });
    }
  }
  if (patch.overrides) {
    const seen = new Set<string>();
    const entries = Object.entries(patch.overrides);
    for (const [name, action] of entries) {
      const token = checkCrawlerToken(name);
      if (!token.ok) return token;
      const key = foldToken(token.value);
      if (seen.has(key)) return no(`${token.value} is named twice: name each crawler once.`);
      seen.add(key);
      if (action === null) overrides.delete(key);
      else if (!isAction(action)) return no(`${token.value}: say "allow" or "disallow", or null to take it off the list.`);
      else overrides.set(key, { token: token.value, action });
    }
  }
  if (overrides.size > CRAWLER_LIMITS.overrides) return no(`A policy names at most ${CRAWLER_LIMITS.overrides} crawlers on their own.`);
  let paths = custom && was ? [...current.paths] : [];
  if (patch.disallowPaths) {
    const checked = checkPathList(patch.disallowPaths);
    if (!checked.ok) return checked;
    paths = checked.value;
  }
  // The noai meta follows the base until the author says otherwise, and the author's choice stays through presets.
  const meta = patch.noAiMeta === null ? undefined : (patch.noAiMeta ?? (current.noAiMetaSet ? current.noAiMeta : undefined));
  return ok(
    storedCrawlerPolicy({
      preset,
      base,
      groups,
      overrides,
      paths,
      noAiMeta: meta ?? presetNoAiMeta(base),
      noAiMetaSet: meta !== undefined
    })
  );
}

/** The policy a patch leaves, as the website would follow it: for a preview of a change before it is saved. */
export function patchedCrawlerRules(site: Pick<SiteDoc, 'crawlerPolicy'>, patch: CrawlerPolicyPatch): CrawlerRules | null {
  const next = patchCrawlerPolicy(site.crawlerPolicy, patch);
  return next.ok ? crawlerRules({ crawlerPolicy: next.value }) : null;
}

/**
 * The patterns that close the whole website to a crawler. At the root of its domain that is "/". Under a sub-path
 * ("/studio") it is that address, everything under it and a query on it, never the domain's other sites
 * ("/studio-next/"), so the lines hold when they are copied into the domain's own robots.txt.
 */
function wholeSite(mount: string): string[] {
  return mount ? [`${mount}$`, `${mount}/`, `${mount}?`] : ['/'];
}

/**
 * A path of the website as robots.txt names it: from the domain's root, under the site's sub-path. The home page
 * there has two addresses ("/studio" and "/studio/"), so a pattern for it alone ("/$") or for a query on it ("/?q=")
 * names both.
 */
function sitePattern(path: string, mount: string): string[] {
  if (!mount) return [path];
  if (isWholeSitePattern(path)) return wholeSite(mount);
  return path.startsWith('/$') || path.startsWith('/?') ? [mount + path.slice(1), mount + path] : [mount + path];
}

/** The most a path's lines take of robots.txt: under the longest sub-path, in both groups that list Custom's paths. */
function pathCost(path: string): number {
  return 2 * sitePattern(path, LONGEST_MOUNT).reduce((n, p) => n + `Disallow: ${p}\n`.length, 0);
}

/**
 * The website's robots.txt (RFC 9309). Every crawler not named follows `User-agent: *`, which lets it in, or keeps it
 * off Custom's paths. Those Custom lets in by name share a group with the same rules, so none of them falls back on
 * another crawler's group (Applebot follows Googlebot's when it has none of its own). Those kept out of the whole site
 * share the last group. Under a sub-path every pattern starts with it. The sitemap's address ends it when the site has
 * a public URL. Without a policy it lets every crawler in: `User-agent: *` and `Allow: /`, or under a sub-path an Allow
 * for each of the site's own addresses.
 */
export function robotsTxt(rules: CrawlerRules, opts: { mount?: string; sitemap?: string } = {}): string {
  const mount = opts.mount ?? '';
  const closed = [...new Set(rules.paths.flatMap((p) => sitePattern(p, mount)))].map((p) => `Disallow: ${p}`);
  // Under a sub-path the site lets crawlers into its own addresses alone, so its lines merged into the domain's
  // robots.txt never open the domain's other addresses.
  const lines = ['User-agent: *', ...(closed.length ? closed : wholeSite(mount).map((p) => `Allow: ${p}`))];
  const allowed = allowedCrawlers(rules);
  // A crawler let in by name is let into this site alone: merged into its domain's robots.txt, a group under a
  // sub-path never reopens the domain's other addresses to it. A path closing the whole site keeps it out all the same,
  // and one closing the same address as an allow would (the home page alone, "/studio$") wins that address.
  const shut = new Set(closed.map((l) => l.slice('Disallow: '.length)));
  const letIn = mount
    ? rules.paths.some(isWholeSitePattern)
      ? []
      : wholeSite(mount)
          .filter((p) => !shut.has(p))
          .map((p) => `Allow: ${p}`)
    : closed.length
      ? []
      : ['Allow: /'];
  if (allowed.length) lines.push('', ...allowed.map((t) => `User-agent: ${t}`), ...letIn, ...closed);
  const blocked = blockedCrawlers(rules);
  if (blocked.length) {
    lines.push('');
    for (const token of blocked) lines.push(`User-agent: ${token}`);
    for (const p of wholeSite(mount)) lines.push(`Disallow: ${p}`);
  }
  if (opts.sitemap) lines.push('', `Sitemap: ${opts.sitemap}`);
  return lines.join('\n') + '\n';
}

/** The sub-path the site is published under, from its public URL ("https://me.github.io/studio" gives "/studio"). */
export { siteMount };

/**
 * The site's robots.txt: its policy (or `rules`, for a preview), its sub-path and its sitemap. A site hidden from
 * search engines as a whole (SiteDoc.noindex) has no sitemap to name, and is not closed here: crawlers must reach its
 * pages to read their noindex.
 */
export function siteRobotsTxt(
  site: Pick<SiteDoc, 'crawlerPolicy' | 'baseUrl' | 'noindex'>,
  rules: CrawlerRules = crawlerRules(site)
): string {
  const base = publicUrl(site);
  return robotsTxt(rules, { mount: siteMount(site), sitemap: base && site.noindex !== true ? `${base}/sitemap.xml` : undefined });
}

/** The meta tag that asks AI services not to train on a page's words or images. */
export const NOAI_META = '<meta name="robots" content="noai, noimageai" />';
