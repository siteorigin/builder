import { useEffect, useRef, useState } from 'react';
import { CircleAlert, ExternalLink, ImageOff, Images, Search, WifiOff } from 'lucide-react';
import type { UrlImage } from '@shared/api';
import { newId } from '@shared/ids';
import {
  STOCK_QUERY_MAX,
  stockLicenseName,
  stockLicenseNote,
  type StockOrientation,
  type StockPhoto,
  type StockSearchResult
} from '@shared/stock-photos';
import { api } from '../store';
import { Facts, Modal, Spinner } from '../components/ui';
import { plural } from '../lib/storage';
import './StockPhotoDialog.css';

const SHAPES: ReadonlyArray<{ value: StockOrientation; label: string }> = [
  { value: 'any', label: 'Any shape' },
  { value: 'wide', label: 'Wide' },
  { value: 'tall', label: 'Tall' },
  { value: 'square', label: 'Square' }
];

/** Thumbnails kept for a search seen again: three pages' worth. */
const THUMB_CACHE_MAX = 60;

/** What a failed call says, without Electron's wrapping, which says nothing to the author. */
const callFailed = (e: unknown) =>
  (e instanceof Error ? e.message : String(e)).replace(/^Error invoking remote method '[^']*': (?:\w*Error: )?/, '');

/** A photo's name for a person: its title, else what it is. */
const photoName = (p: StockPhoto) => p.title || `Photo from ${p.sourceName}`;

/** The search as it was sent, which Load more and Try again send again. */
interface Sent {
  q: string;
  orientation: StockOrientation;
}

/**
 * Search royalty-free photos on Openverse and add one (#5205), from Assets or an image field. The main process searches
 * and downloads; the photo chosen goes on to the ordinary import (`onDownloaded`, given its file and a `release` to call
 * once the import is done with it), which keeps it in the project, credit and all. Closing the dialog calls off what it
 * is waiting for; when Openverse can't be reached it says so here, and nothing else in the editor waits on it.
 */
export function StockPhotoDialog({
  onClose,
  onDownloaded,
  addLabel = 'Add to Assets'
}: {
  onClose: () => void;
  onDownloaded: (path: string, release: () => void) => void;
  /** The add button's words: what is done with the photo (“Use photo” in an image field). */ addLabel?: string;
}) {
  const [text, setText] = useState('');
  const [shape, setShape] = useState<StockOrientation>('any');
  const [sent, setSent] = useState<Sent | null>(null);
  const [photos, setPhotos] = useState<StockPhoto[]>([]);
  const [paging, setPaging] = useState({ page: 0, pages: 0, total: 0 });
  const [searching, setSearching] = useState<'new' | 'more' | null>(null);
  // What failed, and which page Try again asks for again.
  const [failure, setFailure] = useState<{ message: string; offline: boolean; page: number } | null>(null);
  const [thumbs, setThumbs] = useState<Record<string, string | null>>({});
  const [chosen, setChosen] = useState<string | null>(null);
  const [downloading, setDownloading] = useState(false);
  const [problem, setProblem] = useState('');
  // What the live region says: each search's outcome, once.
  const [said, setSaid] = useState('');
  const field = useRef<HTMLInputElement>(null);
  /** Each new search's number: an answer to an earlier one is dropped. */
  const generation = useRef(0);
  /** The download this dialog is waiting for: released if it closes first. */
  const batch = useRef<string | null>(null);
  /** The thumbnails this dialog has had, by photo: a search seen again shows them without asking Openverse again. */
  const thumbCache = useRef(new Map<string, string>());
  const release = (id: string) => void api.project.releasePastedImages(id).catch(() => undefined);
  /** Closing: what is on its way is called off now, so a download that finishes as the dialog goes is never handed on. */
  const close = () => {
    generation.current++;
    if (batch.current) release(batch.current);
    batch.current = null;
    onClose();
  };
  useEffect(
    () => () => {
      generation.current++;
      void api.project.cancelStockPhotos().catch(() => undefined);
      if (batch.current) release(batch.current);
      batch.current = null;
    },
    []
  );

  /** The thumbnails of `found`, a few at a time as the main process fetches them, while this search is the latest. */
  const loadThumbs = (found: StockPhoto[], gen: number) => {
    // Read now: a thumbnail arriving before the state is next drawn may push one of these out of the cache.
    const had = Object.fromEntries(found.filter((p) => thumbCache.current.has(p.id)).map((p) => [p.id, thumbCache.current.get(p.id)!]));
    if (Object.keys(had).length) setThumbs((all) => ({ ...all, ...had }));
    for (const p of found)
      if (!(p.id in had))
        void api.project
          .stockPhotoThumbnail(p.id)
          .catch(() => null)
          .then((url) => {
            if (url) {
              thumbCache.current.set(p.id, url);
              // The last few pages' worth: enough for a search seen again, never every search's.
              while (thumbCache.current.size > THUMB_CACHE_MAX) thumbCache.current.delete(thumbCache.current.keys().next().value!);
            }
            if (gen === generation.current) setThumbs((all) => ({ ...all, [p.id]: url }));
          });
  };

  const search = async (query: Sent, page: number) => {
    if (searching === 'new' && page > 1) return;
    const gen = page === 1 ? ++generation.current : generation.current;
    if (page === 1) {
      // What the last search still had coming is called off: its thumbnails are no longer shown.
      void api.project.cancelStockPhotos().catch(() => undefined);
      setSent(query);
      setPhotos([]);
      setThumbs({});
      setChosen(null);
      setProblem('');
      setPaging({ page: 0, pages: 0, total: 0 });
    }
    setFailure(null);
    setSearching(page === 1 ? 'new' : 'more');
    setSaid(page === 1 ? 'Searching.' : 'Loading more photos.');
    let r: StockSearchResult;
    try {
      r = await api.project.searchStockPhotos({ q: query.q, orientation: query.orientation, page });
    } catch (e) {
      r = { ok: false, message: `The search couldn’t run: ${callFailed(e)}` };
    }
    if (gen !== generation.current) return;
    setSearching(null);
    if (!r.ok) {
      // A search called off by a newer one says nothing.
      if (r.message === 'Canceled.') return;
      setFailure({ message: r.message, offline: !!r.offline, page });
      setSaid(r.message);
      return;
    }
    const known = new Set(page === 1 ? [] : photos.map((p) => p.id));
    const fresh = r.photos.filter((p) => !known.has(p.id));
    setPhotos((all) => (page === 1 ? fresh : [...all, ...fresh]));
    setPaging({ page: r.page, pages: r.pages, total: r.total });
    // The first photo there is to add is chosen, on whichever page it came.
    if (fresh.length) setChosen((was) => (page === 1 || !was ? fresh[0].id : was));
    loadThumbs(fresh, gen);
    setSaid(
      page === 1
        ? fresh.length
          ? `${plural(r.total, 'photo', 'photos')} found.`
          : 'No photos found.'
        : `${plural(fresh.length, 'more photo', 'more photos')} shown.`
    );
  };

  const submit = () => {
    const q = text.replace(/\s+/g, ' ').trim();
    if (!q || downloading) return;
    void search({ q, orientation: shape }, 1);
  };

  const photo = photos.find((p) => p.id === chosen) ?? null;

  const add = async (target = photo) => {
    if (!target || downloading) return;
    const id = newId('download');
    batch.current = id;
    setDownloading(true);
    setProblem('');
    setSaid(`Downloading ${photoName(target)}.`);
    // The button pressed is about to be disabled: the focus waits in the search, where Escape still reaches the dialog.
    if ((document.activeElement as HTMLElement | null)?.matches('.modal-foot .btn-primary, body')) field.current?.focus();
    let got: UrlImage | null = null;
    let why = 'Another import is still running. Try again once it’s done.';
    try {
      got = await api.project.downloadStockPhoto(id, target.id);
    } catch (e) {
      why = `The photo couldn’t be downloaded: ${callFailed(e)}`;
    }
    // Closed or stopped meanwhile: the download was called off, and nothing is imported.
    if (batch.current !== id) return;
    batch.current = null;
    if (got && 'path' in got) return onDownloaded(got.path, () => release(id));
    release(id);
    setDownloading(false);
    const message = got ? got.problem : why;
    setProblem(message);
    setSaid(`The photo couldn’t be added. ${message}`);
  };

  /** Call the download off and stay on the photo. */
  const stop = () => {
    if (batch.current) release(batch.current);
    batch.current = null;
    setDownloading(false);
    setSaid('Download stopped.');
  };

  const more = paging.page > 0 && paging.page < paging.pages;
  const moreButton = more && (
    <button
      type="button"
      className="btn btn-sm stock-more"
      onClick={() => sent && void search(sent, paging.page + 1)}
      disabled={!!searching || downloading}
    >
      {searching === 'more' ? 'Loading…' : 'Show more photos'}
    </button>
  );
  const empty = !!sent && searching !== 'new' && !failure && photos.length === 0;

  return (
    <Modal
      title="Stock photos"
      // Wrapped rather than cut short: Openverse asks that the app say it doesn't endorse it.
      subtitle={
        <span className="stock-subtitle">Royalty-free photos from Openverse. Openverse doesn’t endorse or certify SiteOrigin Builder.</span>
      }
      icon={<Images />}
      wide
      onClose={close}
      // A photo on its way in ends only by Stop, Cancel, Escape or the close button.
      dismissOnBackdrop={!downloading && !sent}
      footer={
        <>
          {downloading ? (
            <span className="stock-foot stock-busy">
              <Spinner decorative />
              Downloading the photo…
            </span>
          ) : (
            <span className="stock-foot">
              {photo ? 'Free to use on any site. The photo is copied into this project, with its credit.' : ''}
            </span>
          )}
          {downloading ? (
            <button className="btn" onClick={stop}>
              Stop
            </button>
          ) : (
            <button className="btn" onClick={close}>
              Cancel
            </button>
          )}
          <button className="btn btn-primary" onClick={() => void add()} disabled={!photo || downloading} data-testid="stock-add">
            {addLabel}
          </button>
        </>
      }
    >
      <div className="stock">
        <form
          className="stock-search"
          role="search"
          onSubmit={(e) => {
            e.preventDefault();
            submit();
          }}
        >
          <input
            ref={field}
            type="search"
            className="input grow"
            aria-label="Search stock photos"
            placeholder="Search photos, such as coffee shop or mountain lake"
            maxLength={STOCK_QUERY_MAX}
            autoFocus
            value={text}
            onChange={(e) => setText(e.target.value)}
          />
          <select
            className="select stock-shape"
            aria-label="Shape"
            value={shape}
            // Changing it searches again, which waits until the photo on its way in has arrived or stopped.
            disabled={downloading}
            onChange={(e) => {
              const next = e.target.value as StockOrientation;
              setShape(next);
              // A shape changed after a search narrows that search at once.
              if (sent && !downloading) void search({ q: sent.q, orientation: next }, 1);
            }}
          >
            {SHAPES.map((s) => (
              <option key={s.value} value={s.value}>
                {s.label}
              </option>
            ))}
          </select>
          <button type="submit" className="btn" disabled={!text.trim() || downloading}>
            <Search aria-hidden="true" /> Search
          </button>
        </form>

        {failure ? (
          <div className="stock-note stock-failed" data-testid="stock-failure">
            {failure.offline ? <WifiOff aria-hidden="true" /> : <CircleAlert aria-hidden="true" />}
            <div>
              <p>{failure.message}</p>
              {failure.offline && <p className="faint">Images already in Assets keep working as usual.</p>}
              {sent && (
                <button type="button" className="btn btn-sm" onClick={() => void search(sent, failure.page)} disabled={downloading}>
                  Try again
                </button>
              )}
            </div>
          </div>
        ) : null}

        {!sent && !failure && (
          <p className="stock-note faint stock-intro">
            Search by what the photo should show. Every photo here is in the public domain (CC0 or the Public Domain Mark), so it can go on
            any site without asking or giving credit.
          </p>
        )}
        {searching === 'new' && (
          <p className="stock-note faint stock-searching">
            <Spinner decorative /> Searching Openverse…
          </p>
        )}
        {empty && sent && !more && (
          <p className="stock-note faint" data-testid="stock-empty">
            No public-domain photos match “{sent.q}”{sent.orientation !== 'any' ? ` in that shape` : ''}. Try other words
            {sent.orientation !== 'any' ? ', or any shape' : ''}.
          </p>
        )}
        {/* Every photo of the pages shown so far was one this search can't offer: there may be more after them. */}
        {empty && sent && more && (
          <div className="stock-note faint" data-testid="stock-empty">
            <p>None of the photos found so far can be added here.</p>
            {moreButton}
          </div>
        )}

        {photos.length > 0 && (
          <div className="stock-body">
            <div className="stock-results">
              <ul className="stock-grid" aria-label="Photos found">
                {photos.map((p) => {
                  const thumb = thumbs[p.id];
                  return (
                    <li key={p.id}>
                      <button
                        type="button"
                        className={`stock-tile${p.id === chosen ? ' chosen' : ''}`}
                        aria-pressed={p.id === chosen}
                        aria-label={p.creator ? `${photoName(p)}, by ${p.creator}` : photoName(p)}
                        onClick={() => {
                          setChosen(p.id);
                          setProblem('');
                        }}
                        onDoubleClick={() => void add(p)}
                        disabled={downloading && p.id !== chosen}
                      >
                        {thumb ? (
                          <img src={thumb} alt="" draggable={false} />
                        ) : thumb === null ? (
                          <ImageOff aria-hidden="true" />
                        ) : (
                          <span className="stock-tile-wait" aria-hidden="true" />
                        )}
                      </button>
                    </li>
                  );
                })}
              </ul>
              {moreButton}
            </div>
            {photo && (
              <aside className="stock-detail" aria-label="Chosen photo" data-testid="stock-detail">
                <div className="stock-preview">
                  {thumbs[photo.id] ? <img src={thumbs[photo.id]!} alt="" /> : <ImageOff aria-hidden="true" />}
                </div>
                <h4>{photoName(photo)}</h4>
                <p className="stock-credit" data-testid="stock-credit">
                  {photo.creator ? (
                    <>
                      Photo by{' '}
                      {photo.creatorUrl ? (
                        <button type="button" className="link-btn" onClick={() => void api.app.openExternal(photo.creatorUrl!)}>
                          {photo.creator}
                        </button>
                      ) : (
                        photo.creator
                      )}{' '}
                      on{' '}
                    </>
                  ) : (
                    'Photo from '
                  )}
                  <button type="button" className="link-btn" onClick={() => void api.app.openExternal(photo.landingUrl)}>
                    {photo.sourceName} <ExternalLink size={11} aria-hidden="true" />
                  </button>
                </p>
                <p className="stock-license" data-testid="stock-license">
                  <button type="button" className="link-btn" onClick={() => void api.app.openExternal(photo.licenseUrl)}>
                    {stockLicenseName(photo.license, photo.licenseVersion)}
                  </button>
                  <span className="faint">, {stockLicenseNote(photo.license).toLowerCase()}</span>
                </p>
                {photo.width && photo.height && (
                  <Facts className="stock-facts">
                    {`${photo.width} × ${photo.height}`}
                    {photo.width > photo.height ? 'Wide' : photo.width < photo.height ? 'Tall' : 'Square'}
                  </Facts>
                )}
                {problem && (
                  <p className="field-error stock-problem" data-testid="stock-problem">
                    {problem}
                  </p>
                )}
              </aside>
            )}
          </div>
        )}
        <span className="sr-only" role="status" aria-atomic="true">
          {said}
        </span>
      </div>
    </Modal>
  );
}
