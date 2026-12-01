/**
 * The Site settings workspace (#2894): its groups listed in the sidebar (SiteSettingsPanel) and the chosen group's
 * fields in the canvas's place (SiteSettingsView), as the SEO view has its list and its view. The page stays loaded
 * under it, out of reach, as it was.
 */
import { useEffect, useLayoutEffect, useRef } from 'react';
import { Settings2, X } from 'lucide-react';
import { leaveSiteSettings, useStore } from '../store';
import { activeWorkspace } from '../lib/workspace';
import { leaveField } from '../lib/leave-field';
import { openSiteSettings, SITE_SETTINGS_GROUPS } from '../lib/site-settings';
import { SiteDetailsFields } from './SiteDetails';
import { siteDetailsScope } from './site-details';
import './SiteSettings.css';

/** The group shown: Site details, the one group so far. */
const SHOWN = SITE_SETTINGS_GROUPS[0];

/** The workspace's groups, in the sidebar. Choosing one shows it, at its heading. */
export function SiteSettingsPanel() {
  // Where the site lives, or who publishes it, under Site details' name once it is set (see siteDetailsScope).
  const scope = useStore((s) => (s.snapshot ? siteDetailsScope(s.snapshot.state.site) : undefined));
  return (
    <div className="site-settings-panel">
      <div className="panel-head">
        <h3>Site settings</h3>
      </div>
      <nav className="ssg-list" aria-label="Site settings groups">
        {SITE_SETTINGS_GROUPS.map((g) => (
          <button key={g.id} type="button" className="ssg-row" aria-current={g.id === SHOWN.id ? 'true' : undefined} onClick={() => openSiteSettings(null, { group: g.id, control: `#site-settings-${g.id}` })}>
            <span className="ssg-label">{g.label}</span>
            <span className="ssg-description">{(g.id === 'details' && scope) || g.description}</span>
          </button>
        ))}
      </nav>
    </div>
  );
}

/** The chosen group's fields, in the canvas's place. */
export function SiteSettingsView({ shown }: { shown: boolean }) {
  const root = useRef<HTMLElement>(null);
  // A field with focus as the workspace goes (Escape from a switch, another rail button) is left first, as a click away
  // would leave it, so what it holds is saved, or kept as refused, by its own control.
  useEffect(
    () =>
      useStore.subscribe((s, prev) => {
        if (activeWorkspace(prev) === 'site' && activeWorkspace(s) !== 'site') leaveField(root.current);
      }),
    []
  );
  useLayoutEffect(() => {
    const at = document.activeElement;
    if (!shown && at instanceof HTMLElement && root.current?.contains(at)) at.blur();
  }, [shown]);
  return (
    <section className="site-settings-view" aria-label="Site settings" ref={root}>
      <div className="ssv-bar">
        <Settings2 aria-hidden="true" />
        <h2 className="ssv-title">Site settings</h2>
        <button
          className="btn btn-sm ssv-leave"
          title="Leave Site settings and return to the page (Esc)"
          aria-keyshortcuts="Escape"
          onClick={() => {
            leaveSiteSettings();
            // Focus lands on the rail's button, where the workspace opens from, not on the page.
            requestAnimationFrame(() => document.querySelector<HTMLElement>('.rail [data-rail="site"]')?.focus());
          }}
        >
          <X aria-hidden="true" />
          Close
        </button>
      </div>
      <div className="ssv-scroll panel-body">
        <div className="ssv-group" role="group" aria-labelledby={`site-settings-${SHOWN.id}`}>
          <h3 className="ssv-group-title" id={`site-settings-${SHOWN.id}`} tabIndex={-1}>
            {SHOWN.label}
          </h3>
          <p className="ssv-group-description">The website’s own name and description, where it is published, its language, the pictures browsers and link previews show for it, and who publishes it.</p>
          <SiteDetailsFields />
        </div>
      </div>
    </section>
  );
}
