/**
 * Site settings (#2894, #2896): the workspace for the published website's own settings, opened from the rail like the SEO
 * view, with its groups listed in the sidebar and the chosen group's fields in the canvas's place. Project (#2897) holds
 * what is the project's alone and never reaches the website: its brief, its handover note and the design lock. Every way
 * to one of its fields or sections comes through openSiteSettings.
 */
import type { EditorDestination, ProjectSettingsField, SiteDetailsField, SiteSettingsGroup, SiteSettingsSection } from '@shared/api';
import { CONTENT_MODE_UNLOCK } from '@shared/content-mode';
import { choosesDeployTarget, runsOnNode } from '@shared/deploy-target';
import { SITE_DEPLOYMENT_ALONE, SITE_SETTINGS_GROUP_LIST, SITE_SETTINGS_SECTION_NAMES, siteSettingsGroupOf } from '@shared/site-settings';
import { getState, setState, toast, useStore, type State } from '../store';
import { openSection } from './open-section';
import { canSetContentMode, contentMode } from './content-mode';
import { remoteLeftTabs, viewRole } from './remote-session';

/** The workspace's groups, in the order its list shows them. */
export const SITE_SETTINGS_GROUPS = SITE_SETTINGS_GROUP_LIST;

/** The control each Site details field is reached by (see SiteDetailsFields): a site image's card, by its first button. */
export const SITE_DETAILS_CONTROLS: Record<SiteDetailsField, string> = {
  name: '#site-name',
  description: '#site-description',
  // The first of the name fields for the site's other languages.
  siteText: '[id^="site-name-"]',
  baseUrl: '#site-public-url',
  // The picker's button, or the field its code is typed in.
  language: '#site-language',
  // The chosen direction: the radio group's one tab stop.
  direction: '#site-direction [aria-checked="true"]',
  languageSwitcher: '#site-language-switcher',
  languageSelector: '#site-language-selector',
  favicon: '#site-favicon button',
  socialImage: '#site-social-image button',
  identity: '#site-identity-kind',
  publisherUrl: '#site-identity-url',
  logo: '#site-identity-logo button',
  sameAs: '#site-identity-profiles'
};

type OtherSiteField = Exclude<Extract<EditorDestination, { kind: 'site' }>['field'], SiteDetailsField>;

/** The section each other site setting is in, and the control inside it that the setting is reached by (see the sections). */
export const SITE_SECTION_CONTROLS: Record<OtherSiteField, { section: SiteSettingsSection; focus: string | string[] }> = {
  privacyConsent: { section: 'site-integrations', focus: '#site-privacy-consent' },
  llmsTxt: { section: 'site-agents', focus: '#site-llms-txt' },
  webmcp: { section: 'site-agents', focus: '#site-webmcp' },
  // The switch, or its row while the switch is held (a project open read-only).
  noindex: { section: 'site-visibility', focus: ['#site-noindex:not(:disabled)', '#site-noindex-row'] },
  // The chosen mode's option: the radio group's one tab stop.
  visibility: { section: 'site-visibility', focus: '#site-visibility-mode [aria-checked="true"]' },
  crawlerPolicy: { section: 'site-crawlers', focus: '#site-crawler-preset' },
  // The first redirect with a problem, by its Edit button.
  redirects: { section: 'site-redirects', focus: '.so-redirect:is(.has-error, .has-warning) .so-redirect-edit' },
  search: { section: 'site-search', focus: '#site-search-endpoint' },
  notFound: { section: 'site-not-found', focus: '#site-not-found-preview' },
  headCode: { section: 'site-code', focus: '#site-head-code' },
  verification: { section: 'site-verification', focus: '#site-verification-google' }
};

/**
 * The control each of the Project group's fields is reached by (see ProjectSettingsFields), the first that can take
 * focus: the design lock's switch waits while the project can't save it, and its row, which says why, is reached then.
 */
export const PROJECT_SETTINGS_CONTROLS: Record<ProjectSettingsField, string | string[]> = {
  projectName: '#project-name',
  description: '#project-summary',
  notes: '#project-notes',
  handover: '#project-handover',
  contentMode: ['#project-content-mode:not(:disabled)', '#project-content-mode-row'],
  publishPostsLive: ['#project-publish-posts-live:not(:disabled)', '#project-publish-posts-live-row'],
  backups: ['#project-backup-choose:not(:disabled)', '#project-backups-row']
};

/** The control Deployment is reached by: the chosen Site type's option, the radio group's one tab stop. */
export const SITE_TYPE_CONTROL = '#site-deployment-type [aria-checked="true"]';

/**
 * Whether the editor offers the website's own groups now (every group but Project): never in Content mode (#2403), whose
 * protection covers the site's own settings, and to a live session's guest only where the role had Site details before
 * (a viewer or a collaborator).
 */
function siteGroupsOffered(s: Pick<State, 'snapshot' | 'remote'>): boolean {
  if (!s.snapshot || contentMode(s.snapshot)) return false;
  // A guest's role, or a copy editor's the author views the editor as (#5206).
  const role = viewRole(s);
  return !role || remoteLeftTabs(role).has('site');
}

/** Why Content mode offers none of the website's own groups (#2403), as the author is told when something asks for one. */
export const SITE_SETTINGS_CONTENT_MODE = `The site’s settings are part of how it is set up. ${CONTENT_MODE_UNLOCK}`;

/** Why `group` (or the workspace, with none) is not offered now, as the author is told when something asks for it. */
function refusal(s: Pick<State, 'snapshot' | 'remote'>, group: SiteSettingsGroup | null): string {
  if (group !== 'project' && contentMode(s.snapshot)) return SITE_SETTINGS_CONTENT_MODE;
  if (group === 'project') return 'The project’s brief and handover note are the host’s.';
  return 'Site settings are the host’s to change.';
}

/**
 * Whether Site settings shows `section` now: API endpoints with Developer mode on, Deployment then, for a site built as
 * a Node.js server or for one connected to a Shopify store, neither (nor Shopify) for a guest in someone else's project
 * (the host's own); every other section always.
 */
export function siteSectionShown(section: SiteSettingsSection, s: Pick<State, 'remote' | 'settings' | 'snapshot'> = getState()): boolean {
  // The store is tested and its tokens kept on the project's own computer (#3218), so a guest never has it.
  if (section === 'site-shopify') return s.remote.phase !== 'admitted';
  if (section !== 'site-deployment' && section !== 'site-endpoints') return true;
  if (s.remote.phase === 'admitted') return false;
  if (s.settings?.developerMode) return true;
  return (
    section === 'site-deployment' &&
    !!s.snapshot &&
    (runsOnNode(s.snapshot.state.site) || choosesDeployTarget(s.snapshot.state.site, false))
  );
}

/**
 * A group as the editor names it now: Deployment alone while its API endpoints wait for Developer mode, so its row and
 * heading never promise a section that is not there.
 */
export function namedSiteSettingsGroup<G extends { id: SiteSettingsGroup; label: string; description: string }>(
  g: G,
  endpoints: boolean
): G {
  return g.id === 'deployment' && !endpoints ? { ...g, ...SITE_DEPLOYMENT_ALONE } : g;
}

/**
 * The groups the editor offers now, in the list's order. The website's own (see siteGroupsOffered): Site details always,
 * another while one of its sections shows (see siteSectionShown). Project: only in this computer's own project, Content
 * mode or not, so a guest never has it (#2897).
 */
export function siteSettingsGroups(s: Pick<State, 'snapshot' | 'remote' | 'settings'> = getState()): SiteSettingsGroup[] {
  const snap = s.snapshot;
  if (!snap) return [];
  const site = siteGroupsOffered(s);
  const project = !viewRole(s) && canSetContentMode(snap);
  return SITE_SETTINGS_GROUPS.filter((g) =>
    g.id === 'project' ? project : site && (g.id === 'details' || g.sections.some((x) => siteSectionShown(x, s)))
  ).map((g) => g.id);
}

/** Whether the editor offers Site settings now: any of its groups (see siteSettingsGroups). */
export const siteSettingsOffered = (s: Pick<State, 'snapshot' | 'remote' | 'settings'> = getState()): boolean =>
  siteSettingsGroups(s).length > 0;

/** Whether Site settings lists `group` now (see siteSettingsGroups). */
export const siteSettingsGroupShown = (
  group: SiteSettingsGroup,
  s: Pick<State, 'remote' | 'settings' | 'snapshot'> = getState()
): boolean => siteSettingsGroups(s).includes(group);

/** Why `section` is not shown now, as the author is told when something asks for it. */
export function sectionRefusal(section: SiteSettingsSection, s: Pick<State, 'remote'>): string {
  const name = SITE_SETTINGS_SECTION_NAMES[section];
  if (s.remote.phase === 'admitted') return `${name} is set on the project’s own computer.`;
  if (section === 'site-deployment')
    return 'Where the website is deployed is set in Site settings with Developer mode on, in App settings > General.';
  return `${name} shows in Site settings with Developer mode on, in App settings > General.`;
}

/** Frames to wait for the workspace to show a field (built the first time it shows), before giving up quietly. */
const REVEAL_FRAMES = 60;
/** Frames to wait, its heading focused, for a section to load its code and be built again with it (panels/Deferred.tsx). */
const LOAD_FRAMES = 600;
/** Frames a section may stay open without its control before the control is given up for the section's own heading. */
const CONTROL_FRAMES = 12;
/** The newest request to show a field: an older one still waiting for its field gives way to it. */
let request = 0;
// Leaving Site settings, however it is left (the rail, Escape, another project), lets go of a request still waiting: a
// visit begun later never takes focus for one asked before it.
useStore.subscribe((s, prev) => {
  if (prev.workspace === 'site' && s.workspace !== 'site') request++;
});

/**
 * Open Site settings at `group` (or the group `section` is in), with `field` or a control of `section` scrolled into view and
 * focused once it shows, closing a dialog that asked. A `section` with no control named has its own heading focused, and
 * is opened first. `control` may list several, the first that shows taking focus. What is selected or typed on the page is
 * left as it is: the page waits under the workspace. Nothing opens where the group asked for is not offered (the website's
 * own groups, or Project; see siteSettingsGroups), where Site settings is not at all, or for a section not shown (see
 * siteSectionShown): that is said instead. False then. `fold` names a card the section's code builds beside its own
 * (API endpoints' Environment variables): it is opened and searched in place of the section's, once it is built. `add`
 * starts a new redirect from that old address, in Redirects (#5795).
 */
/**
 * Said on the window as Chat opens API endpoints (#3062): the panel, which stays built once shown, reads its endpoints
 * and variables again, so a name the AI declared since shows, with whether it has a local value.
 */
export const ENDPOINTS_SHOWN = 'siteorigin:endpoints-shown';

/** The card beside API endpoints' own in Site settings that holds their environment variables (panels/EndpointsPanel). */
export const ENDPOINT_VARIABLES_SECTION = 'site-endpoint-variables';

/**
 * Site settings' API endpoints, at their environment variables, where the author types each local value (#3062): read
 * again first, and their card opened at its heading. For Chat.
 */
export function openApiEndpoints(): boolean {
  if (typeof window !== 'undefined') window.dispatchEvent(new Event(ENDPOINTS_SHOWN));
  return openSiteSettings(null, { section: 'site-endpoints', fold: ENDPOINT_VARIABLES_SECTION });
}

export function openSiteSettings(
  field?: SiteDetailsField | null,
  opts: { group?: SiteSettingsGroup; section?: SiteSettingsSection; control?: string | string[]; fold?: string; add?: string } = {}
): boolean {
  const s = getState();
  if (!s.snapshot) return false;
  const { section } = opts;
  const group = opts.group ?? (section ? siteSettingsGroupOf(section) : field ? 'details' : null);
  const offered = siteSettingsGroups(s);
  if (group === 'project' ? !offered.includes('project') : group ? !siteGroupsOffered(s) : !offered.length) {
    toast(refusal(s, group), 'info');
    return false;
  }
  if (section && !siteSectionShown(section, s)) {
    toast(sectionRefusal(section, s), 'info');
    return false;
  }
  setState({ modal: null, leftTab: 'site', siteSettingsGroup: group ?? s.siteSettingsGroup });
  const control = opts.control ?? (field ? SITE_DETAILS_CONTROLS[field] : null);
  const asked = ++request;
  if (!control && !section) return true;
  const opening = s.snapshot.workspaceKey;
  let frames = 0;
  // Focus put on a section's heading while the section loads its code.
  let landed = false;
  const step = () => {
    const now = getState();
    // Left, another project open, a newer request, or the group or section gone (access lost): this one is let go.
    if (
      asked !== request ||
      now.workspace !== 'site' ||
      now.snapshot?.workspaceKey !== opening ||
      (group && !siteSettingsGroups(now).includes(group)) ||
      (section && !siteSectionShown(section, now))
    )
      return;
    const view = document.querySelector<HTMLElement>('.site-settings-view');
    const box = section ? view?.querySelector<HTMLElement>(`[data-section="${section}"]`) : view;
    // A card the section's code builds beside its own (API endpoints' environment variables): opened and landed in
    // instead, once it is there.
    const beside = opts.fold ? (view?.querySelector<HTMLElement>(`[data-section="${opts.fold}"]`) ?? null) : null;
    // The first of the controls asked for that shows, a fold it waits in (Site details' Multiple languages) opened first.
    const find = (within: HTMLElement) =>
      (typeof control === 'string' ? [control] : (control ?? []))
        .map((c) => within.querySelector<HTMLElement>(c))
        .find((e) => {
          for (let fold = e?.closest('details:not([open])'); fold; fold = fold.parentElement?.closest('details:not([open])'))
            (fold as HTMLDetailsElement).open = true;
          return e && e.getClientRects().length;
        }) ?? null;
    let el: HTMLElement | null = null;
    // A section whose body is still loading its code (API endpoints, the first time; panels/Deferred.tsx).
    let loading = false;
    if (section && box && box.getClientRects().length && (!opts.fold || beside)) {
      const within = beside ?? box;
      // Its body opens once it is built (a group is built the first time it shows): asked again until the control is there.
      // The control is named too, so a long list that leaves rows out of the page (Redirects) puts its row in.
      openSection(beside ? opts.fold! : section, {
        scroll: false,
        ...(typeof control === 'string' ? { focus: control } : {}),
        ...(opts.add !== undefined ? { add: { value: opts.add, request: asked } } : {})
      });
      // A group's one section has no fold of its own (Site search, Redirects): its card, named by the group's title,
      // stands for it.
      const fold = within.querySelector<HTMLElement>('.section-head');
      const head = fold ?? within;
      el = control ? find(within) : head;
      // Waited for, the control asked for coming with it.
      loading = !!box.querySelector('.dialog-loading[role="status"]');
      if (
        (!el || !el.getClientRects().length) &&
        control &&
        frames >= CONTROL_FRAMES &&
        !loading &&
        (!fold || fold.getAttribute('aria-expanded') === 'true')
      )
        el = head;
    } else if (!section && box && control) el = find(box);
    // Its heading focused while its code loads, a section is built again as the code comes, with a heading of its own:
    // focus that fell to the page with the old heading goes to the new one, and focus the author moved on stays there.
    if (landed && (loading || document.activeElement !== document.body)) {
      if (!loading) return;
    } else if (el && el.getClientRects().length) {
      el.scrollIntoView({ block: 'center', behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
      el.focus({ preventScroll: true });
      // A dialog closing may still hold the editor inert for a frame: focus is tried again until it lands.
      if (document.activeElement === el) {
        if (!loading) return;
        landed = true;
      }
    }
    if (++frames < (landed ? LOAD_FRAMES : REVEAL_FRAMES)) requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
  return true;
}

/**
 * Show `section` open, in its group, without moving focus: before a field kept in it (refused text the author returns to
 * with Keep editing) takes focus itself. Nothing where Site settings or the section is not offered.
 */
export function revealSiteSection(section: SiteSettingsSection): void {
  const s = getState();
  if (!siteGroupsOffered(s) || !siteSectionShown(section, s)) return;
  setState({ leftTab: 'site', siteSettingsGroup: siteSettingsGroupOf(section) });
  let frames = 0;
  const step = () => {
    const box = document.querySelector<HTMLElement>(`.site-settings-view [data-section="${section}"]`);
    if (box) openSection(section, { scroll: false });
    if (!(box && box.querySelector('.section-head[aria-expanded="true"]')) && ++frames < REVEAL_FRAMES) requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
}

/** Open Site settings' Project group (#2897) at `field`, or at its heading with none. */
export const openProjectSettings = (field?: ProjectSettingsField | null): boolean =>
  openSiteSettings(null, { group: 'project', control: field ? PROJECT_SETTINGS_CONTROLS[field] : '#site-settings-project' });
