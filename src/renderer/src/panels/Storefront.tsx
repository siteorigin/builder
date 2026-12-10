/**
 * The Shopify storefront in the editor (#3219): its templates and pages in the Pages panel, and how the website makes
 * them under Site settings › Deployment. Shown while the site is connected to a store.
 */
import { ShoppingBag } from 'lucide-react';
import type { ProjectState, SiteDoc } from '@shared/types';
import { runsOnNode } from '@shared/deploy-target';
import { CACHE_SECONDS } from '@shared/storefront/cache';
import { CATALOGUE_FOLDERS, type CatalogueKind } from '@shared/storefront/routes';
import { TEMPLATE_KINDS, TEMPLATE_NAMES, customTemplate, hasStorefront } from '@engine/storefront-templates';
import { applyOps, useStore } from '../store';
import { openComponentStudio } from '../lib/actions';
import { guestEditorShown } from '../lib/remote-session';
import { contentMode } from '../lib/content-mode';
import { CONTENT_MODE_UNLOCK } from '@shared/content-mode';
import { ChoiceField, SwitchRow } from '../components/ui';
import { PagesGroup } from './PagesGroup';

/** Opens a template in Component Studio, making the default design the project's own the first time. */
async function editTemplate(state: ProjectState, kind: CatalogueKind): Promise<void> {
  const own = customTemplate(state, kind);
  if (own) return void openComponentStudio(own.id);
  const results = await applyOps([{ type: 'storefront.customize', kind }], `Edit the ${TEMPLATE_NAMES[kind]}`);
  const id = results?.[0]?.definitionId;
  if (typeof id === 'string') openComponentStudio(id);
}

const ABOUT: Record<CatalogueKind, string> = { product: 'Every product’s page', collection: 'Every collection, the shop and its search' };

/** The store's templates, each one design for every page of its kind. */
export function StorefrontTemplates({ state }: { state: ProjectState }) {
  // A guest's, or a copy editor's the author views the editor as (#5206).
  const guest = useStore(guestEditorShown);
  // Content mode (#2403) protects the templates, which are designs (#5296).
  const locked = useStore((s) => contentMode(s.snapshot));
  if (!hasStorefront(state.site)) return null;
  return (
    <PagesGroup
      group="storefront"
      headId="pages-storefront-head"
      label="Shopify storefront"
      count={TEMPLATE_KINDS.length}
      note={
        guest
          ? 'Only the host can change the storefront’s templates.'
          : locked
            ? `The storefront’s templates are part of the site’s design. ${CONTENT_MODE_UNLOCK}`
            : undefined
      }
      testId="pages-storefront"
    >
      {TEMPLATE_KINDS.map((kind) => (
        <li key={kind} className="pages-collection">
          <span className="pages-collection-glyph">
            <ShoppingBag aria-hidden="true" />
          </span>
          <div className="pages-collection-body">
            <span className="pages-collection-name">{TEMPLATE_NAMES[kind]}</span>
            <span className="pages-collection-meta">
              <span>{ABOUT[kind]}</span>
              <span className="pages-collection-route">
                at <span className="pages-collection-path">/{CATALOGUE_FOLDERS[kind]}/…</span>
              </span>
            </span>
            {!guest && !locked && (
              <div className="pages-collection-buttons">
                <button
                  type="button"
                  className="btn btn-sm"
                  data-testid={`edit-template-${kind}`}
                  aria-label={`Edit the ${TEMPLATE_NAMES[kind]}`}
                  onClick={() => void editTemplate(state, kind)}
                >
                  Edit template
                </button>
              </div>
            )}
          </div>
        </li>
      ))}
    </PagesGroup>
  );
}

const KEPT: ReadonlyArray<[seconds: number, label: string]> = [
  [0, 'On every visit'],
  [CACHE_SECONDS, 'Every 30 seconds'],
  [60, 'Every minute'],
  [300, 'Every 5 minutes']
];

/** How the website makes its product and collection pages, for the way it is built. */
export function StorefrontDelivery({
  site,
  onChange
}: {
  site: SiteDoc;
  onChange: (patch: { cacheSeconds?: number; prerender?: boolean }) => void;
}) {
  if (!runsOnNode(site))
    return (
      <SwitchRow
        checked={site.storefront?.prerender !== false}
        onChange={(prerender) => onChange({ prerender })}
        label="Build Shopify product and collection pages when you publish"
        hint="Builds each product and collection page with its title and price for search engines. With this off, or for products added after you publish, pages load in visitors’ browsers instead. If prices or stock change often, choose Site with server."
      />
    );
  const seconds = site.storefront?.cacheSeconds ?? CACHE_SECONDS;
  const options = KEPT.some(([s]) => s === seconds) ? KEPT : [...KEPT, [seconds, `Every ${seconds} seconds`] as const];
  return (
    <ChoiceField
      label="Refresh Shopify prices and stock"
      full
      value={String(seconds)}
      options={options.map(([s, label]) => ({ value: String(s), label }))}
      hint={`How often the server asks Shopify again for a product’s price and stock. Carts always go straight to Shopify.${site.shopify?.mode === 'live' ? ' A private Storefront token, if you use one, is set on your host as SHOPIFY_STOREFRONT_PRIVATE_TOKEN, never saved with the site.' : ''}`}
      onChange={(s) => onChange({ cacheSeconds: Number(s) })}
    />
  );
}
