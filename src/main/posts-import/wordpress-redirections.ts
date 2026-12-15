/**
 * The Redirection plugin's rules (#6157), as a WordPress database keeps them in the plugin's own table
 * (`wp_redirection_items`): which of them simply send one address of the old site on to another, and why each other one
 * is the author's to look at. A WordPress export leaves the table out. Pure: what each address becomes on this website
 * is worked out later, from the project as the import leaves it (redirections.ts).
 */
import { addressKey, isFileAddress } from '@shared/routes';

/** An enabled rule as its row has it: every column as text but its place, "" for one the table hasn't. */
export interface RedirectionRow {
  id: string;
  url: string;
  regex: boolean;
  position: number;
  actionType: string;
  actionCode: string;
  actionData: string;
  matchType: string;
}

/** An enabled rule of the old site, as a review keeps it. */
export interface SourceRedirection {
  /** The plugin's own ID of it, unique among the site's rules. */
  id: string;
  /** What it answers, as the review shows it: an address from the host's root, or what the rule holds in its place. */
  from: string;
  /** The address it answers, spelled as the source's other old addresses are: absent for a pattern, a query or another site. */
  path?: string;
  /** Where it sends visitors, as the rule has it: absent when that is nowhere, or depends on the visitor. */
  target?: string;
  /** The old site's address visitors end up at, any rule it leads on to followed. Only for a rule the import can keep. */
  end?: string;
  temporary?: true;
  /** Why the import can't keep it, as a sentence. */
  reason?: string;
}

/** The most enabled rules read: with more, none is, since one left out could be the one that answers first. */
export const MAX_REDIRECTIONS = 5000;
/** The longest address or pattern of a rule that is read; a longer one is clipped, and left to the author. */
export const MAX_REDIRECTION_TEXT = 2000;

const PERMANENT = new Set(['301', '308']);
const TEMPORARY = new Set(['302', '303', '307']);

/** An old site's address with a "/" at each end, decoded, as wordpress-source.ts spells every other (sitePath). */
function pathOf(pathname: string): string {
  let p = pathname;
  try {
    p = decodeURIComponent(pathname);
  } catch {
    // Kept as written.
  }
  return p.endsWith('/') ? p : `${p}/`;
}

/** An address as the review shows it: a file's without the slash every old address is read with. */
export const shownAddress = (path: string): string => {
  const bare = path.replace(/\/$/, '');
  return isFileAddress(bare) ? bare : path;
};

const hostOf = (url: string): string | null => {
  try {
    return new URL(url).host.toLowerCase().replace(/^www\./, '');
  } catch {
    return null;
  }
};

/** An address a rule holds: one of the old site (`path`, with whether it has a query or section), another site's, or neither. */
type Address = { path: string; extra: boolean } | 'elsewhere' | null;

/** `text` as an address of the site whose hosts are `own`, which it may spell in full, with or without `www.`. */
function addressOf(text: string, own: ReadonlySet<string>): Address {
  const full = /^https?:\/\//i.test(text) || text.startsWith('//');
  if (!full && !text.startsWith('/')) return null;
  try {
    const url = new URL(text, 'http://site.invalid');
    if (full && !own.has(url.host.toLowerCase().replace(/^www\./, ''))) return 'elsewhere';
    return { path: pathOf(url.pathname), extra: /[?#]/.test(text) };
  } catch {
    return null;
  }
}

/**
 * Whether regular expression `pattern` may match `path`: told by the letters it starts with alone, and taken to match
 * whenever those can't say, so a rule is never thought free of a pattern that could answer before it.
 */
export function mayMatch(source: string, path: string): boolean {
  // Read in escapes or not, as the plugin does.
  let pattern: string;
  try {
    pattern = source.replace(/(?:%[0-9a-f]{2})+/gi, decodeURIComponent);
  } catch {
    return true;
  }
  // With alternatives, the start of one says nothing of the others; nor does one cut short say what it left out.
  if (pattern.includes('|') || source.length > MAX_REDIRECTION_TEXT) return true;
  const anchored = pattern.startsWith('^');
  let literal = '';
  for (let i = anchored ? 1 : 0; i < pattern.length; i++) {
    let c = pattern[i];
    if ('.[](){}+$^%'.includes(c)) break;
    if ('?*'.includes(c)) {
      literal = literal.slice(0, -1);
      break;
    }
    if (c === '\\') {
      c = pattern[++i] ?? '';
      if (!c || /[a-z0-9]/i.test(c)) break;
    }
    // Repeated from no times at all ("a{0,2}").
    if (pattern[i + 1] === '{') break;
    literal += c;
  }
  // By their letters alone, as accents may be typed apart.
  const key = addressKey(path).normalize('NFD').replace(/\p{M}/gu, '');
  const start = addressKey(literal).normalize('NFD').replace(/\p{M}/gu, '');
  // Asked for with its final slash or without.
  return [key, key.replace(/\/$/, '')].some((k) => (anchored ? k.startsWith(start) : k.includes(start)));
}

/** Why a rule of `row` is never simply one address sent on to another, or null. */
function unsupported(row: RedirectionRow): string | null {
  if (row.url.length > MAX_REDIRECTION_TEXT || row.actionData.length > MAX_REDIRECTION_TEXT) return 'Its address is too long.';
  if (row.regex) return 'It matches a pattern, not one address.';
  if (row.matchType !== 'url') return 'It depends on who visits, such as their browser, language or whether they are logged in.';
  if (row.actionType === 'error') return `It answers with an error${/^\d{3}$/.test(row.actionCode) ? ` (${row.actionCode})` : ''}.`;
  if (row.actionType === 'random') return 'It sends visitors to a random post.';
  if (row.actionType === 'pass') return 'It shows another address’s page without sending visitors there.';
  if (row.actionType !== 'url') return 'It doesn’t send visitors anywhere.';
  if (!PERMANENT.has(row.actionCode) && !TEMPORARY.has(row.actionCode)) return 'It doesn’t send visitors on with a redirect.';
  return null;
}

/** Why where `data` sends visitors is not one address of the old site, or that address. */
function destinationOf(data: string, own: ReadonlySet<string>): { path: string } | { reason: string } {
  const text = data.trim();
  if (!text) return { reason: 'It names no address to send visitors to.' };
  // What the plugin fills in for each visitor: its shortcodes, and the older %userid%.
  if (/\[[^\]]+\]|%[a-z_]{3,}%/i.test(text)) return { reason: 'Where it leads is filled in for each visitor.' };
  if (/^\d+$/.test(text)) return { reason: 'It names a post by its number, not an address.' };
  const at = addressOf(text, own);
  if (at === 'elsewhere') return { reason: 'It sends visitors to another website.' };
  if (!at) return { reason: 'Where it leads is not an address of the old site.' };
  if (at.extra) return { reason: 'Where it leads has a query (“?”) or a section (“#”).' };
  return { path: at.path };
}

/**
 * The old site's enabled rules, in the order the plugin asks them: the first that answers an address is the only one
 * that does. `hosts` are the site's own addresses (`home`, `siteurl`). Rules are ordered within their group alone, so
 * those of two groups may share a place: the one made first then comes first.
 */
export function sourceRedirections(rows: readonly RedirectionRow[], hosts: readonly string[]): SourceRedirection[] {
  const own = new Set(hosts.flatMap((h) => hostOf(h) ?? []));
  const number = (id: string) => Number(id) || 0;
  const ordered = [...rows].sort((a, b) => a.position - b.position || number(a.id) - number(b.id));
  const clip = (text: string) => (text.length > MAX_REDIRECTION_TEXT ? `${text.slice(0, MAX_REDIRECTION_TEXT - 1)}…` : text);
  type Rule = SourceRedirection & { at: number; next?: string };
  const patterns: Array<{ at: number; pattern: string }> = [];
  /** The first rule of each address that isn't a pattern, by its key. */
  const first = new Map<string, Rule>();
  const ids = new Set<string>();
  const rules = ordered.map((row, at): Rule => {
    // The plugin numbers its rules: one a dump gives no number of its own is named by its place.
    const id = row.id && !ids.has(row.id) ? row.id : `#${at}`;
    ids.add(id);
    const url = row.url.trim();
    const target = row.matchType === 'url' && row.actionType === 'url' ? clip(row.actionData.trim()) : '';
    const reason = unsupported(row);
    const rule: Rule = { id, from: clip(url) || '/', at, ...(target ? { target } : {}) };
    if (TEMPORARY.has(row.actionCode)) rule.temporary = true;
    if (row.regex) {
      patterns.push({ at, pattern: url });
      return { ...rule, reason: reason! };
    }
    const asked = addressOf(url, own);
    if (asked === 'elsewhere') return { ...rule, reason: 'It answers for another website.' };
    if (!asked) return { ...rule, reason: 'What it answers is not an address of the old site.' };
    // One told apart by its query answers only with it, so it stands before no other.
    if (asked.extra) return { ...rule, reason: 'It answers an address with a query (“?”) or a section (“#”).' };
    if (!first.has(addressKey(asked.path))) rule.path = asked.path; // Only the first rule of an address answers it.
    rule.from = clip(shownAddress(asked.path));
    const to = reason === null ? destinationOf(row.actionData, own) : { reason };
    if ('reason' in to) rule.reason = to.reason;
    else rule.next = to.path;
    const key = addressKey(asked.path);
    if (first.has(key)) rule.reason = 'Another rule for this address comes before it.';
    else first.set(key, rule);
    return rule;
  });
  const firstPattern = new Map<string, (typeof patterns)[number] | undefined>();
  /** The pattern that may answer `path` before `before`, the place of the rule that does otherwise: one for each address. */
  const intercepted = (path: string, before: number) => {
    if (!firstPattern.has(path))
      firstPattern.set(
        path,
        patterns.find((p) => p.at < before && mayMatch(p.pattern, path))
      );
    return firstPattern.get(path);
  };
  const said = (p: { pattern: string }) => `“${p.pattern.length > 80 ? `${p.pattern.slice(0, 79)}…` : p.pattern}”`;
  return rules.map(({ at, next, ...rule }): SourceRedirection => {
    if (rule.reason || next === undefined || rule.path === undefined) return rule;
    const held = intercepted(rule.path, at);
    if (held) return { ...rule, reason: `The pattern ${said(held)} comes before it and may answer this address.` };
    // On through each rule that answers where the one before leads, as a visitor's browser would ask.
    const seen = new Set([addressKey(rule.path)]);
    let end = next;
    let temporary = rule.temporary;
    for (;;) {
      const key = addressKey(end);
      if (seen.has(key)) return { ...rule, reason: 'It leads back to itself.' };
      seen.add(key);
      const on = first.get(key);
      const pattern = intercepted(end, on?.at ?? Infinity);
      if (pattern) return { ...rule, reason: `It leads to ${shownAddress(end)}, which the pattern ${said(pattern)} may answer.` };
      if (!on) break;
      if (on.next === undefined || on.reason)
        return { ...rule, reason: `It leads to ${shownAddress(end)}, whose own rule can’t be kept as it is.` };
      if (on.temporary) temporary = true;
      end = on.next;
    }
    return { ...rule, end, ...(temporary ? { temporary } : {}) };
  });
}
