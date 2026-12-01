/**
 * The collapsible sections of Site settings' groups other than Site details (#2896): who can see the site, its crawlers,
 * AI agents and verification, its search, redirects, integrations and code, how it is deployed and its API endpoints, and
 * what visitors read. Each group's body is built the first time the group shows and stays mounted while another group
 * shows, so text kept in a field (refused, unsaved) is still there when the group comes back.
 */
import type { ReactNode } from 'react';
import type { SiteSettingsGroup } from '@shared/api';
import { DEPLOY_TARGET_HINTS, DEPLOY_TARGET_LABELS, DEPLOY_TARGETS, deployTarget } from '@shared/deploy-target';
import { redirectRecords } from '@shared/redirects';
import { applyOps, commitOps, useStore } from '../store';
import { ChoiceField, Section } from '../components/ui';
import { siteSectionShown } from '../lib/site-settings';
import { SiteVisibilityFields, siteVisibilityScope } from './SiteVisibility';
import { SiteSearchFields, siteSearchScope } from './SiteSearchFields';
import { AgentDiscoveryFields, agentsScope } from './AgentDiscovery';
import { CrawlerPolicyFields } from './CrawlerPolicy';
import { IntegrationFields, SiteCodeFields, VerificationFields, integrationsScope, siteCodeScope, verificationScope } from './SiteCode';
import { EndpointsPanel } from './EndpointsPanel';
import { RedirectsFields } from './RedirectsManager';
import { VisitorTextFields, visitorTextScope } from './VisitorText';
import { NotFoundFields, NotFoundRecoveryFields } from './NotFoundRecovery';
import { notFoundScope } from './site-details';
import './SiteStyles.css';

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** A group's sections, in order. `say` is the workspace's status region, for what a section changes out of sight. */
export function SiteSettingsSections({ group, say }: { group: SiteSettingsGroup; say: (text: string) => void }): ReactNode {
  const snap = useStore((s) => s.snapshot);
  // The site's own head code and CSS change in Developer mode alone (Custom code).
  const developer = useStore((s) => !!s.settings?.developerMode);
  const deploymentShown = useStore((s) => siteSectionShown('site-deployment', s));
  const endpointsShown = useStore((s) => siteSectionShown('site-endpoints', s));
  if (!snap) return null;
  const st = snap.state;
  const { site } = st;
  const opening = snap.workspaceKey;
  const updSite = (patch: Record<string, unknown>) => void applyOps([{ type: 'site.update', ...patch }], 'Update site settings');
  const redirectCount = redirectRecords(st).length;
  // A group with one section opens it: the group's heading and the section's would otherwise be two doors to one room.
  const only = group === 'search' || group === 'redirects';
  const section = { defaultOpen: only, level: 4 } as const;

  if (group === 'visibility')
    return (
      <>
        <Section title="Site visibility" id="site-visibility" {...section} scope={siteVisibilityScope(site)}>
          <SiteVisibilityFields site={site} opening={opening} readOnly={!!snap.readOnly} onChange={(patch, label) => applyOps([{ type: 'site.update', ...patch }], label)} />
        </Section>

        <Section title="Crawlers" id="site-crawlers" {...section} keepMounted>
          {/* Keyed by the project's opening: lines typed in one project are never previewed in the next. */}
          <CrawlerPolicyFields key={`crawlers-${opening}`} state={st} onChange={updSite} />
        </Section>

        <Section title="AI agents" id="site-agents" {...section} scope={agentsScope(site)}>
          {/* Keyed by the project's opening: a summary typed in one project is never previewed in the next. */}
          <AgentDiscoveryFields key={`agents-${opening}`} state={st} onChange={updSite} />
        </Section>

        <Section title="Search engine verification" id="site-verification" {...section} keepMounted scope={verificationScope(site)}>
          {/* Keyed by the project's opening: a code typed in one project is never offered in the next. */}
          <VerificationFields key={`verification-${opening}`} site={site} onChange={(patch, label) => applyOps([{ type: 'site.update', ...patch }], label)} />
        </Section>
      </>
    );

  if (group === 'search')
    return (
      <Section title="Site search" id="site-search" {...section} keepMounted scope={siteSearchScope(site)}>
        {/* Keyed by the project's opening: an address typed in one project is never offered in the next. */}
        <SiteSearchFields key={`search-${opening}`} state={st} onChange={updSite} />
      </Section>
    );

  if (group === 'redirects')
    return (
      <Section title="Redirects" id="site-redirects" {...section} keepMounted scope={redirectCount ? plural(redirectCount, 'redirect', 'redirects') : undefined}>
        {/* Keyed by the project's opening: a redirect half typed in one project is never offered in the next. */}
        <RedirectsFields key={`redirects-${opening}`} state={st} problems={snap.diagnostics ?? []} revision={snap.revision} />
      </Section>
    );

  if (group === 'code')
    return (
      <>
        <Section title="Integrations" id="site-integrations" {...section} keepMounted scope={integrationsScope(site)}>
          {/* Keyed by the project's opening: a site ID typed in one project is never offered in the next. */}
          {/* Its saves report back, so an ID refused while the AI changes the site stays in its form. */}
          <IntegrationFields key={`integrations-${opening}`} site={site} onChange={(patch) => applyOps([{ type: 'site.update', ...patch }], 'Update site settings')} />
        </Section>

        <Section title="Custom code" id="site-code" {...section} keepMounted scope={siteCodeScope(site)}>
          <SiteCodeFields key={`code-${opening}`} site={site} developer={developer} onChange={updSite} />
        </Section>
      </>
    );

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
          </Section>
        )}

        {endpointsShown && (
          <Section title="API endpoints" id="site-endpoints" {...section} keepMounted>
            {/* Keyed by the project's opening: what one project's panel had open never shows in the next. */}
            <EndpointsPanel key={`endpoints-${opening}`} />
          </Section>
        )}
      </>
    );

  if (group === 'text')
    return (
      <>
        <Section title="Visitor text" id="site-visitor-text" {...section} scope={visitorTextScope(site)}>
          {/* Its saves report back, so a wording put back is said only once it has saved. */}
          <VisitorTextFields state={st} onCommit={(language, key, value) => applyOps([{ type: 'site.update', visitorText: { language, text: { [key]: value } } }], 'Update site settings')} />
        </Section>

        <Section title="Not-found page" id="site-not-found" {...section} keepMounted scope={notFoundScope(site)}>
          {/* Its saves report back, so a wording put back is said only once it has saved. */}
          <NotFoundFields key={`not-found-${opening}`} state={st} say={say} onCommit={(language, key, value) => applyOps([{ type: 'site.update', visitorText: { language, text: { [key]: value } } }], 'Update site settings')} />
          <NotFoundRecoveryFields
            state={st}
            onCommit={(patch) => applyOps([{ type: 'site.update', ...patch }], 'Update the not-found page')}
            onCommitAt={(patch, revision, replan) => commitOps([{ type: 'site.update', ...patch }], 'Update the not-found page', undefined, revision, { replanStale: replan })}
          />
        </Section>
      </>
    );

  return null;
}
