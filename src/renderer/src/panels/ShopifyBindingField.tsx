import './ShopifyBindingField.css';
import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { ChevronDown, Search } from 'lucide-react';
import type { ShopifyCatalogueResult } from '@shared/api';
import { isShopifyConnection, shopifyBindingProblem, type ShopifyBinding } from '@shared/shopify/connection';
import type { CatalogueKind } from '@shared/storefront/routes';
import type { ProjectState, ShopifyBindingProp } from '@shared/types';
import { Spinner, useLockedFields } from '../components/ui';
import { contentMode } from '../lib/content-mode';
import { openSiteSettings, SITE_SETTINGS_CONTENT_MODE, siteSettingsGroupShown } from '../lib/site-settings';
import { api, getState, useStore, type PendingEdit } from '../store';

type Item = Extract<ShopifyCatalogueResult, { ok: true }>['items'][number];

/** How long typing rests before the store is asked, in milliseconds. */
const TYPING_REST = 300;

/** Titles the store gave while the editor has been open, by store address and ID: a binding itself keeps only the handle. */
const titles = new Map<string, string>();
const titleKey = (store: string, id: string) => `${store} ${id}`;

let asked = 0;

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
 * The control for one Shopify product or collection (#3220): what is chosen (its title once the store has given it,
 * else its handle) and its store, and a list of the store's own to choose from, searched by title. The list is read by
 * the main process with the project's own connection; it shows no pictures, which would come from the store's servers.
 * A choice of another store is kept and shown as one to make again. With no store connected there is nothing to choose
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
  const shown = bound
    ? (!elsewhere && connection && titles.get(titleKey(connection.shopDomain, bound.id))) || bound.handle
    : damaged
      ? `Not a ${kind}`
      : `Choose a ${kind}`;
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
  return (
    <div className="shopify-binding" ref={field} tabIndex={-1} role="group" aria-label={label}>
      <div className="shopify-binding-row">
        <button
          ref={trigger}
          type="button"
          className="input shopify-binding-btn"
          id={id}
          aria-label={id ? undefined : `${label}: ${shown}`}
          aria-describedby={
            [describedBy, id ? `${panelId}-cur` : '', note || !connection ? `${panelId}-note` : ''].filter(Boolean).join(' ') || undefined
          }
          aria-invalid={invalid || elsewhere || damaged || undefined}
          aria-expanded={open && !!connection}
          aria-controls={open && connection ? panelId : undefined}
          // With no store it stays focusable, described by where to connect one, so Open in inspector lands on it rather
          // than on Clear beside it (#4225).
          aria-disabled={!connection && !locked ? true : undefined}
          disabled={locked}
          onClick={() => connection && setOpen(!open)}
        >
          <span className="shopify-binding-text" id={`${panelId}-cur`}>
            <span className={`ellipsis${bound ? '' : ' faint'}`}>{shown}</span>
            {bound && !elsewhere && connection && <span className="shopify-binding-store ellipsis">{connection.shopDomain}</span>}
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
      ) : (
        note && (
          <p className="field-error" id={`${panelId}-note`}>
            {note}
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
  current,
  onPick,
  onClose
}: {
  opening: string | null;
  id: string;
  kind: ShopifyBinding['kind'];
  label: string;
  store: string;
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
  useLayoutEffect(() => {
    const at = moved.current;
    moved.current = null;
    if (at === null || more.current) return;
    (list.current?.querySelectorAll('button')[at] ?? box.current)?.focus();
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
      .catch(() => ({ ok: false as const, message: 'The store could not answer. Try again.' }));
    if (live.current !== request) return;
    live.current = null;
    setBusy(false);
    if (document.activeElement === more.current) moved.current = after ? (found?.items.length ?? 0) : 0;
    if (!r.ok) {
      // What the last words found is not what these would.
      if (after === null) setFound(null);
      return setProblem({ message: r.message, after });
    }
    setProblem(null);
    for (const x of r.items) titles.set(titleKey(store, x.id), x.title);
    setFound((was) => ({
      connectionId: r.connectionId,
      kind,
      words,
      cursor: r.cursor,
      items: after && was ? [...was.items, ...r.items.filter((x) => !was.items.some((y) => y.id === x.id))] : r.items
    }));
  };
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
  const status = busy
    ? `Reading ${plural}…`
    : problem
      ? ''
      : items.length
        ? `${items.length} ${items.length === 1 ? kind : plural}${found?.cursor ? ' so far' : ''}`
        : found?.cursor
          ? `None so far. Show more to keep looking.`
          : words
            ? `No ${plural} match “${words}”.`
            : `The store has no ${plural} to show.`;
  return (
    <div
      className="shopify-catalog"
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
          {items.map((x) => (
            <li key={x.id}>
              <button
                type="button"
                className="shopify-catalog-item"
                aria-current={x.id === current || undefined}
                disabled={!fresh}
                onClick={() => fresh && onPick(x, found.connectionId)}
              >
                <span>{x.title}</span>
                <span className="shopify-catalog-handle">{x.handle}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
      <div className="shopify-catalog-status" role="status">
        {busy && <Spinner />}
        {status}
      </div>
      {problem && !busy && (
        <div className="field-error" role="alert">
          {problem.message}
        </div>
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
