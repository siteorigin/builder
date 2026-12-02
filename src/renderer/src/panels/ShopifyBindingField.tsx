import './ShopifyBindingField.css';
import { useEffect, useId, useRef, useState } from 'react';
import { ChevronDown, Search } from 'lucide-react';
import type { ShopifyCatalogueResult } from '@shared/api';
import { isShopifyConnection, shopifyBindingProblem, type ShopifyBinding } from '@shared/shopify/connection';
import type { ProjectState, ShopifyBindingProp } from '@shared/types';
import { Spinner, useLockedFields } from '../components/ui';
import { api, getState, useStore, type PendingEdit } from '../store';

type Item = Extract<ShopifyCatalogueResult, { ok: true }>['items'][number];

/** How long typing rests before the store is asked, in milliseconds. */
const TYPING_REST = 300;

/** Titles the store gave while the editor has been open, by store address and ID: a binding itself keeps only the handle. */
const titles = new Map<string, string>();
const titleKey = (store: string, id: string) => `${store} ${id}`;

let asked = 0;

/**
 * The control for one Shopify product or collection (#3220): what is chosen (its title once the store has given it,
 * else its handle) and its store, and a list of the store's own to choose from, searched by title. The list is read by
 * the main process with the project's own connection; it shows no pictures, which would come from the store's servers.
 * A choice of another store is kept and shown as one to make again. With no store connected there is nothing to choose
 * from, and it says so; what is chosen can still be cleared. `everywhere`: in a component's design, which never starts
 * with one store's product, it only says where it is chosen.
 */
export function ShopifyBindingField({ schema, value, onChange, state, label, id, describedBy, invalid, everywhere }: { schema: ShopifyBindingProp; value: unknown; onChange: (v: unknown, edit?: PendingEdit) => unknown; state: ProjectState; label: string; id?: string; describedBy?: string; invalid?: boolean; everywhere?: boolean }) {
  const kind = schema.bindingKind;
  const panelId = useId();
  const locked = useLockedFields();
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const connection = isShopifyConnection(state.site.shopify) ? state.site.shopify : null;
  const bound = shopifyBindingProblem(value) === null && (value as ShopifyBinding).kind === kind ? (value as ShopifyBinding) : null;
  const damaged = !bound && value !== null && value !== undefined;
  const elsewhere = !!bound && bound.connectionId !== connection?.connectionId;
  const shown = bound ? ((!elsewhere && connection && titles.get(titleKey(connection.shopDomain, bound.id))) || bound.handle) : damaged ? `Not a ${kind}` : `Choose a ${kind}`;
  const close = () => {
    setOpen(false);
    requestAnimationFrame(() => trigger.current?.focus());
  };
  if (everywhere) return <p className="field-hint insp-note">{`Each placement chooses its own ${kind} in the Inspector.`}</p>;
  const note = !connection
    ? `${bound ? `This ${kind} is from a store the site is not connected to. ` : ''}Connect a Shopify store to the site first, then choose a ${kind}.`
    : elsewhere
      ? `This ${kind} is from another store. Choose it again from ${connection.shopDomain}.`
      : damaged
        ? `What is saved here cannot be used. Choose a ${kind} again.`
        : null;
  return (
    <div className="shopify-binding">
      <div className="shopify-binding-row">
        <button
          ref={trigger}
          type="button"
          className="input shopify-binding-btn"
          id={id}
          aria-label={id ? undefined : `${label}: ${shown}`}
          aria-describedby={[describedBy, id ? `${panelId}-cur` : '', note ? `${panelId}-note` : ''].filter(Boolean).join(' ') || undefined}
          aria-invalid={invalid || elsewhere || damaged || undefined}
          aria-expanded={open && !!connection}
          aria-controls={open && connection ? panelId : undefined}
          disabled={!connection || locked}
          onClick={() => setOpen(!open)}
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
            className="btn btn-sm"
            aria-label={`Clear ${label}`}
            disabled={locked}
            onClick={() => {
              onChange(null);
              // Its own button goes with the choice: focus stays in the field.
              if (connection) close();
            }}
          >
            Clear
          </button>
        )}
      </div>
      {note && (
        <p className={elsewhere || damaged ? 'field-error' : 'field-hint insp-note'} id={`${panelId}-note`}>
          {note}
        </p>
      )}
      {open && connection && !locked && (
        <Catalogue
          // Another store's list, or another project's, is never this one's: it starts over.
          key={JSON.stringify(connection)}
          id={panelId}
          kind={kind}
          label={label}
          store={connection.shopDomain}
          current={elsewhere ? null : (bound?.id ?? null)}
          onClose={close}
          onPick={(item, connectionId) => {
            const now = getState().snapshot?.state.site.shopify;
            // The site's store changed between the list and the click: what was listed is not its own.
            if (!isShopifyConnection(now) || now.connectionId !== connectionId || now.shopDomain !== connection.shopDomain) return;
            if (bound?.id !== item.id || bound.handle !== item.handle || elsewhere) onChange({ kind, connectionId, id: item.id, handle: item.handle });
            close();
          }}
        />
      )}
    </div>
  );
}

/** The store's products or collections, a page at a time. */
function Catalogue({ id, kind, label, store, current, onPick, onClose }: { id: string; kind: ShopifyBinding['kind']; label: string; store: string; current: string | null; onPick: (item: Item, connectionId: string) => void; onClose: () => void }) {
  const opening = useStore((s) => s.snapshot?.workspaceKey ?? null);
  const [search, setSearch] = useState('');
  const [found, setFound] = useState<{ items: Item[]; cursor: string | null; connectionId: string } | null>(null);
  /** What went wrong, and the page it was asked for, to ask again. */
  const [problem, setProblem] = useState<{ message: string; after: string | null } | null>(null);
  const [busy, setBusy] = useState(true);
  // The one request whose answer counts: a new one, or the list going, stops it and drops what it still brings.
  const live = useRef<string | null>(null);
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
    setProblem(null);
    const r: ShopifyCatalogueResult = await api.project.shopifyCatalogue({ kind, search: search.trim(), after }, opening, request).catch(() => ({ ok: false as const, message: 'The store could not answer. Try again.' }));
    if (live.current !== request) return;
    live.current = null;
    setBusy(false);
    if (!r.ok) {
      // What the last words found is not what these would.
      if (after === null) setFound(null);
      return setProblem({ message: r.message, after });
    }
    for (const x of r.items) titles.set(titleKey(store, x.id), x.title);
    setFound((was) => ({ connectionId: r.connectionId, cursor: r.cursor, items: after && was ? [...was.items, ...r.items.filter((x) => !was.items.some((y) => y.id === x.id))] : r.items }));
  };
  const first = useRef(true);
  useEffect(() => {
    // The words changed: what the store still says of the last ones is dropped at once, not after the rest.
    stop();
    setBusy(true);
    const t = setTimeout(() => void ask(null), first.current ? 0 : TYPING_REST);
    first.current = false;
    return () => {
      clearTimeout(t);
      stop();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [search.trim(), opening, kind]);
  const plural = kind === 'product' ? 'products' : 'collections';
  const items = found?.items ?? [];
  const status = busy ? `Reading ${plural}…` : problem ? '' : !items.length ? (found?.cursor ? `None so far. Show more to keep looking.` : search.trim() ? `No ${plural} match “${search.trim()}”.` : `The store has no ${plural} to show.`) : '';
  return (
    <div
      className="shopify-catalogue"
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
      <div className="shopify-catalogue-search">
        <Search aria-hidden="true" />
        <input className="input sm" type="search" autoFocus value={search} maxLength={100} placeholder={`Search ${plural}`} aria-label={`Search ${plural}`} onChange={(e) => setSearch(e.target.value)} />
      </div>
      {!!items.length && (
        <ul className="shopify-catalogue-list" aria-busy={busy}>
          {items.map((x) => (
            <li key={x.id}>
              <button type="button" className="shopify-catalogue-item" aria-current={x.id === current || undefined} onClick={() => found && onPick(x, found.connectionId)}>
                <span>{x.title}</span>
                <span className="shopify-catalogue-handle">{x.handle}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
      <div className="shopify-catalogue-status" role="status">
        {busy && <Spinner />}
        {status}
      </div>
      {problem && (
        <div className="field-error" role="alert">
          {problem.message}
        </div>
      )}
      {!busy && (problem || found?.cursor) && (
        <button type="button" className="btn btn-sm" onClick={() => void ask(problem ? problem.after : (found?.cursor ?? null))}>
          {problem ? 'Try again' : 'Show more'}
        </button>
      )}
    </div>
  );
}
