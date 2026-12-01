/**
 * Site settings (#2894): the workspace for the published website's own settings, opened from the rail like the SEO view,
 * with its groups listed in the sidebar and the chosen group's fields in the canvas's place. Site details is its first
 * group; the others are still in Site styles. Project (#2897) holds what is the project's alone and never reaches the
 * website: its brief, its handover note and the design lock. Every way to one of its fields comes through openSiteSettings.
 */
import type { ProjectSettingsField, SiteDetailsField, SiteSettingsGroup } from '@shared/api';
import { CONTENT_MODE_UNLOCK } from '@shared/content-mode';
import { getState, setState, toast, useStore, type State } from '../store';
import { canSetContentMode, contentMode } from './content-mode';
import { isRemoteShell, remoteLeftTabs, shellRole } from './remote-session';

/** The workspace's groups, in the order its list shows them. */
export const SITE_SETTINGS_GROUPS: ReadonlyArray<{ id: SiteSettingsGroup; label: string; description: string }> = [
  { id: 'details', label: 'Site details', description: 'Name, search description, address, language, icons and publisher' },
  { id: 'project', label: 'Project', description: 'Summary, AI working notes, handover and design lock. Private, not on the website' }
];

/** The control each Site details field is reached by (see SiteDetailsFields): a site image's card, by its first button. */
export const SITE_DETAILS_CONTROLS: Record<SiteDetailsField, string> = {
  name: '#site-name',
  description: '#site-description',
  baseUrl: '#site-public-url',
  language: 'input.ss-lang',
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

/**
 * The control each of the Project group's fields is reached by (see ProjectSettingsFields), the first that can take
 * focus: the design lock's switch waits while the project can't save it, and its row, which says why, is reached then.
 */
export const PROJECT_SETTINGS_CONTROLS: Record<ProjectSettingsField, string | string[]> = {
  description: '#project-summary',
  notes: '#project-notes',
  handover: '#project-handover',
  contentMode: ['#project-content-mode:not(:disabled)', '#project-content-mode-row']
};

/**
 * The groups the editor offers now. Site details: never in Content mode (#2403), whose protection covers the site's own
 * settings, and to a live session's guest only where the role had Site details before (a viewer or a collaborator).
 * Project: only in this computer's own project, Content mode or not, so a guest never has it (#2897).
 */
export function siteSettingsGroups(s: Pick<State, 'snapshot' | 'remote'> = getState()): SiteSettingsGroup[] {
  const snap = s.snapshot;
  if (!snap) return [];
  const remote = isRemoteShell(s);
  const out: SiteSettingsGroup[] = [];
  if (!contentMode(snap) && (!remote || remoteLeftTabs(shellRole(s)).has('site'))) out.push('details');
  if (!remote && canSetContentMode(snap)) out.push('project');
  return out;
}

/** Whether the editor offers Site settings now: any of its groups (see siteSettingsGroups). */
export const siteSettingsOffered = (s: Pick<State, 'snapshot' | 'remote'> = getState()): boolean => siteSettingsGroups(s).length > 0;

/** Why `group` (or the workspace, with none) is not offered now, as the author is told when something asks for it. */
function refusal(s: Pick<State, 'snapshot' | 'remote'>, group: SiteSettingsGroup | null): string {
  if (group !== 'project' && contentMode(s.snapshot)) return `The site’s settings are part of how it is set up. ${CONTENT_MODE_UNLOCK}`;
  if (group === 'project') return 'The project’s brief and handover note are the host’s.';
  return 'Site settings are the host’s to change.';
}

/** Frames to wait for the workspace to show a field (built the first time it shows), before giving up quietly. */
const REVEAL_FRAMES = 60;
/** The newest request to show a field: an older one still waiting for its field gives way to it. */
let request = 0;
// Leaving Site settings, however it is left (the rail, Escape, another project), lets go of a request still waiting: a
// visit begun later never takes focus for one asked before it.
useStore.subscribe((s, prev) => {
  if (prev.workspace === 'site' && s.workspace !== 'site') request++;
});

/**
 * Open Site settings at `group`, with `field` scrolled into view and focused once it shows, closing a dialog that asked.
 * What is selected or typed on the page is left as it is: the page waits under the workspace. Nothing opens where
 * the group asked for (Site details for a field of its own) is not offered, or where Site settings is not at all (see
 * siteSettingsGroups): that is said instead. False then.
 */
export function openSiteSettings(field?: SiteDetailsField | null, opts: { group?: SiteSettingsGroup; control?: string | string[] } = {}): boolean {
  const s = getState();
  if (!s.snapshot) return false;
  const group = opts.group ?? (field ? 'details' : null);
  const offered = siteSettingsGroups(s);
  if (group ? !offered.includes(group) : !offered.length) {
    toast(refusal(s, group), 'info');
    return false;
  }
  setState({ modal: null, leftTab: 'site' });
  const control = opts.control ?? (field ? SITE_DETAILS_CONTROLS[field] : null);
  const asked = ++request;
  if (!control) return true;
  const opening = s.snapshot.workspaceKey;
  let frames = 0;
  const step = () => {
    const now = getState();
    // Left, another project open, a newer request, or the group no longer offered: this one is let go.
    if (asked !== request || now.workspace !== 'site' || now.snapshot?.workspaceKey !== opening || (group && !siteSettingsGroups(now).includes(group))) return;
    const el = (typeof control === 'string' ? [control] : control).map((c) => document.querySelector<HTMLElement>(`.site-settings-view ${c}`)).find((e) => e && e.getClientRects().length) ?? null;
    if (el && el.getClientRects().length) {
      el.scrollIntoView({ block: 'center', behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
      el.focus({ preventScroll: true });
      // A dialog closing may still hold the editor inert for a frame: focus is tried again until it lands.
      if (document.activeElement === el) return;
    }
    if (++frames < REVEAL_FRAMES) requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
  return true;
}

/** Open Site settings' Project group (#2897) at `field`, or at its heading with none. */
export const openProjectSettings = (field?: ProjectSettingsField | null): boolean => openSiteSettings(null, { group: 'project', control: field ? PROJECT_SETTINGS_CONTROLS[field] : '#site-settings-project' });
