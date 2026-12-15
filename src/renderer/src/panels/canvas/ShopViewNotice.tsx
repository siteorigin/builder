import { Store } from 'lucide-react';
import { Spinner } from '../../components/ui';
import { showsVisitorShop, switchingShopView, switchShopView } from '../../lib/shop-view';
import { useStore } from '../../store';

/**
 * The canvas's word that its pages show the shop as visitors see it without a store (#6474): each product's own name,
 * picture and words for no store, and the shop unavailable. In Edit and Preview alike, on every page, since a shop
 * section that shows nothing without a store takes its sample banner (and its way back) with it.
 */
export function ShopViewNotice({ dir }: { dir?: 'ltr' | 'rtl' }) {
  const shown = useStore(showsVisitorShop);
  const switching = useStore(switchingShopView);
  if (!shown) return null;
  const back = switching === 'samples';
  return (
    <div className="canvas-notice" dir={dir} role="group" aria-label="Shop view" data-shop-view="visitors">
      <span className="canvas-notice-icon">{back ? <Spinner decorative /> : <Store aria-hidden="true" />}</span>
      <span className="canvas-notice-text" role="status">
        <strong>{back ? 'Showing sample products…' : 'Showing the shop as visitors see it without a store.'}</strong>
      </span>
      {/* Not natively disabled: focus stays on it while the page loads again. */}
      <div className="canvas-notice-actions">
        <button className="btn btn-sm btn-ghost" aria-disabled={back || undefined} onClick={() => void switchShopView('samples')}>
          Show sample products
        </button>
      </div>
    </div>
  );
}
