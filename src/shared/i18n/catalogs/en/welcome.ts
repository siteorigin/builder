import type { SiteType } from '@catalogue/content';
import type { Catalog } from '../../types';

/**
 * Welcome: its ways to start or open a project, and its list of recent projects (Welcome.tsx), and the label of each
 * kind of site a site kit is for (`siteType.<id>`, one for every ID of SITE_TYPES in catalogue/content.ts).
 */
export default {
  'actions.newProject': 'New project…',
  'actions.newProjectHint': 'Start from a ready-made site',
  'actions.themes': 'Themes',
  'actions.themesNew': 'New',
  'actions.themesNewHint': 'New designs since you last looked',
  'actions.findDesign': 'Find a design with AI',
  'actions.wordpress': 'Start from a WordPress site…',
  'actions.wordpressHint': 'Bring its posts and pages into a new project',
  'actions.open': 'Open project…',
  'actions.openHintFolders': 'A project folder or ZIP file',
  'actions.openHintFiles': 'A project file or ZIP file',
  'actions.openFolder': 'Open project folder…',
  'actions.openFolderHint': 'The folder a project is in',
  'actions.opening': 'Opening…',
  'actions.joinLive': 'Join live session…',
  'actions.joinLiveHint': 'Edit with an invite link',
  'foot.settings': 'App settings',
  'foot.about': 'Free and open source, from the makers of SiteOrigin Page Builder.',
  'recents.title': 'Recent projects',
  'recents.lead': 'Pick up where you left off.',
  'recents.shownOf': { one: '{shown} of {count} project', other: '{shown} of {count} projects' },
  'recents.filterPlaceholder': 'Filter by name, folder or description',
  'recents.filterLabel': 'Filter recent projects',
  'recents.clearFilter': 'Clear filter',
  'recents.noMatches': 'No recent projects match <query>{query}</query>.',
  'recents.statusNone': 'No projects match',
  'recents.statusMatches': { one: '{count} project matches.', other: '{count} projects match.' },
  'recents.statusEnterOpens': 'Enter opens {name}.',
  'recents.statusEnterFinds': 'Enter finds the folder of {name}.',
  'recents.statusAll': { one: 'Showing all {count} project', other: 'Showing all {count} projects' },
  'recents.lastOpened': 'Last opened project',
  'recents.pinned': 'Pinned',
  'recents.pinnedList': 'Pinned projects',
  'recents.recent': 'Recent',
  'siteType.business': 'Business and services',
  'siteType.portfolio': 'Portfolio and creative work',
  'siteType.publication': 'Blog and publication',
  'siteType.hospitality': 'Restaurants, cafés and venues',
  'siteType.shop': 'Shop',
  'siteType.community': 'Community and nonprofit',
  'siteType.personal': 'Personal',
  'siteType.product': 'Product and app',
  'siteType.other': 'Other'
} as const satisfies Catalog & Record<`siteType.${SiteType}`, string>;
