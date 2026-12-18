/**
 * One result envelope from every AI tool (#744): every result the model receives, success or failure, has `ok` and the
 * `revision` it reflects, and every failure an `error` object with a code from one set, a message and `recoverable`.
 * Each tool is called once to succeed and once to fail, directly, and one of each kind of tool through a run too
 * (RUN_CASES). The orchestrator's own refusals (a second change in one step, a tool not offered, a write in a question,
 * a stopped run) are held to it as well.
 */
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import type { AiEvent, ChatContext, ChatMention } from '@shared/api';
import { mentionToken } from '@shared/chat-mentions';
import type { AssetRecord, ElementRef, InstanceNode, ListItem, ProjectState } from '@shared/types';
import { TOOL_ERROR_CODES, type EditOperation } from '@shared/ops';
import type { ComponentPreviewResult, ComponentPreviewStep } from '@shared/component-preview';
import type { PreviewControlResult } from '@shared/preview-control';
import { createStarterState } from '@catalogue/starters';
import { catalogueComponent, listThemes, registerPacks } from '@catalogue/index';
import { P, prop } from '@catalogue/dsl';
import { projectDesign, restorePacks } from './fixtures/packs';
import { TEST_KEY_ID, TEST_KEYS, writeSignedRelease } from './fixtures/installed-release';
import { loadPackDir, type LoadedPack } from '../../src/main/packs/loader';
import { clearPackFiles, registerPackFiles } from '../../src/main/packs/files';
import { trustPackKeyForTests } from '../../src/main/packs/signing';
import { definitionHash } from '@shared/definition-hash';
import { applyOperations, sourceHash } from '@pipeline/apply';
import { installComponent, makeInstance } from '@engine/install';
import { Orchestrator, type AgentImages, type AgentLibrary } from '@agent/orchestrator';
import { buildComponentPackage, preparePackageImport } from '../../src/main/project/component-package';
import type { AgentModelAdapter, CanonicalItem, CanonicalModelRequest, ModelCapabilities, ModelEvent } from '@agent/types';
import { latestSectionRead } from '@agent/section-edit';
import { executeTool, MUTATING_TOOLS, serializeResult, TOOL_ARGS, type ToolHost, type ToolName } from '@agent/tools';
import { newMacroMemory } from '@agent/macros';
import { BRIEF_ACTIONS } from '@agent/brief-tools';
import { TASK_ACTIONS } from '@agent/task-tools';
import { NoteStage, noteToolHost } from '@agent/note-tools';
import type { LiveNote } from '@shared/live/notes';
import { makeNote, notePlace } from '../../src/main/project/notes';
import { applyFailure, MAX_RESULT_CHARS, stamp, toolError, type ToolResult } from '@agent/result';
import { applyContextBudget } from '@agent/budget';
import { ProjectSession } from '../../src/main/project/session';
import type { SourceToolHost } from '@agent/source-tools';
import type { EndpointToolHost } from '@agent/endpoint-tools';
import type { ShopifyToolHost } from '@agent/shopify-tools';
import type { ShopifyBinding, ShopifyConnection } from '@shared/shopify/connection';
import type { WebPageHost, WebPageRead } from '@agent/web-page-tool';
import type { SiteMapRead } from '@agent/site-map-tool';
import type { EndpointFile } from '@shared/endpoints';
import { sourceConversionKey, sourceFingerprint } from '@shared/sources';
import type { WebsitePageResult } from '@shared/website-design';
import { SITEORIGIN_AI_MODEL } from '@shared/siteorigin-ai';
import { createHelpLookup, type HelpLibrary } from '@agent/help-tools';
import { builderHelpTopics } from '@agent/builder-help';
import { readHelpSection } from '@shared/help-docs/reader';
import { searchHelp } from '@shared/help-docs/search';
import { HELP_BUNDLE } from './helpers/help-bundle';

/**
 * Tools a test adds to those a run is offered, so a guard behind them (a write in a question) can be reached, and every
 * outcome a run's calls came to, for one the model never sees (a stopped run sends no further request).
 */
const hooks = vi.hoisted(() => ({ offer: [] as string[], outcomes: [] as Array<{ name: string; content: unknown }> }));
vi.mock('@agent/tools', async (importOriginal) => {
  const mod = await importOriginal<typeof import('@agent/tools')>();
  return {
    ...mod,
    toolsForRun: (opts: Parameters<typeof mod.toolsForRun>[0]) => {
      const r = mod.toolsForRun(opts);
      // Every tool's schema is made again on each call, which costs a run more than anything else: only when asked.
      if (!hooks.offer.length) return r;
      const extra = mod
        .toolDefinitions({ codeEnabled: true, definitionOps: true })
        .filter((t) => hooks.offer.includes(t.name) && !r.tools.some((x) => x.name === t.name));
      return { ...r, tools: [...r.tools, ...extra] };
    },
    executeTool: async (...args: Parameters<typeof mod.executeTool>) => {
      const out = await mod.executeTool(...args);
      hooks.outcomes.push({ name: args[0], content: out.content });
      return out;
    }
  };
});

const dirs: string[] = [];
const removing: Array<Promise<unknown>> = [];
afterAll(() => Promise.all(removing.splice(0)));
afterEach(() => {
  // Removed off the main thread, while the next test runs: a project's generated site is many files.
  for (const d of dirs.splice(0)) removing.push(rm(d, { recursive: true, force: true, maxRetries: 3 }).catch(() => undefined));
  hooks.offer = [];
  hooks.outcomes = [];
});

/**
 * Studio 1.0.0 and 1.1.0 (#5353), Foundation's sections under another identity and the newer with another base
 * stylesheet: a case moves a site from one to the other. Registered for that case alone.
 */
let studio: Promise<{ n: LoadedPack; next: LoadedPack }> | undefined;
let studioLoaded = false;
const studioReleases = () =>
  (studio ??= (async () => {
    const root = mkdtempSync(join(tmpdir(), 'so-envelope-studio-'));
    dirs.push(root);
    const load = async (version: string, css: string) => {
      const { dir } = writeSignedRelease(join(root, version), 'studio', version, undefined, (base) => ({
        baseCss: `${base.baseCss ?? ''}${css}`
      }));
      const untrust = trustPackKeyForTests(TEST_KEY_ID, TEST_KEYS.publicKey);
      try {
        return await loadPackDir(dir, { dir: join(dir, '..'), source: 'user' }, new Set());
      } finally {
        untrust();
      }
    };
    return { n: await load('1.0.0', ''), next: await load('1.1.0', '\n/* studio 1.1.0 */\n') };
  })());
afterEach(async () => {
  if (!studioLoaded) return;
  studioLoaded = false;
  clearPackFiles();
  await restorePacks();
});

const HEADER = catalogueComponent('foundation', 'shell.header')!.id;
/** The theme's table, installed in the project (project()): the copied component a message attaches (#3476). */
const ATTACHED = { definitionId: catalogueComponent('foundation', 'data.table')!.id, label: 'Table' };
const photoBytes = readFileSync('tests/fixtures/sample-photos/kitchen.jpg');
const PHOTO: AssetRecord = {
  id: 'a_kiln',
  name: 'Kiln',
  file: 'static/assets/kiln-1a2b3c4d.jpg',
  mime: 'image/jpeg',
  bytes: photoBytes.length,
  width: 1536,
  height: 1024,
  hash: createHash('sha256').update(photoBytes).digest('hex'),
  kind: 'image',
  createdAt: '2026-01-01T00:00:00.000Z'
};

/**
 * The business starter with something for every tool: a library image, a code component, a blog, a table on Home, a
 * header older than the theme's (so it has an update to take) and a managed Split hero of the project's own, to be
 * edited everywhere (Foundation's hero is a code component, which the design tools do not edit).
 */
function project(): { state: ProjectState; note: string; design: string } {
  let s = structuredClone(createStarterState('business', 'Envelope', false));
  s.assets.assets[PHOTO.id] = PHOTO;
  const header = s.components[HEADER];
  delete (header.properties as Record<string, unknown>).ctaStyle;
  delete (s.site.shell.header.nodes[s.site.shell.header.rootIds[0]] as InstanceNode).props.ctaStyle;
  s.themeLock.components[HEADER].hash = definitionHash(header);
  const home = s.pages[s.site.homePageId];
  const table = makeInstance(s.components[installComponent(s, 'data.table')]);
  home.nodes[table.id] = table;
  home.rootIds.push(table.id);
  const design = projectDesign(s, {
    componentId: 'project.split-hero',
    name: 'Split hero',
    properties: {
      heading: P.str('Heading', 'Thoughtful work'),
      lead: P.text('Supporting text', 'We help small teams.'),
      primaryLabel: P.str('Primary button label', 'Start a project'),
      primaryLink: P.link('Primary button link'),
      secondaryLabel: P.str('Secondary button label', 'See our work'),
      secondaryLink: P.link('Secondary button link')
    },
    parts: {
      root: { nodeId: 'root', label: 'Section', styleControls: ['paddingBlock', 'background'] },
      heading: { nodeId: 'heading', label: 'Heading' },
      lead: { nodeId: 'lead', label: 'Supporting text' }
    },
    variantAxes: {
      tone: {
        label: 'Tone',
        default: 'default',
        options: {
          default: { label: 'Default' },
          muted: { label: 'Soft background', styles: { root: { base: { background: { token: 'color.surface-alt' } } } } }
        }
      }
    },
    build: (b) =>
      b.el('root', 'section', { name: 'Section' }, [
        b.el('content', 'div', { name: 'Content' }, [
          b.text('heading', 'h1', prop('heading'), { name: 'Heading', when: prop('heading') }),
          b.text('lead', 'p', prop('lead'), { name: 'Supporting text', when: prop('lead') }),
          b.el('actions', 'div', { name: 'Actions', collapseEmpty: true }, [
            b.link('primary', prop('primaryLink'), prop('primaryLabel'), 'primary', { name: 'Primary button', when: prop('primaryLabel') }),
            b.link('secondary', prop('secondaryLink'), prop('secondaryLabel'), 'secondary', {
              name: 'Secondary button',
              when: prop('secondaryLabel')
            })
          ])
        ])
      ])
  }).id;
  const made = applyOperations(s, [
    { type: 'component.createCode', name: 'Note', source: '<p>x</p>\n', properties: {} },
    { type: 'collection.create', collectionId: 'posts' },
    {
      type: 'entry.create',
      collectionId: 'posts',
      entryId: 'en_spring',
      title: 'Spring open studio',
      publishedAt: '2027-03-02',
      draft: false,
      body: ['Twenty makers open their doors.']
    },
    {
      type: 'collection.create',
      collectionId: 'staff',
      name: 'Staff',
      kind: 'structured',
      fields: { role: { type: 'string', label: 'Role' } }
    },
    {
      type: 'source.upsert',
      sourceId: 'team-api',
      name: 'Team API',
      adapter: 'rest',
      collectionId: 'staff',
      config: { url: 'https://api.example.test/team' }
    }
  ] as EditOperation[]);
  s = made.state;
  const note = (made.results[0] as { definitionId: string }).definitionId;
  return { state: s, note, design };
}

/** Where a tool is offered: the whole site, a question, a selection on Home, a component's design edited everywhere, or the blog's entry layout. */
type Where = 'site' | 'ask' | 'hero' | 'grid' | 'table' | 'design' | 'layout';

/** The project's IDs a case's calls name: a design branch's conversation too, once `prepare` has made one. */
type CaseIds = { note: string; design: string; variation?: string };

interface Case {
  where: Where;
  ok: (s: ProjectState, revision: number, ids: CaseIds) => unknown;
  fail: (s: ProjectState, revision: number, ids: CaseIds) => unknown;
  /** The code a call fails with. */
  code: (typeof TOOL_ERROR_CODES)[number];
  /** A tool only a small model is offered: the run's model has a small window. */
  small?: boolean;
  /** The groups a small run asks for with request_tools before its tool is offered (#5496). */
  groups?: string[];
  /**
   * In a run, the failing call goes in the same step as the one that works, with these arguments when they differ: a
   * tool the success takes out of the next step's offer (the only update done, the scope widened) is still offered.
   */
  sameStep?: { fail?: (s: ProjectState, revision: number, ids: CaseIds) => unknown };
  /** What the project needs first, done as the author would: a change in History for an Undo to take. */
  seed?: (session: ProjectSession) => Promise<unknown>;
  /** What the author asks, for a tool offered only to a request that asks for it (open_page, the brief tool #1407). */
  request?: string;
  /** What the request carries beside its words: a text file it attached, for the tool that reads one (#1925). */
  context?: Partial<ChatContext>;
  /**
   * A tool offered only to the free tier's run in a chat that routes automatically, with a frontier model routing may use
   * (write_component_code, #4923): the run starts on Home, widens to the whole site, and the frontier model answers.
   */
  routed?: { reply: string };
  /**
   * What a run needs made first, by another chat on the project (a design branch for inspect_variation, #5178): the
   * request that names it, what it carries, the IDs its calls read, and the conversation it is sent in.
   */
  prepare?: (
    session: ProjectSession
  ) => Promise<{ request: string; context: Partial<ChatContext>; ids: Partial<CaseIds>; conversation: string }>;
}

/**
 * The web pages the author named (#3270): acme.com and kloof.example.com, as their requests write them. A named page is
 * read as the main process reads it (any other is not found), and inspect_website may open it (#3273).
 */
const webPagesOf = (): WebPageHost => {
  const named = new Set<string>();
  return {
    name: (text) => {
      for (const [url] of text.matchAll(/https:\/\/(?:acme\.com|kloof\.example\.com)\/?/g)) named.add(new URL(url).href);
    },
    named: () => named.size > 0,
    allows: (url) => (URL.canParse(url) && named.has(new URL(url).href) ? new URL(url).href : null),
    read: webPageOf,
    map: siteMapOf,
    grant: () => undefined
  };
};
/** A site the author named (#3282), as the main process maps it: any other is not found. */
const siteMapOf = async (url: string): Promise<SiteMapRead> =>
  url === 'https://acme.com/'
    ? {
        ok: true,
        site: {
          origin: 'https://acme.com',
          title: 'Acme',
          pages: [{ url: 'https://acme.com/', path: '/', title: 'Acme', source: 'nav' }],
          sitemaps: [],
          failed: [],
          offSite: 0,
          partial: null
        }
      }
    : { ok: false, kind: 'failed', message: 'The site could not be found.' };
const webPageOf = async (url: string): Promise<WebPageRead> =>
  url === 'https://acme.com/'
    ? {
        ok: true,
        page: {
          url,
          status: 200,
          title: 'Acme',
          description: '',
          language: 'en',
          canonical: '',
          openGraph: {},
          headings: [],
          navigation: [],
          links: [],
          images: [],
          stylesheets: [],
          fonts: [],
          text: 'Anvils.',
          cutShort: false
        }
      }
    : { ok: false, kind: 'failed', message: 'The site could not be found.' };
/** A public page as inspect_website reads it (#3273), for the author's https://kloof.example.com. */
const inspectedPage = (url: string): WebsitePageResult => ({
  ok: true,
  url,
  status: 200,
  design: {
    title: 'Kloof',
    page: { width: 1280, height: 2000, revealed: 2000 },
    colors: { background: '#ffffff', text: '#222222', primary: '#e4572e', accent: null, links: null, palette: [] },
    fonts: { loaded: [], body: 'Arial', headings: 'Arial' },
    type: { body: null, headings: {} },
    surfaces: [],
    buttons: []
  },
  picture: null,
  notes: []
});

/** A text file attached to the request (#1925), for read_attached_file to read. */
const NOTES_FILE = { id: 'tf_notes1', name: 'notes.md', text: '# Notes\n\nOpening hours: 9 to 5.' };

/** A note pinned on Home (#2000), for the note tools to read and resolve. */
const ENVELOPE_NOTE_ID = 'n-envelope1';
const envelopeNotes = (s: ProjectState): LiveNote[] => [
  {
    id: ENVELOPE_NOTE_ID,
    text: 'Swap the photo',
    authorName: 'Ann',
    authorRole: 'viewer',
    createdAt: 1,
    pageId: s.site.homePageId,
    target: null,
    resolved: false
  }
];
/** The main process's side of the note tools, as an open project with that note answers them. */
const notesOf = (session: ProjectSession) => ({
  list: async () => envelopeNotes(session.state),
  make: (draft: { pageId: string; target: ElementRef | null; text: string }) => {
    const place = notePlace(session.state, draft);
    return typeof place === 'string' ? place : makeNote(draft, place, { name: 'AI', role: 'host' as const });
  }
});

/** The author's own change, for step_history to undo. */
const authorEdit = (session: ProjectSession) =>
  session.apply(
    { operations: [{ type: 'page.update', pageId: session.state.site.homePageId, title: 'Welcome' }] },
    { label: 'Rename Home', source: 'user' }
  );

/** A category the author adds to the blog, for the term tool to rename. */
const addNewsCategory = (session: ProjectSession) =>
  session.apply(
    { operations: [{ type: 'collection.createTerm', collectionId: 'posts', taxonomyId: 'categories', label: 'News', termId: 'news' }] },
    { label: 'Add News', source: 'user' }
  );

/** A saved version, then the author's own change after it, for review_version and restore_version (#1947) to find a difference. */
const savedThenEdited = async (session: ProjectSession) => {
  expect(await session.saveVersion('Launch')).toMatchObject({ ok: true });
  return authorEdit(session);
};

/** The editor's answer to set_preview, as its toolbar would give it at phone width. */
const previewAnswer = async (): Promise<PreviewControlResult> => ({
  now: { width: 390, preset: 'phone', scheme: 'system', mode: 'edit', darkPalette: false },
  changed: ['viewport'],
  refused: []
});

const home = (s: ProjectState) => s.pages[s.site.homePageId];
const rootAt = (s: ProjectState, i: number) => home(s).rootIds.at(i)!;
const onHome = (s: ProjectState) => ({ kind: 'page' as const, id: s.site.homePageId });
const firstItem = (s: ProjectState) => ((home(s).nodes[rootAt(s, 2)] as InstanceNode).props.items as ListItem[])[0].id;

/** A design direction as propose_design_directions takes it (#5179). */
const DIRECTION = (title: string) => ({
  title,
  rationale: 'Why it suits the site.',
  palette: [{ color: '#112233' }, { color: '#f4f1ec', name: 'Paper' }],
  headingFont: 'Inter',
  bodyFont: 'Source Serif 4',
  emphasis: 'A gallery after the hero.'
});

const CASES = {
  read_builder_help: { where: 'ask', ok: () => ({ topic: 'blog' }), fail: () => ({ topic: 'invalid' }), code: 'INVALID_ARGUMENT' },
  search_builder_help: { where: 'ask', ok: () => ({ query: 'import wordpress' }), fail: () => ({ query: ' ' }), code: 'INVALID_ARGUMENT' },
  read_project: { where: 'site', ok: () => ({}), fail: () => ({ sections: ['nope'] }), code: 'INVALID_ARGUMENT' },
  read_page: {
    where: 'site',
    ok: (s) => ({ pageId: s.site.homePageId }),
    fail: () => ({ pageId: 'pg_missing' }),
    code: 'INVALID_ARGUMENT'
  },
  inspect_element: {
    where: 'site',
    ok: (s) => ({ owner: onHome(s), nodeId: rootAt(s, 0) }),
    fail: (s) => ({ owner: onHome(s), nodeId: 'n_missing' }),
    code: 'INVALID_ARGUMENT'
  },
  search_components: {
    where: 'site',
    ok: () => ({ query: 'pricing' }),
    fail: () => ({ query: 'pricing', limit: 99 }),
    code: 'INVALID_ARGUMENT'
  },
  read_component: {
    where: 'site',
    ok: () => ({ componentId: 'features.grid' }),
    fail: () => ({ componentId: 'nothing.here' }),
    code: 'INVALID_ARGUMENT'
  },
  import_remote_image: {
    where: 'site',
    request: 'Put https://kiln.example/logo.png in the library',
    ok: () => ({ url: 'https://kiln.example/logo.png', alt: 'The kiln logo' }),
    fail: () => ({ url: 'file:///etc/logo.png' }),
    code: 'VALIDATION_FAILED'
  },
  search_assets: { where: 'site', ok: () => ({ query: 'kiln' }), fail: () => ({ limit: 0 }), code: 'INVALID_ARGUMENT' },
  // A library picture described for its alt text (#4267), from a question as from an edit: one not in the library is refused.
  describe_image: { where: 'ask', ok: () => ({ assetId: PHOTO.id }), fail: () => ({ assetId: 'a_missing' }), code: 'INVALID_ARGUMENT' },
  // Words across the whole site (#1948): the site's name is found wherever it shows, and replaced in one batch.
  search_site_content: {
    where: 'site',
    request: 'Find Envelope everywhere',
    ok: () => ({ query: 'Envelope' }),
    fail: () => ({ query: '' }),
    code: 'INVALID_ARGUMENT'
  },
  replace_site_text: {
    where: 'site',
    request: 'Replace Envelope with Parcel everywhere',
    ok: () => ({ query: 'Envelope', replacement: 'Parcel' }),
    fail: () => ({ query: 'Envelope', replacement: 'Parcel', matchIds: ['not-a-match'] }),
    code: 'INVALID_ARGUMENT'
  },
  apply_operations: {
    where: 'site',
    ok: (s, revision) => ({
      expectedRevision: revision,
      operations: [{ type: 'page.update', pageId: s.site.homePageId, title: 'Start here' }]
    }),
    fail: (s, revision) => ({
      expectedRevision: revision + 5,
      operations: [{ type: 'page.update', pageId: s.site.homePageId, title: 'Too late' }]
    }),
    code: 'STALE_REVISION'
  },
  read_source: {
    where: 'site',
    ok: (_s, _r, ids) => ({ definitionId: ids.note }),
    fail: () => ({ definitionId: 'def_missing' }),
    code: 'INVALID_ARGUMENT'
  },
  apply_source_patch: {
    where: 'site',
    ok: (s, revision, ids) => ({
      definitionId: ids.note,
      scope: { kind: 'site' },
      expectedRevision: revision,
      expectedHash: sourceHash(s.components[ids.note].source ?? ''),
      edits: [{ find: '<p>', replace: '<p class="note">' }]
    }),
    fail: (_s, revision, ids) => ({
      definitionId: ids.note,
      scope: { kind: 'site' },
      expectedRevision: revision,
      expectedHash: 'sha_stale',
      edits: [{ find: '<p', replace: '<div' }]
    }),
    code: 'STALE_REVISION'
  },
  // A question to the frontier model, with the files it names (frontier-consult.ts); one the project lacks sends nothing.
  consult_frontier: {
    where: 'site',
    ok: () => ({ question: 'Which layout suits three services?', files: ['siteorigin/site.json'] }),
    fail: () => ({ question: 'Which layout suits three services?', files: ['siteorigin/pages/nope.json'] }),
    code: 'INVALID_ARGUMENT'
  },
  write_component_code: {
    where: 'site',
    groups: ['component_source'],
    routed: { reply: 'Done.\n```svelte\n<p class="note">x</p>\n```' },
    ok: (_s, revision, ids) => ({ task: 'Give the paragraph the class note.', definitionId: ids.note, expectedRevision: revision }),
    // A managed component is no project code component: refused before anything is sent.
    fail: (_s, revision, ids) => ({ task: 'Rewrite it.', definitionId: ids.design, expectedRevision: revision }),
    code: 'PATH_DENIED'
  },
  inspect_layout: {
    where: 'site',
    ok: (s) => ({ pageId: s.site.homePageId, viewport: 'phone' }),
    fail: () => ({ pageId: 'pg_missing', viewport: 'phone' }),
    code: 'INVALID_ARGUMENT'
  },
  inspect_component: {
    where: 'site',
    ok: () => ({ componentId: 'features.grid' }),
    fail: () => ({ componentId: 'features.grid', offset: 999 }),
    code: 'INVALID_ARGUMENT'
  },
  validate_project: { where: 'site', ok: () => ({}), fail: () => ({ profile: 'everything' }), code: 'INVALID_ARGUMENT' },
  audit_seo: { where: 'site', ok: () => ({}), fail: () => ({ pageId: 'pg_missing' }), code: 'INVALID_ARGUMENT' },
  audit_performance: { where: 'site', ok: () => ({}), fail: () => ({ offset: -1 }), code: 'INVALID_ARGUMENT' },
  request_clarification: {
    where: 'site',
    ok: () => ({ question: 'Which one?', choices: ['This', 'That'] }),
    fail: () => ({ question: 'Which picture, and may I change more?', widenScope: true, assetIds: [PHOTO.id] }),
    code: 'INVALID_ARGUMENT'
  },
  open_page: {
    where: 'ask',
    request: 'Take me to the Home page',
    ok: (s) => ({ page: s.site.homePageId }),
    fail: () => ({ page: 'Nowhere' }),
    code: 'INVALID_ARGUMENT'
  },
  locate_field: {
    where: 'ask',
    ok: (s) => ({ target: { kind: 'prop', owner: onHome(s), nodeId: rootAt(s, 0), prop: 'heading' } }),
    fail: (s) => ({ target: { kind: 'prop', owner: onHome(s), nodeId: rootAt(s, 0), prop: 'nothing' } }),
    code: 'INVALID_ARGUMENT'
  },
  upsert_page_with_sections: {
    where: 'site',
    ok: () => ({
      slug: 'services',
      title: 'Services',
      sections: [{ componentId: 'intro.page', props: { heading: 'What we do', lead: 'Three clear services.' } }]
    }),
    fail: () => ({
      slug: 'workshops',
      title: 'Workshops',
      sections: [{ componentId: 'features.grid', props: { heading: 'Workshops', items: [{ icon: 'not-an-icon', title: 'Raku' }] } }]
    }),
    code: 'VALIDATION_FAILED'
  },
  update_site_brand: {
    where: 'site',
    ok: () => ({ siteName: 'Riverside Studio' }),
    fail: () => ({ headingFont: 'Comic Sans' }),
    code: 'VALIDATION_FAILED'
  },
  update_page_seo: {
    where: 'site',
    ok: (s) => ({ pageId: s.site.homePageId, description: 'Handmade pots from the river.' }),
    fail: (s) => ({ pageId: s.site.homePageId, socialImage: 'a_missing0' }),
    code: 'VALIDATION_FAILED'
  },
  update_site_seo: {
    where: 'site',
    ok: () => ({ language: 'en-NZ' }),
    fail: () => ({ socialImage: 'a_missing0' }),
    code: 'VALIDATION_FAILED'
  },
  update_archive_seo: {
    where: 'site',
    ok: () => ({ collectionId: 'posts', description: 'Notes from the studio.' }),
    fail: () => ({ collectionId: 'nothing', description: 'Notes.' }),
    code: 'VALIDATION_FAILED'
  },
  // A small model's page and redirect tools (#1909, #1950): a large one sends page.* and redirect.* as operations.
  delete_page: {
    where: 'site',
    small: true,
    groups: ['page_manage'],
    seed: (session) =>
      session.apply(
        { operations: [{ type: 'page.create', title: 'Old offer', route: '/old-offer/' }], expectedRevision: session.revision },
        { label: 'Add page' }
      ),
    ok: () => ({ pageId: '/old-offer/' }),
    fail: () => ({ pageId: '/nothing-here/' }),
    code: 'VALIDATION_FAILED'
  },
  manage_pages: {
    where: 'site',
    small: true,
    groups: ['page_manage'],
    ok: () => ({ action: 'duplicate', pageId: '/' }),
    fail: () => ({ action: 'duplicate', pageId: '/nothing-here/' }),
    code: 'VALIDATION_FAILED'
  },
  manage_redirects: {
    where: 'site',
    small: true,
    groups: ['seo'],
    ok: () => ({ action: 'add', from: '/old-home/', to: '/' }),
    fail: () => ({ action: 'remove', from: '/never-kept/' }),
    code: 'INVALID_ARGUMENT'
  },
  upsert_managed_component: {
    where: 'site',
    ok: () => ({ name: 'Card', nodes: [{ kind: 'element', id: 'root', tag: 'div' }] }),
    fail: () => ({ name: 'Banner', nodes: [{ kind: 'element', id: 'root', children: ['gone'] }] }),
    code: 'VALIDATION_FAILED'
  },
  list_collection_entries: {
    where: 'site',
    ok: () => ({ collectionId: 'posts' }),
    fail: () => ({ collectionId: 'nothing' }),
    code: 'VALIDATION_FAILED'
  },
  read_collection_entry: {
    where: 'site',
    ok: () => ({ collectionId: 'posts', entryId: 'en_spring' }),
    fail: () => ({ collectionId: 'posts', entryId: 'en_gone' }),
    code: 'VALIDATION_FAILED'
  },
  upsert_collection_entry: {
    where: 'site',
    ok: () => ({ collectionId: 'posts', entryId: 'en_spring', excerpt: 'Twenty makers open their doors.' }),
    fail: () => ({ collectionId: 'posts', entryId: 'en_spring', publishedAt: 'April 1st' }),
    code: 'VALIDATION_FAILED'
  },
  reorder_collection_entries: {
    where: 'site',
    ok: () => ({ collectionId: 'posts', entryIds: ['en_spring'] }),
    fail: () => ({ collectionId: 'posts', entryIds: ['en_gone'] }),
    code: 'VALIDATION_FAILED'
  },
  update_collection_term: {
    where: 'site',
    seed: addNewsCategory,
    ok: () => ({ collectionId: 'posts', taxonomyId: 'categories', termId: 'news', action: 'rename', label: 'Studio news' }),
    fail: () => ({ collectionId: 'posts', taxonomyId: 'categories', termId: 'gone', action: 'remove' }),
    code: 'VALIDATION_FAILED'
  },
  define_collection: {
    where: 'site',
    ok: () => ({
      action: 'create',
      collectionId: 'team',
      name: 'Team',
      kind: 'structured',
      fields: [{ name: 'role', type: 'string', label: 'Role' }]
    }),
    fail: () => ({ action: 'update', collectionId: 'posts', fields: [{ name: 'level', type: 'enum' }] }),
    code: 'VALIDATION_FAILED'
  },
  connect_collection_list: {
    where: 'site',
    ok: (s) => ({
      owner: onHome(s),
      nodeId: rootAt(s, 2),
      prop: 'items',
      query: { collectionId: 'posts', limit: 3 },
      fields: [
        { itemField: 'title', entryField: 'title' },
        { itemField: 'description', entryField: 'excerpt' }
      ]
    }),
    fail: (s) => ({ owner: onHome(s), nodeId: 'n_missing', prop: 'items', query: { collectionId: 'posts' } }),
    code: 'VALIDATION_FAILED'
  },
  inspect_source_sample: {
    where: 'site',
    ok: () => ({ sourceId: 'team-api' }),
    fail: () => ({ sourceId: 'nothing' }),
    code: 'INVALID_ARGUMENT'
  },
  write_source_converter: {
    where: 'site',
    ok: () => ({ sourceId: 'team-api', mapping: { externalId: 'uuid', title: 'headline', values: [{ field: 'role', path: 'job' }] } }),
    fail: () => ({ sourceId: 'team-api', mapping: { title: 'headline' }, converter: 'export function convert(items) { return items; }' }),
    code: 'INVALID_ARGUMENT'
  },
  connect_external_source: {
    where: 'site',
    request: 'Connect the Posts collection to my JSON feed',
    ok: () => ({ collectionId: 'posts', adapter: 'rest', settings: { url: 'https://feed.example.test/posts.json' } }),
    fail: () => ({ collectionId: 'nothing', adapter: 'rest', settings: { url: 'https://feed.example.test/posts.json' } }),
    code: 'INVALID_ARGUMENT'
  },
  sync_external_source: {
    where: 'site',
    request: 'Sync the Team API source now',
    ok: () => ({ sourceId: 'team-api' }),
    fail: () => ({ sourceId: 'nothing' }),
    code: 'INVALID_ARGUMENT'
  },
  // Removed, the project has no source left to offer it for: the failure goes in the same step.
  remove_external_source: {
    where: 'site',
    request: 'Remove the Team API source',
    ok: () => ({ sourceId: 'team-api' }),
    fail: () => ({ sourceId: 'nothing' }),
    code: 'INVALID_ARGUMENT',
    sameStep: {}
  },
  update_project_brief: {
    where: 'site',
    request: 'Add to my project brief notes that we specialise in historic limestone estates.',
    ok: () => ({ action: 'add_note', text: 'We specialise in historic limestone estates.' }),
    fail: () => ({ action: 'add_note', text: ' ' }),
    code: 'INVALID_ARGUMENT'
  },
  update_project_tasks: {
    where: 'site',
    request: 'Add a task to the project to-do list to replace the placeholder quotes.',
    ok: () => ({ changes: [{ action: 'add', title: 'Replace the placeholder quotes' }] }),
    fail: () => ({ changes: [{ action: 'add', title: '   ' }] }),
    code: 'INVALID_ARGUMENT'
  },
  read_site_authors: { where: 'site', ok: () => ({}), fail: () => ({ authorId: 'au_nobody1' }), code: 'INVALID_ARGUMENT' },
  update_site_authors: {
    where: 'site',
    ok: () => ({ name: 'Ana Ruiz', role: 'Editor' }),
    fail: () => ({ authorId: 'au_nobody1', name: 'Ana Ruiz' }),
    code: 'INVALID_ARGUMENT'
  },
  read_layout: { where: 'layout', ok: () => ({}), fail: () => ({ nodeId: 'n_missing' }), code: 'INVALID_ARGUMENT' },
  edit_collection_layout: {
    where: 'site',
    ok: (_s, revision) => ({
      owner: { kind: 'template', id: 'posts' },
      expectedRevision: revision,
      action: 'edit',
      operations: [{ type: 'node.insert', primitive: 'paragraph', text: 'Written by the studio' }]
    }),
    fail: (_s, revision) => ({
      owner: { kind: 'template', id: 'posts' },
      expectedRevision: revision + 5,
      action: 'edit',
      operations: [{ type: 'node.insert', primitive: 'paragraph', text: 'Too late' }]
    }),
    code: 'STALE_REVISION'
  },
  update_theme_component: {
    where: 'site',
    ok: () => ({ definitionId: HEADER }),
    fail: () => ({ definitionId: 'proj.nothing-abcde' }),
    code: 'INVALID_ARGUMENT',
    sameStep: { fail: () => ({ definitionId: HEADER }) }
  },
  update_theme_release: {
    where: 'site',
    ok: () => ({ version: '1.1.0' }),
    fail: () => ({ version: '9.9.9' }),
    code: 'INVALID_ARGUMENT',
    // A site on Studio 1.0.0, switched to it as the author would, with 1.1.0 installed since and 1.0.0 kept (#5353).
    seed: async (session) => {
      const { n, next } = await studioReleases();
      const others = listThemes().filter((p) => p.id !== 'studio');
      studioLoaded = true;
      registerPacks([...others, n.pack]);
      registerPackFiles('studio', n.files, n.pack.digest, true);
      const r = await session.apply({ operations: [{ type: 'theme.apply', themeId: 'studio' }] }, { label: 'Switch to Studio' });
      if (!r.ok) throw new Error(r.error?.message ?? 'Studio did not apply');
      registerPacks([...others, next.pack], [n.pack]);
      registerPackFiles('studio', next.files, next.pack.digest, true);
      registerPackFiles('studio', n.files, n.pack.digest, false);
    }
  },
  move_section: {
    where: 'site',
    ok: (s) => ({ nodeId: rootAt(s, 0), after: 'end' }),
    fail: (s) => ({ nodeId: rootAt(s, 0), after: 'end' }),
    code: 'STALE_REVISION'
  },
  add_section: {
    where: 'site',
    ok: () => ({ componentId: 'faq.list', props: { heading: 'Visiting the workshop' } }),
    fail: () => ({ componentId: 'faq.list', props: { heading: 'Needs a fresh read' } }),
    code: 'STALE_REVISION'
  },
  edit_section: {
    where: 'site',
    ok: (s) => ({ nodeId: rootAt(s, 0), action: 'set', field: 'heading', text: 'Thoughtful spaces' }),
    fail: (s) => ({ nodeId: rootAt(s, 0), action: 'set', field: 'heading', text: 'Needs a fresh read' }),
    code: 'STALE_REVISION'
  },
  set_selected_style: {
    where: 'hero',
    ok: () => ({ partId: 'heading', property: 'color', value: '#226688' }),
    fail: () => ({ property: 'color', value: 'neither' }),
    code: 'INVALID_ARGUMENT'
  },
  set_selected_text: {
    where: 'hero',
    ok: () => ({ field: 'heading', text: 'Thoughtful spaces' }),
    fail: () => ({ field: 'headingLevel', text: 'h3' }),
    code: 'VALIDATION_FAILED'
  },
  update_selected_props: {
    where: 'hero',
    ok: () => ({ props: { heading: 'Thoughtful spaces' } }),
    fail: () => ({ props: { nothing: 'here' } }),
    code: 'VALIDATION_FAILED'
  },
  edit_selected_list: {
    where: 'grid',
    ok: (s) => ({ prop: 'items', action: 'update', itemId: firstItem(s), fields: { title: 'Renamed' } }),
    fail: () => ({ prop: 'items', action: 'update', itemId: 'item_gone', fields: { title: 'Nowhere' } }),
    code: 'VALIDATION_FAILED'
  },
  edit_selected_table: {
    where: 'table',
    ok: () => ({ prop: 'table', action: 'setCell', rowId: 'row_2', columnId: 'col_time', value: '19:00' }),
    fail: () => ({ prop: 'table', action: 'removeRow', rowId: 'row_gone' }),
    code: 'INVALID_ARGUMENT'
  },
  style_selected_element: {
    where: 'hero',
    ok: () => ({ partId: 'root', scope: 'phone', styles: [{ property: 'paddingBlock', value: { token: 'space.lg' } }] }),
    fail: () => ({ partId: 'root', scope: 'base', styles: [{ property: 'nothing', value: 1 }] }),
    code: 'VALIDATION_FAILED'
  },
  request_wider_scope: {
    where: 'hero',
    ok: () => ({ question: 'May I change the rest of the page too?' }),
    fail: () => ({ question: '' }),
    code: 'INVALID_ARGUMENT',
    sameStep: {}
  },
  edit_definition_node: {
    where: 'design',
    ok: () => ({ nodeId: 'lead', content: { tag: 'h3' } }),
    fail: () => ({ nodeId: 'node_gone', content: { tag: 'h3' } }),
    code: 'VALIDATION_FAILED'
  },
  bind_definition_field: {
    where: 'design',
    ok: () => ({ nodeId: 'actions', field: 'when', binding: null }),
    fail: () => ({ nodeId: 'heading', field: 'text', binding: { $prop: 'nothing' } }),
    code: 'INVALID_ARGUMENT'
  },
  manage_component_prop: {
    where: 'design',
    ok: () => ({ change: { action: 'add', prop: 'badge', label: 'Badge', type: 'string', default: 'New' } }),
    fail: () => ({ change: { action: 'remove', prop: 'nothing' } }),
    code: 'VALIDATION_FAILED'
  },
  manage_component_state: {
    where: 'design',
    ok: () => ({ change: { action: 'add', state: 'plan', label: 'Plan', type: 'enum', options: ['monthly', 'annual'] } }),
    fail: () => ({ change: { action: 'remove', state: 'nothing' } }),
    code: 'VALIDATION_FAILED'
  },
  set_component_placement: {
    where: 'design',
    ok: () => ({ insertAs: 'element' }),
    fail: () => ({ insertAs: 'sidebar' }),
    code: 'INVALID_ARGUMENT'
  },
  style_definition_element: {
    where: 'design',
    ok: () => ({ partId: 'root', scope: 'phone', styles: [{ property: 'paddingBlock', value: { token: 'space.lg' } }] }),
    fail: () => ({ partId: 'nothing', scope: 'base', styles: [{ property: 'gap', value: { token: 'space.lg' } }] }),
    code: 'VALIDATION_FAILED'
  },
  add_definition_variant: {
    where: 'design',
    ok: () => ({ axis: 'tone', option: 'bold', label: 'Bold' }),
    fail: () => ({ axis: 'tone', option: 'muted', label: 'Muted again' }),
    code: 'VALIDATION_FAILED'
  },
  insert_definition_node: {
    where: 'design',
    ok: () => ({ parentId: 'content', primitive: 'paragraph', text: 'Made by hand' }),
    fail: () => ({ parentId: 'heading', primitive: 'icon' }),
    code: 'VALIDATION_FAILED'
  },
  remove_definition_node: {
    where: 'design',
    ok: () => ({ nodeId: 'secondary' }),
    fail: () => ({ nodeId: 'node_gone' }),
    code: 'VALIDATION_FAILED'
  },
  set_preview: { where: 'ask', ok: () => ({ viewport: 'phone' }), fail: () => ({}), code: 'INVALID_ARGUMENT' },
  // Asked in so many words: a "go on" carries on a request, and never steps History again (#2012).
  step_history: {
    where: 'site',
    seed: authorEdit,
    request: 'Undo my last change',
    ok: () => ({ direction: 'undo' }),
    fail: () => ({ direction: 'sideways' }),
    code: 'INVALID_ARGUMENT'
  },
  // More tools for a request (#2342): only a group the step offered opens.
  request_tools: {
    where: 'ask',
    request: 'What is on the home page?',
    ok: () => ({ groups: ['download'] }),
    fail: () => ({ groups: ['nothing'] }),
    code: 'INVALID_ARGUMENT'
  },
  open_in_editor: {
    where: 'ask',
    request: 'Open Site Styles',
    ok: () => ({ view: 'site_styles' }),
    fail: () => ({ view: 'entry', target: 'Nowhere at all' }),
    code: 'INVALID_ARGUMENT'
  },
  fetch_web_page: {
    where: 'ask',
    request: 'What do https://acme.com/ and https://acme.com/gone say?',
    ok: () => ({ url: 'https://acme.com/' }),
    fail: () => ({ url: 'https://acme.com/gone' }),
    code: 'VALIDATION_FAILED'
  },
  map_website: {
    where: 'ask',
    request: 'Which pages do https://acme.com/ and https://gone.com/ have?',
    ok: () => ({ url: 'https://acme.com/', exclude: ['/forums/'] }),
    fail: () => ({ url: 'https://gone.com/' }),
    code: 'VALIDATION_FAILED'
  },
  read_attached_file: {
    where: 'ask',
    context: { textFiles: [NOTES_FILE] },
    ok: () => ({ fileId: NOTES_FILE.id }),
    fail: () => ({ fileId: 'tf_missing' }),
    code: 'INVALID_ARGUMENT'
  },
  // A design branch the request names, read as it saved it (#5178); one it does not name is out of reach.
  inspect_variation: {
    where: 'site',
    prepare: async (session) => {
      const { root, variation } = await variationOf(session);
      const mention: ChatMention = { kind: 'conversation', conversationId: variation, label: 'Editorial Dark' };
      return {
        request: `Bring in the colours of ${mentionToken(mention)}`,
        context: { mentions: [mention] },
        ids: { variation },
        conversation: root
      };
    },
    ok: (_s, _r, ids) => ({ conversationId: ids.variation ?? VARIATION_ID, read: 'tokens', tokenIds: ['color.brand'] }),
    fail: () => ({ conversationId: 'c_unnamed', read: 'tokens' }),
    code: 'SCOPE_MISMATCH'
  },
  // A file the author asked to save (#1926), made from a question as from an edit: JSON that does not parse is refused.
  inspect_website: {
    where: 'ask',
    request: 'What colours does https://kloof.example.com use?',
    ok: () => ({ url: 'https://kloof.example.com' }),
    fail: () => ({ url: 'https://elsewhere.example.org' }),
    code: 'SCOPE_MISMATCH'
  },
  create_download: {
    where: 'ask',
    request: 'Export the pages as a JSON file I can download',
    ok: () => ({ filename: 'pages', format: 'json', content: '[{"title":"Home"}]' }),
    fail: () => ({ filename: 'pages', format: 'json', content: '[{"title":' }),
    code: 'INVALID_ARGUMENT'
  },
  // Design directions as cards on the reply (#5179), from a question as from an edit: two with one name are refused.
  propose_design_directions: {
    where: 'ask',
    request: 'Give me two distinct visual directions for this site',
    ok: () => ({ directions: [DIRECTION('Quiet Modernism'), DIRECTION('Warm Craft')] }),
    fail: () => ({ directions: [DIRECTION('Quiet Modernism'), DIRECTION('Quiet Modernism')] }),
    code: 'INVALID_ARGUMENT'
  },
  save_version: {
    where: 'site',
    request: 'Save a version called Before launch',
    ok: () => ({ name: 'Before launch', when: 'now' }),
    fail: () => ({ name: '   ', when: 'now' }),
    code: 'INVALID_ARGUMENT'
  },
  list_versions: {
    where: 'ask',
    seed: (session) => session.saveVersion('Launch'),
    request: 'Which saved versions do I have?',
    ok: () => ({}),
    fail: () => ({ offset: -1 }),
    code: 'INVALID_ARGUMENT'
  },
  review_version: {
    where: 'ask',
    seed: savedThenEdited,
    request: 'What changed since Launch?',
    ok: () => ({ version: 'Launch' }),
    fail: () => ({ version: 'Nowhere' }),
    code: 'INVALID_ARGUMENT'
  },
  restore_version: {
    where: 'site',
    seed: savedThenEdited,
    request: 'Restore the version Launch',
    ok: () => ({ version: 'Launch' }),
    fail: () => ({ version: 'Nowhere' }),
    code: 'INVALID_ARGUMENT'
  },
  list_review_editions: {
    where: 'site',
    request: 'Which client review editions do I have?',
    ok: () => ({}),
    fail: () => 'all of them',
    code: 'INVALID_ARGUMENT'
  },
  capture_review_edition: {
    where: 'site',
    request: 'Capture a client review edition of Home',
    ok: () => ({ routes: ['/'] }),
    fail: () => ({ routes: ['/nowhere/'] }),
    code: 'INVALID_ARGUMENT'
  },
  save_component_to_library: {
    where: 'site',
    request: 'Save the Split hero to my component library',
    ok: (_s, _r, ids) => ({ definitionId: ids.design }),
    fail: () => ({ definitionId: 'def_gone' }),
    code: 'INVALID_ARGUMENT'
  },
  place_attached_component: {
    where: 'site',
    context: { copiedComponent: ATTACHED },
    ok: (s, revision) => ({ expectedRevision: revision, pageId: s.site.homePageId }),
    fail: (_s, revision) => ({ expectedRevision: revision, pageId: 'page_gone' }),
    code: 'INVALID_ARGUMENT'
  },
  insert_saved_component: {
    where: 'site',
    request: 'Insert the saved hero from my library on the home page',
    ok: (s, revision) => ({ savedId: 'saved_hero', digest: SAVED_DIGEST, expectedRevision: revision, pageId: s.site.homePageId }),
    fail: (_s, revision) => ({ savedId: 'saved_hero', digest: SAVED_DIGEST, expectedRevision: revision, pageId: 'page_gone' }),
    code: 'INVALID_ARGUMENT'
  },
  list_notes: {
    where: 'site',
    request: 'Which pinned notes are open?',
    ok: () => ({}),
    fail: () => ({ page: 'pg_missing' }),
    code: 'INVALID_ARGUMENT'
  },
  pin_note: {
    where: 'site',
    request: 'Pin a note on Home: check the prices',
    ok: (s) => ({ page: s.site.homePageId, text: 'Check the prices' }),
    fail: () => ({ page: 'pg_missing', text: 'Check the prices' }),
    code: 'INVALID_ARGUMENT'
  },
  resolve_notes: {
    where: 'site',
    request: 'Resolve the pinned feedback notes',
    ok: () => ({ ids: [ENVELOPE_NOTE_ID] }),
    fail: () => ({ ids: ['n-missing01'] }),
    code: 'INVALID_ARGUMENT'
  },
  // The site's own API endpoints (#1974), as a project with one answers them, offered to a request about them.
  list_endpoints: {
    where: 'site',
    request: 'Which API endpoints does the site have?',
    ok: () => ({}),
    fail: () => ({ file: SEARCH_ENDPOINT }),
    code: 'INVALID_ARGUMENT'
  },
  read_endpoint: {
    where: 'site',
    request: 'Show me the /api/search endpoint',
    ok: () => ({ file: SEARCH_ENDPOINT }),
    fail: () => ({ file: 'src/routes/api/nothing/+server.ts' }),
    code: 'INVALID_ARGUMENT'
  },
  create_endpoint: {
    where: 'site',
    seed: siteRenamed,
    request: 'Add a /api/quote endpoint',
    ok: () => ({ route: '/api/quote', language: 'ts' }),
    fail: () => ({ route: '/api/Not A Route', language: 'ts' }),
    code: 'INVALID_ARGUMENT'
  },
  update_endpoint: {
    where: 'site',
    seed: siteRenamed,
    request: 'Make the /api/search endpoint answer with one result',
    ok: () => ({ file: SEARCH_ENDPOINT, expectedHash: hashOf(SEARCH_CODE), edits: [{ find: '"[]"', replace: '"[1]"' }] }),
    fail: () => ({ file: SEARCH_ENDPOINT, expectedHash: hashOf(SEARCH_CODE), text: 'export const GET = () => new Response("late");' }),
    code: 'STALE_REVISION'
  },
  delete_endpoint: {
    where: 'site',
    seed: siteRenamed,
    request: 'Delete the /api/search endpoint',
    ok: () => ({ file: SEARCH_ENDPOINT, expectedHash: hashOf(SEARCH_CODE) }),
    fail: () => ({ file: 'src/routes/api/nothing/+server.ts', expectedHash: hashOf(SEARCH_CODE) }),
    code: 'INVALID_ARGUMENT'
  },
  declare_endpoint_variables: {
    where: 'site',
    seed: siteRenamed,
    request: 'Declare SEARCH_KEY for the /api/search endpoint',
    ok: () => ({ names: ['SEARCH_KEY'] }),
    fail: () => ({ names: ['VITE_KEY'] }),
    code: 'INVALID_ARGUMENT'
  },
  test_endpoint: {
    where: 'site',
    request: 'Test the /api/search endpoint',
    ok: () => ({ method: 'GET', path: '/api/search?q=chairs' }),
    fail: () => ({ method: 'GET', path: '/api/nothing' }),
    code: 'VALIDATION_FAILED'
  },
  // The site's Shopify store (#3222), offered to a request about it: only a Mock.shop demo, once the author allows it.
  connect_shopify_demo: {
    where: 'site',
    request: 'Connect a Shopify demo store',
    ok: () => ({ store: 'candles.mock.shop' }),
    fail: () => ({ store: 'harbour-lane.myshopify.com' }),
    code: 'INVALID_ARGUMENT'
  },
  list_shopify_catalogue: {
    where: 'ask',
    seed: (session) => shopConnected(session),
    request: 'Which Shopify products does the store have?',
    ok: () => ({ kind: 'product' }),
    fail: () => ({ kind: 'variant' }),
    code: 'INVALID_ARGUMENT'
  },
  bind_shopify_product: {
    where: 'site',
    seed: (session) => shopConnected(session, true),
    request: 'Show the Shopify candle in the hero',
    ok: (s) => ({
      owner: onHome(s),
      nodeId: rootAt(s, 0),
      prop: 'featured',
      connectionId: SHOP.connectionId,
      handle: 'deep-orange-soy-candle'
    }),
    fail: (s) => ({
      owner: onHome(s),
      nodeId: rootAt(s, 0),
      prop: 'featured',
      connectionId: 'shop-gone1',
      handle: 'deep-orange-soy-candle'
    }),
    code: 'STALE_REVISION'
  },
  bind_shopify_collection: {
    where: 'site',
    seed: (session) => shopConnected(session, true),
    request: 'Show the Shopify vessels collection in the hero',
    ok: (s) => ({
      owner: onHome(s),
      nodeId: rootAt(s, 0),
      prop: 'shelf',
      connectionId: SHOP.connectionId,
      id: 'gid://shopify/Collection/616'
    }),
    fail: (s) => ({
      owner: onHome(s),
      nodeId: rootAt(s, 0),
      prop: 'heading',
      connectionId: SHOP.connectionId,
      id: 'gid://shopify/Collection/616'
    }),
    code: 'INVALID_ARGUMENT'
  },
  inspect_unresolved_shopify_bindings: {
    where: 'ask',
    seed: (session) => shopConnected(session, true),
    request: 'Which Shopify products on the site can the store not show?',
    ok: () => ({}),
    fail: () => ({ offset: -1 }),
    code: 'INVALID_ARGUMENT'
  },
  install_shopify_endpoints: {
    where: 'site',
    seed: (session) => shopConnected(session, false, true),
    request: 'Install the Shopify endpoints',
    ok: () => ({}),
    fail: () => ({ store: 'candles.mock.shop' }),
    code: 'INVALID_ARGUMENT'
  }
} satisfies Record<ToolName, Case>;

/** The Candles demo store, as the site is connected to it. */
const SHOP: ShopifyConnection = {
  connectionId: 'shop-env01',
  provider: 'shopify',
  mode: 'mock',
  shopDomain: 'candles.mock.shop',
  apiVersion: '2026-10'
};
/** What the hero showed from a demo the site was switched from. */
const OLD_PRODUCT: ShopifyBinding = {
  kind: 'product',
  connectionId: 'shop-old01',
  id: 'gid://shopify/Product/4444',
  handle: 'deep-orange-soy-candle'
};
const OLD_COLLECTION: ShopifyBinding = {
  kind: 'collection',
  connectionId: 'shop-old01',
  id: 'gid://shopify/Collection/616',
  handle: 'earthen-glow-vessels'
};

/**
 * The site connected to the Candles demo, as the author connects it in Site settings; with `placed`, the hero showing a
 * product and a collection from the demo it was switched from, as a component that shows them keeps them.
 */
async function shopConnected(session: ProjectSession, placed = false, server = false) {
  await session.apply(
    { operations: [{ type: 'shopify.connect', connection: SHOP } as unknown as EditOperation], expectedRevision: session.revision },
    { label: 'Connect the Candles demo' }
  );
  // The endpoints run only on a site with a server.
  if (server) session.state = { ...session.state, site: { ...session.state.site, deployTarget: 'node' } };
  if (!placed) return;
  const s = structuredClone(session.state);
  const hero = home(s).nodes[rootAt(s, 0)] as InstanceNode;
  hero.props = { ...hero.props, featured: { ...OLD_PRODUCT }, shelf: { ...OLD_COLLECTION } };
  session.state = s;
}

/** The main process's side of the Shopify tools (#3222), as the Candles demo store answers them. */
function shopifyOf(): ShopifyToolHost {
  const items = {
    product: [{ id: 'gid://shopify/Product/4444', handle: 'deep-orange-soy-candle', title: 'Deep orange soy candle' }],
    collection: [{ id: 'gid://shopify/Collection/616', handle: 'earthen-glow-vessels', title: 'Earthen glow vessels' }]
  };
  let installed = false;
  const plan = {
    files: [{ file: 'src/routes/api/shopify/products/+server.ts', text: 'export const GET = () => new Response("[]");\n' }],
    variables: ['SHOPIFY_STORE_DOMAIN']
  };
  return {
    testDemo: async (domain) => ({ ok: true, connection: { ...SHOP, shopDomain: domain } }),
    catalogue: async ({ kind }) => ({ ok: true, connectionId: SHOP.connectionId, items: items[kind], after: null }),
    lookup: async ({ kind, connectionId, id, handle }) => {
      const found = items[kind].find((i) => i.id === id || i.handle === handle);
      return found
        ? { ok: true, binding: { kind, connectionId, id: found.id, handle: found.handle }, title: found.title }
        : { ok: false, message: `The store has no ${kind} like that.` };
    },
    endpointsPlan: async () => ({ ok: true, ...(installed ? { files: [], variables: [] } : plan) }),
    installEndpoints: async (asked) => {
      installed = true;
      return { ok: true, files: asked.files.map((f) => f.file), variables: asked.variables };
    },
    changes: () => []
  };
}

/** A document change first, so a file write that reports a revision of its own (none moves it) is told apart. */
function siteRenamed(session: ProjectSession) {
  return session.apply(
    { operations: [{ type: 'site.update', name: 'Riverside Studio' }], expectedRevision: session.revision },
    { label: 'Rename the site' }
  );
}

/** Endpoint tools change project files, never a document: the revision stays as it was. */
const FILE_WRITES = new Set<ToolName>([
  'create_endpoint',
  'update_endpoint',
  'delete_endpoint',
  'declare_endpoint_variables',
  'install_shopify_endpoints'
]);
/** Changes to the pinned notes (#2270): kept with the run's step once it is, so they move no revision and say what they staged. */
const STAGED_WRITES = new Set<ToolName>(['pin_note', 'resolve_notes']);

/** A measured case, as the component preview reports one with nothing wrong. */
const measured = (step: ComponentPreviewStep): ComponentPreviewResult =>
  ({
    state: 'ready',
    width: step.width,
    definitionId: 'x',
    bounds: null,
    text: '',
    report: {
      viewportWidth: step.width,
      issues: [],
      runtimeErrors: [],
      checks: { contrast: { checked: 3, failed: 0, unverified: 0 } },
      gaps: []
    }
  }) as ComponentPreviewResult;

/** The selection each place stands for, as the editor sends it. */
function selectionAt(s: ProjectState, where: Where): ElementRef | null {
  const at = where === 'hero' ? 0 : where === 'grid' ? 2 : where === 'table' ? -1 : null;
  return at === null ? null : { owner: onHome(s), instancePath: [], nodeId: rootAt(s, at) };
}

/** The design branch a direct call of inspect_variation reads (#5178): the project as it is, at a state of its own. */
const VARIATION_ID = 'c_variation';
const pickDocs = (s: ProjectState) => ({
  site: s.site,
  tokens: s.tokens,
  themeLock: s.themeLock,
  pages: s.pages,
  components: s.components
});

/**
 * A conversation forked from another on `session`'s project whose design moved on in its own branch (#5178), a darker
 * brand, made by a chat of its own; the site is given back to the conversation it was forked from afterwards.
 */
async function variationOf(session: ProjectSession): Promise<{ root: string; variation: string }> {
  const idle: Array<() => void> = [];
  const orch = new Orchestrator({
    session: () => session,
    adapter: async () => ({ adapter: new FakeAdapter([]), model: 'fake', provider: 'openai' }),
    emit: () => undefined,
    compileAll: async () => [],
    inspectLayout: async () => ({ issues: [], images: { total: 0, loaded: 0, failed: 0, unverified: 0 } }),
    onBusyChange: (b) => {
      if (!b) idle.splice(0).forEach((done) => done());
    }
  });
  const home = session.state.site.homePageId;
  const ctx: ChatContext = {
    pageId: home,
    pageTitle: 'Home',
    selection: null,
    selectionLabel: null,
    viewport: 1280,
    scope: 'page',
    mode: 'edit'
  };
  const send = async (text: string) => {
    expect(await orch.send(text, ctx)).toMatchObject({ ok: true });
    if (orch.busy) await new Promise<void>((done) => idle.push(done));
  };
  await send('Start the refresh');
  const root = orch.conversation!.id;
  const fork = await orch.forkConversation(root, { title: 'Editorial Dark' });
  await orch.openConversation(fork.id);
  await send('Go darker');
  const set = await session.apply(
    { operations: [{ type: 'token.set', tokenId: 'color.brand', value: '#1f1a17' }] as EditOperation[] },
    { label: 'Editorial Dark' }
  );
  expect(set).toMatchObject({ ok: true });
  await orch.openConversation(root);
  return { root, variation: fork.id };
}

/**
 * One session that the direct calls that change nothing share (readSession), made the first time one asks: its folder
 * goes after the last test.
 */
let shared: ReturnType<typeof sessionFor> | undefined;
const sharedDirs: string[] = [];
afterAll(() => Promise.all(sharedDirs.map((d) => rm(d, { recursive: true, force: true, maxRetries: 3 }))));
function readSession() {
  shared ??= sessionFor(sharedDirs);
  return shared;
}
/** Tools that change no document but leave a run open on the session (as the author's own run saves a version). */
const LEAVES_A_RUN = new Set<ToolName>(['save_version']);

/** The project every test starts from, made once: each session gets a copy of its own. */
let made: ReturnType<typeof project> | undefined;
async function sessionFor(removeAfter = dirs) {
  const dir = mkdtempSync(join(tmpdir(), 'so-envelope-'));
  removeAfter.push(dir);
  made ??= project();
  const { state, note, design } = made;
  return { session: await ProjectSession.create(dir, structuredClone(state)), ids: { note, design } };
}

const SEARCH_ENDPOINT = 'src/routes/api/search/+server.ts';
const SEARCH_CODE = 'export const GET = () => new Response("[]");\n';
function hashOf(text: string) {
  return createHash('sha256').update(text).digest('hex');
}

/** The main process's side of the endpoint tools, as a project with one endpoint answers them (#1974). */
function endpointsOf(): EndpointToolHost {
  const files = new Map([[SEARCH_ENDPOINT, SEARCH_CODE]]);
  const ep = (file: string): EndpointFile => ({
    file,
    route: file.slice('src/routes'.length, file.lastIndexOf('/')),
    language: 'ts',
    methods: ['GET']
  });
  const environment = { variables: [{ name: 'SEARCH_KEY', local: false, declared: true }], declarations: 'managed' as const };
  return {
    list: async () => ({ ok: true, endpoints: [...files.keys()].map(ep), environment }),
    read: async (file) =>
      files.has(file)
        ? { ok: true, text: files.get(file)!, hash: hashOf(files.get(file)!) }
        : { ok: false, message: `${file} is not an endpoint of the site.` },
    check: async () => ({ ok: true, reads: { names: [], unnamed: false } }),
    create: async (route, language, text) => {
      const file = `src/routes${route}/+server.${language}`;
      if (files.has(file)) return { ok: false, message: `${route} already has an endpoint.` };
      files.set(file, text);
      return { ok: true, hash: hashOf(text), endpoint: ep(file) };
    },
    save: async (file, text, expected) => {
      if (hashOf(files.get(file) ?? '') !== expected) return { ok: false, conflict: true, message: `${file} changed since it was read.` };
      files.set(file, text);
      return { ok: true, hash: hashOf(text), endpoint: ep(file) };
    },
    remove: async (file, expected) => {
      if (hashOf(files.get(file) ?? '') !== expected) return { ok: false, conflict: true, message: `${file} changed since it was read.` };
      files.delete(file);
      return { ok: true, file, route: ep(file).route };
    },
    declare: async (names) => ({ ok: true, declared: names, environment }),
    test: async (req) =>
      req.path.startsWith('/api/search')
        ? { ok: true, status: 200, ms: 3, contentType: 'json', bytes: 2, truncated: false, json: true, checks: [] }
        : { ok: false, message: `No endpoint of the site answers at ${req.path}.` },
    changes: () => []
  };
}

/**
 * The main process's side of the source tools, as a source that has one record answers them: a connection asks the
 * author and is tested as sent (#1964), and a sync lands that record as the main process's sync does, under run `runId`.
 */
const sourcesOf = (session: ProjectSession, runId?: string): SourceToolHost => ({
  inspect: async () => ({ ok: true, raw: [{ uuid: 'u1', headline: 'Ana Ruiz', job: 'Potter' }], total: 1 }),
  verify: async (sourceId, change) => {
    const saved = session.state.sources![sourceId];
    const operation = {
      type: 'source.upsert',
      sourceId,
      name: saved.name,
      adapter: saved.adapter,
      collectionId: saved.collectionId,
      config: saved.config,
      ...change
    } as EditOperation;
    return {
      ok: true,
      operation,
      grant: { sourceId, base: sourceFingerprint(saved), change: sourceConversionKey(change) },
      ticket: 't1',
      records: [],
      total: 1,
      created: 1,
      updated: 0,
      unchanged: 0,
      unpublished: 0,
      removed: 0,
      kept: 0
    };
  },
  approve: async () => true,
  connect: async (change, confirm) => {
    const draft = {
      sourceId: change.collectionId,
      name: change.name ?? 'Feed',
      adapter: change.adapter ?? 'rest',
      collectionId: change.collectionId,
      config: change.config ?? {}
    };
    if (
      !(await confirm({
        collection: change.collectionId,
        kind: 'REST / JSON API',
        created: true,
        after: { host: 'feed.example.test', where: String(draft.config.url) },
        secrets: [],
        missing: [],
        changes: []
      }))
    )
      return { ok: false, code: 'declined', message: 'Declined.', recoverable: false };
    const operation = { ...draft, type: 'source.upsert' } as EditOperation;
    return {
      ok: true,
      operation,
      grant: { sourceId: draft.sourceId, base: sourceFingerprint(null), candidate: sourceFingerprint(draft as never) },
      ticket: 'c1',
      sourceId: draft.sourceId,
      isNew: true,
      asked: true,
      records: [],
      total: 1,
      created: 1,
      updated: 0,
      unchanged: 0,
      unpublished: 0,
      removed: 0,
      kept: 0
    };
  },
  approveConnect: async () => true,
  sync: async (sourceId) => {
    const saved = session.state.sources![sourceId];
    const provenance = { en_synced1: { sourceId, externalId: 'u1', syncedAt: '2026-11-01T00:00:00.000Z', contentHash: 'h1' } };
    const r = await session.apply(
      {
        operations: [
          { type: 'entry.create', collectionId: saved.collectionId, entryId: 'en_synced1', title: 'Ana Ruiz' }
        ] as EditOperation[]
      },
      {
        label: `Sync ${saved.name}`,
        source: 'system',
        history: false,
        sourceSync: { sourceId, collectionId: saved.collectionId, provenance },
        stillWanted: () => true,
        ...(runId && session.activeRun?.id === runId ? { runId } : {})
      }
    );
    return r.ok
      ? { ok: true, revision: r.revision, created: 1, updated: 0, unchanged: 0, unpublished: 0, removed: 0, kept: 0, images: 0 }
      : { ok: false, message: r.error?.message ?? 'Not synced.' };
  }
});

const SAVED_DIGEST = 'a'.repeat(24);
/**
 * The main process's side of the personal library (#1970): one saved component, the project's Split hero, inserted as
 * the controller lands one: its package checked and imported with its placement, as run `runId`'s change while it holds
 * the project.
 */
const libraryOf = (session: ProjectSession, design: string): AgentLibrary => ({
  list: async () => [
    {
      id: 'saved_hero',
      digest: SAVED_DIGEST,
      name: 'Saved hero',
      role: 'section',
      kind: 'managed',
      code: false,
      savedAt: '2026-11-01T00:00:00.000Z',
      from: 'Studio'
    }
  ],
  save: async (definitionId) => ({ ok: true, id: 'saved_hero', name: session.state.components[definitionId].name, replaced: false }),
  insert: async (runId, _id, _digest, place, revision) => {
    const { pkg } = await buildComponentPackage(session.dir, session.state, design, 'SiteOrigin Studio test');
    const prepared = await preparePackageImport(session.dir, session.state, pkg, { codeAllowed: true });
    prepared.input.place = { ...place, role: 'section', nodeId: 'n_saved01' };
    const ops: EditOperation[] = [...prepared.assets, { type: 'component.import', importId: prepared.input.id }];
    const run = session.activeRun?.id === runId ? { runId, history: false } : {};
    const r = await session.apply(
      { operations: ops, expectedRevision: revision },
      { label: 'Insert Split hero', source: 'ai', ...run, componentImport: prepared.input }
    );
    if (!r.ok) return { ok: false, message: r.error?.message };
    const last = r.results!.at(-1) as { definitionId?: string; nodeId?: string };
    return {
      ok: true,
      name: 'Split hero',
      definitionId: last.definitionId,
      nodeId: last.nodeId,
      revision: r.revision,
      ops,
      results: r.results
    };
  }
});

/** The main process's side of importing an image from the web (#3272): one that lands as the controller lands one. */
const imagesOf = (session: ProjectSession): AgentImages => ({
  problem: (url) => (url.startsWith('https://') ? null : 'its address is not an http:// or https:// one'),
  add: async (runId, image) => {
    const asset: AssetRecord = {
      ...PHOTO,
      id: 'a_logo',
      name: 'Logo',
      file: 'static/assets/logo-5e6f7a8b.png',
      mime: 'image/png',
      hash: 'logo',
      ...(image.alt ? { altSuggestion: image.alt } : {})
    };
    const ops: EditOperation[] = [{ type: 'asset.add', asset }];
    const r = await session.apply(
      { operations: ops },
      { label: 'Import image', source: 'ai', ...(session.activeRun?.id === runId ? { runId, history: false } : {}) }
    );
    return r.ok ? { ok: true, asset, existing: false, ops } : { ok: false, message: r.error!.message };
  }
});

/** A host like the orchestrator's for a direct call: the session applies, with the call's grant. */
/** Studio Help as the main process binds it (#5810), over the test articles. */
const HELP: HelpLibrary = {
  search: async (query) => searchHelp(HELP_BUNDLE, query),
  read: async (ref, locale) => readHelpSection(HELP_BUNDLE.content, ref, locale)
};

function hostFor(session: ProjectSession, where: Where, design: string): ToolHost {
  const sel = selectionAt(session.state, where);
  const help = createHelpLookup({
    help: HELP,
    locale: 'en',
    signal: new AbortController().signal,
    topics: builderHelpTopics(() => session.state)
  });
  return {
    state: () => session.state,
    revision: () => session.revision,
    help: (name, rawArgs) => help.run(name, rawArgs),
    attachedFile: (id) => (id === NOTES_FILE.id ? NOTES_FILE : null),
    attachedComponent: () => ATTACHED,
    webPages: { read: webPageOf, room: () => 8000, took: () => undefined },
    siteMaps: { map: siteMapOf, grant: () => undefined, room: () => 8000, took: () => undefined },
    // As a run whose author named https://kloof.example.com opens it, and refuses any other page.
    inspectWebsite: async (url) =>
      new URL(url).hostname === 'kloof.example.com'
        ? { result: inspectedPage(url), seesPictures: false, compact: false }
        : { refused: `${url} is not a page the author named.` },
    makeDownload: (f) => ({ ok: true, file: { id: 'gf_envelope', name: f.name, format: f.format, bytes: f.bytes } }),
    // As a run whose request names design branch VARIATION_ID reads it (#5178), and refuses any other.
    variationDocs: async (id) =>
      id === VARIATION_ID
        ? {
            ok: true,
            headStateRef: 's_variation',
            docs: { ...pickDocs(session.state), code: {} }
          }
        : { ok: false, reason: 'not-named' },
    // As a run with an image describer describes a library picture (#4267), and refuses one not in the library.
    describeImage: async (a) =>
      Object.hasOwn(session.state.assets.assets, a.assetId)
        ? { ok: true, description: { kind: 'alt', text: 'A kiln glowing orange' }, by: { provider: 'openai', model: 'gpt-6-luna' } }
        : { ok: false, reason: 'image', message: 'That image is no longer in the library.' },
    // As a teacher run with frontier access asks the model standing in for it (frontier-consult.ts).
    consultFiles: (paths) => {
      const missing = paths.filter((p) => p !== 'siteorigin/site.json');
      return missing.length ? { missing } : { files: paths.map((path) => ({ path, text: JSON.stringify(session.state.site) })) };
    },
    consultFrontier: async () => ({ ok: true, answer: 'Three cards in a row, stacked on phones.' }),
    // As a hosted run beside a frontier model writes code with it (#4923).
    writeComponentCode: async () => ({ ok: true, source: '<p class="note">x</p>\n', note: '', by: 'GPT-6.2 Sol (OpenAI)' }),
    diagnostics: () => session.diagnostics(),
    apply: (operations, expectedRevision, label, key, grants) =>
      session.apply(
        { operations, expectedRevision },
        {
          label,
          source: 'ai',
          idempotencyKey: key,
          ...(grants?.collectionWrite ? { collectionWrite: grants.collectionWrite } : {}),
          ...(grants?.sourceWrite ? { sourceWrite: grants.sourceWrite } : {}),
          ...(grants?.sourceConnect ? { sourceConnect: grants.sourceConnect } : {}),
          ...(grants?.sourceRemove ? { sourceRemove: grants.sourceRemove } : {}),
          ...(grants?.briefWrite ? { briefWrite: grants.briefWrite } : {}),
          ...(grants?.taskWrite ? { taskWrite: grants.taskWrite } : {}),
          ...(grants?.shopifyWrite ? { shopifyWrite: grants.shopifyWrite } : {}),
          ...(grants?.authorWrite ? { authorWrite: grants.authorWrite } : {})
        }
      ),
    briefWrite: () => ({ actions: BRIEF_ACTIONS }),
    taskWrite: () => ({ actions: TASK_ACTIONS }),
    sources: sourcesOf(session),
    endpoints: endpointsOf(),
    shopify: shopifyOf(),
    compileAll: async () => [],
    inspectLayout: async () => ({ issues: [], images: { total: 0, loaded: 0, failed: 0, unverified: 0 } }),
    inspectComponent: async (steps) => steps.map(measured),
    ask: async (_q, choices) => choices[0] ?? 'Yes',
    confirm: async (_q, choices) => choices[0] ?? 'Yes',
    controlPreview: previewAnswer,
    // As a run that has changed nothing steps History (the orchestrator's host holds the run it began).
    stepHistory: async (direction, steps) => {
      if (session.activeRun?.id !== 'run_envelope') await session.beginRun('run_envelope');
      return session.stepHistoryForRun('run_envelope', direction, steps);
    },
    // As a run that has changed nothing saves a version (#1406).
    saveVersion: async (name) => {
      if (session.activeRun?.id !== 'run_envelope') await session.beginRun('run_envelope');
      return session.saveVersionForRun('run_envelope', name);
    },
    // As the author's own run reads and restores saved versions (#1947).
    versions: () => session.versionsInfo(),
    reviewVersion: (id) => session.reviewVersion(id),
    restoreVersion: async (id, _name, review) => {
      if (session.activeRun?.id !== 'run_envelope') await session.beginRun('run_envelope');
      return session.restoreVersionForRun('run_envelope', id, review.revision, {
        files: review.files,
        replaced: review.replaced,
        others: review.others
      });
    },
    // As a run the author asked for a client review edition lists and queues one (#1984).
    reviewEditions: async () => [],
    queueReviewEdition: async (pages, widths) => ({ ok: true, pages, widths }),
    // As the orchestrator opens a group of tools the step offered (#2342): here, a file to download.
    requestTools: (groups) =>
      groups.every((g) => g === 'download')
        ? { ok: true, opened: groups, tools: ['create_download'] }
        : { ok: false, message: `${groups.join(', ')} is not offered to this request.` },
    savedComponents: () => libraryOf(session, design).list(session.state),
    saveToLibrary: (definitionId) => libraryOf(session, design).save(definitionId, () => true),
    importImage: async (image) => {
      const problem = imagesOf(session).problem(image.url);
      const got = problem ? { ok: false as const, message: problem } : await imagesOf(session).add('', image, new AbortController().signal);
      return got.ok
        ? { ...got, revision: session.revision }
        : { ok: false, revision: session.revision, error: { code: 'VALIDATION_FAILED', message: got.message, recoverable: true } };
    },
    insertSaved: (saved, place, revision) =>
      libraryOf(session, design).insert('', saved.id, saved.digest, place, revision, new AbortController().signal),
    // As a run the author asked to work through pinned notes reads, pins and resolves them (#2000).
    notes: noteToolHost({ read: notesOf(session).list, make: notesOf(session).make, stage: new NoteStage(), pin: true, resolve: true }),
    macros: newMacroMemory(),
    selection: () => (sel ? { owner: sel.owner, nodeId: sel.nodeId } : null),
    definitionTarget: () => (where === 'design' ? { definitionId: design } : null),
    selectionLimited: () => !!sel,
    pageLimit: () => null,
    entryLimit: () => null,
    layoutLimit: () => (where === 'layout' ? { owner: { kind: 'template', id: 'posts' }, label: 'the Posts layout' } : null),
    siteWide: () => where === 'site'
  };
}

/**
 * The tools sent through a whole run as well. A run hands every call to executeTool, whose results the direct calls
 * above hold every tool to, and sends the model what it returns: one of each kind of call stands for the rest. A change,
 * a read, a staged note write and a file write; a routed run's frontier model, a design branch another chat made and a
 * failure sent in the same step; a selection, a small model's tool, a component's design and a question; and the run's
 * own History and library.
 */
const RUN_CASES: ToolName[] = [
  'update_site_brand',
  // Answered by the run's own Help lookup (#5810), not the shared tool host.
  'search_builder_help',
  'read_page',
  'pin_note',
  'create_endpoint',
  'write_component_code',
  'inspect_variation',
  'remove_external_source',
  'request_wider_scope',
  'delete_page',
  'edit_definition_node',
  'describe_image',
  'step_history',
  'insert_saved_component'
];

/** The envelope every result has, whichever tool or refusal made it. */
function expectEnvelope(result: unknown, ok: boolean, where: string) {
  const r = result as Record<string, unknown>;
  expect(r.ok, `${where}: ${JSON.stringify(r.error)}`).toBe(ok);
  expect(Number.isInteger(r.revision), `${where}: revision ${JSON.stringify(r.revision)}`).toBe(true);
  if (ok) {
    expect(r.error, where).toBeUndefined();
    return;
  }
  expect(Object.keys(r).sort(), where).toEqual(['error', 'ok', 'revision']);
  const e = r.error as Record<string, unknown>;
  expect(typeof e, where).toBe('object');
  expect(TOOL_ERROR_CODES, `${where}: code ${String(e.code)}`).toContain(e.code);
  expect(typeof e.message === 'string' && e.message.length > 0, where).toBe(true);
  expect(typeof e.recoverable, where).toBe('boolean');
  expect(
    Object.keys(e).every((k) => ['code', 'message', 'recoverable', 'details'].includes(k)),
    where
  ).toBe(true);
}

describe('one result envelope for every tool (#744)', () => {
  it('names every tool the model can be offered', () => {
    expect(Object.keys(CASES).sort()).toEqual(Object.keys(TOOL_ARGS).sort());
  });

  it.each(Object.keys(CASES) as ToolName[])('%s: a direct call succeeds and fails in the envelope', async (name) => {
    const c: Case = CASES[name];
    const { session, ids } =
      MUTATING_TOOLS.has(name as never) || c.seed || LEAVES_A_RUN.has(name) ? await sessionFor() : await readSession();
    // A call on the shared session finds it as it was made: no call before it changed it or left a run open on it.
    expect([session.revision, session.activeRun]).toEqual([0, null]);
    await c.seed?.(session);
    const host = hostFor(session, c.where, ids.design);
    if (name === 'edit_section' || name === 'add_section' || name === 'move_section') {
      const page = home(session.state);
      const args = name === 'edit_section' ? { pageId: page.id, nodeId: page.rootIds[0] } : { pageId: page.id };
      const result = await executeTool('read_page', JSON.stringify(args), host, 'read');
      host.sectionRead = () =>
        latestSectionRead([{ kind: 'tool_result', name: 'read_page', callId: 'read', content: JSON.stringify(result.content) }]);
    }
    const before = session.revision;
    const ok = await executeTool(name, JSON.stringify(c.ok(session.state, session.revision, ids)), host, 'call_ok');
    expect(ok.ok, JSON.stringify(ok.content).slice(0, 400)).toBe(true);
    expectEnvelope(ok.content, true, `${name} ok`);
    // A change lands and reports the revision it made; a read, check or question changes nothing and reports the one
    // it read, with what it found beside it.
    const writes = MUTATING_TOOLS.has(name as never);
    const staged = STAGED_WRITES.has(name);
    expect(!!ok.mutated, `${name} changes the project`).toBe(writes && !staged);
    expect(session.revision).toBe(writes && !FILE_WRITES.has(name) && !staged ? before + 1 : before);
    expect(ok.content.revision).toBe(session.revision);
    if (!writes || staged) expect(Object.keys(ok.content).length, `${name} says what it found`).toBeGreaterThan(2);
    const at = session.revision;
    const bad = await executeTool(name, JSON.stringify(c.fail(session.state, session.revision, ids)), host, 'call_bad');
    expect(bad.ok).toBe(false);
    expectEnvelope(bad.content, false, `${name} fail`);
    expect(bad.content.revision).toBe(at);
    expect(bad.content.ok ? null : bad.content.error.code).toBe(c.code);
    // What the model receives parses back to the same result.
    expect(JSON.parse(serializeResult(bad.content, name))).toEqual(bad.content);
  });

  it.each(RUN_CASES)('%s: a run sends its success and its failure to the model in the envelope', async (name) => {
    const c: Case = CASES[name];
    const { session, ids } = await sessionFor();
    await c.seed?.(session);
    if (name === 'delete_page') {
      // Page removal saves a complete version, including the bytes behind every asset.
      const path = join(session.dir, PHOTO.file);
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, photoBytes);
    }
    const prepared = await c.prepare?.(session);
    Object.assign(ids, prepared?.ids);
    const results = new Map<string, Extract<CanonicalItem, { kind: 'tool_result' }>>();
    const seen = (req: CanonicalModelRequest) => req.items.forEach((i) => i.kind === 'tool_result' && results.set(i.callId, i));
    const offered: string[][] = [];
    const turns: Array<(req: CanonicalModelRequest) => ModelEvent[]> = [
      // The free tier's page run asks to change the whole site first, and the author lets it.
      ...(c.routed ? [() => [call('widen', 'request_clarification', { question: 'Change the whole site?', widenScope: true })]] : []),
      // A small site run asks for the group that brings the tool first (#5496).
      ...(c.groups ? [() => [call('groups', 'request_tools', { groups: c.groups })]] : []),
      (req) => {
        offered.push(req.tools.map((t) => t.name));
        const good: [string, string, unknown] = ['call_ok', name, c.ok(session.state, session.revision, ids)];
        return [
          c.sameStep ? calls(good, ['call_bad', name, (c.sameStep.fail ?? c.fail)(session.state, session.revision, ids)]) : call(...good)
        ];
      },
      (req) => {
        seen(req);
        if (c.sameStep) return finish('Done.');
        offered.push(req.tools.map((t) => t.name));
        return [call('call_bad', name, c.fail(session.state, session.revision, ids))];
      },
      (req) => {
        seen(req);
        return finish('Done.');
      }
    ];
    const caps: Partial<ModelCapabilities> = c.routed
      ? HOSTED_CAPS
      : name === 'set_selected_text' || name === 'set_selected_style' || name === 'read_builder_help' || name === 'search_builder_help'
        ? { toolSelection: 'compact' }
        : c.where === 'design' || c.small
          ? { contextWindowTokens: 48_000, maxOutputTokens: 4000 }
          : {};
    const frontier = c.routed ? new FakeAdapter([() => finish(c.routed!.reply)]) : undefined;
    const { run, orch } = runner(
      session,
      turns,
      caps,
      { library: () => libraryOf(session, ids.design), images: () => imagesOf(session) },
      frontier,
      name === 'delete_page'
    );
    if (prepared) await orch.openConversation(prepared.conversation);
    const sel = selectionAt(session.state, c.where);
    await run(prepared?.request ?? c.request ?? 'Go on', {
      ...(c.routed ? { scope: 'page' as const } : {}),
      selection: sel,
      selectionLabel: sel ? 'the selection' : null,
      ...(c.where === 'design' ? { component: { id: ids.design, name: 'Split hero' } } : {}),
      ...(c.where === 'ask' ? { mode: 'ask' as const } : {}),
      ...(c.where === 'layout' ? { template: { collectionId: 'posts', name: 'Posts' } } : {}),
      ...c.context,
      ...prepared?.context
    });
    // The frontier model wrote once, for the call that works: the one that fails is refused before anything is sent.
    if (frontier) expect(frontier.requests, `${name} asks the frontier model once`).toHaveLength(1);
    // Offered at each call, so each result is the tool's own, never a refusal of a tool the step did not offer.
    for (const tools of offered)
      expect(tools, `${name} is offered ${c.where === 'site' ? 'to a site run' : `with ${c.where}`}`).toContain(name);
    const ok = results.get('call_ok')!;
    const bad = results.get('call_bad')!;
    expect(ok, 'the first result reached the model').toBeDefined();
    expect(bad, 'the second result reached the model').toBeDefined();
    const okBody = JSON.parse(ok.content);
    expectEnvelope(okBody, true, `${name} ok`);
    if (name === 'delete_page') expect((await session.versionsInfo()).list).toHaveLength(1);
    // A change's receipt may be its revision alone; a read, check or question says what it found.
    if (!MUTATING_TOOLS.has(name as never) || STAGED_WRITES.has(name))
      expect(Object.keys(okBody).length, `${name} says what it found`).toBeGreaterThan(2);
    if (FILE_WRITES.has(name) || STAGED_WRITES.has(name))
      expect(okBody.revision, `${name} leaves the revision as it was`).toBe(session.revision);
    else if (MUTATING_TOOLS.has(name as never)) expect(okBody.revision, `${name} reports the revision it made`).toBeGreaterThan(0);
    expect(ok.isError).toBeFalsy();
    const badBody = JSON.parse(bad.content);
    expectEnvelope(badBody, false, `${name} fail`);
    expect(badBody.error.code, badBody.error.message).toBe(c.code);
    expect(bad.isError).toBe(true);
  });
});

class FakeAdapter implements AgentModelAdapter {
  requests: CanonicalModelRequest[] = [];
  constructor(
    private turns: Array<(req: CanonicalModelRequest) => ModelEvent[] | Promise<ModelEvent[]>>,
    private caps: Partial<ModelCapabilities> = {},
    private onTurn?: (n: number) => void
  ) {}
  capabilities() {
    return {
      toolCalling: 'native' as const,
      streaming: true,
      strictSchemas: false,
      parallelToolCalls: true,
      contextWindowTokens: 200000,
      maxOutputTokens: 32000,
      ...this.caps
    } as ModelCapabilities;
  }
  async *streamTurn(req: CanonicalModelRequest, signal: AbortSignal): AsyncIterable<ModelEvent> {
    this.requests.push(structuredClone(req));
    this.onTurn?.(this.requests.length);
    const turn = this.turns.shift();
    for (const ev of turn ? await turn(req) : finish('Done.')) {
      if (signal.aborted) {
        yield { type: 'error', code: 'cancelled', message: 'Canceled' };
        return;
      }
      yield ev;
    }
  }
}

const call = (id: string, name: string, args: unknown): ModelEvent => ({
  type: 'done',
  stopReason: 'tool_use',
  text: '',
  toolCalls: [{ id, name, arguments: JSON.stringify(args) }]
});
const calls = (...list: Array<[string, string, unknown]>): ModelEvent => ({
  type: 'done',
  stopReason: 'tool_use',
  text: '',
  toolCalls: list.map(([id, name, args]) => ({ id, name, arguments: JSON.stringify(args) }))
});
const finish = (text: string): ModelEvent[] => [
  { type: 'text', delta: text },
  { type: 'done', stopReason: 'end', text, toolCalls: [] }
];

/** The free tier's capabilities as its adapter reports them: a known window, the short system message. */
const HOSTED_CAPS: Partial<ModelCapabilities> = {
  contextWindowTokens: SITEORIGIN_AI_MODEL.contextWindow,
  maxOutputTokens: SITEORIGIN_AI_MODEL.maxOutput,
  contextWindowKnown: true,
  prompt: 'minimal',
  toolSelection: 'progressive'
};
const FRONTIER = { provider: 'openai' as const, model: 'gpt-6.2-sol' };

/**
 * A run over `session` with scripted turns; every question is answered with its first choice. With `frontier`, the
 * turns are the free tier's in a chat that routes automatically, and `frontier` is the frontier model routing may use.
 */
function runner(
  session: ProjectSession,
  turns: Array<(req: CanonicalModelRequest) => ModelEvent[] | Promise<ModelEvent[]>>,
  caps: Partial<ModelCapabilities> = {},
  extra: Partial<ConstructorParameters<typeof Orchestrator>[0]> = {},
  frontier?: FakeAdapter,
  confirmRemoval = false
) {
  const adapter = new FakeAdapter(turns, caps);
  const events: AiEvent[] = [];
  /** Waiting for the orchestrator to say it has no request left. */
  const idle: Array<() => void> = [];
  const hosted = { provider: 'siteorigin' as const, model: SITEORIGIN_AI_MODEL.id };
  const orch: Orchestrator = new Orchestrator({
    session: () => session,
    adapter: async (_signal, want) =>
      !frontier
        ? { adapter, model: 'fake', provider: 'openai' }
        : want?.provider === 'openai'
          ? { adapter: frontier, ...FRONTIER }
          : { adapter, ...hosted },
    ...(frontier ? { routes: async () => ({ local: null, hosted, frontier: FRONTIER }) } : {}),
    emit: (e) => {
      events.push(e);
      const waiting = e.kind === 'message' ? e.message?.questions?.at(-1) : undefined;
      if (waiting?.id && waiting.answered === undefined) {
        if (confirmRemoval) expect(waiting.choices).toEqual(['Keep the page', 'Save a version and delete']);
        queueMicrotask(() =>
          orch.answer(e.runId, waiting.id!, confirmRemoval ? 'Save a version and delete' : (waiting.choices?.[0] ?? 'Yes'))
        );
      }
    },
    compileAll: async () => [],
    inspectLayout: async () => ({ issues: [], images: { total: 0, loaded: 0, failed: 0, unverified: 0 } }),
    inspectComponent: async (steps) => steps.map(measured),
    codeEnabled: async () => true,
    onBusyChange: (busy) => {
      if (!busy) idle.splice(0).forEach((done) => done());
    },
    sources: (_signal, runId) => sourcesOf(session, runId),
    endpoints: () => endpointsOf(),
    shopify: () => shopifyOf(),
    webPages: webPagesOf,
    help: { library: HELP, locale: () => 'en' },
    controlPreview: previewAnswer,
    reviewEditions: async () => [],
    captureReviewEdition: async () => ({ ok: false, message: 'Review pages cannot be captured here.' }),
    notes: notesOf(session),
    inspectWebsite: async (url) => inspectedPage(url),
    describer: async () => "GPT-6 Luna, OpenAI's light model, over the internet",
    describeImage: async (s, request) =>
      Object.hasOwn(s.state.assets.assets, request.assetId)
        ? { ok: true, description: { kind: 'alt', text: 'A kiln glowing orange' }, by: { provider: 'openai', model: 'gpt-6-luna' } }
        : { ok: false, reason: 'image', message: 'That image is no longer in the library.' },
    ...extra
  });
  const run = async (text: string, ctx: Partial<ChatContext> = {}) => {
    const r = await orch.send(
      text,
      {
        pageId: session.state.site.homePageId,
        pageTitle: 'Home',
        selection: null,
        selectionLabel: null,
        viewport: 1280,
        ...ctx
      },
      undefined,
      frontier ? { ...hosted, routed: true } : undefined
    );
    expect(r.ok).toBe(true);
    if (orch.busy) await new Promise<void>((done) => idle.push(done));
    return { runId: r.runId!, result: [...events].reverse().find((e) => e.kind === 'message' && e.message?.result)?.message?.result };
  };
  return { adapter, orch, run, events };
}

/** The result of one call, as the model received it in a later request. */
const resultOf = (adapter: FakeAdapter, callId: string) => {
  for (const req of adapter.requests) {
    const item = req.items.find((i) => i.kind === 'tool_result' && i.callId === callId) as
      Extract<CanonicalItem, { kind: 'tool_result' }> | undefined;
    if (item) return { item, body: JSON.parse(item.content) as ToolResult };
  }
  throw new Error(`no result for ${callId}`);
};

describe("the orchestrator's own refusals in the envelope (#744)", () => {
  it('skips a second change in one step at the revision the first one made, recoverably', async () => {
    const { session } = await sessionFor();
    const page = session.state.site.homePageId;
    const { adapter, run } = runner(session, [
      () => [
        calls(
          ['c1', 'apply_operations', { expectedRevision: 0, operations: [{ type: 'page.update', pageId: page, title: 'One' }] }],
          ['c2', 'apply_operations', { expectedRevision: 0, operations: [{ type: 'page.update', pageId: page, title: 'Two' }] }],
          ['c3', 'edit_collection_layout', CASES.edit_collection_layout.ok(session.state, 0)]
        )
      ],
      () => finish('Renamed it.')
    ]);
    await run('Rename Home');
    const first = resultOf(adapter, 'c1').body;
    const skipped = resultOf(adapter, 'c2');
    expect(first).toMatchObject({ ok: true, revision: 1 });
    expect(skipped.body).toEqual({
      ok: false,
      revision: 1,
      error: {
        code: 'ONE_CHANGE_PER_TURN',
        message: expect.stringMatching(
          /^Skipped, not applied: .*send this change again in your next step, against the current revision \(1\)/
        ),
        recoverable: true
      }
    });
    expect(skipped.item.isError).toBe(true);
    // The refusal must also explain revision-bound tools other than apply_operations or apply_source_patch.
    expect(resultOf(adapter, 'c3').body).toMatchObject({
      ok: false,
      revision: 1,
      error: {
        code: 'ONE_CHANGE_PER_TURN',
        message: expect.stringMatching(/edit_collection_layout .*first change in a response.*current revision \(1\)/),
        recoverable: true
      }
    });
    expect(home(session.state).title).toBe('One');
  });

  it('refuses a tool the step did not offer, and one that does not exist, at the revision the run reads', async () => {
    const { session } = await sessionFor();
    await session.apply(
      { operations: [{ type: 'page.update', pageId: session.state.site.homePageId, title: 'Before the run' }] },
      { label: 'Rename', source: 'user' }
    );
    const { adapter, run } = runner(session, [
      () => [calls(['c1', 'nothing_here', {}], ['c2', 'edit_selected_list', { prop: 'items', action: 'remove', itemId: 'x' }])],
      () => finish('Could not.')
    ]);
    await run('Do something');
    for (const [id, tool] of [
      ['c1', 'nothing_here'],
      ['c2', 'edit_selected_list']
    ]) {
      const { item, body } = resultOf(adapter, id);
      expect(body).toEqual({
        ok: false,
        revision: 1,
        error: { code: 'INVALID_ARGUMENT', message: `Unknown tool "${tool}".`, recoverable: true }
      });
      expect(item.isError).toBe(true);
    }
  });

  it('tells a question that a change it was never offered cannot be made in it', async () => {
    const { session } = await sessionFor();
    const { adapter, run } = runner(session, [
      () => [call('w1', 'update_site_brand', { siteName: 'From a question' })],
      () => finish('Nothing changed.')
    ]);
    await run('Could the site be called something else?', { mode: 'ask' });
    expect(resultOf(adapter, 'w1').body).toEqual({
      ok: false,
      revision: 0,
      error: { code: 'INVALID_ARGUMENT', message: 'Unknown tool "update_site_brand".', recoverable: false }
    });
    expect(session.state.site.name).not.toBe('From a question');
  });

  it('refuses every write a question sends in one step for good, never telling it to send the second again', async () => {
    const { session } = await sessionFor();
    const page = session.state.site.homePageId;
    const write = (title: string) => ({ expectedRevision: 0, operations: [{ type: 'page.update', pageId: page, title }] });
    const { adapter, run } = runner(session, [
      () => [calls(['w1', 'apply_operations', write('One')], ['w2', 'apply_operations', write('Two')])],
      () => finish('Nothing changed.')
    ]);
    await run('Could Home be called something else?', { mode: 'ask' });
    for (const id of ['w1', 'w2'])
      expect(resultOf(adapter, id).body).toEqual({
        ok: false,
        revision: 0,
        error: { code: 'INVALID_ARGUMENT', message: 'Unknown tool "apply_operations".', recoverable: false }
      });
    expect(session.revision).toBe(0);
  });

  it('refuses arguments that cannot even be named in a result, and carries on', async () => {
    const { session } = await sessionFor();
    const { adapter, run } = runner(session, [
      () => [call('r1', 'read_page', { pageId: { toString: 5 } })],
      () => finish('Could not read it.')
    ]);
    const { result } = await run('Read the page');
    expect(resultOf(adapter, 'r1').body).toMatchObject({
      ok: false,
      revision: 0,
      error: { code: 'INVALID_ARGUMENT', message: expect.stringContaining('pageId'), recoverable: true }
    });
    expect(result?.status).toBe('no-changes');
  });

  it('refuses a write in a question for good, at the revision the question read, though the project moved on', async () => {
    const { session } = await sessionFor();
    const page = session.state.site.homePageId;
    let moved = false;
    // A question is never offered a write: offered one anyway, the host's own guard is what refuses it.
    hooks.offer = ['apply_operations'];
    const { adapter, run } = runner(session, [
      async () => {
        // The author edits while the question runs: the question still reads the project as it was.
        await session.apply(
          { operations: [{ type: 'page.update', pageId: page, title: 'Edited meanwhile' }] },
          { label: 'Rename', source: 'user' }
        );
        moved = true;
        return [
          calls(
            ['r1', 'read_component', { componentId: 'features.grid' }],
            [
              'w1',
              'apply_operations',
              { expectedRevision: 0, operations: [{ type: 'page.update', pageId: page, title: 'From a question' }] }
            ]
          )
        ];
      },
      () => finish('That is a question, so nothing changed.')
    ]);
    await run('What does the grid do?', { mode: 'ask' });
    expect(adapter.requests[0].tools.map((t) => t.name)).toContain('apply_operations');
    expect(moved).toBe(true);
    expect(session.revision).toBe(1);
    // A read the question made, which had no revision before, reports the one it read.
    expect(resultOf(adapter, 'r1').body).toMatchObject({ ok: true, revision: 0, definitionId: expect.any(String) });
    const refused = resultOf(adapter, 'w1');
    expect(refused.body).toEqual({
      ok: false,
      revision: 0,
      error: {
        code: 'SCOPE_MISMATCH',
        message: expect.stringMatching(/^This is a read-only question: nothing on the site can be changed\./),
        recoverable: false
      }
    });
    expect(refused.item.isError).toBe(true);
    expect(home(session.state).title).toBe('Edited meanwhile');
  });

  it('refuses a change a stopped run had already sent, for good, and asks the model nothing more', async () => {
    const { session } = await sessionFor();
    const page = session.state.site.homePageId;
    await session.apply(
      { operations: [{ type: 'page.update', pageId: page, title: 'Before the run' }] },
      { label: 'Rename', source: 'user' }
    );
    let armed = false;
    const { adapter, run, orch } = runner(session, [
      () => {
        armed = true;
        return [
          call('w1', 'apply_operations', { expectedRevision: 1, operations: [{ type: 'page.update', pageId: page, title: 'Never' }] })
        ];
      },
      () => finish('Unreachable.')
    ]);
    // Stopped just before the change reaches the project: apply_operations reads the diagnostics, then applies.
    const diagnostics = session.diagnostics.bind(session);
    session.diagnostics = () => {
      if (armed) {
        armed = false;
        orch.stop();
      }
      return diagnostics();
    };
    const { result } = await run('Rename Home');
    expect(result?.status).toBe('cancelled');
    expect(hooks.outcomes.find((o) => o.name === 'apply_operations')?.content).toEqual({
      ok: false,
      revision: 1,
      error: { code: 'CANCELLED', message: 'Canceled', recoverable: false }
    });
    expect(adapter.requests).toHaveLength(1);
    expect(home(session.state).title).toBe('Before the run');
    expect(session.revision).toBe(1);
  });
});

describe('the result card (#744)', () => {
  it('keeps a component checked in every case a clean check when a later call asks past the last case', async () => {
    const { session } = await sessionFor();
    let finished = false;
    const step = (req: CanonicalModelRequest): ModelEvent[] => {
      const last = req.items.at(-1);
      const body = last?.kind === 'tool_result' ? (JSON.parse(last.content) as { ok: boolean; next?: { offset: number } }) : null;
      if (!body) return [call('c0', 'inspect_component', { componentId: 'features.grid' })];
      if (body.ok && body.next)
        return [call(`c${body.next.offset}`, 'inspect_component', { componentId: 'features.grid', offset: body.next.offset })];
      if (body.ok) return [call('past', 'inspect_component', { componentId: 'features.grid', offset: 999 })];
      finished = true;
      return finish('Checked.');
    };
    const { adapter, run } = runner(
      session,
      Array.from({ length: 30 }, () => step)
    );
    const { result } = await run('Check the features grid in every case');
    expect(finished).toBe(true);
    expect(resultOf(adapter, 'past').body).toMatchObject({
      ok: false,
      error: { code: 'INVALID_ARGUMENT', message: expect.stringContaining('past the last') }
    });
    expect(result?.checks).toContainEqual({
      status: 'pass',
      text: expect.stringMatching(/has no layout or readability problems in its variants/)
    });
    expect(result?.checks?.filter((c) => /Only part of/.test(c.text))).toEqual([]);
  });
});

describe('a result cut to the size limit (#744)', () => {
  const big = (n: number) => Array.from({ length: n }, (_, i) => ({ id: `n_${i}`, text: `Quote "${i}" \\ line\n ${'é😀'.repeat(20)}` }));
  const fits = (out: string) => {
    expect(out.length).toBeLessThanOrEqual(MAX_RESULT_CHARS);
    return JSON.parse(out) as Record<string, any>;
  };

  it('keeps ok, revision and every small field as fields, names what it cut, and fits whatever the text escapes to', () => {
    const result: ToolResult = { ok: true, revision: 7, owner: { kind: 'page', id: 'pg_a' }, sections: big(600), slotInfo: { a: 1 } };
    const body = fits(serializeResult(result, 'read_page'));
    expect(body).toMatchObject({
      ok: true,
      revision: 7,
      owner: { kind: 'page', id: 'pg_a' },
      slotInfo: { a: 1 },
      truncated: true,
      leftOut: ['sections'],
      note: expect.stringContaining('read_page and its nodeId')
    });
    expect(body.partial.startsWith('{"sections":[{"id":"n_0"')).toBe(true);
    expect(body.partial.length).toBeGreaterThan(MAX_RESULT_CHARS / 3);
    // A change that landed is never sent again for the rest of its report.
    expect(fits(serializeResult(result, 'apply_operations', true)).note).toMatch(/applied.*Do not send the call again/);
  });

  it('points an oversized theme index to targeted component searches instead of an offset or a repeat', () => {
    const body = fits(serializeResult({ ok: true, revision: 9, catalogue: big(500) }, 'read_project'));
    expect(body.truncated).toBe(true);
    expect(body.note).toContain('search_components');
    expect(body.note).toContain('read_component');
    expect(body.note).toContain('no offset');
    expect(body.note).not.toContain('fewer sections');
  });

  it('keeps the hash of a source too long to show, so a patch can still be made', () => {
    const line = `<p>${'x'.repeat(30000)}</p>`;
    const body = fits(
      serializeResult(
        {
          ok: true,
          revision: 2,
          definitionId: 'proj.note',
          editable: true,
          hash: 'sha_abc',
          totalLines: 1,
          startLine: 1,
          endLine: 1,
          source: line
        },
        'read_source'
      )
    );
    expect(body).toMatchObject({ definitionId: 'proj.note', hash: 'sha_abc', startLine: 1, endLine: 1, leftOut: ['source'] });
  });

  it('stays within the limit with a field name as long as a result, and names only what it cut', () => {
    const body = fits(serializeResult({ ok: true, revision: 1, ['k'.repeat(16000)]: 'v'.repeat(16000) }, 'read_project'));
    expect(body).toMatchObject({ ok: true, revision: 1, truncated: true, leftOut: [`${'k'.repeat(60)}…`] });
    // A whole message that happens to end the way a cut one does is never called cut.
    const failure = stamp(toolError('VALIDATION_FAILED', 'nodes[0]: odd… (cut)', { details: { fields: big(400) } }), 1)
      .content as ToolResult;
    expect(fits(serializeResult(failure)).leftOut).toEqual(['error.details']);
  });

  it("keeps a failure's code, recoverable and the start of its message, and drops details first", () => {
    const failure = stamp(toolError('VALIDATION_FAILED', `sections[0]: ${'too long '.repeat(4000)}`, { details: { fields: big(400) } }), 3)
      .content as ToolResult;
    const body = fits(serializeResult(failure, 'upsert_page_with_sections'));
    expect(body).toMatchObject({
      ok: false,
      revision: 3,
      error: { code: 'VALIDATION_FAILED', recoverable: true, message: expect.stringMatching(/^sections\[0\]: too long .*… \(cut\)$/) },
      truncated: true
    });
    expect(body.leftOut).toEqual(['error.message', 'error.details']);
    expect(body.error.details).toBeUndefined();
    expect(body.note).toMatch(/try again/);
    // One no call can get past is never sent back with advice to try again.
    const held = stamp(toolError('UPDATE_HELD', 'The header cannot be updated.', { details: { newVersionAdds: big(400) } }), 3)
      .content as ToolResult;
    const said = fits(serializeResult(held, 'update_theme_component'));
    expect(said).toMatchObject({
      ok: false,
      error: { code: 'UPDATE_HELD', recoverable: false, message: 'The header cannot be updated.' },
      leftOut: ['error.details']
    });
    expect(said.note).toMatch(/do not try it again/);
    expect(said.note).not.toMatch(/and try again/);
  });
});

describe('a repeated call (#744)', () => {
  it('gives back its first result, at the revision it was made, after the project moved on', async () => {
    const { session, ids } = await sessionFor();
    const host = hostFor(session, 'site', ids.design);
    const page = {
      slug: 'services',
      title: 'Services',
      sections: [{ componentId: 'intro.page', props: { heading: 'What we do', lead: 'Three clear services.' } }]
    };
    const first = await executeTool('upsert_page_with_sections', JSON.stringify(page), host, 'same');
    const rejected = await executeTool('upsert_page_with_sections', JSON.stringify(CASES.upsert_page_with_sections.fail()), host, 'other');
    await session.apply(
      { operations: [{ type: 'page.update', pageId: session.state.site.homePageId, title: 'Later' }] },
      { label: 'Rename', source: 'user' }
    );
    const pages = Object.keys(session.state.pages).length;
    expect(await executeTool('upsert_page_with_sections', JSON.stringify(page), host, 'same')).toEqual({
      ok: true,
      content: first.content
    });
    expect(await executeTool('upsert_page_with_sections', JSON.stringify(CASES.upsert_page_with_sections.fail()), host, 'other')).toEqual({
      ok: false,
      content: rejected.content
    });
    expect(Object.keys(session.state.pages)).toHaveLength(pages);
    expect(first.content.revision).toBe(1);
    expect(rejected.content.revision).toBe(1);
    // The same call ID sent with something else is refused at the revision now.
    expect(
      (await executeTool('upsert_page_with_sections', JSON.stringify({ ...page, title: 'Other' }), host, 'same')).content
    ).toMatchObject({ ok: false, revision: 2, error: { code: 'INVALID_ARGUMENT' } });
  });

  it('gives back a rejected component build as it was, at the revision it was rejected at', async () => {
    const { session, ids } = await sessionFor();
    const host = hostFor(session, 'site', ids.design);
    const bad = CASES.upsert_managed_component.fail();
    const first = await executeTool('upsert_managed_component', JSON.stringify(bad), host, 'm1');
    expect(first.content).toMatchObject({ ok: false, revision: 0, error: { code: 'VALIDATION_FAILED' } });
    await session.apply(
      { operations: [{ type: 'page.update', pageId: session.state.site.homePageId, title: 'Later' }] },
      { label: 'Rename', source: 'user' }
    );
    expect(await executeTool('upsert_managed_component', JSON.stringify(bad), host, 'm1')).toEqual({ ok: false, content: first.content });
  });
});

describe('a collapsed read (#744)', () => {
  it('stays a result, with ok and the revision it was read at', () => {
    const page = (rev: number) =>
      JSON.stringify({
        ok: true,
        revision: rev,
        id: 'pg_a',
        title: 'Home',
        sections: Array.from({ length: 40 }, (_, i) => ({ id: `n_${i}`, componentId: 'hero.split', props: { heading: 'x'.repeat(200) } }))
      });
    const read = (id: string, rev: number): CanonicalItem[] => [
      { kind: 'assistant', text: '', toolCalls: [{ id, name: 'read_page', arguments: JSON.stringify({ pageId: 'pg_a' }) }] },
      { kind: 'tool_result', callId: id, name: 'read_page', content: page(rev) }
    ];
    const items: CanonicalItem[] = [
      { kind: 'user', text: 'go' },
      ...read('a', 4),
      ...read('b', 5),
      { kind: 'assistant', text: 'x', toolCalls: [] },
      { kind: 'user', text: 'more' },
      { kind: 'assistant', text: 'y', toolCalls: [] }
    ];
    const r = applyContextBudget(items, {
      system: 'sys',
      tools: [],
      capabilities: { contextWindowTokens: 7000, maxOutputTokens: 500 },
      isMutation: () => false
    });
    expect(r.tombstoned).toBe(1);
    const collapsed = JSON.parse((items[2] as { content: string }).content);
    expect(collapsed).toEqual({
      ok: true,
      revision: 4,
      superseded: expect.stringMatching(/^read_page pg_a "Home" at rev 4\. Sections: n_0 hero\.split/)
    });
    // Collapsed once, it is never collapsed again, however tight the window gets.
    const once = (items[2] as { content: string }).content;
    expect(
      applyContextBudget(items, {
        system: 'sys',
        tools: [],
        capabilities: { contextWindowTokens: 3000, maxOutputTokens: 500 },
        isMutation: () => false
      }).tombstoned
    ).toBe(0);
    expect((items[2] as { content: string }).content).toBe(once);
  });
});

describe('failures every tool shares (#744)', () => {
  it('refuses an unknown tool, malformed arguments and a reserved ID in the envelope, at the revision the call read', async () => {
    const { session, ids } = await sessionFor();
    await session.apply(
      { operations: [{ type: 'page.update', pageId: session.state.site.homePageId, title: 'Moved on' }] },
      { label: 'Rename', source: 'user' }
    );
    const host = hostFor(session, 'site', ids.design);
    const refused = async (name: string, args: string) => (await executeTool(name, args, host, 'c')).content;
    expect(await refused('nothing_here', '{}')).toEqual({
      ok: false,
      revision: 1,
      error: { code: 'INVALID_ARGUMENT', message: 'Unknown tool "nothing_here".', recoverable: true }
    });
    // An inherited name is no tool, and no component either: refused, never a crash that ends the run.
    expect(await refused('constructor', '{}')).toMatchObject({
      ok: false,
      revision: 1,
      error: { code: 'INVALID_ARGUMENT', message: 'Unknown tool "constructor".' }
    });
    expect(await refused('read_component', JSON.stringify({ definitionId: 'constructor' }))).toMatchObject({
      ok: false,
      revision: 1,
      error: { code: 'INVALID_ARGUMENT', message: 'Component not found. Use search_components.' }
    });
    expect(await refused('read_source', JSON.stringify({ definitionId: 'constructor' }))).toMatchObject({
      ok: false,
      revision: 1,
      error: { code: 'INVALID_ARGUMENT', message: 'Unknown component.' }
    });
    expect(await refused('read_page', '{"pageId": ')).toEqual({
      ok: false,
      revision: 1,
      error: { code: 'INVALID_ARGUMENT', message: 'Arguments were not valid JSON.', recoverable: true }
    });
    expect(
      await refused(
        'apply_operations',
        JSON.stringify({ expectedRevision: 1, operations: [{ type: 'page.create', title: 'Shop', pageId: 'pg_mine' }] })
      )
    ).toEqual({
      ok: false,
      revision: 1,
      error: { code: 'INVALID_ARGUMENT', message: 'page.create does not take a pageId.', recoverable: true }
    });
    // Only a posts import knows a page was live at its address on another website (#3097).
    expect(
      await refused(
        'apply_operations',
        JSON.stringify({
          expectedRevision: 1,
          operations: [{ type: 'page.update', pageId: session.state.site.homePageId, liveAddress: true }]
        })
      )
    ).toMatchObject({ ok: false, revision: 1, error: { code: 'INVALID_ARGUMENT' } });
    // Pointing a page's links elsewhere as it becomes a draft is the author's choice in Make draft (#6928).
    const about = session.state.site.pageOrder.find((id) => id !== session.state.site.homePageId)!;
    for (const extra of [{ linksTo: session.state.site.homePageId }, { dropMenuItems: true }])
      expect(
        await refused(
          'apply_operations',
          JSON.stringify({ expectedRevision: 1, operations: [{ type: 'page.update', pageId: about, draft: true, ...extra }] })
        )
      ).toEqual({
        ok: false,
        revision: 1,
        error: { code: 'INVALID_ARGUMENT', message: 'page.update does not take linksTo or dropMenuItems.', recoverable: true }
      });
    expect(session.revision).toBe(1);
  });

  it("reports a refused change at the revision the session says, with the session's own error", async () => {
    const { session, ids } = await sessionFor();
    const host: ToolHost = {
      ...hostFor(session, 'site', ids.design),
      revision: () => 5,
      apply: async () => ({
        ok: false,
        revision: 9,
        error: { code: 'CONFLICT', message: 'Resolve the file conflicts first.', recoverable: false, details: { files: ['a.svelte'] } }
      })
    };
    const out = await executeTool('apply_source_patch', JSON.stringify(CASES.apply_source_patch.ok(session.state, 5, ids)), host, 'p1');
    expect(out.content).toEqual({
      ok: false,
      revision: 9,
      error: { code: 'CONFLICT', message: 'Resolve the file conflicts first.', recoverable: false, details: { files: ['a.svelte'] } }
    });
    // What a tool adds goes after the session's words, which it keeps.
    expect(
      applyFailure(
        { revision: 4, error: { code: 'INVALID_ARGUMENT', message: 'Page "/a/" does not exist.', recoverable: true } },
        'Create it first.'
      ).content
    ).toEqual({
      revision: 4,
      error: { code: 'INVALID_ARGUMENT', message: 'Page "/a/" does not exist. Create it first.', recoverable: true }
    });
  });

  it('says a call can be corrected or sent later only where one can', () => {
    const recoverable = Object.fromEntries(
      TOOL_ERROR_CODES.map((code) => [code, (toolError(code, 'x').content as { error: { recoverable: boolean } }).error.recoverable])
    );
    expect(recoverable).toEqual({
      INVALID_ARGUMENT: true,
      STALE_REVISION: true,
      SCOPE_MISMATCH: true,
      PATH_DENIED: false,
      VALIDATION_FAILED: true,
      CONFLICT: false,
      CANCELLED: false,
      BUSY: true,
      ONE_CHANGE_PER_TURN: true,
      UPDATE_HELD: false,
      SAVE_FAILED: false
    });
    // The place that refuses can say otherwise.
    expect(
      (toolError('SCOPE_MISMATCH', 'x', { recoverable: false }).content as { error: { recoverable: boolean } }).error.recoverable
    ).toBe(false);
  });
});
