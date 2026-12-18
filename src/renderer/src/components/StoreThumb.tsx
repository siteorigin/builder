import { useState, type ReactNode } from 'react';

/**
 * A Shopify product's or collection's picture beside its name (Site settings > Shopify store's sample, the Inspector's
 * picker and the rows of chosen products, #6870): decorative, since its name is beside it, loaded without a referrer,
 * and a plain tile when it has none or it doesn't load, never the browser's broken image. `className` sizes it; the
 * plain tile adds `is-blank`.
 */
export function StoreThumb({ url, className }: { url: string | null | undefined; className: string }): ReactNode {
  const [failed, setFailed] = useState<string | null>(null);
  if (!url || failed === url) return <span className={`${className} is-blank`} aria-hidden="true" />;
  return <img className={className} src={url} alt="" loading="lazy" referrerPolicy="no-referrer" onError={() => setFailed(url)} />;
}
