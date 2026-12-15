/**
 * The Site settings workspace (#2894, #2896, #2897): its groups listed in the sidebar (SiteSettingsPanel) and the chosen group's
 * fields in the canvas's place (SiteSettingsView), as the SEO view has its list and its view. The page stays loaded
 * under it, out of reach, as it was.
 */
import { memo, useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import {
  AppWindow,
  ArrowRightLeft,
  Eye,
  Lock,
  MessageSquareText,
  NotebookPen,
  PlugZap,
  SearchCode,
  Server,
  Settings2,
  ShoppingBag
} from 'lucide-react';
import type { SiteSettingsGroup } from '@shared/api';
import { SITE_SETTINGS_KIND_NAMES, type SiteSettingsKind } from '@shared/site-settings';
import { getState, useStore } from '../store';
import { activeWorkspace, closeDestination } from '../lib/workspace';
import { closeWorkspace } from '../lib/actions';
import { leaveField } from '../lib/leave-field';
import { contentMode } from '../lib/content-mode';
import { namedSiteSettingsGroup, openSiteSettings, SITE_SETTINGS_GROUPS, siteSectionShown, siteSettingsGroups } from '../lib/site-settings';
import { SiteDetailsFields } from './SiteDetails';
import { ProjectSettingsFields } from './ProjectSettings';
import { SiteSettingsSections } from './SiteSettingsSections';
import { siteDetailsScope } from './site-details';
import { siteVisibilityScope } from './SiteVisibility';
import { Tooltip } from '../components/Tooltip';
import { LockedFields, WorkspaceClose } from '../components/ui';
import { BlockedNote, BlockedStatus, readOnlyBlock } from '../components/BlockedNote';
import { openSection } from '../lib/open-section';
import './SiteSettings.css';

/** What each group says about itself above its fields, in the workspace. */
const INTRO: Record<SiteSettingsGroup, string> = {
  details: 'How the website names and describes itself, where it lives, and who publishes it.',
  project: 'Private to this project and never part of the website.',
  visibility: 'Who can open the website, and what search engines and AI tools may read.',
  search: 'The search box visitors use on the website.',
  redirects: 'Old addresses, and where they send visitors now.',
  code: 'Analytics and other services, search engine verification, and code added to every page.',
  commerce: 'The Shopify store the website sells from: its products, prices and checkout.',
  deployment: 'How the website is built to be published, and the endpoints it answers to.',
  text: 'The words the website says for itself, and the page at an address it does not have.'
};

/** The groups offered now (see siteSettingsGroups), in the list's order. */
const useOfferedGroups = () => {
  const offered = useStore((s) => siteSettingsGroups(s).join(' ')).split(' ');
  const endpoints = useStore((s) => siteSectionShown('site-endpoints', s));
  return SITE_SETTINGS_GROUPS.filter((g) => offered.includes(g.id)).map((g) => namedSiteSettingsGroup(g, endpoints));
};

/**
 * The group Site settings shows: the one chosen, or the first offered once the chosen one is not (a gate closed, Content
 * mode turned on and Site details with it).
 */
const useShownGroup = (): SiteSettingsGroup =>
  useStore((s) => {
    const offered = siteSettingsGroups(s);
    return offered.includes(s.siteSettingsGroup) ? s.siteSettingsGroup : (offered[0] ?? 'details');
  });

/** Each group's mark in the list, from the command menu's words for what it holds. */
const GROUP_ICONS: Record<SiteSettingsGroup, ReactNode> = {
  details: <AppWindow aria-hidden="true" />,
  visibility: <Eye aria-hidden="true" />,
  search: <SearchCode aria-hidden="true" />,
  redirects: <ArrowRightLeft aria-hidden="true" />,
  text: <MessageSquareText aria-hidden="true" />,
  project: <NotebookPen aria-hidden="true" />,
  code: <PlugZap aria-hidden="true" />,
  commerce: <ShoppingBag aria-hidden="true" />,
  deployment: <Server aria-hidden="true" />
};

/** A group's name, its hyphenated words kept whole ("not-found") when a narrow sidebar wraps it. */
const unbroken = (label: string): ReactNode[] =>
  label.split(/(\S+-\S+)/).map((part, i) =>
    i % 2 ? (
      <span key={i} className="ssg-whole">
        {part}
      </span>
    ) : (
      part
    )
  );

/**
 * The workspace's groups, in the sidebar (#3630): one line each, its mark and its name, under a heading for its kind
 * once more than one kind is offered. What a group holds is its tooltip, on hover and on keyboard focus. Two rows say a
 * live state at their end, which wraps under the name when it does not fit beside it. Choosing one shows it, at its
 * heading.
 */
export function SiteSettingsPanel() {
  // Where the site lives, or who publishes it, once it is set (see siteDetailsScope).
  const scope = useStore((s) => (s.snapshot ? siteDetailsScope(s.snapshot.state.site) : undefined));
  // Who can see the site, while it is anything but public and listed: the state an author most needs to see without
  // opening the group.
  const hidden = useStore((s) => (s.snapshot ? siteVisibilityScope(s.snapshot.state.site) : undefined));
  // Content mode leaves only Project: a line under it says where the rest went.
  const locked = useStore((s) => contentMode(s.snapshot));
  const shown = useShownGroup();
  // The groups with something to show: Deployment and API endpoints come and go with Developer mode, the site's build target
  // and a live session's guest (see siteSectionShown), the website's own with Content mode, which the list follows.
  const groups = useOfferedGroups();
  const kinds: { kind: SiteSettingsKind; groups: typeof groups }[] = [];
  for (const g of groups) {
    const last = kinds[kinds.length - 1];
    if (last?.kind === g.kind) last.groups.push(g);
    else kinds.push({ kind: g.kind, groups: [g] });
  }
  const headed = kinds.length > 1;
  return (
    <div className="site-settings-panel">
      <div className="panel-head">
        <h3>Site settings</h3>
      </div>
      <nav className="ssg-list" aria-label="Site settings groups">
        {kinds.map(({ kind, groups: rows }) => (
          <div key={kind} className="ssg-kind">
            {headed && (
              <h4 id={`ssg-kind-${kind}`} className="ssg-kind-head">
                {SITE_SETTINGS_KIND_NAMES[kind]}
              </h4>
            )}
            <ul className="ssg-rows" aria-labelledby={headed ? `ssg-kind-${kind}` : undefined}>
              {rows.map((g) => {
                const state =
                  g.id === 'visibility' && hidden ? (
                    <span className="badge ssg-state">{hidden}</span>
                  ) : g.id === 'details' && scope ? (
                    <span className="ssg-state ssg-scope">{scope}</span>
                  ) : null;
                return (
                  <li key={g.id}>
                    <Tooltip state={g.description} side="right" offset={12}>
                      <button
                        type="button"
                        className="ssg-row"
                        data-group={g.id}
                        aria-current={g.id === shown ? 'true' : undefined}
                        onClick={() => openSiteSettings(null, { group: g.id, control: `#site-settings-${g.id}` })}
                      >
                        {GROUP_ICONS[g.id]}
                        <span className="ssg-text">
                          <span className="ssg-label">{unbroken(g.label)}</span>
                          {state}
                        </span>
                      </button>
                    </Tooltip>
                  </li>
                );
              })}
            </ul>
          </div>
        ))}
        {locked && (
          <p className="ssg-note">
            <Lock aria-hidden="true" />
            Content mode locks the website’s own settings.
          </p>
        )}
      </nav>
    </div>
  );
}

/** The chosen group's fields, in the canvas's place. */
export const SiteSettingsView = memo(function SiteSettingsView({ shown }: { shown: boolean }) {
  const root = useRef<HTMLElement>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const group = useShownGroup();
  const opening = useStore((s) => s.snapshot?.workspaceKey);
  // A group is built the first time it shows, and kept while another shows, with what was typed in it.
  const built = useRef<{ opening?: string; groups: Set<SiteSettingsGroup> }>({ opening, groups: new Set() });
  if (built.current.opening !== opening) built.current = { opening, groups: new Set() };
  built.current.groups.add(group);
  const endpoints = useStore((s) => siteSectionShown('site-endpoints', s));
  const groups = SITE_SETTINGS_GROUPS.filter((g) => built.current.groups.has(g.id)).map((g) => namedSiteSettingsGroup(g, endpoints));
  // A project opened read-only shows the website's settings read-only, as Project's own fields do: text stays focusable
  // and selectable, switches and choices are held, and why is said once above each group. Fields that were editable stay
  // so if the project becomes read-only later (another app took it over): text being typed is never swapped out from
  // under the author, and the save it can't make says why.
  const readOnly = useStore((s) => s.snapshot?.readOnly ?? null);
  const editable = useRef<{ opening?: string; was: boolean }>({ opening, was: false });
  if (editable.current.opening !== opening) editable.current = { opening, was: false };
  if (!readOnly) editable.current.was = true;
  const locked = !!readOnly && !editable.current.was;
  const block = readOnlyBlock({ readOnly });
  // Said in the status region: a wording put back, which happens where focus is not.
  const [said, setSaid] = useState('');
  const say = useCallback((text: string) => setSaid((prev) => (prev === text ? `${text} ` : text)), []);
  // A field with focus as the workspace goes (Escape from a switch, another rail button) or as another group is chosen is
  // left first, as a click away would leave it, so what it holds is saved, or kept as refused, by its own control.
  useEffect(
    () =>
      useStore.subscribe((s, prev) => {
        if (activeWorkspace(prev) === 'site' && activeWorkspace(s) !== 'site') leaveField(root.current);
        else if (activeWorkspace(s) === 'site' && prev.siteSettingsGroup !== s.siteSettingsGroup)
          leaveField(root.current?.querySelector<HTMLElement>(`[data-ssv-group="${prev.siteSettingsGroup}"]`) ?? null);
      }),
    []
  );
  useLayoutEffect(() => {
    const at = document.activeElement;
    if (!shown && at instanceof HTMLElement && root.current?.contains(at)) at.blur();
  }, [shown]);
  // Another group starts at its top. When the group left was taken away (a setting saved that removed Deployment, Developer
  // mode turned off), focus that went with it lands on the heading of the group that shows instead.
  const lastGroup = useRef(group);
  useLayoutEffect(() => {
    const was = lastGroup.current;
    lastGroup.current = group;
    if (was === group) return;
    scroller.current?.scrollTo({ top: 0 });
    const at = document.activeElement;
    const lost = !at || at === document.body || !!at.closest('[hidden]');
    if (lost && getState().siteSettingsGroup !== group && shown)
      root.current?.querySelector<HTMLElement>(`#site-settings-${group}`)?.focus({ preventScroll: true });
  }, [group, shown]);
  return (
    <section className="site-settings-view" aria-label="Site settings" ref={root}>
      {/* The bar names the group shown, under the sidebar's Site settings, and stays in view while its fields scroll. */}
      <div className="ssv-bar">
        <Settings2 aria-hidden="true" />
        {groups.map((g) => (
          <h2 key={g.id} className="ssv-title" id={`site-settings-${g.id}`} tabIndex={-1} hidden={g.id !== group}>
            {g.label}
          </h2>
        ))}
        {/* It says where it goes back to: the SEO view when Site settings was opened from there, else the page. Escape
            leaves the same way (Editor's key handler). */}
        <WorkspaceClose
          name="Site settings"
          destination={closeDestination('site')}
          escape
          className="ssv-leave"
          onClose={() => closeWorkspace('site')}
        />
      </div>
      <div className="ssv-scroll panel-body ss" ref={scroller}>
        <div className="sr-only" role="status" aria-live="polite" aria-atomic="true">
          {said}
        </div>
        {groups.map((g) => (
          <div
            key={g.id}
            className="ssv-group"
            role="group"
            aria-labelledby={`site-settings-${g.id}`}
            data-ssv-group={g.id}
            data-group={g.id}
            hidden={g.id !== group}
          >
            <p className="ssv-group-description">
              {g.id === 'deployment' && !endpoints ? `${g.description}.` : INTRO[g.id]}
              {/* Custom code sits under the long list of services: a way straight to it, opened and focused. */}
              {g.id === 'code' && (
                <>
                  {' '}
                  <button type="button" className="link-btn" onClick={() => openSection('site-code')}>
                    Go to Custom code
                  </button>
                </>
              )}
            </p>
            {/* Project says its own hold beside its brief (ProjectSettings). */}
            {g.id !== 'project' && (
              <>
                <BlockedStatus block={block} lifted="You can change the site’s settings again." />
                {block && <BlockedNote block={block} live={false} />}
              </>
            )}
            {g.id === 'project' ? (
              <ProjectSettingsFields />
            ) : (
              <LockedFields value={locked}>
                {g.id === 'details' ? <SiteDetailsFields /> : <SiteSettingsSections group={g.id} say={say} />}
              </LockedFields>
            )}
          </div>
        ))}
      </div>
    </section>
  );
});
