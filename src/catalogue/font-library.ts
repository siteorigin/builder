/**
 * The font library (#1916): open-licence families the app ships beside the theme's fonts, so a site can use them
 * without anyone hunting down files. Each comes from a Fontsource package, pinned by version, whose files are committed
 * under `resources/font-library/<id>/` with the package's licence (`npm run fonts:library` fetches them and writes
 * `resources/font-library/library.json`). Adding one to a project imports its files as the project's own fonts, so the
 * exported site serves them itself, with their licences in static/font-licenses.txt.
 *
 * Any other family on Fontsource, variable or static, can be added from the font library's search, which downloads the
 * same kind of files from the same packages.
 */
import type { FontCategory } from '@shared/types';

export interface LibraryFamily {
  /** Fontsource's ID for the family, which names its folder under resources/font-library. */
  id: string;
  /** The family its files declare, which the project's fonts list it under. */
  name: string;
  category: FontCategory;
  /** What it is for, in a few words. */
  description: string;
  /** The npm package and version its files come from. */
  package: string;
  /** The package's stylesheets whose faces ship: upright first, then italic. */
  css: string[];
  /** The subsets that ship, by the name in each file (`jetbrains-mono-latin-wght-normal.woff2`). */
  subsets: string[];
}

const variable = (id: string, version: string, italic: boolean) => ({
  package: `@fontsource-variable/${id}@${version}`,
  css: ['index.css', ...(italic ? ['wght-italic.css'] : [])]
});
const LATIN = ['latin', 'latin-ext'];

export const FONT_LIBRARY: readonly LibraryFamily[] = [
  {
    id: 'jetbrains-mono',
    name: 'JetBrains Mono',
    category: 'monospace',
    description: 'Monospace for code, specs and figures',
    ...variable('jetbrains-mono', '5.3.0', true),
    subsets: LATIN
  },
  {
    id: 'fira-code',
    name: 'Fira Code',
    category: 'monospace',
    description: 'Monospace with programming ligatures',
    ...variable('fira-code', '5.3.0', false),
    subsets: LATIN
  },
  {
    id: 'source-code-pro',
    name: 'Source Code Pro',
    category: 'monospace',
    description: 'Quiet monospace for code and tables',
    ...variable('source-code-pro', '5.3.1', true),
    subsets: LATIN
  },
  {
    id: 'work-sans',
    name: 'Work Sans',
    category: 'sans-serif',
    description: 'Grotesque for interfaces and body text',
    ...variable('work-sans', '5.3.0', true),
    subsets: LATIN
  },
  {
    id: 'ibm-plex-sans',
    name: 'IBM Plex Sans',
    category: 'sans-serif',
    description: 'Engineered grotesque with a technical voice',
    ...variable('ibm-plex-sans', '5.3.0', true),
    subsets: LATIN
  },
  {
    id: 'bricolage-grotesque',
    name: 'Bricolage Grotesque',
    category: 'sans-serif',
    description: 'Characterful display grotesque',
    ...variable('bricolage-grotesque', '5.3.0', false),
    subsets: LATIN
  },
  {
    id: 'outfit',
    name: 'Outfit',
    category: 'sans-serif',
    description: 'Geometric sans for brands and headings',
    ...variable('outfit', '5.3.0', false),
    subsets: LATIN
  },
  {
    id: 'sora',
    name: 'Sora',
    category: 'sans-serif',
    description: 'Wide geometric sans for tech and product sites',
    ...variable('sora', '5.3.0', false),
    subsets: LATIN
  },
  {
    id: 'manrope',
    name: 'Manrope',
    category: 'sans-serif',
    description: 'Modern grotesque, compact and clear',
    ...variable('manrope', '5.3.0', false),
    subsets: LATIN
  },
  {
    id: 'unbounded',
    name: 'Unbounded',
    category: 'sans-serif',
    description: 'Bold, rounded display face for headlines',
    ...variable('unbounded', '5.3.0', false),
    subsets: LATIN
  },
  {
    id: 'syne',
    name: 'Syne',
    category: 'sans-serif',
    description: 'Expressive display face for studios and art',
    ...variable('syne', '5.3.0', false),
    subsets: LATIN
  },
  {
    id: 'newsreader',
    name: 'Newsreader',
    category: 'serif',
    description: 'Editorial serif for long reads',
    ...variable('newsreader', '5.3.0', true),
    subsets: LATIN
  },
  {
    id: 'cormorant-garamond',
    name: 'Cormorant Garamond',
    category: 'serif',
    description: 'Elegant display Garamond for headings',
    ...variable('cormorant-garamond', '5.3.0', true),
    subsets: LATIN
  },
  {
    id: 'source-serif-4',
    name: 'Source Serif 4',
    category: 'serif',
    description: 'Sturdy text serif with optical sizes',
    ...variable('source-serif-4', '5.3.1', true),
    subsets: LATIN
  },
  {
    id: 'eb-garamond',
    name: 'EB Garamond',
    category: 'serif',
    description: 'Classic book Garamond',
    ...variable('eb-garamond', '5.3.0', true),
    subsets: LATIN
  },
  // Japanese ships as the static Regular and Bold faces: the variable package splits Japanese into over a hundred files.
  {
    id: 'noto-sans-jp',
    name: 'Noto Sans JP',
    category: 'sans-serif',
    description: 'Japanese and Latin, Regular and Bold',
    package: '@fontsource/noto-sans-jp@5.3.1',
    css: ['400', '700'].flatMap((w) => ['japanese', ...LATIN].map((s) => `${s}-${w}.css`)),
    subsets: ['japanese', ...LATIN]
  },
  {
    id: 'noto-naskh-arabic',
    name: 'Noto Naskh Arabic',
    category: 'serif',
    description: 'Arabic and Latin, for right-to-left sites',
    ...variable('noto-naskh-arabic', '5.3.0', false),
    subsets: ['arabic', ...LATIN]
  }
];

/** A family of the library, by its ID. */
export const libraryFamily = (id: string): LibraryFamily | undefined => FONT_LIBRARY.find((f) => f.id === id);

/**
 * Fontsource families in rough order of how widely sites use them, which the font library lists first so a browse
 * starts on families people know; every other family follows by name. An ID Fontsource no longer lists is skipped.
 */
export const FONTSOURCE_POPULAR: readonly string[] = [
  'inter',
  'roboto',
  'open-sans',
  'montserrat',
  'raleway',
  'nunito',
  'playfair-display',
  'merriweather',
  'oswald',
  'rubik',
  'work-sans',
  'noto-sans',
  'dm-sans',
  'lora',
  'source-sans-3',
  'mulish',
  'quicksand',
  'karla',
  'figtree',
  'outfit',
  'manrope',
  'plus-jakarta-sans',
  'space-grotesk',
  'josefin-sans',
  'noto-serif',
  'roboto-slab',
  'libre-franklin',
  'cabin',
  'jost',
  'roboto-mono',
  'eb-garamond',
  'cormorant-garamond',
  'crimson-pro',
  'libre-baskerville',
  'bitter',
  'archivo',
  'fraunces',
  'dancing-script',
  'caveat',
  'comfortaa',
  'exo-2',
  'red-hat-display',
  'urbanist',
  'lexend',
  'inter-tight',
  'ibm-plex-sans',
  'source-serif-4',
  'newsreader',
  'sora',
  'public-sans',
  'nunito-sans',
  'hanken-grotesk',
  'albert-sans',
  'league-spartan',
  'chivo',
  'epilogue',
  'bricolage-grotesque',
  'instrument-sans',
  'schibsted-grotesk',
  'onest',
  'geist',
  'roboto-flex',
  'kumbh-sans',
  'literata',
  'alegreya',
  'petrona',
  'cormorant',
  'playfair',
  'cinzel',
  'big-shoulders-display',
  'anybody',
  'grandstander',
  'shantell-sans',
  'fira-code',
  'jetbrains-mono',
  'sometype-mono',
  'noto-sans-jp'
];

/** The words a preview shows when the family has no script of its own. */
export const LIBRARY_SAMPLE = 'The quick brown fox jumps over the lazy dog';

/**
 * A line to preview a family in, by the Fontsource subset of the script it is for. A script missing here previews in
 * FONT_SCRIPTS' few letters of it.
 */
export const SCRIPT_SAMPLES: Readonly<Record<string, string>> = {
  japanese: '日本語のウェブサイト',
  korean: '우리 웹사이트에 오신 것을 환영합니다',
  'chinese-simplified': '欢迎访问我们的网站',
  'chinese-traditional': '歡迎瀏覽我們的網站',
  'chinese-hongkong': '歡迎瀏覽我們的網站',
  arabic: 'مرحبا بكم في موقعنا',
  hebrew: 'ברוכים הבאים לאתר שלנו',
  devanagari: 'हमारी वेबसाइट पर आपका स्वागत है',
  thai: 'ยินดีต้อนรับสู่เว็บไซต์ของเรา',
  bengali: 'বাংলা',
  gujarati: 'ગુજરાતી',
  gurmukhi: 'ਪੰਜਾਬੀ',
  kannada: 'ಕನ್ನಡ',
  malayalam: 'മലയാളം',
  tamil: 'தமிழ்',
  telugu: 'తెలుగు',
  sinhala: 'සිංහල',
  khmer: 'ភាសាខ្មែរ',
  lao: 'ພາສາລາວ',
  myanmar: 'မြန်မာဘာသာ',
  ethiopic: 'አማርኛ',
  cyrillic: 'Съешь же ещё этих мягких французских булок',
  greek: 'Καλώς ήρθατε στον ιστότοπό μας'
};

/** Scripts a family covers beside the one it is for: a Japanese family's Latin and Cyrillic, say. */
export const COMPANION_SCRIPTS: ReadonlySet<string> = new Set([
  'latin',
  'latin-ext',
  'cyrillic',
  'cyrillic-ext',
  'greek',
  'greek-ext',
  'vietnamese',
  'math',
  'symbols',
  'emoji'
]);

/**
 * The script a family is made for when that is not Latin, by Fontsource subset, among those `known` has words for.
 * Fontsource lists every script a family covers and says nothing of which it is for, so: a Chinese, Japanese or Korean
 * family is for that script; a family whose name names a script is for it ("Noto Naskh Arabic"); one with no Latin is
 * for its other script; and one with Latin and a single other script, and none of Cyrillic, Greek or Vietnamese, is for
 * that script (Heebo, Amiri). A Latin family that also covers Hebrew or Devanagari among others (Open Sans, Noto Sans,
 * Rubik) is a Latin family.
 */
export function familyScript(subsets: readonly string[], family: string, known: (subset: string) => boolean): string | undefined {
  const others = subsets.filter((s) => !COMPANION_SCRIPTS.has(s) && known(s));
  if (!others.length) return undefined;
  const name = family.toLowerCase();
  const named = others.find((s) => name.includes(s.split('-')[0]));
  if (named) return named;
  const cjk = others.find((s) => /^(japanese|korean|chinese-)/.test(s));
  if (cjk) return cjk;
  if (!subsets.includes('latin')) return others[0];
  const wide = subsets.some((s) => /^(cyrillic|greek|vietnamese)/.test(s));
  return !wide && others.length === 1 ? others[0] : undefined;
}

/** A family to add from the library: one it ships, or any family on Fontsource, by Fontsource ID. */
export type LibraryFontRef = { source: 'bundled' | 'fontsource'; id: string };

/** A family Fontsource lists, as the library's search shows it. */
export interface FontsourceListing {
  id: string;
  family: string;
  category: string;
  subsets: string[];
  italic: boolean;
  /** The weights it draws, lightest first: the ends of a variable family's range, or each weight a static one has. */
  weights: number[];
  /** Whether it comes as a variable build, which draws every weight between its ends, rather than one file per weight. */
  variable: boolean;
}

/** A Fontsource ID: lowercase words joined by hyphens. */
export const FONTSOURCE_ID_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

/** A family's name as a person may write it (#5569): surrounding quotes, case and runs of spaces don't matter. */
export const familyNameKey = (name: string) =>
  name
    .trim()
    .replace(/^['"]|['"]$/g, '')
    .trim()
    .replace(/\s+/g, ' ')
    .toLowerCase();

/** The family Fontsource lists under a name, matched as the library's search matches a name (#5569). */
export function fontsourceFamilyNamed(families: readonly FontsourceListing[], name: string): FontsourceListing | undefined {
  const key = familyNameKey(name);
  return key ? families.find((f) => familyNameKey(f.family) === key) : undefined;
}

/** Edits (an insertion, a deletion, a change or two letters swapped) between two names, or `cap + 1` once past `cap`. */
function editsBetween(a: string, b: string, cap: number): number {
  if (Math.abs(a.length - b.length) > cap) return cap + 1;
  let before: number[] = [];
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const row = [i];
    let least = i;
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      let d = Math.min(prev[j] + 1, row[j - 1] + 1, prev[j - 1] + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d = Math.min(d, before[j - 2] + 1);
      row.push(d);
      least = Math.min(least, d);
    }
    if (least > cap) return cap + 1;
    before = prev;
    prev = row;
  }
  return Math.min(prev[b.length], cap + 1);
}

/**
 * Up to `count` of `names` close to a name no family has (#5569), closest first: a misspelling a few letters off
 * ("Montserat"), then names that hold the whole name as words of their own ("Playfair" in "Playfair Display"), then,
 * for a name of four letters or more, those that hold it inside a word. The name itself is none.
 */
export function closeFamilyNames(names: readonly string[], name: string, count = 5): string[] {
  const q = familyNameKey(name);
  if (!q) return [];
  // A letter or so in a short name, about one in four in a longer one.
  const cap = Math.max(1, Math.floor(q.length / 4));
  const scored: Array<[string, number]> = [];
  const seen = new Set<string>([q]);
  for (const n of names) {
    const key = familyNameKey(n);
    if (seen.has(key)) continue;
    seen.add(key);
    const edits = editsBetween(q, key, cap);
    // "SC" is a word of "Anton SC", not of "Dancing Script".
    const words = ` ${key} `.includes(` ${q} `);
    const score = edits <= cap ? edits : words ? cap + 1 : q.length >= 4 && key.includes(q) ? cap + 2 : Infinity;
    if (score !== Infinity) scored.push([n, score + key.length / 1000]);
  }
  return scored
    .sort((a, b) => a[1] - b[1] || (a[0] < b[0] ? -1 : 1))
    .slice(0, count)
    .map(([n]) => n);
}
