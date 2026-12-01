/**
 * Site settings (#2894): the workspace for the published website's own settings, opened from the rail like the SEO view,
 * with its groups listed in the sidebar and the chosen group's fields in the canvas's place. Site details is its first
 * group; the others are still in Site styles. Every way to one of its fields comes through openSiteSettings.
 */
import type { SiteDetailsField, SiteSettingsGroup } from '@shared/api';
import { CONTENT_MODE_UNLOCK } from '@shared/content-mode';
import { getState, setState, toast, useStore, type State } from '../store';
import { contentMode } from './content-mode';
import { isRemoteShell, remoteLeftTabs, shellRole } from './remote-session';

/** The workspace's groups, in the order its list shows them. */
export const SITE_SETTINGS_GROUPS: ReadonlyArray<{ id: SiteSettingsGroup; label: string; description: string }> = [
  { id: 'details', label: 'Site details', description: 'Name, search description, address, language, icons and publisher' }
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
 * Whether the editor offers Site settings now: never in Content mode (#2403), whose protection covers the site's own
 * settings, and to a live session's guest only where the role had Site details before (a viewer or a collaborator).
 */
export function siteSettingsOffered(s: Pick<State, 'snapshot' | 'remote'> = getState()): boolean {
  if (!s.snapshot || contentMode(s.snapshot)) return false;
  return !isRemoteShell(s) || remoteLeftTabs(shellRole(s)).has('site');
}

/** Why Site settings is not offered now, as the author is told when something asks for it. */
function refusal(s: Pick<State, 'snapshot' | 'remote'>): string {
  if (contentMode(s.snapshot)) return `The site’s settings are part of how it is set up. ${CONTENT_MODE_UNLOCK}`;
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
 * Site settings is not offered (see siteSettingsOffered): that is said instead. False then.
 */
export function openSiteSettings(field?: SiteDetailsField | null, opts: { group?: SiteSettingsGroup; control?: string } = {}): boolean {
  const s = getState();
  if (!s.snapshot) return false;
  if (!siteSettingsOffered(s)) {
    toast(refusal(s), 'info');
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
    // Left, another project open, or a newer request: this one is let go.
    if (asked !== request || now.workspace !== 'site' || now.snapshot?.workspaceKey !== opening) return;
    const el = document.querySelector<HTMLElement>(`.site-settings-view ${control}`);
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
