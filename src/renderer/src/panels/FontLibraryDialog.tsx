import { type KeyboardEvent, useEffect, useId, useMemo, useRef, useState } from 'react';
import { Download, Library, Pin, PinOff, Search, SearchX, TriangleAlert, X } from 'lucide-react';
import './AssetsPanel.css';
import { downloadKey, type SavedFont } from '@shared/downloads';
import { cancelDownload, startDownload, useDownloads, useSavedFonts } from '../lib/app-downloads';
import { useOffline } from '../lib/connection';
import {
  familyScript,
  FONT_LIBRARY,
  FONTSOURCE_POPULAR,
  LIBRARY_SAMPLE,
  SCRIPT_SAMPLES,
  libraryFamily,
  type FontsourceListing,
  type LibraryFontRef
} from '@catalogue/font-library';
import { installedFonts } from '@catalogue/fonts';
import { importedFontStack, projectFontFamilies } from '@shared/fonts';
import { scriptLabels } from '@shared/font-scripts';
import { api, getState, toast, useStore } from '../store';
import { Facts, Modal, Segmented, Spinner } from '../components/ui';
import { Tooltip } from '../components/Tooltip';
import { isImeComposing } from '../lib/ime';

/** What adding a family answered: the family the project now has and the stack that uses it. */
export interface AddedLibraryFont {
  family: string;
  stack: string;
}

type Source = LibraryFontRef['source'];
/** A family as the dialog lists it, from the app's own library or Fontsource's. */
interface Row {
  ref: LibraryFontRef;
  name: string;
  /** Fontsource's kind of face (`serif`, `display`, ...), which the kind filter narrows by. */
  category: string;
  /** What the row says under the name, on one line. */
  detail: string;
  /** What it is for, in a few words (the included families). */
  description?: string;
  /** The scripts it covers, by Fontsource subset. */
  subsets: readonly string[];
  /** Those scripts by name, for a search ("cyrillic" finds the families that cover it). */
  scripts: string;
  /** Where Fontsource's popularity order puts it; families it does not rank come after, by name. */
  rank: number;
}

const CATEGORY: Record<string, string> = {
  'sans-serif': 'Sans-serif',
  serif: 'Serif',
  monospace: 'Monospace',
  display: 'Display',
  handwriting: 'Handwriting'
};
const categoryLabel = (c: string) => CATEGORY[c] ?? c;
const OFFLINE_LISTING = { status: 'failed', message: 'You’re offline. Fonts on this computer are still available.' } as const;
/** The kinds of face the list can be narrowed to, `all` first. */
const CATEGORY_FILTERS = ['all', 'sans-serif', 'serif', 'display', 'handwriting', 'monospace'] as const;
type CategoryFilter = (typeof CATEGORY_FILTERS)[number];
/** The included families, the kinds a site usually reaches for first: text faces, then display, then code. */
const KIND_ORDER = ['sans-serif', 'serif', 'display', 'handwriting', 'monospace'];
/** The script a family is for, when it is not Latin: "Korean" for a Korean family (the main process previews it in that script). */
function ownScript(subsets: readonly string[], family: string): string | undefined {
  const own = familyScript(subsets, family, (s) => !!SCRIPT_SAMPLES[s]);
  return own ? (scriptLabels([own])[0] ?? own.charAt(0).toUpperCase() + own.slice(1).replace(/-/g, ' ')) : undefined;
}
/** The scripts a family covers, by name: an extended script only when its base is not there. */
function scriptNames(subsets: readonly string[]): string[] {
  return scriptLabels(subsets.filter((s) => !(s.endsWith('-ext') && subsets.includes(s.slice(0, -4)))));
}
/** Text in Latin letters (with figures, punctuation and symbols), which a family with no Latin cannot set. */
const LATIN_TEXT = /^[\p{Script=Latin}\p{Script=Common}\p{Script=Inherited}]*$/u;
/** Past four scripts, the first three are named and the rest counted until asked for. */
const SCRIPTS_SHOWN = 3;
/** Fontsource families are listed this many at a time: Show more lists the next. */
const PAGE = 120;
/** A paragraph to judge body text by, in a family that sets Latin. */
const BODY_SAMPLE =
  'Good type disappears into the reading. Set at body size, a family shows its rhythm, its spacing and how its figures sit beside words: 0123456789.';
const WEIGHT_NAMES: Record<number, string> = {
  100: 'Thin',
  200: 'Extra light',
  300: 'Light',
  400: 'Regular',
  500: 'Medium',
  600: 'Semibold',
  700: 'Bold',
  800: 'Extra bold',
  900: 'Black'
};
const LICENSE_NAMES: Record<string, string> = { 'OFL-1.1': 'SIL Open Font License', 'Apache-2.0': 'Apache License 2.0' };
const popularity = new Map(FONTSOURCE_POPULAR.map((id, i) => [id, i]));

const bundledRows: Row[] = FONT_LIBRARY.map((f) => ({
  ref: { source: 'bundled' as const, id: f.id },
  name: f.name,
  category: f.category,
  detail: categoryLabel(f.category),
  description: f.description,
  subsets: f.subsets,
  scripts: scriptLabels(f.subsets).join(' '),
  rank: 0
})).sort((a, b) => KIND_ORDER.indexOf(a.category) - KIND_ORDER.indexOf(b.category));

function savedRow(font: SavedFont): Row {
  return {
    ref: { source: 'saved', id: font.id },
    name: font.family,
    category: font.category,
    detail: [categoryLabel(font.category), 'downloaded', ownScript(font.subsets, font.family)].filter(Boolean).join(', '),
    subsets: font.subsets,
    scripts: scriptLabels(font.subsets).join(' '),
    rank: popularity.get(font.id) ?? Infinity
  };
}
/**
 * A Fontsource family the app ships is added offline from the app's own files when they lose nothing: they have every
 * script Fontsource lists for it, or they come from another package than its variable one (Noto Sans JP, shipped as
 * static Regular and Bold). Otherwise it comes from Fontsource with every script, and says the app has fewer.
 */
function fontsourceRow(f: FontsourceListing): Row {
  const shipped = libraryFamily(f.id);
  const offline =
    !!shipped && (!shipped.package.startsWith('@fontsource-variable/') || f.subsets.every((s) => shipped.subsets.includes(s)));
  // A family added offline is described by the copy that ships, which can have less than Fontsource's (static Regular
  // and Bold, fewer scripts).
  const subsets = offline ? shipped.subsets : f.subsets;
  const fixed =
    offline && !shipped.package.startsWith('@fontsource-variable/')
      ? [...new Set(shipped.css.map((c) => Number(/-(\d{3})(?:-italic)?\.css$/.exec(c)?.[1])).filter(Boolean))].sort((a, b) => a - b)
      : null;
  // A static family has only the weights it lists (Lato has no 200 or 500), so it names each rather than a range.
  const weights = fixed
    ? weightsText(String(fixed[0]), fixed)
    : !f.weights.length
      ? ''
      : f.variable
        ? weightsText(`${f.weights[0]} ${f.weights[f.weights.length - 1]}`)
        : weightsText(String(f.weights[0]), f.weights);
  const italic = offline ? shipped.css.some((c) => c.includes('italic')) : f.italic;
  // A short comma list, the weights and italics read as one fact ("weights 100–900 with italics").
  const detail = [
    categoryLabel(f.category),
    offline ? 'works offline' : shipped ? 'more scripts online' : '',
    ownScript(subsets, f.family),
    weights && italic ? `${weights.toLowerCase()} with italics` : italic ? 'italics' : weights.toLowerCase()
  ]
    .filter(Boolean)
    .join(', ');
  return {
    ref: { source: offline ? 'bundled' : 'fontsource', id: f.id },
    name: f.family,
    category: f.category,
    detail,
    subsets,
    scripts: scriptLabels(subsets).join(' '),
    rank: popularity.get(f.id) ?? Infinity
  };
}

/** Search text: case and runs of spaces ignored. */
const searchText = (s: string) => s.toLowerCase().replace(/\s+/g, ' ').trim();
/** Whether `part` is in `text` at the start of a word: `Sans-serif` is one word, so `serif` is not in it. */
function startsWord(text: string, part: string): boolean {
  for (let i = text.indexOf(part); i >= 0; i = text.indexOf(part, i + 1)) if (i === 0 || /[\s,(]/.test(text[i - 1])) return true;
  return false;
}
/**
 * Whether a row is one a search (already `searchText`) finds: the family's name has it anywhere, or its details (kind,
 * description, notes and the scripts it covers) have it from the start of a word, or each of its words is in one or
 * the other that way.
 */
function rowMatches(r: Row, q: string): boolean {
  if (!q) return true;
  const name = searchText(r.name);
  const detail = searchText(`${r.detail}, ${r.description ?? ''}, ${r.scripts}`);
  // How a person may type the kind written `Sans-serif`.
  const query = q.replace(/\bsans serif\b/g, 'sans-serif');
  return name.includes(query) || startsWord(detail, query) || query.split(' ').every((t) => name.includes(t) || startsWord(detail, t));
}
/** How closely a found row's name answers the search: the name itself, then names that start with it, then the rest. */
function closeness(r: Row, q: string): number {
  const name = searchText(r.name);
  return name === q ? 0 : name.startsWith(q) ? 1 : 2;
}
const sameRef = (a: LibraryFontRef | undefined, b: LibraryFontRef | undefined) => !!a && !!b && a.source === b.source && a.id === b.id;
const keyOf = (ref: LibraryFontRef) => `${ref.source}:${ref.id}`;

/** What a preview says about the family beside its files. */
type FontFacts = { weights: string; steps?: number[]; italic: boolean; license: string };
/**
 * A family as the dialog can draw it: the private name its faces are under, once any has loaded (its Latin is always
 * among them, so its name can be drawn); the sample and facts once its preview has come; why that preview failed.
 */
interface Drawn {
  alias: string;
  drawn: boolean;
  /** Whether a loaded file is variable, so the weights between its ends are drawn rather than faked. */
  variable: boolean;
  sample?: string;
  facts?: FontFacts;
  failed?: string;
  /** A row's preview could not be drawn: the row says so rather than show its words in another font. */
  rowFailed?: boolean;
  /**
   * What became of the author's words, by the words: the characters the family has no file for, and whether a file
   * they needed could not be loaded (so they draw in another font).
   */
  words?: Readonly<Record<string, { missing: string; partial: boolean }>>;
}
let previewAliases = 0;

/**
 * Families drawn in themselves, in faces the editor makes from the files the main process sends: a family the app ships
 * draws offline; one from Fontsource is downloaded. A row asks for its name's characters only; the family shown asks
 * for its sample, then for the author's own words. Every face is removed when the dialog closes, and one that arrives
 * after that is never added.
 */
function usePreviews() {
  const [drawn, setDrawn] = useState<ReadonlyMap<string, Drawn>>(new Map());
  /** Each family's private name and the faces under it, by file: each file draws its own characters. */
  const families = useRef(new Map<string, { alias: string; faces: Map<string, FontFace> }>());
  const asked = useRef(new Set<string>());
  const live = useRef(true);
  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
      for (const family of families.current.values()) for (const f of family.faces.values()) document.fonts.delete(f);
      families.current.clear();
    };
  }, []);
  /** `kind` is what is asked for: the family's sample, a row's name, or the author's words. */
  const load = (ref: LibraryFontRef, kind: 'sample' | 'name' | 'words', text = '') => {
    const key = keyOf(ref);
    const ask = `${key}\n${kind}\n${text}`;
    if (asked.current.has(ask) || typeof document === 'undefined' || !document.fonts) return;
    asked.current.add(ask);
    let family = families.current.get(key);
    if (!family) families.current.set(key, (family = { alias: `__so-library-${++previewAliases}`, faces: new Map() }));
    const fam = family;
    const update = (patch: Partial<Drawn>) =>
      live.current &&
      setDrawn((was) => new Map(was).set(key, { alias: fam.alias, drawn: false, variable: false, ...was.get(key), ...patch }));
    // A family already drawn stays drawn while the files for the author's words arrive, and if they never do.
    const wordsSaid = (said: { missing: string; partial: boolean }) =>
      live.current &&
      setDrawn((was) => {
        const d = was.get(key) ?? { alias: fam.alias, drawn: false, variable: false };
        return new Map(was).set(key, { ...d, words: { ...d.words, [text]: said } });
      });
    const fail = (message: string) => {
      asked.current.delete(ask);
      if (kind === 'sample') update({ failed: message });
      if (kind === 'name') update({ rowFailed: true });
      if (kind !== 'sample') wordsSaid({ missing: '', partial: true });
    };
    if (kind === 'sample') update({ failed: undefined });
    void (async () => {
      const r = await api.project
        .fontLibraryPreview(ref, kind === 'sample' ? undefined : text)
        .catch((e: Error) => ({ ok: false as const, message: e.message }));
      if (!live.current) return;
      if (!r.ok) return fail(r.message);
      try {
        const fresh = r.files
          .filter((f) => !fam.faces.has(f.file))
          .map(
            (f) =>
              [
                f.file,
                new FontFace(fam.alias, new Uint8Array(f.bytes), {
                  weight: f.weight,
                  ...(f.unicodeRange ? { unicodeRange: f.unicodeRange } : {})
                }),
                f.weight
              ] as const
          );
        // Each file that draws is used, though another fails: those words are asked for again next time.
        const loaded = await Promise.allSettled(fresh.map(([, f]) => f.load()));
        if (!live.current) return;
        let variable = false;
        fresh.forEach(([file, f, weight], i) => {
          if (loaded[i].status !== 'fulfilled' || fam.faces.has(file)) return;
          fam.faces.set(file, f);
          document.fonts.add(f);
          variable ||= weight.includes(' ');
        });
        const short = loaded.some((l) => l.status === 'rejected');
        if (short) asked.current.delete(ask);
        if (!fam.faces.size) return fail('The preview could not be drawn.');
        update({
          drawn: true,
          rowFailed: false,
          facts: r.facts,
          ...(variable ? { variable } : {}),
          ...(kind === 'sample' ? { sample: r.sample } : {})
        });
        if (kind !== 'sample') wordsSaid({ missing: r.missing, partial: r.partial || short });
      } catch {
        fail('The preview could not be drawn.');
      }
    })();
  };
  return { drawn: (ref: LibraryFontRef) => drawn.get(keyOf(ref)), load };
}

/**
 * "Weights 100–900", "Weight 400" for a family of one, or "Regular and Bold" for one whose files are each one weight
 * ("Weights 350 and 700" when one of them has no name), never a range it does not draw.
 */
function weightsText(weights: string, steps?: readonly number[]): string {
  if (steps && steps.length > 1) {
    const named = steps.every((w) => WEIGHT_NAMES[w]);
    const names = steps.map((w) => (named ? WEIGHT_NAMES[w] : String(w)));
    const list = `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
    return named ? list : `Weights ${list}`;
  }
  const [lo, hi] = weights.split(' ');
  return hi && hi !== lo ? `Weights ${lo}–${hi}` : `Weight ${lo}`;
}
/**
 * Four named weights a variable family draws, to show its range: its lightest and heaviest, with Regular and Bold
 * between them (Thin, Regular, Bold, Black for 100–900), the gaps filled from the middle when its range is narrow.
 */
function weightSteps(weights: string): number[] {
  const [lo, hi = lo] = weights.split(' ').map(Number);
  if (!(hi > lo)) return [];
  const a = Math.min(900, Math.ceil(lo / 100) * 100);
  const b = Math.max(100, Math.floor(hi / 100) * 100);
  const out = new Set([a, 400, 700, b].filter((w) => w >= a && w <= b));
  for (const w of [500, 300, 600, 800, 200]) if (out.size < 4 && w >= a && w <= b) out.add(w);
  return out.size > 1 ? [...out].sort((x, y) => x - y) : [];
}

/**
 * The font library (#1916): the open-licence families the app ships, and any family on Fontsource, each drawn
 * in itself and added to the project with its upright and italic files and its licence. Adding a family the project
 * already has fills in any of its files the project lacks. With `onAdded`, the family is handed back to be used where
 * the dialog was opened from. The dialog belongs to the project it was opened in: it closes if another opens.
 */
export function FontLibraryDialog({
  onClose,
  onAdded,
  purpose,
  downloads = false,
  exclude
}: {
  onClose: () => void;
  onAdded?: (font: AddedLibraryFont) => void;
  /** What choosing a family does, for the Add button ("Use for Heading font"). */
  purpose?: string;
  /** Opened by App settings to download families for any project, including before making the first one. */
  downloads?: boolean;
  /** A family left out, by its name or the family a theme font of that name declares (one being removed). */
  exclude?: string;
}) {
  const state = useStore((s) => (downloads ? undefined : s.snapshot?.state));
  const opening = useStore((s) => s.snapshot?.workspaceKey);
  const [openedIn] = useState(opening);
  const offline = useOffline();
  const { fonts } = useSavedFonts();
  const [source, setSource] = useState<Source>(downloads && !offline ? 'fontsource' : 'bundled');
  const [query, setQuery] = useState('');
  const [category, setCategory] = useState<CategoryFilter>('all');
  /** Fontsource's families most used first, or by name. */
  const [order, setOrder] = useState<'popular' | 'name'>('popular');
  /**
   * The specimen's words: the site's own name and description until the author types over them (null until then).
   * The headline is carried through every row of the list, so faces are compared on the same words.
   */
  const [headlineEdit, setHeadlineEdit] = useState<string | null>(null);
  const [paragraphEdit, setParagraphEdit] = useState<string | null>(null);
  const siteName = useStore((s) => (downloads ? '' : (s.snapshot?.state.site.name ?? '').trim()));
  const siteDescription = useStore((s) => (downloads ? '' : (s.snapshot?.state.site.description ?? '').trim()));
  /** A family kept in view under the one shown, set in the same words, so two faces are compared side by side. */
  const [pinned, setPinned] = useState<Row | null>(null);
  /** Every script the family shown covers, asked for past the first few. */
  const [allScripts, setAllScripts] = useState(false);
  /** In a pane too short for two whole faces, which of the words the two are compared on. */
  const [compareRole, setCompareRole] = useState<'headline' | 'paragraph'>('headline');
  const [selected, setSelected] = useState<LibraryFontRef>(downloads ? { source, id: '' } : bundledRows[0].ref);
  const [shownCount, setShownCount] = useState(PAGE);
  const [onlineListing, setListing] = useState<
    { status: 'idle' | 'loading' } | { status: 'ready'; families: FontsourceListing[] } | { status: 'failed'; message: string }
  >({ status: 'idle' });
  // Keep the search and its results across a lost connection. Don’t start online previews for visible rows
  // while disconnected, and use the local copy of any family the author already downloaded.
  const listing = offline ? OFFLINE_LISTING : onlineListing;
  /** The family being added, which stays what the dialog shows until its answer arrives. */
  const [adding, setAdding] = useState<Row | null>(null);
  const [error, setError] = useState<string | null>(null);
  const { drawn, load } = usePreviews();
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  // Another project opened: nothing here is about it.
  useEffect(() => {
    if (opening !== openedIn) onClose();
  }, [opening]); // eslint-disable-line react-hooks/exhaustive-deps
  const id = useId();

  const fetchListing = () => {
    setListing({ status: 'loading' });
    void api.project
      .fontsourceFamilies()
      .catch((e: Error) => ({ ok: false as const, message: e.message }))
      .then(
        (r) => mounted.current && setListing(r.ok ? { status: 'ready', families: r.families } : { status: 'failed', message: r.message })
      );
  };
  useEffect(() => {
    if (source !== 'fontsource' || listing.status !== 'idle') return;
    fetchListing();
  }, [source, listing.status]);
  useEffect(() => {
    if (source !== 'fontsource' || onlineListing.status !== 'failed') return;
    window.addEventListener('online', fetchListing);
    return () => window.removeEventListener('online', fetchListing);
  }, [source, onlineListing.status]);

  const saved = useMemo(() => new Map(fonts.filter((f) => !f.damaged).map((f) => [f.id, savedRow(f)])), [fonts]);
  const families = useMemo(() => {
    if (source === 'bundled') return bundledRows;
    if (source === 'saved') return [...saved.values()];
    if (listing.status !== 'ready') return [];
    // Even in an online search, a family already downloaded stays on its local release.
    const offered = listing.families.map((f) => saved.get(f.id) ?? fontsourceRow(f));
    return order === 'popular' ? offered.sort((a, b) => a.rank - b.rank) : offered;
  }, [source, listing, saved, order]);
  // The family left out, under its own name or a theme font's that declares it ("Inter" for "Inter Variable").
  const excluded = useMemo(() => {
    const out = exclude?.toLowerCase();
    const theme = out && state ? installedFonts(state) : [];
    return (name: string) => {
      const n = name.toLowerCase();
      return (
        !!out && (n === out || theme.some((f) => f.family.toLowerCase() === out && [f.name, f.family].some((x) => x.toLowerCase() === n)))
      );
    };
  }, [exclude, state]);
  const rows = useMemo(() => {
    const q = searchText(query);
    const found = families.filter((r) => (category === 'all' || r.category === category) && rowMatches(r, q) && !excluded(r.name));
    // A search lists the family named first, then those whose names start with it, each in the order above.
    return q
      ? found
          .map((r, i) => [r, closeness(r, q), i] as const)
          .sort((a, b) => a[1] - b[1] || a[2] - b[2])
          .map(([r]) => r)
      : found;
  }, [query, category, families, excluded]);
  const shown = rows.slice(0, shownCount);
  /** With a kind chosen and nothing found, how many families of other kinds the search finds. */
  const elsewhere = useMemo(() => {
    const q = searchText(query);
    if (rows.length || category === 'all' || !q) return 0;
    return families.filter((r) => rowMatches(r, q) && !excluded(r.name)).length;
  }, [rows.length, category, query, families, excluded]);
  const current = adding ?? shown.find((r) => r.ref.id === selected.id) ?? shown[0];
  useEffect(() => {
    if (current) load(current.ref, 'sample');
    setAllScripts(false);
  }, [current?.ref.source, current?.ref.id]); // eslint-disable-line react-hooks/exhaustive-deps
  const p = current ? drawn(current.ref) : undefined;
  /** A family for another script also shows a line in that script, under the author's words. */
  const ownSample = p?.sample && p.sample !== LIBRARY_SAMPLE ? p.sample : undefined;
  const defaultHeadline = siteName || LIBRARY_SAMPLE;
  /** One headline and paragraph for every family, so the list, the specimen and a pinned family read the same words. */
  const headline = headlineEdit ?? defaultHeadline;
  const paragraph = paragraphEdit ?? (siteDescription || BODY_SAMPLE);
  const edited = headlineEdit !== null || paragraphEdit !== null;
  /** A family that sets no Latin at all shows its own script until the author types words of their own. */
  const scriptOnly = (r: Row) => {
    // The site's own words in another script are kept: a family for that script is chosen to set them.
    if (r.subsets.includes('latin') || !LATIN_TEXT.test(`${defaultHeadline} ${paragraph}`)) return undefined;
    const own = familyScript(r.subsets, r.name, (x) => !!SCRIPT_SAMPLES[x]);
    return own ? SCRIPT_SAMPLES[own] : undefined;
  };
  /** The words a family is shown in: the shared headline and paragraph, or its own script's where it has no Latin. */
  const wordsFor = (r: Row) => {
    const own = scriptOnly(r);
    return {
      headline: headlineEdit !== null || !own ? headline : own,
      paragraph: paragraphEdit !== null || !own ? paragraph : own
    };
  };
  /** The words a row shows in its family: the headline the specimen shows it in. */
  /** With the headline cleared, the rows show the paragraph's first line, so every candidate still has words to judge. */
  const clearedHeadline = headlineEdit !== null && !headlineEdit.trim();
  const paragraphLine =
    paragraph
      .split('\n')
      .find((l) => l.trim())
      ?.trim() ?? '';
  const rowPhrase = (r: Row) =>
    headlineEdit?.trim() ? headlineEdit.trim() : clearedHeadline ? paragraphLine || defaultHeadline : wordsFor(r).headline;
  const shownWords = current ? wordsFor(current) : { headline, paragraph };
  const pinnedWords = pinned ? wordsFor(pinned) : undefined;
  // The files the specimen's words need, in the family shown and the one pinned, once the author stops typing.
  useEffect(() => {
    if (pinned) load(pinned.ref, 'sample');
  }, [pinned?.ref.source, pinned?.ref.id]); // eslint-disable-line react-hooks/exhaustive-deps
  const words = `${shownWords.headline}\n${shownWords.paragraph}`.trim();
  const pinnedText = pinnedWords ? `${pinnedWords.headline}\n${pinnedWords.paragraph}`.trim() : '';
  useEffect(() => {
    const t = setTimeout(() => {
      if (current && words) load(current.ref, 'words', words);
      if (pinned && pinnedText) load(pinned.ref, 'words', pinnedText);
    }, 250);
    return () => clearTimeout(t);
  }, [current?.ref.source, current?.ref.id, pinned?.ref.source, pinned?.ref.id, words, pinnedText]); // eslint-disable-line react-hooks/exhaustive-deps

  // The project's own fonts and its theme's, by the family they declare and the name a person knows them by
  // ("Inter Variable", "Inter").
  const own = new Map<string, string>();
  const themed = new Map<string, string>();
  if (state) {
    for (const f of installedFonts(state)) for (const n of [f.family, f.name]) themed.set(n.toLowerCase(), f.family);
    for (const f of projectFontFamilies(state)) own.set(f.family.toLowerCase(), f.family);
  }
  /** Where a family already is: the project's fonts win over the theme's, since a family imported under its name is its own. */
  const whereIs = (name: string) => (own.has(name.toLowerCase()) ? 'project' : themed.has(name.toLowerCase()) ? 'theme' : null);
  /** The theme's own font of the family shown, which the site already serves: choosing it adds nothing. */
  const ownFamily = current ? own.has(current.name.toLowerCase()) : false;
  const themeFont =
    current && state && !ownFamily
      ? installedFonts(state).find((f) => [f.name, f.family].some((n) => n.toLowerCase() === current.name.toLowerCase()))
      : undefined;
  const inProject = current ? own.get(current.name.toLowerCase()) : undefined;
  const busy = !!adding;
  const download = current?.ref.source === 'fontsource' ? { kind: 'font' as const, id: current.ref.id } : null;
  const job = useDownloads((s) => (download ? s.jobs.get(downloadKey(download)) : undefined));
  const running = !!job && job.state !== 'failed';
  const save = () => {
    if (download && !running && !busy) void startDownload(download, current.name);
  };

  const add = async () => {
    if (downloads) return save();
    if (!current || busy || !openedIn) return;
    if (themeFont) {
      if (!onAdded) return;
      onAdded({ family: themeFont.family, stack: themeFont.stack });
      return onClose();
    }
    // "Use for …" a family already in your fonts uses that copy as it is: nothing is fetched.
    const mine = onAdded && purpose && inProject && state ? projectFontFamilies(state).find((f) => f.family === inProject) : undefined;
    if (mine) {
      onAdded!({ family: mine.family, stack: importedFontStack(mine.family, mine.category) });
      return onClose();
    }
    const row = current;
    setAdding(row);
    setError(null);
    const r = await api.project
      .addLibraryFont(row.ref, openedIn)
      .catch((e: Error) => ({ ok: false, message: e.message }) as Awaited<ReturnType<typeof api.project.addLibraryFont>>);
    if (!mounted.current) return;
    setAdding(null);
    // An answer for a project since closed uses nothing (the dialog closes with it).
    if (getState().snapshot?.workspaceKey !== openedIn) return;
    if (!r.ok || !r.family || !r.stack) {
      // Add was disabled while it ran and focus fell to the page: it goes back to Add, to try again from there.
      requestAnimationFrame(() => (!document.activeElement || document.activeElement === document.body) && addButton.current?.focus());
      return setError(r.message ?? `${row.name} could not be added.`);
    }
    if (r.note) toast(r.note, 'info');
    onAdded?.({ family: r.family, stack: r.stack });
    if (!onAdded) toast(inProject ? `${r.family} has all its files in your fonts.` : `Added ${r.family} to your fonts.`, 'info');
    onClose();
  };

  const addLabel = !current
    ? 'Add font'
    : themeFont
      ? onAdded && purpose
        ? purpose
        : `Add ${current.name}`
      : onAdded && purpose
        ? inProject
          ? purpose
          : `Add and ${purpose.charAt(0).toLowerCase()}${purpose.slice(1)}`
        : inProject
          ? `Add any missing ${current.name} files`
          : `Add ${current.name}`;
  const listId = `${id}-list`;
  const noteId = `${id}-note`;
  const list = useRef<HTMLUListElement>(null);
  const searchBox = useRef<HTMLInputElement>(null);
  const addButton = useRef<HTMLButtonElement>(null);
  const headlineBox = useRef<HTMLTextAreaElement>(null);
  const paragraphBox = useRef<HTMLTextAreaElement>(null);
  const pinButton = useRef<HTMLButtonElement>(null);
  /** The family arrow keys in the search box chose, said aloud since focus stays in the box. */
  const [spoken, setSpoken] = useState('');
  /** The first row Show more listed, which takes focus once it is drawn. */
  const revealed = useRef<number | null>(null);
  useEffect(() => {
    if (revealed.current === null) return;
    list.current?.querySelectorAll<HTMLButtonElement>('.font-library-row')[revealed.current]?.focus();
    revealed.current = null;
  }, [shownCount]);
  // Each row's words are drawn in its family once it has been on screen for a moment: a fast scroll past hundreds of
  // Fontsource families asks for none of them.
  const rowsByKey = useRef(new Map<string, Row>());
  rowsByKey.current = new Map(shown.map((r) => [keyOf(r.ref), r]));
  const phraseOf = useRef(rowPhrase);
  phraseOf.current = rowPhrase;
  /** The rows on screen, which new words are drawn in as soon as the author stops typing. */
  const onScreen = useRef(new Set<string>());
  useEffect(() => {
    const root = list.current;
    if (!root || typeof IntersectionObserver === 'undefined') return;
    const timers = new Map<Element, ReturnType<typeof setTimeout>>();
    const io = new IntersectionObserver(
      (entries) => {
        for (const e of entries) {
          const key = (e.target as HTMLElement).dataset.fontKey ?? '';
          if (!e.isIntersecting) {
            clearTimeout(timers.get(e.target));
            timers.delete(e.target);
            onScreen.current.delete(key);
            continue;
          }
          timers.set(
            e.target,
            setTimeout(() => {
              const r = rowsByKey.current.get(key);
              if (!r) return;
              onScreen.current.add(key);
              load(r.ref, 'name', phraseOf.current(r));
            }, 120)
          );
        }
      },
      { root, rootMargin: '80px 0px' }
    );
    root.querySelectorAll('.font-library-row').forEach((el) => io.observe(el));
    return () => {
      io.disconnect();
      for (const t of timers.values()) clearTimeout(t);
      onScreen.current.clear();
    };
  }, [shown.length, source, query, category, order, listing.status, saved]); // eslint-disable-line react-hooks/exhaustive-deps
  // New words in the headline are drawn in the rows on screen once typing stops; the rest as they scroll in.
  const typedHeadline = headlineEdit?.trim() || (clearedHeadline ? paragraphLine : '');
  useEffect(() => {
    const t = setTimeout(() => {
      for (const key of onScreen.current) {
        const r = rowsByKey.current.get(key);
        if (r) load(r.ref, 'name', phraseOf.current(r));
      }
    }, 250);
    return () => clearTimeout(t);
  }, [typedHeadline]); // eslint-disable-line react-hooks/exhaustive-deps

  const switchSource = (v: Source) => {
    setSource(v);
    setShownCount(PAGE);
    setError(null);
    // The other source starts on its first family, whichever of its rows the family shown here would match.
    setSelected({ source: v, id: '' });
  };
  const clearAll = () => {
    setQuery('');
    setCategory('all');
    setShownCount(PAGE);
    searchBox.current?.focus();
  };
  /** The row that is the list's one Tab stop: the one shown, else the first. */
  const at = Math.max(
    0,
    shown.findIndex((r) => sameRef(r.ref, current?.ref))
  );
  /**
   * Arrow keys, Home and End move the choice through the rows shown, from the list or from the search box; in the list
   * focus moves with it, from the search box the row is scrolled to and the typing goes on.
   */
  const step = (e: KeyboardEvent, focus: boolean) => {
    if (busy || !shown.length || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
    const to =
      e.key === 'ArrowDown'
        ? Math.min(at + 1, shown.length - 1)
        : e.key === 'ArrowUp'
          ? Math.max(at - 1, 0)
          : focus && e.key === 'Home'
            ? 0
            : focus && e.key === 'End'
              ? shown.length - 1
              : -1;
    if (to < 0) return;
    e.preventDefault();
    setSelected(shown[to].ref);
    setError(null);
    const there = whereIs(shown[to].name);
    setSpoken(focus ? '' : `${shown[to].name}${there === 'project' ? ', in your fonts' : there === 'theme' ? ', in your theme' : ''}`);
    const row = list.current?.querySelectorAll<HTMLButtonElement>('.font-library-row')[to];
    if (focus) row?.focus();
    else row?.scrollIntoView?.({ block: 'nearest' });
  };
  // A new source, kind, order or search keeps the family chosen in view, or starts the list from its top.
  useEffect(() => {
    setSpoken('');
    const el = list.current;
    if (!el) return;
    if (at === 0) el.scrollTop = 0;
    else el.querySelectorAll<HTMLButtonElement>('.font-library-row')[at]?.scrollIntoView?.({ block: 'nearest' });
  }, [source, category, order, query, listing.status]); // eslint-disable-line react-hooks/exhaustive-deps

  const q = query.trim();
  const kind = category === 'all' ? '' : categoryLabel(category).toLowerCase();
  const listReady = source !== 'fontsource' || listing.status === 'ready';
  const status =
    source === 'fontsource' && listing.status === 'loading'
      ? 'Loading Fontsource’s families'
      : source === 'fontsource' && listing.status === 'failed'
        ? 'Fontsource’s families could not be loaded'
        : !listReady
          ? ''
          : spoken && rows.length
            ? spoken
            : rows.length
              ? `${rows.length} ${rows.length === 1 ? 'family' : 'families'}`
              : q
                ? `No ${kind ? `${kind} ` : ''}families match “${q}”`
                : `No ${kind} families ${source === 'bundled' ? 'are included' : 'here'}`;
  const fontOf = (ref: LibraryFontRef) => {
    const d = drawn(ref);
    return d?.drawn ? `${d.alias}, var(--font)` : undefined;
  };
  /** A family pinned and another shown: both are set in the same words, one under the other. */
  const pinnedHere = !!pinned && !!current && sameRef(pinned.ref, current.ref);
  const comparing = !!pinned && !!current && !pinnedHere;
  const scripts = current ? scriptNames(current.subsets) : [];
  // The strip's names are English: drawn only in a family that sets Latin.
  const steps = p?.facts && p.variable && current?.subsets.includes('latin') ? weightSteps(p.facts.weights) : [];
  const pd = comparing ? drawn(pinned!.ref) : undefined;
  // What became of the specimen's words in each family shown, said under them.
  const noteOf = (name: string, said: { missing: string; partial: boolean } | undefined) =>
    !said
      ? ''
      : said.partial
        ? `Some of these characters could not be loaded in ${name}, so they show in another font.`
        : said.missing
          ? `Not in ${name}: ${[...said.missing].join(' ')}. These show in another font.`
          : '';
  const wordsNote = [
    current ? noteOf(current.name, words ? p?.words?.[words] : undefined) : '',
    pinned && comparing ? noteOf(pinned.name, pinnedText ? pd?.words?.[pinnedText] : undefined) : ''
  ]
    .filter(Boolean)
    .join(' ');
  const saidNote = useRef('');
  useEffect(() => {
    // A note said aloud is taken back when it no longer holds, so the status never repeats a stale one.
    if (wordsNote) setSpoken(wordsNote);
    else if (saidNote.current) setSpoken((was) => (was === saidNote.current ? '' : was));
    saidNote.current = wordsNote;
  }, [wordsNote]);
  const where = current ? whereIs(current.name) : null;
  // Back to the site's words, the headline keeping focus so the place in the dialog is not lost.
  const resetWords = edited ? (
    <button
      type="button"
      className="link-btn"
      disabled={busy}
      onClick={() => {
        setHeadlineEdit(null);
        setParagraphEdit(null);
        // To the field still in view: compared on the paragraph in a short pane, the headline is hidden.
        requestAnimationFrame(() => {
          const h = headlineBox.current;
          (h && h.offsetParent ? h : paragraphBox.current)?.focus();
        });
      }}
    >
      {siteName ? 'Use your site’s words' : 'Reset words'}
    </button>
  ) : null;
  // Compared, the family shown is named over its words, with the way back to the site's words and, where the pane is
  // too short for both, which words the two are compared on (the switch shows only then).
  const currentLabel = current ? (
    <p className="font-library-face-name">
      <span className="font-library-face-label">{current.name}</span>
      <span className="font-library-compare-role">
        <Segmented<'headline' | 'paragraph'>
          radio
          value={compareRole}
          onChange={setCompareRole}
          ringed
          label="Compare on"
          options={[
            { value: 'headline', label: 'Headline', disabled: busy },
            { value: 'paragraph', label: 'Paragraph', disabled: busy }
          ]}
        />
      </span>
      {resetWords}
    </p>
  ) : null;

  let body;
  if (source === 'fontsource' && listing.status === 'loading')
    body = (
      <div className="font-library-none">
        <Spinner decorative />
        <strong>Loading Fontsource’s families…</strong>
      </div>
    );
  else if (source === 'fontsource' && listing.status === 'failed')
    body = (
      <div className="font-library-none">
        <SearchX aria-hidden="true" />
        <strong>Fontsource’s families could not be loaded</strong>
        <span>{listing.message}</span>
        <button className="btn btn-sm" onClick={() => (switchSource(saved.size ? 'saved' : 'bundled'), searchBox.current?.focus())}>
          {saved.size ? 'Show downloaded fonts' : 'Show included fonts'}
        </button>
        {!offline && (
          <button className="btn btn-sm" onClick={() => (fetchListing(), searchBox.current?.focus())}>
            Try again
          </button>
        )}
      </div>
    );
  else if (!shown.length)
    body = (
      <div className="font-library-none">
        <SearchX aria-hidden="true" />
        <strong>{status}</strong>
        <span>
          {elsewhere
            ? `${elsewhere} ${elsewhere === 1 ? 'family of another kind matches' : 'families of other kinds match'}.`
            : q
              ? source === 'bundled'
                ? `The included families are a few favorites. Fontsource has hundreds more.`
                : 'Check the spelling, or search for part of the name.'
              : 'Fontsource has families of this kind to download.'}
        </span>
        <div className="font-library-none-actions">
          {elsewhere > 0 && (
            // The search was right and the kind was not: keep the words, drop the kind.
            <button
              className="btn btn-sm"
              disabled={busy}
              onClick={() => (setCategory('all'), setShownCount(PAGE), searchBox.current?.focus())}
            >
              Show all kinds
            </button>
          )}
          {!elsewhere && (q || kind) && (
            <button className="btn btn-sm" disabled={busy} onClick={clearAll}>
              {q && kind ? 'Clear search and filter' : q ? 'Clear search' : 'Show all kinds'}
            </button>
          )}
          {source !== 'fontsource' && !offline && (q || !elsewhere) && (
            // The one searched for, or the kind asked for, is most likely on Fontsource.
            <button
              className="btn btn-sm"
              disabled={busy}
              onClick={() => (switchSource('fontsource'), q && setCategory('all'), searchBox.current?.focus())}
            >
              {q ? (q.length > 18 ? 'Search Fontsource' : `Search Fontsource for “${q}”`) : `Browse ${kind} fonts on Fontsource`}
            </button>
          )}
        </div>
      </div>
    );
  else
    body = (
      <>
        {/* The list scrolls; Show more sits under it, in view, so paging never scrolls the chosen family away. */}
        <div className="font-library-column">
          <ul
            ref={list}
            className="font-library-list"
            id={listId}
            aria-label="Font families"
            aria-busy={busy || undefined}
            onKeyDown={(e) => {
              if ((e.target as HTMLElement).classList.contains('font-library-row')) step(e, true);
            }}
          >
            {shown.map((r, i) => {
              const at2 = whereIs(r.name);
              const d = drawn(r.ref);
              const phrase = rowPhrase(r);
              // What became of these words in this family: a row says when it cannot set them, rather than show them
              // in another font, and names characters it lacks.
              const said = d?.words?.[phrase];
              // Judged by its letters where it has any (an ampersand or a year it can draw says nothing about a name).
              const chars = [...new Set(phrase.replace(/\s/g, ''))];
              const letters = chars.filter((c) => /\p{L}/u.test(c));
              const unavailable =
                (!d?.drawn && !!d?.rowFailed) ||
                (!!said && !said.partial && chars.length > 0 && (letters.length ? letters : chars).every((c) => said.missing.includes(c)));
              const short = !unavailable && !!said && (!!said.missing || said.partial);
              return (
                <li key={keyOf(r.ref)}>
                  <button
                    type="button"
                    className="font-library-row"
                    aria-pressed={sameRef(current?.ref, r.ref)}
                    data-font-library={r.ref.id}
                    data-font-key={keyOf(r.ref)}
                    tabIndex={i === at ? 0 : -1}
                    disabled={busy}
                    onClick={() => (setSelected(r.ref), setError(null))}
                  >
                    <span className="font-library-row-head">
                      <span className="font-library-name">{r.name}</span>
                      <span className="font-library-detail">{r.detail}</span>
                      {at2 && <span className="badge">{at2 === 'project' ? 'In your fonts' : 'In your theme'}</span>}
                      {short && (
                        <Tooltip label="Some of these characters show in another font">
                          <TriangleAlert className="font-library-row-short" aria-label="Missing characters" role="img" />
                        </Tooltip>
                      )}
                      {pinned && sameRef(pinned.ref, r.ref) && <Pin className="font-library-row-pin" aria-label="Pinned for comparison" />}
                    </span>
                    {unavailable ? (
                      <span className="font-library-phrase" data-unavailable="">
                        {d?.drawn ? 'Can’t set these words' : 'Preview unavailable'}
                      </span>
                    ) : (
                      <span
                        className="font-library-phrase"
                        aria-hidden="true"
                        dir="auto"
                        data-loading={!d?.drawn || undefined}
                        style={{ fontFamily: fontOf(r.ref) }}
                      >
                        {phrase}
                      </span>
                    )}
                  </button>
                </li>
              );
            })}
          </ul>
          {rows.length > shown.length && (
            <div className="font-library-more">
              <button
                className="btn btn-sm"
                disabled={busy}
                onClick={() => {
                  // The first row listed is chosen and focused, so the list's Tab stop is where the reading goes on.
                  revealed.current = shown.length;
                  setSelected(rows[shown.length].ref);
                  setError(null);
                  setShownCount(shown.length + PAGE);
                }}
              >
                {rows.length - shown.length > PAGE
                  ? `Show ${PAGE} more (${(rows.length - shown.length).toLocaleString()} left)`
                  : `Show ${rows.length - shown.length} more`}
              </button>
            </div>
          )}
        </div>
        {current && (
          <div
            className="font-library-preview"
            data-font-library-preview={current.ref.id}
            data-comparing={comparing || undefined}
            data-compare-role={comparing ? compareRole : undefined}
          >
            <div className="font-library-head">
              <h3 style={{ fontFamily: fontOf(current.ref) }}>{current.name}</h3>
              {where && <span className="badge">{where === 'project' ? 'In your fonts' : 'In your theme'}</span>}
              <button
                type="button"
                ref={pinButton}
                className="btn btn-sm font-library-pin"
                aria-pressed={pinnedHere}
                disabled={busy}
                onClick={() => setPinned(pinnedHere ? null : current)}
              >
                {pinnedHere ? <PinOff aria-hidden="true" /> : <Pin aria-hidden="true" />}
                {pinnedHere ? 'Unpin' : pinned ? 'Pin this instead' : 'Pin to compare'}
              </button>
            </div>
            <div className="font-library-specimen">
              {p?.sample ? (
                <>
                  {!comparing && (
                    <div className="font-library-specimen-bar">
                      <span>
                        {edited
                          ? 'Your words. Click them to keep editing.'
                          : scriptOnly(current)
                            ? `A sample in ${ownScript(current.subsets, current.name) ?? 'its own script'}. Click it to try your own words.`
                            : siteName
                              ? siteDescription
                                ? 'Your site’s name and description. Click to edit.'
                                : 'Your site’s name and a sample paragraph. Click to edit.'
                              : 'Click the words to try your own.'}
                      </span>
                      {resetWords}
                    </div>
                  )}
                  <div className="font-library-face">
                    {comparing && currentLabel}
                    {/* The words are typed over where they are drawn; they run in their own direction. */}
                    <textarea
                      ref={headlineBox}
                      className="font-library-sample"
                      aria-label="Headline"
                      aria-describedby={wordsNote ? `${id}-words-note` : undefined}
                      dir="auto"
                      rows={1}
                      spellCheck={false}
                      maxLength={120}
                      placeholder="Type a headline"
                      disabled={busy}
                      data-font-library-sample={current.ref.id}
                      style={{ fontFamily: `${p.alias}, var(--font)` }}
                      value={shownWords.headline}
                      onChange={(e) => setHeadlineEdit(e.target.value.replace(/\n/g, ' '))}
                      // Compared, it shows its first two lines again once editing ends.
                      onBlur={(e) => (e.currentTarget.scrollTop = 0)}
                    />
                    <textarea
                      className="font-library-body-sample"
                      ref={paragraphBox}
                      aria-label="Paragraph"
                      aria-describedby={wordsNote ? `${id}-words-note` : undefined}
                      dir="auto"
                      rows={1}
                      spellCheck={false}
                      maxLength={400}
                      placeholder="Type a paragraph"
                      disabled={busy}
                      style={{ fontFamily: `${p.alias}, var(--font)` }}
                      value={shownWords.paragraph}
                      onChange={(e) => setParagraphEdit(e.target.value)}
                      // Compared, it shows its first two lines again once editing ends.
                      onBlur={(e) => (e.currentTarget.scrollTop = 0)}
                    />
                    {/* A family for another script shows a line in it too: the reason to choose it. */}
                    {!comparing && ownSample && !scriptOnly(current) && (
                      <p
                        className="font-library-script-sample"
                        dir="auto"
                        lang={familyScript(current.subsets, current.name, (x) => !!SCRIPT_SAMPLES[x])}
                      >
                        <span className="font-library-script-label">{ownScript(current.subsets, current.name)}</span>
                        <span style={{ fontFamily: `${p.alias}, var(--font)` }}>{ownSample}</span>
                      </p>
                    )}
                    {!comparing && steps.length > 0 && (
                      <p
                        className="font-library-weights"
                        style={{ fontFamily: `${p.alias}, var(--font)` }}
                        aria-label={`Weights: ${steps.map((w) => WEIGHT_NAMES[w]).join(', ')}`}
                      >
                        {steps.map((w) => (
                          <span key={w} style={{ fontWeight: w }} aria-hidden="true">
                            {WEIGHT_NAMES[w]}
                          </span>
                        ))}
                      </p>
                    )}
                  </div>
                </>
              ) : (
                // Compared, the family shown keeps the room a drawn face takes, so the pinned one under it stays put.
                <div className={comparing ? 'font-library-face' : 'font-library-face-state'}>
                  {comparing && currentLabel}
                  {p?.failed ? (
                    <p className={`font-library-preview-state${comparing ? ' font-library-pinned-state' : ''}`}>
                      {p.failed}{' '}
                      <button
                        className="link-btn"
                        disabled={busy}
                        onClick={() => (
                          load(current.ref, 'sample'),
                          list.current?.querySelectorAll<HTMLButtonElement>('.font-library-row')[at]?.focus()
                        )}
                      >
                        Try again
                      </button>
                    </p>
                  ) : (
                    <p className={`font-library-preview-state${comparing ? ' font-library-pinned-state' : ''}`}>
                      <Spinner decorative /> {comparing ? `Loading ${current.name}…` : 'Loading preview…'}
                    </p>
                  )}
                </div>
              )}
              {/* The pinned family stays while the one above it loads or fails: it is the reference. */}
              {comparing && (
                <div className="font-library-face font-library-pinned" data-font-library-pinned={pinned!.ref.id}>
                  <p className="font-library-face-name">
                    <Pin aria-hidden="true" />
                    <span>{pinned!.name}</span>
                    <Tooltip label="Unpin">
                      <button
                        type="button"
                        className="icon-btn sm"
                        aria-label={`Unpin ${pinned!.name}`}
                        disabled={busy}
                        onClick={() => (setPinned(null), requestAnimationFrame(() => pinButton.current?.focus()))}
                      >
                        <X />
                      </button>
                    </Tooltip>
                  </p>
                  {pd?.drawn ? (
                    <>
                      <p className="font-library-sample" dir="auto" style={{ fontFamily: fontOf(pinned!.ref) }}>
                        {pinnedWords!.headline}
                      </p>
                      <p className="font-library-body-sample" dir="auto" style={{ fontFamily: fontOf(pinned!.ref) }}>
                        {pinnedWords!.paragraph}
                      </p>
                    </>
                  ) : pd?.failed ? (
                    <p className="font-library-preview-state font-library-pinned-state">
                      {pd.failed}{' '}
                      <button
                        className="link-btn"
                        disabled={busy}
                        onClick={() => (load(pinned!.ref, 'sample'), pinButton.current?.focus())}
                      >
                        Try again
                      </button>
                    </p>
                  ) : (
                    <p className="font-library-preview-state font-library-pinned-state">
                      <Spinner decorative /> Loading {pinned!.name}…
                    </p>
                  )}
                </div>
              )}
            </div>
            {wordsNote && (
              <p className="font-library-missing" id={`${id}-words-note`}>
                {wordsNote}
              </p>
            )}
            <div className="font-library-about">
              {/* Facts set apart by spacing (several hold commas of their own); only the scripts may break inside. */}
              <p className="font-library-facts">
                <Facts>
                  {[
                    <span key="kind">{categoryLabel(current.category)}</span>,
                    ...(p?.facts
                      ? [
                          <span key="weights">{weightsText(p.facts.weights, p.facts.steps)}</span>,
                          ...(p.facts.italic ? [<span key="italic">Italics</span>] : [])
                        ]
                      : []),
                    ...(scripts.length
                      ? [
                          <span key="scripts" className="font-library-scripts">
                            {scripts.length > SCRIPTS_SHOWN + 1 ? (
                              <>
                                {allScripts ? `${scripts.join(', ')} ` : `${scripts.slice(0, SCRIPTS_SHOWN).join(', ')} and `}
                                {/* One toggle, kept in place either way, so focus stays on it. */}
                                <button
                                  type="button"
                                  className="link-btn"
                                  aria-expanded={allScripts}
                                  onClick={() => setAllScripts(!allScripts)}
                                >
                                  {allScripts ? 'show fewer' : `${scripts.length - SCRIPTS_SHOWN} more scripts`}
                                </button>
                              </>
                            ) : (
                              scripts.join(', ')
                            )}
                          </span>
                        ]
                      : []),
                    ...(p?.facts ? [<span key="license">{LICENSE_NAMES[p.facts.license] ?? p.facts.license}</span>] : [])
                  ]}
                </Facts>
              </p>
              {current.description && <p className="font-library-description">{current.description}</p>}
            </div>
            <p className="font-library-note" id={noteId}>
              {downloads
                ? current.ref.source === 'bundled'
                  ? 'Included with SiteOrigin Studio. You can use this font offline in any project.'
                  : current.ref.source === 'saved'
                    ? 'Downloaded with its license. You can now use this font offline in any project.'
                    : 'Download this family and its license to use it offline in any project. Your project files stay as they are.'
                : themeFont
                  ? onAdded
                    ? 'Comes with your site’s theme, so your site already serves it: choosing it adds no files.'
                    : 'Comes with your site’s theme, so your site already serves it. Choose it for headings or body text in Site styles.'
                  : inProject
                    ? onAdded && purpose
                      ? 'Already in your fonts: this uses your copy as it is.'
                      : 'Already in your fonts, so this adds only the files your copy is missing.'
                    : current.ref.source === 'bundled'
                      ? 'Comes with SiteOrigin Studio and works offline. Adding it copies its files and license into your project, so your site serves them itself.'
                      : current.ref.source === 'saved'
                        ? 'Available offline. Adding this font copies the downloaded files and license into your project.'
                        : 'Downloaded from Fontsource with its license when you add it. Your site then serves the files itself, with no requests to other sites.'}
            </p>
          </div>
        )}
      </>
    );

  return (
    <Modal
      title={downloads && !offline ? 'Download fonts' : 'Font library'}
      icon={<Library aria-hidden="true" />}
      onClose={onClose}
      busy={busy}
      wide
      footer={
        <>
          <button className="btn" onClick={onClose} disabled={busy}>
            {downloads ? 'Done' : 'Cancel'}
          </button>
          {download &&
            (running ? (
              <button type="button" className="btn" disabled={job.state !== 'running'} onClick={() => void cancelDownload(download)}>
                {job.state === 'canceling' ? 'Canceling…' : 'Cancel download'}
              </button>
            ) : (
              <button type="button" className={downloads ? 'btn btn-primary' : 'btn'} disabled={busy} onClick={save}>
                <Download aria-hidden="true" />
                {job ? 'Try download again' : downloads ? 'Download font' : 'Save for offline use'}
              </button>
            ))}
          {downloads && current?.ref.source === 'saved' && (
            <span role="status" className="muted">
              Downloaded
            </span>
          )}
          {!downloads && (
            <button
              ref={addButton}
              className="btn btn-primary font-library-add"
              data-testid="font-library-add"
              aria-describedby={current ? noteId : undefined}
              disabled={!current || busy || running}
              aria-disabled={!!themeFont && !onAdded ? true : undefined}
              onClick={() => void add()}
            >
              {busy ? (
                <>
                  <Spinner decorative /> {adding?.ref.source === 'fontsource' ? 'Downloading…' : 'Adding…'}
                </>
              ) : (
                addLabel
              )}
            </button>
          )}
        </>
      }
    >
      <div className="font-library" data-testid="font-library">
        <div className="font-library-tools">
          <Segmented<Source>
            radio
            ringed
            value={source}
            onChange={switchSource}
            label="Where fonts come from"
            options={[
              { value: 'bundled', label: 'Included', disabled: busy },
              ...(saved.size ? [{ value: 'saved' as const, label: 'Downloaded', disabled: busy }] : []),
              { value: 'fontsource', label: 'All of Fontsource', disabled: busy || offline }
            ]}
          />
          <div className={`search font-library-search${query ? ' has-query' : ''}`}>
            <Search aria-hidden="true" />
            <input
              className="input"
              type="search"
              ref={searchBox}
              // Typing on opening searches; arrow keys from here move through the families.
              data-autofocus
              placeholder={
                source === 'bundled' ? 'Search included fonts' : source === 'saved' ? 'Search downloaded fonts' : 'Search Fontsource'
              }
              aria-label="Search fonts"
              aria-controls={listId}
              value={query}
              spellCheck={false}
              // Read-only, not disabled, while a family is added: a disabled box loses focus, and an error would leave it lost.
              readOnly={busy}
              onChange={(e) => {
                setQuery(e.target.value);
                setShownCount(PAGE);
              }}
              onKeyDown={(e) => {
                // Keys that compose a character are the input method's.
                if (isImeComposing(e)) return;
                // Enter adds the family shown, as the Add button would.
                if (e.key === 'Enter') {
                  e.preventDefault();
                  if (e.repeat || !current || busy || running) return;
                  if (themeFont && !onAdded) setSpoken(`${current.name} comes with your site’s theme, so there is nothing to add.`);
                  else void add();
                  return;
                }
                step(e, false);
              }}
            />
            {query && (
              <Tooltip label="Clear">
                <button
                  className="icon-btn sm search-clear"
                  aria-label="Clear search"
                  disabled={busy}
                  onClick={() => (setQuery(''), setShownCount(PAGE), searchBox.current?.focus())}
                >
                  <X />
                </button>
              </Tooltip>
            )}
          </div>
        </div>
        <div className="font-library-filters">
          <Segmented<CategoryFilter>
            radio
            ringed
            value={category}
            onChange={(c) => {
              setCategory(c);
              setShownCount(PAGE);
              setError(null);
            }}
            label="Kind of font"
            options={CATEGORY_FILTERS.map((c) => ({ value: c, label: c === 'all' ? 'All' : categoryLabel(c), disabled: busy }))}
          />
          {source === 'fontsource' && (
            <select
              className="select sm font-library-order"
              aria-label="Order"
              value={order}
              disabled={busy}
              onChange={(e) => (setOrder(e.target.value as 'popular' | 'name'), setShownCount(PAGE))}
            >
              <option value="popular">Popular first</option>
              <option value="name">A to Z</option>
            </select>
          )}
        </div>
        {job && (
          <p className={job.message ? 'field-error font-library-error' : 'field-hint'} role="status">
            {job.message ?? `Downloading ${job.name}${job.total ? `, ${job.done} of ${job.total} files` : ''}…`}
          </p>
        )}
        {error && (
          <p className="field-error font-library-error" role="alert">
            {error}
          </p>
        )}
        <p className="sr-only" role="status">
          {status}
        </p>
        <div className="font-library-body" data-empty={!shown.length || undefined}>
          {body}
        </div>
      </div>
    </Modal>
  );
}
