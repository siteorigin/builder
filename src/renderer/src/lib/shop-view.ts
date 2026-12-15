/**
 * Which shop the canvas shows on a site with shop components and no store to read (#6474, shared/shop-view.ts): the
 * editor's sample products, or what the website shows visitors without a store. The sample banner on the page offers
 * the switch to visitors' view (generator/commerce/ShopNote.svelte); the canvas's foot then says which view is shown and
 * offers the way back, also on a page whose shop sections show nothing without a store. The view is the preview's, as
 * the project's snapshot says it, so an editor loaded again or a preview started again never tells another story.
 */
import { offersVisitorShop, type ShopView } from '@shared/shop-view';
import { api, getState, setState, toast, type State } from '../store';

type Seen = Pick<State, 'snapshot' | 'shopViewSwitch'>;

/** How the preview shows the open project's shop. */
export const shownShopView = (s: Pick<State, 'snapshot'>): ShopView => s.snapshot?.shopView ?? 'samples';

/** Whether the canvas shows the shop as visitors see it: the preview does, and the site still has no store. */
export const showsVisitorShop = (s: Pick<State, 'snapshot'>): boolean =>
  shownShopView(s) === 'visitors' && !!s.snapshot && offersVisitorShop(s.snapshot.state);

/** The view asked for in this opening and not shown yet, or null. */
export const switchingShopView = (s: Seen): ShopView | null =>
  s.shopViewSwitch && s.shopViewSwitch.workspaceKey === s.snapshot?.workspaceKey ? s.shopViewSwitch.view : null;

/**
 * Show the shop as `view`: the preview serves it that way, and its snapshot then says so (the canvas loads its page
 * again on that). One switch at a time; one the preview refuses keeps the view shown and says so.
 */
export async function switchShopView(view: ShopView): Promise<void> {
  const s = getState();
  const key = s.snapshot?.workspaceKey;
  if (!key || switchingShopView(s) || shownShopView(s) === view) return;
  setState({ shopViewSwitch: { workspaceKey: key, view } });
  let shown: ShopView | null = null;
  try {
    shown = await api.project.setPreviewShopView(view);
  } catch {
    shown = null;
  }
  if (getState().shopViewSwitch?.workspaceKey === key) setState({ shopViewSwitch: null });
  // Another project opened meanwhile: its canvas shows its own shop.
  if (shown === view || getState().snapshot?.workspaceKey !== key) return;
  toast(
    view === 'visitors'
      ? 'The page couldn’t be shown as visitors see it. Try again in a moment.'
      : 'The sample products couldn’t be shown. Try again in a moment.',
    'error'
  );
}
