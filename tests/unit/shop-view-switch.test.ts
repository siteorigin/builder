/**
 * The canvas's switch between sample products and what visitors see on a site with no store (#6474,
 * src/renderer/src/lib/shop-view.ts): the view shown is the one the project's snapshot says the preview serves, one
 * switch runs at a time, one the preview refuses says so, and a store connected or another opening shows samples.
 */
import { describe, expect, it, vi } from 'vitest';
import { createStarterState } from '@catalogue/starters';
import type { ProjectSnapshot } from '@shared/api';
import type { ShopView } from '@shared/shop-view';

type Seen = { snapshot: ProjectSnapshot | null; shopViewSwitch: { workspaceKey: string; view: ShopView } | null };

describe('switching the shop the canvas shows', () => {
  it('asks the preview once at a time, and shows the view its snapshot then says it serves', async () => {
    const asked: unknown[] = [];
    let answer: (view: unknown) => unknown = (view) => view;
    let release: () => void = () => {};
    let held: Promise<void> | null = null;
    vi.stubGlobal('window', {
      builder: {
        project: {
          setPreviewShopView: async (view: unknown) => {
            asked.push(view);
            if (held) await held;
            return answer(view);
          }
        }
      }
    });
    try {
      // The editor's store is DOM code, outside this test project's types: loaded by path.
      const load = (path: string) => import(/* @vite-ignore */ path);
      const { getState, setState } = (await load('../../src/renderer/src/store')) as {
        getState: () => Seen & { toasts: Array<{ text: string }> };
        setState: (s: Record<string, unknown>) => void;
      };
      const { shownShopView, showsVisitorShop, switchShopView, switchingShopView } = (await load(
        '../../src/renderer/src/lib/shop-view'
      )) as {
        shownShopView: (s: Seen) => ShopView;
        showsVisitorShop: (s: Seen) => boolean;
        switchingShopView: (s: Seen) => ShopView | null;
        switchShopView: (view: ShopView) => Promise<void>;
      };
      const state = createStarterState('showcase', 'Bakery', false, 'foundation');
      const snapshot = (extra: Record<string, unknown> = {}, key = 'w1', site = state) =>
        ({ state: site, revision: 1, workspaceKey: key, ...extra }) as unknown as ProjectSnapshot;
      setState({ snapshot: snapshot(), shopViewSwitch: null });
      expect([shownShopView(getState()), showsVisitorShop(getState())]).toEqual(['samples', false]);

      // One switch at a time, shown as under way until the preview answers.
      held = new Promise((done) => (release = done));
      const going = switchShopView('visitors');
      expect(switchingShopView(getState())).toBe('visitors');
      await switchShopView('visitors');
      expect(asked).toEqual(['visitors']);
      // Another opening has no switch of its own under way, and one it starts is not ended by the first one's answer.
      setState({ snapshot: snapshot({}, 'w2') });
      expect(switchingShopView(getState())).toBeNull();
      const first = release;
      held = new Promise((done) => (release = done));
      const other = switchShopView('visitors');
      expect(switchingShopView(getState())).toBe('visitors');
      first();
      await going;
      expect(switchingShopView(getState())).toBe('visitors');
      release();
      held = null;
      await other;
      expect(switchingShopView(getState())).toBeNull();
      setState({ snapshot: snapshot() });
      expect(switchingShopView(getState())).toBeNull();
      // The view is the preview's, as its snapshot says: until then the canvas still shows samples.
      expect(shownShopView(getState())).toBe('samples');
      setState({ snapshot: snapshot({ shopView: 'visitors' }) });
      expect([shownShopView(getState()), showsVisitorShop(getState())]).toEqual(['visitors', true]);
      // Already shown: nothing is asked.
      await switchShopView('visitors');
      expect(asked).toEqual(['visitors', 'visitors']);

      // A switch the preview refuses says so.
      answer = () => null;
      const toasts = getState().toasts.length;
      await switchShopView('samples');
      expect(asked).toEqual(['visitors', 'visitors', 'samples']);
      expect(getState().toasts.length).toBe(toasts + 1);
      expect(switchingShopView(getState())).toBeNull();

      // Connected to a store, the site has no visitors' view to show.
      const connected = structuredClone(state);
      connected.site.shopify = { connectionId: 'demo', provider: 'shopify', mode: 'mock', shopDomain: 'mock.shop', apiVersion: '2026-10' };
      setState({ snapshot: snapshot({ shopView: 'visitors' }, 'w1', connected) });
      expect(showsVisitorShop(getState())).toBe(false);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
