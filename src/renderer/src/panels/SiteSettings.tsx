/**
 * The Site settings workspace (#2894): its groups listed in the sidebar (SiteSettingsPanel) and their fields in the
 * canvas's place (SiteSettingsView), one after the other, as the SEO view has its list and its view. Choosing a group
 * in the list brings it into view. The page stays loaded under it, out of reach, as it was.
 */
import { useEffect, useLayoutEffect, useRef, type ReactNode } from 'react';
import { Settings2, X } from 'lucide-react';
import { leaveSiteSettings, useStore } from '../store';
import { activeWorkspace } from '../lib/workspace';
import { leaveField } from '../lib/leave-field';
import { openSiteSettings, SITE_SETTINGS_GROUPS, siteSettingsGroups } from '../lib/site-settings';
import { SiteDetailsFields } from './SiteDetails';
import { siteDetailsScope } from './site-details';
import { ProjectSettingsFields } from './ProjectSettings';
import './SiteSettings.css';

/** The groups offered now (see siteSettingsGroups), in the list's order. */
const useShownGroups = () => {
  const offered = useStore((s) => siteSettingsGroups(s).join(' '));
  return SITE_SETTINGS_GROUPS.filter((g) => offered.split(' ').includes(g.id));
};

/** What each group says about itself under its heading. */
const GROUP_DESCRIPTIONS: Record<string, string> = {
  details: 'The website’s own name and description, where it is published, its language, the pictures browsers and link previews show for it, and who publishes it.',
  project: 'Private to this project and never part of the website: what it is for, the notes the AI reads on every request, the note for whoever it is handed to, and whether its design is locked.'
};

/** The workspace's groups, in the sidebar. Choosing one shows it, at its heading. */
export function SiteSettingsPanel() {
  // Where the site lives, or who publishes it, under Site details' name once it is set (see siteDetailsScope).
  const scope = useStore((s) => (s.snapshot ? siteDetailsScope(s.snapshot.state.site) : undefined));
  const groups = useShownGroups();
  return (
    <div className="site-settings-panel">
      <div className="panel-head">
        <h3>Site settings</h3>
      </div>
      <nav className="ssg-list" aria-label="Site settings groups">
        {groups.map((g) => (
          <button key={g.id} type="button" className="ssg-row" data-group={g.id} onClick={() => openSiteSettings(null, { group: g.id, control: `#site-settings-${g.id}` })}>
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
  const groups = useShownGroups();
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
        {groups.map((g) => (
          <div key={g.id} className="ssv-group" role="group" aria-labelledby={`site-settings-${g.id}`} data-group={g.id}>
            <h3 className="ssv-group-title" id={`site-settings-${g.id}`} tabIndex={-1}>
              {g.label}
            </h3>
            <p className="ssv-group-description">{GROUP_DESCRIPTIONS[g.id]}</p>
            {GROUP_FIELDS[g.id]()}
          </div>
        ))}
      </div>
    </section>
  );
}

/** Each group's fields. */
const GROUP_FIELDS: Record<string, () => ReactNode> = {
  details: () => <SiteDetailsFields />,
  project: () => <ProjectSettingsFields />
};
