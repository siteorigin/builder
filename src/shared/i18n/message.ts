/**
 * The editor's message format, with no i18n library behind it. A message is a string or, for a count, one string per
 * plural category (`{ one: '{count} page', other: '{count} pages' }`, picked by `Intl.PluralRules`). A string names
 * its values in braces (`{name}`): a number is written with `Intl.NumberFormat` and a date with `Intl.DateTimeFormat`,
 * both in the message's locale. Rich text marks a run with a tag (`<link>Open settings</link>`) that the caller draws.
 */

/** The plural categories `Intl.PluralRules` can pick; every plural message has `other`. */
export const PLURAL_CATEGORIES = ['zero', 'one', 'two', 'few', 'many', 'other'] as const;
export type PluralCategory = (typeof PLURAL_CATEGORIES)[number];

/** A message for a count, one string per plural category its language uses. */
export type PluralMessage = { readonly other: string } & { readonly [C in Exclude<PluralCategory, 'other'>]?: string };

export type Message = string | PluralMessage;

/** A value a message names: written in the message's locale when it is a number or a date. */
export type MessageValue = string | number | Date;

export function isPluralMessage(message: unknown): message is PluralMessage {
  return typeof message === 'object' && message !== null && typeof (message as { other?: unknown }).other === 'string';
}

// Intl objects are slow to make and safe to share: one of each per locale and options.
const pluralRules = new Map<string, Intl.PluralRules>();
const numberFormats = new Map<string, Intl.NumberFormat>();
const dateFormats = new Map<string, Intl.DateTimeFormat>();

function cached<T>(cache: Map<string, T>, locale: string, options: object | undefined, make: () => T): T {
  const key = options ? `${locale}\u0000${JSON.stringify(options)}` : locale;
  let made = cache.get(key);
  if (!made) cache.set(key, (made = make()));
  return made;
}

/** A number written for `locale`. */
export function formatNumber(locale: string, value: number, options?: Intl.NumberFormatOptions): string {
  return cached(numberFormats, locale, options, () => new Intl.NumberFormat(locale, options)).format(value);
}

/** A date written for `locale`: its date at medium length, unless `options` say otherwise. */
export function formatDate(locale: string, value: Date | number, options: Intl.DateTimeFormatOptions = { dateStyle: 'medium' }): string {
  return cached(dateFormats, locale, options, () => new Intl.DateTimeFormat(locale, options)).format(value);
}

/** The plural categories `locale` uses, in `PLURAL_CATEGORIES` order. */
export function pluralCategories(locale: string): PluralCategory[] {
  const used = new Set(cached(pluralRules, locale, undefined, () => new Intl.PluralRules(locale)).resolvedOptions().pluralCategories);
  return PLURAL_CATEGORIES.filter((c) => used.has(c));
}

/** The string of a message for `count`: the category `locale` picks, or `other` when the message lacks it. */
export function pluralString(locale: string, message: PluralMessage, count: number): string {
  const category = cached(pluralRules, locale, undefined, () => new Intl.PluralRules(locale)).select(count) as PluralCategory;
  return message[category] ?? message.other;
}

/** How a value reads inside a message in `locale`. */
export function valueText(locale: string, value: MessageValue | undefined): string {
  if (typeof value === 'number') return formatNumber(locale, value);
  if (value instanceof Date) return formatDate(locale, value);
  return value ?? '';
}

/** An opening tag, a closing tag, or a name in braces, in the order a message writes them. */
const TOKEN = /<([A-Za-z][A-Za-z0-9]*)>|<\/([A-Za-z][A-Za-z0-9]*)>|\{([A-Za-z_][A-Za-z0-9_]*)\}/g;

/** What a string asks of its caller: the names it puts in braces, the tags it marks runs with, and what is malformed. */
export interface StringShape {
  placeholders: string[];
  tags: string[];
  problems: string[];
}

/** Reads a string as the formatter does: a tag counts only once it closes in order. */
export function stringShape(text: string): StringShape {
  const placeholders = new Set<string>();
  const tags = new Set<string>();
  const problems: string[] = [];
  const open: string[] = [];
  for (const [token, opens, closes, name] of text.matchAll(TOKEN)) {
    if (opens) open.push(opens);
    else if (closes && open[open.length - 1] === closes) tags.add(open.pop()!);
    else if (closes) problems.push(`${token} closes no open tag`);
    else placeholders.add(name);
  }
  for (const tag of open) problems.push(`<${tag}> is never closed`);
  return { placeholders: [...placeholders], tags: [...tags], problems };
}

/** Every string of a message: the one, or each category's. */
export function messageStrings(message: Message): string[] {
  return typeof message === 'string' ? [message] : Object.values(message).filter((s): s is string => typeof s === 'string');
}

const sameSet = (a: Iterable<string>, b: Iterable<string>) => {
  const left = new Set(a);
  const right = new Set(b);
  return left.size === right.size && [...left].every((x) => right.has(x));
};
const listed = (names: Iterable<string>) => [...names].sort().join(', ') || 'none';

const numberedCache = new Map<string, ReadonlySet<string>>();
/**
 * The plural categories a locale gives more than one whole number, whose forms must show which (`other` always): the
 * rest name a single number (Arabic's zero, one and two; English's one) and may say it in words.
 */
function numberedCategories(locale: string): ReadonlySet<string> {
  let found = numberedCache.get(locale);
  if (!found) {
    const rules = new Intl.PluralRules(locale);
    const seen = new Map<string, number>();
    // Every count up to a thousand, then the round millions and billions some rules set apart (French's many).
    for (const n of [...Array(1001).keys(), 1e6, 2e6, 1e9, 2e9]) seen.set(rules.select(n), (seen.get(rules.select(n)) ?? 0) + 1);
    found = new Set(['other', ...[...seen].filter(([, times]) => times > 1).map(([category]) => category)]);
    numberedCache.set(locale, found);
  }
  return found;
}

/**
 * How a translated message fails its English: a different kind, names in braces or tags it doesn't share, malformed
 * tags, or plural forms outside the plural categories. Each plural form names every value and tag the English does;
 * `{count}`, when the English shows it, may be left out only of a form for a single number (Arabic's dual says the
 * number in its word), never of one many numbers read. Given a locale, its plural message must also give exactly the
 * categories that locale's rules use.
 */
export function translationProblems(english: Message, translated: unknown, locale?: string): string[] {
  if (typeof english === 'string') {
    if (typeof translated !== 'string') return ['should be a string, as the English is'];
    const want = stringShape(english);
    const got = stringShape(translated);
    const problems = [...got.problems];
    if (!sameSet(got.placeholders, want.placeholders))
      problems.push(`names {${listed(got.placeholders)}} where the English names {${listed(want.placeholders)}}`);
    if (!sameSet(got.tags, want.tags)) problems.push(`tags <${listed(got.tags)}> where the English tags <${listed(want.tags)}>`);
    return problems;
  }
  if (!isPluralMessage(translated)) return ['should give plural forms, as the English does'];
  const englishShapes = messageStrings(english).map(stringShape);
  const values = new Set(englishShapes.flatMap((s) => s.placeholders).filter((n) => n !== 'count'));
  const counted = englishShapes.some((s) => s.placeholders.includes('count'));
  const numbered = locale ? numberedCategories(locale) : new Set(['other']);
  const tags = new Set(englishShapes.flatMap((s) => s.tags));
  const problems: string[] = [];
  for (const [category, text] of Object.entries(translated)) {
    if (!(PLURAL_CATEGORIES as readonly string[]).includes(category)) {
      problems.push(`has a form "${category}", which is no plural category`);
      continue;
    }
    if (typeof text !== 'string') {
      problems.push(`form "${category}" should be a string`);
      continue;
    }
    const got = stringShape(text);
    problems.push(...got.problems.map((p) => `form "${category}": ${p}`));
    const named = got.placeholders.filter((n) => n !== 'count');
    if (!sameSet(named, values)) problems.push(`form "${category}" names {${listed(named)}} where the English names {${listed(values)}}`);
    if (counted && numbered.has(category) && !got.placeholders.includes('count'))
      problems.push(`form "${category}" leaves out {count}, though it reads for more than one number`);
    if (!sameSet(got.tags, tags)) problems.push(`form "${category}" tags <${listed(got.tags)}> where the English tags <${listed(tags)}>`);
  }
  if (locale) {
    const want = pluralCategories(locale);
    const given = Object.keys(translated);
    if (!sameSet(given, want)) problems.push(`gives forms ${listed(given)} where ${locale} uses ${listed(want)}`);
  }
  return problems;
}

/** The string a message says for these values: its plural form for `count`, when it has them. */
function messageText(locale: string, message: Message, params: Readonly<Record<string, MessageValue>>): string {
  if (typeof message === 'string') return message;
  const count = params.count;
  return pluralString(locale, message, typeof count === 'number' ? count : Number(count ?? NaN));
}

/** A message as plain text, each name in braces replaced by its value. Tags are left out; their text stays. */
export function formatMessage(locale: string, message: Message, params: Readonly<Record<string, MessageValue>> = {}): string {
  return formatRich<string>(locale, message, params, {}).join('');
}

/** Draws a tagged run: its parts, already formatted, in. */
export type TagRenderer<T> = (children: Array<string | T>) => T;

/**
 * A message as parts: text with its values written in, and each tagged run drawn by the renderer named for its tag.
 * A tag without a renderer keeps its text and loses its mark; a tag that is never closed, or closes out of order, is
 * read as the text it is.
 */
export function formatRich<T>(
  locale: string,
  message: Message,
  params: Readonly<Record<string, MessageValue>>,
  tags: Readonly<Record<string, TagRenderer<T>>>
): Array<string | T> {
  const text = messageText(locale, message, params);
  type Frame = { tag: string | null; source: string; parts: Array<string | T> };
  const root: Frame = { tag: null, source: '', parts: [] };
  const stack: Frame[] = [root];
  const push = (part: string | T) => {
    const parts = stack[stack.length - 1].parts;
    // Neighboring text joins up, so a caller gets as few parts as the message has runs.
    if (typeof part === 'string' && typeof parts[parts.length - 1] === 'string') parts[parts.length - 1] += part;
    else if (part !== '') parts.push(part);
  };
  let at = 0;
  for (const m of text.matchAll(TOKEN)) {
    push(text.slice(at, m.index));
    at = m.index + m[0].length;
    const [token, open, close, name] = m;
    if (open) stack.push({ tag: open, source: token, parts: [] });
    else if (close && stack.length > 1 && stack[stack.length - 1].tag === close) {
      const frame = stack.pop()!;
      const render = Object.hasOwn(tags, close) ? tags[close] : undefined;
      if (render) push(render(frame.parts));
      else for (const part of frame.parts) push(part);
    } else if (close) push(token);
    else push(valueText(locale, Object.hasOwn(params, name) ? params[name] : undefined));
  }
  push(text.slice(at));
  // A tag left open is text: its own token, then what followed it.
  while (stack.length > 1) {
    const frame = stack.pop()!;
    push(frame.source);
    for (const part of frame.parts) push(part);
  }
  return root.parts;
}
