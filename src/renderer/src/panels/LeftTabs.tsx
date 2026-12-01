import { FileText, Images, Layers, Library, Plus, SearchCheck, Settings2 } from 'lucide-react';

/** The rail's two groups (#2893), top first: the tools that open beside the page, then the workspaces that take the centre of the window. */
export const RAIL_GROUPS = [
  { id: 'tools', label: 'Page tools' },
  { id: 'workspaces', label: 'Workspaces' }
] as const;

/** The sidebar's views, in the rail's order: the rail's buttons and the command menu's rows that open each one. */
export const LEFT_TABS = [
  { id: 'pages', group: 'tools', label: 'Pages', icon: <FileText /> },
  { id: 'layers', group: 'tools', label: 'Layers', icon: <Layers /> },
  { id: 'insert', group: 'tools', label: 'Insert', icon: <Plus /> },
  { id: 'assets', group: 'tools', label: 'Assets', icon: <Images /> },
  // The Content workspace (#675): every collection's entries (a blog's posts, a team, projects), and the writer.
  { id: 'posts', group: 'workspaces', label: 'Content', icon: <Library /> },
  // The SEO view (#700): its list of the site's pages and posts here, the chosen one in the canvas's place.
  { id: 'seo', group: 'workspaces', label: 'SEO', icon: <SearchCheck /> },
  // Site settings (#2894): its groups here, the chosen group's fields in the canvas's place.
  { id: 'site', group: 'workspaces', label: 'Site settings', icon: <Settings2 /> }
] as const;

/**
 * The views offered here, in the rail's order: for a live session's guest, those their role opens (`guest`, from
 * lib/remote-session); in Content mode (#2403), all but Insert, whose changes it refuses. Site settings stays, with only
 * its Project group (#2897).
 */
export const offeredTabs = (guest: ReadonlySet<string> | null, contentOn: boolean) =>
  guest ? LEFT_TABS.filter((t) => guest.has(t.id)) : contentOn ? LEFT_TABS.filter((t) => t.id !== 'insert') : LEFT_TABS;
