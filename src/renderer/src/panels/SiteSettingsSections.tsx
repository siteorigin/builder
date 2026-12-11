/**
 * The collapsible sections of Site settings' groups other than Site details (#2896): who can see the site, its crawlers,
 * AI agents and verification, its search, redirects, integrations and code, the Shopify store it sells from, how it is
 * deployed and its API endpoints, and what visitors read. Each group's body is built the first time the group shows and stays mounted while another group
 * shows, so text kept in a field (refused, unsaved) is still there when the group comes back.
 */
import { protectedDocuments } from '@shared/route-protection';
import { useMemo, type ReactNode } from 'react';
import type { SiteSettingsGroup } from '@shared/api';
import type { ProjectState } from '@shared/types';
import { DEPLOY_TARGET_HINTS, DEPLOY_TARGET_LABELS, DEPLOY_TARGETS, deployTarget } from '@shared/deploy-target';
import { applyOps, commitOps, useStore } from '../store';
import { ChoiceField, Section } from '../components/ui';
import { ENDPOINT_VARIABLES_SECTION, siteSectionShown } from '../lib/site-settings';
import { hasStorefront } from '@engine/storefront-templates';
import { asksConsent } from '@shared/integrations';
import { showsTurnstile } from '@generator/turnstile';
import { widgetHosts } from '@generator/privacy-consent';
import { StorefrontDelivery } from './Storefront';
import { SiteVisibilityFields, siteVisibilityScope } from './SiteVisibility';
import { SiteSearchFields } from './SiteSearchFields';
import { AgentDiscoveryFields, agentsScope } from './AgentDiscovery';
import { CrawlerPolicyFields, crawlersScope } from './CrawlerPolicy';
import { IntegrationFields, SiteCodeFields, VerificationFields, integrationsScope, siteCodeScope, verificationScope } from './SiteCode';
// Loaded the first time it shows (Deferred.tsx), its stylesheets kept here, where it was, in the editor's.
import { EndpointsPanel } from './Deferred';
import type { VariableTally } from './EndpointTools';
import './EndpointsPanel.css';
import './SourceModal.css';
import { ShopifySettings, shopifyScope } from './ShopifySettings';
import { RedirectsFields } from './RedirectsManager';
import { VisitorTextFields, visitorTextScope } from './VisitorText';
import { NotFoundFields, NotFoundRecoveryFields } from './NotFoundRecovery';
import { notFoundScope } from './site-details';
import './SiteStyles.css';

/** API endpoints' card while closed: how many there are, once listed. */
const NO_HOSTS: string[] = [];
const endpointsScope = (n: number | null) => (n === null ? undefined : n ? `${n} endpoint${n === 1 ? '' : 's'}` : 'None yet');

/** Environment variables' card while closed: how many still need a value on this computer, or else how many there are. */
const variablesScope = (t: VariableTally | null) =>
  !t
    ? undefined
    : t.unset
      ? `${t.unset} need${t.unset === 1 ? 's' : ''} a value`
      : t.total
        ? `${t.total} variable${t.total === 1 ? '' : 's'}`
        : 'None yet';

/** How many pages and collections ask for the password (#5515), drafts included. */
const protectedCount = (state: ProjectState): number => {
  const { pages, collections } = protectedDocuments(state);
  return pages.length + collections.length;
};

/** A group's sections, in order. `say` is the workspace's status region, for what a section changes out of sight. */
export function SiteSettingsSections({ group, say }: { group: SiteSettingsGroup; say: (text: string) => void }): ReactNode {
  const snap = useStore((s) => s.snapshot);
  // The site's own head code and CSS change in Developer mode alone (Custom code).
  const developer = useStore((s) => !!s.settings?.developerMode);
  const deploymentShown = useStore((s) => siteSectionShown('site-deployment', s));
  const endpointsShown = useStore((s) => siteSectionShown('site-endpoints', s));
  const shopifyShown = useStore((s) => siteSectionShown('site-shopify', s));
  if (!snap) return null;
  const st = snap.state;
  const { site } = st;
  const opening = snap.workspaceKey;
  const updSite = (patch: Record<string, unknown>) => void applyOps([{ type: 'site.update', ...patch }], 'Update site settings');
  // Only a site that asks for consent has something to say of it.
  const turnstile = useMemo(() => group === 'code' && asksConsent(st.site) && showsTurnstile(st), [group, st]);
  // And its embedded widgets' scripts, which wait for consent too (#5511).
  const widgets = useMemo(() => (group === 'code' && asksConsent(st.site) ? widgetHosts(st) : NO_HOSTS), [group, st]);
  // What a group is for shows when it opens; what is looked at less, or is long, waits behind its title, which says what
  // it is set to. Under the bar's group title, each section's title is the next level down.
  const section = { level: 3 } as const;
  const closed = { ...section, defaultOpen: false } as const;

  if (group === 'visibility')
    return (
      <>
        <Section title="Site visibility" id="site-visibility" {...section} scope={siteVisibilityScope(site) ?? 'Public'}>
          <SiteVisibilityFields
            site={site}
            protectedCount={protectedCount(st)}
            opening={opening}
            readOnly={!!snap.readOnly}
            onChange={(patch, label) => applyOps([{ type: 'site.update', ...patch }], label)}
          />
        </Section>

        <Section title="Crawlers" id="site-crawlers" {...section} keepMounted scope={crawlersScope(st)}>
          {/* Keyed by the project's opening: lines typed in one project are never previewed in the next. */}
          <CrawlerPolicyFields
            key={`crawlers-${opening}`}
            state={st}
            // The save's outcome, with the revision it made, goes back to the panel, so a closed path's next change waits
            // until the panel shows it (see ClosedPaths).
            onChange={(patch) => commitOps([{ type: 'site.update', ...patch }], 'Update site settings')}
          />
        </Section>

        <Section title="AI agents" id="site-agents" {...closed} scope={agentsScope(site)}>
          {/* Keyed by the project's opening: a summary typed in one project is never previewed in the next. */}
          <AgentDiscoveryFields key={`agents-${opening}`} state={st} onChange={updSite} />
        </Section>

        <Section
          title="Search engine verification"
          id="site-verification"
          {...closed}
          keepMounted
          scope={verificationScope(site) ?? 'None'}
        >
          {/* Keyed by the project's opening: a code typed in one project is never offered in the next. */}
          <VerificationFields
            key={`verification-${opening}`}
            site={site}
            onChange={(patch, label) => applyOps([{ type: 'site.update', ...patch }], label)}
          />
        </Section>
      </>
    );

  if (group === 'search')
    return (
      // The group's one section, shown whole under the group's title rather than folded under a second one.
      <div className="ssv-card" data-section="site-search" tabIndex={-1} role="region" aria-labelledby="site-settings-search">
        {/* Keyed by the project's opening: an address typed in one project is never offered in the next. */}
        <SiteSearchFields key={`search-${opening}`} state={st} onChange={updSite} />
      </div>
    );

  if (group === 'redirects')
    return (
      <div className="ssv-card" data-section="site-redirects" tabIndex={-1} role="region" aria-labelledby="site-settings-redirects">
        {/* Keyed by the project's opening: a redirect half typed in one project is never offered in the next. */}
        <RedirectsFields key={`redirects-${opening}`} state={st} problems={snap.diagnostics ?? []} revision={snap.revision} />
      </div>
    );

  if (group === 'code')
    return (
      <>
        <Section
          title="Integrations"
          id="site-integrations"
          {...section}
          keepMounted
          scope={integrationsScope(site, turnstile, widgets) ?? 'None added'}
        >
          {/* Keyed by the project's opening: a site ID typed in one project is never offered in the next. */}
          {/* Its saves report back, so an ID refused while the AI changes the site stays in its form. */}
          <IntegrationFields
            key={`integrations-${opening}`}
            site={site}
            turnstile={turnstile}
            widgets={widgets}
            onChange={(patch) => applyOps([{ type: 'site.update', ...patch }], 'Update site settings')}
          />
        </Section>

        <Section
          title="Custom code"
          id="site-code"
          {...closed}
          keepMounted
          scope={siteCodeScope(site) ?? (developer ? 'None' : 'Needs Developer mode')}
        >
          <SiteCodeFields key={`code-${opening}`} site={site} developer={developer} onChange={updSite} />
        </Section>
      </>
    );

  if (group === 'commerce')
    return shopifyShown ? (
      <Section title="Shopify" id="site-shopify" {...section} keepMounted scope={shopifyScope(site)}>
        {/* Keyed by the project's opening: a store typed in one project is never offered in the next. */}
        <ShopifySettings key={`shopify-${opening}`} />
      </Section>
    ) : null;

  if (group === 'deployment')
    return (
      <>
        {deploymentShown && (
          <Section title="Deployment" id="site-deployment" {...section} scope={DEPLOY_TARGET_LABELS[deployTarget(site)]}>
            {/* The Publish dialog's Site type is this setting, under the same name (#2798). */}
            <div id="site-deployment-type">
              <ChoiceField
                label="Site type"
                full
                value={deployTarget(site)}
                options={DEPLOY_TARGETS.map((value) => ({ value, label: DEPLOY_TARGET_LABELS[value] }))}
                hint={DEPLOY_TARGET_HINTS[deployTarget(site)]}
                onChange={(target) => updSite({ deployTarget: target })}
              />
            </div>
            {hasStorefront(site) && <StorefrontDelivery site={site} onChange={(storefront) => updSite({ storefront })} />}
          </Section>
        )}

        {endpointsShown && (
          // Keyed by the project's opening: what one project's panel had open never shows in the next. Its endpoints and
          // their environment variables are a card each, each saying what it comes to while closed.
          <EndpointsPanel
            key={`endpoints-${opening}`}
            frame={({ endpoints, variables, count, tally }) => (
              <>
                <Section title="API endpoints" id="site-endpoints" {...section} keepMounted scope={endpointsScope(count)}>
                  {endpoints}
                </Section>
                {variables && (
                  <Section
                    title="Environment variables"
                    id={ENDPOINT_VARIABLES_SECTION}
                    headId="ep-env-label"
                    {...section}
                    keepMounted
                    scope={variablesScope(tally)}
                  >
                    {variables}
                  </Section>
                )}
              </>
            )}
          />
        )}
      </>
    );

  if (group === 'text')
    return (
      <>
        <Section title="Visitor text" id="site-visitor-text" {...closed} scope={visitorTextScope(site) ?? 'Built-in wording'}>
          {/* Its saves report back, so a wording put back is said only once it has saved. */}
          <VisitorTextFields
            state={st}
            onCommit={(language, key, value) =>
              applyOps([{ type: 'site.update', visitorText: { language, text: { [key]: value } } }], 'Update site settings')
            }
          />
        </Section>

        <Section title="Not-found page" id="site-not-found" {...section} keepMounted scope={notFoundScope(site) ?? 'Built-in wording'}>
          {/* Its saves report back, so a wording put back is said only once it has saved. */}
          <NotFoundFields
            key={`not-found-${opening}`}
            state={st}
            say={say}
            onCommit={(language, key, value) =>
              applyOps([{ type: 'site.update', visitorText: { language, text: { [key]: value } } }], 'Update site settings')
            }
          >
            <NotFoundRecoveryFields
              state={st}
              onCommit={(patch) => applyOps([{ type: 'site.update', ...patch }], 'Update the not-found page')}
              onCommitAt={(patch, revision, replan) =>
                commitOps([{ type: 'site.update', ...patch }], 'Update the not-found page', undefined, revision, { replanStale: replan })
              }
            />
          </NotFoundFields>
        </Section>
      </>
    );

  return null;
}
