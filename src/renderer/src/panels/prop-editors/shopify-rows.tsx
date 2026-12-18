import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { TriangleAlert } from 'lucide-react';
import { isShopifyConnection, shopifyBindingProblem, type ShopifyBinding } from '@shared/shopify/connection';
import type { ListItem, ListProp, ProjectState, ShopifyBindingProp } from '@shared/types';
import { knownItem, useStoreItems, type StoreRead } from '../../lib/shopify-items';
import { useStore } from '../../store';
import { itemPrice, type ShopifyPlaces } from '../ShopifyBindingField';

/**
 * What a list row shows of an item whose look comes from somewhere other than its own fields (#6870): a Product grid's
 * chosen product, by what its store says of it. The list editor (list-editor.tsx) draws it as it draws any row, with its
 * picture in the media column, its name, a quiet line under the name, a badge and a caution.
 */
export interface RowLook {
  /** What the row is named by; none for a row with nothing chosen yet, which shows `placeholder`. */
  title?: string;
  /** The name is an identifier standing in for a title (a handle), shown in code type. */
  code?: boolean;
  /** The name stands in while the store is read: shown quieter until the title comes. */
  pending?: boolean;
  placeholder?: string;
  /** Its picture's address, or null for the media column's empty slot. */
  image: string | null;
  /** What tells it from another row of the same name (its handle): shown, and said in its buttons' names, only then. */
  tellApart?: string;
  /** A quiet fact the page shows of it under its name (a product's price). */
  preview?: string;
  /** Where else the list shows the very same item ("Also in position 5"), after the preview. */
  also?: string;
  /** How the page sets it apart (Sold out), as a badge beside its name. */
  badge?: string;
  /** What is wrong with it, said under its name in the list's caution tone. */
  caution?: string;
}

/** "Also in position 5", "Also in positions 2 and 5": where else a list shows the same item, counted from 1. */
const alsoIn = (places: readonly number[]) =>
  places.length === 1
    ? `Also in position ${places[0] + 1}`
    : `Also in positions ${places
        .slice(0, -1)
        .map((p) => p + 1)
        .join(', ')} and ${places[places.length - 1] + 1}`;

/**
 * The rows of a list of a Shopify store's products or collections, and nothing else (a Product grid's "Products I
 * choose"): each by its picture, title and price as the store gives them, read once for the products the editor hasn't
 * seen yet (lib/shopify-items.ts). Two of the same name show their handles; the same product chosen twice says where
 * else it is. While the store is read, a row not known yet shows its handle quietly; while it can't be, the list says
 * why above the rows, with a way to try again. One the store no longer has says so. Null for any other list, and in a
 * component's design, which never chooses one store's products.
 */
export function useShopifyRows(
  schema: ListProp,
  items: readonly ListItem[],
  state: ProjectState,
  everywhere?: boolean
): { look: (item: ListItem) => RowLook | undefined; places: (self: number) => ShopifyPlaces; note: ReactNode } | null {
  const fields = Object.entries(schema.fields);
  const key = !everywhere && fields.length > 0 && fields.every(([, f]) => f.type === 'shopify') ? fields[0][0] : null;
  const kind = key ? (schema.fields[key] as ShopifyBindingProp).bindingKind : 'product';
  const connection = isShopifyConnection(state.site.shopify) ? state.site.shopify : null;
  const opening = useStore((s) => s.snapshot?.workspaceKey ?? null);
  // A live session's guest never reads the host's store (its picker says so): rows show their handles.
  const guest = useStore((s) => s.remote.phase === 'admitted');
  const bindingOf = (it: ListItem): ShopifyBinding | null => {
    const v = key ? it[key] : null;
    return shopifyBindingProblem(v) === null && (v as ShopifyBinding).kind === kind ? (v as ShopifyBinding) : null;
  };
  const ours = (b: ShopifyBinding) => !!connection && b.connectionId === connection.connectionId;
  const bindings = items.map(bindingOf);
  const ids = key ? bindings.flatMap((b) => (b && ours(b) ? [b.id] : [])) : [];
  const store = key && !guest ? (connection?.shopDomain ?? null) : null;
  const read = useStoreItems({ opening, connectionId: store ? connection!.connectionId : null }, kind, ids);
  if (!key) return null;
  const at = new Map<string, number[]>();
  bindings.forEach((b, i) => b && ours(b) && at.set(b.id, [...(at.get(b.id) ?? []), i]));
  const looks = items.map((it, i): RowLook => {
    const b = bindings[i];
    if (!b) return { image: null, placeholder: it[key] === null || it[key] === undefined ? `No ${kind} chosen` : `Not a ${kind}` };
    const byHandle = { title: b.handle, code: true, image: null } as const;
    if (!ours(b)) return { ...byHandle, caution: connection ? 'From another store: choose it again.' : undefined };
    const x = knownItem(connection!.connectionId, kind, b.id);
    const others = at.get(b.id)!.filter((p) => p !== i);
    const also = others.length ? alsoIn(others) : undefined;
    if (x === null) return { ...byHandle, also, caution: `The store isn’t showing this ${kind}.` };
    // Not known yet: being read (or about to be), unless the store couldn't be.
    if (!x) return { ...byHandle, also, pending: !!store && !read.problem };
    return { title: x.title, image: x.image, preview: itemPrice(x) || undefined, also, badge: x.soldOut ? 'Sold out' : undefined };
  });
  // Rows of the same name are told apart by their handles, the store's own where it has given it: only where they
  // differ, since the very same product chosen twice says where else it is instead.
  const handleOf = (i: number) => {
    const b = bindings[i];
    return (b && ours(b) && knownItem(connection!.connectionId, kind, b.id)?.handle) || b?.handle;
  };
  // Names compared as the picker compares them: case and the spaces around them aside.
  const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();
  looks.forEach((l, i) => {
    if (!l.title || l.code) return;
    const twins = looks.flatMap((m, j) => (j !== i && m.title && same(m.title, l.title!) && !m.code ? [handleOf(j)] : []));
    if (twins.some((h) => h !== handleOf(i))) l.tellApart = handleOf(i);
  });
  const byId = new Map(items.map((it, i) => [it.id, looks[i]]));
  return {
    look: (it) => byId.get(it.id),
    places: (self) => ({ at, self }),
    note: store ? <StoreNote read={read} kind={kind} store={store} all={new Set(ids).size} /> : null
  };
}

/**
 * Above a list of chosen products: why the store couldn't be read, with a way to ask again. The failure stays while
 * it is asked again, its button saying so; should the answer take the note away while that button has focus, focus goes
 * to the first row rather than the page. While the store is read, each row waiting for it shows so in its picture's
 * place, and this says it to screen readers only, once it takes long enough to notice: nothing moves on screen.
 */
function StoreNote({ read, kind, store, all }: { read: StoreRead; kind: string; store: string; all: number }): ReactNode {
  const box = useRef<HTMLDivElement>(null);
  const retried = useRef(false);
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    if (!read.reading) return setSlow(false);
    const t = setTimeout(() => setSlow(true), 400);
    return () => clearTimeout(t);
  }, [read.reading]);
  useLayoutEffect(() => {
    if (read.problem || !retried.current) return;
    retried.current = false;
    if (document.activeElement === document.body || !document.activeElement)
      box.current?.closest('.list-editor')?.querySelector<HTMLElement>('.list-editor-head button.title')?.focus();
  }, [read.problem]);
  const plural = `${kind}s`;
  const handles =
    read.unread >= all
      ? `Each ${kind} shows its handle for now.`
      : read.unread === 1
        ? `One ${kind} shows its handle for now.`
        : `${read.unread} ${plural} show their handles for now.`;
  return (
    <div ref={box} className="list-editor-store-note" role="status">
      {read.problem ? (
        <p className="insp-check">
          <TriangleAlert aria-hidden="true" />
          <span className="grow">
            {`${read.problem} ${handles}`}{' '}
            <button
              type="button"
              className="link-btn"
              aria-disabled={read.reading || undefined}
              onClick={() => {
                if (read.reading) return;
                retried.current = true;
                read.retry();
              }}
            >
              {read.reading ? 'Trying again…' : 'Try again'}
            </button>
          </span>
        </p>
      ) : (
        read.reading && slow && <span className="sr-only">{`Reading ${plural} from ${store}…`}</span>
      )}
    </div>
  );
}
