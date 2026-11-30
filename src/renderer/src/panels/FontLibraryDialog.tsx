import { type KeyboardEvent, useEffect, useId, useMemo, useRef, useState } from 'react';
import { Library } from 'lucide-react';
import { FONT_LIBRARY, libraryFamily, type FontsourceListing, type LibraryFontRef } from '@catalogue/font-library';
import { installedFonts } from '@catalogue/fonts';
import { projectFontFamilies } from '@shared/fonts';
import { api, getState, toast, useStore } from '../store';
import { Modal, Segmented, Spinner } from '../components/ui';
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
  /** Fontsource's kind of face (`serif`, `display`, ...), which the category pills filter by. */
  category: string;
  detail: string;
}

const CATEGORY: Record<string, string> = { 'sans-serif': 'Sans-serif', serif: 'Serif', monospace: 'Monospace', display: 'Display', handwriting: 'Handwriting' };
const categoryLabel = (c: string) => CATEGORY[c] ?? c;
/** The kinds of face the list can be narrowed to, `all` first. */
const CATEGORY_FILTERS = ['all', 'serif', 'sans-serif', 'monospace', 'display', 'handwriting'] as const;
type CategoryFilter = (typeof CATEGORY_FILTERS)[number];
/** Fontsource families are listed this many at a time: Show more lists the next. */
const PAGE = 120;

const bundledRows: Row[] = FONT_LIBRARY.map((f) => ({ ref: { source: 'bundled', id: f.id }, name: f.name, category: f.category, detail: `${categoryLabel(f.category)} · ${f.description}` }));
/**
 * A Fontsource family the app ships is added offline from the app's own files when they lose nothing: they have every
 * script Fontsource lists for it, or they come from another package than its variable one (Noto Sans JP, shipped as
 * static Regular and Bold). Otherwise it comes from Fontsource with every script, and says the app has fewer.
 */
function fontsourceRow(f: FontsourceListing): Row {
  const shipped = libraryFamily(f.id);
  const offline = !!shipped && (!shipped.package.startsWith('@fontsource-variable/') || f.subsets.every((s) => shipped.subsets.includes(s)));
  const detail = `${categoryLabel(f.category)}${f.italic ? ' · with italics' : ''}${offline ? ' · included, works offline' : shipped ? ' · more scripts than the included copy' : ''}`;
  return { ref: { source: offline ? 'bundled' : 'fontsource', id: f.id }, name: f.family, category: f.category, detail };
}

/** Search text: case and runs of spaces ignored. */
const searchText = (s: string) => s.toLowerCase().replace(/\s+/g, ' ').trim();
/** Whether `part` is in `text` at the start of a word: `Sans-serif` is one word, so `serif` is not in it. */
function startsWord(text: string, part: string): boolean {
  for (let i = text.indexOf(part); i >= 0; i = text.indexOf(part, i + 1)) if (i === 0 || /[\s·,(]/.test(text[i - 1])) return true;
  return false;
}
/**
 * Whether a row is one a search (already `searchText`) finds: the family's name has it anywhere, or its details (kind,
 * description and notes) have it from the start of a word, or each of its words is in one or the other that way.
 */
function rowMatches(r: Row, q: string): boolean {
  if (!q) return true;
  const name = searchText(r.name);
  const detail = searchText(r.detail);
  // How a person may type the kind written `Sans-serif`.
  const query = q.replace(/\bsans serif\b/g, 'sans-serif');
  return name.includes(query) || startsWord(detail, query) || query.split(' ').every((t) => name.includes(t) || startsWord(detail, t));
}
const sameRef = (a: LibraryFontRef | undefined, b: LibraryFontRef | undefined) => !!a && !!b && a.source === b.source && a.id === b.id;

type Preview = { status: 'loading' } | { status: 'ready'; alias: string; sample: string } | { status: 'failed'; message: string };
let previewAliases = 0;

/**
 * Previews of families, each drawn in faces the editor makes from the files the main process sends: a family the app
 * ships draws offline; one from Fontsource is downloaded to preview it. Asked again with the author's own words, the
 * files their characters need join the family's faces. Every face is removed when the dialog closes, and one that
 * arrives after that is never added.
 */
function usePreviews() {
  const [previews, setPreviews] = useState<ReadonlyMap<string, Preview>>(new Map());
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
  const keyOf = (ref: LibraryFontRef) => `${ref.source}:${ref.id}`;
  const load = (ref: LibraryFontRef, text = '') => {
    const key = keyOf(ref);
    const ask = `${key}\n${text}`;
    if (asked.current.has(ask) || typeof document === 'undefined' || !document.fonts) return;
    asked.current.add(ask);
    let family = families.current.get(key);
    if (!family) families.current.set(key, (family = { alias: `__so-library-${++previewAliases}`, faces: new Map() }));
    const fam = family;
    const set = (p: Preview) => live.current && setPreviews((was) => new Map(was).set(key, p));
    // A family already drawn stays drawn while the files for the author's words arrive, and if they never do.
    const fail = (message: string) => {
      asked.current.delete(ask);
      if (!fam.faces.size) set({ status: 'failed', message });
    };
    if (!fam.faces.size) set({ status: 'loading' });
    void (async () => {
      const r = await api.project.fontLibraryPreview(ref, text || undefined).catch((e: Error) => ({ ok: false as const, message: e.message }));
      if (!live.current) return;
      if (!r.ok) return fail(r.message);
      try {
        const fresh = r.files.filter((f) => !fam.faces.has(f.file)).map((f) => [f.file, new FontFace(fam.alias, new Uint8Array(f.bytes), f.unicodeRange ? { unicodeRange: f.unicodeRange } : {})] as const);
        // Each file that draws is used, though another fails: those words are asked for again next time.
        const loaded = await Promise.allSettled(fresh.map(([, f]) => f.load()));
        if (!live.current) return;
        fresh.forEach(([file, f], i) => {
          if (loaded[i].status !== 'fulfilled' || fam.faces.has(file)) return;
          fam.faces.set(file, f);
          document.fonts.add(f);
        });
        if (loaded.some((l) => l.status === 'rejected')) asked.current.delete(ask);
        if (!fam.faces.size) return set({ status: 'failed', message: 'The preview could not be drawn.' });
        set({ status: 'ready', alias: fam.alias, sample: r.sample });
      } catch {
        fail('The preview could not be drawn.');
      }
    })();
  };
  return { preview: (ref: LibraryFontRef) => previews.get(keyOf(ref)), load };
}

/**
 * The font library (#1916): the open-licence families the app ships, and any variable family on Fontsource, each
 * previewed in itself and added to the project with its upright and italic files and its licence. Adding a family the
 * project already has fills in any of its files the project lacks. With `onAdded`, the family is handed back to be
 * used where the dialog was opened from. The dialog belongs to the project it was opened in: it closes if another opens.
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
  /** The author's own words to preview in, in place of each family's sample. */
  const [sampleText, setSampleText] = useState('');
  const [selected, setSelected] = useState<LibraryFontRef>(bundledRows[0].ref);
  const [shownCount, setShownCount] = useState(PAGE);
  const [listing, setListing] = useState<{ status: 'idle' | 'loading' } | { status: 'ready'; families: FontsourceListing[] } | { status: 'failed'; message: string }>({ status: 'idle' });
  /** The family being added, which stays what the dialog shows until its answer arrives. */
  const [adding, setAdding] = useState<Row | null>(null);
  const [error, setError] = useState<string | null>(null);
  const { preview, load } = usePreviews();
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
      .then((r) => mounted.current && setListing(r.ok ? { status: 'ready', families: r.families } : { status: 'failed', message: r.message }));
  };
  useEffect(() => {
    if (source === 'fontsource' && listing.status === 'idle') fetchListing();
  }, [source]); // eslint-disable-line react-hooks/exhaustive-deps

  const rows = useMemo(() => {
    const q = searchText(query);
    const all = source === 'bundled' ? bundledRows : listing.status === 'ready' ? listing.families.map(fontsourceRow) : [];
    // The family left out, under its own name or a theme font's that declares it ("Inter" for "Inter Variable").
    const out = exclude?.toLowerCase();
    const theme = out && state ? installedFonts(state) : [];
    const excluded = (name: string) => {
      const n = name.toLowerCase();
      return n === out || theme.some((f) => f.family.toLowerCase() === out && [f.name, f.family].some((x) => x.toLowerCase() === n));
    };
    return all.filter((r) => (category === 'all' || r.category === category) && rowMatches(r, q) && !(out && excluded(r.name)));
  }, [source, query, category, listing, exclude, state]);
  const shown = rows.slice(0, shownCount);
  const current = adding ?? shown.find((r) => sameRef(r.ref, selected)) ?? shown[0];
  useEffect(() => {
    if (current) load(current.ref);
  }, [current?.ref.source, current?.ref.id]); // eslint-disable-line react-hooks/exhaustive-deps
  // The files the author's own words need, once they stop typing.
  const words = sampleText.trim();
  useEffect(() => {
    if (!current || !words) return;
    const t = setTimeout(() => load(current.ref, words), 250);
    return () => clearTimeout(t);
  }, [current?.ref.source, current?.ref.id, words]); // eslint-disable-line react-hooks/exhaustive-deps

  // The project's own fonts and its theme's, by the family they declare and the name a person knows them by
  // ("Inter Variable", "Inter").
  const have = new Map<string, string>();
  if (state) {
    for (const f of installedFonts(state)) for (const n of [f.family, f.name]) have.set(n.toLowerCase(), f.family);
    for (const f of projectFontFamilies(state)) have.set(f.family.toLowerCase(), f.family);
  }
  /** The theme's own font of the family shown, which the site already serves: choosing it adds nothing. */
  // A family the project imports under this very name is its own, whatever the theme ships.
  const ownFamily = current && state ? projectFontFamilies(state).some((f) => f.family.toLowerCase() === current.name.toLowerCase()) : false;
  const themeFont = current && state && !ownFamily ? installedFonts(state).find((f) => [f.name, f.family].some((n) => n.toLowerCase() === current.name.toLowerCase())) : undefined;
  const inProject = current ? have.get(current.name.toLowerCase()) : undefined;
  const p = current ? preview(current.ref) : undefined;
  const busy = !!adding;

  const add = async () => {
    if (!current || busy || !openedIn) return;
    if (themeFont) {
      if (!onAdded) return;
      onAdded({ family: themeFont.family, stack: themeFont.stack });
      return onClose();
    }
    const row = current;
    setAdding(row);
    setError(null);
    const r = await api.project.addLibraryFont(row.ref, openedIn).catch((e: Error) => ({ ok: false, message: e.message }) as Awaited<ReturnType<typeof api.project.addLibraryFont>>);
    if (!mounted.current) return;
    setAdding(null);
    // An answer for a project since closed uses nothing (the dialog closes with it).
    if (getState().snapshot?.workspaceKey !== openedIn) return;
    if (!r.ok || !r.family || !r.stack) return setError(r.message ?? `${row.name} could not be added.`);
    if (r.note) toast(r.note, 'info');
    onAdded?.({ family: r.family, stack: r.stack });
    if (!onAdded) toast(inProject ? `${r.family} has all its files in your fonts.` : `Added ${r.family} to your fonts.`, 'info');
    onClose();
  };

  const addLabel = !current ? 'Add font' : themeFont ? (onAdded && purpose ? purpose : `${current.name} comes with your theme`) : onAdded && purpose ? (inProject ? purpose : `Add and ${purpose.charAt(0).toLowerCase()}${purpose.slice(1)}`) : inProject ? `Add any missing ${current.name} files` : `Add ${current.name}`;
  const listId = `${id}-list`;
  const list = useRef<HTMLUListElement>(null);
  const searchBox = useRef<HTMLInputElement>(null);
  /** The first row Show more listed, which takes focus once it is drawn. */
  const revealed = useRef<number | null>(null);
  useEffect(() => {
    if (revealed.current === null) return;
    list.current?.querySelectorAll<HTMLButtonElement>('.font-library-row')[revealed.current]?.focus();
    revealed.current = null;
  }, [shownCount]);
  const switchSource = (v: Source) => {
    setSource(v);
    setShownCount(PAGE);
    setError(null);
  };
  /** The row that is the list's one Tab stop: the one shown, else the first. */
  const at = Math.max(0, shown.findIndex((r) => sameRef(r.ref, current?.ref)));
  /**
   * Arrow keys, Home and End move the choice through the rows shown, from the list or from the search box; in the list
   * focus moves with it, from the search box the row is scrolled to and the typing goes on.
   */
  const step = (e: KeyboardEvent, focus: boolean) => {
    if (busy || !shown.length || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
    const to = e.key === 'ArrowDown' ? Math.min(at + 1, shown.length - 1) : e.key === 'ArrowUp' ? Math.max(at - 1, 0) : focus && e.key === 'Home' ? 0 : focus && e.key === 'End' ? shown.length - 1 : -1;
    if (to < 0) return;
    e.preventDefault();
    setSelected(shown[to].ref);
    setError(null);
    const row = list.current?.querySelectorAll<HTMLButtonElement>('.font-library-row')[to];
    if (focus) row?.focus();
    else row?.scrollIntoView?.({ block: 'nearest' });
  };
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
          <button className="btn btn-primary" data-testid="font-library-add" disabled={!current || busy || (!!themeFont && !onAdded)} onClick={() => void add()}>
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
            value={source}
            onChange={switchSource}
            label="Where fonts come from"
            options={[
              { value: 'bundled', label: 'Included', title: 'Families that come with SiteOrigin Builder and work offline', disabled: busy },
              { value: 'fontsource', label: 'All of Fontsource', title: 'Every variable open-license family on Fontsource, downloaded when added', disabled: busy }
            ]}
          />
          <input
            className="input sm grow"
            type="search"
            ref={searchBox}
            placeholder="Search fonts"
            aria-label="Search fonts"
            aria-controls={listId}
            value={query}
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
                if (!e.repeat && current && !busy && !(themeFont && !onAdded)) void add();
                return;
              }
              step(e, false);
            }}
          />
          <input className="input sm grow" type="text" placeholder="Type your own sample text" aria-label="Sample text" value={sampleText} maxLength={200} onChange={(e) => setSampleText(e.target.value)} />
        </div>
        <div className="font-library-categories" role="group" aria-label="Kind of font">
          {CATEGORY_FILTERS.map((c) => (
            <button
              key={c}
              type="button"
              className="font-library-category"
              aria-pressed={category === c}
              disabled={busy}
              onClick={() => {
                setCategory(c);
                setShownCount(PAGE);
                setError(null);
              }}
            >
              {c === 'all' ? 'All' : categoryLabel(c)}
            </button>
          ))}
        </div>
        {error && (
          <p className="font-library-error" role="alert">
            {error}
          </p>
        )}
        <div className="font-library-body">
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
            {source === 'fontsource' && listing.status === 'loading' && (
              <li className="muted font-library-state">
                <Spinner decorative /> Loading Fontsource’s families…
              </li>
            )}
            {source === 'fontsource' && listing.status === 'failed' && (
              <li className="font-library-state">
                <span>{listing.message}</span>{' '}
                <button className="link-btn" onClick={fetchListing}>
                  Try again
                </button>
              </li>
            )}
            {!shown.length && (source === 'bundled' || listing.status === 'ready') && (
              <li className="muted font-library-state">
                {query.trim() ? `No ${category === 'all' ? '' : `${categoryLabel(category).toLowerCase()} `}families match “${query.trim()}”.` : category === 'all' ? 'No families here.' : `No ${categoryLabel(category).toLowerCase()} families here.`}
                {/* The included families are a handful: the one searched for is most likely on Fontsource. */}
                {source === 'bundled' && query.trim() && (
                  <>
                    {' '}
                    <button className="link-btn" disabled={busy} onClick={() => (switchSource('fontsource'), setCategory('all'), searchBox.current?.focus())}>
                      Search all of Fontsource
                    </button>
                  </>
                )}
              </li>
            )}
            {shown.map((r, i) => (
              <li key={`${r.ref.source}:${r.ref.id}`}>
                <button type="button" className="font-library-row" aria-pressed={sameRef(current?.ref, r.ref)} data-font-library={r.ref.id} tabIndex={i === at ? 0 : -1} disabled={busy} onClick={() => (setSelected(r.ref), setError(null))}>
                  <span className="font-library-name">
                    {r.name}
                    {have.has(r.name.toLowerCase()) && <span className="badge">In your fonts</span>}
                  </span>
                  <span className="font-library-detail">{r.detail}</span>
                </button>
              </li>
            ))}
            {rows.length > shown.length && (
              <li className="font-library-state">
                <button
                  className="link-btn"
                  disabled={busy}
                  onClick={() => {
                    // The first row listed is chosen and focused, so the list's Tab stop is where the reading goes on.
                    revealed.current = shown.length;
                    setSelected(rows[shown.length].ref);
                    setError(null);
                    setShownCount(shown.length + PAGE);
                  }}
                >
                  Show {Math.min(PAGE, rows.length - shown.length)} more of {rows.length - shown.length}
                </button>
              </li>
            )}
          </ul>
          <div className="font-library-preview" aria-live="polite">
            {current && (
              <>
                <h3>{current.name}</h3>
                <p className="muted">{current.detail}</p>
                {p?.status === 'ready' ? (
                  <p className="font-library-sample" data-font-library-sample={current.ref.id} dir="auto" style={{ fontFamily: p.alias }}>
                    {sampleText.trim() ? sampleText : p.sample}
                  </p>
                ) : p?.status === 'failed' ? (
                  <p className="muted">
                    {p.message}{' '}
                    <button className="link-btn" onClick={() => load(current.ref)}>
                      Try again
                    </button>
                  </p>
                ) : (
                  <p className="muted">
                    <Spinner decorative /> Loading preview…
                  </p>
                )}
                <p className="muted font-library-note">
                  {themeFont
                    ? 'Comes with your site’s theme, so your site already serves it: choosing it adds no files.'
                    : current.ref.source === 'bundled'
                    ? 'Comes with SiteOrigin Builder. Adding it copies its files and license into your project, so your site serves them itself.'
                    : 'Downloaded from Fontsource with its license when you add it. Your site then serves the files itself, with no requests to other sites.'}
                </p>
              </>
            )}
          </div>
        </div>
      </div>
    </Modal>
  );
}
