/**
 * What the editor knows of the connected store's products by ID (#6870), the one copy the rows of a Product grid's chosen
 * products, the picker's button and its results all show: read once per connection, a lookup's most at a time; a
 * failure kept until the store answers again; a newer answer (a search's) never overwritten by an older one; and what
 * the store said asked again once it is old, kept on screen while a check of it fails.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ShopifyCatalogueItem, ShopifyCatalogueResult } from '@shared/api';

type Ask = { req: { kind: string; ids?: string[] }; answer: (r: ShopifyCatalogueResult | Error) => void };
const asks: Ask[] = [];
vi.mock('../../src/renderer/src/store', () => ({
  api: {
    project: {
      shopifyCatalogue: (req: Ask['req']) =>
        new Promise((resolve, reject) => asks.push({ req, answer: (r) => (r instanceof Error ? reject(r) : resolve(r)) }))
    }
  }
}));

type Kind = 'product' | 'collection';
/** The module, loaded by a path the type check doesn't follow into the editor's store (as ai-event-routing.test.ts does). */
interface Items {
  readDue(at: { opening: string | null; connectionId: string | null }, kind: Kind, ids: readonly string[]): void;
  readAgain(at: { opening: string | null; connectionId: string }, kind: Kind): void;
  rememberItems(connectionId: string, kind: Kind, items: readonly ShopifyCatalogueItem[]): void;
  knownItem(connectionId: string | null | undefined, kind: Kind, id: string): ShopifyCatalogueItem | null | undefined;
}
const load = (path: string) => import(/* @vite-ignore */ path);
let lib: Items;
const AT = { opening: 'project', connectionId: 'demo' };
const id = (n: number) => `gid://shopify/Product/${n}`;
const item = (n: number, title = `Mug ${n}`): ShopifyCatalogueItem => ({ id: id(n), handle: `mug-${n}`, title, image: null });
const ok = (...items: ShopifyCatalogueItem[]): ShopifyCatalogueResult => ({ ok: true, connectionId: 'demo', items, cursor: null });
/** Lets the answers given so far settle. */
const settle = () => new Promise((r) => setTimeout(r, 0));

beforeEach(async () => {
  asks.length = 0;
  vi.resetModules();
  lib = (await load('../../src/renderer/src/lib/shopify-items')) as Items;
});
afterEach(() => vi.useRealTimers());

describe('the chosen products a list shows', () => {
  it('reads those not known yet once, a lookup’s most at a time, and knows one the store isn’t showing', async () => {
    const ids = Array.from({ length: 60 }, (_, i) => id(i));
    lib.readDue(AT, 'product', [...ids, id(0)]);
    expect(asks.map((a) => a.req.ids!.length)).toEqual([50, 10]);
    // Being read: not asked again.
    lib.readDue(AT, 'product', ids);
    expect(asks).toHaveLength(2);
    asks[0].answer(ok(item(0)));
    await settle();
    expect(lib.knownItem('demo', 'product', id(0))).toMatchObject({ title: 'Mug 0' });
    expect(lib.knownItem('demo', 'product', id(1))).toBeNull();
    expect(lib.knownItem('demo', 'product', id(55))).toBeUndefined();
    // Another connection, even to the same store, knows nothing of them.
    expect(lib.knownItem('other', 'product', id(0))).toBeUndefined();
  });

  it('keeps a failure until the store answers something else, and then asks again by itself', async () => {
    lib.readDue(AT, 'product', [id(1)]);
    asks[0].answer({ ok: false, message: 'The store could not be reached.' });
    await settle();
    expect(lib.knownItem('demo', 'product', id(1))).toBeUndefined();
    // A failure is not asked again on the next draw.
    lib.readDue(AT, 'product', [id(1)]);
    expect(asks).toHaveLength(1);
    // The store answers another lookup: the failed one is asked again with no Try again pressed.
    lib.readDue(AT, 'product', [id(2)]);
    asks[1].answer(ok(item(2)));
    await settle();
    expect(asks.map((a) => a.req.ids)).toEqual([[id(1)], [id(2)], [id(1)]]);
    asks[2].answer(ok(item(1)));
    await settle();
    expect(lib.knownItem('demo', 'product', id(1))).toMatchObject({ title: 'Mug 1' });
  });

  it('lets a search’s answer stand over a lookup asked before it', async () => {
    lib.readDue(AT, 'product', [id(3)]);
    lib.rememberItems('demo', 'product', [item(3, 'Renamed Mug')]);
    asks[0].answer(ok(item(3, 'Old Mug')));
    await settle();
    expect(lib.knownItem('demo', 'product', id(3))?.title).toBe('Renamed Mug');
  });

  it('asks again once what the store said is old, sooner for one it isn’t showing', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: 0 });
    lib.readDue(AT, 'product', [id(4), id(5)]);
    asks[0].answer(ok(item(4)));
    await settle();
    vi.setSystemTime(30_000);
    lib.readDue(AT, 'product', [id(4), id(5)]);
    expect(asks).toHaveLength(1);
    vi.setSystemTime(61_000);
    lib.readDue(AT, 'product', [id(4), id(5)]);
    expect(asks[1].req.ids).toEqual([id(5)]);
    vi.setSystemTime(301_000);
    lib.readDue(AT, 'product', [id(4), id(5)]);
    expect(asks[2].req.ids).toEqual([id(4)]);
  });

  it('keeps showing what it knew when a check fails, and checks again when the store next answers', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: 0 });
    lib.readDue(AT, 'product', [id(6)]);
    asks[0].answer(ok(item(6, 'Mug at $15')));
    await settle();
    vi.setSystemTime(301_000);
    lib.readDue(AT, 'product', [id(6)]);
    asks[1].answer(new Error('offline'));
    await settle();
    expect(lib.knownItem('demo', 'product', id(6))?.title).toBe('Mug at $15');
    // Not asked again on every draw while the store is away.
    lib.readDue(AT, 'product', [id(6)]);
    expect(asks).toHaveLength(2);
    // The picker's list reaches the store: the failed check goes out again.
    lib.rememberItems('demo', 'product', [item(7)]);
    lib.readAgain(AT, 'product');
    expect(asks[2].req.ids).toEqual([id(6)]);
    asks[2].answer(ok(item(6, 'Mug at $18')));
    await settle();
    expect(lib.knownItem('demo', 'product', id(6))?.title).toBe('Mug at $18');
  });

  it('reads nothing with no project or connection', () => {
    lib.readDue({ opening: null, connectionId: 'demo' }, 'product', [id(8)]);
    lib.readDue({ opening: 'project', connectionId: null }, 'product', [id(8)]);
    expect(asks).toEqual([]);
  });
});
