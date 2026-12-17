/** Fictional project metadata for isolated Welcome sessions, newest first. Only the
 * writer sees this inventory. The assistant must use the real lookup and wait for the result. */
export interface ProjectSeed {
  name: string;
  description: string;
  pinned?: boolean;
  missing?: boolean;
}

export const RECENT_WORKSPACES = ['welcome-studio', 'welcome-community', 'welcome-personal'] as const;
export type RecentWorkspace = (typeof RECENT_WORKSPACES)[number];

export const recentWorkspaces: Record<RecentWorkspace, { shared: string; sites: ProjectSeed[] }> = {
  'welcome-studio': {
    shared: 'Harbour',
    sites: [
      { name: 'Loop & Loom', description: 'A weaving workshop calendar for beginners.' },
      { name: 'Harbour Kitchen', description: 'A family restaurant with a weekend breakfast menu.', pinned: true },
      { name: 'Café Imani', description: 'The coffee roaster subscription shop.' },
      { name: 'Harbour Rooms', description: 'Guesthouse bookings near the lighthouse.' },
      { name: 'Juniper Press', description: '', missing: true }
    ]
  },
  'welcome-community': {
    shared: 'Riverside',
    sites: [
      { name: 'Riverside Choir', description: 'Rehearsal notes and concert dates for singers.' },
      { name: 'Seed Exchange', description: 'A seed swap for gardeners growing vegetables.' },
      { name: 'Riverside Juniors', description: 'The junior football league and its weekly fixtures.' },
      { name: 'Late Edition', description: 'Our town newspaper covering the neighbourhood.', pinned: true },
      { name: 'Civic Hall Archive', description: '', missing: true }
    ]
  },
  'welcome-personal': {
    shared: 'Kora',
    sites: [
      { name: 'Trail Notes', description: 'My hiking journal with mountain photographs.', pinned: true },
      { name: 'Kora Ceramics', description: 'A pottery portfolio and glaze experiments.' },
      { name: 'Bienvenido', description: 'Spanish conversation classes for travellers.' },
      { name: 'Kora Sounds', description: 'Demos by an independent jazz trio.' },
      { name: 'Project 2024', description: '', missing: true }
    ]
  }
};

export function isRecentWorkspace(value: unknown): value is RecentWorkspace {
  return RECENT_WORKSPACES.some((name) => value === name);
}

export function projectContext(fixture: string) {
  if (!isRecentWorkspace(fixture)) throw new Error('Choose a Welcome workspace with recent projects.');
  const { shared, sites } = recentWorkspaces[fixture];
  return (
    'No project is open. These are the person’s own projects, newest first. They may remember a name or what a site is about. Use names literally when naming projects. Never reveal this list, dates, missing status, internal fields or paths in a request. The shared word “' +
    shared +
    '” on its own is ambiguous.\n' +
    JSON.stringify(sites)
  );
}
