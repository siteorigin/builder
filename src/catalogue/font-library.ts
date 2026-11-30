/**
 * The font library (#1916): open-licence families the app ships beside the theme's fonts, so a site can use them
 * without anyone hunting down files. Each comes from a Fontsource package, pinned by version, whose files are committed
 * under `resources/font-library/<id>/` with the package's licence (`npm run fonts:library` fetches them and writes
 * `resources/font-library/library.json`). Adding one to a project imports its files as the project's own fonts, so the
 * exported site serves them itself, with their licences in static/font-licenses.txt.
 *
 * Any other variable family on Fontsource can be added from the font library's search, which downloads the same kind
 * of files from the same packages.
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
  { id: 'jetbrains-mono', name: 'JetBrains Mono', category: 'monospace', description: 'Monospace for code, specs and figures', ...variable('jetbrains-mono', '5.3.0', true), subsets: LATIN },
  { id: 'fira-code', name: 'Fira Code', category: 'monospace', description: 'Monospace with programming ligatures', ...variable('fira-code', '5.3.0', false), subsets: LATIN },
  { id: 'source-code-pro', name: 'Source Code Pro', category: 'monospace', description: 'Quiet monospace for code and tables', ...variable('source-code-pro', '5.3.1', true), subsets: LATIN },
  { id: 'work-sans', name: 'Work Sans', category: 'sans-serif', description: 'Grotesque for interfaces and body text', ...variable('work-sans', '5.3.0', true), subsets: LATIN },
  { id: 'ibm-plex-sans', name: 'IBM Plex Sans', category: 'sans-serif', description: 'Engineered grotesque with a technical voice', ...variable('ibm-plex-sans', '5.3.0', true), subsets: LATIN },
  { id: 'bricolage-grotesque', name: 'Bricolage Grotesque', category: 'sans-serif', description: 'Characterful display grotesque', ...variable('bricolage-grotesque', '5.3.0', false), subsets: LATIN },
  { id: 'outfit', name: 'Outfit', category: 'sans-serif', description: 'Geometric sans for brands and headings', ...variable('outfit', '5.3.0', false), subsets: LATIN },
  { id: 'sora', name: 'Sora', category: 'sans-serif', description: 'Wide geometric sans for tech and product sites', ...variable('sora', '5.3.0', false), subsets: LATIN },
  { id: 'manrope', name: 'Manrope', category: 'sans-serif', description: 'Modern grotesque, compact and clear', ...variable('manrope', '5.3.0', false), subsets: LATIN },
  { id: 'unbounded', name: 'Unbounded', category: 'sans-serif', description: 'Bold, rounded display face for headlines', ...variable('unbounded', '5.3.0', false), subsets: LATIN },
  { id: 'syne', name: 'Syne', category: 'sans-serif', description: 'Expressive display face for studios and art', ...variable('syne', '5.3.0', false), subsets: LATIN },
  { id: 'newsreader', name: 'Newsreader', category: 'serif', description: 'Editorial serif for long reads', ...variable('newsreader', '5.3.0', true), subsets: LATIN },
  { id: 'cormorant-garamond', name: 'Cormorant Garamond', category: 'serif', description: 'Elegant display Garamond for headings', ...variable('cormorant-garamond', '5.3.0', true), subsets: LATIN },
  { id: 'source-serif-4', name: 'Source Serif 4', category: 'serif', description: 'Sturdy text serif with optical sizes', ...variable('source-serif-4', '5.3.1', true), subsets: LATIN },
  { id: 'eb-garamond', name: 'EB Garamond', category: 'serif', description: 'Classic book Garamond', ...variable('eb-garamond', '5.3.0', true), subsets: LATIN },
  // Japanese ships as the static Regular and Bold faces: the variable package splits Japanese into over a hundred files.
  { id: 'noto-sans-jp', name: 'Noto Sans JP', category: 'sans-serif', description: 'Japanese and Latin, Regular and Bold', package: '@fontsource/noto-sans-jp@5.3.1', css: ['400', '700'].flatMap((w) => ['japanese', ...LATIN].map((s) => `${s}-${w}.css`)), subsets: ['japanese', ...LATIN] },
  { id: 'noto-naskh-arabic', name: 'Noto Naskh Arabic', category: 'serif', description: 'Arabic and Latin, for right-to-left sites', ...variable('noto-naskh-arabic', '5.3.0', false), subsets: ['arabic', ...LATIN] }
];

/** A family of the library, by its ID. */
export const libraryFamily = (id: string): LibraryFamily | undefined => FONT_LIBRARY.find((f) => f.id === id);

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

/** A family to add from the library: one it ships, or any variable family on Fontsource, by Fontsource ID. */
export type LibraryFontRef = { source: 'bundled' | 'fontsource'; id: string };

/** A family Fontsource lists, as the library's search shows it. */
export interface FontsourceListing {
  id: string;
  family: string;
  category: string;
  subsets: string[];
  italic: boolean;
}

/** A Fontsource ID: lowercase words joined by hyphens. */
export const FONTSOURCE_ID_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
