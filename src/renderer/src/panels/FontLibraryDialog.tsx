import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { Library } from 'lucide-react';
import { FONT_LIBRARY, type FontsourceListing, type LibraryFontRef } from '@catalogue/font-library';
import { projectFontFamilies, projectFontStack } from '@shared/fonts';
import { api, getState, toast, useStore } from '../store';
import { Modal, Segmented, Spinner } from '../components/ui';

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
  detail: string;
}

const CATEGORY: Record<string, string> = { 'sans-serif': 'Sans-serif', serif: 'Serif', monospace: 'Monospace', display: 'Display', handwriting: 'Handwriting' };
const categoryLabel = (c: string) => CATEGORY[c] ?? c;
/** At most this many Fontsource families are listed at once: a search narrows the rest. */
const SHOWN = 120;

const bundledRows: Row[] = FONT_LIBRARY.map((f) => ({ ref: { source: 'bundled', id: f.id }, name: f.name, detail: `${categoryLabel(f.category)} · ${f.description}` }));
const fontsourceRow = (f: FontsourceListing): Row => ({ ref: { source: 'fontsource', id: f.id }, name: f.family, detail: `${categoryLabel(f.category)}${f.italic ? ' · with italics' : ''}` });

/** Search text: case and runs of spaces ignored. */
const searchText = (s: string) => s.toLowerCase().replace(/\s+/g, ' ').trim();

/** The faces the dialog drew previews with, by family, removed again when it closes. */
type Preview = { status: 'loading' } | { status: 'ready'; alias: string; sample: string } | { status: 'failed'; message: string };
let previewAliases = 0;

/**
 * A preview of one family, drawn in a face the editor loads from the file the main process sends: a family the app
 * ships draws offline; one from Fontsource is downloaded to preview it. Faces are dropped when the dialog closes.
 */
function usePreviews() {
  const [previews, setPreviews] = useState<ReadonlyMap<string, Preview>>(new Map());
  const faces = useRef(new Map<string, FontFace>());
  const asked = useRef(new Set<string>());
  useEffect(
    () => () => {
      for (const f of faces.current.values()) document.fonts.delete(f);
      faces.current.clear();
    },
    []
  );
  const keyOf = (ref: LibraryFontRef) => `${ref.source}:${ref.id}`;
  const load = (ref: LibraryFontRef) => {
    const key = keyOf(ref);
    if (asked.current.has(key) || typeof document === 'undefined' || !document.fonts) return;
    asked.current.add(key);
    const set = (p: Preview) => setPreviews((was) => new Map(was).set(key, p));
    set({ status: 'loading' });
    void (async () => {
      const r = await api.project.fontLibraryPreview(ref).catch((e: Error) => ({ ok: false as const, message: e.message }));
      if (!r.ok) {
        asked.current.delete(key);
        return set({ status: 'failed', message: r.message });
      }
      try {
        const alias = `__so-library-${++previewAliases}`;
        const face = new FontFace(alias, new Uint8Array(r.bytes));
        await face.load();
        document.fonts.add(face);
        faces.current.set(key, face);
        set({ status: 'ready', alias, sample: r.sample });
      } catch {
        asked.current.delete(key);
        set({ status: 'failed', message: 'The preview could not be drawn.' });
      }
    })();
  };
  return { preview: (ref: LibraryFontRef) => previews.get(keyOf(ref)), load };
}

/**
 * The font library (#1916): the open-licence families the app ships, and any variable family on Fontsource, each
 * previewed in itself and added to the project with its upright and italic files and its licence. With `onAdded`, the
 * family added (or already in the project) is handed back to be used where the dialog was opened from.
 */
export function FontLibraryDialog({ onClose, onAdded, purpose }: { onClose: () => void; onAdded?: (font: AddedLibraryFont) => void; /** What choosing a family does, for the Add button ("Use for Heading font"). */ purpose?: string }) {
  const state = useStore((s) => s.snapshot?.state);
  const [source, setSource] = useState<Source>('bundled');
  const [query, setQuery] = useState('');
  const [selected, setSelected] = useState<LibraryFontRef>(bundledRows[0].ref);
  const [listing, setListing] = useState<{ status: 'idle' | 'loading' } | { status: 'ready'; families: FontsourceListing[] } | { status: 'failed'; message: string }>({ status: 'idle' });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { preview, load } = usePreviews();
  const mounted = useRef(true);
  useEffect(
    () => () => {
      mounted.current = false;
    },
    []
  );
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
    return q ? all.filter((r) => searchText(`${r.name} ${r.detail}`).includes(q)) : all;
  }, [source, query, listing]);
  const shown = rows.slice(0, SHOWN);
  const current = shown.find((r) => r.ref.source === selected.source && r.ref.id === selected.id) ?? shown[0];
  useEffect(() => {
    if (current) load(current.ref);
  }, [current?.ref.source, current?.ref.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const have = new Map((state ? projectFontFamilies(state) : []).map((f) => [f.family.toLowerCase(), f.family]));
  const inProject = current ? have.get(current.name.toLowerCase()) : undefined;
  const p = current ? preview(current.ref) : undefined;

  const add = async () => {
    if (!current || busy) return;
    const key = getState().snapshot?.workspaceKey;
    if (!key) return;
    setBusy(true);
    setError(null);
    const r = await api.project.addLibraryFont(current.ref, key).catch((e: Error) => ({ ok: false, message: e.message }) as Awaited<ReturnType<typeof api.project.addLibraryFont>>);
    // An answer for a project since closed, or for a dialog since gone, uses nothing.
    if (!mounted.current || getState().snapshot?.workspaceKey !== key) return;
    setBusy(false);
    if (!r.ok || !r.family || !r.stack) return setError(r.message ?? `${current.name} could not be added.`);
    if (r.note) toast(r.note, 'info');
    onAdded?.({ family: r.family, stack: r.stack });
    if (!onAdded) toast(`Added ${r.family} to your fonts.`, 'info');
    onClose();
  };

  const addLabel = !current ? 'Add font' : inProject ? (onAdded ? (purpose ?? `Use ${inProject}`) : 'In your fonts') : onAdded && purpose ? `Add and ${purpose.charAt(0).toLowerCase()}${purpose.slice(1)}` : `Add ${current.name}`;
  const listId = `${id}-list`;
  return (
    <Modal
      title="Font library"
      icon={<Library aria-hidden="true" />}
      onClose={onClose}
      busy={busy}
      wide
      footer={
        <>
          {error && (
            <p className="page-dialog-status" role="alert">
              {error}
            </p>
          )}
          <button className="btn" onClick={onClose} disabled={busy}>
            Cancel
          </button>
          <button
            className="btn btn-primary"
            data-testid="font-library-add"
            disabled={!current || busy || (!!inProject && !onAdded)}
            onClick={() => (inProject && onAdded ? (onAdded({ family: inProject, stack: state ? projectFontStack(state, inProject) : inProject }), onClose()) : void add())}
          >
            {busy ? (
              <>
                <Spinner decorative /> {current?.ref.source === 'fontsource' ? 'Downloading…' : 'Adding…'}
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
            onChange={(v) => {
              setSource(v);
              setError(null);
            }}
            label="Where fonts come from"
            options={[
              { value: 'bundled', label: 'Included', title: 'Families that come with SiteOrigin Builder and work offline' },
              { value: 'fontsource', label: 'All of Fontsource', title: 'Every variable open-licence family on Fontsource, downloaded when added' }
            ]}
          />
          <input className="input sm grow" type="search" placeholder="Search fonts" aria-label="Search fonts" aria-controls={listId} value={query} onChange={(e) => setQuery(e.target.value)} />
        </div>
        <div className="font-library-body">
          <ul className="font-library-list" id={listId} aria-label="Font families">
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
            {!shown.length && (source === 'bundled' || listing.status === 'ready') && <li className="muted font-library-state">No families match “{query.trim()}”.</li>}
            {shown.map((r) => {
              const on = current?.ref.id === r.ref.id && current.ref.source === r.ref.source;
              return (
                <li key={`${r.ref.source}:${r.ref.id}`}>
                  <button type="button" className="font-library-row" aria-pressed={on} data-font-library={r.ref.id} onClick={() => setSelected(r.ref)}>
                    <span className="font-library-name">
                      {r.name}
                      {have.has(r.name.toLowerCase()) && <span className="badge">In your fonts</span>}
                    </span>
                    <span className="font-library-detail">{r.detail}</span>
                  </button>
                </li>
              );
            })}
            {rows.length > SHOWN && <li className="muted font-library-state">{rows.length - SHOWN} more: search to narrow the list.</li>}
          </ul>
          <div className="font-library-preview" aria-live="polite">
            {current && (
              <>
                <h3>{current.name}</h3>
                <p className="muted">{current.detail}</p>
                {p?.status === 'ready' ? (
                  <p className="font-library-sample" data-font-library-sample={current.ref.id} style={{ fontFamily: p.alias }}>
                    {p.sample}
                  </p>
                ) : p?.status === 'failed' ? (
                  <p className="muted">{p.message}</p>
                ) : (
                  <p className="muted">
                    <Spinner decorative /> Loading preview…
                  </p>
                )}
                <p className="muted font-library-note">
                  {current.ref.source === 'bundled'
                    ? 'Comes with SiteOrigin Builder. Adding it copies its files and licence into your project, so your site serves them itself.'
                    : 'Downloaded from Fontsource with its licence when you add it. Your site then serves the files itself, with no requests to other sites.'}
                </p>
              </>
            )}
          </div>
        </div>
      </div>
    </Modal>
  );
}
