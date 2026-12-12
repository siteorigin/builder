import { type KeyboardEvent, useEffect, useId, useMemo, useRef, useState } from 'react';
import { Library, Search, SearchX, X } from 'lucide-react';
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
/** The scripts a family covers, by name: an extended script only when its base is not there, past four a count of the rest. */
function scriptsText(subsets: readonly string[]): string {
  const names = scriptLabels(subsets.filter((s) => !(s.endsWith('-ext') && subsets.includes(s.slice(0, -4)))));
  return names.length > 4 ? `${names.slice(0, 3).join(', ')} and ${names.length - 3} more scripts` : names.join(', ');
}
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
/** A capitalised word as it reads after a comma ("Works offline" becomes "works offline"); a name like "Cyrillic" is not passed here. */
const afterComma = (t: string) => (/^[A-Z][a-z]/.test(t) ? t.charAt(0).toLowerCase() + t.slice(1) : t);
/** An included family's kind and description, the kind left out when the description starts with it ("Monospace for code"). */
const kindAndDescription = (category: string, description: string) =>
  description.toLowerCase().startsWith(categoryLabel(category).toLowerCase())
    ? description
    : `${categoryLabel(category)}, ${afterComma(description)}`;

const bundledRows: Row[] = FONT_LIBRARY.map((f) => ({
  ref: { source: 'bundled' as const, id: f.id },
  name: f.name,
  category: f.category,
  detail: kindAndDescription(f.category, f.description),
  description: f.description,
  subsets: f.subsets,
  scripts: scriptLabels(f.subsets).join(' '),
  rank: 0
})).sort((a, b) => KIND_ORDER.indexOf(a.category) - KIND_ORDER.indexOf(b.category));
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
  const detail = searchText(`${r.detail}, ${r.scripts}`);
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
      if (kind === 'words') wordsSaid({ missing: '', partial: true });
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
        update({ drawn: true, facts: r.facts, ...(variable ? { variable } : {}), ...(kind === 'sample' ? { sample: r.sample } : {}) });
        if (kind === 'words') wordsSaid({ missing: r.missing, partial: r.partial || short });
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
  exclude
}: {
  onClose: () => void;
  onAdded?: (font: AddedLibraryFont) => void;
  /** What choosing a family does, for the Add button ("Use for Heading font"). */
  purpose?: string;
  /** A family left out, by its name or the family a theme font of that name declares (one being removed). */
  exclude?: string;
}) {
  const state = useStore((s) => s.snapshot?.state);
  const opening = useStore((s) => s.snapshot?.workspaceKey);
  const [openedIn] = useState(opening);
  const [source, setSource] = useState<Source>('bundled');
  const [query, setQuery] = useState('');
  const [category, setCategory] = useState<CategoryFilter>('all');
  /** Fontsource's families most used first, or by name. */
  const [order, setOrder] = useState<'popular' | 'name'>('popular');
  /** The author's own words to preview in, in place of each family's sample. */
  const [sampleText, setSampleText] = useState('');
  const [selected, setSelected] = useState<LibraryFontRef>(bundledRows[0].ref);
  const [shownCount, setShownCount] = useState(PAGE);
  const [listing, setListing] = useState<
    { status: 'idle' | 'loading' } | { status: 'ready'; families: FontsourceListing[] } | { status: 'failed'; message: string }
  >({ status: 'idle' });
  /** The family being added, which stays what the dialog shows until its answer arrives. */
  const [adding, setAdding] = useState<Row | null>(null);
  const [error, setError] = useState<string | null>(null);
  const { drawn, load } = usePreviews();
  const mounted = useRef(true);
  useEffect(
    () => () => {
      mounted.current = false;
    },
    []
  );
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
    if (source === 'fontsource' && listing.status === 'idle') fetchListing();
  }, [source]); // eslint-disable-line react-hooks/exhaustive-deps

  const fontsourceRows = useMemo(() => (listing.status === 'ready' ? listing.families.map(fontsourceRow) : []), [listing]);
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
    const all =
      source === 'bundled' ? bundledRows : order === 'popular' ? [...fontsourceRows].sort((a, b) => a.rank - b.rank) : fontsourceRows;
    const found = all.filter((r) => (category === 'all' || r.category === category) && rowMatches(r, q) && !excluded(r.name));
    // A search lists the family named first, then those whose names start with it, each in the order above.
    return q
      ? found
          .map((r, i) => [r, closeness(r, q), i] as const)
          .sort((a, b) => a[1] - b[1] || a[2] - b[2])
          .map(([r]) => r)
      : found;
  }, [source, query, category, order, fontsourceRows, excluded]);
  const shown = rows.slice(0, shownCount);
  /** With a kind chosen and nothing found, how many families of other kinds the search finds. */
  const elsewhere = useMemo(() => {
    const q = searchText(query);
    if (rows.length || category === 'all' || !q) return 0;
    const all = source === 'bundled' ? bundledRows : fontsourceRows;
    return all.filter((r) => rowMatches(r, q) && !excluded(r.name)).length;
  }, [rows.length, category, query, source, fontsourceRows, excluded]);
  const current = adding ?? shown.find((r) => sameRef(r.ref, selected)) ?? shown[0];
  useEffect(() => {
    if (current) load(current.ref, 'sample');
  }, [current?.ref.source, current?.ref.id]); // eslint-disable-line react-hooks/exhaustive-deps
  // The files the author's own words need, once they stop typing.
  const words = sampleText.trim();
  useEffect(() => {
    if (!current || !words) return;
    const t = setTimeout(() => load(current.ref, 'words', words), 250);
    return () => clearTimeout(t);
  }, [current?.ref.source, current?.ref.id, words]); // eslint-disable-line react-hooks/exhaustive-deps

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
  const p = current ? drawn(current.ref) : undefined;
  const busy = !!adding;

  const add = async () => {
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
  const wordsBox = useRef<HTMLInputElement>(null);
  const addButton = useRef<HTMLButtonElement>(null);
  /** The family arrow keys in the search box chose, said aloud since focus stays in the box. */
  const [spoken, setSpoken] = useState('');
  /** The first row Show more listed, which takes focus once it is drawn. */
  const revealed = useRef<number | null>(null);
  useEffect(() => {
    if (revealed.current === null) return;
    list.current?.querySelectorAll<HTMLButtonElement>('.font-library-row')[revealed.current]?.focus();
    revealed.current = null;
  }, [shownCount]);
  // Each row's name is drawn in its family once it has been on screen for a moment: a fast scroll past hundreds of
  // Fontsource families asks for none of them.
  const rowsByKey = useRef(new Map<string, Row>());
  rowsByKey.current = new Map(shown.map((r) => [keyOf(r.ref), r]));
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
            continue;
          }
          timers.set(
            e.target,
            setTimeout(() => {
              const r = rowsByKey.current.get(key);
              if (r) load(r.ref, 'name', r.name);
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
    };
  }, [shown.length, source, query, category, order, listing.status]); // eslint-disable-line react-hooks/exhaustive-deps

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
  const listReady = source === 'bundled' || listing.status === 'ready';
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
  const shownWords = words ? sampleText : p?.sample;
  const latinSample = !words && p?.sample === LIBRARY_SAMPLE;
  // The strip's names are English: drawn only in a family that sets Latin.
  const steps = p?.facts && p.variable && current?.subsets.includes('latin') ? weightSteps(p.facts.weights) : [];
  // What became of the author's words in this family, said under the field they were typed in.
  const said = words ? p?.words?.[words] : undefined;
  const wordsNote = !said
    ? ''
    : said.partial
      ? 'Some of these characters could not be loaded, so they show in another font.'
      : said.missing
        ? `Not in ${current?.name}: ${[...said.missing].join(' ')}. These show in another font.`
        : '';
  const saidNote = useRef('');
  useEffect(() => {
    // A note said aloud is taken back when it no longer holds, so the status never repeats a stale one.
    if (wordsNote) setSpoken(wordsNote);
    else if (saidNote.current) setSpoken((was) => (was === saidNote.current ? '' : was));
    saidNote.current = wordsNote;
  }, [wordsNote]);
  const where = current ? whereIs(current.name) : null;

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
        <button className="btn btn-sm" onClick={() => (fetchListing(), searchBox.current?.focus())}>
          Try again
        </button>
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
          {source === 'bundled' && (q || !elsewhere) && (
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
                    <span className="font-library-name" style={{ fontFamily: fontOf(r.ref) }}>
                      {r.name}
                    </span>
                    {at2 && <span className="badge">{at2 === 'project' ? 'In your fonts' : 'In your theme'}</span>}
                    <span className="font-library-detail">{r.detail}</span>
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
          <div className="font-library-preview" data-font-library-preview={current.ref.id}>
            <div className="font-library-head">
              <h3 style={{ fontFamily: fontOf(current.ref) }}>{current.name}</h3>
              {where && <span className="badge">{where === 'project' ? 'In your fonts' : 'In your theme'}</span>}
            </div>
            <div className="font-library-about">
              {/* Facts set apart by spacing (several hold commas of their own); only the scripts may break inside. */}
              <p className="font-library-facts">
                <Facts>
                  {[
                    categoryLabel(current.category),
                    ...(p?.facts ? [weightsText(p.facts.weights, p.facts.steps), ...(p.facts.italic ? ['Italics'] : [])] : []),
                    scriptsText(current.subsets),
                    ...(p?.facts ? [LICENSE_NAMES[p.facts.license] ?? p.facts.license] : [])
                  ]
                    .filter(Boolean)
                    .map((f) =>
                      f === scriptsText(current.subsets) ? (
                        <span key={f} className="font-library-scripts">
                          {f}
                        </span>
                      ) : (
                        <span key={f}>{f}</span>
                      )
                    )}
                </Facts>
              </p>
              {current.description && <p className="font-library-description">{current.description}</p>}
            </div>
            <div className="font-library-specimen">
              {p?.sample ? (
                <>
                  {/* The words run in their own direction; the weight strip's English stays left to right. */}
                  <p
                    className="font-library-sample"
                    dir="auto"
                    data-font-library-sample={current.ref.id}
                    style={{ fontFamily: `${p.alias}, var(--font)` }}
                  >
                    {shownWords}
                  </p>
                  {steps.length > 0 && (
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
                  <p className="font-library-body-sample" dir="auto" style={{ fontFamily: `${p.alias}, var(--font)` }}>
                    {latinSample ? BODY_SAMPLE : shownWords}
                  </p>
                </>
              ) : p?.failed ? (
                <p className="font-library-preview-state">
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
                <p className="font-library-preview-state">
                  <Spinner decorative /> Loading preview…
                </p>
              )}
            </div>
            <div className="font-library-words">
              <label htmlFor={`${id}-words`}>Preview text</label>
              <div className={`font-library-words-field${sampleText ? ' has-text' : ''}`}>
                <input
                  id={`${id}-words`}
                  ref={wordsBox}
                  className="input sm"
                  type="text"
                  dir="auto"
                  disabled={busy}
                  aria-describedby={wordsNote ? `${id}-words-note` : undefined}
                  placeholder="Type your own words"
                  value={sampleText}
                  maxLength={200}
                  onChange={(e) => setSampleText(e.target.value)}
                />
                {sampleText && (
                  <Tooltip label="Clear">
                    <button
                      className="icon-btn sm"
                      aria-label="Clear preview text"
                      disabled={busy}
                      onClick={() => (setSampleText(''), wordsBox.current?.focus())}
                    >
                      <X />
                    </button>
                  </Tooltip>
                )}
              </div>
            </div>
            {wordsNote && (
              <p className="font-library-missing" id={`${id}-words-note`}>
                {wordsNote}
              </p>
            )}
            <p className="font-library-note" id={noteId}>
              {themeFont
                ? onAdded
                  ? 'Comes with your site’s theme, so your site already serves it: choosing it adds no files.'
                  : 'Comes with your site’s theme, so your site already serves it. Choose it for headings or body text in Site styles.'
                : inProject
                  ? onAdded && purpose
                    ? 'Already in your fonts: this uses your copy as it is.'
                    : 'Already in your fonts, so this adds only the files your copy is missing.'
                  : current.ref.source === 'bundled'
                    ? 'Comes with SiteOrigin Builder and works offline. Adding it copies its files and license into your project, so your site serves them itself.'
                    : 'Downloaded from Fontsource with its license when you add it. Your site then serves the files itself, with no requests to other sites.'}
            </p>
          </div>
        )}
      </>
    );

  return (
    <Modal
      title="Font library"
      icon={<Library aria-hidden="true" />}
      onClose={onClose}
      busy={busy}
      wide
      footer={
        <>
          <button className="btn" onClick={onClose} disabled={busy}>
            Cancel
          </button>
          <button
            ref={addButton}
            className="btn btn-primary font-library-add"
            data-testid="font-library-add"
            aria-describedby={current ? noteId : undefined}
            disabled={!current || busy}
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
        </>
      }
    >
      <div className="font-library" data-testid="font-library">
        <div className="font-library-tools">
          <Segmented<Source>
            radio
            value={source}
            onChange={switchSource}
            label="Where fonts come from"
            options={[
              { value: 'bundled', label: 'Included', disabled: busy },
              { value: 'fontsource', label: 'All of Fontsource', disabled: busy }
            ]}
          />
          <div className={`search font-library-search${query ? ' has-query' : ''}`}>
            <Search aria-hidden="true" />
            <input
              className="input"
              type="search"
              ref={searchBox}
              placeholder={source === 'bundled' ? 'Search included fonts' : 'Search Fontsource'}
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
                  if (e.repeat || !current || busy) return;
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
