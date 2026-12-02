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
import { isRemoteShell } from '../lib/remote-session';
import { ChoiceField, SwitchRow } from '../components/ui';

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
  const guest = useStore(isRemoteShell);
  if (!hasStorefront(state.site)) return null;
  return (
    <section className="pages-collections" aria-labelledby="pages-storefront-head" data-testid="pages-storefront">
      <h4 id="pages-storefront-head">Shopify storefront</h4>
      {guest && <p className="pages-collections-note">Only the host can change the storefront’s templates.</p>}
      <ul>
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
                  <span className="pages-collection-path">/{CATALOGUE_FOLDERS[kind]}/…</span>
                </span>
              </span>
              {!guest && (
                <div className="pages-collection-buttons">
                  <button type="button" className="btn btn-sm" data-testid={`edit-template-${kind}`} aria-label={`Edit the ${TEMPLATE_NAMES[kind]}`} onClick={() => void editTemplate(state, kind)}>
                    Edit template
                  </button>
                </div>
              )}
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}

const KEPT: ReadonlyArray<[seconds: number, label: string]> = [
  [0, 'Not at all'],
  [CACHE_SECONDS, '30 seconds'],
  [60, '1 minute'],
  [300, '5 minutes']
];

/** How the website makes its product and collection pages, for the way it is built. */
export function StorefrontDelivery({ site, onChange }: { site: SiteDoc; onChange: (patch: { cacheSeconds?: number; prerender?: boolean }) => void }) {
  if (!runsOnNode(site))
    return (
      <SwitchRow
        checked={site.storefront?.prerender !== false}
        onChange={(prerender) => onChange({ prerender })}
        label="Build product and collection pages"
        hint="Search engines then find each with its own title and price. A product added later shows in the visitor’s browser until you publish again. For a busy shop, choose Site with server: every page is up to date on each visit."
      />
    );
  const seconds = site.storefront?.cacheSeconds ?? CACHE_SECONDS;
  const options = KEPT.some(([s]) => s === seconds) ? KEPT : [...KEPT, [seconds, `${seconds} seconds`] as const];
  return (
    <ChoiceField
      label="Keep store answers"
      full
      value={String(seconds)}
      options={options.map(([s, label]) => ({ value: String(s), label }))}
      hint="How long the server shows a product’s price and stock before it asks Shopify again. Carts are never kept. Set SHOPIFY_STOREFRONT_PRIVATE_TOKEN on your host to ask with the store’s private token."
      onChange={(s) => onChange({ cacheSeconds: Number(s) })}
    />
  );
}
