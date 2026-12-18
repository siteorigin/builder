import './ShopifyBindingField.css';
import { createContext, useContext, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { Check, ChevronDown, Search, TriangleAlert } from 'lucide-react';
import type { ShopifyCatalogueItem, ShopifyCatalogueResult } from '@shared/api';
import { isShopifyConnection, shopifyBindingProblem, type ShopifyBinding } from '@shared/shopify/connection';
import { formatMoney } from '@shared/shopify/money';
import type { CatalogueKind } from '@shared/storefront/routes';
import type { ProjectState, ShopifyBindingProp } from '@shared/types';
import { StoreThumb } from '../components/StoreThumb';
import { Facts, Spinner, useLockedFields } from '../components/ui';
import { Tooltip } from '../components/Tooltip';
import { contentMode } from '../lib/content-mode';
import { knownItem, readAgain, rememberItems, useStoreAnswered, useStoreItems } from '../lib/shopify-items';
import { openSiteSettings, SITE_SETTINGS_CONTENT_MODE, siteSettingsGroupShown } from '../lib/site-settings';
import { api, getState, useStore, type PendingEdit } from '../store';

type Item = ShopifyCatalogueItem;

/** How long typing rests before the store is asked, in milliseconds. */
const TYPING_REST = 300;

let asked = 0;

/**
 * Where each product (or collection) a list chooses sits in it (#6870), for the picker in one of its rows: by store ID,
 * the places (from 0) it is chosen at, and the place of the row the picker is in. A Product grid's list provides it, so
 * its picker says which results the grid already shows and where.
 */
export interface ShopifyPlaces {
  at: ReadonlyMap<string, readonly number[]>;
  self: number;
}
export const ShopifyPlacesContext = createContext<ShopifyPlaces | null>(null);

/** A product's price as the store gives it, its lowest, in the editor's words: none for a collection or a free one. */
export const itemPrice = (x: Pick<Item, 'price'> | null | undefined): string => {
  try {
    return x?.price ? formatMoney(x.price, 'en') : '';
  } catch {
    return '';
  }
};

/** "position 2", "positions 2 and 5": where else a list shows one, counted from 1. */
const placesWords = (places: readonly number[]) =>
  places.length === 1
    ? `position ${places[0] + 1}`
    : `positions ${places
        .slice(0, -1)
        .map((p) => p + 1)
        .join(', ')} and ${places[places.length - 1] + 1}`;

/** A choice and a Clear are each an undo step of their own, however soon after the other, unlike typing. */
const OWN_STEP: PendingEdit = { operations: [], separate: true };

/** Where Site settings' Shopify store lands to connect one: the chosen way to start (Demo store at first), its tab stop. */
const CONNECT_CONTROL = '.shopify-connect [role="radio"][aria-checked="true"]';

/**
 * What a Shopify product or collection field, or a list of them, says while the site has no store (#4225): where one is
 * connected, and a way straight there while this editor can open it. A live session's guest never can (the store is kept
 * on the host's computer), Content mode keeps Site settings shut (and says why, as Site settings itself would), and a
 * read-only project can't connect one, so those are told where alone. `id` names the words, which describe the control
 * they are for; `before` comes ahead of them.
 */
export function ConnectStoreNote({ id, then, before }: { id?: string; then: string; before?: string }) {
  const guest = useStore((s) => s.remote.phase === 'admitted');
  const locked = useStore((s) => contentMode(s.snapshot));
  const opens = useStore((s) => !s.snapshot?.readOnly && siteSettingsGroupShown('commerce', s));
  return (
    <p className="field-hint insp-note">
      <span id={id}>
        {before}
        {guest
          ? `Ask the host to connect a Shopify store to the site and ${then}.`
          : `Connect a Shopify store to the site in Site settings > Shopify store, then ${then}.`}
        {!guest && locked && ` ${SITE_SETTINGS_CONTENT_MODE}`}
      </span>
      {opens && (
        <>
          {' '}
          <button
            type="button"
            className="link-btn shopify-connect-open"
            onClick={() => void openSiteSettings(null, { section: 'site-shopify', control: CONNECT_CONTROL })}
          >
            Open Shopify store settings
          </button>
        </>
      )}
    </p>
  );
}

/**
 * The control for one Shopify product or collection (#3220): what is chosen, by its picture and title once the store has
 * given them (#6870) and its handle, which tells it from another of the same name, and a list of the store's own to
 * choose from, searched by title, each with its picture, price and handle. The list is read by the main process with the
 * project's own connection, and pictures come only from Shopify's CDN (shopify-catalogue.ts). In a list of chosen
 * products (ShopifyPlacesContext) each result already chosen in another row says where, and the one this row shows is
 * marked as chosen. A choice of another store is kept and shown as one to make again. With no store connected there is nothing to choose
 * from, and it says where one is connected, with a way there (#4225); what is chosen can still be cleared. `everywhere`: in a component's design, which never starts
 * with one store's product, it only says where it is chosen. In the Product template (`template`), a product left empty
 * is each product page's own, and it says that instead (#3533).
 */
export function ShopifyBindingField({
  schema,
  value,
  onChange,
  state,
  label,
  id,
  describedBy,
  invalid,
  everywhere,
  template
}: {
  schema: ShopifyBindingProp;
  value: unknown;
  onChange: (v: unknown, edit?: PendingEdit) => unknown;
  state: ProjectState;
  label: string;
  id?: string;
  describedBy?: string;
  invalid?: boolean;
  everywhere?: boolean;
  template?: CatalogueKind | null;
}) {
  const kind = schema.bindingKind;
  const panelId = useId();
  const locked = useLockedFields();
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const field = useRef<HTMLDivElement>(null);
  const connection = isShopifyConnection(state.site.shopify) ? state.site.shopify : null;
  const opening = useStore((s) => s.snapshot?.workspaceKey ?? null);
  const bound = shopifyBindingProblem(value) === null && (value as ShopifyBinding).kind === kind ? (value as ShopifyBinding) : null;
  const damaged = !bound && value !== null && value !== undefined;
  const elsewhere = !!bound && bound.connectionId !== connection?.connectionId;
  // What the store last said of it: its item, null once it has said it has none now, undefined while not known. One
  // not known yet is read (a list reads all its rows' at once, so this asks for nothing there); a live session's guest
  // never reads the host's store.
  const guest = useStore((s) => s.remote.phase === 'admitted');
  useStoreItems({ opening, connectionId: guest ? null : (connection?.connectionId ?? null) }, kind, bound && !elsewhere ? [bound.id] : []);
  const item = bound && !elsewhere && connection ? knownItem(connection.connectionId, kind, bound.id) : undefined;
  // In a list of chosen products the row's head, right above, shows its picture: the button names it, at full width.
  const inList = !!useContext(ShopifyPlacesContext);
  const title = item?.title;
  // The store's own handle once it has given it (a merchant can change one); the saved one until then.
  const handle = item?.handle ?? bound?.handle;
  const shown = bound ? title || handle : damaged ? `Not a ${kind}` : `Choose a ${kind}`;
  const close = () => {
    setOpen(false);
    requestAnimationFrame(() => (trigger.current?.disabled ? field : trigger).current?.focus());
  };
  // In the Product template, a product left empty is each product page's own; one chosen there shows on all of them.
  if (everywhere && template === 'product' && kind === 'product' && !damaged)
    return (
      <p className="field-hint insp-note">
        {elsewhere
          ? 'This product is from another store, so no product’s page shows it.'
          : bound
            ? `Shows ${shown} on every product’s page, in place of the page’s own product.`
            : 'Shows the product of the page: each product’s page shows its own.'}
      </p>
    );
  if (everywhere) return <p className="field-hint insp-note">{`Each placement chooses its own ${kind} in the Inspector.`}</p>;
  const note = !connection
    ? null
    : elsewhere
      ? `This ${kind} is from another store. Choose it again from ${connection.shopDomain}.`
      : damaged
        ? `What is saved here cannot be used. Choose a ${kind} again.`
        : null;
  // Chosen, but the store has said it has no such product (or collection) now: the page leaves it out.
  const gone = !!bound && !elsewhere && item === null;
  return (
    <div className="shopify-binding" ref={field} tabIndex={-1} role="group" aria-label={label}>
      <div className="shopify-binding-row">
        <button
          ref={trigger}
          type="button"
          className="input shopify-binding-btn"
          id={id}
          // Named by the field and what it shows, as the page picker's button is (link-editor.tsx): what is seen on it is
          // what a voice command can say.
          aria-label={`${label}: ${shown}${bound && title ? `, ${handle}` : ''}`}
          aria-describedby={[describedBy, note || gone || !connection ? `${panelId}-note` : ''].filter(Boolean).join(' ') || undefined}
          aria-invalid={invalid || elsewhere || damaged || undefined}
          aria-expanded={open && !!connection}
          aria-controls={open && connection ? panelId : undefined}
          // With no store it stays focusable, described by where to connect one, so Open in inspector lands on it rather
          // than on Clear beside it (#4225).
          aria-disabled={!connection && !locked ? true : undefined}
          disabled={locked}
          onClick={() => connection && setOpen(!open)}
        >
          {/* Not for one of another store, whose picture this store can never give: that is to choose again. */}
          {bound && !inList && !elsewhere && <StoreThumb url={item?.image} className="shopify-binding-thumb" />}
          <span className="shopify-binding-text">
            {/* Whole, never cut short: the end of a name or a handle ("-1") is often what tells it from another. */}
            <span className={`shopify-binding-name${bound ? '' : ' faint'}${bound && !title ? ' mono' : ''}`}>{shown}</span>
            {/* The handle, under the title, tells it from another of the same name. */}
            {bound && title && (
              <span className="shopify-binding-handle">
                <span className="sr-only">, </span>
                {handle}
              </span>
            )}
          </span>
          <ChevronDown aria-hidden="true" className="faint" />
        </button>
        {(bound || damaged) && !schema.required && (
          <button
            type="button"
            className="btn"
            aria-label={`Clear ${label}`}
            disabled={locked}
            onClick={() => {
              onChange(null, OWN_STEP);
              // Its own button goes with the choice: focus stays in the field.
              if (connection) close();
              else field.current?.focus();
            }}
          >
            Clear
          </button>
        )}
      </div>
      {!connection ? (
        <ConnectStoreNote
          id={`${panelId}-note`}
          before={bound ? `This ${kind} is from a store the site is not connected to. ` : undefined}
          then={`choose a ${kind}`}
        />
      ) : note ? (
        <p className="field-error" id={`${panelId}-note`}>
          {note}
        </p>
      ) : (
        gone && (
          <p className="insp-check" id={`${panelId}-note`}>
            <TriangleAlert aria-hidden="true" />
            {`The store isn’t showing this ${kind}, so the page leaves it out. Choose another${schema.required ? '' : ', or clear it'}.`}
          </p>
        )
      )}
      {open && connection && !locked && (
        <Catalogue
          // Another store's list, or another project's, is never this one's: it starts over.
          key={JSON.stringify([opening, connection])}
          opening={opening}
          id={panelId}
          kind={kind}
          label={label}
          store={connection.shopDomain}
          connectionId={connection.connectionId}
          current={elsewhere ? null : (bound?.id ?? null)}
          onClose={close}
          onPick={(item, connectionId) => {
            const now = getState().snapshot;
            const store = now?.state.site.shopify;
            // The project or its store changed between the list and the click: what was listed is not its own.
            if (
              now?.workspaceKey !== opening ||
              !isShopifyConnection(store) ||
              store.connectionId !== connectionId ||
              JSON.stringify(store) !== JSON.stringify(connection)
            )
              return;
            if (bound?.id !== item.id || bound.handle !== item.handle || elsewhere)
              onChange({ kind, connectionId, id: item.id, handle: item.handle }, OWN_STEP);
            close();
          }}
        />
      )}
    </div>
  );
}

/** The store's products or collections, a page at a time. */
function Catalogue({
  opening,
  id,
  kind,
  label,
  store,
  connectionId,
  current,
  onPick,
  onClose
}: {
  opening: string | null;
  id: string;
  kind: ShopifyBinding['kind'];
  label: string;
  store: string;
  connectionId: string;
  current: string | null;
  onPick: (item: Item, connectionId: string) => void;
  onClose: () => void;
}) {
  const [search, setSearch] = useState('');
  const words = search.trim();
  /** What the store last gave, and what it was asked for: only that is ever chosen from. */
  const [found, setFound] = useState<{
    items: Item[];
    cursor: string | null;
    connectionId: string;
    kind: ShopifyBinding['kind'];
    words: string;
  } | null>(null);
  const fresh = !!found && found.kind === kind && found.words === words;
  /** What went wrong, and the page it was asked for, to ask again. */
  const [problem, setProblem] = useState<{ message: string; after: string | null } | null>(null);
  const [busy, setBusy] = useState(true);
  // The one request whose answer counts: a new one, or the list going, stops it and drops what it still brings.
  const live = useRef<string | null>(null);
  const box = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLUListElement>(null);
  const more = useRef<HTMLButtonElement>(null);
  /** Where focus goes should the answer take Show more (or Try again) away while it has focus: the first new row. */
  const moved = useRef<number | null>(null);
  /** A new search's answer replaces the list: the result that had focus then, if one did, by its product's ID. */
  const replaced = useRef<{ held: string | null } | null>(null);
  /** Whether the store's first answer has been shown since the list opened. */
  const shown = useRef(false);
  useLayoutEffect(() => {
    const at = moved.current;
    moved.current = null;
    const results = () => [...(list.current?.querySelectorAll<HTMLElement>('.shopify-catalog-item') ?? [])];
    // Show more (or Try again) answered while it had focus: the first new result takes it, so the keyboard carries on
    // from what was added; with nothing added, it stays where it is, or goes to the search box if that has gone.
    if (at !== null) {
      const next = results()[at];
      if (next) next.focus();
      else if (!more.current) box.current?.focus();
    }
    // The first answer, in a list opened low in the Inspector: the search box and the first results come into view
    // together, unless the author has moved on from the search box.
    if (!shown.current && results().length) {
      shown.current = true;
      if (document.activeElement === box.current) (results()[1] ?? results()[0]).scrollIntoView({ block: 'nearest' });
    }
    const swap = replaced.current;
    replaced.current = null;
    if (!swap) return;
    // A new search starts at its top. A result that had focus keeps it, kept in view, if the answer has it too, and hands
    // it to the search box if not.
    const kept = swap.held ? results().find((b) => b.dataset.id === swap.held) : undefined;
    if (swap.held && !kept) box.current?.focus();
    if (kept && (document.activeElement === document.body || !document.activeElement)) kept.focus();
    if (kept && document.activeElement === kept) kept.scrollIntoView({ block: 'nearest' });
    else if (list.current && !list.current.contains(document.activeElement)) list.current.scrollTop = 0;
  }, [found, problem]);
  const stop = () => {
    const was = live.current;
    live.current = null;
    if (was) void api.project.stopShopifyCatalogue(was).catch(() => undefined);
  };
  const ask = async (after: string | null) => {
    stop();
    if (!opening) return;
    const request = `shopify-${++asked}`;
    live.current = request;
    setBusy(true);
    const r: ShopifyCatalogueResult = await api.project
      .shopifyCatalogue({ kind, search: words, after }, opening, request)
      .catch(() => ({ ok: false as const, message: 'The store could not answer.' }));
    if (live.current !== request) return;
    live.current = null;
    setBusy(false);
    if (document.activeElement === more.current) moved.current = after ? (found?.items.length ?? 0) : 0;
    if (after === null) {
      const held =
        document.activeElement instanceof HTMLElement && list.current?.contains(document.activeElement) ? document.activeElement : null;
      replaced.current = { held: held?.closest<HTMLElement>('.shopify-catalog-item')?.dataset.id ?? null };
    }
    if (!r.ok) {
      // What the last words found is not what these would.
      if (after === null) setFound(null);
      return setProblem({ message: r.message, after });
    }
    setProblem(null);
    rememberItems(r.connectionId, kind, r.items);
    // The store answers again: the list's chosen products it couldn't be read for are asked for again too.
    readAgain({ opening, connectionId: r.connectionId }, kind);
    setFound((was) => ({
      connectionId: r.connectionId,
      kind,
      words,
      cursor: r.cursor,
      items: after && was ? [...was.items, ...r.items.filter((x) => !was.items.some((y) => y.id === x.id))] : r.items
    }));
  };
  // The store has answered something else since this couldn't reach it (the list's own Try again): this asks again, once.
  const recovered = useStoreAnswered(connectionId);
  useEffect(() => {
    if (problem && !busy) void ask(problem.after);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [recovered]);
  const first = useRef(true);
  useEffect(() => {
    // The words changed: what the store still says of the last ones is dropped at once, not after the rest.
    stop();
    setBusy(true);
    setProblem(null);
    const t = setTimeout(() => void ask(null), first.current ? 0 : TYPING_REST);
    first.current = false;
    return () => {
      clearTimeout(t);
      stop();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [words, opening, kind]);
  const plural = kind === 'product' ? 'products' : 'collections';
  const items = found?.items ?? [];
  const places = useContext(ShopifyPlacesContext);
  // The handles each title has among what is listed and what the list chooses: two or more, and they show.
  const titles = new Map<string, Set<string>>();
  const named = (title: string, handle: string) => {
    const t = title.trim().toLowerCase();
    titles.set(t, (titles.get(t) ?? new Set()).add(handle));
  };
  for (const x of items) named(x.title, x.handle);
  for (const id of places?.at.keys() ?? []) {
    const x = knownItem(connectionId, kind, id);
    if (x) named(x.title, x.handle);
  }
  const status = busy
    ? `Reading ${plural}…`
    : problem
      ? ''
      : items.length
        ? `${items.length} ${items.length === 1 ? kind : plural}${found?.cursor ? ' so far' : ''} from ${store}`
        : found?.cursor
          ? `None so far. Show more to keep looking.`
          : words
            ? `No ${plural} match “${words}”.`
            : `The store has no ${plural} to show.`;
  return (
    <div
      className="shopify-picker"
      id={id}
      role="group"
      aria-label={`${label}: ${plural} of ${store}`}
      onKeyDown={(e) => {
        if (e.key !== 'Escape' || e.nativeEvent.isComposing) return;
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }}
    >
      <div className="shopify-catalog-search">
        <Search aria-hidden="true" />
        <input
          ref={box}
          className="input sm"
          type="search"
          autoFocus
          value={search}
          maxLength={100}
          placeholder={`Search ${plural}`}
          aria-label={`Search ${plural}`}
          onChange={(e) => setSearch(e.target.value)}
        />
      </div>
      {!!items.length && (
        <ul ref={list} className="shopify-catalog-list" aria-busy={busy}>
          {items.map((x) => {
            // Where else the list chooses it: this row's own place is said by the check instead.
            const others = places?.at.get(x.id)?.filter((p) => p !== places.self) ?? [];
            const chosen = x.id === current;
            const price = itemPrice(x);
            // Its handle only where it tells it from another of the same name, listed or chosen: the picker's button
            // keeps the chosen one's.
            const twin = (titles.get(x.title.trim().toLowerCase())?.size ?? 0) > 1;
            return (
              <li key={x.id}>
                {/* Its handle, where it isn't shown, on hover and focus and as its description: for telling it from one
                    of the same name not listed yet before choosing it. */}
                <Tooltip state={twin ? undefined : x.handle} side="left">
                  <button
                    type="button"
                    className="shopify-catalog-item"
                    data-id={x.id}
                    aria-current={chosen || undefined}
                    // While the words change, what is listed is the last words' answer: it stays in the Tab order, and is
                    // only chosen from once it is this search's.
                    aria-disabled={!fresh || undefined}
                    onClick={() => fresh && onPick(x, found.connectionId)}
                  >
                    <StoreThumb url={x.image} className="shopify-catalog-thumb" />
                    <span className="shopify-catalog-text">
                      <span className="shopify-catalog-title">{x.title}</span>
                      {/* Its price, its handle where another has its name, and whether the list already shows it and where, or that it's sold out. */}
                      {(price || twin || others.length > 0 || x.soldOut) && (
                        <span className="shopify-catalog-facts">
                          <span className="sr-only">, </span>
                          <Facts>
                            {price}
                            {/* As a row of the list says it: after the price. */}
                            {twin ? <span className="shopify-catalog-handle">{x.handle}</span> : ''}
                            {others.length > 0 ? (
                              <span className="badge shopify-catalog-badge">
                                <span className="sr-only">already chosen, </span>
                                {`In ${placesWords(others)}`}
                              </span>
                            ) : (
                              ''
                            )}
                            {/* As its row says it once chosen: what the page shows of it, in the list's neutral badge. */}
                            {x.soldOut ? <span className="badge shopify-catalog-badge">Sold out</span> : ''}
                          </Facts>
                        </span>
                      )}
                    </span>
                    {chosen && (
                      <>
                        <Check aria-hidden="true" className="shopify-catalog-check" />
                        <span className="sr-only">, {places ? 'chosen here' : 'chosen'}</span>
                      </>
                    )}
                  </button>
                </Tooltip>
              </li>
            );
          })}
        </ul>
      )}
      <div className="shopify-catalog-status" role="status">
        {busy && <Spinner />}
        {status}
      </div>
      {/* The store, not the field, is at fault: the caution tone the list's own note uses, not a field's error. */}
      {problem && !busy && (
        <p className="insp-check shopify-catalog-problem" role="alert">
          <TriangleAlert aria-hidden="true" />
          {problem.message}
        </p>
      )}
      {/* Kept while its page is read, so the keyboard keeps its place. */}
      {(problem || (fresh && found.cursor)) && (
        <button
          ref={more}
          type="button"
          className="btn btn-sm"
          aria-disabled={busy || undefined}
          onClick={() => !busy && void ask(problem ? problem.after : (found?.cursor ?? null))}
        >
          {problem ? 'Try again' : 'Show more'}
        </button>
      )}
    </div>
  );
}
