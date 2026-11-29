/**
 * Which built-in wording a language code reads: the key of its translation, or null for a language with none (it
 * reads English). The wording is kept by primary language subtag ("fr" for "fr-CA"), with two exceptions: Hebrew's old
 * code "iw" is Hebrew, and Chinese has two written forms, so "zh-Hant" (and "zh-TW", "zh-HK", "zh-MO" with no script
 * of their own) reads Traditional Chinese and every other "zh" reads Simplified.
 */

/** The languages that have built-in wording, by the key it is kept under. */
export const BUILT_IN_LANGUAGES = ['en', 'ar', 'he', 'es', 'fr', 'de', 'pt', 'it', 'nl', 'ja', 'zh', 'zh-Hant', 'ko'] as const;

export type BuiltInLanguage = (typeof BUILT_IN_LANGUAGES)[number];

const KEYS: ReadonlyMap<string, BuiltInLanguage> = new Map(BUILT_IN_LANGUAGES.map((k) => [k.toLowerCase(), k]));

/** Regions where Chinese is written in its Traditional form unless the code says otherwise. */
const TRADITIONAL_REGIONS = new Set(['tw', 'hk', 'mo']);

/** The key of the built-in wording for a language code of any case, or null when there is none. */
export function builtInLanguage(code: string): BuiltInLanguage | null {
  const [primary, ...tail] = code.toLowerCase().split('-');
  if (primary === 'iw') return 'he';
  if (primary === 'zh') {
    // Nothing after a private-use "x" names a script or region ("zh-x-hk" is not Hong Kong).
    const x = tail.indexOf('x');
    const rest = x < 0 ? tail : tail.slice(0, x);
    const script = rest.find((part) => /^[a-z]{4}$/.test(part));
    const region = rest.find((part) => /^[a-z]{2}$/.test(part));
    return script === 'hant' || (!script && region !== undefined && TRADITIONAL_REGIONS.has(region)) ? 'zh-Hant' : 'zh';
  }
  return KEYS.get(primary) ?? null;
}
