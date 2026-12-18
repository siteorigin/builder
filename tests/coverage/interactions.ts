/**
 * What a person can do in SiteOrigin Studio, one row per user intent (issue #498): where they start, the discoverable actions that
 * get them there, what proves it happened, the scenario it is proven in, where it applies, the tests that prove it, and
 * what is still missing, with its owner.
 *
 * `tests/unit/interaction-coverage.test.ts` holds this list to the app: every action the readers in surfaces.ts find
 * (the application and writing menus, the command menu, the sidebar's views, the editor's shortcuts, every menu the
 * editor draws) is a route of some row, every route of those kinds still exists, every e2e script is linked from a row,
 * and every linked test and named step is there. A change that adds an interaction adds or extends its row here, with a
 * proof or an owned gap (CONTRIBUTING.md, "Interaction coverage").
 *
 * `node tests/coverage/interactions.ts --markdown` prints the list as tables, one per area.
 */
import { pathToFileURL } from 'node:url';
import type { Platform } from './surfaces.ts';

export type Area =
  | 'projects'
  | 'pages'
  | 'layers'
  | 'inspector'
  | 'styles'
  | 'insert'
  | 'components'
  | 'code'
  | 'assets'
  | 'find'
  | 'history'
  | 'preview'
  | 'export'
  | 'assistant'
  | 'posts'
  | 'settings'
  | 'desktop';

/** The areas, in the order the tables are printed. */
export const AREAS: Record<Area, string> = {
  projects: 'Projects: create, open, duplicate, trust, recover, close',
  pages: 'Pages, navigation and SEO',
  layers: 'Layers, selection, multi-select, clipboard and drag',
  inspector: 'Inspector content, breakpoints and states',
  styles: 'Site styles, tokens, fonts and themes',
  insert: 'Insert and canvas building',
  components: 'Component authoring and Component Studio',
  code: 'Code mode and diagnostics',
  assets: 'Assets, fonts and import',
  find: 'Search and replace',
  history: 'History, versions, conflicts and read-only',
  preview: 'Editor and visitor preview',
  export: 'Export, errors and reopening',
  assistant: 'AI conversations, attachments, edits and approvals',
  posts: 'Collections and posts',
  settings: 'Settings and editor layout',
  desktop: 'Desktop menus, choosers and text editing'
};

/**
 * How a test proves a row: `driver` drives the public test driver (tests/driver) as a client would; `e2e` drives the
 * built app with Playwright directly (tests/e2e/harness.mjs); `unit` tests a lower layer; `packaged` runs the packaged
 * app (`npm run pack`); `design` only captures screens.
 */
export type ProofKind = 'driver' | 'e2e' | 'unit' | 'packaged' | 'design';

export interface Proof {
  /** The test file, from the repository root. */
  test: string;
  kind: ProofKind;
  /** A `step('…')` (or `it('…')`) text the test has, naming where it proves this row. */
  step?: string;
}

/** What is not proven yet, and who owns it: an open issue when there is one, else the area that should take it. */
export interface Gap {
  missing: string;
  owner: string;
  issue?: number;
}

export interface Interaction {
  /** Stable, `area.what`. */
  id: string;
  area: Area;
  /** What the person wants to do, in their words. */
  intent: string;
  /** The state it starts from. */
  start: string;
  /**
   * The discoverable actions that do it. Keys from surfaces.ts (`menu:`, `role:`, `writing:`, `command:`, `tab:`,
   * `key:`, `item:`) are checked against the app; the rest name a control where a person finds it: `welcome:`,
   * `toolbar:`, `panel:`, `inspector:`, `canvas:`, `preview:`, `chat:`, `dialog:`, `status:`.
   */
  routes: string[];
  /** What a test checks to say it happened: on screen, in the saved project, in an export. */
  outcome: string;
  /** The fixture and provider it is proven with (`welcome · scripted`, `business-v1 · none`, ...). */
  scenario: string;
  /** The platforms it applies to (default: all three). */
  platforms?: Platform[];
  /** The builds a test proves it on (default: the unpacked build the e2e scripts launch). */
  builds?: ('dev' | 'packaged')[];
  proof: Proof[];
  gaps?: Gap[];
}

/** Open issues that own gaps, by number: the work that will close them. */
export const GAP_ISSUES: Record<number, string> = {
  130: 'Run the live provider checks',
  346: 'Build rich visual components, local-model tools and site collections',
  489: 'Let external AI testers drive and verify the whole SiteOrigin Studio app',
  672: 'Build optional flat-file CMS, collection loops, and read-only external API sources',
  699: 'Move SEO previews into a dedicated SEO view'
};

const J = 'tests/e2e/journeys.mjs';
const L_SHARE = 'tests/e2e/live-share.mjs';
const L_COLLAB = 'tests/e2e/live-collaborator.mjs';
const L_VIEWER = 'tests/e2e/live-viewer.mjs';
const L_RECOVER = 'tests/e2e/live-recovery.mjs';

export const INTERACTIONS: Interaction[] = [
  {
    id: 'journey.principal',
    area: 'projects',
    intent: 'Start from nothing, make a site, change it, talk it through with the assistant, export it and come back to it',
    start: 'Welcome in a fresh profile, scripted assistant',
    routes: [
      'welcome:New project',
      'dialog:New project › Create project',
      'tab:layers',
      'inspector:Heading',
      'chat:Message',
      'toolbar:Undo',
      'toolbar:Redo',
      'menu:File > Export…',
      'menu:File > Close Project',
      'menu:File > Open Project…'
    ],
    outcome:
      'The edit and the approved AI change are in the home page document and the preview; Undo and Redo move only the AI change; the exported index.html holds both; the reopened project still does; the whole run replays from its record in a fresh session',
    scenario: 'welcome · scripted',
    proof: [
      { test: J, kind: 'driver', step: 'principal journey: a new site from Welcome, through the New project dialog' },
      {
        test: J,
        kind: 'driver',
        step: 'principal journey: Undo takes back the assistant’s change and Redo makes it again, leaving the heading'
      },
      { test: J, kind: 'driver', step: 'the record proves the principal journey' },
      { test: J, kind: 'driver', step: 'the recorded journey replays in a fresh session' },
      { test: 'scripts/model-smoke.mjs', kind: 'driver' }
    ]
  },
  {
    id: 'journey.cancelled',
    area: 'projects',
    intent: 'Change my mind: cancel opening a project, and say no to the assistant changing more than I asked',
    start: 'Welcome, then a project with the hero selected',
    routes: ['welcome:Open project', 'menu:File > Open Project…', 'chat:No, only change the selection'],
    outcome: 'A cancelled chooser leaves Welcome as it was with no project opened; a declined wider change leaves the site name as it was',
    scenario: 'welcome · scripted',
    proof: [
      { test: J, kind: 'driver', step: 'cancelled journey: an Open Project chooser cancelled from Welcome opens nothing' },
      {
        test: J,
        kind: 'driver',
        step: 'cancelled journey: an edit that needs more than the selection is declined, and the site keeps its name'
      }
    ]
  },
  // ---- projects ----
  {
    id: 'projects.create',
    area: 'projects',
    intent: 'Make a new site, choosing its design from the installed and catalogue themes, then naming it',
    start: 'Welcome in a fresh profile, or a project already open',
    routes: [
      'welcome:New project',
      'dialog:New project › Search designs',
      'dialog:New project › Kind of site',
      'dialog:New project › Design',
      'dialog:New project › Use this design',
      'dialog:New project › Project options',
      'dialog:New project › Create project',
      'dialog:New project › Escape',
      'menu:File > New Project…',
      'command:newproject',
      'item:Toolbar:New project…'
    ],
    outcome:
      'The project is written to the folder the chooser gave and opens in the editor; a Blank site’s Home starts empty with a note only the editor shows; while its preview starts, the starter’s page stands in on the canvas and gives way to the live page without a blank frame (#3832); over an open project the focused field is saved first, and Escape makes nothing and leaves the project as it was',
    scenario: 'welcome · none',
    proof: [
      {
        test: 'tests/e2e/actions.mjs',
        kind: 'driver',
        step: 'Welcome: a dialog opens from its button, keeps the focus, and Escape closes it with nothing made'
      },
      {
        test: 'tests/e2e/actions.mjs',
        kind: 'driver',
        step: 'the dialog again: name, starter and folder chosen through its controls, and the project created'
      },
      { test: 'tests/e2e/desktop.mjs', kind: 'driver', step: 'a project is created from Welcome in a folder chosen in the native chooser' },
      { test: 'tests/e2e/no-themes.mjs', kind: 'e2e', step: 'New project says a theme is needed, and installs the first one from a file' },
      {
        test: 'tests/e2e/no-themes.mjs',
        kind: 'e2e',
        step: 'App settings shows the first theme at once, and removing the last brings New project’s offer back'
      },
      {
        test: 'tests/e2e/gallery-catalogue.mjs',
        kind: 'e2e',
        step: 'a launch that names it offers every theme, with the discovery details the index gives'
      },
      {
        test: 'tests/e2e/gallery-catalogue.mjs',
        kind: 'e2e',
        step: 'a cover and a full-length render are served from the fixture’s folder'
      },
      { test: 'tests/e2e/mcp.mjs', kind: 'driver', step: 'open New project, fill its name and read it back' },
      { test: 'tests/e2e/smoke.mjs', kind: 'e2e', step: 'create a project' },
      { test: 'tests/e2e/menu.mjs', kind: 'e2e', step: 'Welcome: Export and Close Project are unavailable, New Project opens its dialog' },
      { test: 'tests/e2e/starter-content.mjs', kind: 'e2e', step: 'Blank: Home starts empty, and only the editor says how to begin' },
      { test: 'tests/e2e/actions.mjs', kind: 'driver', step: 'name, starter and folder chosen through its controls' },
      {
        test: 'tests/e2e/lifecycle.mjs',
        kind: 'e2e',
        step: 'File > New Project opens over the project, saving the focused field, and Escape leaves the project as it was'
      },
      { test: 'tests/e2e/menu.mjs', kind: 'e2e', step: 'New Project asks over it and keeps it open (#80)' },
      { test: 'tests/e2e/starter-page.mjs', kind: 'e2e' }
    ],
    gaps: [
      { missing: 'New project… from the command menu and from the toolbar’s project menu is never chosen by a test', owner: 'projects' }
    ]
  },
  {
    id: 'projects.browse-themes',
    area: 'projects',
    intent: 'Browse every design, installed and from the theme catalogue, without starting anything, then start a site from one',
    start: 'Welcome, or a project already open',
    routes: [
      'welcome:Browse themes',
      'welcome:Design card › Preview',
      'menu:File > Browse Themes',
      'command:browsethemes',
      'item:Toolbar:Browse themes',
      'dialog:Themes › Design',
      'dialog:Themes › Back to themes',
      'dialog:Themes › Start with <design>',
      'dialog:Themes › Install',
      'dialog:Themes › Manage themes',
      'item:ThemesView:Install theme from file…',
      'item:ThemesView:*…',
      'dialog:Themes › Escape'
    ],
    outcome:
      'On Welcome the Themes view is a place in the pane, the rail and the AI finder kept beside it, and a design opened from Home previews in place with Back going Home; over a project it is a dialog filling the window, the project staying as it was; a design opens its preview and Back returns to its card; Start with <design> opens New project on naming the site with that design and style, and the project made from it opens with the view gone; a theme with no designs is listed and installs from the view; Manage themes installs a theme from a file and opens App settings on Downloads',
    scenario: 'gallery catalogue fixture · none',
    proof: [
      { test: 'tests/e2e/themes-view.mjs', kind: 'e2e', step: 'Welcome’s rail opens Browse themes in the pane, the rail kept beside it' },
      {
        test: 'tests/e2e/themes-view.mjs',
        kind: 'e2e',
        step: 'a design from the catalogue opens its preview, and Back returns to its card'
      },
      { test: 'tests/e2e/themes-view.mjs', kind: 'e2e', step: 'an installed design starts a project on New project’s naming step' },
      {
        test: 'tests/e2e/themes-view.mjs',
        kind: 'e2e',
        step: 'File → Browse Themes opens it over the open project, and closing it leaves the project as it was'
      },
      { test: 'tests/e2e/themes-view.mjs', kind: 'e2e', step: 'the command menu opens it too' },
      { test: 'tests/unit/themes-view-browser.test.ts', kind: 'unit' },
      { test: 'tests/unit/app-menu.test.ts', kind: 'unit', step: 'offers File → Browse Themes' }
    ],
    gaps: [{ missing: 'Browse themes in the toolbar’s project menu is never chosen by a test', owner: 'projects' }]
  },
  {
    id: 'projects.packaged',
    area: 'projects',
    intent: 'Make and preview a site in the installed app, on a computer with no Node',
    start: 'The packaged app at Welcome, with no system Node on PATH',
    routes: ['welcome:New project'],
    outcome:
      'Welcome is served from app://editor under its content security policy; a Business project is created and its preview shows the home page heading',
    scenario: 'Business starter · none',
    builds: ['dev', 'packaged'],
    proof: [
      { test: 'tests/e2e/packaged.mjs', kind: 'packaged' },
      { test: 'tests/e2e/linux-container.mjs', kind: 'packaged' },
      { test: 'tests/e2e/smoke.mjs', kind: 'e2e', step: 'create a project' }
    ],
    gaps: [
      { missing: 'The packaged runs create the project through the project API, not through the New project dialog', owner: 'projects' },
      {
        missing:
          'Packaged runs on Windows and Linux: linux-container.mjs needs a Linux container and local stabilization runs on macOS only',
        owner: 'desktop'
      }
    ]
  },
  {
    id: 'projects.open',
    area: 'projects',
    intent: 'Open a project I made before',
    start: 'Welcome, or another project open',
    routes: ['welcome:Open project', 'menu:File > Open Project…', 'command:openproject', 'item:Toolbar:Open project…'],
    outcome:
      'The chosen folder opens in the same window, replacing an open project only once it has opened; a cancelled chooser opens nothing and keeps what was open',
    scenario: 'Business starter · none',
    proof: [
      {
        test: 'tests/e2e/menu.mjs',
        kind: 'e2e',
        step: 'Welcome: Open Project shows the folder picker over the window and opens the chosen project'
      },
      { test: 'tests/e2e/menu.mjs', kind: 'e2e', step: 'a project: Open Project switches to the chosen project' },
      {
        test: 'tests/e2e/desktop.mjs',
        kind: 'driver',
        step: 'cancel is an answer: Open project… on Welcome and in the File menu is closed without a choice'
      },
      { test: 'tests/e2e/lifecycle.mjs', kind: 'e2e', step: 'switching to another project saves the focused field first' },
      { test: 'tests/unit/open-project.test.ts', kind: 'unit' }
    ],
    gaps: [
      { missing: 'Open project… from the command menu and from the toolbar’s project menu is never chosen by a test', owner: 'projects' }
    ]
  },
  {
    id: 'projects.open-recent',
    area: 'projects',
    intent: 'Switch to another project I work on without going back to Welcome',
    start: 'A project open, others on the recent list',
    routes: ['menu:File > Open Recent > *', 'item:Toolbar:<data>'],
    outcome:
      'File → Open Recent lists the pinned and recent projects in Welcome’s order, same-named ones told apart, the open one and a missing one unavailable; the App menu offers the five most recent but the open one; choosing one opens it as its Welcome card does, and a folder gone since it was listed is looked for with Find folder…',
    scenario: 'unit fixtures · none',
    proof: [
      { test: 'tests/unit/app-menu.test.ts', kind: 'unit', step: 'lists Welcome’s projects in File → Open Recent' },
      { test: 'tests/unit/menu-commands.test.ts', kind: 'unit', step: 'carries Open Recent’s project to the editor' },
      { test: 'tests/unit/recent-places.test.ts', kind: 'unit' },
      { test: 'tests/unit/pinned-recents.test.ts', kind: 'unit', step: 'hear of every change to the list, wherever it was made' },
      { test: 'tests/e2e/menu.mjs', kind: 'e2e', step: 'File → Open Recent lists both projects' }
    ],
    gaps: [{ missing: 'No e2e script chooses a project from the toolbar App menu’s recent projects yet', owner: 'projects' }]
  },
  {
    id: 'projects.open-folder',
    area: 'projects',
    intent: 'Open a project by its folder where the file picker cannot choose folders',
    start: 'Welcome or a project, on Windows or Linux',
    routes: ['menu:File > Open Project Folder…'],
    outcome:
      'Asked for a folder, the controller offers the chooser a folder (on Windows and Linux too); what opening a chosen folder does is not checked here',
    scenario: 'unit fixtures · none',
    platforms: ['win32', 'linux'],
    proof: [{ test: 'tests/unit/open-project.test.ts', kind: 'unit', step: 'chooses a folder when asked to, on Windows and Linux too' }],
    gaps: [
      {
        missing: 'No e2e script chooses File > Open Project Folder…; local runs are macOS only, where the item does not exist',
        owner: 'desktop'
      }
    ]
  },
  {
    id: 'projects.open-zip',
    area: 'projects',
    intent: 'Open a project someone sent me as a ZIP file',
    start: 'Welcome, with an editable project ZIP exported from another copy',
    routes: [
      'welcome:Open project',
      'welcome:Drop a project folder or ZIP file on the window',
      'menu:File > Open Project…',
      'dialog:Choose where the working copy goes'
    ],
    outcome:
      'The ZIP unpacks into a new folder where the recipient chose, asks for trust and opens with its pages and media; a second open makes a second copy; cancelling while it unpacks leaves nothing; a website ZIP is explained instead',
    scenario: 'Business starter · none',
    proof: [
      {
        test: 'tests/e2e/open-zip.mjs',
        kind: 'e2e',
        step: 'the recipient opens the ZIP file from Welcome, chooses where it goes, and trusts it'
      },
      {
        test: 'tests/e2e/open-zip.mjs',
        kind: 'e2e',
        step: 'opening the same ZIP file again makes a second copy and leaves the first as it is'
      },
      { test: 'tests/e2e/open-zip.mjs', kind: 'e2e', step: 'cancelling while it unpacks leaves nothing behind' },
      { test: 'tests/e2e/open-zip.mjs', kind: 'e2e', step: 'a website ZIP is explained, with how to ask for the editable version' },
      { test: 'tests/e2e/desktop.mjs', kind: 'driver', step: 'File > Open Project… opens the ZIP file into a chosen folder' },
      {
        test: 'tests/unit/open-project.test.ts',
        kind: 'unit',
        step: 'unpacks an editable project ZIP into a new folder where the recipient chooses, then asks for trust'
      },
      {
        test: 'tests/unit/open-project.test.ts',
        kind: 'unit',
        step: 'answers a folder or file dropped on Welcome as one chosen in the picker'
      },
      {
        test: 'tests/unit/open-outline-browser.test.ts',
        kind: 'unit',
        step: 'opens a project ZIP file dropped on Welcome as Open project… does'
      },
      { test: 'tests/unit/open-outline-browser.test.ts', kind: 'unit', step: 'opens nothing for several things dropped at once' },
      { test: 'tests/unit/unzip.test.ts', kind: 'unit' }
    ],
    gaps: [{ missing: 'No e2e script drops a ZIP file on the built app’s Welcome window', owner: 'projects' }]
  },
  {
    id: 'projects.open-dropped-folder',
    area: 'projects',
    intent: 'Open a site by dropping its folder, or the folder I keep my sites in, on the window or the Dock icon',
    start: 'Welcome or an open project, with a folder of projects and plain websites on the desktop',
    routes: [
      'welcome:Drop a folder on the window',
      'canvas:Drop a folder on the editor window where no panel takes it',
      'dialog:Choose a site to open',
      'status:A folder dropped on the Dock icon or named at launch'
    ],
    outcome:
      'A project opens, a plain website starts a new project, and a folder of them offers them in a picker that says when it was only partly looked through; a part of the editor that takes the drag keeps it',
    scenario: 'fixture folders · none',
    proof: [
      {
        test: 'tests/unit/open-project.test.ts',
        kind: 'unit',
        step: 'offers the projects and websites a dropped folder holds further down, and says when it found none'
      },
      { test: 'tests/unit/site-discovery.test.ts', kind: 'unit' },
      {
        test: 'tests/unit/open-outline-browser.test.ts',
        kind: 'unit',
        step: 'offers the projects and websites a dropped folder holds, and opens the one chosen as a drop of its own folder'
      },
      { test: 'tests/unit/window-drop-browser.test.ts', kind: 'unit' },
      { test: 'tests/unit/folder-handoff.test.ts', kind: 'unit' },
      { test: 'tests/unit/folder-handoff-renderer.test.ts', kind: 'unit' },
      {
        test: 'tests/unit/menu-commands.test.ts',
        kind: 'unit',
        step: 'carries a folder the system handed to the app to the screen on show'
      }
    ],
    gaps: [
      {
        missing: 'No e2e script drops a folder on the built app’s editor window or Dock icon, or starts it naming a folder',
        owner: 'projects'
      }
    ]
  },
  {
    id: 'projects.trust',
    area: 'projects',
    intent: 'Decide whether to trust a project I was given',
    start: 'A project from elsewhere chosen in Open project, with or without another project open',
    routes: ['dialog:Trust this project? › Trust', 'dialog:Trust this project? › Cancel'],
    outcome:
      'Declined, the project is not opened and the open project or Welcome stays as it was; trusted, it opens. The prompt says how many pages the project has and what code of its own it brings, read before it is trusted',
    scenario: 'Business starter · none',
    proof: [
      { test: 'tests/e2e/desktop.mjs', kind: 'driver', step: 'its trust is declined, and the project open stays' },
      { test: 'tests/e2e/desktop.mjs', kind: 'driver', step: 'opened again from its manifest, the copy is trusted and opens' },
      {
        test: 'tests/e2e/lifecycle.mjs',
        kind: 'e2e',
        step: 'a project that needs trust is asked about over the open project, and Cancel leaves it as it was'
      },
      { test: 'tests/e2e/find-moved-project.mjs', kind: 'e2e', step: 'the moved folder asks for trust; Cancel keeps the card' },
      { test: 'tests/unit/open-project.test.ts', kind: 'unit', step: 'still asks for trust on a healthy manifest, naming the project' },
      { test: 'tests/unit/project-trust-summary.test.ts', kind: 'unit', step: 'finds each kind of code a project brings' },
      { test: 'tests/unit/project-trust-summary.test.ts', kind: 'unit', step: 'says what it could not read, and still counts the rest' }
    ]
  },
  {
    id: 'projects.recent',
    area: 'projects',
    intent: 'Go back to a recent project, with the clients I work for every month kept at the top',
    start: 'Welcome with more than twenty recent projects',
    routes: [
      'welcome:Recent projects › card',
      'welcome:Recent projects › Filter',
      'welcome:Recent projects › Pin',
      'welcome:Recent projects › Unpin'
    ],
    outcome:
      'Cards name each project by its site name and its own folder and follow a rename; the filter finds projects by name or folder; pinned projects stay above the twenty newest, never rotate off, keep their place when opened again, and go back among the rest when unpinned',
    scenario: 'Blank and Business starters · none',
    proof: [
      {
        test: 'tests/e2e/site-rename.mjs',
        kind: 'e2e',
        step: 'Recent projects lists the new name after switching straight into another project, and after closing to Welcome'
      },
      { test: 'tests/e2e/pinned-projects.mjs', kind: 'e2e', step: 'the two Mill Roads are told apart by their own folders' },
      { test: 'tests/e2e/pinned-projects.mjs', kind: 'e2e', step: 'the filter finds projects by name or folder in both groups' },
      { test: 'tests/unit/recent-places.test.ts', kind: 'unit' },
      { test: 'tests/e2e/pinned-projects.mjs', kind: 'e2e', step: 'Longstanding client is created, closed, and pinned from its card' },
      {
        test: 'tests/e2e/pinned-projects.mjs',
        kind: 'e2e',
        step: 'one more client is created: the oldest unpinned project rotates off, the pinned ones stay'
      },
      { test: 'tests/e2e/pinned-projects.mjs', kind: 'e2e', step: 'unpinned, Longstanding client goes back among the rest, newest first' },
      { test: 'tests/unit/pinned-recents.test.ts', kind: 'unit' }
    ]
  },
  {
    id: 'projects.find-moved',
    area: 'projects',
    intent: 'Find a project whose folder I moved, or take a gone one off the list',
    start: 'Welcome with a card whose folder has moved',
    routes: ['welcome:Recent projects › Find folder…', 'welcome:Recent projects › Remove'],
    outcome:
      'The card says the folder is not found with its old path; Find folder… on the moved folder leaves the project listed once; a cancelled picker, another project of the same name or a cancelled trust keep the card; Remove takes a gone one off',
    scenario: 'Blank starter · none',
    proof: [
      {
        test: 'tests/e2e/find-moved-project.mjs',
        kind: 'e2e',
        step: 'Find folder… on the missing card, choosing the moved folder, leaves Mill Road listed once'
      },
      { test: 'tests/e2e/find-moved-project.mjs', kind: 'e2e', step: 'cancelling the picker keeps the card' },
      { test: 'tests/e2e/find-moved-project.mjs', kind: 'e2e', step: 'after a restart the list is the same' },
      { test: 'tests/unit/find-moved-project.test.ts', kind: 'unit' }
    ]
  },
  {
    id: 'projects.duplicate',
    area: 'projects',
    intent: 'Make a copy of a project to try something without touching the original',
    start: 'Blank site open',
    routes: ['item:Toolbar:Duplicate project…', 'menu:File > Duplicate Project…', 'dialog:Duplicate project › Open copy'],
    outcome:
      'A folder that cannot take the copy is explained and nothing is written; a change still being saved lands first, and one that cannot be saved stops the copy before any folder is made, saying which; the original stays open until Open copy; changes in the copy stay in the copy; Recent projects tells the two apart; A new site from this one names the site after the copy and leaves out its public URL, business details, analytics, verification, redirects, form destinations, brief and tasks',
    scenario: 'Blank starter · none',
    proof: [
      { test: 'tests/e2e/duplicate.mjs', kind: 'e2e', step: 'another folder takes the copy, and the original stays open until Open copy' },
      { test: 'tests/e2e/duplicate.mjs', kind: 'e2e', step: 'a change made in the copy lands in the copy' },
      { test: 'tests/e2e/duplicate.mjs', kind: 'e2e', step: 'Recent projects tells the two apart' },
      { test: 'tests/unit/duplicate-project.test.ts', kind: 'unit' },
      {
        test: 'tests/unit/duplicate-project-pending-browser.test.ts',
        kind: 'unit',
        step: 'makes no copy while a field keeps an address it refused, and says which'
      },
      {
        test: 'tests/unit/duplicate-project-pending-browser.test.ts',
        kind: 'unit',
        step: 'copies once a change still being saved has landed, never before'
      },
      {
        test: 'tests/unit/duplicate-project-pending-browser.test.ts',
        kind: 'unit',
        step: 'offers a new site from the project for another client, and sends that choice once the change being saved lands (#2133)'
      },
      { test: 'tests/unit/fresh-site.test.ts', kind: 'unit' }
    ]
  },
  {
    id: 'projects.close',
    area: 'projects',
    intent: 'Close the project and go back to Welcome',
    start: 'Business site open, an Inspector field focused',
    routes: ['menu:File > Close Project', 'command:close', 'item:Toolbar:Close project', 'toolbar:App menu', 'item:Toolbar:All projects'],
    outcome:
      'Welcome shows in the same window; the field being typed in is on disk first; Export and Close Project are withdrawn from the File menu',
    scenario: 'Business starter · none',
    proof: [
      { test: 'tests/e2e/desktop.mjs', kind: 'driver', step: 'File > Close Project returns to Welcome in the same window' },
      { test: 'tests/e2e/lifecycle.mjs', kind: 'e2e', step: 'File > Close Project saves the focused Inspector field' },
      {
        test: 'tests/e2e/lifecycle.mjs',
        kind: 'e2e',
        step: 'the App menu’s All projects, chosen from the keyboard or clicked, saves the focused field and lands on Welcome (#517, #2888)'
      },
      { test: 'tests/e2e/menu.mjs', kind: 'e2e', step: 'a project: Export and Close Project become available and act' },
      {
        test: 'tests/e2e/project-footprint.mjs',
        kind: 'e2e',
        step: 'memory at Welcome stays near a fresh launch’s and does not grow with each close'
      }
    ],
    gaps: [
      { missing: 'Close project from the command menu and from the toolbar’s project menu is never chosen by a test', owner: 'projects' }
    ]
  },
  {
    id: 'projects.save',
    area: 'projects',
    intent: 'Never lose what I was typing, whether I save or leave',
    start: 'Business site open, typing in an Inspector or Site details field',
    routes: [
      'key:s',
      'status:Saved',
      'dialog:Keep editing',
      'dialog:Leave without it',
      'toolbar:All projects',
      'menu:File > Close Project'
    ],
    outcome:
      'Cmd/Ctrl+S commits the focused field to disk and the status says Saved only past the revision the edit started at; leaving with a value the field refuses asks first and names it; Keep editing returns focus to it with the project open; Leave without it closes with the saved value untouched',
    scenario: 'Business starter · none',
    proof: [
      {
        test: 'tests/e2e/lifecycle.mjs',
        kind: 'e2e',
        step: 'Cmd+S in a focused Search title saves it (the explicit save the lifecycle actions now share)'
      },
      { test: 'tests/e2e/lifecycle.mjs', kind: 'e2e', step: 'the saved status is not announced over an unsaved change' },
      {
        test: 'tests/e2e/outcomes.mjs',
        kind: 'driver',
        step: 'a visible edit is saved: the editor says Saved past the revision it started at, and the document on disk holds it'
      },
      { test: 'tests/e2e/lifecycle.mjs', kind: 'e2e', step: 'an invalid draft asks before leaving, and Keep editing returns to it' },
      { test: 'tests/e2e/lifecycle.mjs', kind: 'e2e', step: 'closing the window or quitting with an invalid draft asks too' },
      { test: 'tests/e2e/lifecycle.mjs', kind: 'e2e', step: 'Leave without it discards the invalid draft' },
      { test: 'tests/e2e/site-details.mjs', kind: 'e2e', step: 'leaving the project with a refused draft asks first' },
      { test: 'tests/e2e/text-limits.mjs', kind: 'e2e', step: 'leaving with a refused description asks, names it' },
      // Unsaved API endpoint source: closing the project or turning off Developer mode asks first, Keep editing keeps it (#1770).
      { test: 'tests/e2e/endpoint-drafts.mjs', kind: 'e2e' },
      { test: 'tests/unit/leave-gate.test.ts', kind: 'unit' }
    ]
  },
  {
    id: 'projects.recover',
    area: 'projects',
    intent: 'Get a damaged or crashed project back',
    start: 'A project with a truncated document, or one being edited when the editor page or the app goes down',
    routes: ['welcome:Open project', 'menu:File > Open Project…', 'welcome:Recent projects › card'],
    outcome:
      'A damaged file is named and an open project stays as it was, and the project opens once repaired; a save that fails part way leaves the documents whole; a crashed editor page is loaded again for the File command chosen, which it then carries out',
    scenario: 'Business starter · none; unit fixtures',
    proof: [
      {
        test: 'tests/e2e/lifecycle.mjs',
        kind: 'e2e',
        step: 'a damaged project names its file and leaves the open project as it was; repaired, it opens'
      },
      { test: 'tests/e2e/lifecycle.mjs', kind: 'e2e', step: 'from Welcome too: a damaged project names its file, and opens once repaired' },
      { test: 'tests/unit/open-project.test.ts', kind: 'unit', step: 'reports a truncated manifest by file and folder' },
      { test: 'tests/unit/crash-durability-slow.test.ts', kind: 'unit' },
      { test: 'tests/unit/session-recovery.test.ts', kind: 'unit' },
      { test: 'tests/e2e/menu.mjs', kind: 'e2e', step: 'a crashed editor is loaded again for a File command, which it then carries out' }
    ],
    gaps: [{ missing: 'No e2e script kills the app during a save and reopens the project to find the work there', owner: 'projects' }]
  },
  {
    id: 'projects.reload-editor',
    area: 'projects',
    intent: 'Get back to the editor after it crashed or failed',
    start: 'A project open when the editor page crashes, a screen fails while rendering, or the main process meets an error nothing caught',
    routes: [
      'dialog:The editor stopped working › Reload Editor',
      'dialog:The editor stopped working › Reload editor',
      'dialog:The editor stopped working › Close project'
    ],
    outcome:
      'A crashed, hung or unloadable editor is loaded again on its own and brings back the same opening of the project, and past 3 reloads in a minute the window shows the recovery screen, whose Reload starts afresh; a screen that fails while rendering says so and reloads, or closes the project; an uncaught main-process error is reported in the app’s own words and the app keeps running',
    scenario: 'Business starter · none; browser and unit fixtures',
    proof: [
      {
        test: 'tests/e2e/crash-recovery.mjs',
        kind: 'e2e',
        step: 'a crashed editor is loaded again on its own, and brings back the same project, asking nothing'
      },
      {
        test: 'tests/e2e/crash-recovery.mjs',
        kind: 'e2e',
        step: 'past 3 reloads in a minute the window shows the recovery screen, and its Reload starts the allowance afresh'
      },
      {
        test: 'tests/e2e/crash-recovery.mjs',
        kind: 'e2e',
        step: 'an error the main process did not catch is reported in the app’s own words, and the editor keeps working'
      },
      { test: 'tests/unit/window-health.test.ts', kind: 'unit' },
      { test: 'tests/unit/main-errors.test.ts', kind: 'unit' },
      {
        test: 'tests/unit/render-failure-browser.test.ts',
        kind: 'unit',
        step: 'shows what happened in place of the screen, and reloads the editor'
      }
    ],
    gaps: [{ missing: 'No e2e script makes a real editor screen throw while rendering', owner: 'projects' }]
  },
  {
    id: 'projects.show-folder',
    area: 'projects',
    intent: 'See the project’s files in Finder or Explorer',
    start: 'A project open',
    routes: ['item:Toolbar:Show project folder'],
    outcome: 'The project folder is handed to the desktop to reveal (recorded, not opened, in a test launch)',
    scenario: 'none',
    proof: [],
    gaps: [{ missing: 'No test chooses Show project folder from the toolbar’s project menu', owner: 'projects' }]
  },
  {
    id: 'projects.brief',
    area: 'projects',
    intent: 'Keep private notes about the client, audience and goals with the project',
    start: 'A project open',
    routes: [
      'command:brief',
      'command:brief-notes',
      'panel:Site settings › Project › Project summary',
      'panel:Site settings › Project › AI working notes',
      'panel:AI › Working notes'
    ],
    outcome:
      'The brief is a canonical document written only while it holds something, kept across a reopen, and undone and redone back to no brief; every way to it (the command menu, the AI column, the AI’s open_in_editor and result cards) lands on its field in Site settings’ Project group, which no live-session guest has',
    scenario: 'unit fixtures · none',
    proof: [
      {
        test: 'tests/unit/project-brief.test.ts',
        kind: 'unit',
        step: 'saves each edit, survives reopening, and undoes and redoes back to no brief at all'
      },
      {
        test: 'tests/unit/site-settings-destinations-browser.test.ts',
        kind: 'unit',
        step: 'opens the AI’s open_in_editor project_brief, and its result cards for the brief and the handover note, at their field'
      },
      { test: 'tests/unit/ai-column-browser.test.ts', kind: 'unit', step: 'leads from the AI column to the working notes it reads' }
    ],
    gaps: [{ missing: 'No e2e script opens Site settings’ Project group or writes a brief', owner: 'projects' }]
  },
  {
    id: 'projects.handover',
    area: 'projects',
    intent: 'Leave a welcome note for the client I hand the project to, and read it when a project is handed to me',
    start: 'A project open; or a project received from another computer opening for the first time',
    routes: [
      'command:handover',
      'command:welcome-note',
      'panel:Site settings › Project › Welcome note',
      'panel:Site settings › Project › Preview welcome',
      'panel:Site settings › Project › Restore original handover…',
      'panel:Site settings › Project › Restore recovered copy…',
      'status:Welcome note',
      'item:Toolbar:Welcome note',
      'dialog:Welcome note › View in Site settings',
      'dialog:Welcome note › Start editing',
      'dialog:Welcome note › Set up the AI assistant',
      'dialog:Welcome note › Export the site'
    ],
    outcome:
      'The note is kept in the project and its editable exports, never on the website or with live-session guests; it greets whoever opens the project on another computer once, never its author',
    scenario: 'Business starter · none',
    proof: [
      {
        test: 'tests/unit/project-handover.test.ts',
        kind: 'unit',
        step: 'saves each edit, survives reopening, and undoes and redoes back to no note at all'
      },
      {
        test: 'tests/unit/project-handover.test.ts',
        kind: 'unit',
        step: 'carry the handover note in an editable export and the project’s own copy'
      },
      {
        test: 'tests/unit/handover-card-browser.test.ts',
        kind: 'unit',
        step: 'is written in Site settings’ Project group and never greets its author'
      },
      {
        test: 'tests/unit/handover-card-browser.test.ts',
        kind: 'unit',
        step: 'leads from the card back to the note, in Site settings’ Project group'
      },
      { test: 'tests/unit/handover-card-browser.test.ts', kind: 'unit', step: 'greets whoever opens a project with a note not seen here' }
    ],
    gaps: [{ missing: 'No e2e script hands a project with a note from one app profile to another', owner: 'projects' }]
  },
  {
    id: 'projects.rename',
    area: 'projects',
    intent: 'Give a project a name of its own, change it or clear it, without renaming the site its visitors see',
    start: 'A project open',
    routes: ['item:Toolbar:Rename project…', 'command:project-name', 'panel:Site settings › Project › Project name'],
    outcome:
      'Recent projects, the toolbar and the window title show the new name at once, and the site’s name in a cleared one, through later renames of the site; the site’s name is untouched; the name never reaches a live session’s guests, an export or a publication',
    scenario: 'Blank starter · none',
    proof: [
      { test: 'tests/unit/project-rename.test.ts', kind: 'unit' },
      {
        test: 'tests/unit/site-settings-destinations-browser.test.ts',
        kind: 'unit',
        step: 'gives the project a name of its own, and clears it, without touching the site’s name (#4144)'
      }
    ]
  },
  {
    id: 'projects.content-mode',
    area: 'projects',
    intent: 'Lock a project’s design before handing it to a client, so only its words, pictures, SEO and posts can change',
    start: 'A project open',
    routes: ['item:Toolbar:Lock design…', 'command:content-mode', 'panel:Site settings › Project › Lock design'],
    outcome:
      'The Project menu leads to Site settings’ Project group, which says what the lock means where it is chosen; locked, Site settings keeps only its Project group and the Design locked band offers Unlock design editing; a live-session guest never has the lock',
    scenario: 'Blank starter · none',
    proof: [
      {
        test: 'tests/unit/toolbar-place-browser.test.ts',
        kind: 'unit',
        step: 'leads from Lock design… to the lock in Project settings, and says Locked when it is on'
      },
      {
        test: 'tests/unit/site-settings-destinations-browser.test.ts',
        kind: 'unit',
        step: 'keeps only the Project group in Content mode, open when the lock turns on'
      }
    ],
    gaps: [{ missing: 'No e2e script locks and unlocks the design from the Project menu', owner: 'projects' }]
  },
  {
    id: 'projects.view-as',
    area: 'projects',
    intent:
      'See and use the editor as the client of a locked design or a live session’s copy editor would, without changing the project (#5206)',
    start: 'A project of the author’s own open to edit',
    routes: ['item:Toolbar:Back to Author view', 'command:view-as:author', 'key:b'],
    outcome:
      'The Project menu’s View as submenu shows the editor as the role chosen, held to its rules, with a bar under the toolbar naming it and saying edits are still saved; Back to Author on that bar, the command menu and Shift+Cmd+B give the author’s editor back with its panels, and nothing about the project or its settings changes',
    scenario: 'Blank starter · none',
    proof: [
      {
        test: 'tests/unit/view-as.test.ts',
        kind: 'unit',
        step: 'starts and ends without changing the project, and gives the author’s panels back'
      },
      {
        test: 'tests/unit/view-as.test.ts',
        kind: 'unit',
        step: 'never undoes or redoes a step it did not make, however it is asked'
      },
      {
        test: 'tests/unit/toolbar-place-browser.test.ts',
        kind: 'unit',
        step: 'opens View as’s roles beside its row, one line each, with the role shown checked'
      }
    ],
    gaps: [{ missing: 'No e2e script enters and leaves a View as preview', owner: 'projects' }]
  },
  {
    id: 'projects.publish-posts-live',
    area: 'projects',
    intent: 'Have the writer’s Publish post and site and Move to drafts publish the site at once, on a project bound to a host (#3069)',
    start: 'A project open, bound to a host it publishes to in one click',
    routes: ['command:publish-posts-live', 'panel:Site settings › Project › Publish the site with each post'],
    outcome:
      'Off by default; on, the writer’s Add to next publish becomes Publish post and site, and it and Move to drafts say they publish the bound site, save the post’s change, then publish the site as Publish changes does; a live-session guest never has the setting',
    scenario: 'Blank starter · posts',
    proof: [
      {
        test: 'tests/unit/publish-posts-live-browser.test.ts',
        kind: 'unit',
        step: 'says Publish post and site publishes the bound site, then publishes the site once the post is out of drafts'
      },
      {
        test: 'tests/unit/site-settings-destinations-browser.test.ts',
        kind: 'unit',
        step: 'keeps only the Project group in Content mode, open when the lock turns on'
      }
    ],
    gaps: [{ missing: 'No e2e script publishes a post to a fake host with the setting on', owner: 'projects' }]
  },
  {
    id: 'projects.tasks',
    area: 'projects',
    intent: 'Keep a private to-do list of follow-up work on the site, each task linked to where it is done, and line tasks up for the AI',
    start: 'A project open',
    routes: [
      ...[
        'command:tasks',
        'command:add-task',
        'key:t',
        'toolbar:Notes & tasks',
        'dialog:Publish › View tasks',
        'panel:AI › result card › Project tasks'
      ],
      ...[
        'item:ProjectTasks:Move up',
        'item:ProjectTasks:Move down',
        'item:ProjectTasks:Add a note',
        'item:ProjectTasks:Remove task',
        'item:ProjectTasks:<data>',
        'item:ProjectTasks:Remove link'
      ],
      ...['item:ProjectTasks:Link to…', 'item:ProjectTasks:Change link…', 'item:ProjectTasks:Site settings…', 'item:ProjectTasks:Back'],
      ...[
        'item:ProjectTasks:Line up for AI',
        'item:ProjectTasks:Take out of AI queue',
        'item:ProjectTasks:Only tasks for *',
        'item:ProjectTasks:Only tasks for this page',
        'item:ProjectTasks:Copy list as text',
        'item:ProjectTasks:Clear done'
      ],
      ...['item:NotesPopover:Make a task', 'item:NotesPopover:Make a task for AI']
    ],
    outcome:
      'Enter adds a task and keeps the field ready; ticking, moving, clearing, linking, lining up for the AI and editing each make one History step of the canonical to-do list, which saved versions carry and exports leave out unless the editable project is asked to include it',
    scenario: 'Business starter · toolbar popover',
    proof: [
      {
        test: 'tests/unit/project-tasks.test.ts',
        kind: 'unit',
        step: 'saves each change as a History step of its own, survives reopening, and undoes back to no list at all'
      },
      {
        test: 'tests/unit/project-tasks-browser.test.ts',
        kind: 'unit',
        step: 'adds a task with Enter and stays in the field for the next, ignoring an empty one'
      },
      {
        test: 'tests/unit/project-tasks-browser.test.ts',
        kind: 'unit',
        step: 'commits an active task title edit on outside click, moves up via More menu, routes Undo/Redo from checkboxes, resets drafts on opening switch, and keeps popover open on refused post navigation (#2890)'
      },
      {
        test: 'tests/unit/notes-popover-browser.test.ts',
        kind: 'unit',
        step: 'combines open notes and open tasks in the host count, stays available before notes load, and opens via AI change view (#2890)'
      },
      {
        test: 'tests/unit/notes-popover-browser.test.ts',
        kind: 'unit',
        step: 'shows only Notes for live-session guests and never exposes tasks even if present in state (#2890)'
      },
      {
        test: 'tests/unit/command-menu-enter-browser.test.ts',
        kind: 'unit',
        step: 'opens Notes & tasks at the new-task field or task list from Cmd/Ctrl+K without switching the right panel (#2890)'
      },
      { test: 'tests/e2e/project-tasks.mjs', kind: 'e2e', step: 'toolbar Notes & tasks opens and switches between Tasks and Notes' },
      {
        test: 'tests/e2e/project-tasks.mjs',
        kind: 'e2e',
        step: 'Cmd/Ctrl+K and Publish open Tasks in the toolbar popover without switching the right panel'
      },
      {
        test: 'tests/unit/project-tasks-browser.test.ts',
        kind: 'unit',
        step: 'links a task to any page or entry and to the added site settings, with nothing open'
      },
      {
        test: 'tests/unit/project-tasks-browser.test.ts',
        kind: 'unit',
        step: 'ticks a task off into Done, clears the done ones, and moves a task among its lane with Alt+arrows'
      },
      {
        test: 'tests/unit/project-tasks-browser.test.ts',
        kind: 'unit',
        step: 'lines tasks up for the AI in a lane of their own, in the order it takes them, and takes one out again (#2890)'
      },
      { test: 'tests/e2e/design/notes-tasks.mjs', kind: 'design' }
    ],
    gaps: [
      {
        missing:
          'Work on with AI handing the queue to the AI panel, and Cmd/Ctrl+Shift+T, are only captured on screen (tests/e2e/design/notes-tasks.mjs), never checked by a test',
        owner: 'projects'
      },
      {
        missing: 'The page filter, Copy list as text, Change link… and Make a task (for AI) from a note are never chosen by a test',
        owner: 'projects'
      },
      {
        missing: 'tests/e2e/project-tasks.mjs still looks for the popover in the status bar, where #2890 no longer puts it',
        owner: 'projects'
      }
    ]
  },
  {
    id: 'projects.notes',
    area: 'projects',
    intent: 'Pin notes about the site where the editor is, resolve them, and hand one to the AI',
    start: 'A project open, notes pinned by the host and by guests',
    routes: [
      'toolbar:Notes & tasks',
      'item:context-menu:Pin a note…',
      'item:NotesPopover:Edit note',
      'item:NotesPopover:Fix with AI',
      'item:NotesPopover:Delete note',
      'item:NotesPopover:Copy notes as text',
      'item:NotesPopover:Clear resolved'
    ],
    outcome:
      'Pin a note… in an element’s menu opens Notes at its composer for that element; a page’s row in Pages counts its open notes; Enter pins a note to the selection or the page shown; Resolve moves it under Resolved once the host keeps it; a note leads to its page and element, post or index at the width it was written at; Fix with AI puts a request about it in the AI message box, unsent; the list options copy the notes as a checklist with their places, and, after a confirmation, clear the resolved ones for those who manage notes in a project not open read-only; a guest sees Notes alone',
    scenario: 'Business starter · toolbar popover',
    proof: [
      {
        test: 'tests/unit/notes-popover-browser.test.ts',
        kind: 'unit',
        step: 'shows how many notes are open, lists them, and pins a new one where the editor is'
      },
      {
        test: 'tests/unit/pin-note-browser.test.ts',
        kind: 'unit',
        step: 'opens Notes at its composer for the selected element, and the page’s row follows its open notes'
      },
      {
        test: 'tests/unit/notes-popover-browser.test.ts',
        kind: 'unit',
        step: 'edits a host’s own note in its row, never a guest’s, and keeps the note as it was when the text is refused (#4036)'
      },
      {
        test: 'tests/unit/notes-popover-browser.test.ts',
        kind: 'unit',
        step: 'resolves a note, and takes the editor to a note’s page with its element selected'
      },
      {
        test: 'tests/unit/notes-popover-browser.test.ts',
        kind: 'unit',
        step: 'offers Fix with AI on an open note, which puts a request about it in the AI message box without sending it (#2000)'
      },
      {
        test: 'tests/unit/notes-popover-browser.test.ts',
        kind: 'unit',
        step: 'copies the notes as a checklist with their places, and clears the resolved ones after a confirmation (#4033)'
      },
      {
        test: 'tests/unit/notes-popover-browser.test.ts',
        kind: 'unit',
        step: 'hangs its window under the toolbar button, lined up with its right edge, inside the window (#2890)'
      }
    ],
    gaps: [{ missing: 'No test deletes a note from its More menu', owner: 'projects' }]
  },
  // ---- pages ----
  {
    id: 'pages.add',
    area: 'pages',
    intent: 'Add a page, from a blank page or a ready-made layout, with a link in the header menu, the footer links, both or neither',
    start: 'Business or Blank site open, Pages showing',
    routes: [
      'tab:pages',
      'panel:Pages › Add page',
      'command:newpage',
      'item:Toolbar:Add page…',
      'dialog:Add page › Links to it › Header menu',
      'dialog:Add page › Links to it › Footer links',
      'dialog:Add page › Footer group',
      'dialog:Add page › Starter'
    ],
    outcome:
      'The page is in Pages and the project with its link in the header menu; Blank makes a page with no sections; each starter brings its page, sections and header link in one step that one Undo takes away; a title over the limit is kept whole in the form with the reason; the header menu and footer links are chosen apart, a footer with several named groups asks which one takes the link, and a locked menu is not offered, with the reason',
    scenario: 'Business starter · none',
    proof: [
      { test: 'tests/e2e/page-navigation.mjs', kind: 'e2e', step: 'add Lookbook from Pages with Add to header menu checked' },
      {
        test: 'tests/e2e/page-starters.mjs',
        kind: 'e2e',
        step: 'Add page offers Blank and the theme’s page layouts, with the page introduction first chosen'
      },
      {
        test: 'tests/e2e/text-limits.mjs',
        kind: 'e2e',
        step: 'a new page title over the limit is kept whole in the Add page form, with the reason'
      },
      { test: 'tests/e2e/page-starters.mjs', kind: 'e2e', step: 'Blank makes a page with no sections' },
      {
        test: 'tests/e2e/page-starters.mjs',
        kind: 'e2e',
        step: 'the page and its sections come in one step, and one Undo takes them all away'
      },
      { test: 'tests/unit/theme-content.test.ts', kind: 'unit' }
    ],
    gaps: [{ missing: 'Add page… from the command menu is never chosen by a test', owner: 'pages' }]
  },
  {
    id: 'pages.get-started',
    area: 'pages',
    intent: 'Bring back the Get started list after hiding it',
    start: 'A new Business site with its Get started list hidden',
    routes: ['command:getstarted'],
    outcome: 'The Get started list shows again in Pages, and the hidden flag is cleared in the saved first-steps record',
    scenario: 'Business starter · none',
    proof: [
      {
        test: 'tests/unit/first-steps.test.ts',
        kind: 'unit',
        step: 'reads a record back from the workspace file, and nothing that is not one'
      },
      { test: 'tests/e2e/design/first-steps.mjs', kind: 'design' }
    ],
    gaps: [
      {
        missing:
          'No e2e script chooses Show Get started from the command menu and checks the list is back; only the opt-in design capture shows the command',
        owner: 'pages'
      }
    ]
  },
  {
    id: 'pages.get-started-contact',
    area: 'pages',
    intent: 'Replace the starter’s contact details from Get started, or leave the step out and bring it back later (#6855)',
    start: 'A new Business site still showing the starter’s email address, phone number and street address',
    routes: ['command:getstarted-contact'],
    outcome:
      'Add your contact details opens Project health at the first of them, and is ticked once each is replaced or kept; Skip adding contact details leaves the step out, and Bring back Add your contact details offers it again',
    scenario: 'Business starter · none',
    proof: [
      {
        test: 'tests/unit/first-steps.test.ts',
        kind: 'unit',
        step: 'asks a site whose starter came with sample contact details for its own, in place of a page (#6855)'
      },
      {
        test: 'tests/unit/get-started-room-browser.test.ts',
        kind: 'unit',
        step: 'are the next step in place of a page, opening their review, and tick it once each is replaced or kept'
      }
    ],
    gaps: [
      {
        missing:
          'No test chooses Bring back Add your contact details from the command menu, or reopens a project whose contact step was skipped',
        owner: 'pages'
      }
    ]
  },
  {
    id: 'pages.get-started-skip-page',
    area: 'pages',
    intent: 'Finish Get started without adding a page, and bring the step back later (#6819)',
    start: 'A new Blank site, or a kit’s with no sample contact details, with Add a page still to do in Get started',
    routes: ['command:getstarted-page'],
    outcome:
      'Skip adding a page leaves the step out of the list without ticking it, kept in the saved first-steps record; Bring back Add a page offers it again',
    scenario: 'Business starter · none',
    proof: [
      {
        test: 'tests/unit/first-steps.test.ts',
        kind: 'unit',
        step: 'lets a one-page site leave out Add a page without ticking anything (#6819)'
      },
      {
        test: 'tests/unit/get-started-room-browser.test.ts',
        kind: 'unit',
        step: 'lets the owner skip adding a page, finishing the list without ticking another step'
      }
    ],
    gaps: [
      {
        missing: 'No test chooses Bring back Add a page from the command menu, or reopens a project whose page step was skipped',
        owner: 'pages'
      }
    ]
  },
  {
    id: 'pages.child',
    area: 'pages',
    intent: 'Put a page inside another page',
    start: 'Business site open, Pages showing',
    routes: [
      'item:Pages:Add page inside',
      'inspector:Page settings › Parent page',
      'item:Inspector:*, as it is',
      'item:Inspector:Top level'
    ],
    outcome:
      'Pages lists the child under its parent, its address nests under the parent’s, the header menu groups its link, a page moved in its settings is listed in its new section, and a reorder that lists a page apart from its section saves it in that section',
    scenario: 'Business starter · none',
    proof: [
      { test: 'tests/e2e/child-pages.mjs', kind: 'e2e', step: 'add Lookbook, then Kitchens inside it from Lookbook’s options' },
      {
        test: 'tests/e2e/child-pages.mjs',
        kind: 'e2e',
        step: 'Pages shows Kitchens inside Lookbook, and the header menu groups its link under Lookbook’s'
      },
      {
        test: 'tests/e2e/child-pages.mjs',
        kind: 'e2e',
        step: 'move Kitchens into Work from its page settings: it is listed in Work, the menu stays as it was'
      },
      {
        test: 'tests/e2e/child-pages.mjs',
        kind: 'e2e',
        step: 'a reorder that lists Kitchens apart from Work saves it in Work’s section all the same (#2716)'
      },
      { test: 'tests/unit/child-pages.test.ts', kind: 'unit' }
    ]
  },
  {
    id: 'layers.find-fold',
    area: 'layers',
    intent: 'Find a layer by its name, type or words in Layers, and open or close every branch at once',
    start: 'A page with nested layers, Layers showing',
    routes: ['item:Layers:Expand all', 'item:Layers:Collapse all'],
    outcome:
      'The find lists every layer whose name, type or words have the words typed, with the layers holding it opened for it, counts and announces the matches, and gives back the tree as it was on Escape; nothing is dragged and no hidden layer is picked while finding. Layers options open or close every branch, those holding the selection too',
    scenario: 'unit fixtures · none',
    proof: [
      {
        test: 'tests/unit/layers-panel-browser.test.ts',
        kind: 'unit',
        step: 'finds a layer inside a closed section, counts it, and gives back the tree as it was'
      },
      {
        test: 'tests/unit/layers-panel-browser.test.ts',
        kind: 'unit',
        step: 'never selects together the matches and a layer between them that the find leaves out'
      },
      {
        test: 'tests/unit/layers-panel-browser.test.ts',
        kind: 'unit',
        step: 'closes every branch with Collapse all, those holding the selection too, and opens them with Expand all'
      },
      { test: 'tests/unit/layer-rows.test.ts', kind: 'unit' }
    ]
  },
  {
    id: 'pages.fold',
    area: 'pages',
    intent: 'Fold a page’s subpages away in Pages, and open them again',
    start: 'A site with subpages, Pages showing',
    routes: ['item:Pages:Collapse subpages', 'item:Pages:Expand subpages', 'item:Pages:Expand all', 'item:Pages:Collapse all'],
    outcome:
      'The page’s toggle, its options and the Left and Right arrow keys fold and unfold its subpages, counting what is folded; folds are remembered per project, Find and going to a folded page open them, and a folded page moves with everything under it',
    scenario: 'unit fixtures · none',
    proof: [
      {
        test: 'tests/unit/pages-folding-browser.test.ts',
        kind: 'unit',
        step: 'folds from the row’s options, and a click on the row just before still opens its page'
      },
      {
        test: 'tests/unit/pages-folding-browser.test.ts',
        kind: 'unit',
        step: 'folds and unfolds by pointer, without opening or renaming the page, and counts what is folded'
      },
      {
        test: 'tests/unit/pages-folding-browser.test.ts',
        kind: 'unit',
        step: 'folds, unfolds and moves between parent and subpage with the arrow keys'
      },
      { test: 'tests/unit/pages-folding-browser.test.ts', kind: 'unit', step: 'remembers what is folded for each project, over a reload' },
      {
        test: 'tests/unit/pages-folding-browser.test.ts',
        kind: 'unit',
        step: 'expands and collapses every section from the Pages options, and remembers both over a reload'
      },
      {
        test: 'tests/unit/pages-folding-browser.test.ts',
        kind: 'unit',
        step: 'moves a folded page, by keys and by a drop beside another, with everything under it'
      },
      { test: 'tests/unit/page-outline.test.ts', kind: 'unit' }
    ],
    gaps: [
      {
        missing: 'No test chooses Expand subpages from a folded page’s options; unfolding is proven by the toggle and the Right arrow key',
        owner: 'pages'
      }
    ]
  },
  {
    id: 'pages.rename',
    area: 'pages',
    intent: 'Rename a page or change its address, and have its heading, menu link and old links follow',
    start: 'Business site with a page added under one name',
    routes: ['item:Pages:Rename', 'inspector:Page settings › Title', 'item:Pages:Page settings', 'inspector:Page settings › Page address'],
    outcome:
      'A rename offers the heading and header link that still say the old name and updates the chosen ones in one undo step while the address stays; a label the author changed is not offered; an inline rename over the limit keeps the old title; a typed address is kept, a Japanese title gets its natural address, and the static export sends the old address on to the new one',
    scenario: 'Business starter · none',
    proof: [
      {
        test: 'tests/e2e/page-navigation.mjs',
        kind: 'e2e',
        step: 'rename it Portfolio from Pages: the heading and header link are offered'
      },
      {
        test: 'tests/e2e/page-navigation.mjs',
        kind: 'e2e',
        step: 'update all three from the keyboard: the heading and menu links follow, the address stays, focus goes back'
      },
      { test: 'tests/e2e/page-navigation.mjs', kind: 'e2e', step: 'rename from the inspector, choosing only the heading' },
      { test: 'tests/e2e/text-limits.mjs', kind: 'e2e', step: 'an inline rename over the limit keeps the old title' },
      { test: 'tests/unit/page-navigation.test.ts', kind: 'unit' },
      {
        test: 'tests/e2e/child-pages.mjs',
        kind: 'e2e',
        step: 'a page titled in Japanese gets its natural address, and another one typed in Page address'
      },
      { test: 'tests/e2e/child-pages.mjs', kind: 'e2e', step: 'the old address sends visitors on to the new one' },
      { test: 'tests/unit/unicode-addresses.test.ts', kind: 'unit' },
      { test: 'tests/unit/routes.test.ts', kind: 'unit' }
    ]
  },
  {
    id: 'pages.menus',
    area: 'pages',
    intent: 'Change the order of pages, and edit the header and footer menus',
    start: 'Business site with child pages, an external menu link and a page outside the menu',
    routes: [
      'item:Pages:Move up',
      'item:Pages:Move down',
      'item:Pages:Edit header menu…',
      'command:header-menu',
      'panel:Pages › Match the header menu',
      'panel:Pages › Edit menu',
      'inspector:Footer › Copy from header menu'
    ],
    outcome:
      'Moving a page says the header menu kept its order; matching it makes page links follow Pages while the external link stays; Edit menu shows the grouping and ungrouping a link leaves the page where it is; Copy from header menu fills the footer’s links; each has its own Undo; the exported submenu works by keyboard and touch',
    scenario: 'Business starter · none',
    proof: [
      { test: 'tests/e2e/page-navigation.mjs', kind: 'e2e', step: 'moving a page in the menu says the menu kept its order' },
      {
        test: 'tests/e2e/page-navigation.mjs',
        kind: 'e2e',
        step: 'match the header menu: page links follow Pages, the external link stays, Notes stays out'
      },
      { test: 'tests/e2e/page-navigation.mjs', kind: 'e2e', step: 'the Undo beside it takes the menu back, leaving Pages as moved' },
      {
        test: 'tests/e2e/child-pages.mjs',
        kind: 'e2e',
        step: 'Edit menu shows the grouping, and ungrouping the link leaves the page where it is'
      },
      { test: 'tests/e2e/page-navigation.mjs', kind: 'e2e', step: 'Copy from header menu fills the footer’s links' },
      { test: 'tests/e2e/child-pages.mjs', kind: 'e2e', step: 'desktop: Enter, Tab and Escape; Space; focus and pointer leaving close it' },
      { test: 'tests/e2e/pages-header.mjs', kind: 'e2e', step: 'the header fits at the default width and down to the minimum' },
      {
        test: 'tests/unit/pages-options-browser.test.ts',
        kind: 'unit',
        step: 'offers Edit header menu… first, which selects the header’s menu and lands on its links'
      },
      {
        test: 'tests/unit/pages-options-browser.test.ts',
        kind: 'unit',
        step: 'offers Edit header menu… in the Command menu, with the same result'
      },
      { test: 'tests/unit/header-menu-browser.test.ts', kind: 'unit' }
    ]
  },
  {
    id: 'pages.header-menu',
    area: 'pages',
    intent: 'Add a page to the header menu, or take it out, from the page’s options',
    start: 'Business site with a page in the header menu and one outside it',
    routes: ['item:Pages:Add to header menu', 'item:Pages:Remove from header menu'],
    outcome:
      'A page outside the menu offers Add to header menu and one in it Remove from header menu; either is one operation that puts the link where a new page’s goes or takes it out, keeping the links under it, the footer and other languages’ menus; a draft, a full, locked or minimum menu, or one filled from elsewhere is refused with the reason',
    scenario: 'Business starter · none',
    proof: [
      {
        test: 'tests/unit/pages-folding-browser.test.ts',
        kind: 'unit',
        step: 'adds a page to the header menu from its options, and offers to take out one that is in it (#2720)'
      },
      { test: 'tests/unit/page-header-menu.test.ts', kind: 'unit' }
    ]
  },
  {
    id: 'pages.home',
    area: 'pages',
    intent: 'Make another page the home page',
    start: 'Business site published under a sub-path, exported once',
    routes: ['item:Pages:Make home page…'],
    outcome:
      'The confirmation names both address changes and the header and footer links to review before anything changes; after the next export an old bookmark to the page still reaches it, with and without JavaScript, and custom menu labels survive',
    scenario: 'Business starter · none',
    proof: [
      {
        test: 'tests/e2e/home-address.mjs',
        kind: 'e2e',
        step: 'Make home page… explains both moves and the links to review before changing anything'
      },
      {
        test: 'tests/e2e/home-address.mjs',
        kind: 'e2e',
        step: 'second export: the old bookmark still reaches About, with and without JavaScript'
      },
      { test: 'tests/e2e/home-address.mjs', kind: 'e2e', step: 'menu labels and unrelated links survive' }
    ]
  },
  {
    id: 'pages.manage',
    area: 'pages',
    intent: 'Duplicate a page, keep one as a draft, or delete one',
    start: 'Business site, a page’s options open in Pages',
    routes: [
      'item:Pages:Duplicate',
      'item:Pages:Duplicate as draft',
      'item:Pages:Make draft',
      'item:Pages:Publish page',
      'item:Pages:Delete page…'
    ],
    outcome:
      'A duplicated draft stays a draft; a draft is previewed but left out of the export and sitemap, and Home can never be one; the export lists drafts left out and published links to them; links to a deleted page go to the replacement chosen; its old addresses are named, and go there or stop working as the author says, and its own address can be kept working too; removing Home hands Home to the first published page',
    scenario: 'unit fixtures · none',
    proof: [
      { test: 'tests/unit/draft-pages.test.ts', kind: 'unit', step: 'keeps a duplicated draft a draft' },
      {
        test: 'tests/unit/no-page-articles.test.ts',
        kind: 'unit',
        step: 'makes a duplicate a draft on request, and otherwise keeps the original publication'
      },
      { test: 'tests/unit/live-capabilities.test.ts', kind: 'unit', step: 'keeps a draft duplicate to the host' },
      { test: 'tests/unit/draft-pages.test.ts', kind: 'unit', step: 'never makes the Home page a draft' },
      {
        test: 'tests/unit/draft-pages.test.ts',
        kind: 'unit',
        step: 'lists the pages to publish, the drafts left out, and published links that go to a draft'
      },
      { test: 'tests/unit/page-remove-links.test.ts', kind: 'unit' },
      { test: 'tests/unit/page-removal-addresses.test.ts', kind: 'unit' },
      {
        test: 'tests/e2e/delete-page-addresses.mjs',
        kind: 'e2e',
        step: 'the confirmation names the old address and waits for the author to say what happens to it'
      },
      { test: 'tests/e2e/delete-page-addresses.mjs', kind: 'e2e', step: 'sent on: both addresses reach the page named' },
      {
        test: 'tests/unit/draft-pages.test.ts',
        kind: 'unit',
        step: 'hands Home to the first published page when Home is removed, never to a draft'
      }
    ],
    gaps: [
      { missing: 'No e2e script chooses Duplicate in Pages (page-languages.mjs duplicates through the project API)', owner: 'pages' },
      { missing: 'No e2e script chooses Make draft or Publish page', owner: 'pages' }
    ]
  },
  {
    id: 'pages.bulk-delete',
    area: 'pages',
    intent: 'Pick several pages and delete them together (#4654)',
    start: 'Business site with a section of subpages, Pages open',
    routes: ['item:Pages:Select pages…'],
    outcome:
      'Cmd/Ctrl+click or Pages options starts Select mode; a click or Space picks a page, Shift picks a range, Home is never picked and Escape ends it; Delete… lists the pages going, how many are subpages, and the first links from the rest of the site that open the replacement instead with how many more; confirming sends every removal as one batch that one Undo takes back',
    scenario: 'unit fixtures · none',
    proof: [
      {
        test: 'tests/unit/pages-select-browser.test.ts',
        kind: 'unit',
        step: 'starts with Cmd/Ctrl+click, picks by click and Shift+click range, never Home, and ends with Escape'
      },
      {
        test: 'tests/unit/pages-select-browser.test.ts',
        kind: 'unit',
        step: 'opens Delete pages with the pages going, a capped list of the links they move, and sends one batch'
      },
      {
        test: 'tests/unit/pages-select-browser.test.ts',
        kind: 'unit',
        step: 'starts from Pages options, after the site’s own actions, and its Cancel ends it'
      },
      {
        test: 'tests/unit/pages-select-browser.test.ts',
        kind: 'unit',
        step: 'asks about the old addresses of the only page picked, as deleting it from its options does'
      },
      { test: 'tests/unit/bulk-page-removal.test.ts', kind: 'unit', step: 'undoes every page and moved link in one step' }
    ],
    gaps: [{ missing: 'No e2e script picks pages in Select mode and deletes them in the built app', owner: 'pages' }]
  },
  {
    id: 'pages.switch',
    area: 'pages',
    intent: 'Go to another page to edit it',
    start: 'Business site with two pages of the same title',
    routes: [
      'panel:Pages › page row',
      'toolbar:Page menu',
      'command:page:*',
      'command:page:more',
      'item:Toolbar:<data>',
      'item:Toolbar:Home',
      'panel:Layers › head switcher',
      'item:page-switch:<data>'
    ],
    outcome:
      'The toolbar’s page menu and the command menu tell same-title pages apart by address, find a page by its address, follow a rename, and open the page shown when chosen by keyboard; the head of Layers names the page, layout or component it shows and opens another page from the same list; Home in the toolbar’s project menu opens the home page from anywhere in the editor',
    scenario: 'Business starter · none',
    proof: [
      { test: 'tests/e2e/page-switchers.mjs', kind: 'e2e', step: 'toolbar page menu shows each address' },
      { test: 'tests/e2e/page-switchers.mjs', kind: 'e2e', step: 'command menu shows and searches by address' },
      { test: 'tests/e2e/page-switchers.mjs', kind: 'e2e', step: 'both menus follow a rename' },
      { test: 'tests/e2e/actions.mjs', kind: 'driver', step: 'another page: chosen in Pages, its heading edited' },
      { test: 'tests/unit/page-switch.test.ts', kind: 'unit' },
      {
        test: 'tests/unit/toolbar-place-browser.test.ts',
        kind: 'unit',
        step: 'goes to the home page from Home in the Project menu, wherever the author is (#3313)'
      },
      {
        test: 'tests/unit/layers-panel-browser.test.ts',
        kind: 'unit',
        step: 'names the page Layers shows in its head, and switches page from there (#953)'
      },
      {
        test: 'tests/unit/layers-panel-browser.test.ts',
        kind: 'unit',
        step: 'labels a component or layout with its kind, and opens a page from it even when it is the page underneath (#953)'
      }
    ],
    gaps: [
      { missing: 'The command menu’s Show more pages row is never chosen by a test', owner: 'pages' },
      { missing: 'No e2e script chooses a page from the switcher in the head of Layers', owner: 'layers' }
    ]
  },
  {
    id: 'pages.collection-switch',
    area: 'pages',
    intent: 'Go to a collection or one of its entries from anywhere',
    start: 'A site with two collections, one of them a large archive',
    routes: ['command:collection:*', 'command:entry:*:*', 'command:entry:more'],
    outcome:
      'The command menu finds a collection or entry by words of its title or collection name in any order, by slug or by address, lists a few of a large collection with the rest a row away, and opens the collection’s list or the entry in the writer once what the open entry holds is saved',
    scenario: 'unit fixtures · none',
    proof: [{ test: 'tests/unit/command-menu-content-browser.test.ts', kind: 'unit' }],
    gaps: [{ missing: 'No e2e script goes to a collection or entry from the command menu', owner: 'pages' }]
  },
  {
    id: 'pages.collection-page',
    area: 'pages',
    intent: 'Edit a collection index from a page switcher and preview it as a visitor',
    start: 'Business site with a ready-made People index and a custom Services index',
    routes: [
      'panel:Pages › collection page row',
      'panel:Pages › Collections › summary',
      'item:collection-pages:<data>',
      'item:Pages:View page',
      'item:Pages:Manage entries',
      'item:Pages:Index settings',
      'item:Pages:Edit index design',
      'item:collection-actions:View collection page',
      'item:collection-actions:Edit index'
    ],
    outcome:
      'The page list, Collections, toolbar, Layers and command menu open the selected index in Edit without creating a layout. View page opens Preview. Back to editing returns to the previous editing context. Content saves an entry before either action, and a protected project still offers the visitor view.',
    scenario: 'Business starter · none',
    proof: [
      {
        test: 'tests/e2e/page-switchers.mjs',
        kind: 'e2e',
        step: 'collection pages are destinations in Pages and the switchers, even with a filter left in Pages'
      },
      {
        test: 'tests/e2e/page-switchers.mjs',
        kind: 'e2e',
        step: 'clicking the collection name or icon goes straight to the next listing, with no flash of the page underneath'
      },
      {
        test: 'tests/e2e/page-switchers.mjs',
        kind: 'e2e',
        step: 'Layers and Inspector follow the listing, with no editing controls for the page underneath'
      },
      {
        test: 'tests/e2e/page-switchers.mjs',
        kind: 'e2e',
        step: 'Content links both ways, saving an entry before showing the updated listing'
      },
      {
        test: 'tests/e2e/page-switchers.mjs',
        kind: 'e2e',
        step: 'View page still explicitly previews a listing, with a way to edit its existing design'
      },
      {
        test: 'tests/e2e/page-switchers.mjs',
        kind: 'e2e',
        step: 'Design index explicitly starts an editable layout, and Undo returns to the same ready-made index'
      },
      {
        test: 'tests/e2e/page-switchers.mjs',
        kind: 'e2e',
        step: 'Content can edit the index directly after saving a post, without changing its layout'
      },
      {
        test: 'tests/e2e/collection-jumps.mjs',
        kind: 'e2e',
        step: 'Content mode lets the author view the index without offering design actions the project would refuse'
      },
      {
        test: 'tests/e2e/page-switchers.mjs',
        kind: 'e2e',
        step: 'the page row opens settings for its index or the custom design for another index'
      },
      { test: 'tests/unit/collection-pages.test.ts', kind: 'unit' },
      { test: 'tests/unit/preview-place-browser.test.ts', kind: 'unit' }
    ]
  },
  {
    id: 'pages.shell',
    area: 'pages',
    intent: 'Leave the site’s header or footer off one landing page',
    start: 'Business site with a landing page',
    routes: ['item:Pages:Page settings', 'inspector:Page settings › Shared header', 'inspector:Page settings › Shared footer'],
    outcome:
      'The canvas shows all four combinations, pages around it keep both, an edit to the shared footer reaches the landing page, and the static export renders each page’s own choice',
    scenario: 'Business starter · none',
    proof: [
      { test: 'tests/e2e/page-shell.mjs', kind: 'e2e', step: 'header off, footer on: the landing page' },
      { test: 'tests/e2e/page-shell.mjs', kind: 'e2e', step: 'an edit to the shared footer reaches the landing page' },
      { test: 'tests/e2e/page-shell.mjs', kind: 'e2e', step: 'static export: each page renders its own choice' },
      { test: 'tests/unit/page-shell.test.ts', kind: 'unit' }
    ]
  },
  {
    id: 'pages.languages',
    area: 'pages',
    intent: 'Add a page in another language, linked to its original',
    start: 'Business site in English',
    routes: [
      'item:Pages:Page settings',
      'item:Pages:Add translation…',
      'inspector:Page settings › Language',
      'inspector:Page settings › Translation of',
      'item:Inspector:Unlink translation'
    ],
    outcome:
      'The preview and the exported website declare each page’s own language and list both versions on both pages; the source export carries the server hook; a site in one language keeps lang="en" and no hook',
    scenario: 'Business starter · none',
    proof: [
      {
        test: 'tests/e2e/page-languages.mjs',
        kind: 'e2e',
        step: 'About duplicated as À propos, then given French and linked in Page settings'
      },
      { test: 'tests/e2e/page-languages.mjs', kind: 'e2e', step: 'the exported website declares the same' },
      { test: 'tests/unit/page-languages.test.ts', kind: 'unit' }
    ]
  },
  {
    id: 'pages.translation-review',
    area: 'pages',
    intent: 'See which translated pages fell behind another version, check them and mark them up to date',
    start: 'Business site with a page linked to its translation',
    routes: [
      'item:Pages:Review translation',
      'inspector:Translation review › Mark up to date',
      'panel:Project health › Translations needing review'
    ],
    outcome:
      'Changing what one version says flags every other version for review in the saved project; marking a version up to date clears its flag; Project health lists each page needing review and leads to its Translation review; History takes a change back with its flags',
    scenario: 'Business starter · none',
    proof: [{ test: 'tests/unit/translation-review.test.ts', kind: 'unit' }],
    gaps: [
      {
        missing: 'No e2e script chooses Review translation from the Pages menu or marks a page up to date in the built app',
        owner: 'pages'
      }
    ]
  },
  {
    id: 'pages.seo',
    area: 'pages',
    intent: 'Set how a page looks in search results and when its link is shared',
    start: 'Business site, a page’s settings open',
    routes: ['item:Pages:Page settings', 'inspector:Page settings › Search & sharing'],
    outcome:
      'The search result, title meter, link card and structured data follow what is typed before it is saved; a page’s own sharing photo or the site’s is shown and labelled; the exported pages carry the same og:image addresses after a reopen; over-long text is kept whole and refused',
    scenario: 'Business starter · none',
    proof: [
      {
        test: 'tests/e2e/seo-view.mjs',
        kind: 'e2e',
        step: 'the search result and the title meter follow the browser title as it is typed, before it is saved (#597)'
      },
      { test: 'tests/e2e/page-sharing.mjs', kind: 'e2e', step: 'two pages with different photos, chosen from the visual picker' },
      { test: 'tests/e2e/page-sharing.mjs', kind: 'e2e', step: 'the exported pages carry the same og:image addresses' },
      {
        test: 'tests/e2e/text-limits.mjs',
        kind: 'e2e',
        step: 'a pasted 342-character description stays whole, refused beside the field, and nothing is saved'
      },
      { test: 'tests/unit/seo-preview.test.ts', kind: 'unit' },
      { test: 'tests/unit/sharing.test.ts', kind: 'unit' },
      { test: 'tests/unit/serp.test.ts', kind: 'unit' }
    ],
    gaps: [
      {
        missing: 'The search and sharing previews still live in each page’s settings; moving them into the SEO view is still to come',
        owner: 'pages',
        issue: 699
      }
    ]
  },
  {
    id: 'pages.seo-view',
    area: 'pages',
    intent: 'Look over every page and post for search in one place',
    start: 'Business site with a blog post and a draft, a section of Home selected',
    routes: ['tab:seo', 'command:panel:*', 'panel:SEO › document list'],
    outcome:
      'The view opens in the canvas’s place and lists the pages in the site’s page order, then the posts by collection, drafts included; choosing one shows it as the view’s document; no key or command acts on the covered canvas; leaving by the rail entry, another panel or a page chosen in the command menu brings the canvas back; the toolbar names the view in the Page menu’s place with the same preview and selection; a chosen post deleted meanwhile leaves nothing chosen',
    scenario: 'Business starter · none',
    proof: [
      {
        test: 'tests/e2e/seo-view.mjs',
        kind: 'e2e',
        step: 'the rail entry opens the SEO view over the canvas, which stays loaded out of reach'
      },
      {
        test: 'tests/e2e/seo-view.mjs',
        kind: 'e2e',
        step: 'the list: pages in the site’s page order, then posts by collection, drafts included'
      },
      { test: 'tests/e2e/seo-view.mjs', kind: 'e2e', step: 'no key acts on the section selected under the view' },
      {
        test: 'tests/e2e/seo-view.mjs',
        kind: 'e2e',
        step: 'the rail entry again leaves the view: the canvas is back as it was, the same preview and the same selection'
      },
      {
        test: 'tests/e2e/seo-view.mjs',
        kind: 'e2e',
        step: 'the chosen post deleted while the view is open: the view falls back to nothing chosen'
      }
    ],
    gaps: [
      {
        missing: 'The view lists and chooses documents; their previews, search settings and a site-wide overview there are still to come',
        owner: 'pages',
        issue: 699
      }
    ]
  },
  {
    id: 'pages.seo-mode',
    area: 'pages',
    intent: 'Move between editing and previewing from the toolbar, with the canvas’s controls only while the canvas shows',
    start: 'Business site with a blog post, a section of Home selected, Layers showing',
    routes: ['toolbar:Edit', 'toolbar:Preview', 'command:preview', 'menu:View > Edit', 'menu:View > Preview'],
    outcome:
      'The Mode switch offers Edit and Preview only, in every window width and for every guest role; while the SEO view or the post writer covers the canvas, the Mode switch, the widths, the width field, preview colors and zoom leave the toolbar and its More menu, the command menu offers no mode switch, and View disables Edit and Preview; they come back with the canvas, an entry previewed in the site included',
    scenario: 'Business starter · none',
    proof: [
      {
        test: 'tests/e2e/seo-view.mjs',
        kind: 'e2e',
        step: 'the Mode switch offers Edit and Preview only, and neither it nor the command menu offers them while the view is open (#2887)'
      },
      { test: 'tests/unit/toolbar-place-browser.test.ts', kind: 'unit' },
      { test: 'tests/unit/app-menu.test.ts', kind: 'unit' },
      { test: 'tests/unit/view-menu.test.ts', kind: 'unit' }
    ],
    gaps: [
      {
        missing:
          'View > Edit and View > Preview are covered by unit tests over the template and renderer dispatch, not yet chosen through the installed application menu in an e2e script',
        owner: 'pages'
      }
    ]
  },
  {
    id: 'pages.open-in-browser',
    area: 'pages',
    intent: 'Open the live local preview of the page being previewed in the default browser, without exporting first',
    start: 'Business site, Preview showing the Home page',
    routes: ['menu:View > Open in Browser'],
    outcome:
      'The Previewing bar offers Open in browser (not for a component on its own or a live-session guest), and View > Open in Browser does the same from either mode; the page opens in the browser as visitors see it, at the address the bar shows',
    scenario: 'Business starter · none',
    proof: [
      { test: 'tests/unit/app-menu.test.ts', kind: 'unit' },
      { test: 'tests/unit/preview-browser-url.test.ts', kind: 'unit' },
      { test: 'tests/unit/engine.test.ts', kind: 'unit' }
    ],
    gaps: [
      {
        missing:
          'The Previewing bar button and the installed menu item are not yet chosen in an e2e script that sees the browser link handed to the desktop',
        owner: 'pages'
      }
    ]
  },
  {
    id: 'pages.seo-health',
    area: 'pages',
    intent: 'Find what is holding the site back in search and AI answers, and fix it',
    start: 'Business site with no public URL, Home hidden from search, an undescribed page and post picture, a “Click here!” link',
    routes: ['command:health', 'dialog:Project health › Search & AI readiness'],
    outcome:
      'Project health counts the warnings to fix and lists every finding by area, the warnings first and the optional notes folded below them; its area and severity filters each count the findings they list; a finding with one place to fix it leads to that field or element, and an unlinked page says what to do instead; a row fixed while the dialog is open goes, leaving focus elsewhere where it is and moving focus on its own action to the section heading',
    scenario: 'Business starter · none',
    proof: [
      {
        test: 'tests/e2e/seo-health.mjs',
        kind: 'e2e',
        step: 'Project health counts Search & AI readiness on its own, by area: what needs fixing first, the notes folded below it'
      },
      {
        test: 'tests/e2e/seo-health.mjs',
        kind: 'e2e',
        step: 'the filters show one area, one severity, or both; every count is what the choice lists'
      },
      {
        test: 'tests/e2e/seo-health.mjs',
        kind: 'e2e',
        step: 'a finding fixed while the dialog is open takes its row with it; focus elsewhere stays where it is'
      },
      { test: 'tests/e2e/seo-health.mjs', kind: 'e2e', step: 'site: Go to Public URL opens Site details at the field' },
      {
        test: 'tests/e2e/seo-health.mjs',
        kind: 'e2e',
        step: 'element: from the post, Show on page selects the link’s menu in the shared header'
      },
      { test: 'tests/unit/seo-audit.test.ts', kind: 'unit' },
      { test: 'tests/unit/seo-health.test.ts', kind: 'unit' }
    ]
  },
  {
    id: 'pages.health-rules',
    area: 'pages',
    intent: 'Turn off a Project health check this site does not need, or show it at another severity',
    start: 'a Project health finding whose check can be tuned',
    routes: [
      'item:HealthRules:Turn off',
      'item:HealthRules:Error',
      'item:HealthRules:Warning',
      'item:HealthRules:Info',
      'item:HealthRules:Use the check’s own severity',
      // Sample content's one menu for its group (#5886): each check its items come from, turned off by name.
      'item:HealthRules:<data>'
    ],
    outcome:
      'The rule is saved in the project for everyone on it: a check turned off leaves Project health, the status bar count, the export dialog and what the AI reads, and comes back when turned on again; a changed severity lists the finding at that level; a check whose findings stop the website being made cannot be tuned (#4553)',
    scenario: 'Business starter · none',
    proof: [
      {
        test: 'tests/unit/health-rules.test.ts',
        kind: 'unit',
        step: 'leaves out every finding of a rule turned off, and shows a changed one at its level, remembering its own'
      },
      {
        test: 'tests/unit/health-rules.test.ts',
        kind: 'unit',
        step: 'drops a rule turned off from what the status bar counts, and brings it back when turned on again'
      },
      {
        test: 'tests/unit/health-rules.test.ts',
        kind: 'unit',
        step: 'turns off a Search & AI readiness check in the audit Project health, the export dialog and the AI read'
      },
      { test: 'tests/unit/health-rules.test.ts', kind: 'unit', step: 'refuses a check whose findings stop the website being made' }
    ]
  },
  {
    id: 'pages.outline',
    area: 'pages',
    intent: 'Check the page’s heading outline',
    start: 'A page open',
    routes: ['command:outline'],
    outcome:
      'The outline lists the page’s headings in order, with the shared header and footer around them, and leaves out a heading with no words; a skipped subheading inside rich text is made Heading 3 in one step, changing only its block',
    scenario: 'unit fixtures · none',
    proof: [
      {
        test: 'tests/unit/heading-outline.test.ts',
        kind: 'unit',
        step: 'changes a skipping subheading’s level in its rich text, leaving the rest of the text as it was'
      }
    ],
    gaps: [{ missing: 'No e2e script opens the page outline', owner: 'pages' }]
  },
  {
    id: 'pages.header-notice',
    area: 'pages',
    intent: 'Put a short notice across the top of every page',
    start: 'Business site, the shared header selected in Layers',
    routes: ['tab:layers', 'inspector:Header › Notice'],
    outcome:
      'The Inspector names the pages that inherit the header; the notice and its link show on Home and on a direct visit to Contact in the static export, wrap above the phone menu button, and go from both when cleared',
    scenario: 'Business starter · none',
    proof: [
      {
        test: 'tests/e2e/header-notice.mjs',
        kind: 'e2e',
        step: 'select the shared header in Layers: the Inspector names the three pages that inherit it'
      },
      { test: 'tests/e2e/header-notice.mjs', kind: 'e2e', step: 'static export: Home and a direct visit to Contact both show the notice' },
      { test: 'tests/e2e/header-notice.mjs', kind: 'e2e', step: 'remove the notice once: both pages update' }
    ]
  },
  // ---- layers ----
  {
    id: 'layers.select',
    area: 'layers',
    intent: 'Pick an element on the page or in Layers, or the one around it',
    start: 'Business site open, nothing selected',
    routes: [
      'canvas:click',
      'canvas:double-click',
      'item:context-menu:Select *',
      'item:context-menu:Inspect',
      'item:Layers:Inspect',
      'item:Inspector:Select *',
      'key:Escape',
      'tab:layers',
      'panel:Layers › row',
      'item:Inspector:<data>',
      'item:StatusBar:<data>'
    ],
    outcome:
      'A first click picks the section and the next the card or heading inside it; the editor’s selection is the element clicked; a code component’s placement, then its marked part, are picked in turn; a section picked in Layers is selected and scrolled into view, and picking it again brings it back after the page has scrolled away',
    scenario: 'Business starter · none',
    proof: [
      {
        test: 'tests/e2e/actions.mjs',
        kind: 'driver',
        step: 'inline text: the code section selected, its heading edited after a double click, typed over and committed'
      },
      {
        test: 'tests/e2e/snapshot.mjs',
        kind: 'driver',
        step: 'the preview’s heading is located, selected, and seen as the editor’s selection'
      },
      { test: 'tests/e2e/smoke.mjs', kind: 'e2e', step: 'select the hero, then its heading' },
      { test: 'tests/e2e/code-slots.mjs', kind: 'e2e', step: 'a click on the marked element selects the placement, the next one its part' },
      { test: 'tests/unit/selection.test.ts', kind: 'unit', step: 'goes section, then card, then the card’s heading' },
      { test: 'tests/e2e/keep-selection.mjs', kind: 'e2e', step: 'Gallery picked in Layers shows at desktop width' },
      {
        test: 'tests/e2e/keep-selection.mjs',
        kind: 'e2e',
        step: 'clicking the selected Gallery row again brings it back once the page has scrolled away'
      },
      { test: 'tests/e2e/reveal.mjs', kind: 'e2e', step: 'open the FAQ on Contact from Layers' },
      { test: 'tests/unit/layers-panel-browser.test.ts', kind: 'unit' },
      { test: 'tests/unit/layers.test.ts', kind: 'unit' },
      { test: 'tests/unit/keep-selection-browser.test.ts', kind: 'unit' }
    ],
    gaps: [
      {
        missing:
          'Select <the element around it> in the canvas and Inspector menus, and Escape stepping out to it, are never chosen by an e2e script',
        owner: 'layers'
      },
      { missing: 'Inspect in the canvas and Layers menus is never chosen by an e2e script', owner: 'layers' }
    ]
  },
  {
    id: 'layers.multi-select',
    area: 'layers',
    intent: 'Select several layers and act on them together',
    start: 'Business site open, Layers showing',
    routes: ['panel:Layers › Shift-click', 'panel:Layers › Cmd/Ctrl-click', 'panel:Layers › Shift+↑/↓', 'key:Escape'],
    outcome:
      'Shift picks a range of side-by-side rows and a plain click one row; layers that cannot go together are refused with a reason; Escape keeps only the selection; acting on the set is one change that keeps their order',
    scenario: 'Business starter · none',
    proof: [
      {
        test: 'tests/e2e/actions.mjs',
        kind: 'driver',
        step: 'modifiers are held for a click and let go after it: Shift selects a range of rows, a plain click one row'
      },
      {
        test: 'tests/e2e/flows.mjs',
        kind: 'e2e',
        step: 'select two sections by keyboard alone and move them to another page as one change (#167)'
      },
      { test: 'tests/e2e/wrap.mjs', kind: 'e2e', step: 'Shift-click picks both buttons in Layers' },
      { test: 'tests/unit/layer-set.test.ts', kind: 'unit' },
      { test: 'tests/unit/layer-group.test.ts', kind: 'unit' }
    ]
  },
  {
    id: 'layers.reorder-drag',
    area: 'layers',
    intent: 'Reorder sections by dragging them',
    start: 'Business site Home, a section selected',
    routes: ['canvas:drag section grip', 'panel:Layers › drag row'],
    outcome:
      'The section dragged by its canvas grip, or its Layers row dragged, lands in its new place as one change, saved in the page document; a grip drag held at the canvas edge scrolls the page and drops where the line shows',
    scenario: 'welcome · none; Business starter · none',
    proof: [
      { test: 'tests/e2e/actions.mjs', kind: 'driver', step: 'reorder by the canvas grip' },
      { test: 'tests/e2e/actions.mjs', kind: 'driver', step: 'reorder in Layers' },
      { test: 'tests/e2e/flows.mjs', kind: 'e2e', step: 'drag to reorder: canvas grip and layers' },
      { test: 'tests/e2e/drag-scroll.mjs', kind: 'e2e', step: 'held at the bottom edge, the page scrolls with no more movement' },
      { test: 'tests/e2e/drag-scroll.mjs', kind: 'e2e', step: 'the release moves the section to the place shown' }
    ]
  },
  {
    id: 'layers.move',
    area: 'layers',
    intent: 'Move elements up, down, into a container or to another page, without dragging',
    start: 'Business site, one element or several layers selected',
    routes: [
      'key:ArrowUp',
      'key:ArrowDown',
      'command:sel:*',
      'item:Layers:Move up',
      'item:Layers:Move down',
      'item:context-menu:Move up',
      'item:context-menu:Move down',
      'item:context-menu:Move left',
      'item:context-menu:Move right',
      'item:Layers:Move into…',
      'item:Layers:Move within…',
      'item:context-menu:Move within…',
      'item:Layers:Move to page…',
      'item:Layers:<data>'
    ],
    outcome:
      'Shift+Cmd/Ctrl+↓ on a Layers row moves it one place as one change named in History; several layers move as a block, into a container in their order, and two sections move to the end of another page as one change',
    scenario: 'Business starter · none',
    proof: [
      {
        test: 'tests/unit/command-menu-selection-actions-browser.test.ts',
        kind: 'unit',
        step: 'moves the selection up and down as its keys do'
      },
      { test: 'tests/e2e/history-steps.mjs', kind: 'e2e', step: 'edits made with the editor’s own controls' },
      { test: 'tests/unit/layer-set.test.ts', kind: 'unit', step: 'moves a run up and down as a block' },
      { test: 'tests/unit/layer-set.test.ts', kind: 'unit', step: 'moves them into a container in their order' },
      {
        test: 'tests/e2e/flows.mjs',
        kind: 'e2e',
        step: 'select two sections by keyboard alone and move them to another page as one change (#167)'
      },
      {
        test: 'tests/unit/layer-set.test.ts',
        kind: 'unit',
        step: 'moves two sections to the end of another page, in order, and off this one'
      },
      {
        test: 'tests/unit/cut-and-move-within.test.ts',
        kind: 'unit',
        step: 'takes the last section to the top in one change, which one Undo takes back'
      }
    ],
    gaps: [
      {
        missing:
          'Move up, Move down, Move into… and Move within… (Before…, To the end) in the Layers and canvas menus, and Shift+Cmd/Ctrl+↑, are never chosen by an e2e script',
        owner: 'layers'
      }
    ]
  },
  {
    id: 'layers.lock',
    area: 'layers',
    intent: 'Lock a section or element so nothing changes or deletes it by accident, and unlock it again',
    start: 'Business site, a section selected',
    routes: ['item:context-menu:<data>', 'item:Inspector:Lock', 'item:Layers:<data>'],
    outcome:
      'Lock and Unlock are each one change Undo takes back; a locked section or element, and what it holds, refuses deleting, duplicating, moving and typing on the page, saying why, and the assistant is told of it and refused a change to it; a read-only project offers neither',
    scenario: 'Business starter · none',
    proof: [
      { test: 'tests/unit/lock-actions.test.ts', kind: 'unit', step: 'offers Lock, then Unlock, and each is one change Undo takes back' },
      {
        test: 'tests/unit/lock-actions.test.ts',
        kind: 'unit',
        step: 'holds back delete, duplicate, move and typing on the page for locked content, saying why'
      },
      { test: 'tests/unit/lock-actions.test.ts', kind: 'unit', step: 'offers neither Lock nor Unlock in a read-only project' },
      { test: 'tests/unit/locks.test.ts', kind: 'unit' }
    ],
    gaps: [{ missing: 'Lock and Unlock in the canvas, Layers and Inspector menus are never chosen by an e2e script', owner: 'layers' }]
  },
  {
    id: 'layers.duplicate-delete',
    area: 'layers',
    intent: 'Duplicate or delete an element',
    start: 'Business site, a Layers row selected',
    routes: [
      'key:d',
      'command:sel:*',
      'item:Layers:Duplicate',
      'item:context-menu:Duplicate',
      'item:Inspector:Duplicate',
      'item:Inspector:Duplicate *',
      'key:Delete',
      'key:Backspace',
      'item:Layers:Delete',
      'item:context-menu:Delete',
      'item:Inspector:Delete',
      'item:Inspector:Delete *'
    ],
    outcome:
      'Cmd/Ctrl+D puts a copy right after the original and Delete removes it, each one change listed in History by what it did and where; several layers are copied or deleted together; a deleted section can be pasted back on another page',
    scenario: 'Business starter · none',
    proof: [
      {
        test: 'tests/unit/command-menu-selection-actions-browser.test.ts',
        kind: 'unit',
        step: 'duplicates and deletes the layers selected together, each as one change'
      },
      { test: 'tests/e2e/history-steps.mjs', kind: 'e2e', step: 'edits made with the editor’s own controls' },
      { test: 'tests/unit/layer-set.test.ts', kind: 'unit', step: 'duplicates Gallery and Testimonials together' },
      { test: 'tests/e2e/flows.mjs', kind: 'e2e', step: 'copy a section, delete it, then paste it on another page' },
      { test: 'tests/unit/layer-set.test.ts', kind: 'unit', step: 'deletes them all' },
      {
        test: 'tests/e2e/delete-nested-content.mjs',
        kind: 'e2e',
        step: 'the Delete key takes the Split and everything in it at once, asking nothing; the library keeps its components; one Undo puts it all back'
      },
      {
        test: 'tests/e2e/delete-nested-content.mjs',
        kind: 'e2e',
        step: 'Ungroup, from the Layers menu, puts what was placed in the Split in its place, selected, as one change'
      },
      {
        test: 'tests/e2e/delete-nested-content.mjs',
        kind: 'e2e',
        step: 'a page’s Section holding a Card offers no Ungroup, and its menu’s Delete takes it with the Card at once'
      },
      { test: 'tests/e2e/delete-nested-content.mjs', kind: 'e2e', step: 'an empty Section is deleted at once, said as itself alone' },
      { test: 'tests/e2e/delete-part.mjs', kind: 'e2e', step: 'the eyebrow goes from its menu' },
      { test: 'tests/e2e/delete-part.mjs', kind: 'e2e', step: 'the heading goes with Backspace, and the section stays' },
      { test: 'tests/e2e/delete-part.mjs', kind: 'e2e', step: 'the Layers row’s menu deletes it, and focus goes on to the section' },
      { test: 'tests/e2e/delete-part.mjs', kind: 'e2e', step: 'a quote is required: no Delete, and Backspace says why' },
      { test: 'tests/unit/part-delete.test.ts', kind: 'unit' },
      {
        test: 'tests/e2e/copy-paste.mjs',
        kind: 'e2e',
        step: 'an element just inserted from the Insert panel answers ⌘C and Backspace, with focus still on its tile (#898)'
      },
      { test: 'tests/unit/delete-nested.test.ts', kind: 'unit' }
    ],
    gaps: [
      { missing: 'Duplicate in the Layers, canvas and Inspector menus is never chosen by an e2e script', owner: 'layers' },
      {
        missing: 'Delete in the Inspector menu is never chosen by an e2e script, nor in the canvas or Layers menu for a whole element',
        owner: 'layers'
      }
    ]
  },
  {
    id: 'layers.rename',
    area: 'layers',
    intent: 'Give a layer a name of my own',
    start: 'Business site, Layers showing',
    routes: ['item:Layers:Rename', 'panel:Layers › F2'],
    outcome: 'The layer’s name field takes typing, keeps its own right-click for the name, and a given name stays after the copy changes',
    scenario: 'Business starter · none',
    proof: [
      { test: 'tests/e2e/spelling.mjs', kind: 'e2e', step: 'a layer’s name field keeps its right-click for the name being typed' },
      { test: 'tests/unit/layers.test.ts', kind: 'unit', step: 'keep a name the author gave after the copy changes' }
    ]
  },
  {
    id: 'layers.copy-paste',
    area: 'layers',
    intent: 'Copy a section to another page',
    start: 'Business site Home, Gallery selected',
    routes: ['key:c', 'key:v', 'item:CopyPaste:Copy', 'item:CopyPaste:<data>', 'command:copy', 'command:paste', 'canvas:Paste'],
    outcome:
      'Gallery copied on Home is pasted on Contact after the section named; Cmd/Ctrl+V works the moment a page switcher has picked the page; Paste is unavailable until something is copied; a text field keeps its own paste; an empty page offers Paste in place of its first section',
    scenario: 'Business starter · none',
    proof: [
      {
        test: 'tests/e2e/copy-paste.mjs',
        kind: 'e2e',
        step: 'Copy and Paste are in the Layers menu, and Paste is unavailable until something is copied'
      },
      { test: 'tests/e2e/copy-paste.mjs', kind: 'e2e', step: 'with focus still on the switcher' },
      { test: 'tests/e2e/copy-paste.mjs', kind: 'e2e', step: 'the command menu copies and pastes too' },
      { test: 'tests/e2e/copy-paste.mjs', kind: 'e2e', step: 'an empty page offers Paste where its first section would go' },
      { test: 'tests/e2e/flows.mjs', kind: 'e2e', step: 'copy a section, delete it, then paste it on another page' },
      { test: 'tests/unit/copy-paste-menus.test.ts', kind: 'unit' },
      { test: 'tests/unit/cross-project-paste.test.ts', kind: 'unit' }
    ]
  },
  {
    id: 'layers.cut',
    area: 'layers',
    intent: 'Cut a section and paste it somewhere else',
    start: 'Business site Home, a section selected',
    routes: ['key:x', 'item:CopyPaste:Cut'],
    outcome:
      'Cut copies the section and removes it as one change that one Undo puts back; Paste then places it as it does a copy; a locked section, a part of a placed component and the shared header are never cut; a text field keeps its own Cut',
    scenario: 'Business starter · none',
    proof: [
      {
        test: 'tests/unit/cut-and-move-within.test.ts',
        kind: 'unit',
        step: 'copies a section and removes it in one change, which one Undo puts back where it was'
      },
      {
        test: 'tests/unit/cut-and-move-within.test.ts',
        kind: 'unit',
        step: 'cuts from the editor’s key handler once, and not again while held'
      }
    ],
    gaps: [{ missing: 'Cut in the Layers and canvas menus, and Cmd/Ctrl+X, are never chosen by an e2e script', owner: 'layers' }]
  },
  {
    id: 'layers.wrap',
    area: 'layers',
    intent: 'Group elements in a Stack, Row or Grid, and ungroup them',
    start: 'Blank site, a section holding a heading, two buttons and a paragraph',
    routes: [
      'command:sel:*',
      'key:g',
      'item:Layers:Wrap in…',
      'item:WrapItems:Wrap* in *',
      'item:WrapItems:Ungroup*',
      'item:WrapItems:Ungroup'
    ],
    outcome:
      'Two buttons are wrapped in a Row from their Layers menu as one change that one Undo takes back; the Row’s menu ungroups it as one change; Cmd/Ctrl+G and Shift+Cmd/Ctrl+G wrap and ungroup the heading once each',
    scenario: 'Blank starter · none',
    proof: [
      { test: 'tests/unit/command-menu-selection-actions-browser.test.ts', kind: 'unit', step: 'wraps and ungroups from the menu' },
      { test: 'tests/e2e/wrap.mjs', kind: 'e2e', step: 'their menu wraps them in a Row as one change' },
      { test: 'tests/e2e/wrap.mjs', kind: 'e2e', step: 'the Row’s menu in Layers ungroups it, as one change, and selects both buttons' },
      { test: 'tests/e2e/wrap.mjs', kind: 'e2e', step: 'Cmd/Ctrl+G wraps the selected heading in a Stack' },
      { test: 'tests/unit/wrap.test.ts', kind: 'unit' }
    ]
  },
  {
    id: 'layers.restructure',
    area: 'layers',
    intent: 'Switch a container between a Stack, Row and Grid, and add, remove or swap a grid’s columns (#4898)',
    start: 'Blank site, a 5 / 7 split inserted from Insert',
    routes: [
      'item:LayoutItems:Switch to *',
      'item:LayoutItems:Add column',
      'item:LayoutItems:Remove empty column',
      'item:LayoutItems:Swap columns',
      'item:LayoutItems:Swap columns * and *'
    ],
    outcome:
      'The split’s Layout actions in the Inspector swap its two columns, add a third that shares the wide one’s tracks, take the empty one away and switch it to a Row, each as one change that one Undo takes back, the columns staying on the twelve tracks',
    scenario: 'Blank starter · none',
    proof: [
      {
        test: 'tests/e2e/columns.mjs',
        kind: 'e2e',
        step: '5 / 7 split: the Inspector’s Layout header swaps, adds and removes its columns and switches it to a Row, one change each (#4898)'
      },
      { test: 'tests/unit/container-layout.test.ts', kind: 'unit' }
    ],
    gaps: [
      {
        missing:
          'Swapping neighbours of three or more columns, and the canvas menu’s copy of these actions, are never chosen by an e2e script',
        owner: 'layers'
      }
    ]
  },
  {
    id: 'layers.hide',
    area: 'layers',
    intent: 'Hide an element on phones only, and find what is hiding something',
    start: 'Business site, Layers showing at phone width',
    routes: ['panel:Layers › eye', 'item:Layers:Select *', 'item:visibility-menu:<data>'],
    outcome:
      'The eye hides or shows the layer at the previewed size only, taking that size’s own exception first; a layer hidden by its container names the nearest one and can select it; a selected section or element offers the same Hide and Show in the canvas and Inspector menus',
    scenario: 'unit fixtures · none',
    proof: [
      { test: 'tests/unit/layers.test.ts', kind: 'unit', step: 'hides a layer on one size only' },
      {
        test: 'tests/unit/layers.test.ts',
        kind: 'unit',
        step: 'explains a hide inherited from a container, only at the size it applies to, naming the nearest'
      },
      { test: 'tests/e2e/conditions.mjs', kind: 'e2e', step: 'a layer the preview shows nowhere stays selectable, with its rule' }
    ],
    gaps: [{ missing: 'No e2e script presses the eye in Layers or chooses Select <what hides it>', owner: 'layers' }]
  },
  {
    id: 'layers.slots',
    area: 'layers',
    intent: 'Fill an empty slot of a placed component from Layers',
    start: 'Blank site: a Section holding a Split with an empty Main and a Sidebar that takes one text or button, and paragraphs beside it',
    routes: ['tab:layers', 'panel:Layers › slot row', 'panel:Layers › drag onto a slot row', 'panel:Insert › tile'],
    outcome:
      'Layers lists the slots in the order the component declares them, each marked empty; a picked slot is where an Insert tile goes, one Undo empties it, and Escape lets it go; a drop the slot’s contract refuses changes nothing, an allowed one moves in as one change, in order; the arrow keys reach the slot rows',
    scenario: 'Blank starter · none',
    proof: [
      {
        test: 'tests/e2e/layers-slots.mjs',
        kind: 'e2e',
        step: 'expanding the Split lists both slots in the order it declares them, each marked empty'
      },
      {
        test: 'tests/e2e/layers-slots.mjs',
        kind: 'e2e',
        step: 'clicking the empty Sidebar row picks it, and a Paragraph tile clicked in Insert goes into it'
      },
      {
        test: 'tests/e2e/layers-slots.mjs',
        kind: 'e2e',
        step: 'two paragraphs dragged together onto the empty Sidebar, which takes one, are refused whole'
      },
      {
        test: 'tests/e2e/layers-slots.mjs',
        kind: 'e2e',
        step: 'a paragraph dragged alone onto the empty Sidebar row moves into it, as one change'
      },
      {
        test: 'tests/e2e/layers-slots.mjs',
        kind: 'e2e',
        step: 'Up and Down pick slot rows, Left collapses a filled slot and Left again goes back to the Split'
      },
      { test: 'tests/e2e/split-layout.mjs', kind: 'e2e', step: 'Layers lists Primary then Secondary, both empty' },
      {
        test: 'tests/e2e/split-layout.mjs',
        kind: 'e2e',
        step: 'with Primary picked in Layers, Insert puts a Statistics section and then a Heading in it'
      }
    ]
  },
  {
    id: 'layers.item-step',
    area: 'layers',
    intent: 'Step to the same part in the next card',
    start: 'Business site, a Services card’s title picked on the page',
    routes: ['canvas:selection chip › Next item', 'canvas:selection chip › Previous item'],
    outcome:
      'Next and Previous select the same title in the next card and back, by pointer and keyboard, scrolling it into view, stepping over cards that hide the part, and never changing the cards',
    scenario: 'Business starter · none',
    proof: [
      { test: 'tests/e2e/item-step.mjs', kind: 'e2e', step: 'Next selects the title in the next card' },
      { test: 'tests/e2e/item-step.mjs', kind: 'e2e', step: 'stepping only moved the selection' },
      { test: 'tests/unit/item-step.test.ts', kind: 'unit' }
    ]
  },
  // ---- inspector ----
  {
    id: 'inspector.edit-text',
    area: 'inspector',
    intent: 'Change the words on the page, with bold, links, subheadings, quotes and lists',
    start: 'Business site Home, the hero heading or a paragraph selected',
    routes: [
      'canvas:double-click text',
      'item:context-menu:Edit text',
      'inspector:Content › Heading',
      'canvas:rich text toolbar',
      'inspector:Content › rich text toolbar'
    ],
    outcome:
      'Typed text is committed to the page document and shown in the Inspector; bold, italic, a page link, line breaks and lists are saved as the field’s rich text, from buttons alone too, and the Inspector’s buttons also make Heading 3, Heading 4 and Quote blocks where the text can show them; rich text the project refuses goes back to what was saved',
    scenario: 'Business starter · none',
    proof: [
      { test: 'tests/e2e/actions.mjs', kind: 'driver', step: 'edited after a double click, typed over and committed' },
      { test: 'tests/e2e/actions.mjs', kind: 'driver', step: 'the Inspector shows the committed text' },
      { test: 'tests/e2e/flows.mjs', kind: 'e2e', step: 'inline text edit' },
      {
        test: 'tests/e2e/inspector-canvas-pick.mjs',
        kind: 'e2e',
        step: 'click another section on the canvas: the hero keeps what was typed, the section clicked keeps its own'
      },
      { test: 'tests/unit/inspector-leave-browser.test.ts', kind: 'unit' },
      { test: 'tests/e2e/flows.mjs', kind: 'e2e', step: 'rich text the project refuses goes back to what was saved' },
      { test: 'tests/e2e/first-edit.mjs', kind: 'e2e', step: 'one click on the main heading puts the caret in it, at the same scale' },
      {
        test: 'tests/e2e/inline-edit-hop.mjs',
        kind: 'e2e',
        step: 'a press on the paragraph saves the heading and carries the editing there, through the heading’s update'
      },
      {
        test: 'tests/e2e/inline-edit-hop.mjs',
        kind: 'e2e',
        step: 'a press back on the heading saves the paragraph and edits the heading again'
      },
      {
        test: 'tests/e2e/next-text-edit.mjs',
        kind: 'e2e',
        step: 'the heading ended with Enter: one click on the paragraph says how to type in it'
      },
      { test: 'tests/unit/canvas-writing-browser.test.ts', kind: 'unit' },
      { test: 'tests/e2e/flows.mjs', kind: 'e2e', step: 'inline rich text: bold, italic and a page link' },
      {
        test: 'tests/e2e/flows.mjs',
        kind: 'e2e',
        step: 'inline rich text: the word double-clicked, and line breaks inside a paragraph (#175)'
      },
      {
        test: 'tests/e2e/flows.mjs',
        kind: 'e2e',
        step: 'lists and links from buttons alone, in Insert, the Inspector and on the canvas (issue #43)'
      },
      { test: 'tests/unit/richtext.test.ts', kind: 'unit' },
      { test: 'tests/unit/richtext-commands.test.ts', kind: 'unit' },
      { test: 'tests/unit/rich-toolbar-browser.test.ts', kind: 'unit' },
      { test: 'tests/unit/inline-link-browser.test.ts', kind: 'unit' }
    ]
  },
  {
    id: 'inspector.fields',
    area: 'inspector',
    intent: 'Change an element’s settings in the Inspector, including text longer than a field allows',
    start: 'Business site, an element or a page’s settings in the Inspector',
    routes: [
      'inspector:Content › select',
      'inspector:Content › text field',
      'inspector:Page settings › Description',
      'inspector:Image › Description'
    ],
    outcome:
      'A select chosen by its label moves the project one step; pasted text over a field’s limit stays whole, marked Not saved, and nothing reaches the project; it is found again after leaving and coming back; shortened, it saves and the page renders it; Escape puts the saved text back',
    scenario: 'welcome · none; Business starter · none',
    proof: [
      { test: 'tests/e2e/actions.mjs', kind: 'driver', step: 'a select in the Inspector, chosen by its label, moves the project one step' },
      { test: 'tests/unit/inspector-fields.test.ts', kind: 'unit' },
      { test: 'tests/unit/inspector-workflows.test.ts', kind: 'unit' },
      {
        test: 'tests/e2e/text-limits.mjs',
        kind: 'e2e',
        step: 'a pasted 328-character image description in the Home hero stays whole and refused'
      },
      {
        test: 'tests/e2e/text-limits.mjs',
        kind: 'e2e',
        step: 'shortened, the image description saves and the canvas renders it as the alt'
      },
      { test: 'tests/e2e/text-limits.mjs', kind: 'e2e', step: 'Escape puts the saved text back' },
      { test: 'tests/unit/text-limits.test.ts', kind: 'unit' }
    ]
  },
  {
    id: 'inspector.lists',
    area: 'inspector',
    intent: 'Edit the cards or questions in a repeated list',
    start: 'Business site, a Services grid or the FAQ on Contact selected',
    routes: [
      'inspector:Content › list › Add',
      'inspector:Content › list › Move',
      'inspector:Content › list › Remove',
      'inspector:Content › list item',
      'canvas:click the revealed answer'
    ],
    outcome:
      'A list stops at its capacity and keeps focus on a moved item; History and Undo name the card and what was done to it; an FAQ question opened in the Inspector opens on the canvas and shows its answer as it is typed, with nothing of it saved',
    scenario: 'Business starter · none',
    proof: [
      { test: 'tests/e2e/flows.mjs', kind: 'e2e', step: 'repeatable lists: capacity, and focus after a move to either end' },
      { test: 'tests/e2e/list-history.mjs', kind: 'e2e', step: 'an add names the card and the list' },
      { test: 'tests/e2e/list-history.mjs', kind: 'e2e', step: 'Undo says what it will undo' },
      { test: 'tests/unit/list-editor.test.ts', kind: 'unit' },
      { test: 'tests/e2e/reveal.mjs', kind: 'e2e', step: 'opening a question in the inspector reveals it on the page' },
      {
        test: 'tests/e2e/reveal.mjs',
        kind: 'e2e',
        step: 'the answer shows as it is typed, at phone and desktop widths, with the caret kept in the field'
      },
      { test: 'tests/unit/reveal-item-browser.test.ts', kind: 'unit' }
    ]
  },
  {
    id: 'inspector.scoped-style',
    area: 'inspector',
    intent: 'Style a section on phones only, or one card without the others',
    start: 'Business site, a section or a pricing plan selected',
    routes: [
      'inspector:Style › Phone',
      'toolbar:Phone',
      'inspector:Style',
      'item:StyleControls:Any width',
      'item:StyleControls:Style by container width',
      'item:StyleControls:<data>'
    ],
    outcome:
      'The phone-only padding override is saved on the section and leaves other sizes alone; an Alt drag while Phone is previewed writes exact pixels to the Phone override only; a style given to one pricing plan leaves its siblings as they were; a container width chosen from its menu saves to that width alone, and Any width goes back to All sizes',
    scenario: 'Business starter · none',
    proof: [
      { test: 'tests/e2e/flows.mjs', kind: 'e2e', step: 'phone-only padding override on selected section' },
      {
        test: 'tests/e2e/spacing-handles.mjs',
        kind: 'e2e',
        step: 'previewing Phone: an Alt drag writes exact pixels to the Phone override only'
      },
      { test: 'tests/e2e/actions.mjs', kind: 'driver', step: 'a breakpoint chosen' },
      { test: 'tests/unit/styles.test.ts', kind: 'unit' },
      { test: 'tests/e2e/flows.mjs', kind: 'e2e', step: 'style one pricing plan without restyling the others (#81)' },
      { test: 'tests/unit/item-styles.test.ts', kind: 'unit' },
      { test: 'tests/unit/style-container-scope-browser.test.ts', kind: 'unit' },
      { test: 'tests/unit/style-scope-preview.test.ts', kind: 'unit' }
    ]
  },
  {
    id: 'inspector.scroll-motion',
    area: 'inspector',
    intent: 'Make a section rise into place as the page scrolls',
    start: 'Business site, a container on a page selected',
    routes: ['inspector:Advanced › Motion'],
    outcome:
      'On scroll saves the default rise on the container in one edit, and Distance, Start and End each change it in one edit that Undo takes back; Preview plays the saved rise as the page scrolls, both ways; Start, Midpoint and End scroll Preview to those points of it with the container still selected, and say what shows there; None removes it; Enter once and On scroll each replace the other in one edit',
    scenario: 'Business starter · none',
    proof: [
      { test: 'tests/e2e/scroll-motion.mjs', kind: 'e2e', step: 'a container at the foot of Home, picked in Layers' },
      {
        test: 'tests/e2e/scroll-motion.mjs',
        kind: 'e2e',
        step: 'On scroll sets the default rise in one edit, which Undo and Redo take back and put back'
      },
      { test: 'tests/e2e/scroll-motion.mjs', kind: 'e2e', step: 'Distance is one edit, taken back and put back the same way' },
      { test: 'tests/e2e/scroll-motion.mjs', kind: 'e2e', step: 'Preview plays the saved rise as the page scrolls' },
      {
        test: 'tests/e2e/scroll-motion.mjs',
        kind: 'e2e',
        step: 'Start, Midpoint and End scroll Preview to those points of the rise, the container still selected'
      },
      { test: 'tests/e2e/scroll-motion.mjs', kind: 'e2e', step: 'None removes the rise in one edit, which Undo takes back' },
      {
        test: 'tests/e2e/scroll-motion.mjs',
        kind: 'e2e',
        step: 'Enter once and On scroll each replace the other in one edit, which Undo takes back'
      },
      { test: 'tests/unit/inspector-scroll-motion-browser.test.ts', kind: 'unit' },
      { test: 'tests/unit/scroll-motion.test.ts', kind: 'unit' },
      { test: 'tests/unit/scroll-motion-preview-bridge-browser.test.ts', kind: 'unit' }
    ]
  },
  {
    id: 'inspector.style-provenance',
    area: 'inspector',
    intent: 'See every rule behind a Style property and go to the one that sets it',
    start: 'A section selected, with a property set on one size or state',
    routes: ['item:StyleProvenance:<data>'],
    outcome:
      'The popover lists each rule that sets the property, which one is in effect and what the others lose to; choosing a row opens its scope and state with the property focused',
    scenario: 'Business starter · none',
    proof: [
      { test: 'tests/unit/style-provenance-browser.test.ts', kind: 'unit' },
      { test: 'tests/unit/style-provenance.test.ts', kind: 'unit' }
    ]
  },
  {
    id: 'inspector.states',
    area: 'inspector',
    intent: 'Style how a card looks on hover and focus',
    start: 'Business site, a Services card selected from the canvas',
    routes: ['inspector:State › Hover', 'inspector:State › Default', 'inspector:State › Reset', 'item:StatePicker:<data>'],
    outcome:
      'The hover background shows on the canvas while Hover is chosen and at rest in Default, in Preview and on another card; the site gets a plain hover rule with nothing of the forced state; reset takes one state or all back',
    scenario: 'Business starter · none',
    proof: [
      { test: 'tests/e2e/style-states.mjs', kind: 'e2e', step: 'choose Hover and give the card a red hover background' },
      { test: 'tests/e2e/style-states.mjs', kind: 'e2e', step: 'the site gets a plain hover rule; nothing of the forced state' },
      { test: 'tests/e2e/style-states.mjs', kind: 'e2e', step: 'a hover and a focus background, both reset at once' },
      { test: 'tests/unit/style-states-browser.test.ts', kind: 'unit' },
      { test: 'tests/unit/inspector-states.test.ts', kind: 'unit' }
    ]
  },
  {
    id: 'inspector.copy-style',
    area: 'inspector',
    intent: 'Copy one section’s style onto another',
    start: 'Business site Home, the Split hero with its own padding',
    routes: ['item:StylePaste:Copy style', 'item:StylePaste:Paste style…'],
    outcome:
      'The hero’s padding, at all sizes and on phones, is pasted onto Content with image without its text, link or photo, as one change one Undo takes back; Phone only pastes the phone values alone',
    scenario: 'Business starter · none',
    proof: [
      { test: 'tests/e2e/style-paste.mjs', kind: 'e2e', step: 'copy the hero’s style from its actions menu' },
      { test: 'tests/e2e/style-paste.mjs', kind: 'e2e', step: 'paste it onto Content with image from its Layers menu' },
      { test: 'tests/e2e/style-paste.mjs', kind: 'e2e', step: 'paste Phone only from the section’s own actions menu' },
      { test: 'tests/unit/style-copy.test.ts', kind: 'unit' }
    ]
  },
  {
    id: 'inspector.style-effects',
    area: 'inspector',
    intent: 'Add filters, a blend mode and an outline to an element',
    start: 'Business site Home, a paragraph of its own selected from Layers',
    routes: [
      'inspector:Style › Appearance › Filter',
      'inspector:Style › Appearance › Blend mode',
      'inspector:Style › Appearance › Outline'
    ],
    outcome:
      'Grayscale and blur are added, reordered and one hidden, written in the list’s order with hidden layers left out; a refused amount, a drop shadow with a site colour the site lacks and an outline’s bad width are each refused where they were typed and reach neither the project nor the site; a blend mode and an outline are saved; on hover the filter is turned off while the resting list stays (#4522)',
    scenario: 'Business starter · none',
    proof: [
      { test: 'tests/e2e/style-effects.mjs', kind: 'e2e', step: 'add grayscale and blur, reorder them, hide one' },
      { test: 'tests/e2e/style-effects.mjs', kind: 'e2e', step: 'a refused amount says why and reaches neither the project nor the site' },
      {
        test: 'tests/e2e/style-effects.mjs',
        kind: 'e2e',
        step: 'a drop shadow typed with a site color there is none of is refused where it was typed'
      },
      { test: 'tests/e2e/style-effects.mjs', kind: 'e2e', step: 'blend mode, and an outline whose bad width is refused' },
      { test: 'tests/e2e/style-effects.mjs', kind: 'e2e', step: 'on hover the filter is turned off, and the resting list stays' },
      { test: 'tests/unit/style-filters.test.ts', kind: 'unit' }
    ]
  },
  {
    id: 'inspector.position',
    area: 'inspector',
    intent: 'Pin an element to the screen or a box, nudge its offsets and float it',
    start: 'Business site Home, a paragraph of its own selected from Layers',
    routes: [
      'inspector:Style › Position › Pin presets',
      'inspector:Style › Position › offset fields',
      'inspector:Style › Position › Float and Clear'
    ],
    outcome:
      'Fixed with Pin bottom right sets that corner and frees the other sides; Shift+Up moves a side by ten and the pin stays chosen; the element holds its place while the canvas scrolls, and picking it from Layers leaves the page where it is; Float and Clear are saved (#4604)',
    scenario: 'Business starter · none',
    proof: [
      { test: 'tests/e2e/position.mjs', kind: 'e2e', step: 'Fixed, pinned to the bottom right' },
      { test: 'tests/e2e/position.mjs', kind: 'e2e', step: 'a nudged side keeps the pin chosen' },
      { test: 'tests/e2e/position.mjs', kind: 'e2e', step: 'it holds its place in the frame while the page scrolls, and stays inside it' },
      { test: 'tests/e2e/position.mjs', kind: 'e2e', step: 'picking it again from Layers leaves the page where it is' },
      { test: 'tests/e2e/position.mjs', kind: 'e2e', step: 'Float wraps the text after it' },
      { test: 'tests/unit/position-box-browser.test.ts', kind: 'unit' }
    ]
  },
  {
    id: 'inspector.handles',
    area: 'inspector',
    intent: 'Drag spacing, gaps, widths and column sizes on the page',
    start: 'Business site Home, the Split hero or a two-column layout selected',
    routes: ['canvas:padding handle', 'canvas:gap handle', 'canvas:max width handle', 'canvas:column divider'],
    outcome:
      'Each drag snaps to a spacing style or Reading width as it moves, saves one edit on release that one Undo takes back, and Escape mid-drag saves nothing; a column divider saves 1fr 2fr that phones leave alone',
    scenario: 'Business starter · none',
    proof: [
      { test: 'tests/e2e/spacing-handles.mjs', kind: 'e2e', step: 'release: one edit saves the spacing style for all sizes' },
      { test: 'tests/e2e/spacing-handles.mjs', kind: 'e2e', step: 'Escape mid-drag puts the page back and saves nothing' },
      {
        test: 'tests/e2e/padding-follow.mjs',
        kind: 'e2e',
        step: 'a release saves the side padding the page showed, as one edit'
      },
      {
        test: 'tests/e2e/split-handles.mjs',
        kind: 'e2e',
        step: 'drag it again and let go: one edit of the variable on the container, which one Undo takes back'
      },
      {
        test: 'tests/e2e/layout-handles.mjs',
        kind: 'e2e',
        step: 'release: one edit saves the gap for all sizes, and one Undo takes it back'
      },
      { test: 'tests/e2e/layout-handles.mjs', kind: 'e2e', step: 'drag the divider a third of the way across' },
      { test: 'tests/unit/spacing-drag.test.ts', kind: 'unit' },
      { test: 'tests/unit/layout-drag.test.ts', kind: 'unit' }
    ]
  },
  {
    id: 'inspector.size-handles',
    area: 'inspector',
    intent: 'Drag a box’s width or height, or an image’s size by its corner, on the page',
    start: 'Business site Home, a heading, an image or a stack selected',
    routes: ['canvas:width handle', 'canvas:height handle', 'canvas:image corner handle'],
    outcome:
      'A heading’s width edge saves its Max width, and Escape mid-drag saves nothing; an image’s corner keeps its shape and saves its width, and with Shift snaps to 16:9 and saves its width and shape together; a stack’s bottom edge saves its min height from the pointer or the keyboard; each is one edit that one Undo takes back',
    scenario: 'Business starter · none',
    proof: [
      { test: 'tests/e2e/size-handles.mjs', kind: 'e2e', step: 'release: one Max width edit' },
      { test: 'tests/e2e/size-handles.mjs', kind: 'e2e', step: 'with Shift the corner goes free' },
      { test: 'tests/e2e/size-handles.mjs', kind: 'e2e', step: 'its bottom edge drags its min height' },
      {
        test: 'tests/e2e/grid-sections.mjs',
        kind: 'e2e',
        step: 'the Split hero’s Copy: its end edge drags the columns it spans, saved as one edit that one Undo takes back'
      },
      {
        test: 'tests/e2e/grid-sections.mjs',
        kind: 'e2e',
        step: 'the Split hero’s Image container: its bottom edge drags its height, saved as one edit that one Undo takes back'
      },
      { test: 'tests/unit/layout-drag.test.ts', kind: 'unit' },
      { test: 'tests/unit/layout-handles-browser.test.ts', kind: 'unit' }
    ]
  },
  {
    id: 'inspector.code-part-size-handles',
    area: 'inspector',
    intent: 'Drag the size of a code component’s part that declares one, on the page',
    start: 'Business site Home, the Split hero’s picture or a feature card’s title picked with Alt-click',
    routes: ['canvas:aspect ratio handle'],
    outcome:
      'A part declaring Aspect ratio alone gets a bottom edge that sets its shape, its width kept, and no padding or margin handles; Escape mid-drag saves nothing; a release saves its aspect ratio to the placement’s styles for the part as one edit that one Undo takes back; a part declaring no size has no handles',
    scenario: 'Business starter · none',
    proof: [
      { test: 'tests/e2e/size-handles.mjs', kind: 'e2e', step: 'release: one Aspect ratio edit' },
      { test: 'tests/e2e/size-handles.mjs', kind: 'e2e', step: 'a part that declares no size' },
      { test: 'tests/unit/spacing-drag.test.ts', kind: 'unit' },
      { test: 'tests/unit/code-part-size-bridge-browser.test.ts', kind: 'unit' }
    ]
  },
  {
    id: 'inspector.image-focus',
    area: 'inspector',
    intent: 'Choose what stays in view when a photo is cropped',
    start: 'Business site Home hero, cropped to 16:9 on phones',
    routes: ['inspector:Image › Focus point', 'inspector:Image › Center'],
    outcome:
      'Dragging on the picture or typing sets the focus for one size and one placement; the canvas, the stylesheet and the export follow; a drag released outside stops at the edge; Escape cancels; Undo takes back one change at a time',
    scenario: 'Business starter · none',
    proof: [
      { test: 'tests/e2e/focus.mjs', kind: 'e2e', step: 'drag the focal point up toward her face' },
      { test: 'tests/e2e/focus.mjs', kind: 'e2e', step: 'type the focus with the keyboard' },
      { test: 'tests/e2e/focus.mjs', kind: 'e2e', step: 'Undo takes back one change at a time' },
      { test: 'tests/unit/focus.test.ts', kind: 'unit' }
    ]
  },
  {
    id: 'inspector.contact-form',
    area: 'inspector',
    intent: 'Set up a contact form that sends to me, and try it without sending real email',
    start: 'Business site with a Contact form',
    routes: ['inspector:Form › Service', 'inspector:Form › Fields', 'inspector:Form › Send a live test', 'preview:Send'],
    outcome:
      'Only the setting the chosen service needs is shown, the others kept; a single-choice question’s choices are named, ordered and removed; a send in Preview is practised and nothing goes out; one real message is sent only when the author confirms a live test',
    scenario: 'Business starter · none',
    proof: [
      { test: 'tests/e2e/flows.mjs', kind: 'e2e', step: 'a contact form shows only the setting its service needs, and keeps the others' },
      {
        test: 'tests/e2e/flows.mjs',
        kind: 'e2e',
        step: 'a contact form asks a single-choice question whose choices the author names, orders and removes (issue #238)'
      },
      { test: 'tests/unit/contact-form-browser.test.ts', kind: 'unit' },
      { test: 'tests/unit/form-service.test.ts', kind: 'unit' },
      { test: 'tests/unit/form-choices.test.ts', kind: 'unit' },
      { test: 'tests/e2e/flows.mjs', kind: 'e2e', step: 'a contact form practises its sends in Preview' },
      { test: 'tests/unit/form-practice.test.ts', kind: 'unit' },
      { test: 'tests/unit/form-rehearsal-browser.test.ts', kind: 'unit' }
    ]
  },
  {
    id: 'inspector.table',
    area: 'inspector',
    intent: 'Add and edit a data table',
    start: 'Business site About page',
    routes: ['panel:Insert › Data table', 'inspector:Content › Table'],
    outcome: 'The table is found and inserted, edited, undone, kept across a reopen, and fits a phone',
    scenario: 'Business starter · none',
    proof: [
      {
        test: 'tests/e2e/flows.mjs',
        kind: 'e2e',
        step: 'a data table on About: find, insert, edit, undo, reopen and fit a phone (issue #179)'
      },
      { test: 'tests/unit/table.test.ts', kind: 'unit' }
    ]
  },
  {
    id: 'inspector.tone',
    area: 'inspector',
    intent: 'Change a section’s tone and layout',
    start: 'Business site, a section selected',
    routes: ['inspector:Tone', 'inspector:Layout'],
    outcome: 'Tone and layout combine on one placement, and a code component offers its tone',
    scenario: 'Business starter · none',
    proof: [
      { test: 'tests/e2e/flows.mjs', kind: 'e2e', step: 'tone and layout combine, and a code component offers its tone' },
      { test: 'tests/unit/variants.test.ts', kind: 'unit' }
    ]
  },
  // ---- styles ----
  {
    id: 'styles.colors',
    area: 'styles',
    intent: 'Change the site’s colours, or make a palette from my brand colour',
    start: 'Business site, Site styles open',
    routes: ['command:styles', 'panel:Site styles › Colors', 'panel:Site styles › Colors › Palette from brand'],
    outcome:
      'Every saved colour shows on its swatch, starts the picker from itself, keeps its opacity, survives a reopen in its own format and undoes as one step; a white brand colour is flagged with a readable text colour on offer; a palette from the brand previews without saving, applies in one step and one Undo puts every colour back',
    scenario: 'Business starter · none',
    proof: [
      { test: 'tests/e2e/colors.mjs', kind: 'e2e', step: 'a run of steps in the picker is one undo step' },
      { test: 'tests/e2e/colors.mjs', kind: 'e2e', step: 'each format survives closing and reopening the project' },
      {
        test: 'tests/e2e/colors.mjs',
        kind: 'e2e',
        step: 'a white brand color is flagged where it is set, with a readable text color on offer'
      },
      { test: 'tests/e2e/colors.mjs', kind: 'e2e', step: 'a color that follows another stays linked' },
      { test: 'tests/unit/color.test.ts', kind: 'unit' },
      {
        test: 'tests/e2e/colors.mjs',
        kind: 'e2e',
        step: 'a palette made from the brand previews without saving, applies in one step, and one undo puts every color back'
      },
      { test: 'tests/unit/palette.test.ts', kind: 'unit' },
      { test: 'tests/unit/theme-contrast.test.ts', kind: 'unit' }
    ]
  },
  {
    id: 'styles.dev-themes',
    area: 'styles',
    intent: 'Try a theme I am making, from its build folder, before it is released',
    start: 'A theme built in studio-themes, its folder named in SITEORIGIN_DEV_PACKS at launch',
    routes: ['status:Development themes', 'dialog:New project', 'panel:App settings › Themes › Reload development themes'],
    outcome:
      'The theme loads from the folder as a development theme (unsigned, its own code trusted for that launch); a project made from each of its site kits in the kit’s own style, and from its default kit in each style variation, shows in the preview, exports as a website, and the exported pages (up to 40 a website) load at desktop and phone widths with no page error or failed request for the export’s own files (#3781)',
    scenario: 'a development theme folder · none',
    proof: [
      { test: 'tests/e2e/theme-check.mjs', kind: 'e2e', step: 'the themes the app loaded from the development folders' },
      { test: 'tests/unit/driver-theme-start.test.ts', kind: 'unit' },
      { test: 'tests/unit/theme-packs.test.ts', kind: 'unit' }
    ],
    gaps: [{ missing: 'Reload development themes after a rebuild is not driven end to end', owner: 'styles' }]
  },
  {
    id: 'styles.library',
    area: 'styles',
    intent: 'Save this site’s styles to my library and apply them to another site',
    start: 'Two projects, Site styles open',
    routes: ['command:styles', 'item:PersonalStyles:Rename…', 'item:PersonalStyles:Remove…'],
    outcome:
      'Site styles saved in one project are listed in another’s Saved styles, reviewed against that site before anything changes (a style whose name the site already uses comes in beside it), applied as one change and taken back whole by one Undo; each saved design is pictured in its own colors and fonts beside the chosen one’s review, and its menu renames it in place or removes it after asking (#5947)',
    scenario: 'Blank starter · none',
    proof: [
      {
        test: 'tests/e2e/saved-styles.mjs',
        kind: 'e2e',
        step: 'Project A: brand, spacing, its own colours and a dark palette, saved to the library from Site styles'
      },
      {
        test: 'tests/e2e/saved-styles.mjs',
        kind: 'e2e',
        step: 'Project B: the saved style is listed, and its review names what changes before anything does'
      },
      {
        test: 'tests/e2e/saved-styles.mjs',
        kind: 'e2e',
        step: 'Apply is one change: the styles land beside B’s own, and one Undo takes them all back'
      },
      { test: 'tests/e2e/saved-styles.mjs', kind: 'e2e', step: 'Rename and remove in the library' },
      { test: 'tests/unit/saved-styles.test.ts', kind: 'unit' },
      { test: 'tests/unit/style-preset.test.ts', kind: 'unit' }
    ]
  },
  {
    id: 'styles.own-schemes',
    area: 'styles',
    intent: 'Keep my colors as a color scheme of my own beside the theme’s style variations, and choose it again later',
    start: 'A site with its colors changed, Site styles open on Basics',
    routes: ['item:SiteStyles:Rename…', 'item:SiteStyles:Update from current colors…', 'item:SiteStyles:Remove…'],
    outcome:
      'Add scheme keeps the site’s colors under a name in the personal style library; its card shows beside the theme’s variations with its swatches, previews on the canvas when pointed at or focused, is chosen as one change that one Undo takes back, is marked in use (or Changed once a color is edited), and is still offered after reopening; its menu renames it, updates it from the site’s colors now, or removes it (#5601)',
    scenario: 'Business starter · none',
    proof: [
      {
        test: 'tests/e2e/saved-styles.mjs',
        kind: 'e2e',
        step: 'A color scheme of the author’s own (#5601): added from the Style variations grid, chosen as one change, kept across reopening'
      },
      {
        test: 'tests/e2e/saved-styles.mjs',
        kind: 'e2e',
        step: 'The scheme is still offered after closing and reopening, and is removed from its menu'
      },
      { test: 'tests/unit/own-color-scheme.test.ts', kind: 'unit' },
      { test: 'tests/unit/saved-styles.test.ts', kind: 'unit' }
    ],
    gaps: [{ missing: 'Rename and Update from current colors are driven in the browser test, not end to end', owner: 'styles' }]
  },
  {
    id: 'styles.fonts',
    area: 'styles',
    intent: 'Choose the fonts and text styles for headings and body text',
    start: 'A site with imported and bundled fonts, Site styles open',
    routes: ['panel:Site styles › Fonts', 'panel:Site styles › Text styles'],
    outcome:
      'Site styles draws its samples in the chosen files; another font moves body text to it in one step; the canvas and the exported site paint the same files; a bundled font chosen by name ships; a text style of the author’s own opens in the Text styles list',
    scenario: 'Blank starter · none',
    proof: [
      { test: 'tests/e2e/fonts.mjs', kind: 'e2e', step: 'Site styles draws its samples in the imported files' },
      { test: 'tests/e2e/fonts.mjs', kind: 'e2e', step: 'choosing another font moves body text to it in one step' },
      { test: 'tests/e2e/fonts.mjs', kind: 'e2e', step: 'the exported site paints the same files' },
      { test: 'tests/e2e/export.mjs', kind: 'e2e', step: 'a bundled font chosen by name really ships' },
      { test: 'tests/unit/fonts.test.ts', kind: 'unit' },
      { test: 'tests/unit/bundled-fonts.test.ts', kind: 'unit' },
      { test: 'tests/e2e/colors.mjs', kind: 'e2e', step: 'a text style of your own opens in Text' },
      { test: 'tests/unit/type-scale.test.ts', kind: 'unit' }
    ]
  },
  {
    id: 'styles.theme-switch',
    area: 'styles',
    intent: 'Switch the site to another theme, including one I installed, and back',
    start: 'Business site on Foundation, Site styles open, with a pack in userData/packs beside a malformed one',
    routes: ['panel:Site styles › Theme'],
    outcome:
      'Every section and what it says is kept; an installed pack loads while a malformed one is listed as refused with its reason, and switching copies its fonts into the project for the preview; switching back leaves the project exactly as it was',
    scenario: 'Business starter · none',
    proof: [
      { test: 'tests/unit/theme-packs.test.ts', kind: 'unit' },
      {
        test: 'tests/e2e/theme-packs.mjs',
        kind: 'e2e',
        step: 'Site styles offers the installed pack, lists the refused one, and switching copies the new font in'
      },
      { test: 'tests/e2e/theme-packs.mjs', kind: 'e2e', step: 'the preview loads the new font from the project' },
      {
        test: 'tests/e2e/no-themes.mjs',
        kind: 'e2e',
        step: 'a project made with the theme opens read-only once the last theme is removed, and to edit once it is back'
      },
      { test: 'tests/unit/pack-loader.test.ts', kind: 'unit' }
    ]
  },
  {
    id: 'styles.theme-update',
    area: 'styles',
    intent: 'Take the theme’s newer version of a section',
    start: 'A project whose installed hero is older than the theme’s',
    routes: ['status:Project health', 'command:health', 'dialog:Project health › Update'],
    outcome:
      'Project health offers the update on opening; Update replaces the definition and its lock entry with the theme’s; Undo puts the older ones back; the page is untouched both ways',
    scenario: 'Business starter · none',
    proof: [
      { test: 'tests/e2e/theme-update.mjs', kind: 'e2e', step: 'reopen: Project health offers the update' },
      { test: 'tests/e2e/theme-update.mjs', kind: 'e2e', step: 'Update replaces the definition and its lock entry with the theme’s' },
      { test: 'tests/e2e/theme-update.mjs', kind: 'e2e', step: 'Undo puts the older definition back' }
    ],
    gaps: [
      { missing: 'The test opens Project health from the status bar; the command menu’s Project health… is not taken', owner: 'styles' }
    ]
  },
  {
    id: 'styles.theme-release-update',
    area: 'styles',
    intent: 'Move a project to a newer release of its theme',
    start: 'A project made with Studio 1.0.0, with Studio 1.1.0 installed since',
    routes: ['status:Project health', 'dialog:Project health › Update to {release}'],
    outcome:
      'The project keeps its look once the newer release installs; Project health offers the release, saying what it changes; Update moves the theme lock’s release, the site’s stylesheet and the theme’s components together; one Undo puts all of it back and the offer returns',
    scenario: 'Blank starter · Studio from a file',
    proof: [
      { test: 'tests/e2e/theme-update.mjs', kind: 'e2e', step: 'Studio 1.1.0 installs, and the project keeps its look' },
      { test: 'tests/e2e/theme-update.mjs', kind: 'e2e', step: 'Project health offers Studio 1.1.0, saying what it changes' },
      {
        test: 'tests/e2e/theme-update.mjs',
        kind: 'e2e',
        step: 'Update to Studio 1.1.0 moves the release, its styles and its components together'
      },
      { test: 'tests/e2e/theme-update.mjs', kind: 'e2e', step: 'one Undo puts the site back on Studio 1.0.0' },
      { test: 'tests/unit/theme-release-update.test.ts', kind: 'unit' }
    ],
    gaps: [{ missing: 'The assistant’s update_theme_release is covered by unit tests, not by a run in the app', owner: 'styles' }]
  },
  {
    id: 'styles.theme-release-compare',
    area: 'styles',
    intent: 'See my own pages before and after a theme update, then decide',
    start: 'A project made with Studio 1.0.0, with Studio 1.1.0 installed since',
    routes: ['dialog:Project health › Compare your pages'],
    outcome:
      'The same page shows before and after side by side, at a desktop’s or a phone’s width, with the site’s own words; closing it changes nothing; Update from it leaves the page it showed, with one Undo',
    scenario: 'Blank starter · Studio from a file',
    proof: [
      { test: 'tests/e2e/theme-update.mjs', kind: 'e2e', step: 'Compare your pages shows the headline before and after, changing nothing' },
      { test: 'tests/e2e/theme-update.mjs', kind: 'e2e', step: 'an edit made meanwhile prepares the pages again' },
      { test: 'tests/e2e/theme-update.mjs', kind: 'e2e', step: 'Update from the comparison leaves the page it showed' },
      { test: 'tests/unit/theme-release-compare-browser.test.ts', kind: 'unit' },
      { test: 'tests/unit/theme-release-pages.test.ts', kind: 'unit' },
      { test: 'tests/unit/theme-release-preview.test.ts', kind: 'unit' }
    ]
  },
  // ---- insert ----
  {
    id: 'insert.panel',
    area: 'insert',
    intent: 'Add a section from the Insert panel, in the variant I want',
    start: 'Business site Home, Insert showing',
    routes: ['tab:insert', 'panel:Insert › tile', 'panel:Insert › Search', 'panel:Insert › Variants'],
    outcome:
      'A pricing section is placed as one change; search finds elements by name and by the words they go by; Insert shows each section’s thumbnail and Variants inserts the option shown; a tile click names the page in History and its confirmation’s Undo takes back its own insert',
    scenario: 'Business starter · none',
    proof: [
      { test: 'tests/e2e/flows.mjs', kind: 'e2e', step: 'insert pricing via Insert panel' },
      { test: 'tests/e2e/insert-destination.mjs', kind: 'e2e', step: 'a click on a tile names the page in History' },
      {
        test: 'tests/e2e/insert-destination.mjs',
        kind: 'e2e',
        step: 'a Gallery inserted at the end of a tall page is scrolled to as the page mounts it'
      },
      { test: 'tests/unit/insert-at.test.ts', kind: 'unit' },
      { test: 'tests/unit/insert-search.test.ts', kind: 'unit' },
      {
        test: 'tests/e2e/theme-packs.mjs',
        kind: 'e2e',
        step: 'Variants lists each option with its own thumbnail, and inserts the option shown'
      },
      { test: 'tests/unit/thumbs.test.ts', kind: 'unit' }
    ]
  },
  {
    id: 'insert.command',
    area: 'insert',
    intent: 'Insert something by typing its name',
    start: 'Blank site with project components, an element selected',
    routes: ['key:k', 'command:Insert:*', 'command:ins:more'],
    outcome:
      'The project’s components lead, the rest wait behind Show more; each row says where it lands and Enter inserts it there; a component never goes inside itself; code components show only in Developer mode',
    scenario: 'Blank starter · none',
    proof: [
      {
        test: 'tests/e2e/command-insert.mjs',
        kind: 'e2e',
        step: 'with nothing typed, the project’s components lead Insert, and the rest open in place'
      },
      { test: 'tests/e2e/command-insert.mjs', kind: 'e2e', step: 'Enter inserts the highlighted one where it said' },
      { test: 'tests/e2e/command-insert.mjs', kind: 'e2e', step: 'a component edited everywhere cannot be inserted into itself' },
      { test: 'tests/unit/command-inserts.test.ts', kind: 'unit' }
    ]
  },
  {
    id: 'insert.placement',
    area: 'insert',
    intent: 'Put a new element exactly where I want it: beside the selection, or dragged into place',
    start: 'Blank site with two sections, a card selected in a grid, Insert showing',
    routes: ['panel:Insert › tile', 'canvas:drag Insert tile'],
    outcome:
      'The tile names the grid before the click and the new card lands beside the selected one; a dragged tile shows a line and label before release, and each drop is one change with one Undo; a gap an Order style keeps it out of is refused with the reason; Escape cancels',
    scenario: 'Blank starter · none',
    proof: [
      {
        test: 'tests/e2e/insert-destination.mjs',
        kind: 'e2e',
        step: 'with the card selected, its tile names the grid before the click, and inserts a second card there'
      },
      {
        test: 'tests/e2e/insert-destination.mjs',
        kind: 'e2e',
        step: 'a component made from a whole section still goes after the section holding the selection'
      },
      { test: 'tests/unit/insert-at.test.ts', kind: 'unit' },
      {
        test: 'tests/e2e/insert-destination.mjs',
        kind: 'e2e',
        step: 'Gallery drags before, between and after the two sections, each in one change'
      },
      { test: 'tests/e2e/insert-destination.mjs', kind: 'e2e', step: 'a gap an Order style keeps it out of is refused, and says why' },
      {
        test: 'tests/e2e/insert-destination.mjs',
        kind: 'e2e',
        step: 'Escape cancels a drag; a tile still inserts from the keyboard afterwards'
      },
      {
        test: 'tests/e2e/blocks.mjs',
        kind: 'e2e',
        step: 'with Column 1 selected, the Feature card’s tile names the column, and its click puts the card there in one change'
      },
      { test: 'tests/e2e/blocks.mjs', kind: 'e2e', step: 'the Stat card’s tile drags into Column 2, in one change' },
      { test: 'tests/e2e/blocks.mjs', kind: 'e2e', step: 'the Testimonial card’s tile drags into the Proof section’s slot, in one change' },
      {
        test: 'tests/e2e/blocks.mjs',
        kind: 'e2e',
        step: 'the full slot takes no second block: a click on its tile with the slot’s card selected says so, and adds nothing'
      },
      {
        test: 'tests/e2e/slot-targets.mjs',
        kind: 'e2e',
        step: 'a Paragraph dragged from Insert draws a surface for each empty slot, at least 72px tall, and drops into Main'
      },
      {
        test: 'tests/e2e/slot-targets.mjs',
        kind: 'e2e',
        step: 'with Sidebar’s column collapsed to no height, a drop below where the column shows still goes into Sidebar'
      },
      {
        test: 'tests/e2e/slot-targets.mjs',
        kind: 'e2e',
        step: 'an Image dragged over Sidebar, which takes only text, says so on Sidebar; Escape leaves everything as it was'
      },
      {
        test: 'tests/e2e/slot-targets.mjs',
        kind: 'e2e',
        step: 'Preview shows no slot placeholder, and no slot address, anywhere on the page'
      },
      { test: 'tests/e2e/split-layout.mjs', kind: 'e2e', step: 'both slots show an empty drop target on the canvas, side by side' },
      {
        test: 'tests/e2e/split-layout.mjs',
        kind: 'e2e',
        step: 'a Paragraph dragged from Insert drops into Secondary, which stays on the right while Primary is empty'
      },
      { test: 'tests/unit/split-layout-browser.test.ts', kind: 'unit' },
      { test: 'tests/unit/insert-drop.test.ts', kind: 'unit' }
    ]
  },
  {
    id: 'insert.canvas-add',
    area: 'insert',
    intent: 'Add something right where I am on the page',
    start: 'Blank site Home with two sections, the first holding a Row',
    routes: ['canvas:+ below a section', 'canvas:+ inside a Row'],
    outcome:
      'The + below the first section adds a Gallery between the first two sections; the + inside a selected Row adds a Button in it, found from the keyboard; each is one change; Escape and a press outside put the list away; Preview shows no + buttons',
    scenario: 'Blank starter · none',
    proof: [
      {
        test: 'tests/e2e/canvas-insert.mjs',
        kind: 'e2e',
        step: 'Gallery chosen from search lands between Home’s first two sections, in one change'
      },
      { test: 'tests/e2e/canvas-insert.mjs', kind: 'e2e', step: 'a selected Row shows a + inside it' },
      { test: 'tests/e2e/canvas-insert.mjs', kind: 'e2e', step: 'Preview shows no Add buttons' },
      { test: 'tests/e2e/blocks.mjs', kind: 'e2e', step: 'the + inside an empty column offers every block, in its own group' },
      { test: 'tests/e2e/blocks.mjs', kind: 'e2e', step: 'the + inside the Proof section offers only the blocks its slot takes' },
      { test: 'tests/unit/inline-insert.test.ts', kind: 'unit' }
    ]
  },
  {
    id: 'insert.empty-page',
    area: 'insert',
    intent: 'Begin filling an empty page',
    start: 'A Blank site’s empty Home',
    routes: ['canvas:a layout to start from', 'canvas:Browse all sections', 'canvas:Write with AI', 'canvas:Paste'],
    outcome:
      'The canvas outlines the room for the first section between the shared header and footer, in the editor only, and offers the theme’s opening sections there (#6759); one goes in with a click and takes the note’s place, Browse all sections opens Insert with its search focused; Paste is offered where the first section would go',
    scenario: 'Blank starter · none',
    proof: [
      {
        test: 'tests/e2e/starter-content.mjs',
        kind: 'e2e',
        step: 'a starting point goes in with one click, as the page’s first section, and takes the note’s place (#6759)'
      },
      {
        test: 'tests/e2e/starter-content.mjs',
        kind: 'e2e',
        step: 'Browse all sections opens Insert, and the first section placed takes the note’s place'
      },
      { test: 'tests/unit/opening-sections.test.ts', kind: 'unit' },
      { test: 'tests/e2e/starter-content.mjs', kind: 'e2e', step: 'Preview shows the page as visitors get it, without the note' },
      { test: 'tests/e2e/copy-paste.mjs', kind: 'e2e', step: 'an empty page offers Paste where its first section would go' }
    ]
  },
  {
    id: 'insert.columns',
    area: 'insert',
    intent: 'Lay content out in columns or an empty grid, and fill it',
    start: 'Blank site, Insert showing',
    routes: [
      'panel:Insert › 2 columns',
      'panel:Insert › 3 columns',
      'inspector:Column layout',
      'panel:Insert › Grid',
      'canvas:click an empty column'
    ],
    outcome:
      'One click adds a Grid of empty framed columns as one change with the first selected, and Insert fills the selected column; the frames show only while editing and never reach the project’s files; columns stack on phones; a Section placement arranges its own columns from the Inspector',
    scenario: 'Blank starter · none',
    proof: [
      {
        test: 'tests/e2e/columns.mjs',
        kind: 'e2e',
        step: '2 columns: one change adds a Grid with two empty, framed columns side by side, the first selected to fill'
      },
      { test: 'tests/e2e/columns.mjs', kind: 'e2e', step: 'a Section placement arranges its columns from the Inspector, without Parts' },
      { test: 'tests/unit/insert-grid-css.test.ts', kind: 'unit' },
      {
        test: 'tests/e2e/empty-layout.mjs',
        kind: 'e2e',
        step: 'insert a Grid from the Insert panel: it goes into a new Section and shows as a framed, three-column box'
      },
      { test: 'tests/e2e/empty-layout.mjs', kind: 'e2e', step: 'the project’s own files and a source export hold none of it' },
      {
        test: 'tests/e2e/empty-layout.mjs',
        kind: 'e2e',
        step: 'with the Grid clicked, a Paragraph inserted from the panel lands inside it'
      },
      { test: 'tests/unit/empty-layout.test.ts', kind: 'unit' }
    ]
  },
  {
    id: 'insert.interactive',
    area: 'insert',
    intent: 'Add a carousel, tabs or a pricing switch that work for visitors',
    start: 'Business site Home, Insert showing',
    routes: [
      'panel:Insert › Media › Carousel',
      'panel:Insert › Content › Tabbed showcase',
      'panel:Insert › Conversion › Pricing with billing switch'
    ],
    outcome:
      'In the exported site at desktop and phone width the slides and tabs work by pointer, keyboard and touch, honour reduced motion, print as a stack and stay reachable without JavaScript',
    scenario: 'Business starter · none',
    proof: [
      { test: 'tests/e2e/carousel.mjs', kind: 'e2e', step: 'Insert > Media offers the Carousel, and it is placed on Home' },
      { test: 'tests/e2e/carousel.mjs', kind: 'e2e', step: 'without JavaScript every slide shows, wrapped into rows' },
      {
        test: 'tests/e2e/showcase-pricing.mjs',
        kind: 'e2e',
        step: 'Insert offers the Tabbed showcase under Content and Pricing with billing switch under Conversion'
      },
      {
        test: 'tests/e2e/showcase-pricing.mjs',
        kind: 'e2e',
        step: 'without JavaScript every tab’s panel shows under its label, and both periods’ prices, with no tab row or switch'
      },
      { test: 'tests/unit/carousel.test.ts', kind: 'unit' },
      { test: 'tests/unit/foundation-interactive.test.ts', kind: 'unit' }
    ]
  },
  // ---- components ----
  {
    id: 'components.create',
    area: 'components',
    intent: 'Make a reusable component from a blank design, a section on the page or an AI description',
    start: 'A section or heading selected in Layers, or the Create component command on Home',
    routes: [
      'item:Layers:Create component…',
      'item:context-menu:Create component…',
      'item:Inspector:Create component…',
      'command:newcomponent',
      'panel:Components › New component'
    ],
    outcome:
      'A blank component opens for design without Developer mode and one Undo removes it. A section made into a component from Layers retains its content when copied. Build with AI can create and place a component with an editable heading and a slot. One Undo removes both the component and its placement.',
    scenario: 'Blank starter without a model, Business starter with scripted on-device responses',
    proof: [
      {
        test: 'tests/e2e/component-library.mjs',
        kind: 'e2e',
        step: 'Create component starts a blank one without Developer mode, opens its design, and one Undo takes it back (#172)'
      },
      {
        test: 'tests/e2e/component-library.mjs',
        kind: 'e2e',
        step: 'a Section holding content becomes a component from its Layers row, and a copy shows that content (#173)'
      },
      { test: 'tests/e2e/component-library.mjs', kind: 'e2e', step: 'a single heading becomes a component from its Layers row' },
      {
        test: 'tests/e2e/ai-device-component.mjs',
        kind: 'e2e',
        step: 'build with AI, add a slot, then verify the new component and undo'
      },
      { test: 'tests/unit/create-component.test.ts', kind: 'unit' },
      { test: 'tests/unit/new-component.test.ts', kind: 'unit' }
    ],
    gaps: [{ missing: 'Create component… in the canvas and Inspector menus is never chosen by an e2e script', owner: 'components' }]
  },
  {
    id: 'components.edit-everywhere',
    area: 'components',
    intent: 'Change a component everywhere it is placed',
    start: 'Business site, a placed component selected',
    routes: ['item:Inspector:Edit everywhere…', 'toolbar:Done editing'],
    outcome: 'The canvas, Layers and the Inspector agree on the design being edited; a change reaches every placement',
    scenario: 'Business starter · none',
    proof: [
      { test: 'tests/e2e/flows.mjs', kind: 'e2e', step: 'edit a component everywhere: canvas, layers and inspector agree' },
      { test: 'tests/e2e/repeat-as-list.mjs', kind: 'e2e', step: 'Edit everywhere opens the design' },
      { test: 'tests/unit/edit-everywhere.test.ts', kind: 'unit' }
    ]
  },
  {
    id: 'components.studio',
    area: 'components',
    intent: 'Work on a component on its own, with sample content and variants',
    start: 'Blank site with a project component no page places',
    routes: ['panel:Components › Open in Component Studio', 'command:studio:*', 'toolbar:Done editing'],
    outcome:
      'The component opens alone in the isolated preview; variant options, sample content and width change only the preview; a click picks its own part, styled there with Undo and Redo; its placement role is chosen in one undoable step; Done goes back to the page',
    scenario: 'Blank starter · none',
    proof: [
      { test: 'tests/e2e/component-studio.mjs', kind: 'e2e', step: 'it opens in Component Studio from Insert' },
      { test: 'tests/e2e/component-studio.mjs', kind: 'e2e', step: 'variant options and sample content change only the preview' },
      { test: 'tests/e2e/component-studio.mjs', kind: 'e2e', step: 'the Command menu opens it again' },
      {
        test: 'tests/e2e/component-studio.mjs',
        kind: 'e2e',
        step: 'its placement role is chosen in Component Studio, in one undoable step (#661)'
      },
      { test: 'tests/e2e/component-library.mjs', kind: 'e2e', step: 'an unplaced component is shown on its own, at any width (#347)' },
      { test: 'tests/unit/component-studio.test.ts', kind: 'unit' },
      { test: 'tests/unit/studio-samples.test.ts', kind: 'unit' }
    ]
  },
  {
    id: 'components.library',
    area: 'components',
    intent: 'See where my components are used, rename them, and delete the unused ones',
    start: 'Blank site with project components, Components › Your components',
    routes: [
      'item:Components:Rename…',
      'item:Components:Delete component',
      'item:Components:Delete component…',
      'panel:Components › Your components'
    ],
    outcome:
      'Each tile says how often it is used and shows a thumbnail redrawn when its style or the brand changes; its menu lists and shows each placement; deleting a used one reviews where it is used instead; an unused one is deleted and Undo brings it back',
    scenario: 'Blank starter · none',
    proof: [
      {
        test: 'tests/e2e/component-library.mjs',
        kind: 'e2e',
        step: 'usage locations show where a component is placed, and deleting a used one reviews where instead'
      },
      { test: 'tests/e2e/component-library.mjs', kind: 'e2e', step: 'Rename gives a variant a descriptive name and a description' },
      {
        test: 'tests/e2e/component-library.mjs',
        kind: 'e2e',
        step: 'deleting an unused variant keeps the others, and Undo brings it back'
      },
      {
        test: 'tests/e2e/component-library.mjs',
        kind: 'e2e',
        step: 'each component in Your components shows a thumbnail, drawn again when its style changes (#370)'
      },
      { test: 'tests/e2e/thumbs-brand.mjs', kind: 'e2e', step: 'a brand colour change draws again only the card that shows it' },
      { test: 'tests/unit/component-library.test.ts', kind: 'unit' },
      { test: 'tests/unit/component-thumbs.test.ts', kind: 'unit' },
      { test: 'tests/unit/thumb-reads-browser.test.ts', kind: 'unit' }
    ]
  },
  {
    id: 'components.tab',
    area: 'components',
    intent: 'See every component my site has or can use in one place, and find one',
    start: 'Business site Home, the Components tab showing',
    routes: ['tab:components'],
    outcome:
      'Your components (copies nested under their originals), the header and footer, the theme’s whole catalogue and the personal library, each card with its picture, one badge at most and its reach; search and the filters narrow them; opening a card (#3470) opens one of the author’s own in Component Studio with the list beside it and Done back on its card, selects the header or footer where a page shows it, and shows a theme component on its own over the canvas, read-only and live, with Insert here and where it goes, and beside it in the Inspector (or in its bar, without one) its options to try, the ways to a version of the author’s own and where it is used (#6838), let go of as another card opens, the tab closes or the project changes; a saved card is only chosen; with none of its own the site is offered New component and Ask the AI',
    scenario: 'Business starter · none',
    proof: [
      {
        test: 'tests/e2e/components-view.mjs',
        kind: 'e2e',
        step: 'the Components tab sits beside Insert and Assets, and lists the theme’s components the site uses'
      },
      {
        test: 'tests/e2e/components-view.mjs',
        kind: 'e2e',
        step: 'a component of the author’s own is listed under Your components, and opens in Component Studio beside the list'
      },
      {
        test: 'tests/e2e/components-view.mjs',
        kind: 'e2e',
        step: 'a theme component the site hasn’t placed opens on its own, read-only, and Insert here puts it on the page'
      },
      { test: 'tests/e2e/components-view.mjs', kind: 'e2e', step: 'opening another card lets the preview go, and so does closing the tab' },
      { test: 'tests/e2e/components-view.mjs', kind: 'e2e', step: 'the command menu shows the Components panel' },
      {
        test: 'tests/e2e/components-view.mjs',
        kind: 'e2e',
        step: 'locking the design with Components open goes back to Pages, and the rail leaves Components out'
      },
      { test: 'tests/unit/components-view.test.ts', kind: 'unit' },
      { test: 'tests/unit/components-panel-browser.test.ts', kind: 'unit' },
      { test: 'tests/unit/component-open.test.ts', kind: 'unit' },
      { test: 'tests/unit/component-preview-pane-browser.test.ts', kind: 'unit' }
    ]
  },
  {
    id: 'components.preview-own',
    area: 'components',
    intent: 'Make a theme component I am previewing my own, or compare a design of mine with it, while the Inspector isn’t beside it',
    start: 'Business site, a theme component previewed from the Components tab with the right panel hidden or the AI in its place',
    routes: ['item:ComponentPreviewPane:<data>', 'item:ComponentPreviewPane:Nothing', 'item:ComponentPreviewPane:Your design: *'],
    outcome:
      'Your own version in the preview’s bar lists Make an editable copy (or how to, without Developer mode) and Make it my own, each saying what it does or why it can’t be had, Switch placements where it offers it, and Compare with each design made from it; choosing one opens the copy’s dialog, the AI’s, or shows that design beside the original until Nothing or Stop comparing',
    scenario: 'Business starter · none',
    proof: [
      { test: 'tests/unit/component-preview-pane-browser.test.ts', kind: 'unit' },
      { test: 'tests/unit/theme-rebuild-browser.test.ts', kind: 'unit' }
    ]
  },
  {
    id: 'components.duplicate',
    area: 'components',
    intent: 'Copy a component under a new name to make a variant, without moving any placement onto the copy',
    start: 'Blank site with a project component, Insert › Your components or the Inspector of a placed one',
    routes: ['item:Insert:Duplicate…', 'item:Inspector:Duplicate component…'],
    outcome:
      'The copy takes the chosen name (or the next free "copy" name), every placement stays on the original, the announcement opens the copy in Component Studio, and one Undo takes the copy back',
    scenario: 'Blank starter · none',
    proof: [
      {
        test: 'tests/e2e/component-library.mjs',
        kind: 'e2e',
        step: 'Duplicate copies a component under a new name, leaves every placement on it, and one Undo takes it back (#746)'
      },
      { test: 'tests/unit/duplicate-component.test.ts', kind: 'unit' }
    ]
  },
  {
    id: 'components.copy-paste',
    area: 'components',
    intent: 'Copy a component itself and paste a fresh placement of it on another page',
    start: 'Business site with a project component, Insert › Your components or the Inspector of a placed one',
    routes: ['item:Components:Copy', 'inspector:Component › Copy component', 'key:v', 'item:CopyPaste:<data>'],
    outcome:
      'Paste adds one placement of the same definition where Insert would put it, the menus name it ("Paste Services grid"), the definition count stays the same, a theme component pastes as the installed original, and one Undo takes it back',
    scenario: 'Business starter · none',
    proof: [
      { test: 'tests/e2e/copy-paste.mjs', kind: 'e2e', step: 'Copy component in Insert’s Manage menu, then ⌘V on another page' },
      {
        test: 'tests/e2e/copy-paste.mjs',
        kind: 'e2e',
        step: 'Copy component in the Inspector pastes a theme component as the installed original'
      },
      { test: 'tests/unit/component-clipboard.test.ts', kind: 'unit' },
      { test: 'tests/unit/app-clipboard.test.ts', kind: 'unit' }
    ]
  },
  {
    id: 'components.copy-paste-across',
    area: 'components',
    intent: 'Paste a component copied in one project into another project',
    start:
      'Blank project with a project component that places another, copied from Insert › Your components, then closed for a second project',
    routes: ['item:Components:Copy', 'key:v', 'item:CopyPaste:<data>'],
    outcome:
      'Paste lands the component with what it places, its styles and pictures, as one change the Inspector calls imported; an identical one already there is placed again, a changed one is kept beside it as "Pricing card 2", and one Undo takes each back',
    scenario: 'Blank starter · none',
    proof: [
      {
        test: 'tests/e2e/component-copy-paste.mjs',
        kind: 'e2e',
        step: 'Absent: Paste lands Pricing card with its Plan title, placed, as one change the Inspector calls imported'
      },
      {
        test: 'tests/e2e/component-copy-paste.mjs',
        kind: 'e2e',
        step: 'Identical: ⌘V places the Pricing card B has now, and nothing else lands'
      },
      {
        test: 'tests/e2e/component-copy-paste.mjs',
        kind: 'e2e',
        step: 'Changed in B: ⌘V keeps the copy beside it as Pricing card 2, and leaves B’s own as it is'
      },
      { test: 'tests/unit/component-cross-paste.test.ts', kind: 'unit' },
      { test: 'tests/unit/component-clipboard.test.ts', kind: 'unit' }
    ]
  },
  {
    id: 'components.copy-from-tab',
    area: 'components',
    intent: 'Copy a component from its card in the Components tab, open it, or edit one of the author’s own with AI from its menu (#3473)',
    start: 'A project with a component of its own, and a theme component the author has a version of, in the Components tab',
    routes: [
      'item:Components:Copy',
      'item:Components:Copy original',
      'item:Components:Copy your version',
      'item:Components:Copy your version: *',
      'item:Components:<data>',
      'item:Components:Edit with AI'
    ],
    outcome:
      'The arrow keys choose a card and Enter or a click opens it (#3470); Copy on the card, its menu, ⌘C and the studio band copy its component and the tab’s foot says “Copied …” and how to paste it; a theme component with the author’s version offers Copy original or Copy your version, and the original pastes beside that version as the theme’s own, never another copy; the header and footer refuse with why; one Undo takes a paste back. The card’s menu names what opening does (Open in Component Studio, Preview, Show on the page) and offers Edit with AI where the card does',
    scenario: 'Blank starter · none; unit fixtures',
    proof: [
      {
        test: 'tests/e2e/component-copy-paste.mjs',
        kind: 'e2e',
        step: 'Components tab: Pricing card is copied from its card and pasted on another page, and one Undo takes it back'
      },
      {
        test: 'tests/e2e/component-copy-paste.mjs',
        kind: 'e2e',
        step: 'Components tab: the theme’s original of a component with an editable copy is pasted beside that copy, never as another copy'
      },
      { test: 'tests/unit/components-panel-browser.test.ts', kind: 'unit' },
      { test: 'tests/unit/component-clipboard.test.ts', kind: 'unit' },
      { test: 'tests/unit/components-view.test.ts', kind: 'unit' }
    ]
  },
  {
    id: 'components.manage-from-tab',
    area: 'components',
    intent:
      'Manage a component from its card’s menu in the Components tab: rename, duplicate, save, delete, make an editable copy, review theme updates, or find and manage a personal library one',
    start:
      'A project with a component of its own, the theme’s components with an update available, and a personal library component, in the Components tab',
    routes: [
      'item:Components:Rename…',
      'item:Components:Duplicate…',
      'item:Components:Save to personal library',
      'item:Components:Delete component…',
      'item:Components:Delete component',
      'item:Components:Make an editable copy…',
      'item:Components:Review theme updates…',
      'item:Components:Insert',
      'item:Components:Remove from personal library'
    ],
    outcome:
      'The author’s own offers Rename, Duplicate, Save to personal library and, set apart, Delete (reviewing where it is used first); a theme component offers an editable copy, saying nothing placed moves to it, and Review theme updates opens Project health at Updates; a personal library card offers Find in Insert, Rename and Remove, which leaves projects their copies; a live session’s guest has no menu',
    scenario: 'Business starter · none; unit fixtures',
    proof: [
      { test: 'tests/unit/components-panel-browser.test.ts', kind: 'unit' },
      { test: 'tests/unit/components-view.test.ts', kind: 'unit' }
    ],
    gaps: [{ missing: 'No e2e script manages a component from its card’s menu in the Components tab', owner: 'components' }]
  },
  {
    id: 'components.theme-code-copy',
    area: 'components',
    intent: 'Make an editable copy of a theme code component, from the library, one placement or every placement (#3463)',
    start: 'Business site, Insert › a theme section, or the Inspector of a placed theme code component',
    routes: ['item:Insert:Make an editable copy…', 'item:Inspector:Switch * to a copy…'],
    outcome:
      'A project code component that records where it came from opens in the code workspace; from Insert no placement moves and an unplaced section is installed with it in one undo step, from a placement that one switches, and Switch all names how many switch; without Developer mode each says it needs it and offers Settings',
    scenario: 'Business starter · none',
    proof: [
      { test: 'tests/unit/theme-code-copy.test.ts', kind: 'unit' },
      { test: 'tests/unit/theme-code-copy-browser.test.ts', kind: 'unit' }
    ],
    gaps: [{ missing: 'No e2e script makes an editable copy of a theme code component', owner: 'components' }]
  },
  {
    id: 'components.make-it-my-own',
    area: 'components',
    intent:
      'Make a theme section my own: the AI rebuilds it as a design I can edit without Developer mode, with the change I ask for (#3478)',
    start: 'A site on any first-party theme, Components › a theme section’s preview, or the Inspector of a placed theme section',
    routes: ['item:Inspector:Make it my own…'],
    outcome:
      'A managed design of the author’s own that records the theme section it was made from, kept only once it shows on its own at phone and desktop widths, with nothing placed on the site moved and the original left as it is; one Undo takes it back; its card compares it with the original, and Edit and try again reopens its dialog with the change asked for; a section a design can’t reproduce (the header and footer, store, form, block, feed, media player, and one its own theme’s review refuses) is shown disabled with why, as is one no one has reviewed, one changed since, and one the project changed, and each is refused before any model is asked; the original’s preview compares it with the new design side by side',
    scenario: 'Business starter · fake model and isolated preview',
    proof: [
      { test: 'tests/e2e/make-it-my-own.mjs', kind: 'driver', step: 'made the author’s own from its preview in Components' },
      { test: 'tests/e2e/make-it-my-own.mjs', kind: 'driver', step: 'and again from the Inspector of the hero on the page' },
      { test: 'tests/unit/rebuild-review.test.ts', kind: 'unit' },
      { test: 'tests/unit/agent.test.ts', kind: 'unit' },
      { test: 'tests/unit/theme-rebuild.test.ts', kind: 'unit' },
      { test: 'tests/unit/theme-rebuild-offer.test.ts', kind: 'unit' },
      { test: 'tests/unit/theme-rebuild-browser.test.ts', kind: 'unit' }
    ]
  },
  {
    id: 'components.switch-to-your-version',
    area: 'components',
    intent: 'Switch placements of a theme section to the design of my own made from it, here or everywhere (#3479)',
    start:
      'Business site with a design rebuilt from a theme section: its request’s card, the original’s preview in Components, or the Inspector of a placed theme section',
    routes: ['item:Inspector:Switch to your version…'],
    outcome:
      'Every placement of the original is listed with what its content keeps and what it can’t, or why it can’t switch; the placement Make it my own was asked from is chosen, and Switch everywhere chooses every one and says how many placements on how many pages; what can’t carry over is listed before the switch; the chosen placements switch in one change checked against the revision shown, so one Undo switches them all back, and the original stays installed; the original’s card still offers Copy your version',
    scenario: 'Business starter · a design rebuilt from its call to action',
    proof: [
      { test: 'tests/unit/rebuilt-switch.test.ts', kind: 'unit' },
      { test: 'tests/unit/switch-placements-browser.test.ts', kind: 'unit' },
      { test: 'tests/unit/theme-rebuild-offer.test.ts', kind: 'unit' },
      { test: 'tests/unit/components-view.test.ts', kind: 'unit' }
    ],
    gaps: [{ missing: 'No e2e script switches a theme section’s placements to a design rebuilt from it', owner: 'components' }]
  },
  {
    id: 'components.variant',
    area: 'components',
    intent: 'Make one placement its own component, or swap it for another design',
    start: 'A placement of a shared component selected',
    routes: ['item:Inspector:Make unique…', 'item:Inspector:Change section design…', 'item:Inspector:Change design…'],
    outcome:
      'Make unique asks for a name, Cancel changes nothing and suggestions never stack “(unique)”; Change design swaps the placement’s design and keeps the content the two share',
    scenario: 'Blank starter · none; unit fixtures',
    proof: [
      {
        test: 'tests/e2e/component-library.mjs',
        kind: 'e2e',
        step: 'Make unique asks for a name: Cancel changes nothing, a chosen name is kept'
      },
      { test: 'tests/unit/component-reusability.test.ts', kind: 'unit' },
      { test: 'tests/unit/swap-component.test.ts', kind: 'unit' }
    ],
    gaps: [{ missing: 'No e2e script chooses Change section design… or Change design…', owner: 'components' }]
  },
  {
    id: 'components.detach',
    area: 'components',
    intent: 'Turn a placed component into plain elements I can change freely',
    start: 'Blank site with Pricing and a dark call to action placed in a section',
    routes: ['item:Inspector:Detach component', 'item:context-menu:Detach component', 'item:Layers:Detach component'],
    outcome:
      'The elements that replace each placement look the same at phone, tablet and desktop widths, including its tone, repeated cards, button colours and slot content; the library gains nothing; one Undo brings the placement back',
    scenario: 'Blank starter · none',
    proof: [
      {
        test: 'tests/e2e/detach.mjs',
        kind: 'e2e',
        step: 'Detach component is offered in the Inspector, Canvas and Layers menus for the placement'
      },
      { test: 'tests/e2e/detach.mjs', kind: 'e2e', step: 'the detached elements look the same at every width' },
      { test: 'tests/e2e/detach.mjs', kind: 'e2e', step: 'Undo brings back each placement as it was' },
      { test: 'tests/unit/detach-instance.test.ts', kind: 'unit' }
    ]
  },
  {
    id: 'components.repeat',
    area: 'components',
    intent: 'Turn a static card into a list of cards',
    start: 'Blank site, a component’s grid holding one static card, edited everywhere',
    routes: ['item:Inspector:Repeat as list…', 'item:context-menu:Repeat as list…', 'item:Layers:Repeat as list…'],
    outcome:
      'Cancel changes nothing; from Layers the card becomes a list of three in every placement as one change that one Undo takes back and Redo makes again; one placement then edits its second card alone',
    scenario: 'Blank starter · none',
    proof: [
      {
        test: 'tests/e2e/repeat-as-list.mjs',
        kind: 'e2e',
        step: 'the inspector’s menu offers Repeat as list…, and Cancel changes nothing'
      },
      { test: 'tests/e2e/repeat-as-list.mjs', kind: 'e2e', step: 'the canvas offers it too, from the card’s chip' },
      { test: 'tests/e2e/repeat-as-list.mjs', kind: 'e2e', step: 'Layers repeats the card as a list, as one change' },
      { test: 'tests/unit/repeat-as-list.test.ts', kind: 'unit' }
    ]
  },
  {
    id: 'components.share',
    area: 'components',
    intent: 'Use a component I made in another project, or send it as a file',
    start: 'Project A with a component, then project B',
    routes: [
      'item:Inspector:Save to personal library',
      'item:context-menu:Save to personal library',
      'item:Layers:Save to personal library',
      'panel:Components › Saved across projects',
      'item:Components:Update in library',
      'item:Components:Export component…',
      'item:Inspector:Export component…',
      'item:context-menu:Export component…',
      'item:Layers:Export component…',
      'panel:Components › Import component'
    ],
    outcome:
      'Saved from project A, it shows under Saved across projects in B, where one click imports and places it as one change; saved code shows only in Developer mode and asks first; each saved row shows the picture taken when it was saved, can be renamed, exported as a file, or updated from the project it came from without inserting it; Remove from library leaves the copies; Export component… writes a file through the save chooser and Import component… brings one in without placing it',
    scenario: 'Blank starter · none',
    proof: [
      {
        test: 'tests/e2e/saved-components.mjs',
        kind: 'e2e',
        step: 'Project A: a component saved to the personal library from Your components'
      },
      {
        test: 'tests/e2e/saved-components.mjs',
        kind: 'e2e',
        step: 'The placement’s menus in the Inspector, on the canvas and in Layers offer it too'
      },
      { test: 'tests/e2e/saved-components.mjs', kind: 'e2e', step: 'One click imports and places it' },
      {
        test: 'tests/e2e/saved-components.mjs',
        kind: 'e2e',
        step: 'Remove from library takes it out of every project’s Insert, leaving the copies'
      },
      { test: 'tests/unit/saved-components.test.ts', kind: 'unit' },
      { test: 'tests/unit/component-thumb-browser.test.ts', kind: 'unit' },
      { test: 'tests/e2e/saved-components.mjs', kind: 'e2e', step: 'Export component… writes a file through the native save chooser' },
      {
        test: 'tests/e2e/saved-components.mjs',
        kind: 'e2e',
        step: 'Import component… brings a file in through the native open chooser, without placing it'
      },
      { test: 'tests/unit/component-package.test.ts', kind: 'unit' }
    ],
    gaps: [{ missing: 'Insert here in a saved component’s own menu is never chosen by a test', owner: 'components' }]
  },
  {
    id: 'components.slots',
    area: 'components',
    intent: 'Give a component a slot that takes only some content',
    start: 'Blank site, a project component with an empty Body in Component Studio',
    routes: ['inspector:Add slot', 'inspector:Slot › Takes'],
    outcome:
      'Add slot declares it and places it in one Undo; its name and what it takes save together; on a page it takes only what it allows; a tighter contract is refused with the engine’s reason; removing it while content is there reviews where, with a way to each placement, or takes the slot and its content in one change',
    scenario: 'Blank starter · none',
    proof: [
      {
        test: 'tests/e2e/slot-authoring.mjs',
        kind: 'e2e',
        step: 'Add slot declares Buttons and places it inside the selected Body, in one Undo'
      },
      { test: 'tests/e2e/slot-authoring.mjs', kind: 'e2e', step: 'placed on a page, the slot takes one paragraph and nothing else' },
      {
        test: 'tests/e2e/slot-authoring.mjs',
        kind: 'e2e',
        step: 'a tighter contract is refused with the engine’s reason, and the content stays'
      },
      {
        test: 'tests/e2e/slot-authoring.mjs',
        kind: 'e2e',
        step: 'removing the slot while Home fills it reviews where, and Go to placement leaves the studio with the card selected'
      },
      {
        test: 'tests/e2e/slot-authoring.mjs',
        kind: 'e2e',
        step: 'Remove slot and its content takes both in one change, and its Undo puts both back'
      },
      { test: 'tests/unit/removal-review.test.ts', kind: 'unit' },
      { test: 'tests/unit/slot-authoring.test.ts', kind: 'unit' },
      { test: 'tests/unit/slot-contracts.test.ts', kind: 'unit' }
    ]
  },
  {
    id: 'components.turn-into-slot',
    area: 'components',
    intent: 'Turn a container in my component into a slot, keeping what each placement shows',
    start: 'Blank site, a Split component placed twice with different content in its Side column, open in Component Studio',
    routes: [
      'item:turn-into-slot:<data>',
      'inspector:More actions › Turn into slot…',
      'panel:Layers › Turn into slot…',
      'dialog:Turn into slot'
    ],
    outcome:
      'The dialog names the slot after the container; moving the content leaves each placement its own in one change, or the slot is left empty; one Undo puts the design and the pages back; a container that holds a slot, or can’t safely hold one, is offered unavailable with the reason; on the page each placement shows the empty slot and takes a drop',
    scenario: 'Blank starter · none',
    proof: [
      {
        test: 'tests/e2e/turn-into-slot.mjs',
        kind: 'e2e',
        step: 'the Inspector turns the Side column into a slot, each placement keeping its own hours, in one change'
      },
      {
        test: 'tests/e2e/turn-into-slot.mjs',
        kind: 'e2e',
        step: 'one Undo puts the column’s content back in the design, and takes it off the page'
      },
      {
        test: 'tests/e2e/turn-into-slot.mjs',
        kind: 'e2e',
        step: 'Layers turns it into an empty slot instead, and then offers it no more, saying why'
      },
      {
        test: 'tests/e2e/turn-into-slot.mjs',
        kind: 'e2e',
        step: 'on the page, both Splits show the empty slot at once, and a Paragraph dragged onto one lands in it alone'
      },
      { test: 'tests/unit/turn-into-slot.test.ts', kind: 'unit' }
    ]
  },
  {
    id: 'components.placed-slots',
    area: 'components',
    intent: 'See and fill the slots of a component I placed, from the Inspector',
    start: 'Blank site, a card with Media, Actions, Body and Quiet slots placed in a Section, and a component with none',
    routes: [
      'inspector:Slots',
      'inspector:Slots › Add',
      'inspector:Slots › content',
      'inspector:Slots › Move out',
      'inspector:Slots › Clear'
    ],
    outcome:
      'The Inspector lists a placement’s slots in the order it declares them, with what each takes and holds; Add offers only what the slot takes and inserts into it alone, and is off with the reason at its limit; what a slot holds is a click away; Move out and Clear are one Undo each; a component with no slots shows no section',
    scenario: 'Blank starter · none',
    proof: [
      {
        test: 'tests/e2e/placed-slots.mjs',
        kind: 'e2e',
        step: 'the card lists its slots in the order it declares them, with what each takes and holds'
      },
      {
        test: 'tests/e2e/placed-slots.mjs',
        kind: 'e2e',
        step: 'Add on Actions offers only what Actions takes, and inserts into it alone, in one change'
      },
      { test: 'tests/e2e/placed-slots.mjs', kind: 'e2e', step: 'at its limit, Add is off and says why' },
      { test: 'tests/e2e/placed-slots.mjs', kind: 'e2e', step: 'what a slot holds is a click away, each named as Layers names it' },
      { test: 'tests/e2e/placed-slots.mjs', kind: 'e2e', step: 'Move out puts what Actions holds just after the card, in one Undo' },
      { test: 'tests/e2e/placed-slots.mjs', kind: 'e2e', step: 'Clear deletes what Actions holds, in one Undo' },
      { test: 'tests/e2e/placed-slots.mjs', kind: 'e2e', step: 'a component with no slots shows no Slots section' },
      { test: 'tests/unit/slot-overview.test.ts', kind: 'unit' }
    ]
  },
  {
    id: 'components.conditions',
    area: 'components',
    intent: 'Show or hide part of a component depending on its content',
    start: 'Business site, the Services grid edited everywhere',
    routes: ['inspector:Show when', 'inspector:Hide when', 'inspector:Hide when empty'],
    outcome:
      'Rules set in the Inspector are marked in Layers, followed by the preview as values change, and undone and redone; a layer the preview shows nowhere stays selectable',
    scenario: 'Business starter · none',
    proof: [
      { test: 'tests/e2e/conditions.mjs', kind: 'e2e', step: 'show the icon only on one card' },
      { test: 'tests/e2e/conditions.mjs', kind: 'e2e', step: 'the preview follows a placement’s values' },
      { test: 'tests/e2e/conditions.mjs', kind: 'e2e', step: 'undo and redo' },
      { test: 'tests/unit/conditions.test.ts', kind: 'unit' }
    ]
  },
  {
    id: 'components.required',
    area: 'components',
    intent: 'Require a value on every placement of a component, and fill in what one is missing',
    start: 'Blank site, a project component placed twice, one placement’s label cleared, edited everywhere',
    routes: ['inspector:Properties › Required', 'inspector:Content', 'dialog:Project health › Go to field'],
    outcome:
      'The switch makes the property required in one Undo and says how many placements are missing it, never refusing them; a field the component requires says so, and clearing a filled one is refused at the field with the engine’s message, keeping its value and showing no toast; Project health goes to the field of a placement still missing it',
    scenario: 'Blank starter · none',
    proof: [
      { test: 'tests/e2e/required-properties.mjs', kind: 'e2e', step: 'Edit everywhere: turn Required on for Monthly label' },
      { test: 'tests/e2e/required-properties.mjs', kind: 'e2e', step: 'clearing a filled label is refused at the field, which keeps it' },
      {
        test: 'tests/e2e/required-properties.mjs',
        kind: 'e2e',
        step: 'Project health lists the placement missing it and goes to its field'
      },
      { test: 'tests/e2e/required-properties.mjs', kind: 'e2e', step: 'one Undo takes the rule and the finding away' },
      { test: 'tests/unit/required-fields.test.ts', kind: 'unit' },
      { test: 'tests/unit/required-props.test.ts', kind: 'unit' },
      { test: 'tests/unit/component-contract.test.ts', kind: 'unit' }
    ]
  },
  // ---- code ----
  {
    id: 'code.create',
    area: 'code',
    intent: 'Write a component in code',
    start: 'Blank site, Developer mode on, Components showing',
    routes: [
      'panel:Components › New code component',
      'command:newcode',
      'dialog:Code component › Properties',
      'item:PropSchemaEditor:<data>',
      'dialog:Code component › Save'
    ],
    outcome:
      'The properties tab edits the schema before creating, its problems menu going to each problem where it is; saved, the component is inserted and rendered; a keyboard author keeps the undo history; Undo removes the placement, then the component and its file',
    scenario: 'Blank starter · none',
    proof: [
      { test: 'tests/e2e/code.mjs', kind: 'e2e', step: 'the properties tab edits the schema before creating' },
      { test: 'tests/e2e/code.mjs', kind: 'e2e', step: 'save, insert and render' },
      { test: 'tests/e2e/code.mjs', kind: 'e2e', step: 'undo removes the placement, then the component and its file' },
      { test: 'tests/unit/code.test.ts', kind: 'unit' }
    ],
    gaps: [
      {
        missing:
          'No test chooses a problem from the properties tab’s problems menu; the design harness (tests/e2e/design/code-editor.mjs) only photographs it open',
        owner: 'code'
      }
    ]
  },
  {
    id: 'code.diagnostics',
    area: 'code',
    intent: 'See what is wrong with my code and fix it',
    start: 'A code component with a syntax error being written',
    routes: ['dialog:Code component › Diagnostics'],
    outcome:
      'The syntax error shows as a diagnostic before saving; the code checks reject unknown packages, raw HTML and eval, and a fixed component is accepted only when it passes them',
    scenario: 'Blank starter · none',
    proof: [
      { test: 'tests/e2e/code.mjs', kind: 'e2e', step: 'a syntax error shows a diagnostic' },
      { test: 'tests/unit/code.test.ts', kind: 'unit', step: 'returns a fixed component only when it passes the checks' },
      { test: 'tests/unit/build-diagnostics.test.ts', kind: 'unit' }
    ],
    gaps: [
      {
        missing: 'The code-fixing agent runs only with LIVE_FIX=1 and a real key (code.mjs), so no routine run proves the AI fix',
        owner: 'code',
        issue: 130
      }
    ]
  },
  {
    id: 'code.edit',
    area: 'code',
    intent: 'Change the source of a code component, or turn a visual one into code',
    start: 'Blank site with a placed code component, Developer mode on',
    routes: ['item:Inspector:Edit code', 'inspector:Component › Edit code', 'item:Inspector:Convert to code'],
    outcome:
      'The source editor saves an edited schema; a schema changed under unsaved rows is not overwritten; a rename is saved only onto the project it was made against; Convert to code makes a code component whose properties stay editable',
    scenario: 'Blank starter · none; unit fixtures',
    proof: [
      { test: 'tests/e2e/code.mjs', kind: 'e2e', step: 'the source editor saves an edited schema' },
      { test: 'tests/e2e/code.mjs', kind: 'e2e', step: 'moved properties save as one undo step, and the Inspector follows (#4532)' },
      {
        test: 'tests/unit/prop-reorder-browser.test.ts',
        kind: 'unit',
        step: 'edits options as rows: a label keeps its value, and rows move, are added, removed and undone'
      },
      { test: 'tests/e2e/code.mjs', kind: 'e2e', step: 'a schema that changes under unsaved rows is not overwritten by them (#103)' },
      { test: 'tests/e2e/code.mjs', kind: 'e2e', step: 'a rename is saved only onto the project it was made against' },
      { test: 'tests/unit/engine.test.ts', kind: 'unit' }
    ],
    gaps: [
      {
        missing:
          'code.mjs opens the source from the component section’s Edit code button; Edit code in the Inspector’s actions menu and in Insert’s tile menu is never chosen',
        owner: 'code'
      },
      { missing: 'No e2e script chooses Convert to code', owner: 'code' }
    ]
  },
  {
    id: 'code.layout-controls',
    area: 'code',
    intent: 'Let placements of a code component adjust its layout: declare, change and remove a layout control and its canvas handle',
    start: 'Blank site with a code component placed twice, Developer mode on, its code editor open on Layout',
    routes: ['dialog:Layout', 'canvas:layout control divider'],
    outcome:
      'The control and its divider are declared, with what is wrong said beside its field; each placement is dragged to its own value within the bounds and one Undo takes one back; narrowing or removing it names the placements that would lose a value first, and Undo brings them back',
    scenario: 'Blank starter · none; unit fixtures',
    proof: [
      {
        test: 'tests/e2e/layout-controls.mjs',
        kind: 'e2e',
        step: 'the Layout tab declares the control and its divider, saying what is wrong beside a field first'
      },
      {
        test: 'tests/e2e/layout-controls.mjs',
        kind: 'e2e',
        step: 'the divider sets each placement apart, stops at the bounds, and Undo takes back one of them'
      },
      {
        test: 'tests/e2e/layout-controls.mjs',
        kind: 'e2e',
        step: 'narrower bounds name the placement they would reset, and Cancel changes nothing'
      },
      {
        test: 'tests/e2e/layout-controls.mjs',
        kind: 'e2e',
        step: 'removing it names both placements, takes their values with it, and Undo brings everything back'
      },
      { test: 'tests/unit/layout-controls.test.ts', kind: 'unit' }
    ]
  },
  {
    id: 'code.workspace',
    area: 'code',
    intent: 'Edit the project’s own code beside a preview, run its checks and tests, and open it in a code editor',
    start: 'Blank site with a code component and hand-written files under src/, Developer mode on',
    routes: ['command:code-workspace', 'item:Toolbar:Code workspace…'],
    outcome:
      'The workspace lists the code components and the project’s own files, saves a file only over what was read, previews a page or a component in a frame that never speaks for the canvas, runs the Svelte check and the declared npm test, and hands a file or the project to the chosen code editor',
    scenario: 'Blank starter · unit fixtures',
    proof: [
      { test: 'tests/unit/code-workspace-browser.test.ts', kind: 'unit' },
      { test: 'tests/unit/code-workspace-controller.test.ts', kind: 'unit' },
      { test: 'tests/unit/code-files.test.ts', kind: 'unit' },
      { test: 'tests/unit/project-tests.test.ts', kind: 'unit' },
      { test: 'tests/unit/external-editor.test.ts', kind: 'unit' }
    ],
    gaps: [
      { missing: 'No e2e script opens the code workspace from the command menu or runs a project’s tests in the built app', owner: 'code' }
    ]
  },
  {
    id: 'code.packages',
    area: 'code',
    intent: 'See the project’s packages and the website tools with their warnings, and find, add, update or remove a package',
    start: 'A project with packages of its own, Developer mode on',
    routes: ['command:packages'],
    outcome:
      'The Packages dialog lists the packages with offline peer and Node.js warnings and their details, and once the author allows it for the project, searches the npm registry and shows each result’s cautions before it is added at the version shown',
    scenario: 'Blank starter · unit fixtures',
    proof: [
      { test: 'tests/unit/packages-dialog-browser.test.ts', kind: 'unit' },
      { test: 'tests/unit/project-packages-controller.test.ts', kind: 'unit' },
      { test: 'tests/unit/package-registry.test.ts', kind: 'unit' },
      { test: 'tests/unit/project-packages.test.ts', kind: 'unit' }
    ],
    gaps: [{ missing: 'No e2e script opens Packages or adds a package in the built app', owner: 'code' }]
  },
  {
    id: 'code.source',
    area: 'code',
    intent: 'Read the source of a theme component, or the Svelte a page generates',
    start: 'Business site, Developer mode on',
    routes: ['item:Inspector:View source', 'item:Pages:View generated source…'],
    outcome: 'The source view opens on the component (screenshot only)',
    scenario: 'Business starter · none',
    proof: [{ test: 'tests/e2e/tour.mjs', kind: 'design', step: 'source view (Developer mode)' }],
    gaps: [
      { missing: 'Nothing asserts what View source shows; tour.mjs only photographs it', owner: 'code' },
      { missing: 'No test chooses View generated source… or checks what it shows', owner: 'code' }
    ]
  },
  {
    id: 'code.slots',
    area: 'code',
    intent: 'Let a code component take content and expose parts to style',
    start: 'Blank site, a code component that marks a part and shows a slot',
    routes: ['canvas:click the marked part', 'canvas:+ inside the slot'],
    outcome:
      'Both are declared when it is created; content inserted on the canvas goes into the slot; a background set in the Inspector reaches the marked element; neither the website’s build nor the source export carries a marker while the editable project keeps them',
    scenario: 'Blank starter · none',
    proof: [
      {
        test: 'tests/e2e/code-slots.mjs',
        kind: 'e2e',
        step: 'a Stack and a Button inserted on the canvas go into the code component’s slot'
      },
      { test: 'tests/e2e/code-slots.mjs', kind: 'e2e', step: 'a background set in the Inspector reaches the marked element' },
      { test: 'tests/e2e/code-slots.mjs', kind: 'e2e', step: 'neither export carries a marker; the editable project keeps them' },
      { test: 'tests/unit/code-parts.test.ts', kind: 'unit' }
    ]
  },
  // ---- assets ----
  {
    id: 'assets.import',
    area: 'assets',
    intent: 'Add my photos to the library, straight off my phone too',
    start: 'A project open, Assets showing',
    routes: ['tab:assets', 'panel:Assets › Add images', 'dialog:Import review', 'inspector:Image › Choose image › Import'],
    outcome:
      'The images are in the library and the media folder, and the window keeps answering while many large photos import; Add images offers HEIC and the review says what each file becomes; each becomes a web-sized copy, placed at once from the image picker, and ships the right way up',
    scenario: 'welcome · none; Blank starter · none',
    proof: [
      { test: 'tests/e2e/desktop.mjs', kind: 'driver', step: 'an image staged in the session’s imports folder is added through Assets' },
      { test: 'tests/e2e/assistant.mjs', kind: 'driver', step: 'fixture: one image in the library, added through Assets' },
      { test: 'tests/e2e/import.mjs', kind: 'e2e', step: 'import them while the window keeps asking the main process for something' },
      { test: 'tests/unit/photo-import.test.ts', kind: 'unit' },
      { test: 'tests/unit/media.test.ts', kind: 'unit' },
      {
        test: 'tests/e2e/import.mjs',
        kind: 'e2e',
        step: 'phone photos: Add images offers HEIC and TIFF, and the review says what each file of a mixed batch becomes'
      },
      {
        test: 'tests/e2e/import.mjs',
        kind: 'e2e',
        step: 'Assets: a large library image gets a web-sized copy without leaving the builder'
      },
      {
        test: 'tests/e2e/import.mjs',
        kind: 'e2e',
        step: 'the static export ships the placed photo the right way up, with its responsive copies'
      },
      { test: 'tests/e2e/export.mjs', kind: 'e2e', step: 'a rotated, geotagged phone photo placed on Home' },
      { test: 'tests/unit/photo-metadata.test.ts', kind: 'unit' }
    ]
  },
  {
    id: 'assets.responsive',
    area: 'assets',
    intent: 'Have my photos served at the right size on each screen',
    start: 'A project with imported or starter photos',
    routes: ['panel:Assets › Add images'],
    outcome:
      'Each picture has its responsive copies, made in the media worker (in the packaged app too) and served by the preview; the Assets grid and the image picker load the small copies',
    scenario: 'Blank and Business starters · none',
    builds: ['dev', 'packaged'],
    proof: [
      {
        test: 'tests/e2e/import.mjs',
        kind: 'e2e',
        step: 'each picture has its responsive copies, served by the preview under the development frame policy'
      },
      {
        test: 'tests/e2e/import.mjs',
        kind: 'e2e',
        step: '#223: the Assets grid and the image picker load the small copies, not the originals'
      },
      { test: 'tests/e2e/packaged.mjs', kind: 'packaged' },
      { test: 'tests/unit/image-variants.test.ts', kind: 'unit' }
    ]
  },
  {
    id: 'assets.place',
    area: 'assets',
    intent: 'Put a library image on the page',
    start: 'Business site, an image element selected',
    routes: ['inspector:Image › Choose image', 'panel:Assets › image › Use'],
    outcome:
      'A library image already used in the Gallery is placed again from Assets; the picker’s Import reviews a new photo and places it at once',
    scenario: 'Business starter · none',
    proof: [
      { test: 'tests/e2e/flows.mjs', kind: 'e2e', step: 'place a library image already used in the Gallery from Assets (#13)' },
      {
        test: 'tests/e2e/import.mjs',
        kind: 'e2e',
        step: 'the inspector image picker: Choose image → Import reviews the photo and places it at once'
      },
      { test: 'tests/unit/image-placement.test.ts', kind: 'unit' }
    ]
  },
  {
    id: 'assets.gallery-import',
    area: 'assets',
    intent: 'Build a gallery from pictures still on disk',
    start: 'Business site, a Gallery selected',
    routes: ['inspector:Choose images… › Import…', 'inspector:Drop image files on Choose images'],
    outcome:
      'Pictures imported or dropped on the picker join Assets and come in chosen, within the gallery’s limit; nothing is added until Add images',
    scenario: 'Business starter · none',
    proof: [
      {
        test: 'tests/unit/asset-pickers-browser.test.ts',
        kind: 'unit',
        step: 'imports from the chooser into an empty library and chooses what arrives'
      },
      { test: 'tests/unit/gallery-picks.test.ts', kind: 'unit' }
    ]
  },
  {
    id: 'assets.sources',
    area: 'assets',
    intent: 'Show the files on a media host the project is connected to in Assets, connect one, or remove one',
    start: 'A project with an R2 bucket connected',
    routes: [
      'item:SourceSwitcher:Project',
      'item:SourceSwitcher:<data>',
      'item:SourceSwitcher:List media hosts again',
      'item:SourceSwitcher:Add connector…',
      'item:HostedMedia:Remove connector…'
    ],
    outcome:
      'The Assets heading lists Project, each host and Add connector; the host chosen is shown and kept for the project; a host no longer connected falls back to Project; a bucket found with a token, or an S3 bucket given by its keys, is sent as a connector',
    scenario: 'fixture · none',
    proof: [
      {
        test: 'tests/unit/asset-sources-browser.test.ts',
        kind: 'unit',
        step: 'lists Project, each host and Add connector, shows the host chosen, and keeps it for the project'
      },
      {
        test: 'tests/unit/asset-sources-browser.test.ts',
        kind: 'unit',
        step: 'shows Project when the host kept for the project is no longer connected, and forgets it'
      },
      {
        test: 'tests/unit/asset-sources-browser.test.ts',
        kind: 'unit',
        step: 'connects a bucket found with a token, and an S3 bucket by its keys'
      },
      { test: 'tests/unit/media-host-service.test.ts', kind: 'unit' }
    ]
  },
  {
    id: 'assets.hosted-files',
    area: 'assets',
    intent: 'Manage the files on a connected media host: upload, preview, copy or open an address, rename, replace and delete',
    start: 'A project with an R2 bucket connected, shown in Assets',
    routes: [
      'item:HostedMedia:Preview',
      'item:HostedMedia:Copy public address',
      'item:HostedMedia:Open in browser',
      'item:HostedMedia:Rename',
      'item:HostedMedia:Replace…',
      'item:HostedMedia:Delete…',
      'item:HostedMedia:Refresh'
    ],
    outcome:
      'A drop of up to 100 files uploads into the folder shown and lists it again; more are refused whole; a rename is typed in place; a host without a public address refuses Copy; a preview streams the file from loopback with its type and range, never autoplaying',
    scenario: 'fixture · none',
    proof: [
      {
        test: 'tests/unit/asset-sources-browser.test.ts',
        kind: 'unit',
        step: 'uploads a drop of up to 100 files into the folder shown, refuses more, and takes none dropped on a preview'
      },
      {
        test: 'tests/unit/asset-sources-browser.test.ts',
        kind: 'unit',
        step: 'renames a file in place, and refuses Copy public address for a host without one'
      },
      { test: 'tests/unit/media-host-preview.test.ts', kind: 'unit' },
      { test: 'tests/unit/media-host-service.test.ts', kind: 'unit' }
    ]
  },
  {
    id: 'assets.drag',
    area: 'assets',
    intent: 'Drag an image from Assets onto the page',
    start: 'Business site Home with the Split hero’s image emptied',
    routes: ['canvas:drag Assets tile'],
    outcome:
      'Held over the hero, the empty image is outlined and the strip says what a drop does; released, it takes the picture with its suggested alt text as one change that one Undo empties; between sections a new Image goes in a Section of its own; Escape cancels',
    scenario: 'Business starter · none',
    proof: [
      {
        test: 'tests/e2e/asset-drag.mjs',
        kind: 'e2e',
        step: 'held over the placeholder, the placeholder is outlined; released, it takes the picture as one change'
      },
      { test: 'tests/e2e/asset-drag.mjs', kind: 'e2e', step: 'Escape cancels' },
      {
        test: 'tests/e2e/asset-drag.mjs',
        kind: 'e2e',
        step: 'between two sections with no empty image, a line shows where a new Image goes'
      },
      { test: 'tests/unit/image-drop.test.ts', kind: 'unit' }
    ]
  },
  {
    id: 'assets.cleanup',
    area: 'assets',
    intent: 'See where an image is used, and remove the ones I no longer use',
    start: 'A site with images placed in a post and others no page uses',
    routes: ['panel:Assets › Remove', 'panel:Assets › Free up space', 'panel:Assets › image › Uses'],
    outcome:
      'Assets lists a post as a use of its picture and opens the post at it; removing unused images keeps the files for Undo and says so; Free up space shows what it deletes and which undo steps go, then frees it; a deleted image is never exported',
    scenario: 'Blank and Business starters · none',
    proof: [
      {
        test: 'tests/e2e/import.mjs',
        kind: 'e2e',
        step: 'remove every unused image: the files stay, and the Assets panel says they are kept for Undo'
      },
      { test: 'tests/e2e/import.mjs', kind: 'e2e', step: 'Free up space shows what it deletes and which steps go, then frees it' },
      { test: 'tests/e2e/export.mjs', kind: 'e2e', step: 'an image that was imported and then deleted' },
      { test: 'tests/unit/asset-cleanup.test.ts', kind: 'unit' },
      { test: 'tests/e2e/posts.mjs', kind: 'e2e', step: 'Assets lists the picture as a use, and opens the post at it' },
      { test: 'tests/unit/asset-uses.test.ts', kind: 'unit' },
      { test: 'tests/unit/assets-show-use.test.ts', kind: 'unit' }
    ]
  },
  {
    id: 'assets.fonts',
    area: 'assets',
    intent: 'Import my own font files, and remove one safely',
    start: 'Blank site, Assets showing',
    routes: ['panel:Assets › Add fonts', 'panel:Assets › font › Remove'],
    outcome:
      'Each file says its style, weight and alphabet and shows itself in its own face; removing a file the site uses says what changes first and does what the author chose; Undo brings it back; Chromium paints the imported files',
    scenario: 'Blank starter · none',
    proof: [
      { test: 'tests/e2e/fonts.mjs', kind: 'e2e', step: 'import Latin upright and italic Lora' },
      {
        test: 'tests/e2e/fonts.mjs',
        kind: 'e2e',
        step: 'Assets lists each family once, says where it is used, and names each file by style, alphabet and weights in its own face'
      },
      {
        test: 'tests/e2e/fonts.mjs',
        kind: 'e2e',
        step: 'removing the upright body file says body text would turn italic, and Cancel keeps it'
      },
      { test: 'tests/unit/fonts.test.ts', kind: 'unit' }
    ]
  },
  {
    id: 'assets.stock-photos',
    area: 'assets',
    intent: 'Find a free photo for the site without leaving the builder, and keep who took it',
    start: 'A project open, Assets showing, or an image field or gallery chosen',
    routes: ['item:Assets:Stock photos…', 'inspector:Image › Choose image › Stock photos', 'dialog:Stock photos › Add to Assets'],
    outcome:
      'Openverse’s CC0 and public-domain photos are searched by words and shape with no key; each shows its photographer, collection and licence before it is added; the one chosen is downloaded, reviewed and kept in the project with its credit and suggested alt text, which an export lists in STOCK-PHOTO-CREDITS.md; with Openverse out of reach the dialog says so and the rest of the editor goes on',
    scenario: 'Blank starter · none',
    proof: [
      { test: 'tests/unit/stock-photos.test.ts', kind: 'unit' },
      { test: 'tests/unit/stock-photo-assets.test.ts', kind: 'unit' },
      { test: 'tests/unit/stock-photo-dialog-browser.test.ts', kind: 'unit' },
      { test: 'tests/unit/asset-tabs-browser.test.ts', kind: 'unit' }
    ]
  },
  {
    id: 'assets.url-import',
    area: 'assets',
    intent: 'Copy images from my current website into the project by their address',
    start: 'A project open, Assets showing',
    routes: ['item:Assets:Import from URL…', 'dialog:Import from URL › Import images', 'command:import:picture-url'],
    outcome:
      'Each address is downloaded and goes through the ordinary import review; one that fails stays in the field with why, and the rest are added',
    scenario: 'Blank starter · none',
    proof: [
      { test: 'tests/unit/url-images.test.ts', kind: 'unit' },
      { test: 'tests/unit/asset-tabs-browser.test.ts', kind: 'unit' },
      { test: 'tests/e2e/design/url-import.mjs', kind: 'design' }
    ]
  },
  {
    id: 'assets.view',
    area: 'assets',
    intent: 'See my library as a grid, a compact grid or a list, and keep the view each project opens in',
    start: 'A project open, Assets showing',
    routes: ['item:Assets:<data>'],
    outcome:
      'The View button shows the view chosen and its menu names Grid, Compact and List; List gives each picture a row with its facts; each project keeps its own view, and storage that refuses opens in Grid',
    scenario: 'Blank starter · none',
    proof: [
      { test: 'tests/unit/asset-view.test.ts', kind: 'unit' },
      { test: 'tests/unit/asset-tiles-browser.test.ts', kind: 'unit' },
      { test: 'tests/e2e/design/assets-tiles.mjs', kind: 'design' }
    ]
  },
  // ---- find ----
  {
    id: 'find.replace',
    area: 'find',
    intent: 'Replace an email address or phone number everywhere on the site',
    start: 'Business site with the starter’s sample contact details',
    routes: ['key:f', 'menu:Edit > Find and Replace…', 'command:find', 'command:find:all', 'dialog:Find and replace › Replace'],
    outcome:
      'Every place the email appears is changed at once, and the number both as written and as dialled; the exported Contact page sends enquiries to the new details',
    scenario: 'Business starter · none',
    proof: [
      {
        test: 'tests/e2e/starter-content.mjs',
        kind: 'e2e',
        step: 'Replace everywhere changes the email in all five places, and the number as written and as dialled'
      },
      { test: 'tests/e2e/starter-content.mjs', kind: 'e2e', step: 'the exported Contact page sends enquiries to the new details' },
      {
        test: 'tests/e2e/menu.mjs',
        kind: 'e2e',
        step: 'a project: Edit > Find and Replace… shows its shortcut and opens the dialog (#4141)'
      },
      { test: 'tests/unit/find-content.test.ts', kind: 'unit' }
    ],
    gaps: [
      {
        missing: 'No e2e replaces after opening Find and replace with Shift+Cmd/Ctrl+F or from the command menu, nor presses either',
        owner: 'find'
      }
    ]
  },
  {
    id: 'find.entries',
    area: 'find',
    intent: 'Rename a term across the pages and the collection entries’ titles and excerpts',
    start: 'Site with a blog and a collection synced from an external source',
    routes: ['key:f', 'command:find', 'dialog:Find and replace › Replace'],
    outcome:
      'Local entries’ titles and excerpts change with the pages in one step that undoes as one; a synced collection’s matches are listed as read-only and left as they are',
    scenario: 'unit fixtures · none',
    proof: [
      {
        test: 'tests/unit/find-content.test.ts',
        kind: 'unit',
        step: 'replaces in pages and entries in one batch, with one edit per entry, and finds none left'
      },
      {
        test: 'tests/unit/find-content.test.ts',
        kind: 'unit',
        step: 'lists a synced collection’s entries as read-only results, and never changes them'
      },
      {
        test: 'tests/unit/find-content.test.ts',
        kind: 'unit',
        step: 'changes a page and several entries in one step that undoes and redoes as one'
      }
    ],
    gaps: [{ missing: 'No e2e script replaces in an entry from the dialog or opens an entry match in the writer', owner: 'find' }]
  },
  {
    id: 'find.command',
    area: 'find',
    intent: 'Find words or a section already on the site by typing',
    start: 'Business site, the command menu open',
    routes: ['key:k', 'command:find:*', 'command:sec:*:*', 'command:sec:more'],
    outcome: 'The command menu lists the sections already placed and the words and links that match, each with where it is',
    scenario: 'unit fixtures · none',
    proof: [
      {
        test: 'tests/unit/find-content.test.ts',
        kind: 'unit',
        step: 'lists the sections already placed, so a search reaches the existing one'
      }
    ],
    gaps: [
      { missing: 'No e2e script chooses an On the site result, a word match or Show more sections in the command menu', owner: 'find' }
    ]
  },
  {
    id: 'find.alt-text',
    area: 'find',
    intent: 'Check what every image on the site says to a screen reader, and describe the ones that say nothing',
    start: 'Business site whose home hero has no alt text',
    routes: ['command:alt-text', 'dialog:Alt text'],
    outcome:
      'One list shows every image on the pages, the shared header and footer, collection layouts and entries with its picture, where it is and its alt text, or that it is decorative or has none; it narrows to those with none, saves one image’s new words as one undoable edit, opens an image at its field, and says why a theme part’s can’t be changed there',
    scenario: 'unit fixtures · none',
    proof: [
      {
        test: 'tests/unit/alt-text-list-browser.test.ts',
        kind: 'unit',
        step: 'opens at the images without alt text, saves new words as one edit, keeps the image there as saved, and opens the next'
      },
      { test: 'tests/unit/alt-text-list.test.ts', kind: 'unit' }
    ],
    gaps: [
      {
        missing: 'No e2e script opens the alt text list from Project health or Assets, or opens an image at its field from it',
        owner: 'find'
      }
    ]
  },
  {
    id: 'find.site-search',
    area: 'find',
    intent: 'Give visitors a search box for the site',
    start: 'Business site with a nested page holding Site search',
    routes: ['panel:Insert › Site search'],
    outcome:
      'The exported proof searches its pages from a nested address and goes to the one found; a renamed page is found at its new address and a removed or hidden one is not',
    scenario: 'Business starter · none',
    proof: [
      {
        test: 'tests/e2e/export.mjs',
        kind: 'e2e',
        step: '#246: the first proof searches its pages from a nested address and goes to the one found'
      },
      {
        test: 'tests/e2e/export.mjs',
        kind: 'e2e',
        step: '#246: the second proof finds the renamed page at its new address, and neither the removed nor the hidden one'
      },
      { test: 'tests/unit/site-search.test.ts', kind: 'unit' },
      { test: 'tests/unit/site-search-visitor-browser.test.ts', kind: 'unit' }
    ]
  },
  // ---- history ----
  {
    id: 'history.undo',
    area: 'history',
    intent: 'Undo the last change, and redo it',
    start: 'Business site after an edit',
    routes: ['key:z', 'key:y', 'menu:Edit > Undo', 'menu:Edit > Redo', 'command:undo', 'command:redo', 'toolbar:Undo', 'toolbar:Redo'],
    outcome:
      'Layers, the canvas and an Inspector select undo the project one step at a time from the keyboard and from Edit › Undo; the Edit menu carries the standard keys (Ctrl+Y for Redo on Windows)',
    scenario: 'Business starter · none',
    proof: [
      { test: 'tests/e2e/undo.mjs', kind: 'e2e', step: 'the Edit menu keeps Undo and Redo with the standard keys' },
      { test: 'tests/e2e/undo.mjs', kind: 'e2e', step: 'Layers undoes the project from the keyboard and the Edit menu' },
      { test: 'tests/e2e/undo.mjs', kind: 'e2e', step: 'the canvas in Edit mode undoes the project from the keyboard and the Edit menu' },
      { test: 'tests/e2e/actions.mjs', kind: 'driver', step: 'keyboard Undo and Redo from a Layers row move the project one step each' },
      { test: 'tests/unit/history-routing.test.ts', kind: 'unit' },
      { test: 'tests/unit/contextual-undo.test.ts', kind: 'unit' }
    ],
    gaps: [{ missing: 'Undo and Redo from the command menu are never chosen by a test', owner: 'history' }]
  },
  {
    id: 'history.field-undo',
    area: 'history',
    intent: 'Undo my typing in a field without undoing the site',
    start: 'Business site with a Contact form, typing in a field',
    routes: ['key:z', 'menu:Edit > Undo'],
    outcome:
      'A visitor’s field in Preview, a form field on the canvas, inline copy being edited, an Inspector field and a dialog’s text field keep their own text history and never move the project',
    scenario: 'Business starter · none',
    proof: [
      { test: 'tests/e2e/undo.mjs', kind: 'e2e', step: 'Undo in Preview never reaches the project, whatever on the page has focus' },
      { test: 'tests/e2e/undo.mjs', kind: 'e2e', step: 'inline site copy keeps its own history while it is being edited' },
      { test: 'tests/e2e/undo.mjs', kind: 'e2e', step: 'an inspector field keeps its own history' },
      { test: 'tests/e2e/undo.mjs', kind: 'e2e', step: 'a dialog’s text field keeps its own history' }
    ]
  },
  {
    id: 'history.steps',
    area: 'history',
    intent: 'Go back several changes at once',
    start: 'Business site after edits made with the editor’s own controls',
    routes: ['command:change-history'],
    outcome:
      'History lists each change by what it did, to which element, on which page; the keyboard moves between changes without changing anything, Enter steps back several in one change, a click redoes several, and what was undone can be redone until a new change',
    scenario: 'Business starter · none',
    proof: [
      { test: 'tests/e2e/history-steps.mjs', kind: 'e2e', step: 'History opens from the keyboard where History stands now' },
      {
        test: 'tests/e2e/history-steps.mjs',
        kind: 'e2e',
        step: 'the keyboard moves between changes without changing anything, and Enter steps back several'
      },
      { test: 'tests/e2e/history-steps.mjs', kind: 'e2e', step: 'a click redoes several forward in one step' },
      { test: 'tests/e2e/list-history.mjs', kind: 'e2e', step: 'the entries are told apart' },
      { test: 'tests/unit/history-steps.test.ts', kind: 'unit' },
      { test: 'tests/unit/edit-labels.test.ts', kind: 'unit' }
    ]
  },
  {
    id: 'history.versions',
    area: 'history',
    intent: 'Save a named version of the site and go back to it',
    start: 'Business site open',
    routes: [
      'item:Toolbar:Save version…',
      'item:Toolbar:Version history…',
      'command:save-version',
      'command:history',
      'menu:File > Version History…',
      'menu:File > Save Version…',
      'dialog:History › Versions'
    ],
    outcome:
      'A named version is saved; restoring shows what it would change, keeps the replaced work as a version of its own, and the notification’s Undo takes the restore back; the list survives a reopen; a version is deleted only after confirming',
    scenario: 'Business starter · none',
    proof: [
      { test: 'tests/e2e/versions.mjs', kind: 'e2e', step: 'save a version from the project menu' },
      { test: 'tests/e2e/versions.mjs', kind: 'e2e', step: 'restore it: the replaced work is kept, and Undo takes the restore back' },
      { test: 'tests/e2e/versions.mjs', kind: 'e2e', step: 'the versions are still there after closing and reopening the project' },
      { test: 'tests/e2e/versions.mjs', kind: 'e2e', step: 'delete a version once the author confirms' },
      { test: 'tests/unit/saved-versions.test.ts', kind: 'unit' },
      { test: 'tests/unit/restore.test.ts', kind: 'unit' },
      { test: 'tests/unit/command-menu-search-browser.test.ts', kind: 'unit' },
      { test: 'tests/e2e/menu.mjs', kind: 'e2e', step: 'a project: Version History and Save Version open Saved versions' }
    ]
  },
  {
    id: 'history.backups',
    area: 'history',
    intent: 'Set up a backup folder for this project',
    start: 'Business site with no backup folder',
    routes: ['command:backups', 'dialog:History › Set up backups…'],
    outcome: 'Backups in the command menu and Set up backups in History both go straight to the folder choice in project settings.',
    scenario: 'Business starter · none',
    proof: [
      {
        test: 'tests/e2e/page-switchers.mjs',
        kind: 'e2e',
        step: 'command searches for visible actions land on the action, even when import formats match the same words'
      },
      { test: 'tests/e2e/versions.mjs', kind: 'e2e', step: 'Set up backups goes straight to the folder choice' },
      { test: 'tests/unit/backup-status.test.ts', kind: 'unit' }
    ]
  },
  {
    id: 'history.read-only',
    area: 'history',
    intent: 'Look at a project another app is editing, or one from a newer version of SiteOrigin Studio, without changing it',
    start: 'A Business project locked by another app, or saved by a newer version',
    routes: ['welcome:Open project', 'status:Read-only › Unlock'],
    outcome:
      'The locked project previews from a private copy that follows what the other app writes; exports and Duplicate are refused; closing or quitting removes the copy and leaves the folder byte-identical; a newer project shows no preview; Unlock is the only path that changes the folder',
    scenario: 'Business starter · none',
    proof: [
      { test: 'tests/e2e/read-only.mjs', kind: 'e2e', step: 'a project another app is editing renders from a private copy' },
      { test: 'tests/e2e/read-only.mjs', kind: 'e2e', step: 'exports and Duplicate are refused' },
      { test: 'tests/e2e/read-only.mjs', kind: 'e2e', step: 'closing removes the copy and leaves the folder byte-identical' },
      { test: 'tests/e2e/read-only.mjs', kind: 'e2e', step: 'Unlock is the one path that changes the folder' },
      { test: 'tests/unit/read-only-controller.test.ts', kind: 'unit' },
      { test: 'tests/unit/read-only-open.test.ts', kind: 'unit' }
    ]
  },
  {
    id: 'history.conflict',
    area: 'history',
    intent: 'Keep my work when a project file is changed outside SiteOrigin Studio',
    start: 'A project open while another tool edits its documents',
    routes: ['status:File conflict notice'],
    outcome:
      'A newer on-disk edit is never overwritten and is reported as a conflict; an externally edited generated file is kept; a design’s own file edited outside the app converts into a code component only with Developer mode and code that passes the checks, keeping the edited file under Saved copies; the toolbar fits the conflict notice at the minimum window size',
    scenario: 'unit fixtures · none',
    proof: [
      { test: 'tests/unit/session.test.ts', kind: 'unit', step: 'refuses to overwrite a newer on-disk edit' },
      { test: 'tests/unit/session-recovery.test.ts', kind: 'unit', step: 'canonical conflicts (spec 18.5)' },
      { test: 'tests/e2e/layout.mjs', kind: 'e2e', step: 'the same with a file conflict notice, the widest save state' },
      {
        test: 'tests/e2e/convert-edited.mjs',
        kind: 'e2e',
        step: 'only the design file’s row offers the conversion, and without Developer mode it says why'
      },
      {
        test: 'tests/e2e/convert-edited.mjs',
        kind: 'e2e',
        step: 'with Developer mode on, an edited file that fails the code checks is refused on its row, and nothing changes'
      },
      {
        test: 'tests/e2e/convert-edited.mjs',
        kind: 'e2e',
        step: 'put right, it converts: the row goes, the preview shows the edited hero, and the edited file is under Saved copies'
      }
    ],
    gaps: [
      {
        missing: 'No e2e script edits a document outside the app while it is open and resolves the conflict the editor reports',
        owner: 'history'
      }
    ]
  },
  // ---- preview ----
  {
    id: 'preview.mode',
    area: 'preview',
    intent: 'See the page as visitors will',
    start: 'Business site Home in Edit',
    routes: ['toolbar:Preview', 'command:preview', 'preview:Back to editing'],
    outcome:
      'Preview shows the page with no editor frames, placeholders or Add buttons; the snapshot tells visitor mode apart from a preview still loading; back in Edit the last selection is selected again',
    scenario: 'Business starter · none',
    proof: [
      { test: 'tests/e2e/resume-place.mjs', kind: 'e2e', step: 'Preview and Edit from the toolbar do the same' },
      { test: 'tests/e2e/empty-layout.mjs', kind: 'e2e', step: 'Preview shows the Grid as visitors get it' },
      { test: 'tests/e2e/snapshot.mjs', kind: 'driver', step: 'visitor mode is told apart from a preview still loading' },
      { test: 'tests/e2e/view-index.mjs', kind: 'e2e', step: 'Back to editing shows Home again, not the index under its name' },
      // A project under a folder whose name holds a percent sign still previews hydrated and follows its links.
      { test: 'tests/e2e/percent-project-path.mjs', kind: 'e2e', step: 'create and preview a project under' },
      { test: 'tests/unit/preview-stage.test.ts', kind: 'unit' }
    ],
    gaps: [{ missing: 'Switch to preview from the command menu is never chosen by a test', owner: 'preview' }]
  },
  {
    id: 'preview.widths',
    area: 'preview',
    intent: 'Check the page at phone and tablet widths',
    start: 'Business site Home',
    routes: [
      'toolbar:Phone',
      'toolbar:Width',
      'canvas:frame edge',
      'command:wide',
      'command:desktop',
      'command:tablet',
      'command:phone',
      'command:size-narrower',
      'command:size-wider',
      'menu:View > Narrower Preview Size',
      'menu:View > Wider Preview Size'
    ],
    outcome:
      'The frame takes the chosen width from the toolbar, the command menu, the View menu, a dragged edge or arrow keys, or steps to the next size with Mod+Shift+H and Mod+Shift+O, remembers it, and keeps the selected section in view; none of it changes the project',
    scenario: 'Business starter · none',
    proof: [
      { test: 'tests/unit/canvas-keys.test.ts', kind: 'unit' },
      { test: 'tests/e2e/layout.mjs', kind: 'e2e', step: 'the preview width and zoom are remembered wherever they are chosen' },
      {
        test: 'tests/e2e/actions.mjs',
        kind: 'driver',
        step: 'the preview frame resized by dragging its edge, without touching the project'
      },
      {
        test: 'tests/e2e/keep-selection.mjs',
        kind: 'e2e',
        step: 'switching to Phone keeps Gallery in view, and so does switching back to Desktop'
      }
    ],
    gaps: [
      {
        missing:
          'Preview at desktop width and Preview at phone width from the command menu are never chosen (layout.mjs chooses the tablet one)',
        owner: 'preview'
      }
    ]
  },
  {
    id: 'preview.zoom',
    area: 'preview',
    intent: 'Zoom the canvas in or out',
    start: 'Business site open',
    routes: [
      'toolbar:Zoom',
      'item:Toolbar:Zoom in',
      'item:Toolbar:Zoom out',
      'item:Toolbar:Fit to window',
      'item:Toolbar:*%',
      'menu:View > Zoom In',
      'menu:View > Zoom Out',
      'menu:View > Fit to Window',
      'menu:View > Zoom to 100%',
      'command:zoom-in',
      'command:zoom-out',
      'command:zoom-fit',
      'command:zoom-100'
    ],
    outcome:
      'The zoom menu offers Zoom in and Zoom out, then Fit to window and fixed levels with the current one checked; a level draws the preview at that scale and is remembered; a step goes to the next level past the scale shown, from Fit too, and nowhere past 50% or 125%; View, the command menu and ⇧⌘9, ⇧⌘8, ⇧⌘1 and ⇧⌘0 (Ctrl+Shift elsewhere) do the same, from the page as well, never from text being typed; in a zoomed-in interface Zoom moves into a labelled More menu',
    scenario: 'Blank and Business starters · none',
    proof: [
      {
        test: 'tests/e2e/layout.mjs',
        kind: 'e2e',
        step: 'a zoomed-in interface combines Zoom and Preview colors, and App settings stay in the App menu'
      },
      {
        test: 'tests/e2e/layout.mjs',
        kind: 'e2e',
        step: 'the canvas’s keys zoom it a step, to 100% and back to Fit, and switch Edit and Preview, from the editor and the page (#4198)'
      },
      { test: 'tests/e2e/layout.mjs', kind: 'e2e', step: 'the preview width and zoom are remembered wherever they are chosen' },
      {
        test: 'tests/e2e/zoom-keeps-selection.mjs',
        kind: 'e2e',
        step: '100% from the Zoom menu scrolls the canvas sideways only as far as shows it whole'
      },
      { test: 'tests/unit/view-menu.test.ts', kind: 'unit' },
      { test: 'tests/unit/command-menu-search-browser.test.ts', kind: 'unit' }
    ]
  },
  {
    id: 'preview.page-room',
    area: 'preview',
    intent: 'Give the page more room beside the Inspector on a laptop',
    start: 'Business site open in a 1280 window, Layers and the Inspector open',
    routes: ['command:page-room'],
    outcome:
      'Where the open panels leave the page under half its size, the status bar offers Hide sidebar and fit page; it, the command menu and ⇧⌘2 (Ctrl+Shift+2 elsewhere) put the sidebar’s list away and fit the page beside the Inspector without saving either; Show Layers, the rail, ⌘\\ or Preview give back the list and the zoom, a zoom chosen meanwhile kept, and the selection is shown again; Insert opening in a window too narrow for both panels puts the Inspector aside until it closes',
    scenario: 'Business starter, 1280, 1366, 1152 and 1680 windows',
    proof: [{ test: 'tests/unit/page-room.test.ts', kind: 'unit' }]
  },
  {
    id: 'preview.reduced-motion',
    area: 'preview',
    intent: 'See the site as a visitor who asks for reduced motion sees it',
    start: 'Business site with a code component that checks the reduced-motion preference in its CSS and script',
    routes: ['toolbar:Zoom', 'item:Toolbar:Reduced motion'],
    outcome:
      'Off, the canvas follows this computer’s setting; Reduced motion turns the page’s media query and its matchMedia listener to reduce at once while the editor keeps this computer’s setting; a preview loaded afresh reads reduce from its first script; off again, the page goes back; nothing is saved, so the project opened again starts off',
    scenario: 'Business starter · none',
    proof: [
      { test: 'tests/e2e/reduced-motion.mjs', kind: 'e2e', step: 'off, the canvas follows this computer’s setting' },
      {
        test: 'tests/e2e/reduced-motion.mjs',
        kind: 'e2e',
        step: 'Reduced motion turns the page’s media query and its matchMedia listener to reduce at once, and only the page'
      },
      { test: 'tests/e2e/reduced-motion.mjs', kind: 'e2e', step: 'a preview loaded afresh reads reduce from its first script' },
      { test: 'tests/e2e/reduced-motion.mjs', kind: 'e2e', step: 'off again, the page goes back to this computer’s setting' },
      { test: 'tests/e2e/reduced-motion.mjs', kind: 'e2e', step: 'never saved: the project opened again starts off' },
      { test: 'tests/unit/reduced-motion-preview.test.ts', kind: 'unit' }
    ]
  },
  {
    id: 'preview.column-grid',
    area: 'preview',
    intent: 'Check what lines up against a column grid over the page',
    start: 'Business site open in Edit',
    routes: [
      'toolbar:Zoom',
      'item:Toolbar:Column grid',
      'item:Toolbar:Column grid settings…',
      'toolbar:Column grid settings',
      'command:column-grid',
      'command:column-grid-settings',
      'command:column-grid-snap'
    ],
    outcome:
      'Column grid (⇧⌘7, Ctrl+Shift+7 elsewhere, from the page too) draws columns over the page in Edit and never in Preview or Component Studio: by default 12, 8 or 4 across the site’s content width at the previewed width, with the site’s margin as the gutter, following a width or site style change; its settings popover under the toolbar (its chevron, a right-click on its toggle or on a column’s number, Zoom’s menu or the Command Menu) sets the count by preset or by hand, sizes, color, opacity, numbers and snap to grid, each drawn as it changes, kept on this computer, and shows the grid; nothing of it is part of the website',
    scenario: 'Business starter · none',
    proof: [
      { test: 'tests/unit/column-grid.test.ts', kind: 'unit' },
      { test: 'tests/unit/column-grid-bridge-browser.test.ts', kind: 'unit' },
      { test: 'tests/unit/column-grid-canvas-browser.test.ts', kind: 'unit' },
      { test: 'tests/unit/toolbar-zoom-browser.test.ts', kind: 'unit' },
      { test: 'tests/unit/canvas-keys.test.ts', kind: 'unit' }
    ]
  },
  {
    id: 'preview.compare-sizes',
    area: 'preview',
    intent: 'See the page at Desktop, Tablet and Phone side by side while editing it',
    start: 'Business site open in Edit',
    routes: ['item:Toolbar:Compare sizes', 'command:compare-sizes'],
    outcome:
      'Compare sizes (Zoom’s menu or the Command Menu) shows the page on the canvas at Desktop, Tablet and Phone in a pane beside it, each at its real width scaled to fit, following the canvas to each page it settles on and each saved edit; in Edit a press on a size’s page puts that size on the canvas, styles it and selects what was pressed, outlined in every size, a double-click on its text edits it on the canvas at that width from the word pressed, and the size the canvas shows is marked as the one being edited (#5506); Show on canvas switches the canvas to a size; it gives way to Component Studio, Design Variations and workspaces over the canvas, and each opening starts with it off',
    scenario: 'Business starter · none',
    proof: [
      { test: 'tests/unit/size-compare.test.ts', kind: 'unit' },
      { test: 'tests/unit/size-compare-browser.test.ts', kind: 'unit' },
      { test: 'tests/unit/size-compare-canvas-browser.test.ts', kind: 'unit' },
      { test: 'tests/unit/code-text-bridge-browser.test.ts', kind: 'unit' },
      { test: 'tests/unit/toolbar-zoom-browser.test.ts', kind: 'unit' },
      {
        test: 'tests/e2e/compare-sizes-edit.mjs',
        kind: 'e2e',
        step: 'a press on the hero’s heading in Phone: Phone on the canvas, styled, and the hero selected and outlined in every size'
      },
      {
        test: 'tests/e2e/compare-sizes-edit.mjs',
        kind: 'e2e',
        step: 'a double-click on a word of the heading in Tablet edits it on the canvas at the tablet’s width, from that word'
      },
      {
        test: 'tests/e2e/compare-sizes-edit.mjs',
        kind: 'e2e',
        step: 'Undo and Redo take the edit back and forth, on the canvas and in every size'
      }
    ]
  },
  {
    id: 'preview.compare-sizes-show-selection',
    area: 'preview',
    intent: 'See the section selected on the canvas at Desktop, Tablet and Phone together',
    start: 'Business site open in Edit, Compare sizes shown, a section far down the page selected',
    routes: ['command:compare-sizes-show-selection'],
    outcome:
      'Show selection (the Compare sizes head’s button, or the Command Menu) scrolls every size’s page to the selection where that width shows it, clear of a header that stays at the top, and a size whose width hides it says so; it is asked for, never followed, so each size scrolls on its own between asks, and the canvas’s selection, focus and size stay as they were (#5874)',
    scenario: 'Business starter · none',
    proof: [
      { test: 'tests/unit/size-compare-browser.test.ts', kind: 'unit' },
      { test: 'tests/unit/compare-show-selection-bridge-browser.test.ts', kind: 'unit' }
    ]
  },
  {
    id: 'preview.journey',
    area: 'preview',
    intent: 'Click through the site as a visitor, and back',
    start: 'Business site in Preview, starting on Home',
    routes: ['preview:link', 'preview:Back', 'preview:Forward', 'preview:Address'],
    outcome:
      'The pill shows the address with its #fragment; Back and Forward step through the visits, a section jump included, and bring each page back where the visitor left it; a new link after Back drops Forward; the browser’s Back key never touches the project’s Undo',
    scenario: 'Business starter · none',
    proof: [
      { test: 'tests/e2e/preview-history.mjs', kind: 'e2e', step: 'Back to About, where the visitor left it, and Forward again' },
      { test: 'tests/e2e/preview-history.mjs', kind: 'e2e', step: 'a new link after Back drops Forward' },
      { test: 'tests/e2e/preview-history.mjs', kind: 'e2e', step: 'the Back and Forward keys step once each, from the page' },
      { test: 'tests/e2e/child-pages.mjs', kind: 'e2e', step: 'in Preview, the editor follows a visitor to the page, and back' },
      { test: 'tests/unit/preview-history.test.ts', kind: 'unit' },
      { test: 'tests/unit/preview-journey-browser.test.ts', kind: 'unit' }
    ]
  },
  {
    id: 'preview.resume',
    area: 'preview',
    intent: 'Come back to where I was editing',
    start: 'Business site Home, the last call to action selected',
    routes: ['preview:Back to editing', 'panel:Pages › page row', 'welcome:Recent projects › card'],
    outcome:
      'Back from Preview, the call to action is selected again and the page stays where the visitor scrolled it; returning to Home from the page list, and reopening the project, select it again and bring it into view; a visitor’s jump or link leaves nothing selected; none of it is a change to the site',
    scenario: 'Business starter · none',
    proof: [
      { test: 'tests/e2e/resume-place.mjs', kind: 'e2e', step: 'Preview, scroll as a visitor, Back to editing' },
      {
        test: 'tests/e2e/resume-place.mjs',
        kind: 'e2e',
        step: 'returning to Home from the page list selects the call to action again, in view'
      },
      { test: 'tests/e2e/resume-place.mjs', kind: 'e2e', step: 'reopening the project opens Home at the call to action, in view' },
      { test: 'tests/unit/workspace-state.test.ts', kind: 'unit' }
    ],
    gaps: [{ missing: 'The reopen is made through the project API, not from Welcome’s Recent projects card', owner: 'preview' }]
  },
  {
    id: 'preview.live',
    area: 'preview',
    intent: 'See my change in the canvas straight away, the same as the published site',
    start: 'Business site Home, a server-rendered and hydrated page',
    routes: ['inspector:Content › field', 'item:Inspector:Edit everywhere…'],
    outcome:
      'After a change to a component alone and then to the page or component that places it, the canvas shows one copy of the page through hot updates, the same as a full reload and the static export',
    scenario: 'Business starter · none',
    proof: [
      { test: 'tests/e2e/hot-update.mjs', kind: 'e2e', step: 'a change to the hero component alone' },
      { test: 'tests/e2e/hot-update.mjs', kind: 'e2e', step: 'a full reload of the canvas shows the same page' },
      { test: 'tests/e2e/hot-update.mjs', kind: 'e2e', step: 'the static export shows the same page' }
    ]
  },
  {
    id: 'preview.error-recovery',
    area: 'preview',
    intent: 'When the page breaks after a change, undo that change or open the component that threw',
    start: 'Business site Home, the page reporting an error on the canvas',
    routes: ['canvas:Page problem › Revert', 'canvas:Page problem › Open source', 'canvas:Page problem › Try again'],
    outcome:
      'Revert is offered only for the one change made since the page last worked and, used, undoes it and brings the page back while keeping earlier edits; Open source opens the component the error names; neither is offered when the cause is unknown',
    scenario: 'Business starter · none',
    proof: [
      {
        test: 'tests/e2e/preview-error.mjs',
        kind: 'e2e',
        step: 'the first edit after the page opens, followed by an error, offers to revert it'
      },
      {
        test: 'tests/e2e/preview-error.mjs',
        kind: 'e2e',
        step: 'an error with no edit before it offers no Revert, and Open source opens the generated component read only'
      },
      {
        test: 'tests/e2e/preview-error.mjs',
        kind: 'e2e',
        step: 'an error after an edit offers to revert it, and Revert brings the page back without it, keeping the edit before'
      },
      {
        test: 'tests/e2e/render-error.mjs',
        kind: 'e2e',
        step: 'a code component that throws as it is inserted shows a note in its place, and the bar names it and its error'
      },
      { test: 'tests/e2e/render-error.mjs', kind: 'e2e', step: 'Open source opens the component that threw' },
      { test: 'tests/e2e/render-error.mjs', kind: 'e2e', step: 'fixed in its source, the component comes back and the problem clears' },
      { test: 'tests/unit/preview-error.test.ts', kind: 'unit' },
      { test: 'tests/unit/render-error-bridge-browser.test.ts', kind: 'unit' }
    ]
  },
  {
    id: 'preview.packaged',
    area: 'preview',
    intent: 'Preview the site in the installed app',
    start: 'The packaged app with a Business project created',
    routes: ['toolbar:Preview'],
    outcome: 'The preview’s pages and static files are served with the packaged frame policy and their content types',
    scenario: 'Business starter · none',
    builds: ['dev', 'packaged'],
    proof: [
      { test: 'tests/e2e/packaged.mjs', kind: 'packaged' },
      { test: 'tests/e2e/import.mjs', kind: 'e2e', step: 'served by the preview under the development frame policy' }
    ]
  },
  {
    id: 'preview.live-session',
    area: 'preview',
    intent:
      'Share the project live: start a session, send the link, let people in as viewers or collaborators, and manage who is in it until it ends',
    start: 'A project open, no live session, the relay in its local simulator',
    routes: [
      'toolbar:Share',
      'command:share',
      'dialog:Share › Session length',
      'dialog:Share › Start live session',
      'dialog:Live session › Copy',
      'status:Join requests › Admit as Viewer',
      'status:Join requests › Admit as Collaborator',
      'dialog:Live session › Decline',
      'dialog:Live session › Role',
      'dialog:Live session › Access',
      'dialog:Live session › Remove',
      'dialog:Live session › Lock room',
      'dialog:Live session › Extend',
      'dialog:Live session › Allow AI editing',
      'item:SharePopover:<data>',
      'dialog:Live session › End session',
      'dialog:Live session › Escape'
    ],
    outcome:
      'The invite link points at the configured relay and is copied on start and on Copy; a waiting guest is announced and is let in with the chosen role, or declined; role, a guest’s own end of access, the lock, an extension and a removal reach the guests; a removed guest’s socket closes and its preview cookie is refused at once; Allow AI editing lets a collaborator’s requests run on the host’s AI, and turning it off stops one running and refuses the next; a dropped relay connection is taken back with the session’s signed key, every admitted guest still in the room; guests follow the host’s page and width; ending the session, or closing the project, ends it for every guest and leaves Share as it was',
    scenario: 'business · none · relay simulator',
    proof: [
      { test: L_SHARE, kind: 'e2e', step: 'Share starts a live session and copies its invite link' },
      { test: 'tests/unit/command-menu-search-browser.test.ts', kind: 'unit' },
      { test: L_SHARE, kind: 'e2e', step: 'a guest waiting is announced, and admitted from the notice' },
      { test: L_SHARE, kind: 'e2e', step: 'guests follow the host’s page and width' },
      { test: L_SHARE, kind: 'e2e', step: 'the popover admits and declines, and manages the roster' },
      { test: L_SHARE, kind: 'e2e', step: 'locking turns new guests away and keeps those in' },
      { test: L_SHARE, kind: 'e2e', step: 'extending moves the end later' },
      { test: L_SHARE, kind: 'e2e', step: 'removing a guest' },
      { test: L_SHARE, kind: 'e2e', step: 'ending the session' },
      { test: L_SHARE, kind: 'e2e', step: 'closing the project ends a running session for everyone' },
      { test: L_VIEWER, kind: 'e2e', step: 'before admission, the room’s preview origin refuses the browser' },
      { test: L_VIEWER, kind: 'e2e', step: 'the browser asks to join under a name, and the host admits it as a viewer' },
      { test: L_VIEWER, kind: 'e2e', step: 'a heading the host edits updates in the browser without a reload' },
      { test: L_VIEWER, kind: 'e2e', step: 'a spotlight the viewer points shows on the host’s canvas' },
      { test: L_VIEWER, kind: 'e2e', step: 'a note the viewer pins shows to the host, on the page the viewer is on' },
      {
        test: L_VIEWER,
        kind: 'e2e',
        step: 'one browser profile let in to two rooms cannot read either room’s preview from the other’s origin'
      },
      {
        test: L_RECOVER,
        kind: 'e2e',
        step: 'with Allow AI editing on, the collaborator’s request runs on the host’s AI and lands as hers'
      },
      { test: L_RECOVER, kind: 'e2e', step: 'turning AI editing off stops the request the host is running, and the host refuses the next' },
      {
        test: L_RECOVER,
        kind: 'e2e',
        step: 'the host’s connection drops, and it takes the room back with its signed key, every guest still in it'
      },
      { test: L_RECOVER, kind: 'e2e', step: 'a removed guest’s socket closes and its preview origin refuses it straight away' },
      { test: 'tests/unit/live-share.test.ts', kind: 'unit' },
      { test: 'tests/unit/live-ai.test.ts', kind: 'unit' },
      {
        test: 'tests/unit/live-host-relay.test.ts',
        kind: 'unit',
        step: 'reaches a guest let in later, and every admitted guest as the host moves'
      }
    ],
    gaps: [
      {
        missing:
          'A relay connection that stays down past its budget, ending the session, is proven only below the editor, in tests/unit/live-host-relay.test.ts',
        owner: 'preview'
      }
    ]
  },
  {
    id: 'preview.remote-shell',
    area: 'preview',
    intent:
      'Join someone else’s live session from my own copy of SiteOrigin Studio, and edit their site with them, or watch it, until I leave or the session ends',
    start: 'Welcome or a project of my own open, a host’s invite link, the relay in its local simulator',
    routes: [
      'welcome:Join live session',
      'menu:File > Join Live Session…',
      'item:Toolbar:Join live session…',
      'dialog:Join live session › Ask to join',
      'dialog:Join live session › Stop asking',
      'toolbar:Live session',
      'item:RemoteSession:*: *',
      'item:RemoteSession:Leave session…',
      'item:Toolbar:Leave live session…',
      'toolbar:Leave session',
      'chat:Your request to the host’s AI',
      'item:RemoteChat:<data>',
      'item:RemoteChat:Edit',
      'item:RemoteChat:Ask',
      'chat:Send'
    ],
    outcome:
      'The host is asked under the name given, and once it admits the guest the editor shows the host’s project and its preview; a collaborator’s selection is outlined on the host’s canvas; its edits land on the host’s disk as the guest’s own History steps, come back to the guest and reach the room’s viewers; it resolves the room’s pinned notes; once the host allows it, its AI requests run on the host’s AI, about the selection, the page or the whole site as chosen from the scope chip’s menu, or as a question that changes nothing, and their changes are the guest’s History steps, and one the host stops says so; the host refuses a code edit from it, and the remote shell blocks Export; a viewer, or a guest made one, cannot edit; it stays in the room while the host’s connection drops and comes back; leaving, being removed, an expiry or the host ending the session puts the editor back on Welcome, saying why, with this computer’s projects as they were',
    scenario: 'blank · none · relay simulator; business · none · relay simulator, two apps',
    proof: [
      { test: L_COLLAB, kind: 'e2e', step: 'the second app joins through the invite link and waits for the host' },
      { test: L_COLLAB, kind: 'e2e', step: 'the host admits it and makes it a Collaborator' },
      { test: L_COLLAB, kind: 'e2e', step: 'the collaborator’s selection shows as an outline on the host’s canvas' },
      {
        test: L_COLLAB,
        kind: 'e2e',
        step: 'the collaborator’s visual edit is written to the host’s disk, shows in its History and reaches the viewer'
      },
      { test: L_COLLAB, kind: 'e2e', step: 'the collaborator resolves a note pinned in the room' },
      { test: L_COLLAB, kind: 'e2e', step: 'the host refuses the collaborator’s code edit, and the remote shell blocks Export' },
      { test: L_COLLAB, kind: 'e2e', step: 'made a Viewer, the collaborator’s next edit is refused at once' },
      { test: L_RECOVER, kind: 'e2e', step: 'the host starts a live session, and the second app joins as a Collaborator' },
      {
        test: L_RECOVER,
        kind: 'e2e',
        step: 'with Allow AI editing on, the collaborator’s request runs on the host’s AI and lands as hers'
      },
      { test: L_RECOVER, kind: 'e2e', step: 'turning AI editing off stops the request the host is running, and the host refuses the next' },
      {
        test: L_RECOVER,
        kind: 'e2e',
        step: 'the host’s connection drops, and it takes the room back with its signed key, every guest still in it'
      },
      { test: L_RECOVER, kind: 'e2e', step: 'ending the session sends the second app back to Welcome, saying why' },
      {
        test: 'tests/unit/live-remote-shell.test.ts',
        kind: 'unit',
        step: 'joins as a collaborator, shows the host’s project and preview, and edits it through the host'
      },
      {
        test: 'tests/unit/live-remote-shell.test.ts',
        kind: 'unit',
        step: 'ends at once when the host removes the guest, and its preview goes with it'
      },
      { test: 'tests/unit/live-guest.test.ts', kind: 'unit' },
      { test: 'tests/unit/live-guest-preview.test.ts', kind: 'unit' },
      { test: 'tests/unit/remote-shell-editor.test.ts', kind: 'unit' },
      { test: 'tests/unit/remote-chat-browser.test.ts', kind: 'unit' },
      {
        test: 'tests/unit/live-ai.test.ts',
        kind: 'unit',
        step: 'takes a question about the page, reading the project as guests are given it, and an edit of the whole site (#1806)'
      },
      { test: 'tests/unit/canvas-navigation.test.ts', kind: 'unit' }
    ],
    gaps: [
      {
        missing:
          'The collaborator’s Edit and Ask choice in the composer’s mode menu is chosen only by the screen capture tests/e2e/design/remote-chat.mjs; tests/unit/live-ai.test.ts proves the host takes a question, but no test picks Ask in the panel and checks the request goes as one',
        owner: 'preview'
      },
      {
        missing:
          'The second app going back to Welcome when it leaves, is removed or its access expires is proven by unit tests only (leaving and removal in tests/unit/live-remote-shell.test.ts and tests/unit/remote-shell-editor.test.ts, expiry in tests/unit/live-guest.test.ts and tests/unit/relay-expiry.test.ts); the two-app scripts prove it only for the host ending the session',
        owner: 'preview'
      }
    ]
  },
  // ---- export ----
  {
    id: 'export.website',
    area: 'export',
    intent: 'Publish the website to a folder',
    start: 'Business site open',
    routes: [
      'menu:File > Export…',
      'command:export',
      'command:export-files',
      'key:e',
      'toolbar:Publish',
      'dialog:Publish › Export files',
      'dialog:Export › Website'
    ],
    outcome:
      'The exported folder holds the site’s pages with the edits made, the published posts and not the draft, the sitemap, and a branded not-found page; focus stays in the dialog while exporting and lands on the result',
    scenario: 'Business starter · none',
    proof: [
      {
        test: 'tests/e2e/page-switchers.mjs',
        kind: 'e2e',
        step: 'command searches for visible actions land on the action, even when import formats match the same words'
      },
      { test: 'tests/e2e/export.mjs', kind: 'e2e', step: 'export through the controller' },
      {
        test: 'tests/e2e/export.mjs',
        kind: 'e2e',
        step: 'issue 55: keyboard focus stays in the dialog while exporting and lands on the result'
      },
      { test: 'tests/e2e/outcomes.mjs', kind: 'driver', step: 'the website exported to a folder holds the edit' },
      {
        test: 'tests/e2e/ai-media-journey.mjs',
        kind: 'e2e',
        step: 'the exported hero is the warm photo with its description, and the library note stays out'
      },
      { test: 'tests/e2e/flows.mjs', kind: 'e2e', step: 'export static' },
      { test: 'tests/e2e/menu.mjs', kind: 'e2e', step: 'a project: Export and Close Project become available and act' },
      { test: 'tests/unit/export.test.ts', kind: 'unit' },
      { test: 'tests/unit/generator.test.ts', kind: 'unit' }
    ],
    gaps: [
      {
        missing:
          'Cmd/Ctrl+E pressed in the editor and Export from the command menu are never used by a test (menu.mjs checks the File menu item’s accelerator)',
        owner: 'export'
      }
    ]
  },
  {
    id: 'export.publish',
    area: 'export',
    intent: 'Put the website online at its host, straight from the editor',
    start: 'Business site, a host connected and the site it publishes to chosen',
    routes: [
      'toolbar:Publish',
      'menu:File > Publish…',
      'dialog:Publish › Publish to web',
      'dialog:Publish › Publish',
      'dialog:Publish › Cancel publish',
      'dialog:Publish › Open live site',
      'dialog:Publish › Copy URL',
      'dialog:Share › Copy published address',
      'dialog:Share › Publish…'
    ],
    outcome:
      'The dialog opens on Publish to web with the readiness checks above both tabs; a publish says its stages, keeps the tabs while it runs, is called off by Escape with nothing gone live, and once the host has it shows the live address to open in the browser or copy, kept for the next opening; Publish to web picks Static site or Site with server from the site’s own server code, said in one line and with no choice outside Developer mode; in Developer mode it chooses as Site settings › Deployment does (an edit, undone like any other), offers Site with server only at a host that takes one, makes Static site unavailable while an endpoint needs a server, and publishes a site with a server to a target chosen for one, to a receipt',
    scenario: 'Business starter · fake Netlify (hosting test hook)',
    proof: [
      {
        test: 'tests/e2e/publish.mjs',
        kind: 'e2e',
        step: 'the toolbar reads Publish, and opens the tabbed dialog on Publish to web with no hosting notice'
      },
      { test: 'tests/e2e/publish.mjs', kind: 'e2e', step: 'a publish says its stages, locks the tabs, and Escape calls it off' },
      { test: 'tests/e2e/publish.mjs', kind: 'e2e', step: 'published, it shows the live address, to open or copy' },
      {
        test: 'tests/e2e/publish.mjs',
        kind: 'e2e',
        step: 'Share copies the published address, and says visitors see the last published version once edits wait (#6848)'
      },
      { test: 'tests/unit/share-same-name-browser.test.ts', kind: 'unit' },
      {
        test: 'tests/e2e/publish.mjs',
        kind: 'e2e',
        step: 'Publish to web picks Static site for a site with no server code, with no choice outside Developer mode (#2798)'
      },
      {
        test: 'tests/e2e/publish.mjs',
        kind: 'e2e',
        step: 'in Developer mode, choosing Site with server moves the host selection off a destination that only takes static sites'
      },
      {
        test: 'tests/e2e/publish.mjs',
        kind: 'e2e',
        step: 'choosing Site with server is Site settings › Deployment, an edit undone like any other, and never publishes to the static site’s target'
      },
      { test: 'tests/e2e/publish.mjs', kind: 'e2e', step: 'an endpoint that needs a server makes Static site unavailable, naming it' },
      {
        test: 'tests/e2e/publish.mjs',
        kind: 'e2e',
        step: 'a site with a server goes to a target chosen for one, built with Netlify’s adapter and checked at the host, to a receipt'
      },
      { test: 'tests/e2e/publish-vercel.mjs', kind: 'e2e', step: 'publishing says its progress and ends at a live .vercel.app receipt' },
      { test: 'tests/e2e/publish-live.mjs', kind: 'e2e', step: 'publish a' },
      {
        test: 'tests/e2e/publish-signin.mjs',
        kind: 'e2e',
        step: 'Netlify: its sign-in service out of reach, so the card says so and a token connects instead'
      },
      {
        test: 'tests/e2e/publish-signin.mjs',
        kind: 'e2e',
        step: 'Netlify: signs out locally and explains how to revoke access at Netlify'
      },
      { test: 'tests/unit/export-modal-actions-browser.test.ts', kind: 'unit' },
      { test: 'tests/unit/hosting-publish.test.ts', kind: 'unit' }
    ],
    gaps: [{ missing: 'File > Publish… is never chosen by a test (menu.mjs checks its shortcut)', owner: 'export' }]
  },
  {
    id: 'export.publish-domain',
    area: 'export',
    intent: 'Put the website at my own domain',
    start: 'Business site, a host that takes domains connected and the site it publishes to chosen',
    routes: [
      'dialog:Publish › Publish to web',
      'dialog:Publish › Your own domain › Add domain',
      'dialog:Publish › Your own domain › Check now',
      'item:PublishDomains:Check now',
      'item:PublishDomains:Remove…',
      'item:PublishDomains:Use as website address and publish',
      'dialog:Publish › Your own domain › Use as website address and publish'
    ],
    outcome:
      'The host adds the domain typed, and the section shows the DNS records to add as DNS providers name them, and the company that runs the domain’s DNS (Type, Name/Host, Value/Points to) to copy, and where it is on its way (waiting for the host to see the record, securing HTTPS, live), checked again on its own and on demand, for every domain or one, with one line saying when it was last checked and what it found; a domain’s row is one line, opened only when the author has something to do, and any domain can be removed from its menu after confirmation; a bare domain the host serves only on its own DNS offers www with forwarding, or moving the DNS with the email records checked first, each opened to its steps once picked, and no nameserver is changed; a live domain is offered as the website’s address, asked first, then the website is published with it; a host the app can’t add domains at links to its own domain settings',
    scenario: 'Business starter · fake Netlify that takes domains (hosting test hook)',
    proof: [
      {
        test: 'tests/e2e/publish-domains.mjs',
        kind: 'e2e',
        step: 'a bare domain the host serves only on its own DNS offers www or moving the DNS, and changes no nameservers'
      },
      { test: 'tests/e2e/publish-domains.mjs', kind: 'e2e', step: 'www is added at the host, its CNAME record shown to copy' },
      { test: 'tests/e2e/publish-domains.mjs', kind: 'e2e', step: 'Check now says when it checked and that nothing changed' },
      {
        test: 'tests/e2e/publish-domains.mjs',
        kind: 'e2e',
        step: 'waiting, the section checks again on its own, and Check now asks at once'
      },
      {
        test: 'tests/e2e/publish-domains.mjs',
        kind: 'e2e',
        step: 'live, it is offered as the website address, asked first, then the website is published with it'
      },
      { test: 'tests/e2e/publish-domains.mjs', kind: 'e2e', step: 'a domain can be removed from the dialog after confirmation' },
      { test: 'tests/unit/export-modal-actions-browser.test.ts', kind: 'unit' },
      { test: 'tests/unit/hosting-publish.test.ts', kind: 'unit' }
    ]
  },
  {
    id: 'export.publish-changes',
    area: 'export',
    intent: 'Publish the latest changes to the project’s host in one click, without the Publish dialog',
    start: 'Blank site, a host connected and the site it publishes to chosen',
    routes: ['menu:File > Publish Changes', 'command:publish-changes'],
    outcome:
      'Once the project publishes to a host the toolbar’s main action is Publish changes: one click (or ⇧⌘E, File › Publish Changes, the command menu) runs the dialog’s own checks and publishes to the bound site, its stages, Cancel publish and the live address with Open live site in a popover under the button; anything in the way opens the dialog at it instead and sends nothing; a failure says its message, with View details leading to the dialog at it; ⌘E still opens the dialog',
    scenario: 'Blank starter · fake Netlify (hosting test hook)',
    proof: [
      {
        test: 'tests/e2e/publish-changes.mjs',
        kind: 'e2e',
        step: 'with a site chosen at Netlify, Publish can send directly, and the menu offers the shortcut'
      },
      {
        test: 'tests/e2e/publish-changes.mjs',
        kind: 'e2e',
        step: 'one click publishes, saying its stages in the popover, without the dialog'
      },
      {
        test: 'tests/e2e/publish-changes.mjs',
        kind: 'e2e',
        step: 'a link to a draft stops it: the dialog opens at the link, and nothing is built or sent'
      },
      { test: 'tests/e2e/publish-changes.mjs', kind: 'e2e', step: '⇧⌘E publishes changes, and Cancel publish calls it off' },
      { test: 'tests/e2e/publish-changes.mjs', kind: 'e2e', step: 'a failure says its message, and View details opens the dialog at it' },
      { test: 'tests/unit/publish-changes.test.ts', kind: 'unit' },
      { test: 'tests/unit/publish-changes-browser.test.ts', kind: 'unit' }
    ],
    gaps: [
      {
        missing:
          'File > Publish Changes and the command menu entry are never chosen by a test (publish-changes.mjs checks the menu item’s accelerator and presses ⇧⌘E)',
        owner: 'export'
      }
    ]
  },
  {
    id: 'export.publish-cloudflare',
    area: 'export',
    intent: 'Connect Cloudflare, choose or make the Pages project the website goes to, and publish it there',
    start: 'Business site publishing nowhere yet, Cloudflare not connected',
    routes: [
      'dialog:Publish › Publish to web › Cloudflare',
      'dialog:Publish › Cloudflare › Create an API token',
      'dialog:Publish › Cloudflare › Connect',
      'dialog:Publish › Cloudflare › Account',
      'dialog:Publish › Cloudflare › Choose',
      'dialog:Publish › Cloudflare › Make project',
      'dialog:Publish › Cloudflare › Disconnect'
    ],
    outcome:
      'Cloudflare shows its brand mark and the permission a token needs, opens Cloudflare’s token page in the browser, says when a token is refused and connects the one accepted without keeping it in the field; a token reaching several accounts picks one, whose Pages projects are listed, and a project is made there and chosen from the list (a name already taken is said; choosing a project of another account, and Publish held while it is chosen, are proved by the browser test); a publish goes through the shared banner to a live .pages.dev address; disconnecting forgets the token and the project keeps its target for later',
    scenario: 'Business starter · fake Cloudflare with two accounts (hosting test hook)',
    proof: [
      {
        test: 'tests/e2e/publish-cloudflare.mjs',
        kind: 'e2e',
        step: 'Cloudflare shows its brand mark, named, and asks for a token with the permission it needs'
      },
      {
        test: 'tests/e2e/publish-cloudflare.mjs',
        kind: 'e2e',
        step: 'a token Cloudflare refuses says so, and the one it accepts connects'
      },
      {
        test: 'tests/e2e/publish-cloudflare.mjs',
        kind: 'e2e',
        step: 'the second account is picked, and a new Pages project made and chosen there'
      },
      {
        test: 'tests/e2e/publish-cloudflare.mjs',
        kind: 'e2e',
        step: 'a publish shows its upload in the shared banner, and goes live at its .pages.dev address'
      },
      {
        test: 'tests/e2e/publish-cloudflare.mjs',
        kind: 'e2e',
        step: 'disconnecting forgets the token, keeps Cloudflare shown, and the project keeps its target for later'
      },
      {
        test: 'tests/e2e/publish-signin.mjs',
        kind: 'e2e',
        step: 'Cloudflare: Sign in with Cloudflare is the main way in, with the token beside it'
      },
      {
        test: 'tests/e2e/publish-signin.mjs',
        kind: 'e2e',
        step: 'Cloudflare: signing in waits for the browser, which comes back to the app, and the card says how it connected'
      },
      {
        test: 'tests/e2e/publish-signin.mjs',
        kind: 'e2e',
        step: 'Cloudflare: signing out with Cloudflare out of reach forgets the sign-in here and says Cloudflare could not be told'
      },
      { test: 'tests/e2e/publish-signin.mjs', kind: 'e2e', step: 'Cloudflare: Cancel calls the sign-in off and leaves nothing listening' },
      {
        test: 'tests/e2e/publish-signin.mjs',
        kind: 'e2e',
        step: 'Cloudflare: every loopback port busy, so the card says so and a token connects instead'
      },
      { test: 'tests/unit/export-modal-actions-browser.test.ts', kind: 'unit' }
    ],
    gaps: []
  },
  {
    id: 'export.publish-web-server',
    area: 'export',
    intent: 'Publish the website to a folder on hosting the author already has (cPanel and the like), reached over SFTP or FTPS',
    start:
      'Blank site publishing nowhere yet; an account on a local SFTP server whose public_html holds an old website, and a local FTPS server',
    routes: [
      'dialog:Publish › Publish to web › Web server',
      'dialog:Publish › Web server › Browse…',
      'dialog:Publish › Web server › Trust this server',
      'dialog:Publish › Web server › Test and connect',
      'dialog:Publish › Back up and replace the site'
    ],
    outcome:
      'The Your own web server card offers FTPS first, with the cPanel FTP account named; Browse… asks to accept the host key or certificate before any password is sent, then lists the account’s home with public_html suggested, which is chosen; Test and connect says a wrong password under the button, then signs in and puts a file in the folder and deletes it before the target is saved with the identity accepted, so the first publish asks only about the old website in the folder, which is backed up and replaced; a publish after one edit sends only the files whose bytes changed',
    scenario: 'Blank starter · local SFTP and FTPS servers (tests/unit/sftp-test-server.ts, ftps-test-server.ts)',
    proof: [
      {
        test: 'tests/e2e/publish-web-server.mjs',
        kind: 'e2e',
        step: 'the card is Your own web server, offering FTPS first as cPanel hosting does'
      },
      {
        test: 'tests/e2e/publish-web-server.mjs',
        kind: 'e2e',
        step: 'Browse connects over SFTP, and asks to accept the host key before the password is sent'
      },
      {
        test: 'tests/e2e/publish-web-server.mjs',
        kind: 'e2e',
        step: 'accepted, the account’s home is listed with public_html suggested, which is chosen'
      },
      {
        test: 'tests/e2e/publish-web-server.mjs',
        kind: 'e2e',
        step: 'Test and connect says a wrong password under the button, and saves nothing'
      },
      {
        test: 'tests/e2e/publish-web-server.mjs',
        kind: 'e2e',
        step: 'saved with the site’s address once it signs in and puts a file in the folder: the target keeps the host key accepted, and the password stays in the main process'
      },
      {
        test: 'tests/e2e/publish-web-server.mjs',
        kind: 'e2e',
        step: 'the first publish stops at the website already in public_html, before anything is written there'
      },
      {
        test: 'tests/e2e/publish-web-server.mjs',
        kind: 'e2e',
        step: 'replaced at the author’s word, the old files backed up first, and live at the address given'
      },
      { test: 'tests/e2e/publish-web-server.mjs', kind: 'e2e', step: 'after one edit, publishing again sends only the files that changed' },
      {
        test: 'tests/e2e/publish-web-server.mjs',
        kind: 'e2e',
        step: 'FTPS: browsing asks to accept the self-signed certificate, and the folder chosen is saved with it'
      },
      {
        test: 'tests/e2e/publish-web-server.mjs',
        kind: 'e2e',
        step: 'FTPS: a folder typed that isn’t there is offered to be made, and is made and saved at the author’s word'
      },
      { test: 'tests/unit/web-server-publish.test.ts', kind: 'unit' },
      { test: 'tests/unit/export-modal-actions-browser.test.ts', kind: 'unit' }
    ],
    gaps: []
  },
  {
    id: 'export.publish-variables',
    area: 'export',
    intent: 'Give the host each variable the site’s code reads, and replace or remove one it already has',
    start: 'A site with a server publishing to a host that can read and set its variables, some of them missing there',
    routes: [
      'dialog:Publish › Publish to web › Variables › Send from .env',
      'dialog:Publish › Publish to web › Variables › Set value',
      'item:PublishEnv:Replace with the value in .env',
      'item:PublishEnv:Enter a new value…',
      'item:PublishEnv:Remove from *…'
    ],
    outcome:
      'Each variable says where it is set; a row the host lacks offers Send from .env and Set value, and one the host has keeps replacing and removing it in a menu; a replacement or removal is confirmed naming the variable and the host, and no value is ever shown',
    scenario: 'Business starter · fake Netlify that reads and sets variables (hosting test hook)',
    proof: [
      {
        test: 'tests/unit/export-modal-actions-browser.test.ts',
        kind: 'unit',
        step: 'says where each variable is set, sets one typed or sent from .env only when asked, and never shows a value'
      },
      {
        test: 'tests/unit/export-modal-actions-browser.test.ts',
        kind: 'unit',
        step: 'removes a variable the host has only once the author confirms it, saying what live endpoints may do (#3202)'
      }
    ],
    gaps: [{ missing: 'No e2e script replaces or removes a variable from its row’s menu', owner: 'export' }]
  },
  {
    id: 'export.zip',
    area: 'export',
    intent: 'Hand the editable project to someone as a ZIP file, and find it on disk',
    start: 'Business site with sample images, an earlier ZIP at the chosen path',
    routes: [
      'menu:File > Export…',
      'dialog:Export › Editable project (ZIP)',
      'dialog:Replace? › Cancel',
      'dialog:Replace? › Replace',
      'dialog:Export › Show in folder'
    ],
    outcome:
      'The ZIP is written to the chosen place and a recipient who opens it finds the project with its pages and media; over an existing file the system’s Replace? question keeps it when declined and replaces it when accepted; Show in folder is handed to the desktop (recorded, never opened, in a test launch)',
    scenario: 'welcome · none; Business starter · none',
    proof: [
      { test: 'tests/e2e/desktop.mjs', kind: 'driver', step: 'File > Export… exports the editable project as a ZIP file' },
      { test: 'tests/e2e/open-zip.mjs', kind: 'e2e', step: 'the sender exports the editable project as a ZIP file' },
      { test: 'tests/e2e/export.mjs', kind: 'e2e', step: 'ZIP exports' },
      {
        test: 'tests/e2e/desktop.mjs',
        kind: 'driver',
        step: 'exporting over the ZIP file meets the system’s Replace? question: declined, the file is kept as it was'
      },
      { test: 'tests/e2e/desktop.mjs', kind: 'driver', step: 'accepted, it is replaced' },
      {
        test: 'tests/unit/headless-desktop.test.ts',
        kind: 'unit',
        step: 'over a file that exists, the system’s Replace? question is answered as the answer says, and declined otherwise'
      },
      {
        test: 'tests/e2e/desktop.mjs',
        kind: 'driver',
        step: 'Show in folder is recorded as the reveal the app asked for, and Finder never opens'
      },
      {
        test: 'tests/e2e/export.mjs',
        kind: 'e2e',
        step: 'issue 212: the export dialog still lists what was handed off after it is closed and reopened'
      }
    ]
  },
  {
    id: 'export.review-sheet',
    area: 'export',
    intent:
      'Show a client chosen pages as pictures at desktop and phone widths, in one file they can open from Downloads without SiteOrigin Studio, a server or the internet',
    start: 'Business site open, the Client review dialog opened',
    routes: [
      'menu:File > Export…',
      'command:client-review',
      'dialog:Share › Client review › Choose review pages…',
      'dialog:Export › Open Client review',
      'dialog:Client review › Add all published',
      'dialog:Client review › Clear selection',
      'dialog:Client review › Capture pictures',
      'dialog:Client review › Save as one file',
      'dialog:Client review › Use for a new round',
      'dialog:Client review › Delete round',
      'dialog:Client review › Show in folder'
    ],
    outcome:
      'Every published page can be chosen or cleared at once; the widths are ticked (Desktop, Tablet, Phone) or typed, and a round name and note to the reviewer are kept with the edition, named in its row, on the sheet and in the file name offered; an edition is deleted only once confirmed; capturing pictures each chosen page at each width and lists the new edition; saving an edition writes one HTML file holding every picture, the pages’ titles, the widths’ names and the edition ID, with a note that links, menus and forms need a live preview, and the file opens from disk with no network and asks for nothing; a changed or missing picture, a link in the edition, or a place inside the project writes nothing',
    scenario: 'Business starter · none',
    proof: [
      {
        test: 'tests/unit/client-review-browser.test.ts',
        kind: 'unit',
        step: 'captures chosen pages and saves an earlier round as one file (#1134)'
      },
      {
        test: 'tests/unit/client-review-browser.test.ts',
        kind: 'unit',
        step: 'chooses every published page or none, and captures the widths, round and note chosen (#2138)'
      },
      {
        test: 'tests/unit/client-review-browser.test.ts',
        kind: 'unit',
        step: 'deletes a captured round only once the author confirms it (#2138)'
      },
      {
        test: 'tests/unit/client-review-browser.test.ts',
        kind: 'unit',
        step: 'uses a round for a new round, choosing a draft it showed again only when it is the same draft (#5931)'
      },
      {
        test: 'tests/unit/review-edition.test.ts',
        kind: 'unit',
        step: 'writes one HTML file with every picture, title, width and the edition ID, where the chooser says, and can show it'
      },
      { test: 'tests/unit/command-menu-search-browser.test.ts', kind: 'unit' },
      { test: 'tests/unit/review-sheet-browser.test.ts', kind: 'unit' },
      { test: 'tests/unit/review-sheet.test.ts', kind: 'unit' },
      { test: 'tests/unit/review-ipc.test.ts', kind: 'unit' }
    ],
    gaps: [
      {
        missing:
          'No e2e script captures pages in the built app and saves the sheet through the real chooser; the dialog is proven with a stand-in bridge and the controller with a stand-in for the hidden capture window',
        owner: 'export'
      }
    ]
  },
  {
    id: 'export.proofs',
    area: 'export',
    intent: 'Send a client a website proof, then another, without breaking the first',
    start: 'Business site exported once as a proof',
    routes: ['dialog:Export › Website proof'],
    outcome:
      'A second proof keeps the first one serving its own files; a proof published in a sub-folder shows the custom not-found page at a nested missing address',
    scenario: 'Business starter · none',
    proof: [
      { test: 'tests/e2e/export.mjs', kind: 'e2e', step: 'issue 212: a second website proof keeps the first one serving its own files' },
      {
        test: 'tests/e2e/export.mjs',
        kind: 'e2e',
        step: 'issue 66: a proof published in a sub-folder shows the custom not-found page at a nested missing address'
      },
      { test: 'tests/unit/not-found.test.ts', kind: 'unit' }
    ]
  },
  {
    id: 'export.failure',
    area: 'export',
    intent: 'Understand why an export failed and try again',
    start: 'Business site with a code component that throws only while the site is built',
    routes: ['dialog:Export › Details', 'dialog:Export › Copy details', 'dialog:Export › Try again'],
    outcome:
      'The dialog says what went wrong and where, the technical details can be read and copied, nothing is published, and the export succeeds once the component is fixed; an export to a place it cannot write fails visibly and writes nothing',
    scenario: 'Business starter · none',
    proof: [
      { test: 'tests/e2e/export-failure.mjs', kind: 'e2e', step: 'the export fails, and says why' },
      { test: 'tests/e2e/export-failure.mjs', kind: 'e2e', step: 'the technical details can be read and copied' },
      { test: 'tests/e2e/export-failure.mjs', kind: 'e2e', step: 'fixing the component and exporting again succeeds' },
      { test: 'tests/e2e/outcomes.mjs', kind: 'driver', step: 'an export to a refused place fails visibly, and nothing is written' },
      { test: 'tests/unit/build-failure.test.ts', kind: 'unit' }
    ]
  },
  {
    id: 'export.readiness',
    area: 'export',
    intent: 'Know what to fix before the website goes out',
    start: 'Business site with an unconnected contact form and no public URL',
    routes: ['command:health', 'dialog:Export › Go to form', 'dialog:Export › Go to Public URL'],
    outcome:
      'Project health and the export dialog name the form and the missing URL, each leading to the field that fixes it, without stopping the export; a real export’s notes say both; once the URL is saved the website is said to need exporting again',
    scenario: 'Business starter · none',
    proof: [
      {
        test: 'tests/e2e/export-readiness.mjs',
        kind: 'e2e',
        step: 'Project health: Go to form opens the form where it is, with its setting focused'
      },
      {
        test: 'tests/e2e/export-readiness.mjs',
        kind: 'e2e',
        step: 'the export dialog names the form before the export, without stopping it'
      },
      { test: 'tests/e2e/export-readiness.mjs', kind: 'e2e', step: 'a public URL saved since says the website needs exporting again' },
      {
        test: 'tests/e2e/seo-health.mjs',
        kind: 'e2e',
        step: 'the export dialog counts what to fix before the website goes out, without stopping it, and leads to Project health (#1288)'
      },
      { test: 'tests/unit/export-readiness.test.ts', kind: 'unit' }
    ]
  },
  {
    id: 'export.samples',
    area: 'export',
    intent: 'Make sure no sample text or contact details from the starter go live',
    start: 'Business site with the starter’s contact details, the Export dialog open',
    routes: ['dialog:Export › Show where', 'dialog:Export › Keep it', 'dialog:Export › Replace everywhere'],
    outcome:
      'The export dialog reviews the sample details without stopping the export; Show where opens each field; a kept detail is set aside and can be reviewed again; the exported Blank site has no editing directions or sample details',
    scenario: 'Business and Blank starters · none',
    proof: [
      {
        test: 'tests/e2e/starter-content.mjs',
        kind: 'e2e',
        step: 'Business: the Export dialog reviews the sample contact details, and the export stays available'
      },
      {
        test: 'tests/e2e/starter-content.mjs',
        kind: 'e2e',
        step: 'Its places list each page and part, then the fields there, and Open goes to that field in the inspector'
      },
      { test: 'tests/e2e/starter-content.mjs', kind: 'e2e', step: 'a kept detail can be put back under review, and kept again' },
      { test: 'tests/e2e/starter-content.mjs', kind: 'e2e', step: 'the exported Blank website has no editing directions or sample details' }
    ]
  },
  {
    id: 'export.clean',
    area: 'export',
    intent: 'Ship a site with nothing of the editor or my credentials in it, that builds without SiteOrigin Studio',
    start: 'Business site with a saved API key, private files and deleted images',
    routes: ['menu:File > Export…', 'dialog:Export › Source'],
    outcome:
      'The static and source exports are scanned and hold no editor state, credentials, editor markup or deleted images; one made after a live session holds none of its notes, spotlight, live-session or editor code; library images kept for later are only in the editable project; with --build, plain npm ci && npm run build succeeds in the exported source',
    scenario: 'Business starter · none; business · none · relay simulator, two apps',
    proof: [
      { test: 'tests/e2e/export.mjs', kind: 'e2e', step: 'I09: scan the source export' },
      { test: 'tests/e2e/export.mjs', kind: 'e2e', step: 'I09: scan the static export' },
      { test: L_RECOVER, kind: 'e2e', step: 'an export made after the session holds nothing of it' },
      { test: 'tests/e2e/snapshot.mjs', kind: 'driver', step: 'the projects carry none of the editor’s markers' },
      { test: 'tests/unit/security.test.ts', kind: 'unit' },
      { test: 'tests/e2e/export.mjs', kind: 'e2e', step: 'I07: npm ci && npm run build in the exported source, outside the app' }
    ],
    gaps: [
      {
        missing: 'The clean build runs only with export.mjs --build and the npm registry, so a routine run does not prove it',
        owner: 'export'
      }
    ]
  },
  {
    id: 'export.reopen',
    area: 'export',
    intent: 'Close the project, come back later and find it as I left it',
    start: 'Business site after visible edits',
    routes: ['menu:File > Close Project', 'menu:File > Open Project…', 'welcome:Recent projects › card'],
    outcome:
      'The edit is in the document on disk and survives Close and Open Project; the assistant’s transcript and preview, page sharing settings and colour formats are as they were left',
    scenario: 'business-v1 · none',
    proof: [
      {
        test: 'tests/e2e/outcomes.mjs',
        kind: 'driver',
        step: 'the edit survives Close Project and Open Project, through a preview held back on the way'
      },
      {
        test: 'tests/e2e/assistant.mjs',
        kind: 'driver',
        step: 'the project closed and opened again: the transcript and the preview as they were left'
      },
      { test: 'tests/e2e/page-sharing.mjs', kind: 'e2e', step: 'the project closed and opened again: every page still says the same' },
      { test: 'tests/e2e/colors.mjs', kind: 'e2e', step: 'each format survives closing and reopening the project' }
    ]
  },
  // ---- assistant ----
  {
    id: 'assistant.edit',
    area: 'assistant',
    intent: 'Ask the assistant to change the element I have selected',
    start: 'Business site, the Split hero selected, a scripted model connected',
    routes: [
      'chat:Message',
      'command:ai',
      'key:askAi',
      'menu:View > AI Assistant',
      'item:context-menu:Edit with AI…',
      'item:Layers:Edit with AI…',
      'item:Layers:Edit * with AI…'
    ],
    outcome:
      'The composer names the selection; the edit lands on the element that was selected when the message was sent, even if the selection changes mid-run, and is saved in the page document and shown in the preview',
    scenario: 'business-v1 · scripted',
    proof: [
      {
        test: 'tests/e2e/assistant.mjs',
        kind: 'driver',
        step: 'a selected element is edited; the target stays the one sent when the selection changes mid-run'
      },
      { test: 'tests/e2e/local.mjs', kind: 'e2e', step: 'a chat edit through the local model' },
      {
        test: 'tests/e2e/editor-models.mjs',
        kind: 'e2e',
        step: 'remember Thinking for a new offline chat, edit and undo'
      },
      {
        test: 'tests/e2e/ai-on-device.mjs',
        kind: 'e2e',
        step: 'automatic editing follows the loaded model and never contacts the server for selected text or color'
      },
      {
        test: 'tests/e2e/ai-hosted.mjs',
        kind: 'e2e',
        step: 'the hosted model opens more tools for a heading, edits it and answers a read-only question'
      },
      {
        test: 'tests/e2e/ai-compact.mjs',
        kind: 'e2e',
        step: 'a local model changes a heading and its color, follows up and undoes just the last edit'
      },
      { test: 'tests/unit/agent-compact.test.ts', kind: 'unit' },
      { test: 'tests/unit/agent-progressive.test.ts', kind: 'unit' },
      { test: 'tests/unit/agent-orchestrator.test.ts', kind: 'unit' },
      { test: 'tests/unit/chat-target.test.ts', kind: 'unit' },
      { test: 'tests/unit/driver-assistant.test.ts', kind: 'unit' },
      { test: 'tests/unit/app-menu.test.ts', kind: 'unit' },
      { test: 'tests/unit/view-menu.test.ts', kind: 'unit' }
    ],
    gaps: [
      {
        missing:
          'The configurable Edit with AI shortcut, Open AI chat in the command menu, View > AI Assistant in the installed menu, and Edit with AI… in the canvas and Layers menus (for one layer or several) are never chosen by an e2e script',
        owner: 'assistant'
      }
    ]
  },
  {
    id: 'assistant.commands',
    area: 'assistant',
    intent: 'Start, find or steer an AI conversation from the command menu, or hand it what I typed there',
    start: 'Business site, the command menu open',
    routes: [
      'command:ai:new',
      'command:ai:manage',
      'command:ai:chats',
      'command:ai:compare',
      'command:ai:guide',
      'chat:Chat guide',
      'chat:/ Commands',
      'chat:@ Mention',
      'command:ai:ask',
      'command:ai:site',
      'command:handoff:edit',
      'command:handoff:ask'
    ],
    outcome:
      'The menu opens the guide, history, the branch switcher and a comparison without changing the draft. New starts a fresh conversation. Ask and Whole site choose the next mode and scope. An unmatched request can be handed to the chat to review before sending.',
    scenario: 'Business starter with a scripted model',
    proof: [
      {
        test: 'tests/e2e/conversations.mjs',
        kind: 'e2e',
        step: 'the Command menu opens chat help, history, branches and comparisons without sending a draft'
      },
      { test: 'tests/unit/command-menu-ai-browser.test.ts', kind: 'unit' },
      { test: 'tests/unit/ai-column-browser.test.ts', kind: 'unit', step: 'explains edit reach, context and branches in the chat' },
      {
        test: 'tests/unit/chat-renders-browser.test.ts',
        kind: 'unit',
        step: 'offers the guide and the chat switcher from the first message'
      },
      { test: 'tests/unit/chat-renders-browser.test.ts', kind: 'unit', step: 'offers mentions and commands without saving a stray prefix' }
    ]
  },
  {
    id: 'assistant.personalize-reopen',
    area: 'assistant',
    intent: 'Open Personalize with AI again after editing the starter or closing its card',
    start: 'A starter whose home page heading was rewritten, with the offline editor ready or still to be set up',
    routes: ['command:ai:personalize'],
    outcome:
      'Before the offline editor is ready, the row says what it needs and opens Downloads, starting nothing. Once it is ready, the brief opens on the home page with its first question focused and nothing sent; Personalize my site drafts only the parts still as the kit made it, and the rewritten opening is never offered on its own',
    scenario: 'Business starter with a scripted on-device model',
    proof: [
      {
        test: 'tests/unit/personalize-card-browser.test.ts',
        kind: 'unit',
        step: 'opens the brief on a site whose heading was rewritten, and drafts only what is still the starter’s'
      },
      {
        test: 'tests/unit/personalize.test.ts',
        kind: 'unit',
        step: 'never drafts over a home page opening the author has rewritten (#6816)'
      },
      {
        test: 'tests/unit/command-menu-ai-browser.test.ts',
        kind: 'unit',
        step: 'opens the brief from the same search once the model is ready, also when that happens with the menu open'
      }
    ]
  },
  {
    id: 'assistant.edit-page',
    area: 'assistant',
    intent: 'Ask the assistant to change one page or post, from its menu in Pages or Posts',
    start: 'Business site with a published post, a model connected',
    routes: ['item:Pages:Edit with AI…', 'item:Posts:Edit with AI…'],
    outcome:
      'The page opens and the chat becomes an edit of that page alone, nothing selected and the message box ready; from Posts the entry opens in the writer (the one being written saved first) and the chat becomes an edit of that entry',
    scenario: 'unit fixtures · none',
    proof: [
      {
        test: 'tests/unit/edit-with-ai.test.ts',
        kind: 'unit',
        step: 'opens the page chosen from the pages list as an edit of that page, with nothing selected'
      }
    ],
    gaps: [
      {
        missing:
          'No test chooses Edit with AI… from the Pages or Posts menu, and nothing proves the Posts one hands the chat the entry it opened',
        owner: 'assistant'
      }
    ]
  },
  {
    id: 'assistant.ask',
    area: 'assistant',
    intent: 'Ask the assistant a question without it changing anything',
    start: 'Business site with its own studio hours, viewed on Home',
    routes: [
      'chat:Mode',
      'chat:Ask without making changes',
      'chat:Switch to Edit',
      'item:useScopeChip:Ask',
      'item:useScopeChip:Edit',
      'chat:Open in inspector',
      'item:useScopeChip:<data>'
    ],
    outcome:
      'The answer quotes the site and names the Inspector’s path while the site and its history stay unchanged; the editor says the AI is reading and editing goes on; Open in inspector opens the page, selects the element and focuses the field, and says so once the row is gone',
    scenario: 'Business starter · scripted model server',
    proof: [
      { test: 'tests/e2e/ai-ask.mjs', kind: 'e2e', step: 'the composer asks a read-only question' },
      { test: 'tests/e2e/ai-ask.mjs', kind: 'e2e', step: 'the answer quotes the hours and names the Inspector path, with nothing changed' },
      {
        test: 'tests/e2e/ai-ask.mjs',
        kind: 'e2e',
        step: 'Open in inspector opens Contact, selects Contact details, opens Content and Hours, and focuses Value'
      },
      {
        test: 'tests/e2e/ai-open-page.mjs',
        kind: 'e2e',
        step: 'the canvas shows Sofia, and Pages unfolds Team and Staff with her row selected'
      },
      { test: 'tests/e2e/assistant.mjs', kind: 'driver', step: 'thread A: a read-only question about the page' }
    ]
  },
  {
    id: 'assistant.control',
    area: 'assistant',
    intent: 'Stay in control of a run: approve or decline a wider change, stop it, or undo it',
    start: 'Business site, a run asking to go beyond the selection, or one that has made a change',
    routes: [
      'chat:Yes, allow changes across the whole site',
      'chat:No, only change the selection',
      'chat:Undo all',
      'chat:Stop and keep',
      'chat:Stop and undo',
      'chat:Stop'
    ],
    outcome:
      'Declined, the run stays within the selection and still edits it; approved, the wider change lands; Undo all reverts both changes and the card says so; Stop and undo ends the run stopped and its change is gone; Stop and keep ends it partial, its change kept as one step to undo',
    scenario: 'business-v1 · scripted',
    proof: [
      {
        test: 'tests/e2e/assistant.mjs',
        kind: 'driver',
        step: 'a wider change, declined: the run stays within the selection, and still edits it'
      },
      { test: 'tests/e2e/assistant.mjs', kind: 'driver', step: 'a wider change, approved: the same change lands' },
      { test: 'tests/unit/composer-scope.test.ts', kind: 'unit' },
      { test: 'tests/e2e/assistant.mjs', kind: 'driver', step: 'Undo all reverts both changes, and the card says so' },
      { test: 'tests/e2e/assistant.mjs', kind: 'driver', step: 'Stop and undo: the run ends stopped, and its change is gone' },
      { test: 'tests/e2e/assistant.mjs', kind: 'driver', step: 'Stop and keep: the run ends partial, and its change is one step to undo' },
      { test: 'tests/unit/agent-stop-keep.test.ts', kind: 'unit' },
      { test: 'tests/unit/ai-turn-review.test.ts', kind: 'unit' }
    ],
    gaps: [{ missing: 'Stop on a question in Ask mode (the control is named Stop there) is not driven', owner: 'assistant' }]
  },
  {
    id: 'assistant.questions',
    area: 'assistant',
    intent: 'Answer the assistant’s questions, and keep working while it runs',
    start: 'A project, the AI column open, an interview request sent',
    routes: ['chat:Question › choice', 'chat:Message', 'chat:Conversations and branches', 'panel:right rail buttons'],
    outcome:
      'Each question waits above the composer, which becomes the answer box; an empty answer sends nothing; a choice or Enter answers and every exchange stays after reopening; while it reads or waits, the editor says who must act and editing goes on; another thread opens mid-run while the run goes on in its own',
    scenario: 'Blank starter · scripted model server; business-v1 · scripted',
    proof: [
      {
        test: 'tests/e2e/ai-questions.mjs',
        kind: 'e2e',
        step: 'the first question waits above the composer, which becomes the answer box'
      },
      { test: 'tests/e2e/ai-questions.mjs', kind: 'e2e', step: 'an empty answer sends nothing' },
      { test: 'tests/e2e/ai-questions.mjs', kind: 'e2e', step: 'reopening the thread shows every question and answer' },
      { test: 'tests/e2e/assistant.mjs', kind: 'driver', step: 'thread B: an interview, answered with a choice and then a typed answer' },
      { test: 'tests/unit/chat-questions.test.ts', kind: 'unit' },
      { test: 'tests/e2e/ai-ask.mjs', kind: 'e2e', step: 'while the AI reads, the editor says so and the author keeps editing' },
      {
        test: 'tests/e2e/ai-questions.mjs',
        kind: 'e2e',
        step: 'while it waits, the editor says who must act and nothing keeps moving (issue #267)'
      },
      {
        test: 'tests/e2e/assistant.mjs',
        kind: 'driver',
        step: 'mid-run: another thread opens while the run goes on in its own, the dock switches away and back, and the held run’s wait is its own'
      }
    ]
  },
  {
    id: 'assistant.images',
    area: 'assistant',
    intent: 'Show the assistant a particular photo from my library',
    start: 'Two different photos both named hero in the library',
    routes: ['chat:Images', 'item:answersAndFiles:Browse in Assets…', 'panel:Assets › Use in AI chat', 'item:answersAndFiles:* (*)'],
    outcome:
      'The photo goes to the chat from its details and stays across a page switch; removed before sending, nothing is sent; sent, the model gets its asset ID and name and never the picture; a question shows both photos told apart by ID and the choice answers with that exact one',
    scenario: 'Blank starter · scripted model server',
    proof: [
      {
        test: 'tests/e2e/ai-images.mjs',
        kind: 'e2e',
        step: 'the second photo, opened in Assets, says which one it is and goes to the AI chat'
      },
      {
        test: 'tests/e2e/ai-images.mjs',
        kind: 'e2e',
        step: 'attached again and sent: the model gets the asset ID and name, never the picture'
      },
      { test: 'tests/e2e/ai-images.mjs', kind: 'e2e', step: 'choosing the other photo from its preview answers with that exact photo' },
      {
        test: 'tests/e2e/ai-media-journey.mjs',
        kind: 'e2e',
        step: 'the blue photo goes to the AI chat from Assets, and the request may change the whole site'
      },
      { test: 'tests/e2e/ai-media-journey.mjs', kind: 'e2e', step: 'the assistant looks up both photos and asks which one to use' },
      {
        test: 'tests/e2e/ai-media-journey.mjs',
        kind: 'e2e',
        step: 'the author compares them and chooses the warm photo; the edit uses exactly that one'
      },
      { test: 'tests/e2e/assistant.mjs', kind: 'driver', step: 'with the image attached from the composer’s picker' },
      {
        test: 'tests/unit/chat-drafts.test.ts',
        kind: 'unit',
        step: 'attaches an image once per message, up to four, and takes one out again'
      },
      { test: 'tests/unit/chat-attach-documents.test.ts', kind: 'unit', step: 'offers the attach button whatever Assets holds' }
    ],
    gaps: [{ missing: 'Browse in Assets… in the composer’s image menu is never chosen by a test', owner: 'assistant' }]
  },
  {
    id: 'assistant.answer-image',
    area: 'assistant',
    intent: 'Answer the assistant’s question with a photo of my own, from my library or my computer',
    start: 'The AI waits on a question about which photo to use, and the photo is not among those it offered',
    routes: ['item:answersAndFiles:Add an image from your computer…', 'item:answersAndFiles:<data>'],
    outcome:
      'A library photo picked from the answer box’s image menu, or one image dropped, pasted or added from the computer, answers the question; a new one is imported into Assets beside the waiting request, kept when it is stopped, and never attached to the next message; the model gets its asset ID, size and alt suggestion; a question about scope or where forms send, or one already answered, takes no image (issue #1968)',
    scenario: 'Blank starter · scripted model',
    proof: [
      {
        test: 'tests/unit/chat-renders-browser.test.ts',
        kind: 'unit',
        step: 'answers a waiting question with a library image, or with a picture pasted into the answer box (#1968)'
      },
      {
        test: 'tests/unit/chat-drop-documents.test.ts',
        kind: 'unit',
        step: 'opens the chooser for one file, and adds none when more than one was chosen'
      },
      {
        test: 'tests/unit/save-while-asking-run.test.ts',
        kind: 'unit',
        step: 'imports a new photo during an edit request, answers with it, and keeps it when the request is stopped'
      },
      {
        test: 'tests/unit/agent.test.ts',
        kind: 'unit',
        step: 'takes the author’s own library image as the answer, one the question did not offer (#1968)'
      }
    ],
    gaps: [
      {
        missing:
          'Add an image from your computer… is never chosen in the built app by an e2e script; the chooser path is proved only with the review mocked',
        owner: 'assistant'
      }
    ]
  },
  {
    id: 'assistant.web-page',
    area: 'assistant',
    intent: 'Have the assistant read my live website by its address, to rebuild it or draw on it',
    start: 'A public website, named by its address in a chat message or an answer',
    routes: ['chat:Message'],
    outcome:
      'The assistant reads the page named and the same-site links it gives, as untrusted reference material, a part at a time; the chat says Fetching a web page; an address the author did not name, a private or local one, a redirect to either, a file that is no page, and one too large or too slow are refused with a reason; a collaborator’s request never reads one',
    scenario: 'Business starter · fake model adapter · a site served by the test',
    proof: [
      {
        test: 'tests/unit/web-page.test.ts',
        kind: 'unit',
        step: 'reads what the author named and the same-site links it gave, each once, and nothing made up before any lookup'
      },
      { test: 'tests/unit/web-page.test.ts', kind: 'unit', step: 'refuses a redirect to a private address or another scheme' },
      {
        test: 'tests/unit/agent-web-page.test.ts',
        kind: 'unit',
        step: 'gives the model a named page as bounded, untrusted reference material, and says so in the activity feed'
      }
    ]
  },
  {
    id: 'assistant.site-map',
    area: 'assistant',
    intent: 'Have the assistant map the pages of my live website by its address, to plan rebuilding several of them',
    start: 'A public website, named by its address in a chat message or an answer',
    routes: ['chat:Message'],
    outcome:
      'The assistant maps the named site’s pages from its home page navigation, robots.txt and sitemaps (indexes and gzip files included), or its home page links without a sitemap, on that site’s origin alone; sections the request leaves out and pages past its limit are counted, not listed; the result shows sections by size, then pages a part at a time, within the model’s room; the pages it showed can then be read; the chat says Mapping a website; an unnamed, private or local site, and a redirect off the site, are refused; a collaborator’s request never maps one',
    scenario: 'Business starter · fake model adapter · sites served by the test',
    proof: [
      {
        test: 'tests/unit/site-map.test.ts',
        kind: 'unit',
        step: 'reads the sitemaps its robots.txt names, an index and those it lists, with the navigation first, each page once'
      },
      {
        test: 'tests/unit/site-map.test.ts',
        kind: 'unit',
        step: 'maps only a site the author named, never a private one, and asks nothing before deciding'
      },
      {
        test: 'tests/unit/site-map-tool.test.ts',
        kind: 'unit',
        step: 'keeps each result to its room, and reads on through every page kept, each once'
      },
      {
        test: 'tests/unit/agent-web-page.test.ts',
        kind: 'unit',
        step: 'maps a site the author named, without the sections they leave out, and lets the pages it showed be read'
      }
    ]
  },
  {
    id: 'assistant.attach-image-from-computer',
    area: 'assistant',
    intent: 'Attach a photo from this computer to my message without leaving the chat',
    start: 'a photo on this computer and the Attach files menu open',
    routes: ['item:answersAndFiles:Images from your computer…'],
    outcome:
      'The image chooser opens; each picture is imported into Assets as a dropped one is (with the import review) and joins the unsent message, ticked in From Assets; cancelling changes nothing',
    scenario: 'Business starter · fake model adapter',
    proof: [
      {
        test: 'tests/unit/chat-drop-documents.test.ts',
        kind: 'unit',
        step: 'imports pictures picked with the chooser as images and attaches them (#4189)'
      },
      { test: 'tests/unit/chat-drop-documents.test.ts', kind: 'unit', step: 'changes nothing when the chooser is cancelled (#4189)' }
    ]
  },
  {
    id: 'assistant.attachment-privacy',
    area: 'assistant',
    intent: 'Find out what is sent of the files and images I attach before I send them',
    start: 'a provider set up and the Attach files menu open',
    routes: ['item:answersAndFiles:What happens to files and images…'],
    outcome: 'The Chat guide opens at Context, listing what is sent of text files, images, screenshots and library images, one fact a line',
    scenario: 'Business starter, a provider set up',
    proof: [
      {
        test: 'tests/unit/chat-model-menu-browser.test.ts',
        kind: 'unit',
        step: 'answers what happens to files and images from Attach files, in the Chat guide’s Context topic (#6137)'
      },
      {
        test: 'tests/unit/ai-image-privacy.test.ts',
        kind: 'unit',
        step: 'says the same in the Chat guide, where Attach files asks it (#6137)'
      }
    ]
  },
  {
    id: 'assistant.canvas-screenshot',
    area: 'assistant',
    intent: 'Show the assistant exactly the part of the page I mean by taking a screenshot of it',
    start: 'a page on the canvas and the AI column open',
    routes: ['chat:Capture a screenshot of the canvas'],
    outcome:
      'The region selector opens over the window; Escape or the application menu closes it with nothing taken; a dragged region joins the unsent message as a chip that opens larger and can be removed; sent, the model sees the picture with the page, width and region it was taken of (#4538)',
    scenario: 'Business starter · fake model adapter',
    proof: [
      {
        test: 'tests/e2e/ai-screenshots.mjs',
        kind: 'e2e',
        step: 'the shortcut opens the selector, and Escape closes it with nothing taken'
      },
      { test: 'tests/e2e/ai-screenshots.mjs', kind: 'e2e', step: 'the chip opens the screenshot larger' },
      { test: 'tests/e2e/ai-screenshots.mjs', kind: 'e2e', step: 'the camera button takes another, which can be removed' },
      {
        test: 'tests/e2e/ai-screenshots.mjs',
        kind: 'e2e',
        step: 'sent, the model sees the picture with the page, width and region it was taken of'
      }
    ]
  },
  {
    id: 'assistant.canvas-recording',
    area: 'assistant',
    intent: 'Show the assistant how part of the page moves by recording it and picking the frames that matter',
    start: 'a page on the canvas and the AI column open',
    routes: ['item:CanvasRecording:Every * frame'],
    outcome:
      'Record in the region selector records the dragged region for up to ten seconds, with a bar to stop or cancel it; stopped, the Pick frames sheet plays and steps the frames, picks them one at a time, by Shift-click range or evenly up to the free slots, and attaches them as screenshots with when each was taken; discarded, nothing is kept (#4539)',
    scenario: 'Business starter · fake model adapter',
    proof: [
      {
        test: 'tests/e2e/ai-screenshots.mjs',
        kind: 'e2e',
        step: 'Record mode records the region while the page scrolls, and the frames picked are attached and sent'
      },
      {
        test: 'tests/unit/canvas-recording-browser.test.ts',
        kind: 'unit',
        step: 'steps, picks and attaches the frames picked in the sheet'
      }
    ]
  },
  {
    id: 'assistant.comment-pins',
    area: 'assistant',
    intent: 'Pin comments on the elements of the page I mean, then send them to the assistant together',
    start: 'a page on the canvas and the AI column open',
    routes: ['item:CommentPins:<data>', 'item:CommentPins:Delete pin *: *', 'item:CommentPins:Pin *: *'],
    outcome:
      'The toolbar button turns Comment pin mode on; a click drops a numbered pin on the element, takes its crop and opens its editor; a pin can be moved, kept with the project, and deleted when its element has gone; Send hands every pin to the assistant as one message with each crop beside the pin’s facts (#4547)',
    scenario: 'Business starter · fake model adapter',
    proof: [
      { test: 'tests/e2e/comment-pins.mjs', kind: 'e2e', step: 'the toolbar button turns the mode on, with its bar at the canvas’s foot' },
      {
        test: 'tests/e2e/comment-pins.mjs',
        kind: 'e2e',
        step: 'a click on the hero heading drops pin 1 there, takes its crop and opens its editor'
      },
      { test: 'tests/e2e/comment-pins.mjs', kind: 'e2e', step: 'the pins are kept with the project and come back after a restart' },
      {
        test: 'tests/e2e/comment-pins.mjs',
        kind: 'e2e',
        step: 'Send hands the pins to the AI as one message, with the crop beside the pin’s facts'
      }
    ]
  },
  {
    id: 'assistant.page-folder',
    area: 'assistant',
    intent: 'Give the assistant a page folder of Markdown and pictures',
    start: 'A folder of copy and photographs, including a photo already in Assets',
    routes: ['item:answersAndFiles:Page folder…'],
    outcome:
      'The author reviews the pictures before sending. The assistant receives the copy and the picture names with asset IDs. An incomplete folder stays unsent.',
    scenario: 'Blank starter with a scripted model server',
    proof: [
      {
        test: 'tests/e2e/ai-images.mjs',
        kind: 'e2e',
        step: 'attach a page folder through Chat with Markdown and a picture matching an existing asset'
      },
      {
        test: 'tests/e2e/ai-images.mjs',
        kind: 'e2e',
        step: 'a larger gallery is listed in the message, including pictures sharing an asset'
      },
      {
        test: 'tests/e2e/ai-images.mjs',
        kind: 'e2e',
        step: 'the batch driver completes the normal photo review and refuses an incomplete folder before sending'
      }
    ]
  },
  {
    id: 'assistant.text-files',
    area: 'assistant',
    intent: 'Give the assistant my own copy from a Markdown, text, CSV, TSV or JSON file to build pages from',
    start: 'terms.md and a pricing CSV on this computer',
    routes: ['item:answersAndFiles:Text files…'],
    outcome:
      'Each file joins the unsent message as a removable chip and stays with it as it moves, is sent and is tried again; binary, invalid, oversized and extra files are refused by name; the model gets each file whole or its start, reads the rest with read_attached_file, and nothing goes into Assets or an export',
    scenario: 'Business starter · fake model adapter',
    proof: [
      { test: 'tests/unit/chat-text-files.test.ts', kind: 'unit', step: 'a chosen file read by main' },
      { test: 'tests/unit/chat-text-files.test.ts', kind: 'unit', step: 'attaching text files to the composer' },
      { test: 'tests/unit/chat-text-files.test.ts', kind: 'unit', step: 'text files with the unsent message' },
      { test: 'tests/unit/chat-attach-documents.test.ts', kind: 'unit', step: 'shows an attached text file by name, kind and size' },
      { test: 'tests/unit/agent-attached-files.test.ts', kind: 'unit', step: 'gives the model a short file whole and a long one in part' },
      { test: 'tests/unit/agent-attached-files.test.ts', kind: 'unit', step: 'refuses a request whose files are malformed' }
    ],
    gaps: [{ missing: 'No e2e script answers the Text files… chooser or drops a text file on the composer', owner: 'assistant' }]
  },
  {
    id: 'assistant.code-selection',
    area: 'assistant',
    intent: 'Ask the assistant about the lines of code I have selected, with their file and line numbers',
    start: 'A component’s source, a site code file or an endpoint open in the code editor, with lines selected',
    routes: [
      'status:Code editor › Add to chat',
      'item:CodeEditor:Add to chat',
      'item:CodeEditor:Cut',
      'item:CodeEditor:Copy',
      'item:CodeEditor:Paste',
      'item:CodeEditor:Select all'
    ],
    outcome:
      'A file chip and a code chip go into the unsent message at its caret, everything already written kept and nothing sent, and the message box takes focus (from a dialog, once it has closed); nothing selected, or a selection longer than a chip carries, is refused whole with a toast; a sent code chip previews its path, lines and code; Cmd/Ctrl+J in an editor with no chat goes on to the app; the model is told the file, the lines and the exact code',
    scenario: 'Business starter · fake preload bridge and fake model adapter',
    proof: [
      {
        test: 'tests/unit/chat-code-handoff-browser.test.ts',
        kind: 'unit',
        step: 'adds the selected lines from the strip at the message’s caret, keeping what is written, and focuses the message'
      },
      {
        test: 'tests/unit/chat-code-handoff-browser.test.ts',
        kind: 'unit',
        step: 'adds from the editor’s context menu and from Cmd+J, and one Undo in the message takes the chips out'
      },
      {
        test: 'tests/unit/chat-code-handoff-browser.test.ts',
        kind: 'unit',
        step: 'refuses nothing selected, and code past what a message carries, with a toast and the message as it was'
      },
      {
        test: 'tests/unit/chat-code-handoff-browser.test.ts',
        kind: 'unit',
        step: 'shows a sent message’s code chip by its file and lines, and previews the code it sent'
      },
      {
        test: 'tests/unit/chat-code-handoff-browser.test.ts',
        kind: 'unit',
        step: 'from a dialog, writes the code in at once and focuses the message only once the dialog has closed'
      },
      {
        test: 'tests/unit/chat-code-handoff-browser.test.ts',
        kind: 'unit',
        step: 'leaves Cmd+J to the app in an editor with no chat to add to'
      },
      {
        test: 'tests/unit/chat-mentions-agent.test.ts',
        kind: 'unit',
        step: 'gives the model the file, the lines and their exact code, and how to read them'
      }
    ],
    gaps: [
      {
        missing:
          'No e2e script adds code from the real code workspace or component source dialog (their unsaved-changes prompt included), or uses the context menu’s Cut, Copy and Paste',
        owner: 'assistant'
      }
    ]
  },
  {
    id: 'assistant.design-branch-status',
    area: 'assistant',
    intent:
      'See that the canvas shows a forked conversation’s design, with the chat closed, and go back to the main design, its conversation or Design Variations',
    start: 'A conversation forked from another, its design on the canvas',
    routes: [
      'item:CanvasBranchStatus:Switch to *',
      'item:CanvasBranchStatus:Open * in chat',
      'item:CanvasBranchStatus:Read * in chat',
      'item:CanvasBranchStatus:Design Variations'
    ],
    outcome:
      'The status bar names the branch whose design is on the canvas, whatever the chat shows or whether it is open; its menu switches to the main design (or the nearest conversation the branch came from that is still there), opens the branch in the chat, or opens Design Variations, and Publish changes, the Publish dialog and Export name the branch before anything goes out (#5406)',
    scenario: 'Business starter · none',
    proof: [
      {
        test: 'tests/unit/status-bar-tooltips-browser.test.ts',
        kind: 'unit',
        step: 'names the design branch on the canvas with the chat closed, with a way back to the main design (#5406)'
      },
      { test: 'tests/unit/canvas-branch.test.ts', kind: 'unit' },
      { test: 'tests/unit/publish-changes.test.ts', kind: 'unit' }
    ],
    gaps: [
      {
        missing:
          'No e2e script forks a conversation, closes the chat and uses the status bar’s branch menu, or publishes with a branch on the canvas',
        owner: 'assistant'
      }
    ]
  },
  {
    id: 'assistant.design-variations',
    area: 'assistant',
    intent:
      'Compare the designs of a conversation’s branches side by side, carry on with one of them, take a branch’s whole design or the styles, sections and pages I pick of it onto the canvas, or combine them',
    start: 'A conversation with branches forked from it, each with a design of its own',
    routes: [
      'chat:Design Variations',
      'chat:Message',
      'item:DesignVariations:<data>',
      'item:DesignVariations:Apply whole design…',
      'item:DesignVariations:Choose changes…',
      'item:DesignVariations:Open in chat',
      'item:DesignVariations:Hand off to parent',
      'item:DesignVariations:Hand off to new chat',
      'item:DesignVariations:Hide from the stage',
      'item:DesignVariations:Rename…',
      'item:DesignVariations:Delete…',
      'item:DesignVariations:Promote to “*”…',
      'item:DesignVariations:Carry on in this branch…',
      'dialog:Choose changes › Apply changes'
    ],
    outcome:
      'Design Variations opens between the sidebars with the chat beside it, one live artboard per branch (the one on the canvas ringed), at the width chosen and scrolled together; a follow-up sent from a branch’s artboard updates that artboard alone; a branch’s whole design, or the style groups, sections and pages ticked of it, apply to the canvas as one Undo step with the components and media they need (named before they are applied), leaving the branches they came from as they were; Combine variations names the branches on the stage in the open conversation’s message box, each once after what was written, and a forked artboard’s Hand off to parent opens the conversation it came from (a new one when that was deleted) with the branch named there (#5178); each branch’s card hides it from the stage while more than two show, and renames or deletes its branch (asked first, as the conversation manager asks) without leaving the stage (#5408); a forked branch’s card promotes it to the conversation its family started from, asked first naming that conversation: it opens in the chat with the branch’s whole design applied as one Undo step, the other variations archived when ticked, and the stage closes; with that conversation deleted, the card carries on in the branch instead (#5435); a trackpad’s pinch or Ctrl/Cmd+wheel, over the stage or over a page, zooms the stage smoothly, and the Baseline names every branch shown that was forked at its point (#5408); a request naming branches can read their exact saved design and opens the edit tools their changes need; Escape goes back to the single canvas',
    scenario: 'Business starter · scripted model server',
    proof: [
      {
        test: 'tests/e2e/design-variations.mjs',
        kind: 'e2e',
        step: '/compare opens the branches side by side, between the sidebars, the chat beside them'
      },
      { test: 'tests/e2e/design-variations.mjs', kind: 'e2e', step: 'every artboard laid out at the width chosen, and scrolled together' },
      {
        test: 'tests/e2e/design-variations.mjs',
        kind: 'e2e',
        step: 'a follow-up sent from a branch’s artboard updates that artboard live'
      },
      { test: 'tests/e2e/design-variations.mjs', kind: 'e2e', step: 'Escape goes back to the single canvas' },
      {
        test: 'tests/e2e/design-variations.mjs',
        kind: 'e2e',
        step: 'a branch’s whole design applies to the canvas, and one Undo takes it back'
      },
      {
        test: 'tests/e2e/design-variations.mjs',
        kind: 'e2e',
        step: 'colors picked from one branch and a section with its image from another apply as one step each, both branches kept'
      },
      {
        test: 'tests/e2e/design-variations.mjs',
        kind: 'e2e',
        step: 'a pinch over an artboard’s page zooms the stage, and a card renames its branch and hides it from the stage'
      },
      {
        test: 'tests/e2e/design-variations.mjs',
        kind: 'e2e',
        step: 'a branch promoted to the conversation its family started from, the other archived, and Undo taking it back'
      },
      { test: 'tests/unit/design-variations-browser.test.ts', kind: 'unit' },
      {
        test: 'tests/unit/design-variations-browser.test.ts',
        kind: 'unit',
        step: 'names the branches on the stage in the open conversation’s message box, each once, after what was written (#5178)'
      },
      {
        test: 'tests/unit/design-variations-browser.test.ts',
        kind: 'unit',
        step: 'promotes the branch on the canvas to the conversation its family started from, archiving the others once asked (#5435)'
      },
      {
        test: 'tests/unit/design-variations-browser.test.ts',
        kind: 'unit',
        step: 'carries on in a branch once the first conversation is deleted, naming it rather than a conversation that is gone (#5435)'
      },
      {
        test: 'tests/unit/design-variations-browser.test.ts',
        kind: 'unit',
        step: 'starts a new conversation for the handoff when the parent was deleted meanwhile (#5178)'
      },
      {
        test: 'tests/unit/design-variations-browser.test.ts',
        kind: 'unit',
        step: 'hides a card from its own menu, making room for another branch, never below two (#5408)'
      },
      {
        test: 'tests/unit/design-variations-browser.test.ts',
        kind: 'unit',
        step: 'renames a branch from its card, keeping its page and the chat’s title in step (#5408)'
      },
      {
        test: 'tests/unit/design-variations-browser.test.ts',
        kind: 'unit',
        step: 'keeps a narrow card’s actions on its card, folding Open in chat and Hand off into its More menu (#5408)'
      },
      {
        test: 'tests/unit/design-variations-browser.test.ts',
        kind: 'unit',
        step: 'deletes a branch from its card once confirmed, as the conversation manager does (#5408)'
      },
      {
        test: 'tests/unit/design-variations-browser.test.ts',
        kind: 'unit',
        step: 'zooms the stage by a pinch or Ctrl/Cmd+wheel, over its own surface or over a page, as its zoom bar does (#5408)'
      },
      { test: 'tests/unit/board-zoom-bridge-browser.test.ts', kind: 'unit' },
      { test: 'tests/unit/board-zoom.test.ts', kind: 'unit' },
      { test: 'tests/unit/branch-handoff.test.ts', kind: 'unit' },
      {
        test: 'tests/unit/chat-mentions-agent.test.ts',
        kind: 'unit',
        step: 'reads the branch’s own saved values, not the open site’s, and pages a long read'
      },
      {
        test: 'tests/unit/chat-mentions-agent.test.ts',
        kind: 'unit',
        step: 'is never offered, nor its schema sent, to a request that names no other conversation'
      },
      {
        test: 'tests/unit/chat-mentions-agent.test.ts',
        kind: 'unit',
        step: 'opens the section tools for a branch that changed a section, whatever the words, a small model’s run too'
      },
      { test: 'tests/unit/agent-routing.test.ts', kind: 'unit' },
      { test: 'tests/unit/design-variations.test.ts', kind: 'unit' },
      { test: 'tests/unit/variation-adopt.test.ts', kind: 'unit' },
      { test: 'tests/unit/adopt-variation.test.ts', kind: 'unit' },
      { test: 'tests/unit/session-adopt.test.ts', kind: 'unit' },
      { test: 'tests/unit/branch-preview-loader.test.ts', kind: 'unit' },
      { test: 'tests/unit/sync-scroll-bridge-browser.test.ts', kind: 'unit' }
    ]
  },
  {
    id: 'assistant.branches',
    area: 'assistant',
    intent: 'Branch a conversation from its latest reply or an earlier one, and move between its branches',
    start: 'A conversation with several settled replies, forked before, one of its early turns aged out of History',
    routes: [
      'chat:Conversations and branches',
      'chat:New branch',
      'chat:Branch from here',
      'chat:Rename conversation',
      'chat:Hand off to parent',
      'chat:Hand off to new chat',
      'chat:Open original chat',
      'chat:Compare designs',
      'chat:Message',
      'chat:Find, rename or delete…'
    ],
    outcome:
      'The conversation title opens the branch tree. New branch and /branch start from the latest design, including manual edits. Branch on an earlier reply starts from that point. Each copy shows where it starts and links back to its parent. Hand off adds a mention to the parent’s draft, or to a fresh chat after the parent is deleted.',
    scenario: 'Business starter with a scripted model',
    proof: [
      {
        test: 'tests/e2e/design-variations.mjs',
        kind: 'e2e',
        step: 'a design made in a first conversation, and two branches forked from it'
      },
      { test: 'tests/e2e/conversations.mjs', kind: 'e2e', step: 'deleting a parent keeps its branch and hands off to a new unsent chat' },
      {
        test: 'tests/unit/chat-renders-browser.test.ts',
        kind: 'unit',
        step: 'runs a named /branch from the keyboard without sending a prompt'
      },
      {
        test: 'tests/unit/chat-renders-browser.test.ts',
        kind: 'unit',
        step: 'forks from `/fork` with a name, from the latest reply, opens the fork and never asks the AI'
      },
      {
        test: 'tests/unit/chat-renders-browser.test.ts',
        kind: 'unit',
        step: 'offers Branch from here on every settled reply, and says why on one whose design is no longer kept'
      },
      {
        test: 'tests/unit/chat-renders-browser.test.ts',
        kind: 'unit',
        step: 'opens every conversation as a tree from the title, worked from the keys, without taking the transcript’s height'
      },
      { test: 'tests/unit/chat-renders-browser.test.ts', kind: 'unit', step: 'renames the conversation in place from the head' },
      {
        test: 'tests/unit/chat-renders-browser.test.ts',
        kind: 'unit',
        step: 'says a fork’s parent was deleted once the list no longer has it'
      },
      {
        test: 'tests/unit/conversations-organize-browser.test.ts',
        kind: 'unit',
        step: 'names where each branch came from, and says a parent’s branches stay before it is deleted (#5173)'
      },
      { test: 'tests/unit/branch-tree.test.ts', kind: 'unit' },
      {
        test: 'tests/unit/conversations.test.ts',
        kind: 'unit',
        step: 'says which replies can be forked with their design, and refuses one that can’t when asked for it, making nothing (#5173)'
      },
      {
        test: 'tests/unit/session-branches.test.ts',
        kind: 'unit',
        step: 'forks a conversation read beside another’s request from its own design, never the one on the site (#5173)'
      }
    ]
  },
  {
    id: 'assistant.try-variations',
    area: 'assistant',
    intent: 'Try one design request as two or three variations side by side, while I go on editing the site',
    start: 'A page, an element of it or the whole site chosen in the chat, with a request typed',
    routes: [
      'chat:Compare these variations',
      'chat:Cancel variations',
      'chat:Keep in Ask',
      'chat:Use for edit',
      'panel:Inspector › Try variations',
      'item:ComposerFoot:Try 2 variations',
      'item:ComposerFoot:Try 3 variations',
      'item:ComposerFoot:Send as one request instead',
      'item:context-menu:Try variations…'
    ],
    outcome:
      'The composer shows how many requests will be sent. An unsent Ask question needs a choice first. Each variation has its own conversation, design and preview. Hosted requests run together and local requests run one at a time. The site stays editable. Each kept variation moves only its own branch. A stopped one leaves nothing behind. The reply reopens that set of variations.',
    scenario: 'Business starter · scripted model',
    proof: [
      {
        test: 'tests/e2e/design-variations.mjs',
        kind: 'e2e',
        step: 'reopen the two variations of an earlier request, even after trying another pair'
      },
      {
        test: 'tests/e2e/chat-drafts.mjs',
        kind: 'e2e',
        step: 'Try variations in the Inspector cannot send a question as two edits without a choice'
      },
      {
        test: 'tests/e2e/chat-drafts.mjs',
        kind: 'e2e',
        step: 'Try variations from the canvas names the two requests and uses the chosen heading'
      },
      { test: 'tests/unit/agent-variations.test.ts', kind: 'unit' },
      { test: 'tests/unit/isolated-draft.test.ts', kind: 'unit' },
      { test: 'tests/unit/ai-run-scheduler.test.ts', kind: 'unit' }
    ],
    gaps: [
      {
        missing: 'No e2e script watches the variations run beside an edit made by hand on the canvas',
        owner: 'assistant'
      }
    ]
  },
  {
    id: 'assistant.design-directions',
    area: 'assistant',
    intent: 'Ask for a few distinct design directions, then try one of them, or all of them side by side',
    start: 'A conversation in the chat, asking for visual directions, design ideas or different looks for the site',
    routes: ['chat:Try this direction', 'chat:Open variation', 'chat:Compare all directions'],
    outcome:
      'The reply keeps its proposed directions through a reload and a fork. Each new direction uses one request on a separate copy of the whole site. The cards show how many requests a comparison will start. Existing variations open without another request, even when Content mode prevents trying a new design.',
    scenario: 'Business starter · scripted model',
    proof: [
      { test: 'tests/unit/design-directions.test.ts', kind: 'unit' },
      {
        test: 'tests/unit/agent-variations.test.ts',
        kind: 'unit',
        step: 'compares all: the branches missing are made from one design, beside the one made before'
      },
      { test: 'tests/unit/chat-directions-browser.test.ts', kind: 'unit' },
      { test: 'tests/e2e/design/branching-studio.mjs', kind: 'design' }
    ],
    gaps: [
      {
        missing:
          'The design capture seeds the cards, then tries one, compares all three and reopens the comparison. Only unit tests ask a model adapter to propose the cards.',
        owner: 'assistant'
      }
    ]
  },
  {
    id: 'assistant.conversations',
    area: 'assistant',
    intent: 'Find, rename or delete a conversation, and come back to a message I had not sent',
    start: 'A project with several conversations and unsent text',
    routes: [
      'chat:Conversations and branches',
      'chat:New conversation',
      'chat:Edit unsent draft',
      'chat:Restore original target',
      'chat:Use current target',
      'chat:Use current design',
      'chat:Find, rename or delete…',
      'chat:More actions',
      'item:ConversationSwitcher:Clear history…',
      'chat:Message',
      'chat:Not sent yet › draft',
      'chat:Continue'
    ],
    outcome:
      'A continued conversation moves to the top; it is renamed and found by a phrase from a later request; one is deleted after a cancelled attempt, its draft with it; each conversation keeps its own draft across switches, projects and a restart; an unfinished request offers Continue; after a reopen the kept threads and the site edit are there',
    scenario: 'Blank starter · scripted model server',
    proof: [
      {
        test: 'tests/unit/chat-renders-browser.test.ts',
        kind: 'unit',
        step: 'can inspect a draft and start another chat when the old model is unavailable'
      },
      { test: 'tests/unit/chat-renders-browser.test.ts', kind: 'unit', step: 'reveals a nested branch with a paused queue' },
      { test: 'tests/unit/chat-renders-browser.test.ts', kind: 'unit', step: 'starts a new chat with /new' },
      {
        test: 'tests/e2e/design-variations.mjs',
        kind: 'e2e',
        step: 'a draft over one branch waits for a choice on the same page of another design'
      },
      {
        test: 'tests/e2e/chat-drafts.mjs',
        kind: 'e2e',
        step: 'a heading draft cannot be sent to a shared header selected in another chat'
      },
      { test: 'tests/e2e/conversations.mjs', kind: 'e2e', step: 'the keeper reopened from the manager and continued: it moves to the top' },
      { test: 'tests/e2e/conversations.mjs', kind: 'e2e', step: 'found by a distinctive phrase from a later request' },
      { test: 'tests/e2e/conversations.mjs', kind: 'e2e', step: 'deleting it: cancelled once, then confirmed' },
      {
        test: 'tests/e2e/conversations.mjs',
        kind: 'e2e',
        step: 'the project closed and opened again: the kept threads, their messages and the site edit are there'
      },
      { test: 'tests/e2e/assistant.mjs', kind: 'driver', step: 'thread A reopened from the history: its own turns, and none of B’s' },
      { test: 'tests/unit/conversations.test.ts', kind: 'unit' },
      // Pins, archive, sections, filters, moves and Ctrl+Tab (#4546).
      { test: 'tests/unit/conversation-organization.test.ts', kind: 'unit' },
      { test: 'tests/unit/conversations-organize-browser.test.ts', kind: 'unit' },
      // The switcher lists them as organized, offers unsent drafts back, and clears every one (#5430).
      {
        test: 'tests/unit/chat-renders-browser.test.ts',
        kind: 'unit',
        step: 'lists them as the author organized them, in the order Ctrl+Tab steps through, archived ones left out'
      },
      {
        test: 'tests/unit/chat-renders-browser.test.ts',
        kind: 'unit',
        step: 'offers a message left unsent in a new conversation back, with what is attached to it'
      },
      {
        test: 'tests/unit/chat-renders-browser.test.ts',
        kind: 'unit',
        step: 'copies this conversation and clears every one from More actions, each under what it acts on'
      },
      {
        test: 'tests/unit/chat-drafts.test.ts',
        kind: 'unit',
        step: 'clearing history right after a request finishes does not bring its transcript back'
      },
      { test: 'tests/e2e/chat-drafts.mjs', kind: 'e2e', step: 'returning to a thread restores its own draft, across earlier threads' },
      { test: 'tests/e2e/chat-drafts.mjs', kind: 'e2e', step: 'a draft left in a new conversation can be picked up again' },
      { test: 'tests/e2e/chat-drafts.mjs', kind: 'e2e', step: 'a draft in a new conversation survives a restart' },
      { test: 'tests/e2e/ai-media-journey.mjs', kind: 'e2e', step: 'a new Kloof thread is left with an unsent draft and the blue photo' },
      {
        test: 'tests/e2e/ai-media-journey.mjs',
        kind: 'e2e',
        step: 'Kloof again: its draft and photo are back, and the first conversation shows the question, the answer and the edit'
      },
      { test: 'tests/e2e/chat-drafts.mjs', kind: 'e2e', step: 'an unfinished request offers Continue' },
      {
        test: 'tests/unit/chat-drafts.test.ts',
        kind: 'unit',
        step: 'keeps a message that has only images as a draft: listed, restored and moved with its conversation'
      }
    ],
    gaps: [{ missing: 'Clear history… is never chosen by an e2e script', owner: 'assistant' }]
  },
  {
    id: 'assistant.transcript',
    area: 'assistant',
    intent: 'Find words in a long AI conversation, and copy the whole conversation to paste elsewhere',
    start: 'An AI conversation with several turns, some with folded steps or an undone report',
    routes: [
      'chat:Find in this conversation',
      'chat:Conversations and branches',
      'chat:More actions',
      'item:ConversationSwitcher:Copy chat as Markdown'
    ],
    outcome:
      'Cmd/Ctrl+F in the AI column opens a find bar that counts the matches, steps between them with Enter and Shift+Enter, opens folded turns holding one, brings it into view, and closes on Escape; the copy is the requests and replies in order as Markdown, attachments by name, steps left out, cut short with a notice past its cap; typing `/` lists available local commands including `/find` and `/export` for a conversation with replies',
    scenario: 'Blank starter · none',
    proof: [
      {
        test: 'tests/unit/chat-renders-browser.test.ts',
        kind: 'unit',
        step: 'runs `/find` and `/export` in the editor, from the menu, Enter or Run, and never asks the AI (#4542)'
      },
      {
        test: 'tests/unit/chat-renders-browser.test.ts',
        kind: 'unit',
        step: 'opens a menu of commands on `/`, worked from the keys while the cursor stays in the message (#4542)'
      },
      {
        test: 'tests/unit/chat-transcript-find-browser.test.ts',
        kind: 'unit',
        step: 'opens with Cmd+F from the composer, counts the matches, steps between them, and closes with Escape'
      },
      {
        test: 'tests/unit/chat-transcript-find-browser.test.ts',
        kind: 'unit',
        step: 'opens the steps of a turn that hold a match, and folds them again once Find closes'
      },
      {
        test: 'tests/unit/chat-transcript-find-browser.test.ts',
        kind: 'unit',
        step: 'copies the conversation as Markdown from the conversation switcher’s More actions'
      },
      {
        test: 'tests/unit/chat-transcript-markdown.test.ts',
        kind: 'unit',
        step: 'stops within the cap with a notice, keeping whole sections and never half a character'
      }
    ],
    gaps: [{ missing: 'No e2e script finds in a conversation or copies it in the built app', owner: 'assistant' }]
  },
  {
    id: 'assistant.failure',
    area: 'assistant',
    intent: 'Try again when the AI provider failed',
    start: 'A request that the provider refuses or cannot answer',
    routes: ['chat:Edit and try again', 'chat:Resend now'],
    outcome: 'The failed turn says what happened. Edit and try again opens the request for review. Resend now retries it immediately.',
    scenario: 'business-v1 · scripted; Business starter · scripted model server',
    proof: [
      {
        test: 'tests/e2e/assistant.mjs',
        kind: 'driver',
        step: 'a provider failure shows on its turn; Edit and try again sends the request again as a new run'
      },
      {
        test: 'tests/e2e/local.mjs',
        kind: 'e2e',
        step: 'no server: Chat says so instead of offering starters, and a request fails saying nothing changed'
      },
      { test: 'tests/e2e/local.mjs', kind: 'e2e', step: 'once the model answers, Resend now lands the same request' },
      { test: 'tests/unit/adapters.test.ts', kind: 'unit' }
    ]
  },
  {
    id: 'assistant.local',
    area: 'assistant',
    intent: 'Use an AI model running on my own computer',
    start: 'Business site, Settings › AI assistant',
    routes: ['toolbar:Settings', 'dialog:Settings › AI assistant › Local model', 'dialog:Settings › Test connection', 'chat:Model'],
    outcome:
      'A preset is picked, the server’s models discovered and one chosen, the connection tested; a cloud key in the Local field is refused and never sent; each turn names its model; switching servers or models moves the requests, and a message goes only to the model the composer named',
    scenario: 'Business starter · scripted model server',
    proof: [
      { test: 'tests/e2e/local.mjs', kind: 'e2e', step: 'the server models are discovered and the second is chosen' },
      { test: 'tests/e2e/local.mjs', kind: 'e2e', step: 'a cloud key pasted into the Local key field is refused, and never sent' },
      {
        test: 'tests/e2e/local.mjs',
        kind: 'e2e',
        step: 'a message goes only to the model the composer named when the server changes its first model'
      },
      { test: 'tests/e2e/local.mjs', kind: 'e2e', step: 'a second server: the model menu and the requests follow it' },
      { test: 'tests/unit/local-adapter.test.ts', kind: 'unit' },
      { test: 'tests/unit/local-model-per-server.test.ts', kind: 'unit' },
      { test: 'tests/unit/local-settings.test.ts', kind: 'unit' }
    ]
  },
  {
    id: 'assistant.chat-model',
    area: 'assistant',
    intent: 'Try another model in one chat, and make it the default if I like it',
    start: 'A project open, two providers set up',
    routes: [
      'chat:Model',
      'item:useModelMenu:<data>',
      'item:useModelMenu:Make * the default',
      'item:useModelMenu:Make Automatic the default',
      'dialog:App settings › AI assistant › Default model'
    ],
    outcome:
      'A pick in the chat’s model menu sends that chat’s messages to it and leaves the default and every other chat alone; Make default saves it (or Automatic routing) as the model new chats start with',
    scenario: 'Blank starter · fake bridge',
    proof: [
      {
        test: 'tests/unit/chat-model-menu-browser.test.ts',
        kind: 'unit',
        step: 'switches this chat’s model from the menu in two clicks, leaving the default model alone (#3393)'
      },
      {
        test: 'tests/unit/chat-model-menu-browser.test.ts',
        kind: 'unit',
        step: 'routes this chat automatically from the menu, sending no one model, and makes that the default (#3866)'
      },
      {
        test: 'tests/unit/chat-model-menu-browser.test.ts',
        kind: 'unit',
        step: 'makes this chat’s model the default, and goes by what main holds when that could not be saved'
      },
      {
        test: 'tests/unit/settings-provider-activation-browser.test.ts',
        kind: 'unit',
        step: 'leaves a default that is set up alone, and changes it only from the Default model menu'
      }
    ]
  },
  {
    id: 'assistant.startup-finder',
    area: 'assistant',
    intent: 'Describe the site I want before there is a project, and have AI suggest designs to start from',
    start: 'Welcome, no project open, AI features on',
    routes: [
      'welcome:Ask AI',
      'welcome:Ask AI › Hide the AI panel',
      'welcome:Or describe your site, and AI suggests a design to start from',
      'item:StartupFinder:<data>',
      'item:StartupFinder:Default model and providers…'
    ],
    outcome:
      'The finder is a column beside Home and Themes from the start (hidden to a strip when asked, remembered; an overlay in a narrow window), and the conversation streams its answer there. A recommended design can be previewed in its suggested style and used to create a project with the suggested name. The finder’s model choice leaves Settings alone. With no model set up it offers setup, and the finder is hidden when AI features are off.',
    scenario: 'Welcome · scripted model server and fake bridge',
    proof: [
      { test: 'tests/e2e/startup-recommendations.mjs', kind: 'e2e', step: 'the assistant recommends a design, shown as a card' },
      {
        test: 'tests/e2e/startup-recommendations.mjs',
        kind: 'e2e',
        step: 'Preview opens it in place beside Home in its style, and Start with Studio there names the site as suggested'
      },
      {
        test: 'tests/e2e/startup-recommendations.mjs',
        kind: 'e2e',
        step: 'the card’s Start with Studio names the site, and Create opens the project in the editor'
      },
      {
        test: 'tests/unit/welcome-startup-chat-browser.test.ts',
        kind: 'unit',
        step: 'takes the site from the first-run hero while the on-device model is ready and the finder hidden, and streams the answer with its steps; Stop and Clear conversation'
      },
      {
        test: 'tests/unit/welcome-startup-chat-browser.test.ts',
        kind: 'unit',
        step: 'shows beside the recent projects as a column, hidden to a strip that is remembered, and a model chosen in it goes with the next message, never to Settings'
      },
      {
        test: 'tests/unit/welcome-startup-chat-browser.test.ts',
        kind: 'unit',
        step: 'leaves a first run’s focus as it was with no model set up, and the finder beside it shows the ways to set one up'
      },
      {
        test: 'tests/unit/welcome-startup-chat-browser.test.ts',
        kind: 'unit',
        step: 'offers no way in while AI features are off, goes when they are turned off, and comes back as it was left'
      },
      {
        test: 'tests/unit/welcome-startup-chat-browser.test.ts',
        kind: 'unit',
        step: 'asks before messages answered on this computer go to a model elsewhere, and sends there once agreed'
      }
    ]
  },
  {
    id: 'assistant.component',
    area: 'assistant',
    intent: 'Ask the assistant to change a component’s design everywhere',
    start: 'Business site, the hero edited everywhere, Developer mode off',
    routes: ['item:Inspector:Edit everywhere…', 'chat:Message'],
    outcome:
      'The composer is about the component, not the page behind it; asking for an editable tagline adds a property and binds a new element to it, and nothing on the page changes; finishing takes the composer back to the page',
    scenario: 'Business starter · scripted model server',
    proof: [
      { test: 'tests/e2e/ai-edit-everywhere.mjs', kind: 'e2e', step: 'the composer is about the component, not the page behind it' },
      {
        test: 'tests/e2e/ai-edit-everywhere.mjs',
        kind: 'e2e',
        step: 'asking for an editable tagline adds a property and binds a new element to it, and nothing else'
      },
      {
        test: 'tests/unit/agent.test.ts',
        kind: 'unit',
        step: 'adds an editable element to the whole component from its overview, and nothing outside it'
      }
    ]
  },
  {
    id: 'assistant.write-page',
    area: 'assistant',
    intent: 'Have the assistant write an empty page for me',
    start: 'A new Blank page, or a page with only its introduction',
    routes: [
      'canvas:Write with AI',
      'chat:Connect to send',
      'item:useModelMenu:Set up free SiteOrigin AI',
      'item:useModelMenu:Use your own key or local model'
    ],
    outcome:
      'Write with AI opens the AI panel about that page with the message box focused, before a provider is connected too; Connect to send… then offers the free tier, confirmed in the chat, or your own provider in Settings, keeps the draft, and sends nothing until Send',
    scenario: 'Blank starter · none',
    proof: [
      {
        test: 'tests/e2e/page-starters.mjs',
        kind: 'e2e',
        step: 'with no AI provider, Write with AI still opens a message box for the page’s copy'
      },
      {
        test: 'tests/e2e/page-starters.mjs',
        kind: 'e2e',
        step: 'with a provider connected, Write with AI focuses the message box about the empty page'
      },
      { test: 'tests/unit/write-with-ai.test.ts', kind: 'unit' },
      {
        test: 'tests/unit/chat-model-menu-browser.test.ts',
        kind: 'unit',
        step: 'returns to the confirm step already open, and puts it away with the conversation'
      },
      {
        test: 'tests/unit/chat-model-menu-browser.test.ts',
        kind: 'unit',
        step: 'opens Settings at once where the free tier isn’t offered, or there is another model to choose'
      },
      {
        test: 'tests/unit/chat-model-menu-browser.test.ts',
        kind: 'unit',
        step: 'offers the setup’s two choices, and keeps the draft through them'
      }
    ]
  },
  {
    id: 'assistant.fix',
    area: 'assistant',
    intent: 'Have the assistant fix problems the checks found',
    start: 'A page with readability defects, or SEO findings in Project health or the Export dialog',
    routes: ['dialog:Project health › Fix with AI', 'dialog:Export › Fix with AI', 'chat:Message'],
    outcome:
      'The layout inspection the assistant runs reports each defect on the element to change, an operation given that reference fixes it, and the page then reports nothing; a finding or warning the AI can fix becomes a request about that element, page, entry or the whole site, and none is offered for what it cannot reach',
    scenario: 'Blank starter · none; unit fixtures',
    proof: [
      {
        test: 'tests/unit/seo-handoff.test.ts',
        kind: 'unit',
        step: 'offers none for what the AI can’t fix, what it can’t reach, or what has gone'
      },
      { test: 'tests/e2e/inspect-layout.mjs', kind: 'e2e', step: 'each defect is reported on the element to change' },
      { test: 'tests/e2e/inspect-layout.mjs', kind: 'e2e', step: 'fixed through the references it gave, the page reports nothing again' },
      { test: 'tests/unit/inspect-layout-browser.test.ts', kind: 'unit' }
    ],
    gaps: [{ missing: 'No e2e script presses Fix with AI in Project health or the Export dialog', owner: 'assistant' }]
  },
  {
    id: 'assistant.live',
    area: 'assistant',
    intent: 'Make changes with a real AI provider',
    start: 'Business site with a real OpenAI key',
    routes: ['chat:Message'],
    outcome:
      'A targeted edit changes only the element selected when it was sent; a multi-step request adds a page and updates shared navigation; a configured provider’s requests are capped and time-bounded by the app',
    scenario: 'Business starter · live provider',
    proof: [
      { test: 'tests/e2e/ai.mjs', kind: 'e2e', step: 'A01: a targeted edit changes only the element selected when it was sent' },
      { test: 'tests/e2e/ai.mjs', kind: 'e2e', step: 'A02: a multi-step request adds a page and updates shared navigation' },
      { test: 'tests/e2e/assistant.mjs', kind: 'driver', step: 'a configured provider, by explicit opt-in' }
    ],
    gaps: [
      {
        missing: 'ai.mjs costs money and runs only when asked, so routine runs prove the assistant against scripted models only',
        owner: 'assistant',
        issue: 130
      }
    ]
  },
  // ---- posts ----
  {
    id: 'posts.write',
    area: 'posts',
    intent: 'Write a blog post with pictures and a featured image',
    start: 'Business site with a photo in the library',
    routes: [
      'tab:posts',
      'panel:Posts › New post',
      'panel:Posts › writer',
      'item:PostWriter:<data>',
      'panel:Posts › Featured image',
      'item:Posts:Open *',
      'item:Posts:Open (already open)',
      'item:Posts:Duplicate as draft',
      'item:Posts:Delete *…',
      'panel:Posts › Close Content'
    ],
    outcome:
      'A new post creates the blog and opens the centred writer; headings, lists, a page link and a library picture with its caption are saved; nothing typed is lost on switching panels; Undo and Redo are the project’s; the featured image is chosen, imported and removed in the visual picker, each an undo step; Close, at the top of the Content workspace, gives the page back, and what was typed is saved',
    scenario: 'Business starter · none',
    proof: [
      { test: 'tests/e2e/posts.mjs', kind: 'e2e', step: 'Close on the Content workspace gives the page back (#4932)' },
      { test: 'tests/e2e/posts.mjs', kind: 'e2e', step: 'words typed just before Close are saved (#4932)' },
      { test: 'tests/unit/content-close-browser.test.ts', kind: 'unit' },
      { test: 'tests/e2e/posts.mjs', kind: 'e2e', step: 'the Content tab starts the blog in one click, and a new post opens the writer' },
      { test: 'tests/e2e/posts.mjs', kind: 'e2e', step: 'writing: paragraphs, a section heading, a list and a link to a page' },
      { test: 'tests/e2e/posts.mjs', kind: 'e2e', step: 'the last words, then straight to Assets: nothing typed is lost' },
      { test: 'tests/e2e/posts.mjs', kind: 'e2e', step: 'Undo and Redo are the project’s, kept with it' },
      { test: 'tests/unit/post-workspace.test.ts', kind: 'unit' },
      { test: 'tests/unit/post-draft.test.ts', kind: 'unit' },
      {
        test: 'tests/e2e/posts.mjs',
        kind: 'e2e',
        step: 'the featured image is chosen, imported and removed in the visual picker, each an undo step (#563)'
      }
    ],
    gaps: [{ missing: 'Duplicate as draft and Delete in a post’s menu are never chosen by a test', owner: 'posts' }]
  },
  {
    id: 'posts.copy-markdown',
    area: 'posts',
    intent: 'Copy an article as Markdown with its front matter (#3034)',
    start: 'A blog with a post open in the writer, a post’s options open in Content',
    routes: ['item:Posts:Copy as Markdown'],
    outcome:
      'The open post is saved first and copied as it is on screen, or nothing is copied and a notice says why; the copy has YAML front matter in the keys the Markdown folder import reads, links as site paths, pictures as their captions or descriptions, and the notice says image files are not included',
    scenario: 'unit fixtures · none',
    proof: [
      {
        test: 'tests/unit/post-create-typing-browser.test.ts',
        kind: 'unit',
        step: 'saves what is typed in the open post before copying it as Markdown (#3034)'
      },
      {
        test: 'tests/unit/post-create-typing-browser.test.ts',
        kind: 'unit',
        step: 'copies nothing while the open post has a change it could not save (#3034)'
      },
      { test: 'tests/unit/entry-markdown.test.ts', kind: 'unit' }
    ],
    gaps: []
  },
  {
    id: 'posts.change-date',
    area: 'posts',
    intent: 'Change an entry’s date from the list without opening it (#3031)',
    start: 'A blog with posts, a post’s options open in Content',
    routes: ['item:Posts:Change date…'],
    outcome:
      'The new date is saved as an entry.update of publishedAt alone, a published entry stays published and a draft a draft, the list re-sorts, the entry open in the writer keeps its text; a date that is no real day, a synced collection, an entry deleted meanwhile or a stored date changed since the dialog opened is refused, never overwriting the newer one',
    scenario: 'unit fixtures · none',
    proof: [{ test: 'tests/unit/post-change-date.test.ts', kind: 'unit' }],
    gaps: [
      { missing: 'Change date… in a post’s menu is never chosen by a browser test: its plan is proved, not the dialog', owner: 'posts' }
    ]
  },
  {
    id: 'posts.reorder',
    area: 'posts',
    intent: 'Put a collection’s entries in an order of their own from Content, and back in date order (#6718)',
    start: 'A collection with entries, an entry’s options or the collection’s options open in Content',
    routes: ['item:Posts:Move to first', 'item:Posts:Move up', 'item:Posts:Move down', 'item:collection-actions:Reset to date order'],
    outcome:
      'Each move is one entry.reorder listing every entry once, planned over the whole collection whatever the list finds or filters; Move to first from another sort turns the list to Collection order; up and down are offered only while the list shows that order whole; Reset to date order sends entryIds null and is offered only once the collection has an order; the site’s feeds follow it',
    scenario: 'unit fixtures · none',
    proof: [
      { test: 'tests/unit/content-entry-reorder.test.ts', kind: 'unit' },
      { test: 'tests/unit/content-entry-reorder-browser.test.ts', kind: 'unit' }
    ],
    gaps: [{ missing: 'Moving an entry from the main list’s row menu is never driven by a browser test', owner: 'posts' }]
  },
  {
    id: 'posts.publish',
    area: 'posts',
    intent: 'Publish a post, backdated if need be, and set how it shows in search and shared links',
    start: 'A post being written',
    routes: [
      'item:PostWriter:Save draft',
      'item:PostWriter:Go to * details',
      'item:PostWriter:Move to drafts',
      'panel:Posts › Date',
      'panel:Posts › Add to next publish',
      'panel:Posts › Preview in site',
      'panel:Posts › Search & sharing'
    ],
    outcome:
      'The draft previews in the site’s header and footer; backdated and published it shows in the site; Search & sharing previews it as results, a shared link and structured data as it is typed; the exported website has the published posts, keeps a renamed one’s old address, and leaves the draft out of pages and sitemap',
    scenario: 'Business starter · none',
    proof: [
      { test: 'tests/e2e/posts.mjs', kind: 'e2e', step: 'saved as a draft, previewed in the site' },
      { test: 'tests/e2e/posts.mjs', kind: 'e2e', step: 'the queued post in the site preview' },
      { test: 'tests/e2e/export.mjs', kind: 'e2e', step: '#393: posts published, one renamed after publishing, and a draft' },
      { test: 'tests/e2e/export.mjs', kind: 'e2e', step: '#393: the website has the published posts, keeps the renamed one' },
      {
        test: 'tests/e2e/export.mjs',
        kind: 'e2e',
        step: '#393: the sitemap under /studio lists each published post with the day it last changed, and no draft'
      },
      { test: 'tests/unit/posts-articles.test.ts', kind: 'unit' },
      { test: 'tests/unit/collection-routes.test.ts', kind: 'unit' },
      {
        test: 'tests/e2e/seo-view.mjs',
        kind: 'e2e',
        step: 'a post’s search result, link preview and structured data follow what is typed before it is saved (#597)'
      },
      {
        test: 'tests/e2e/posts.mjs',
        kind: 'e2e',
        step: 'Search & sharing keeps its fields and meters, and opens the post in the SEO view with what is typed saved first (#708)'
      },
      { test: 'tests/e2e/seo-health.mjs', kind: 'e2e', step: 'entry: from a page, Open post opens the post with its excerpt focused' },
      { test: 'tests/unit/entry-seo.test.ts', kind: 'unit' }
    ]
  },
  {
    id: 'posts.taxonomy',
    area: 'posts',
    intent: 'File posts under categories and tags, and manage them',
    start: 'Business site with three posts, two published',
    routes: [
      'panel:Posts › Categories and tags',
      'item:Posts:*…',
      'item:collection-actions:*…',
      'panel:Posts › writer › Category',
      'panel:Posts › Filter',
      'panel:Posts › options › Sort',
      'item:Posts:Next release first',
      'item:Posts:Show full titles',
      'item:Posts:<data>'
    ],
    outcome:
      'Categories and tags are added in the manager and as they are typed; the list narrows by category, status and words, and its options show every title whole; a rename moves the address, its posts and a list of posts choosing it in one undo step; a delete says how many posts it is on and is refused while a list chooses it',
    scenario: 'Business starter · none',
    proof: [
      { test: 'tests/e2e/post-taxonomy.mjs', kind: 'e2e', step: 'categories and tags added in the manager' },
      { test: 'tests/e2e/post-taxonomy.mjs', kind: 'e2e', step: 'the list narrowed by category, by Ready or Drafts, and by its words' },
      {
        test: 'tests/e2e/post-taxonomy.mjs',
        kind: 'e2e',
        step: 'the category renamed: its address, its posts and the list on Home follow it in one step'
      },
      {
        test: 'tests/e2e/post-taxonomy.mjs',
        kind: 'e2e',
        step: 'deleting a category says how many posts it is on; one a list of posts chooses is refused'
      },
      { test: 'tests/unit/post-taxonomy.test.ts', kind: 'unit' },
      {
        test: 'tests/unit/post-create-typing-browser.test.ts',
        kind: 'unit',
        step: 'shows every title whole from the list’s options, then two lines again'
      }
    ],
    gaps: [{ missing: 'Sorting the list from its options menu is never chosen by a test', owner: 'posts' }]
  },
  {
    id: 'posts.bulk',
    area: 'posts',
    intent: 'Pick several posts and add them to the next publish, move them to drafts, file or delete them together',
    start: 'Business site with five posts, some drafts',
    routes: [
      'item:Posts:Select *',
      'item:Posts:Deselect *',
      'item:Posts:Select all * shown',
      'item:Posts:Clear selection',
      'item:Posts:Add to next publish',
      'item:Posts:Add * * to next publish',
      'item:Posts:Move to drafts',
      'item:Posts:Move * to drafts',
      'item:Posts:*…',
      'item:Posts:Delete *…'
    ],
    outcome:
      'Shift+click and Shift+Down pick a range, Cmd+click one more or one less, Cmd+Space one more, and Select all what the filter shows; a filter lets go of the picked posts it hides; the picked posts are added to the next publish, filed under a category or deleted as one change, and a picked row’s menu offers what is done to them all; adding several or moving them to drafts changes only those not already so',
    scenario: 'Business starter · none',
    proof: [
      {
        test: 'tests/unit/posts-bulk-browser.test.ts',
        kind: 'unit',
        step: 'picks a range with Shift+click and one more or one less with Cmd+click, keeping the open post apart'
      },
      {
        test: 'tests/unit/posts-bulk-browser.test.ts',
        kind: 'unit',
        step: 'picks from the keyboard: Shift+Down for a range, Cmd+Space for one more, Cmd+A for all shown'
      },
      {
        test: 'tests/unit/posts-bulk-browser.test.ts',
        kind: 'unit',
        step: 'a filter that hides picked posts lets go of them, so nothing hidden is changed'
      },
      {
        test: 'tests/unit/posts-bulk-browser.test.ts',
        kind: 'unit',
        step: 'selects all a filter shows, adds them to the next publish as one change, and leaves the posts it hides alone'
      },
      {
        test: 'tests/unit/posts-bulk-browser.test.ts',
        kind: 'unit',
        step: 'files the picked posts under a category from the dialog, in one change'
      },
      {
        test: 'tests/unit/posts-bulk-browser.test.ts',
        kind: 'unit',
        step: 'deletes the picked posts with one question and one change, and keeps the one that is linked to picked'
      },
      {
        test: 'tests/unit/posts-bulk-browser.test.ts',
        kind: 'unit',
        step: 'a picked row’s menu offers what is done to them all, and its own commands'
      },
      {
        test: 'tests/unit/posts-bulk.test.ts',
        kind: 'unit',
        step: 'changes only those not already so, as one change, and names the drafts dated after today'
      }
    ],
    gaps: [
      {
        missing:
          'From the picked posts’ Actions menu, Move to drafts (counted or not), Add to next publish when only some are drafts, Select all and Clear selection are never chosen by a test, nor a row menu’s Select post; Select all is chosen only from the list’s options',
        owner: 'posts'
      }
    ]
  },
  {
    id: 'posts.import',
    area: 'posts',
    intent: 'Bring my blog over from WordPress or a folder of Markdown, or my old website from its folder',
    start: 'Business site, a WordPress export with its uploads folder and a folder of Markdown posts',
    routes: [
      'panel:Posts › Import…',
      'panel:Pages › Pages options',
      'item:collection-actions:Import…',
      'item:Pages:Import…',
      'dialog:Import › Choose a file…',
      'dialog:Import › Choose a folder…',
      'dialog:Import › Drop a file or folder',
      'menu:File > Import…',
      'menu:File > New Project from WordPress Site…',
      'menu:File > New Project from Website Folder…',
      'welcome:Start from a website folder…',
      'command:import',
      // Found by a platform's name, or a narrower tool's, from the command menu (#5458).
      'command:import:*',
      'command:import:figma',
      'command:import:webflow-paste',
      'command:import:tokens',
      'item:Toolbar:Import…'
    ],
    outcome:
      'One Import dialog, from Content, Pages, the File menu or the command menu, tells a WordPress export (whatever it is called) from a folder of Markdown posts by what it holds and names anything else, pointing a project’s ZIP file to Open Project; the review takes its place and says what would come, and Cancel brings nothing; importing is one change Undo and Redo take whole; pictures become library images with responsive copies, old WordPress addresses keep working, nothing unsafe arrives, and a hostile export is refused in the dialog while the editor keeps answering',
    scenario: 'Business starter · none',
    proof: [
      { test: 'tests/e2e/posts-import.mjs', kind: 'e2e', step: 'Pages’ options menu reviews the same export, and Cancel brings nothing' },
      {
        test: 'tests/e2e/posts-import.mjs',
        kind: 'e2e',
        step: 'the review says what the WordPress export would bring, and Cancel brings nothing'
      },
      { test: 'tests/e2e/posts-import.mjs', kind: 'e2e', step: 'Undo takes the whole import back, and Redo brings it again' },
      { test: 'tests/e2e/posts-import.mjs', kind: 'e2e', step: 'a folder of Markdown posts joins them' },
      {
        test: 'tests/e2e/posts-import.mjs',
        kind: 'e2e',
        step: 'a hostile export is refused with a reason, and the editor keeps answering'
      },
      {
        test: 'tests/e2e/posts-import.mjs',
        kind: 'e2e',
        step: 'the static website has the imported blog, its old addresses and its sitemap'
      },
      // A translated site's menus (#6312), each in its own language's header.
      { test: 'tests/e2e/posts-import-languages.mjs', kind: 'e2e', step: 'the exported pages of each language show its own menu' },
      // Started from Welcome (#3698): a new project for the export opens on its review.
      {
        test: 'tests/e2e/wordpress-start.mjs',
        kind: 'e2e',
        step: 'the new project opens on the export’s review, and Cancel leaves it as it was made'
      },
      { test: 'tests/e2e/wordpress-start.mjs', kind: 'e2e', step: 'a second project from the same export imports its posts and pages' },
      { test: 'tests/unit/posts-import.test.ts', kind: 'unit' },
      { test: 'tests/unit/posts-import-readers.test.ts', kind: 'unit' },
      { test: 'tests/unit/pages-options-browser.test.ts', kind: 'unit' },
      { test: 'tests/unit/import-kind.test.ts', kind: 'unit' },
      { test: 'tests/unit/posts-import-menu.test.ts', kind: 'unit' },
      { test: 'tests/unit/collection-import-menu-browser.test.ts', kind: 'unit' },
      // A plain website's folder (#4562): its pages, pictures and own files, from Pages' options or a new project.
      { test: 'tests/unit/posts-import-static-site.test.ts', kind: 'unit' },
      { test: 'tests/unit/posts-import-static-site-controller.test.ts', kind: 'unit' },
      { test: 'tests/unit/welcome-wordpress-browser.test.ts', kind: 'unit' }
    ],
    gaps: [
      {
        missing:
          'No e2e script imports a website’s folder through the built app, from Pages’ options or from Welcome’s Start from a website folder…',
        owner: 'posts'
      }
    ]
  },
  {
    id: 'posts.records-file',
    area: 'posts',
    intent: 'Fill a collection of records (team members, products) from a spreadsheet, and take its entries out to one',
    start: 'A collection of records, a .csv or .json file of rows',
    routes: [
      'item:collection-actions:Import…',
      'dialog:Import › Choose a file…',
      'item:collection-actions:Export as a spreadsheet (.csv)…'
    ],
    outcome:
      'The review reads the file column by column, groupings, status, dates and author included, and imports it as one change of new entries (drafts, or published as their status or the author chooses), new terms and updates; a synced collection exports its entries but imports nothing; the export holds every entry, drafts too, with its terms and publishing details, and reads back as the same records',
    scenario: 'unit fixtures · none',
    proof: [
      { test: 'tests/unit/collection-import-menu-browser.test.ts', kind: 'unit' },
      { test: 'tests/unit/record-file-controller.test.ts', kind: 'unit' },
      { test: 'tests/unit/record-import.test.ts', kind: 'unit' }
    ],
    gaps: [{ missing: 'No e2e script imports or exports a spreadsheet from the Content panel', owner: 'posts' }]
  },
  {
    id: 'posts.feed',
    area: 'posts',
    intent: 'List my latest posts on the home page and in a blog index',
    start: 'Business site with published posts',
    routes: ['panel:Insert › Posts list', 'inspector:Posts list › Category'],
    outcome:
      'The exported website lists the posts on Home and in the blog’s pages of two, with category archives, a backdated post in its place, and a visitor moving through them; the RSS feed lists every published post, newest first',
    scenario: 'Business starter · none',
    proof: [
      {
        test: 'tests/e2e/export.mjs',
        kind: 'e2e',
        step: '#397: a post feed on Home, the blog index in pages of two, category archives, and a post backdated'
      },
      { test: 'tests/e2e/export.mjs', kind: 'e2e', step: '#397: the website lists the posts on Home and in the blog' },
      { test: 'tests/unit/blog-feeds.test.ts', kind: 'unit' },
      { test: 'tests/unit/blog-syndication.test.ts', kind: 'unit' }
    ],
    gaps: [
      {
        missing:
          'Loops are limited to the blog’s own feed; listing entries of any collection with chosen fields and filters is still to come',
        owner: 'posts',
        issue: 672
      }
    ]
  },
  {
    id: 'posts.layout',
    area: 'posts',
    intent: 'Change the layout every post uses, once',
    start: 'Business site with published posts',
    routes: ['panel:Pages › Collections › Posts › Entry layout', 'item:collection-actions:Edit entry layout'],
    outcome: 'The posts layout opens on the canvas, shows any post, and an edit to it reaches every post',
    scenario: 'Business starter · none',
    proof: [
      {
        test: 'tests/e2e/export.mjs',
        kind: 'e2e',
        step: '#394: the posts layout, opened on the canvas, shown on any post, and edited once for every post'
      },
      { test: 'tests/unit/collection-templates.test.ts', kind: 'unit' }
    ],
    gaps: [
      {
        missing: 'Edit entry layout in the Content panel’s options menu is never chosen by a test; the proof opens it from Pages',
        owner: 'posts'
      }
    ]
  },
  {
    id: 'posts.new-collection',
    area: 'posts',
    intent: 'Start a new collection while writing an entry',
    start: 'An unsaved Team entry and a News page in the project',
    routes: ['command:newcollection', 'panel:Content › Add a collection'],
    outcome: 'New collection saves the entry and opens the collection chooser. Cancel leaves the collections unchanged.',
    scenario: 'Business starter · none',
    proof: [
      {
        test: 'tests/e2e/collection-jumps.mjs',
        kind: 'e2e',
        step: 'New collection opens the chooser even with a News page, after saving the current entry'
      },
      { test: 'tests/unit/content-escape.test.ts', kind: 'unit' }
    ]
  },
  {
    id: 'posts.collections',
    area: 'posts',
    intent: 'Keep a collection of my own (team members, projects, products) with its own fields',
    start: 'A project open',
    routes: ['tab:posts', 'item:Posts:<data>', 'item:collection-actions:Collection settings…', 'item:CollectionSchemaDialog:<data>'],
    outcome:
      'The engine creates a custom collection beside the blog with readable settings, refuses clashing IDs and addresses, and keeps pages off entry addresses',
    scenario: 'unit fixtures · none',
    proof: [
      {
        test: 'tests/unit/collections.test.ts',
        kind: 'unit',
        step: 'creates the ready-made blog and a custom collection with readable settings'
      },
      { test: 'tests/unit/collection-session.test.ts', kind: 'unit' }
    ],
    gaps: [
      {
        missing:
          'The Content panel adds, switches to and edits collections (Add a collection…, Collection settings…, Add a field), but no test drives them through the app',
        owner: 'posts',
        issue: 672
      },
      {
        missing: 'Collections every site can use as visual components (team, testimonials, products) are still to come',
        owner: 'posts',
        issue: 346
      }
    ]
  },
  {
    id: 'posts.external',
    area: 'posts',
    intent: 'Show content from another CMS or my own API, read-only',
    start:
      'An empty collection and an external content source (Contentful, Sanity, Strapi, WordPress REST, Ghost, GraphQL or a REST/JSON API)',
    routes: [
      'panel:Posts › External source',
      'item:collection-actions:Connect external source…',
      'item:collection-actions:Connect to *…',
      'item:collection-actions:Source settings…',
      'item:collection-actions:Sync now',
      'item:collection-actions:Syncing…',
      'item:collection-actions:Detach to local collection',
      'dialog:Connect external source › Test & Fetch Sample'
    ],
    outcome:
      'Test reads the source and shows its first records as sent and as entries, writing nothing; Save keeps the settings it tested; a sync brings read-only entries with library pictures, shown on their pages, in the archive and in collection queries; settings changed outside the app do not send a secret until saved here again; Detach makes the entries local in one undoable step',
    scenario: 'unit fixtures · mock Contentful and REST servers',
    proof: [
      {
        test: 'tests/unit/source-connect.test.ts',
        kind: 'unit',
        step: 'maps a Contentful space into read-only entries with their pictures, shown on their pages and in the archive'
      },
      {
        test: 'tests/unit/source-connect.test.ts',
        kind: 'unit',
        step: 'converts a custom REST API with the project’s converter.mjs, kept beside the source’s settings'
      },
      {
        test: 'tests/unit/source-connect.test.ts',
        kind: 'unit',
        step: 'never takes the user’s secret where settings changed outside the app say, until they are saved here again'
      },
      {
        test: 'tests/unit/source-connect.test.ts',
        kind: 'unit',
        step: 'detaches into a local collection: no source on the collection or its entries, which are edited as any other'
      },
      {
        test: 'tests/unit/source-controller.test.ts',
        kind: 'unit',
        step: 'is only done by Connect external source, which tests them first'
      },
      { test: 'tests/unit/source-form.test.ts', kind: 'unit' },
      { test: 'tests/unit/source-adapters.test.ts', kind: 'unit' },
      { test: 'tests/unit/source-converter.test.ts', kind: 'unit' }
    ],
    gaps: [{ missing: 'No e2e script drives Connect, Test, Save, Sync now and Detach through the built app', owner: 'posts', issue: 672 }]
  },
  {
    id: 'posts.sanity-drafts',
    area: 'posts',
    intent: 'Edit a Sanity source’s drafts, then publish, discard or unpublish them, without leaving the editor',
    start: 'A collection synced from a Sanity source saved to edit its drafts, with an editing token of its own',
    routes: ['item:collection-actions:Sanity drafts…', 'item:Posts:Edit Sanity draft…'],
    outcome:
      'The dialog lists the source’s documents and edits the details traced to each document as its Sanity draft, guarded by revisions, its Portable Text included, written back with every picture, code block, custom block and annotation it does not edit kept; a picture or recording detail uploads a local file to Sanity’s assets (checked for its kind, size and secrets) and a Save replaces the asset, keeping a picture’s description and caption and clearing its crop and hotspot; Publish, Discard and Unpublish are confirmed, a document changed in Sanity meanwhile is read again with the author’s edits set aside, History restores an earlier version into the draft, and the collection syncs after Publish and Unpublish',
    scenario: 'unit fixtures · a stand-in Sanity API · a scripted sync worker',
    proof: [
      { test: 'tests/unit/sanity-portable-text.test.ts', kind: 'unit' },
      { test: 'tests/unit/sanity-drafts-worker.test.ts', kind: 'unit' },
      { test: 'tests/unit/sanity-drafts-controller.test.ts', kind: 'unit' },
      { test: 'tests/unit/sanity-drafts-settings.test.ts', kind: 'unit' }
    ],
    gaps: [
      {
        missing: 'No e2e script drives the Sanity drafts dialog through the built app, and nothing runs it against a real Sanity project',
        owner: 'posts'
      }
    ]
  },
  {
    id: 'posts.ui-state',
    area: 'posts',
    intent: 'Build tabs or a drawer into a component, with a state the visitor switches',
    start: 'Blank site, a project component with two buttons and two panels, in Component Studio',
    routes: ['panel:Components › Open in Component Studio', 'inspector:Component › UI state', 'toolbar:Preview state'],
    outcome:
      'The Inspector declares a Billing choice; each button switches it and each panel shows for its option; the studio toolbar previews a state so its hidden panel can be picked and styled without saving; every change undoes cleanly; a local model builds working tabs in one call, which work in the visitor preview and one Undo takes back',
    scenario: 'Blank starter · scripted model server',
    proof: [
      { test: 'tests/e2e/ui-state.mjs', kind: 'e2e', step: 'the Inspector declares a Billing choice on the whole component' },
      { test: 'tests/e2e/ui-state.mjs', kind: 'e2e', step: 'the toolbar previews Annual, so its hidden panel can be picked and styled' },
      { test: 'tests/e2e/ui-state.mjs', kind: 'e2e', step: 'every change undoes cleanly, back to the component as it was' },
      { test: 'tests/e2e/ui-state.mjs', kind: 'e2e', step: 'the tabs work in the visitor preview' },
      { test: 'tests/unit/ui-state.test.ts', kind: 'unit' },
      { test: 'tests/unit/ui-state-controls.test.ts', kind: 'unit' }
    ]
  },
  {
    id: 'posts.section-jumps',
    area: 'posts',
    intent: 'Go from a section that shows a collection to that collection or one of its entries in Content, and back (#3018)',
    start: 'Business starter, a Team collection shown on Home by the Team grid',
    routes: [
      'item:context-menu:* *',
      'item:feed-entry-items:<data>',
      'item:feed-entry-items:* an entry in *…',
      'inspector:Content › Open ‹collection›',
      'inspector:Content › Add ‹entry›',
      'inspector:Content › an entry the list shows',
      'inspector:Entry › Edit ‹entry›',
      'canvas:double-click text',
      'panel:Content › Back to ‹page›'
    ],
    outcome:
      'The section offers its collection and each entry it shows; its card names its entry with Edit, which opens the writer; Back to Home saves the entry and selects the same card, updated and in view, or the section once the card no longer shows the entry; a double-click on a card’s words types nothing and offers Edit',
    scenario: 'Business starter · none',
    proof: [
      {
        test: 'tests/e2e/collection-jumps.mjs',
        kind: 'e2e',
        step: 'a click on her card selects the grid, which offers Team and each person it shows'
      },
      {
        test: 'tests/e2e/collection-jumps.mjs',
        kind: 'e2e',
        step: 'pick the grid in the gap between cards, then her card, and open Hannah Wells in the writer'
      },
      {
        test: 'tests/e2e/collection-jumps.mjs',
        kind: 'e2e',
        step: 'Back to Home saves her, and finds her card selected, updated and in view'
      },
      { test: 'tests/e2e/collection-jumps.mjs', kind: 'e2e', step: 'an edit that takes her out of the list returns to the Team section' },
      {
        test: 'tests/e2e/collection-jumps.mjs',
        kind: 'e2e',
        step: 'a double-click on a card’s name types nothing there, and says where it is changed, with the way to it'
      },
      {
        test: 'tests/e2e/collection-jumps.mjs',
        kind: 'e2e',
        step: 'a title picked in a post feed leads to each entry the section lists, and Back to the title'
      },
      { test: 'tests/unit/collection-jumps.test.ts', kind: 'unit' },
      { test: 'tests/unit/collection-jumps-offer.test.ts', kind: 'unit' },
      { test: 'tests/unit/collection-jumps-browser.test.ts', kind: 'unit' }
    ]
  },
  {
    id: 'posts.contributor-links',
    area: 'posts',
    intent: 'Give a writer a link to draft posts or pages, and copy, reissue, trust or revoke it (#4344)',
    start: 'Business site with a Stories collection, its contributor links turned on',
    routes: [
      'item:collection-actions:Contributor links…',
      'dialog:Share › Contributors › Contributor links…',
      'dialog:Contributor links › New link'
    ],
    outcome:
      'A link is made from what the owner chose and copied by the main process; each link shows whether the relay has it and whether a browser opened it, offers only the controls it allows, and takes Auto-accept and Auto-deploy only as its role and the project’s host allow',
    scenario: 'unit fixtures · none',
    proof: [
      {
        test: 'tests/unit/contributors-dialog-browser.test.ts',
        kind: 'unit',
        step: 'makes a link from what the owner chose, shows it, then copies it'
      },
      {
        test: 'tests/unit/editorial-contributors.test.ts',
        kind: 'unit',
        step: 'turns them on, issues one the owner copies, sees a browser claim it, and gives the writer a fresh one'
      }
    ],
    gaps: [{ missing: 'No e2e script makes a contributor link in the built app', owner: 'posts' }]
  },
  // ---- settings ----
  {
    id: 'settings.provider',
    area: 'settings',
    intent: 'Connect an AI provider with my API key',
    start: 'A project open, Settings closed',
    routes: [
      'toolbar:App menu',
      'key:,',
      'command:settings',
      'command:settings-ai',
      'item:Toolbar:App settings…',
      'item:useModelMenu:Default model and providers…',
      'dialog:App settings › AI assistant › API key'
    ],
    outcome:
      'The key is stored in a user-only local file, never in the OS keychain, which is not asked for anything unless encryption is turned on (settings.credential-protection); once typed, it never comes back in an observation, a screenshot or a run record; App settings… is in the App menu at every width',
    scenario: 'Business starter · none',
    proof: [
      {
        test: 'tests/e2e/smoke.mjs',
        kind: 'e2e',
        step: 'an automated launch stores API keys in a user-only local file, never the OS keychain'
      },
      {
        test: 'tests/e2e/snapshot.mjs',
        kind: 'driver',
        step: 'a dialog over the editor, focus in it, and a credential that never comes back'
      },
      { test: 'tests/e2e/outcomes.mjs', kind: 'driver', step: 'a credential typed into Settings is kept out of the record' },
      {
        test: 'tests/e2e/actions.mjs',
        kind: 'driver',
        step: 'a credential entered through the actions never comes back, nor does a screenshot while it is known'
      },
      {
        test: 'tests/e2e/mcp.mjs',
        kind: 'driver',
        step: 'once a credential is known, no screenshot comes back, not even one taken before'
      },
      {
        test: 'tests/e2e/layout.mjs',
        kind: 'e2e',
        step: 'a zoomed-in interface combines Zoom and Preview colors, and App settings stay in the App menu'
      },
      {
        test: 'tests/unit/toolbar-place-browser.test.ts',
        kind: 'unit',
        step: 'opens App settings, Version history and Save version from their menus'
      },
      { test: 'tests/unit/local-key-storage.test.ts', kind: 'unit' },
      {
        test: 'tests/unit/chat-model-menu-browser.test.ts',
        kind: 'unit',
        step: 'ends with Default model and providers, which opens the AI assistant settings'
      }
    ],
    gaps: [{ missing: 'Settings… from the command menu is never chosen by a test', owner: 'settings' }]
  },
  {
    id: 'settings.credential-protection',
    area: 'settings',
    intent: 'Encrypt my saved keys and passwords with a key the operating system keeps (#3200)',
    start: 'Settings › General, off',
    routes: ['dialog:Settings › General › Saved keys and passwords'],
    outcome:
      'All five credential files are encrypted in place, and plain 0600 files again when turned off, losing nothing; before that, and in an automated launch, the operating system is never asked for a key; locked credentials say so and are never saved over',
    scenario: 'any project or none',
    proof: [
      { test: 'tests/e2e/smoke.mjs', kind: 'e2e', step: 'an automated launch never encrypts them, nor can it be made to' },
      { test: 'tests/unit/credential-protection.test.ts', kind: 'unit' },
      { test: 'tests/unit/settings-credential-protection-browser.test.ts', kind: 'unit' }
    ],
    gaps: [
      { missing: 'The real macOS Keychain, Windows data protection and Linux keyrings are never reached by a test', owner: 'settings' }
    ]
  },
  {
    id: 'settings.hosting-accounts',
    area: 'settings',
    intent: 'See which hosting accounts are saved on this computer, and sign out of one, without opening a project (#4186)',
    start: 'Settings › Hosting, with accounts connected or none',
    routes: ['dialog:Settings › Hosting'],
    outcome:
      'Every Cloudflare, Netlify and Vercel account is listed by host; Disconnect asks as Publish does, forgets only that connection, and Publish no longer offers it; with none, it says to connect one from a project’s Publish',
    scenario: 'any project or none',
    proof: [{ test: 'tests/unit/settings-hosting-accounts-browser.test.ts', kind: 'unit' }],
    gaps: [{ missing: 'No e2e disconnects here and then opens a project’s Publish dialog', owner: 'settings' }]
  },
  {
    id: 'settings.menu',
    area: 'settings',
    intent: 'Open Settings from the application menu or its shortcut',
    start: 'Welcome, or a project open',
    routes: ['menu:SiteOrigin Studio > Settings…', 'menu:File > Settings…'],
    outcome: 'Settings opens over Welcome or the editor; the item is in the app menu on macOS and the File menu elsewhere, on Cmd/Ctrl+,',
    scenario: 'welcome · none; Business starter · none',
    proof: [
      { test: 'tests/e2e/menu.mjs', kind: 'e2e', step: 'Welcome: Settings… opens the Settings dialog' },
      { test: 'tests/e2e/menu.mjs', kind: 'e2e', step: 'a project: Settings… opens the Settings dialog over the editor' },
      { test: 'tests/unit/app-menu.test.ts', kind: 'unit' }
    ],
    gaps: [{ missing: 'File > Settings… on Windows and Linux is never chosen by a local run, which is macOS only', owner: 'settings' }]
  },
  {
    id: 'settings.developer',
    area: 'settings',
    intent: 'Turn on Developer mode to work with code',
    start: 'A project open, Settings › General',
    routes: ['dialog:Settings › General › Developer mode'],
    outcome: 'Code components, their source and saved code are offered only while Developer mode is on',
    scenario: 'Blank starter · none',
    proof: [
      { test: 'tests/e2e/code.mjs', kind: 'e2e', step: 'turn on Developer mode' },
      { test: 'tests/e2e/command-insert.mjs', kind: 'e2e', step: 'code components are offered only in Developer mode' },
      {
        test: 'tests/e2e/saved-components.mjs',
        kind: 'e2e',
        step: 'In Developer mode the saved code shows, and asks before its code comes in'
      }
    ]
  },
  {
    id: 'settings.appearance',
    area: 'settings',
    intent: 'Use the editor in light or dark',
    start: 'Welcome or a project, Settings › Appearance',
    routes: ['dialog:Settings › Appearance', 'welcome:Appearance toggle'],
    outcome:
      'Light and Dark change the editor only, while the preview keeps this computer’s scheme; System follows the computer as it changes; Welcome’s toggle switches in one click and is saved; the choice survives a restart and is drawn from the first paint',
    scenario: 'Blank starter · none',
    proof: [
      { test: 'tests/e2e/appearance.mjs', kind: 'e2e', step: 'Light and Dark change the editor only' },
      { test: 'tests/e2e/appearance.mjs', kind: 'e2e', step: 'a page loaded in the preview afterwards still sees this computer’s scheme' },
      {
        test: 'tests/e2e/appearance.mjs',
        kind: 'e2e',
        step: 'switches the editor between light and dark in one click, saved as the Appearance (#554)'
      },
      { test: 'tests/e2e/appearance.mjs', kind: 'e2e', step: 'the toggle’s choice survives a restart' },
      { test: 'tests/unit/appearance.test.ts', kind: 'unit' },
      { test: 'tests/unit/color-scheme.test.ts', kind: 'unit' }
    ]
  },
  {
    id: 'settings.language',
    area: 'settings',
    intent: 'Use the editor in another language, or in this computer’s',
    start: 'A project, Settings › General › Language',
    routes: ['dialog:Settings › General › Language'],
    outcome:
      'System default reads in the first of this computer’s languages the editor has; choosing a language switches the screens, their direction, the application menu and the native dialogs at once, and is kept for a reload and the next launch',
    scenario: 'Blank starter · none',
    proof: [
      {
        test: 'tests/e2e/editor-language.mjs',
        kind: 'e2e',
        step: 'on System default the editor is first drawn in the first of this computer’s languages it has'
      },
      {
        test: 'tests/e2e/editor-language.mjs',
        kind: 'e2e',
        step: 'choosing Arabic switches the screens, the direction, the menu and the native dialogs at once'
      },
      { test: 'tests/e2e/editor-language.mjs', kind: 'e2e', step: 'choosing English in the picker switches back at once' },
      { test: 'tests/e2e/editor-language.mjs', kind: 'e2e', step: 'the language is kept for the next launch' },
      { test: 'tests/unit/editor-language.test.ts', kind: 'unit' }
    ]
  },
  {
    id: 'settings.site-settings',
    area: 'settings',
    intent: 'Open the website’s own settings in a workspace of their own, and be taken to the field anything names',
    start: 'Business site, a section of Home selected',
    routes: ['tab:site', 'command:settings:site', 'command:details:*', 'panel:Site settings › groups'],
    outcome:
      'Site settings takes the centre of the window over the page, which waits under it with its selection untouched; Escape, Close or another rail item leaves it for where it was opened from; every link to a Site details field (Project health, Publish, AI result cards, Get started, the command menu, the sharing previews) lands on that field, focused; its Project group (the brief, handover note and design lock) is this computer’s alone; a copy editor never has it, and Content mode keeps only the Project group',
    scenario: 'Business starter · none',
    proof: [
      { test: 'tests/unit/site-settings-workspace.test.ts', kind: 'unit' },
      { test: 'tests/unit/site-settings-destinations-browser.test.ts', kind: 'unit' }
    ]
  },
  {
    id: 'settings.site-details',
    area: 'settings',
    intent: 'Set the site’s public address, language, favicon and sharing image',
    start: 'Business site, Site settings › Site details',
    routes: ['panel:Site settings › Site details'],
    outcome:
      'Text the project cannot take stays in the field as an unsaved draft with the reason and a fix beside the saved value; Add https:// saves; Escape discards for the saved value; the favicon and sharing image come from the library’s visual picker',
    scenario: 'Business starter · none',
    proof: [
      {
        test: 'tests/e2e/site-details.mjs',
        kind: 'e2e',
        step: 'a host name typed without https:// stays in the field, unsaved, with the reason and a fix beside it'
      },
      { test: 'tests/e2e/site-details.mjs', kind: 'e2e', step: 'Add https:// saves the address it offers and clears the reason' },
      {
        test: 'tests/e2e/site-details.mjs',
        kind: 'e2e',
        step: 'a language name stays as typed with the reason, and Escape discards it for the saved code'
      },
      { test: 'tests/e2e/site-details.mjs', kind: 'e2e', step: 'the favicon and social image are chosen from the visual picker' },
      { test: 'tests/unit/site-url.test.ts', kind: 'unit' },
      { test: 'tests/unit/site-icons.test.ts', kind: 'unit' }
    ]
  },
  {
    id: 'settings.redirects',
    area: 'settings',
    intent: 'Send visitors from old addresses to the pages that replaced them',
    start: 'Business site, Site settings › Redirects',
    routes: ['command:View:*', 'panel:Site settings › Redirects'],
    outcome:
      'Redirects opens Site settings at its Redirects group, the section expanded and Add redirect focused; a redirect is added, edited and removed there, and its problems are named on the row',
    scenario: 'Business starter · none',
    proof: [
      { test: 'tests/unit/command-menu-search-browser.test.ts', kind: 'unit' },
      { test: 'tests/unit/redirect-form-browser.test.ts', kind: 'unit' },
      { test: 'tests/unit/redirects.test.ts', kind: 'unit' }
    ]
  },
  {
    id: 'settings.site-sections',
    area: 'settings',
    intent: 'Jump straight to one of the site settings from the Command Menu',
    start: 'Business site, Command Menu open',
    routes: ['key:k', 'command:View:*'],
    outcome:
      'Searching for a setting (languages, analytics, head HTML, search, llms.txt, robots.txt, visitor text, 404, redirects) offers its section, and picking it opens Site settings at the group that holds it, with that section expanded and its control focused',
    scenario: 'Business starter · none',
    proof: [
      { test: 'tests/unit/command-menu-search-browser.test.ts', kind: 'unit' },
      { test: 'tests/unit/remote-shell-editor.test.ts', kind: 'unit' }
    ]
  },
  {
    id: 'settings.site-rename',
    area: 'settings',
    intent: 'Rename the site and have its name change everywhere',
    start: 'Business site, Site settings › Site details',
    routes: ['panel:Site settings › Site details › Site name', 'inspector:Footer › Use the site name'],
    outcome:
      'The header’s brand, the footer’s brand and copyright line change in the live and the exported website; a footer name of the author’s own is kept and said so, and can follow the site name again',
    scenario: 'Business starter · none',
    proof: [
      {
        test: 'tests/e2e/site-rename.mjs',
        kind: 'e2e',
        step: 'renaming the site in Site details renames the header, the footer and its copyright line'
      },
      { test: 'tests/e2e/site-rename.mjs', kind: 'e2e', step: 'the exported website shows the same' },
      {
        test: 'tests/e2e/site-rename.mjs',
        kind: 'e2e',
        step: 'the footer’s own field says it keeps its name, and Use the site name makes it follow again'
      },
      { test: 'tests/unit/site-rename.test.ts', kind: 'unit' }
    ]
  },
  {
    id: 'settings.panels',
    area: 'settings',
    intent: 'Show or hide the sidebar and the right panel, and switch their views',
    start: 'A project open',
    routes: [
      'key:\\',
      'key:|',
      'command:sidebar',
      'command:dock',
      'command:inspector',
      'command:panel:*',
      'menu:View > Sidebar',
      'menu:View > Right Panel',
      'panel:rail buttons',
      'panel:right rail buttons'
    ],
    outcome:
      'Show the Insert panel leaves the cursor in Insert’s search; the open view is listed but cannot be chosen again; the sidebar hides from the command menu and shows again; Shift+Cmd/Ctrl+\\ hides and brings back the right panel; the right panel opens on the Inspector with the AI in a column of its own beside it, the arrows move focus along the right rail and Enter opens the focused view, and the project reopens on the view chosen',
    scenario: 'Blank and Business starters · none',
    proof: [
      {
        test: 'tests/unit/command-menu-selection-actions-browser.test.ts',
        kind: 'unit',
        step: 'shows the Inspector from Site styles and from a hidden panel'
      },
      { test: 'tests/e2e/command-insert.mjs', kind: 'e2e', step: 'Show the Insert panel opens Insert with the cursor in its search' },
      { test: 'tests/e2e/command-insert.mjs', kind: 'e2e', step: 'the open view is listed but cannot be chosen again; the others can' },
      {
        test: 'tests/e2e/command-insert.mjs',
        kind: 'e2e',
        step: 'the sidebar hides from the menu, focus going to the view’s rail button, and shows again'
      },
      { test: 'tests/e2e/layout.mjs', kind: 'e2e', step: 'a drag ends when the layout changes under it, instead of jumping' },
      {
        test: 'tests/e2e/smoke.mjs',
        kind: 'e2e',
        step: 'the right panel opens on the Inspector, the first of its views, with the AI closed; the AI has a column of its own'
      },
      {
        test: 'tests/e2e/smoke.mjs',
        kind: 'e2e',
        step: 'the arrow keys move through the right rail in that order, and Enter shows the focused view'
      },
      { test: 'tests/e2e/smoke.mjs', kind: 'e2e', step: 'a view chosen in the project is the one it reopens on' },
      { test: 'tests/unit/right-tabs.test.ts', kind: 'unit' },
      { test: 'tests/unit/app-menu.test.ts', kind: 'unit' },
      { test: 'tests/unit/view-menu.test.ts', kind: 'unit' }
    ],
    gaps: [
      {
        missing:
          'Cmd/Ctrl+\\ for the sidebar, Hide the right panel from the command menu, and View > Sidebar / Right Panel through the installed menu are never used by an e2e script',
        owner: 'settings'
      }
    ]
  },
  {
    id: 'settings.keyboard',
    area: 'settings',
    intent: 'Move between the editor’s panes from the keyboard, and look up its keyboard shortcuts',
    start: 'A project open',
    routes: [
      'key:F6',
      'key:/',
      'command:keyboard-shortcuts',
      'item:Toolbar:Keyboard shortcuts',
      'menu:Help > Keyboard Shortcuts',
      'dialog:App settings › General › Keyboard shortcuts'
    ],
    outcome:
      'F6 and Shift+F6 move focus through the toolbar, the rail and sidebar, the canvas (or the view over it), the right panel, the AI column, the right rail and a notice waiting for an answer, passing over closed or covered panes and out of the page frame; Cmd/Ctrl+/ and Keyboard shortcuts open Settings on a reference of every editor shortcut, written as the platform writes them',
    scenario: 'Editor landmarks · none',
    proof: [
      { test: 'tests/unit/pane-cycle-browser.test.ts', kind: 'unit' },
      { test: 'tests/unit/keyboard-shortcuts-reference.test.ts', kind: 'unit' },
      { test: 'tests/unit/settings-shortcut-reference-browser.test.ts', kind: 'unit' },
      { test: 'tests/unit/command-menu-search-browser.test.ts', kind: 'unit' },
      {
        test: 'tests/e2e/page-navigation.mjs',
        kind: 'e2e',
        step: 'F6 reaches the offer as a stop of its own, on its expected answer, and moves on from it (#4150)'
      }
    ],
    gaps: [{ missing: 'No e2e script presses Cmd/Ctrl+/ in the built app', owner: 'settings' }]
  },
  {
    id: 'settings.layout',
    area: 'settings',
    intent: 'Work in a small window, and make panels wider or narrower',
    start: 'A project with long names and both panels open, at the 1100×700 minimum',
    routes: [
      'panel:splitter drag',
      'panel:splitter arrow keys',
      'item:Editor:Narrower',
      'item:Editor:Wider',
      'item:Editor:Default width',
      'toolbar:More',
      'item:Editor:<data>'
    ],
    outcome:
      'The window stops at its minimum and the toolbar fits there; splitters and their arrow keys stop before the canvas gets too narrow; a wider window gives the panels their room back; the project reopens with its widths fitted and then restored; a new project starts with the default widths',
    scenario: 'Blank and Business starters · none',
    proof: [
      { test: 'tests/e2e/layout.mjs', kind: 'e2e', step: 'splitters stop before the canvas gets too narrow' },
      { test: 'tests/e2e/layout.mjs', kind: 'e2e', step: 'arrow keys stop at the same limits, and a step one way can be taken back' },
      {
        test: 'tests/e2e/layout.mjs',
        kind: 'e2e',
        step: 'the project opens again in a small window with its panels fitted, then restores them'
      },
      { test: 'tests/e2e/layout.mjs', kind: 'e2e', step: 'a new project starts with the default widths, not the last project’s' },
      { test: 'tests/unit/layout.test.ts', kind: 'unit' },
      {
        test: 'tests/e2e/layout.mjs',
        kind: 'e2e',
        step: 'the native window stops at its minimum, which fits the work area, and the toolbar fits there'
      },
      { test: 'tests/e2e/layout.mjs', kind: 'e2e', step: 'the full toolbar comes back in a wider window' },
      { test: 'tests/e2e/pages-header.mjs', kind: 'e2e', step: 'the header fits at the default width and down to the minimum' }
    ],
    gaps: [{ missing: 'Narrower, Wider and Default width in a splitter’s menu are never chosen by a test', owner: 'settings' }]
  },
  {
    id: 'settings.command-menu',
    area: 'settings',
    intent: 'Find any command by typing its name',
    start: 'A project open',
    routes: ['key:k', 'menu:View > Command Menu'],
    outcome:
      'Cmd/Ctrl+K and View > Command Menu open the command menu and close it again, never over another dialog, and rich text keeps the key for Link; a partial command name leads with the command, not a search of the content',
    scenario: 'Business starter · none',
    proof: [
      {
        test: 'tests/e2e/page-switchers.mjs',
        kind: 'e2e',
        step: 'a partial command name leads with the command, not a search of the content'
      },
      { test: 'tests/e2e/layout.mjs', kind: 'e2e', step: 'the preview width and zoom are remembered wherever they are chosen' },
      { test: 'tests/e2e/tour.mjs', kind: 'design', step: 'settings, command menu and export' },
      { test: 'tests/unit/app-menu.test.ts', kind: 'unit' },
      { test: 'tests/unit/view-menu.test.ts', kind: 'unit' },
      { test: 'tests/unit/menu-dialogs.test.ts', kind: 'unit' }
    ]
  },
  // ---- desktop ----
  {
    id: 'desktop.no-window',
    area: 'desktop',
    intent: 'Use the File menu after closing the window, as Mac apps allow',
    start: 'macOS, the app running with no window, with or without a project open',
    routes: ['menu:File > New Project…', 'menu:File > Open Project…', 'menu:File > Export…', 'menu:File > Close Project'],
    outcome:
      'New Project, Open Project, Export and Close Project bring a window back and do what was asked once it is ready; a cancelled folder picker keeps Welcome or the project as it was',
    scenario: 'Business starter · none',
    platforms: ['darwin'],
    proof: [
      { test: 'tests/e2e/menu.mjs', kind: 'e2e', step: 'no window (macOS): New Project brings up a window with its dialog' },
      {
        test: 'tests/e2e/menu.mjs',
        kind: 'e2e',
        step: 'no window with a project open (macOS): Export brings the editor back with its dialog'
      },
      {
        test: 'tests/e2e/menu.mjs',
        kind: 'e2e',
        step: 'no window with a project open (macOS): Close Project brings up the window and closes the project'
      },
      { test: 'tests/e2e/desktop.mjs', kind: 'driver', step: 'File > Open Project… brings a new window and opens the project in it' },
      { test: 'tests/unit/menu-commands.test.ts', kind: 'unit' }
    ]
  },
  {
    id: 'desktop.close-window',
    area: 'desktop',
    intent: 'Close the window',
    start: 'A project open in the only window',
    routes: ['role:close', 'toolbar:window close button'],
    outcome:
      'The focused field is saved first, or a refused one asks; on macOS the app keeps running with no window, elsewhere the last window closing quits the app',
    scenario: 'welcome · none; Business starter · none',
    proof: [
      { test: 'tests/e2e/desktop.mjs', kind: 'driver', step: 'macOS: the window closes and the app keeps running' },
      { test: 'tests/e2e/desktop.mjs', kind: 'driver', step: 'the last window closing quits the app' },
      { test: 'tests/e2e/lifecycle.mjs', kind: 'e2e', step: 'closing the window saves the focused field' }
    ],
    gaps: [
      {
        missing: 'The window is closed through the driver and BrowserWindow.close, never through Close Window in the macOS menu',
        owner: 'desktop'
      },
      { missing: 'The last-window-quits path runs only on Windows and Linux, which local runs do not cover', owner: 'desktop' }
    ]
  },
  {
    id: 'desktop.quit',
    area: 'desktop',
    intent: 'Quit SiteOrigin Studio without losing what I was typing',
    start: 'A project open with an Inspector field focused',
    routes: ['role:quit'],
    outcome:
      'Quitting saves the focused field; a refused draft asks first and Keep editing keeps the app open; quitting during a read-only preview removes the private copy',
    scenario: 'Business starter · none',
    proof: [
      { test: 'tests/e2e/lifecycle.mjs', kind: 'e2e', step: 'quitting saves the focused field' },
      { test: 'tests/e2e/lifecycle.mjs', kind: 'e2e', step: 'Keep editing keeps the app open' },
      { test: 'tests/e2e/read-only.mjs', kind: 'e2e', step: 'quitting during a read-only preview removes the copy' },
      { test: 'tests/e2e/help-search.mjs', kind: 'e2e', step: 'quitting ends the app while its first search is still loading' }
    ],
    gaps: [
      {
        missing:
          'Tests quit through the app, not through Quit in the macOS app menu or the File menu on Windows and Linux; the rest of the macOS app menu (About, Hide, Services) is Electron’s own',
        owner: 'desktop'
      }
    ]
  },
  {
    id: 'desktop.notices',
    area: 'desktop',
    intent: 'Read the licences of what the app is made of',
    start: 'The app at Welcome or with a project open',
    routes: ['menu:Help > Third-Party Notices'],
    outcome:
      'The installed app carries its own licence and a generated notices file with the full licence text of every bundled package and font; Help > Third-Party Notices opens that file',
    scenario: 'welcome · none',
    builds: ['dev', 'packaged'],
    proof: [
      { test: 'tests/e2e/packaged.mjs', kind: 'packaged' },
      { test: 'tests/unit/notices.test.ts', kind: 'unit' }
    ]
  },
  {
    id: 'desktop.system-menus',
    area: 'desktop',
    intent: 'Use the Edit, View and Window menu items the system supplies',
    start: 'A project open, typing in a field',
    routes: [
      'role:cut',
      'role:copy',
      'role:paste',
      'role:delete',
      'role:selectAll',
      'role:resetZoom',
      'role:zoomIn',
      'role:zoomOut',
      'role:togglefullscreen',
      'role:windowMenu',
      'role:about',
      'role:services',
      'role:hide',
      'role:hideOthers',
      'role:unhide'
    ],
    outcome: 'A text field keeps its own paste rather than the editor’s section paste',
    scenario: 'Business starter · none',
    proof: [
      { test: 'tests/e2e/copy-paste.mjs', kind: 'e2e', step: 'stays out of a text field: the toolbar’s width field keeps its own paste' }
    ],
    gaps: [
      { missing: 'Cut, Copy, Paste, Delete and Select All in the Edit menu are Electron roles no test chooses', owner: 'desktop' },
      {
        missing:
          'The View app-zoom/full-screen roles (Reset App Zoom, Increase App Zoom, Decrease App Zoom, Toggle Full Screen) and Window menu roles are Electron roles; no test chooses them',
        owner: 'desktop'
      }
    ]
  },
  {
    id: 'desktop.developer-menu',
    area: 'desktop',
    intent: 'Reload the editor or open the developer tools while working on SiteOrigin Studio',
    start: 'Welcome or a project open, Developer mode on (or a development build)',
    routes: ['role:reload', 'role:forceReload', 'role:toggleDevTools'],
    outcome:
      'View offers Reload, Force Reload and Toggle Developer Tools only in Developer mode or a development build, and an author gets none of them',
    scenario: 'welcome · none; Business starter · none',
    proof: [
      {
        test: 'tests/e2e/menu.mjs',
        kind: 'e2e',
        step: 'Settings… and Help are offered, and Reload and the developer tools only in Developer mode'
      },
      { test: 'tests/unit/app-menu.test.ts', kind: 'unit' }
    ],
    gaps: [{ missing: 'The items are Electron roles; no test chooses them', owner: 'desktop' }]
  },
  {
    id: 'desktop.updates',
    area: 'desktop',
    intent: 'Get the newest version of SiteOrigin Studio without downloading an installer myself',
    start: 'The installed app, with a newer version on the release feed',
    routes: [
      'menu:SiteOrigin Studio > Check for Updates…',
      'menu:Help > Check for Updates…',
      'menu:SiteOrigin Studio > Restart to Install Update…',
      'menu:Help > Restart to Install Update…'
    ],
    outcome:
      'The installed app checks the release feed in the background and when asked; a newer version downloads, verified against the feed, with its progress in the menu item and on the Dock or taskbar icon, and once it is ready the app asks to restart to install it (Later leaves Restart to Install Update… in the menu, and macOS installs it at the next quit); Restart Now quits through the ordinary quit, which saves and closes the project first; a check the author asked for says when the app is up to date or what went wrong; a build run from the source and every automated launch never check and never ask',
    scenario: 'welcome · none',
    proof: [
      { test: 'tests/unit/app-updates.test.ts', kind: 'unit' },
      { test: 'tests/unit/app-menu.test.ts', kind: 'unit' }
    ],
    gaps: [
      {
        missing:
          'No test installs a real update: that needs a signed, installed app and a second version on a feed, so the check, download and restart are proven against a stand-in for electron-updater',
        owner: 'desktop'
      }
    ]
  },
  {
    id: 'desktop.help-reader',
    area: 'desktop',
    intent: 'Read how something in Studio works, with no project, account or connection needed',
    start: 'Welcome, a project open, or another computer’s live session',
    routes: ['menu:Help > Studio Help', 'command:studio-help'],
    outcome:
      'The Studio Help dialog lists every topic with its sections under a search field that is ready for typing; typing searches the installed Help once it pauses and lists up to ten matching sections with their article and opening words, counted, or says nothing matches or the search failed with Try again; a result chosen by keyboard or pointer opens at its heading, and Back returns to the query, the result and the place in the list; clearing brings the topics back; a section opens scrolled to its heading with focus there, a link in an article opens its section in the same reader, and Back returns to the place and link it was left from; a website link asks before it opens; a page that is gone, Help that cannot be read and words still in English each say so; Escape or Close returns focus to where the person was, with the project, chats and view unchanged',
    scenario: 'no theme, then a data-only theme · none',
    builds: ['dev', 'packaged'],
    proof: [
      {
        test: 'tests/e2e/no-themes.mjs',
        kind: 'e2e',
        step: 'Help > Studio Help reads a section over Welcome with no theme and AI off, and closing returns to it'
      },
      {
        test: 'tests/e2e/no-themes.mjs',
        kind: 'e2e',
        step: 'Help > Studio Help is the same reader over an open project with AI off, which stays as it was'
      },
      {
        test: 'tests/e2e/no-themes.mjs',
        kind: 'e2e',
        step: 'Studio Help’s search over Welcome with AI off finds a section by keyboard, and Back, Clear and another search keep the place'
      },
      {
        test: 'tests/e2e/no-themes.mjs',
        kind: 'e2e',
        step: 'Studio Help’s search over an open project with AI off finds a section and leaves the project and its selection as they were'
      },
      { test: 'tests/e2e/help-search.mjs', kind: 'e2e', step: 'launching, listing Help and reading articles start no search thread' },
      // Offline in the packaged app, before any theme: a WordPress search opens its section and searches by meaning (#5816).
      { test: 'tests/e2e/packaged.mjs', kind: 'packaged' },
      { test: 'tests/unit/help-artifact-check.test.ts', kind: 'unit' },
      { test: 'tests/unit/help-service.test.ts', kind: 'unit' },
      { test: 'tests/unit/help-reader-browser.test.ts', kind: 'unit' },
      { test: 'tests/unit/help-markdown.test.ts', kind: 'unit' },
      { test: 'tests/unit/open-outline-browser.test.ts', kind: 'unit' },
      { test: 'tests/unit/remote-viewer-browser.test.ts', kind: 'unit' },
      { test: 'tests/unit/app-menu.test.ts', kind: 'unit' }
    ]
  },
  {
    id: 'desktop.help-destinations',
    area: 'desktop',
    intent: 'Go from a Help section to the place it is about, to do it there',
    start: 'Studio Help open at a section, over Welcome, a project or another computer’s live session',
    routes: [
      'dialog:Studio Help › Show the WordPress import guide',
      'dialog:Studio Help › Open WordPress import',
      'dialog:Studio Help › Open Saved versions'
    ],
    outcome:
      'Help gives way to the place the section is about, focused there: on Welcome, More ways to import at its WordPress row; in a project, the whole site’s Import at its WordPress row, or History on its Saved versions tab, the entry being written saved first. A project open read-only still opens its saved versions to look at. Nothing is chosen, imported, saved or restored until the person does it there, and closing returns focus to what opened Help. A live session’s guest, View as, and Import in a project open read-only each say why in place of the button; an import under way, an entry that couldn’t be saved or another dialog say so under it, Help staying as it was; only the destinations Studio knows are ever offered',
    scenario: 'no theme, then a data-only theme · none',
    proof: [
      {
        test: 'tests/e2e/no-themes.mjs',
        kind: 'e2e',
        step: 'Studio Help › Show the WordPress import guide opens Welcome’s guide at WordPress, focused, and chooses no file'
      },
      {
        test: 'tests/e2e/no-themes.mjs',
        kind: 'e2e',
        step: 'Studio Help › Open WordPress import opens Import at WordPress in a project, focused, and chooses no file'
      },
      {
        test: 'tests/e2e/no-themes.mjs',
        kind: 'e2e',
        step: 'Studio Help › Open Saved versions opens History on Saved versions, focused, and saves or restores nothing'
      },
      {
        test: 'tests/e2e/no-themes.mjs',
        kind: 'e2e',
        step: 'Studio Help says why a project open read-only can’t be imported into, and still opens its saved versions'
      },
      { test: 'tests/unit/help-destinations.test.ts', kind: 'unit' },
      { test: 'tests/unit/help-reader-browser.test.ts', kind: 'unit' }
    ]
  },
  {
    id: 'desktop.help-answer-sources',
    area: 'desktop',
    intent: 'Check where an assistant’s answer came from in Studio Help, and go to the place it is about',
    start: 'An answer in Welcome’s chat or a project’s chat that was given from Studio Help',
    routes: [
      'chat:From Studio Help › Read in Studio Help',
      'chat:From Studio Help › Open WordPress import',
      'chat:From Studio Help › Open Saved versions',
      'welcome:From Studio Help › Read in Studio Help',
      'welcome:From Studio Help › Show the WordPress import guide'
    ],
    outcome:
      'Under a finished answer, each Studio Help section the run read and Help still has is a row named by its heading in the editor’s language, which opens Studio Help at that heading, focus back on the row as it closes and the chat where it was; the place a section is about is offered once per answer, as Help’s own button with its checks (Welcome’s guide on Welcome, Import or Saved versions in a project), and a read-only project, View as or a live session says why in its place while the row stays readable. Nothing is chosen, imported or asked of the model; a project’s citations are kept with its conversation and its forks, and a reference that is malformed, forged in Markdown or gone from Help after an update shows nothing',
    scenario: 'no theme, then a data-only theme · local model (scripted)',
    proof: [
      {
        test: 'tests/e2e/no-themes.mjs',
        kind: 'e2e',
        step: 'each Welcome answer cites the section it was given from: it opens Help there, and Welcome’s guide at WordPress'
      },
      {
        test: 'tests/e2e/no-themes.mjs',
        kind: 'e2e',
        step: 'asked in a project how to import from WordPress, the answer cites Help, which opens there, and Import at WordPress'
      },
      {
        test: 'tests/e2e/no-themes.mjs',
        kind: 'e2e',
        step: 'the project answer’s source is kept with the conversation: reopened, it opens Help and Import again, asking nothing'
      },
      { test: 'tests/unit/help-sources-browser.test.ts', kind: 'unit' },
      { test: 'tests/unit/help-tools.test.ts', kind: 'unit' },
      { test: 'tests/unit/conversations.test.ts', kind: 'unit' }
    ]
  },
  {
    id: 'desktop.help',
    area: 'desktop',
    intent: 'Find the SiteOrigin website, report a problem, or say which build is running in a bug report',
    start: 'Welcome or a project open',
    routes: [
      'role:help',
      'menu:Help > SiteOrigin Website',
      'menu:Help > Report a Problem…',
      'menu:Help > Copy Build Details',
      'menu:Help > Show Log File',
      'menu:Help > About SiteOrigin Studio'
    ],
    outcome:
      'The website and the repository’s new-issue form open in the browser through the checked external-link path, with nothing sent for the person; About shows the app’s name, version, commit and build time (in the app menu on macOS, in Help elsewhere, with Copy), and Copy Build Details puts them on the clipboard; Show Log File reveals the log the main process keeps of its errors and warnings, which names the build at each launch',
    scenario: 'welcome · none',
    proof: [
      { test: 'tests/e2e/menu.mjs', kind: 'e2e', step: 'Help: the website link is handed to the desktop' },
      { test: 'tests/e2e/menu.mjs', kind: 'e2e', step: 'Help: Report a Problem opens a new issue on the repository' },
      { test: 'tests/e2e/menu.mjs', kind: 'e2e', step: 'Help: Show Log File reveals the main process log, which names the build' },
      { test: 'tests/e2e/menu.mjs', kind: 'e2e', step: 'Help: About shows the version (Windows and Linux)' },
      { test: 'tests/unit/app-menu.test.ts', kind: 'unit' },
      { test: 'tests/unit/build-info.test.ts', kind: 'unit' },
      { test: 'tests/unit/main-log.test.ts', kind: 'unit' }
    ],
    gaps: [
      {
        missing:
          'Help > About SiteOrigin Studio exists only on Windows and Linux, which local runs do not cover; the macOS About panel is Electron’s own and no test opens it',
        owner: 'desktop'
      },
      {
        missing:
          'Copy Build Details and About’s Copy write the system clipboard, which no test chooses so a run never replaces the person’s clipboard; the text they copy is unit-tested',
        owner: 'desktop'
      },
      { missing: 'The website link is chosen only from Welcome', owner: 'desktop' }
    ]
  },
  {
    id: 'desktop.mac-text',
    area: 'desktop',
    intent: 'Use macOS text services: smart quotes and dashes, text replacement, speech, paste and match style',
    start: 'macOS, typing in a field',
    routes: [
      'menu:Edit > Paste and Match Style',
      'role:showSubstitutions',
      'role:toggleSmartQuotes',
      'role:toggleSmartDashes',
      'role:toggleTextReplacement',
      'role:startSpeaking',
      'role:stopSpeaking'
    ],
    outcome: 'The system’s own text services act on the focused field',
    scenario: 'none',
    platforms: ['darwin'],
    proof: [],
    gaps: [{ missing: 'These Edit menu items are macOS roles Electron supplies; no test chooses them', owner: 'desktop' }]
  },
  {
    id: 'desktop.spelling',
    area: 'desktop',
    intent: 'Correct a misspelled word from a right-click',
    start: 'Business site, a misspelling typed in an Inspector field or in copy being edited on the canvas',
    routes: [
      'writing:<suggestion>',
      'writing:No spelling suggestions',
      'writing:Cut',
      'writing:Copy',
      'writing:Paste',
      'writing:Select All'
    ],
    outcome:
      'The right-click offers the suggestions before Cut, Copy, Paste and Select All; choosing one corrects the word, Edit › Undo and Redo move it like typing, the correction saves and undoing the project takes it back; formatting in bold rich text is kept; a right-click on a section still opens its element actions',
    scenario: 'Business starter · none',
    proof: [
      { test: 'tests/e2e/spelling.mjs', kind: 'e2e', step: 'an inspector field offers the suggestions for a misspelled word' },
      {
        test: 'tests/e2e/spelling.mjs',
        kind: 'e2e',
        step: 'choosing a suggestion corrects the field, and Edit → Undo and Redo move it like typing'
      },
      { test: 'tests/e2e/spelling.mjs', kind: 'e2e', step: 'the correction saves, and undoing the project takes it back' },
      { test: 'tests/e2e/spelling.mjs', kind: 'e2e', step: 'a correction inside bold rich text keeps its formatting' },
      { test: 'tests/e2e/spelling.mjs', kind: 'e2e', step: 'a right-click on a section still opens its element actions' },
      { test: 'tests/unit/writing-menu.test.ts', kind: 'unit', step: 'says so when a misspelled word has no suggestions' }
    ],
    gaps: [
      {
        missing:
          'The writing menu’s Cut, Copy, Paste and Select All are read but never chosen; No spelling suggestions is a disabled line, checked only in its unit test',
        owner: 'desktop'
      }
    ]
  },
  {
    id: 'desktop.choosers',
    area: 'desktop',
    intent: 'Choose folders and files with the system’s own chooser',
    start: 'Any action that asks for a folder or file',
    routes: ['dialog:System folder chooser', 'dialog:System save chooser'],
    outcome:
      'Each chooser takes the answer set for it and is on the record; one nobody answered is closed at once with a reason and changes nothing, in the packaged app too; links and reveals are recorded, never opened',
    scenario: 'welcome · none; Business starter · none',
    builds: ['dev', 'packaged'],
    proof: [
      {
        test: 'tests/e2e/desktop.mjs',
        kind: 'driver',
        step: 'a chooser nobody answered is closed at once, with a reason, and nothing changes'
      },
      { test: 'tests/e2e/desktop.mjs', kind: 'driver', step: 'every chooser so far is on the record, each taken by the answer set for it' },
      { test: 'tests/e2e/packaged.mjs', kind: 'packaged' },
      { test: 'tests/unit/headless-desktop.test.ts', kind: 'unit' },
      { test: 'tests/unit/driver-desktop.test.ts', kind: 'unit' }
    ]
  },
  {
    id: 'desktop.driver',
    area: 'desktop',
    intent: 'Drive and check SiteOrigin Studio from another program, as an outside tester would',
    start: 'No app running; a client of the test driver or its MCP server',
    routes: ['welcome:New project', 'dialog:New project › Escape'],
    outcome:
      'A session starts headless with its own profile and shares nothing with the next; observations cover the editor and the preview by role and name with stale refs refused; refused input fails with a reason; a client that disappears takes the app and its preview with it; a recorded journey replays in a fresh session',
    scenario: 'welcome · none; business-v1 · none',
    proof: [
      { test: 'tests/e2e/session.mjs', kind: 'driver', step: 'a client starts a session and reads who it is' },
      {
        test: 'tests/e2e/session.mjs',
        kind: 'driver',
        step: 'session B starts clean: no recent project, default settings, no key, no chat, an empty workspace'
      },
      {
        test: 'tests/e2e/session.mjs',
        kind: 'driver',
        step: 'a client that disappears takes its session, the app and its preview with it'
      },
      { test: 'tests/e2e/mcp.mjs', kind: 'driver', step: 'initialize and discover the tools, with nothing launched yet' },
      { test: 'tests/e2e/mcp.mjs', kind: 'driver', step: 'a stale ref is refused with a reason, and a fresh observation recovers' },
      { test: 'tests/e2e/snapshot.mjs', kind: 'driver', step: 'one bounded observation covers the editor and the site in its preview' },
      { test: 'tests/e2e/actions.mjs', kind: 'driver', step: 'what a person could not do fails with a reason, and changes nothing' },
      { test: 'tests/e2e/outcomes.mjs', kind: 'driver', step: 'the edit journey replays in a fresh session, finding its targets again' },
      { test: 'tests/unit/driver-protocol.test.ts', kind: 'unit' },
      { test: 'tests/unit/driver-mcp.test.ts', kind: 'unit' }
    ],
    gaps: [
      {
        missing: 'Most rows here are proven by Playwright scripts rather than through the driver an outside tester uses',
        owner: 'desktop',
        issue: 489
      }
    ]
  }
];

// ---------------------------------------------------------------------------
// Tables
// ---------------------------------------------------------------------------

const cell = (s: string) => s.replace(/\|/g, '\\|').replace(/\n/g, ' ');

/** The list as Markdown: one table per area, then the gaps. */
export function toMarkdown(rows: Interaction[] = INTERACTIONS): string {
  const out = ['# Interaction coverage', '', `${rows.length} user intents. Generated from tests/coverage/interactions.ts.`, ''];
  for (const [area, title] of Object.entries(AREAS) as [Area, string][]) {
    const inArea = rows.filter((r) => r.area === area);
    if (!inArea.length) continue;
    out.push(
      `## ${title}`,
      '',
      '| Intent | Start | Routes | Outcome | Scenario | Applies | Proof | Gaps |',
      '| --- | --- | --- | --- | --- | --- | --- | --- |'
    );
    for (const r of inArea) {
      const applies = `${(r.platforms ?? ['darwin', 'win32', 'linux']).join(', ')}; ${(r.builds ?? ['dev']).join(', ')}`;
      const proof = [...new Set(r.proof.map((p) => `${p.test.replace(/^tests\//, '')} (${p.kind})`))].join('<br>');
      const gaps = (r.gaps ?? []).map((g) => `${g.missing} (${g.issue ? `#${g.issue}` : g.owner})`).join('<br>');
      out.push(
        `| ${[r.intent, r.start, r.routes.map((x) => `\`${x}\``).join(' '), r.outcome, r.scenario, applies, proof, gaps].map(cell).join(' | ')} |`
      );
    }
    out.push('');
  }
  return out.join('\n');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href && process.argv.includes('--markdown'))
  process.stdout.write(`${toMarkdown()}\n`);
