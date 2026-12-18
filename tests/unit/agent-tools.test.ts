import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ICONS } from '@shared/icons';
import { mkdtempSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AiEvent, ChatContext } from '@shared/api';
import type {
  ElementNode,
  ElementRef,
  GraphNode,
  InstanceNode,
  LinkValue,
  ListItem,
  ProjectState,
  PropSchema,
  TableValue
} from '@shared/types';
import { createStarterState } from '@catalogue/starters';
import { FONT_LIBRARY, type FontsourceListing, type LibraryFontRef } from '@catalogue/font-library';
import { projectFontStack } from '@shared/fonts';
import { MAX_RESULT_CHARS, serializeResult } from '@agent/result';
import { catalogueIndex } from '@agent/context';
import { DESCRIPTIONS, BRIEFS } from '@agent/tool-descriptions';
import { fontsourceHint } from '@agent/brand';
import { catalogueComponent, getTheme, listThemes } from '@catalogue/index';
import { Orchestrator, type RunDelegation } from '@agent/orchestrator';
import type { AgentModelAdapter, CanonicalItem, CanonicalModelRequest, ModelCapabilities, ModelEvent, ToolDefinition } from '@agent/types';
import { asksForBlocks, decodedArguments, executeTool, FOCUSED_PAGE_OPERATIONS, PAGE_OPERATIONS, toolsForRun } from '@agent/tools';
import { ASK_TOOLS } from '@agent/tools';
import { inspectionSteps, MAX_CASES, planComponentInspection, resolveInspectTarget } from '@agent/component-inspection';
import { InspectionLog } from '@agent/report';
import type { ComponentPreviewResult, ComponentPreviewStep } from '@shared/component-preview';
import {
  checkProps,
  connectPendingLinks,
  newMacroMemory,
  runUpsert,
  UPSERT_BRIEF,
  upsertToolSchema,
  withStoredFields
} from '@agent/macros';
import { checkAuthority, type Authority } from '@agent/scope';
import type { ToolHost } from '@agent/tools';
import { applyOperations } from '@pipeline/apply';
import { VISITOR_TEXT_KEYS, ownVisitorTextFor, visitorTextLimit } from '@shared/visitor-text';
import { siteLanguage } from '@shared/languages';
import { siteOriginCapabilities } from '@agent/siteorigin';
import type { EditOperation } from '@shared/ops';
import { compactPropsSchema, hasOpenSchema, propsJsonSchema } from '@agent/propschema';
import { pageDetail, projectSummary, propSchemaSummary } from '@agent/context';
import { P, item, prop } from '@catalogue/dsl';
import { foundationDesign, projectDesign, type DesignSpec } from './fixtures/packs';
import { registerSecondTheme } from './second-theme';
import { managedContactDetails } from './fixtures/contact-links-designs';
import { managedFoundation } from './fixtures/agent-designs';
import { findForbiddenShapes, toStrictSchema } from '@agent/strict-schema';
import { envelopeInstructions } from '@agent/constrained';
import { CORE_STYLE_PROPS, selectionTarget, selectionTools } from '@agent/selection';
import { STYLE_PROPS } from '@shared/styles';
import { applyContextBudget, collapseOldestPart, estimateRequestTokens } from '@agent/budget';
import { findStubPages } from '@agent/completeness';
import { checkExample, examplesFor, retrieveExamples, exampleSection } from '@agent/examples';
import { contrastRatio, derivedBrandTokens, runBrand } from '@agent/brand';
import { TYPE_SCALE_CHOICES, TYPE_SCALE_ROLES, scaleMetrics } from '@shared/type-scale';
import { ProjectSession } from '../../src/main/project/session';
import { validateState } from '@pipeline/validate';
import { installComponent, makeInstance } from '@engine/install';
import { compileProject } from '../../src/main/compile';
import { effectiveTokens } from '@engine/effective-tokens';
import { resolvedCss } from '@shared/color-scheme';
import { parseColor, rgbToOklab } from '@shared/color';
import { evaluatePairs } from '@shared/contrast';
import { PALETTE_MOODS, harmonizePalette } from '@shared/palette';
import { applyOperation } from '@pipeline/apply';

type Turn = (req: CanonicalModelRequest) => ModelEvent[];
type JsonSchemaLike = { type?: string; description?: string; anyOf?: JsonSchemaLike[]; properties?: Record<string, JsonSchemaLike> };

class FakeAdapter implements AgentModelAdapter {
  requests: CanonicalModelRequest[] = [];
  constructor(
    private turns: Turn[],
    private caps: Partial<ModelCapabilities> = {}
  ) {}
  capabilities(): ModelCapabilities {
    return {
      toolCalling: 'native',
      streaming: true,
      strictSchemas: false,
      parallelToolCalls: true,
      contextWindowTokens: 200000,
      maxOutputTokens: 32000,
      ...this.caps
    };
  }
  async *streamTurn(req: CanonicalModelRequest): AsyncIterable<ModelEvent> {
    this.requests.push(structuredClone(req));
    const turn = this.turns.shift();
    if (!turn) {
      yield { type: 'done', stopReason: 'end', text: 'Done.', toolCalls: [] };
      return;
    }
    yield* turn(req);
  }
}

const calls = (...list: Array<[string, string, unknown]>): ModelEvent => ({
  type: 'done',
  stopReason: 'tool_use',
  text: '',
  toolCalls: list.map(([id, name, args]) => ({ id, name, arguments: JSON.stringify(args) }))
});
const call = (id: string, name: string, args: unknown) => calls([id, name, args]);
const finish = (text = 'Finished.'): ModelEvent[] => [{ type: 'done', stopReason: 'end', text, toolCalls: [] }];
const lastResult = (req: CanonicalModelRequest) => JSON.parse((req.items.at(-1) as { content: string }).content);

const dirs: string[] = [];
const removing: Array<Promise<unknown>> = [];
// Removed off the main thread, while the next test runs: a project's generated site is many files.
afterEach(() => {
  for (const d of dirs.splice(0)) removing.push(rm(d, { recursive: true, force: true, maxRetries: 3 }).catch(() => undefined));
});
afterAll(() => Promise.all(removing.splice(0)));

/** Place an element on Home inside a layout section, as the page's content is placed. */
function inSection(s: ProjectState, node: GraphNode) {
  const home = s.pages[s.site.homePageId];
  const section = makeInstance(s.components[installComponent(s, 'layout.section')], {});
  section.slots = { content: [node.id] };
  home.nodes[section.id] = section;
  home.nodes[node.id] = node;
  home.rootIds.push(section.id);
}

/**
 * Sections built in the editor, for the tests of what the AI's tools do with a design's tree: which properties a
 * selected part shows, its nodes, its parts. Foundation's sections are code, whose parts show only their own styles.
 */
const HERO_DESIGN: DesignSpec = {
  componentId: 'test.hero',
  name: 'Hero',
  properties: {
    heading: P.str('Heading', 'Designed for living in'),
    lead: P.text('Supporting text', 'Homes planned around the way you use them.')
  },
  parts: {
    root: { nodeId: 'root', label: 'Section', styleControls: ['paddingBlock', 'background'] },
    heading: { nodeId: 'heading', label: 'Heading', styleControls: ['textStyle', 'color', 'maxWidth', 'textAlign'] },
    lead: { nodeId: 'lead', label: 'Supporting text', styleControls: ['textStyle', 'color'] }
  },
  variantAxes: {
    tone: { label: 'Tone', default: 'default', options: { default: { label: 'Default' }, muted: { label: 'Soft background' } } }
  },
  build: (b) =>
    b.el('root', 'section', { name: 'Section' }, [
      b.text('heading', 'h1', prop('heading'), { name: 'Heading' }),
      b.text('lead', 'p', prop('lead'), { name: 'Supporting text' })
    ])
};

/** A grid of cards built in the editor, one per item of its list. */
const CARDS_DESIGN: DesignSpec = {
  componentId: 'test.cards',
  name: 'Cards',
  properties: {
    heading: P.str('Heading', 'Services'),
    items: P.list(
      'Cards',
      'Card',
      { icon: P.icon('Icon', 'sparkles'), title: P.str('Title', 'Service'), description: P.text('Description', 'What it includes.') },
      [
        { icon: 'compass', title: 'Design consultation', description: 'A visit to your home.' },
        { icon: 'ruler', title: 'Space planning', description: 'Measured drawings.' },
        { icon: 'pen-tool', title: 'Interior design', description: 'Materials and lighting.' }
      ]
    )
  },
  parts: {
    root: { nodeId: 'root', label: 'Section', styleControls: ['paddingBlock', 'background'] },
    heading: { nodeId: 'heading', label: 'Heading', styleControls: ['textStyle', 'color'] },
    card: { nodeId: 'card', label: 'Card', styleControls: ['background', 'radius', 'shadow'] },
    cardTitle: { nodeId: 'card-title', label: 'Card title', styleControls: ['textStyle', 'color'] }
  },
  build: (b) =>
    b.el('root', 'section', { name: 'Section' }, [
      b.text('heading', 'h2', prop('heading'), { name: 'Heading' }),
      b.el('grid', 'ul', { name: 'Card grid' }, [
        b.repeat('cards', 'items', [
          b.el('card', 'li', { name: 'Card' }, [
            b.icon('card-icon', item('icon')),
            b.text('card-title', 'h3', item('title'), { name: 'Title' }),
            b.text('card-text', 'p', item('description'), { name: 'Description' })
          ])
        ])
      ])
    ])
};

/** Add `spec` to the project as its own design and place it on Home in place of the section at `index`. */
function designOnHome(s: ProjectState, spec: DesignSpec, index: number): InstanceNode {
  const node = makeInstance(projectDesign(s, spec));
  const home = s.pages[s.site.homePageId];
  delete home.nodes[home.rootIds[index]];
  home.rootIds[index] = node.id;
  home.nodes[node.id] = node;
  return node;
}

// Only Foundation ships, so the brand tool's theme switch is exercised against a second, offered theme.
await registerSecondTheme();

async function setup(
  turns: Turn[],
  caps: Partial<ModelCapabilities> = {},
  starter: 'business' | 'blank' = 'business',
  prepare?: (s: ProjectState) => void,
  deps: Partial<ConstructorParameters<typeof Orchestrator>[0]> = {}
) {
  const dir = mkdtempSync(join(tmpdir(), 'so-tools-'));
  dirs.push(dir);
  const initial = createStarterState(starter, 'Test Studio', false);
  prepare?.(initial);
  const session = await ProjectSession.create(dir, initial);
  const adapter = new FakeAdapter(turns, caps);
  const events: AiEvent[] = [];
  /** Waiting for the orchestrator to say it has no request left. */
  const idle: Array<() => void> = [];
  const orch = new Orchestrator({
    session: () => session,
    adapter: async () => ({ adapter, model: 'fake', provider: 'openai' }),
    emit: (e) => {
      events.push(e);
      const waiting = e.kind === 'message' ? e.message?.questions?.at(-1) : undefined;
      if (waiting?.id && waiting.answered === undefined)
        queueMicrotask(() => answers.length && orch.answer(e.runId, waiting.id!, answers.shift()!));
    },
    compileAll: async () => [],
    inspectLayout: async () => ({ issues: [] }),
    onBusyChange: (busy) => {
      if (!busy) idle.splice(0).forEach((done) => done());
    },
    ...deps
  });
  const answers: Array<string | { assetId: string }> = [];
  const run = async (text: string, selection: ElementRef | null = null, extra: Partial<ChatContext> = {}, delegation?: RunDelegation) => {
    const ctx: ChatContext = {
      pageId: session.state.site.homePageId,
      pageTitle: 'Home',
      selection,
      selectionLabel: selection ? 'the selection' : null,
      viewport: 1280,
      ...extra
    };
    const r = await orch.send(text, ctx, undefined, undefined, delegation);
    expect(r.ok).toBe(true);
    if (orch.busy) await new Promise<void>((done) => idle.push(done));
    return { runId: r.runId!, result: [...events].reverse().find((e) => e.kind === 'message' && e.message?.result)?.message?.result };
  };
  return { session, adapter, run, answers, events, orch };
}

const pageAt = (s: ProjectState, route: string) => Object.values(s.pages).find((p) => p.route === route);
const componentsOn = (s: ProjectState, route: string) => {
  const p = pageAt(s, route)!;
  return p.rootIds.map((id) => s.components[(p.nodes[id] as InstanceNode).definitionId]?.componentId);
};
const shellLinks = (s: ProjectState, shell: 'header' | 'footer') => {
  const tree = s.site.shell[shell];
  return (tree.nodes[tree.rootIds[0]] as InstanceNode).props.links as Array<ListItem & { link: LinkValue }>;
};
const shellProps = (s: ProjectState, shell: 'header' | 'footer') =>
  (s.site.shell[shell].nodes[s.site.shell[shell].rootIds[0]] as InstanceNode).props;

const services = {
  slug: 'services',
  title: 'Services',
  addToHeaderNav: true,
  addToFooterNav: true,
  sections: [
    { componentId: 'intro.page', props: { heading: 'What we do', lead: 'Three clear services.' } },
    {
      componentId: 'features.grid',
      variant: 'muted',
      props: { heading: 'Services', items: [{ icon: 'leaf', title: 'Care', description: 'Weekly visits.' }] }
    },
    { componentId: 'cta.banner', props: { heading: 'Ready?', primaryLabel: 'Call us', primaryLink: '/contact/' } }
  ]
};

describe('upsert_page_with_sections', () => {
  it('creates a page as a draft, publishes it, and leaves the flag alone when not asked, keeping an old address there working until then (#1363)', async () => {
    const sections = [
      { componentId: 'intro.page', props: { heading: 'Winter stock' } },
      {
        componentId: 'features.grid',
        props: { heading: 'Arriving soon', items: [{ icon: 'leaf', title: 'Atlases', description: 'New editions.' }] }
      }
    ];
    const { session, run } = await setup(
      [
        () => [call('d1', 'upsert_page_with_sections', { slug: 'winter', title: 'Winter stock', draft: true, sections })],
        () => finish(),
        () => [
          call('d2', 'upsert_page_with_sections', {
            slug: 'winter',
            sections: [{ ...sections[0], props: { heading: 'Winter stock, soon' } }]
          })
        ],
        () => finish(),
        () => [call('d3', 'upsert_page_with_sections', { slug: 'winter', draft: false })],
        () => finish()
      ],
      {},
      'business',
      (s) => void (s.site.redirects = [{ from: '/winter/', pageId: Object.values(s.pages).find((p) => p.title === 'About')!.id }])
    );
    await run('Start a winter stock page as a draft');
    expect(pageAt(session.state, '/winter/')?.draft).toBe(true);
    // The draft is made one as it is created: the old address there keeps sending visitors on.
    expect(session.state.site.redirects).toHaveLength(1);
    await run('Retitle the winter intro');
    const winterPage = pageAt(session.state, '/winter/')!;
    expect((winterPage.nodes[winterPage.rootIds[0]] as InstanceNode).props.heading).toBe('Winter stock, soon');
    expect(winterPage.draft).toBe(true);
    await run('Publish the winter page');
    expect('draft' in pageAt(session.state, '/winter/')!).toBe(false);
    expect(session.state.site.redirects).toBeUndefined();
    // The model is told it can ask for this, as an optional yes or no.
    const schema = upsertToolSchema(session.state) as { properties: Record<string, { type?: string }>; required: string[] };
    expect(schema.properties.draft.type).toBe('boolean');
    expect(schema.required).not.toContain('draft');
  });

  it('builds a page whose sections arrive as a JSON string, without sending the call again (#2045)', async () => {
    const { session, adapter, run } = await setup([
      () => [call('j1', 'upsert_page_with_sections', { ...services, sections: JSON.stringify(services.sections) })],
      () => finish()
    ]);
    await run('Add a services page');
    expect(lastResult(adapter.requests[1]).ok).toBe(true);
    expect(adapter.requests).toHaveLength(2);
    expect(componentsOn(session.state, '/services/')).toEqual(['intro.page', 'features.grid', 'cta.banner']);
    // The history keeps the call as the model sent it.
    const sent = adapter.requests[1].items.flatMap((i) => (i.kind === 'assistant' ? i.toolCalls : []));
    expect(JSON.parse(sent[0].arguments).sections).toBe(JSON.stringify(services.sections));
  });

  it('names the one form service that reads each of a contact form’s settings, and nothing else’s (#2018)', () => {
    const schema = upsertToolSchema(createStarterState('blank', 'Forms', false)) as {
      properties: {
        sections: {
          items: {
            oneOf: Array<{
              properties: {
                componentId: { enum: string[] };
                props: { properties: Record<string, { type?: string; description?: string }> };
              };
            }>;
          };
        };
      };
    };
    const propsOf = (id: string) =>
      schema.properties.sections.items.oneOf.find((o) => o.properties.componentId.enum[0] === id)!.properties.props.properties;
    const form = propsOf('contact.form');
    expect(form.formName).toEqual({
      type: 'string',
      description:
        'The form’s name: Netlify Forms lists its messages under it (required when provider is "netlify"), the built-in form handler heads each message with it (provider "builtin", which delivers by email or webhook as the host’s environment says), and the site’s analytics count its submissions by it.'
    });
    expect(form.endpoint.description).toBe('Set only when provider is "endpoint"; leave it out otherwise.');
    expect(form.accessKey.description).toBe('Set only when provider is "web3forms"; leave it out otherwise.');
    expect(form.heading.description).toBeUndefined();
    // Any other section keeps its types alone.
    expect(JSON.stringify(propsOf('intro.page'))).not.toContain('description');
    // A constrained run's grammar keeps no descriptions: its brief says the same of the name.
    expect(UPSERT_BRIEF).toContain(
      "A contact form's formName names it in Netlify Forms and in the site's analytics: give each form on a site its own."
    );
  });

  it('puts a child page’s header link under its parent’s link, and leaves the footer flat (#169)', async () => {
    const { session, run } = await setup([
      () => [
        call('c1', 'upsert_page_with_sections', {
          slug: '/about/team/',
          title: 'Team',
          addToHeaderNav: true,
          addToFooterNav: true,
          sections: [{ componentId: 'intro.page', props: { heading: 'Our team' } }]
        })
      ],
      () => finish()
    ]);
    await run('Add a Team page under About, in the menus');
    const team = pageAt(session.state, '/about/team/')!;
    const header = session.state.site.shell.header;
    const footer = session.state.site.shell.footer;
    const rows = (tree: typeof header) =>
      ((tree.nodes[tree.rootIds[0]] as InstanceNode).props.links as Array<{ label: string; sub?: boolean; link: { target?: string } }>).map(
        (i) => `${i.sub ? '  ' : ''}${i.label}`
      );
    expect(rows(header)).toEqual(['Home', 'About', '  Team', 'Contact']);
    expect(rows(footer)).toEqual(['Home', 'About', 'Contact', 'Team']);
    expect(((header.nodes[header.rootIds[0]] as InstanceNode).props.links as Array<{ link: { target?: string } }>)[2].link.target).toBe(
      team.id
    );
    expect(
      ((footer.nodes[footer.rootIds[0]] as InstanceNode).props.links as Array<{ sub?: boolean; link: { target?: string } }>)[3]
    ).toMatchObject({ link: { target: team.id } });
    expect(((footer.nodes[footer.rootIds[0]] as InstanceNode).props.links as Array<{ sub?: boolean }>)[3]).not.toHaveProperty('sub');
  });

  it('gives a one-page site no menu of Home alone, and brings Home’s link in with the next page’s (#6866)', async () => {
    let first: string[] = [];
    const { session, run } = await setup(
      [
        () => [
          call('c1', 'upsert_page_with_sections', {
            slug: '/',
            title: 'Home',
            addToHeaderNav: true,
            addToFooterNav: true,
            sections: [{ componentId: 'intro.page', props: { heading: 'Plumbing in Durbanville' } }]
          })
        ],
        (req) => {
          first = (['header', 'footer'] as const).flatMap((part) => shellLinks(session.state, part).map((l) => String(l.label)));
          const said = JSON.stringify(req);
          expect(said).toContain('only_page');
          expect(said).toContain('Home is the site');
          return [
            call('c2', 'upsert_page_with_sections', {
              slug: '/prices/',
              title: 'Prices',
              addToHeaderNav: true,
              addToFooterNav: true,
              sections: [{ componentId: 'intro.page', props: { heading: 'Prices' } }]
            })
          ];
        },
        () => finish()
      ],
      {},
      'blank'
    );
    await run('Build my website: a home page and a prices page');
    expect(first).toEqual([]);
    for (const part of ['header', 'footer'] as const) {
      const rows = shellLinks(session.state, part);
      expect(rows.map((l) => l.label)).toEqual(['Home', 'Prices']);
      expect(rows.map((l) => l.link)).toEqual([
        { type: 'page', target: session.state.site.homePageId },
        { type: 'page', target: pageAt(session.state, '/prices/')!.id }
      ]);
    }
  });

  it('makes a page whose menu cannot hold Home’s name, or shows links from somewhere else (#6866)', async () => {
    const page = (slug: string, title: string) =>
      call(slug, 'upsert_page_with_sections', {
        slug,
        title,
        addToHeaderNav: true,
        addToFooterNav: true,
        sections: [{ componentId: 'intro.page', props: { heading: title } }]
      });
    const { session, run } = await setup([() => [page('prices', 'Prices')], () => finish()], {}, 'blank', (s) => {
      s.pages[s.site.homePageId].navLabel = 'Welcome aboard';
      const footer = s.site.shell.footer.nodes[s.site.shell.footer.rootIds[0]] as InstanceNode;
      const rows = s.components[footer.definitionId].properties.links as unknown as { fields: { label: { maxLength?: number } } };
      rows.fields.label.maxLength = 8;
      const header = s.site.shell.header.nodes[s.site.shell.header.rootIds[0]] as InstanceNode;
      header.listSources = { links: { collectionId: 'posts' } } as unknown as InstanceNode['listSources'];
    });
    await run('Add a prices page');
    expect(pageAt(session.state, '/prices/')).toBeDefined();
    expect(shellLinks(session.state, 'footer').map((l) => l.label)).toEqual(['Prices']);
    expect(shellLinks(session.state, 'header')).toEqual([]);
  });

  it('puts a child page’s header link in a submenu of a full top level, and leaves a top-level page out (#1931)', async () => {
    // Ten links at the top level: About and Contact, and eight more.
    const fill = (s: ProjectState) => {
      const node = s.site.shell.header.nodes[s.site.shell.header.rootIds[0]] as InstanceNode;
      const links = node.props.links as Array<Record<string, unknown>>;
      node.props.links = [
        ...links,
        ...Array.from({ length: 7 }, (_, i) => ({ id: `x${i}`, label: `X${i}`, link: { type: 'url', target: 'https://example.com' } }))
      ];
    };
    const { session, run } = await setup(
      [
        () => [
          call('c1', 'upsert_page_with_sections', {
            slug: '/about/team/',
            title: 'Team',
            addToHeaderNav: true,
            sections: [{ componentId: 'intro.page', props: { heading: 'Our team' } }]
          })
        ],
        () => [
          call('c2', 'upsert_page_with_sections', {
            slug: '/careers/',
            title: 'Careers',
            addToHeaderNav: true,
            sections: [{ componentId: 'intro.page', props: { heading: 'Careers' } }]
          })
        ],
        () => finish()
      ],
      {},
      'business',
      fill
    );
    await run('Add a Team page under About and a Careers page, in the header menu');
    const header = session.state.site.shell.header;
    const rows = ((header.nodes[header.rootIds[0]] as InstanceNode).props.links as Array<{ label: string; sub?: boolean }>).map(
      (i) => `${i.sub ? '  ' : ''}${i.label}`
    );
    expect(rows.slice(0, 4)).toEqual(['Home', 'About', '  Team', 'Contact']);
    expect(rows).not.toContain('Careers');
    expect(pageAt(session.state, '/careers/')).toBeDefined();
  });

  it('writes a page in another language as a translation of an existing one, and unlinks it when asked', async () => {
    const sections = [
      { componentId: 'intro.page', props: { heading: 'À propos du studio' } },
      {
        componentId: 'features.grid',
        props: { heading: 'Notre approche', items: [{ icon: 'leaf', title: 'Calme', description: 'Des intérieurs pratiques.' }] }
      }
    ];
    const { session, adapter, run } = await setup([
      () => [
        call('l1', 'upsert_page_with_sections', {
          slug: 'fr/a-propos',
          title: 'À propos',
          language: 'fr',
          translationOf: 'about',
          sections
        })
      ],
      () => finish(),
      () => [call('l2', 'upsert_page_with_sections', { slug: 'fr/a-propos', title: 'À propos du studio' })],
      () => finish(),
      () => [call('l3', 'upsert_page_with_sections', { slug: 'fr/a-propos', language: 'French' })],
      () => [call('l4', 'upsert_page_with_sections', { slug: 'fr/a-propos', translationOf: 'nowhere' })],
      () => finish(),
      () => [call('l5', 'upsert_page_with_sections', { slug: 'fr/a-propos', translationOf: '', language: '' })],
      () => finish()
    ]);
    await run('Add a French version of the About page');
    const about = pageAt(session.state, '/about/')!;
    const fr = pageAt(session.state, '/fr/a-propos/')!;
    expect(fr.language).toBe('fr');
    expect(componentsOn(session.state, '/fr/a-propos/')).toEqual(['intro.page', 'features.grid']);
    expect(fr.translationGroup).toBeTruthy();
    expect(about.translationGroup).toBe(fr.translationGroup);
    // A later change that does not mention them leaves the language and the link alone.
    await run('Retitle the French page');
    expect(pageAt(session.state, '/fr/a-propos/')).toMatchObject({
      title: 'À propos du studio',
      language: 'fr',
      translationGroup: fr.translationGroup
    });
    // A name instead of a code, or a page that does not exist, changes nothing and says why.
    const before = structuredClone(session.state);
    await run('Make it French, then link it to a page that is not there');
    const refusals = adapter.requests.slice(-2).map(lastResult);
    expect(JSON.stringify(refusals[0])).toMatch(/language code/);
    expect(JSON.stringify(refusals[1])).toMatch(/no page at \/nowhere\//);
    expect(session.state.pages).toEqual(before.pages);
    await run('Unlink it and make it use the site language');
    const after = pageAt(session.state, '/fr/a-propos/')!;
    expect(after.translationGroup).toBeUndefined();
    expect('language' in after).toBe(false);
    expect(pageAt(session.state, '/about/')!.translationGroup).toBeUndefined();
    const schema = upsertToolSchema(session.state) as { properties: Record<string, { type?: string }>; required: string[] };
    expect(schema.properties.language.type).toBe('string');
    expect(schema.properties.translationOf.type).toBe('string');
    expect(schema.required).not.toContain('language');
  });

  it('refuses a page call carrying article details, naming them (#2318, #2320)', async () => {
    const home = (s: ProjectState) => s.site.homePageId;
    const ALONE: Array<[string, Record<string, unknown>]> = [
      ['b1', { articleDate: '2027-03-02' }],
      ['b2', { byline: 'Market team' }],
      ['b3', { excerpt: 'Stalls open at nine.' }],
      ['b4', { newsHidden: false }],
      ['b5', { article: false }],
      ['b6', { mood: 'festive' }]
    ];
    const { session, adapter, run } = await setup(
      [
        () => [
          call('a1', 'upsert_page_with_sections', {
            slug: 'news/winter-hours',
            title: 'Winter opening hours',
            articleDate: '2026-11-14',
            excerpt: 'Shorter days.',
            sections: [{ componentId: 'content.text', props: { heading: '', body: 'From December we close at four.' } }]
          })
        ],
        () => [
          call('a4', 'apply_operations', {
            expectedRevision: session.revision,
            operations: [{ type: 'page.create', title: 'Spring fair', route: '/spring-fair/', articleDate: '2027-03-02' }]
          })
        ],
        () => [
          call('a5', 'apply_operations', {
            expectedRevision: session.revision,
            operations: [{ type: 'page.update', pageId: home(session.state), articleDate: '2027-03-02' }]
          })
        ],
        // Each retired field alone, and a field the tool never had, on an otherwise valid page.
        ...ALONE.map(([id, extra]) => () => [
          call(id, 'upsert_page_with_sections', {
            slug: 'news/fair',
            title: 'Spring fair',
            ...extra,
            sections: [{ componentId: 'content.text', props: { heading: '', body: 'Stalls open at nine.' } }]
          })
        ]),
        () => finish()
      ],
      {},
      'business'
    );
    const before = structuredClone(session.state);
    await run('Post the winter hours and list news on Home');
    // Nothing of any call was applied: the details are never dropped to make the rest go through.
    expect(session.state.pages).toEqual(before.pages);
    const result = (id: string) =>
      adapter.requests.flatMap((r) => r.items).find((i) => i.kind === 'tool_result' && i.callId === id) as {
        content: string;
        isError: boolean;
      };
    for (const id of ['a1', 'a4', 'a5']) {
      expect(result(id).isError, id).toBe(true);
      expect(result(id).content, id).toMatch(/Unrecognized key.*articleDate/);
    }
    expect(result('a1').content).toMatch(/articleDate.*excerpt/);
    for (const [id, extra] of ALONE) {
      expect(result(id).isError, id).toBe(true);
      expect(result(id).content, id).toMatch(new RegExp(`Unrecognized key.*${Object.keys(extra)[0]}`));
    }
    // The page tool offers no article field.
    const schema = upsertToolSchema(session.state) as { properties: Record<string, unknown> };
    for (const k of ['articleDate', 'byline', 'excerpt', 'newsHidden', 'article']) expect(schema.properties).not.toHaveProperty(k);
    // Nor does apply_operations' page.create and page.update.
    const ops = JSON.stringify(adapter.requests[0].tools.find((t) => t.name === 'apply_operations')!.parameters);
    expect(ops).not.toMatch(/articleDate|newsHidden|"article"/);
  });

  /** A rewrite of the contact page's details: the email changes, the phone sends its own link. */
  const rewriteContact = async (managed: boolean) => {
    const items = [
      { label: 'Email', value: 'bookings@kloof.example' },
      { label: 'Phone', value: '+1 202 555 0142', link: 'tel:+15550134' },
      { label: 'Studio', value: '12 Harbour Lane, Millbrook' },
      { label: 'Hours', value: 'Monday to Friday, 9am – 5pm' }
    ];
    // Drawn as a managed design whose links follow their text (fixtures/contact-links-designs.ts) when `managed`.
    const prepare = (s: ProjectState) => {
      const release = getTheme('foundation').components.find((c) => c.componentId === 'contact.details')!;
      if (managed) s.components[release.id] = managedContactDetails(release);
    };
    const { session, run } = await setup(
      [
        () => [
          call('c1', 'upsert_page_with_sections', { slug: 'contact', sections: [{ componentId: 'contact.details', props: { items } }] })
        ],
        () => finish()
      ],
      {},
      'business',
      prepare
    );
    await run('Our email is now bookings@kloof.example');
    const page = pageAt(session.state, '/contact/')!;
    const section = page.rootIds
      .map((id) => page.nodes[id] as InstanceNode)
      .find((n) => Array.isArray(n.props.items) && (n.props.items as ListItem[]).some((i) => i.icon === 'mail'))!;
    expect(session.state.components[section.definitionId].kind).toBe(managed ? 'managed' : 'code');
    return section.props.items as Array<ListItem & { link: LinkValue }>;
  };

  it('moves a contact link with the address a rewrite changes, unless the rewrite sends the link', async () => {
    const stored = await rewriteContact(true);
    expect(stored.find((i) => i.label === 'Email')).toMatchObject({
      value: 'bookings@kloof.example',
      link: { type: 'email', target: 'bookings@kloof.example' }
    });
    expect(stored.find((i) => i.label === 'Phone')).toMatchObject({ value: '+1 202 555 0142', link: { type: 'tel', target: '+15550134' } });
  });

  it("keeps the link a rewrite sends with the release's contact details", async () => {
    const stored = await rewriteContact(false);
    expect(stored.find((i) => i.label === 'Phone')).toMatchObject({ value: '+1 202 555 0142', link: { type: 'tel', target: '+15550134' } });
  });

  it("moves the release's contact link with the address a rewrite changes", async () => {
    const stored = await rewriteContact(false);
    expect(stored.find((i) => i.label === 'Email')).toMatchObject({
      value: 'bookings@kloof.example',
      link: { type: 'email', target: 'bookings@kloof.example' }
    });
  });

  it('creates a whole page and wires navigation in one call, as one undo step', async () => {
    const { session, run } = await setup([() => [call('u1', 'upsert_page_with_sections', services)], () => finish()]);
    const before = session.historyInfo().entries.length;
    const { runId, result } = await run('Add a services page');
    expect(result?.status).toBe('completed');
    expect(componentsOn(session.state, '/services/')).toEqual(['intro.page', 'features.grid', 'cta.banner']);
    const page = pageAt(session.state, '/services/')!;
    expect(shellLinks(session.state, 'header').some((l) => l.link.target === page.id)).toBe(true);
    expect(shellLinks(session.state, 'footer').some((l) => l.link.target === page.id)).toBe(true);
    const cta = page.nodes[page.rootIds[2]] as InstanceNode;
    expect((cta.props.primaryLink as LinkValue).type).toBe('page');
    expect(validateState(session.state).filter((d) => d.severity === 'error')).toEqual([]);
    expect(await compileProject(session.state)).toEqual([]);
    expect(session.historyInfo().entries.length).toBe(before + 1);
    await session.undoGroup(runId);
    expect(pageAt(session.state, '/services/')).toBeUndefined();
  });

  it('names the section and field of every error, applies nothing, and repairs one section without the rest', async () => {
    const bad = {
      ...services,
      sections: [
        services.sections[0],
        { componentId: 'features.grid', props: { heading: 'Services', items: [{ icon: 'not-an-icon', title: 'Care' }] } },
        { componentId: 'cta.banner', variant: 'nope', props: { headline: 'Ready?' } }
      ]
    };
    const { session, adapter, run, events } = await setup([
      () => [call('b1', 'upsert_page_with_sections', bad)],
      (req) => {
        const r = lastResult(req);
        expect(r.error.details.fields.map((f: { field: string }) => f.field)).toEqual([
          'sections[1].props.items[0].icon',
          'sections[2].variant',
          'sections[2].props.headline'
        ]);
        expect(pageAt(session.state, '/services/')).toBeUndefined();
        return [
          call('b2', 'upsert_page_with_sections', {
            slug: 'services',
            repair: true,
            sections: [
              { index: 1, componentId: 'features.grid', props: { heading: 'Services', items: [{ icon: 'leaf', title: 'Care' }] } },
              { index: 2, componentId: 'cta.banner', props: { heading: 'Ready?' } }
            ]
          })
        ];
      },
      () => finish()
    ]);
    const { result } = await run('Add a services page');
    expect(result?.status).toBe('completed');
    expect(componentsOn(session.state, '/services/')).toEqual(['intro.page', 'features.grid', 'cta.banner']);
    // The repair call carried only the two failed sections; the first came from the held draft, as did the navigation.
    const page = pageAt(session.state, '/services/')!;
    expect((page.nodes[page.rootIds[0]] as InstanceNode).props.heading).toBe('What we do');
    expect(shellLinks(session.state, 'header').some((l) => l.link.target === page.id)).toBe(true);
    expect(adapter.requests).toHaveLength(3);
    // The repair finished the refused draft, so the refused step reads as tried again (#6941).
    const steps = [...events].reverse().find((e) => e.message?.result)?.message?.activities ?? [];
    const [refused, repaired] = steps.filter((a) => a.tool === 'upsert_page_with_sections');
    expect(refused).toMatchObject({ status: 'error', retriedBy: repaired.id });
    expect(repaired.status).toBe('done');
  });

  it('updates matching sections in place and keeps the others unless asked to remove them', async () => {
    let heroId = '';
    const { session, run } = await setup([
      () => {
        const home = pageAt(session.state, '/')!;
        heroId = home.rootIds[0];
        return [
          call('h1', 'upsert_page_with_sections', {
            slug: 'home',
            sections: [{ componentId: 'hero.split', props: { heading: 'New headline' } }]
          })
        ];
      },
      (req) => {
        expect(lastResult(req).keptSections.length).toBeGreaterThan(0);
        return finish();
      }
    ]);
    const count = pageAt(session.state, '/')!.rootIds.length;
    const lead = (pageAt(session.state, '/')!.nodes[pageAt(session.state, '/')!.rootIds[0]] as InstanceNode).props.lead;
    await run('Change the home headline');
    const home = pageAt(session.state, '/')!;
    expect(home.rootIds).toHaveLength(count);
    expect(home.rootIds[0]).toBe(heroId);
    expect((home.nodes[heroId] as InstanceNode).props.heading).toBe('New headline');
    expect((home.nodes[heroId] as InstanceNode).props.lead).toBe(lead);
  });

  it('removes other theme sections when asked, and puts the rest in the requested order', async () => {
    const { session, run } = await setup([
      () => [
        call('r1', 'upsert_page_with_sections', {
          slug: 'home',
          removeOtherSections: true,
          sections: [
            { componentId: 'cta.banner', props: { heading: 'First' } },
            { componentId: 'hero.split', props: { heading: 'Second' } }
          ]
        })
      ],
      () => finish()
    ]);
    await run('Rebuild the home page');
    expect(componentsOn(session.state, '/')).toEqual(['cta.banner', 'hero.split']);
  });

  it('removes forked and custom project sections when asked, but leaves layout that is not an instance', async () => {
    let layoutId = '';
    let notes: InstanceNode[] = [];
    const { session, run } = await setup(
      [
        () => [
          call('r1', 'upsert_page_with_sections', {
            slug: 'home',
            removeOtherSections: true,
            sections: [{ componentId: 'hero.split', props: { heading: 'Only this' } }]
          })
        ],
        () => finish()
      ],
      {},
      'business',
      (s) => {
        // Hand-built layout at the page root is not a section the macro can express, so it must survive.
        const home = s.pages[s.site.homePageId];
        layoutId = 'n_layout';
        home.nodes[layoutId] = { id: layoutId, kind: 'text', tag: 'p', text: 'Hand-made note' };
        home.rootIds.push(layoutId);
        // A theme block put at the root by hand (#664): the macro cannot place one there, so it never removes one.
        const block = makeInstance(s.components[installComponent(s, 'block.feature')], { title: 'Kept by hand' });
        home.nodes[block.id] = block;
        home.rootIds.push(block.id);
        // Two sections of the project's own built in the editor, one of them to be converted to code.
        const note = projectDesign(s, {
          componentId: 'project.note',
          name: 'Note',
          properties: { text: P.str('Text', 'Open late on Fridays') },
          parts: { root: { nodeId: 'root', label: 'Section' } },
          build: (b) => b.el('root', 'section', { name: 'Section' }, [b.text('text', 'p', prop('text'), { name: 'Text' })])
        });
        notes = [makeInstance(note), makeInstance(note)];
        for (const n of notes) home.nodes[n.id] = n;
        home.rootIds.splice(1, 0, ...notes.map((n) => n.id));
      }
    );
    const home = () => pageAt(session.state, '/')!;
    const instanceOf = (componentId: string) =>
      home().rootIds.find((id) => session.state.components[(home().nodes[id] as InstanceNode).definitionId]?.componentId === componentId)!;
    const homeOwner = { kind: 'page' as const, id: session.state.site.homePageId };
    const testimonials = (home().nodes[instanceOf('testimonials.grid')] as InstanceNode).definitionId;
    const fork = await session.apply(
      { operations: [{ type: 'component.fork', definitionId: testimonials }] },
      { label: 'Edit everywhere', source: 'user' }
    );
    expect(fork.ok).toBe(true);
    const unique = await session.apply(
      { operations: [{ type: 'component.makeUnique', owner: homeOwner, nodeId: instanceOf('cta.banner'), name: 'Our banner' }] },
      { label: 'Make unique', source: 'user' }
    );
    expect(unique.ok).toBe(true);
    const code = await session.apply(
      { operations: [{ type: 'component.convertToCode', owner: homeOwner, nodeId: notes[0].id, name: 'Note code' }] },
      { label: 'Convert to code', source: 'user' }
    );
    expect(code.ok).toBe(true);
    const defs = home()
      .rootIds.filter((id) => home().nodes[id].kind === 'instance')
      .map((id) => session.state.components[(home().nodes[id] as InstanceNode).definitionId]);
    // Foundation's sections are code, and so are the copies Edit everywhere and Make unique take of them.
    expect(
      defs
        .filter((d) => d.owner === 'project')
        .map((d) => d.kind)
        .sort()
    ).toEqual(['code', 'code', 'code', 'managed']);

    await run('Rebuild the home page with just a hero');
    expect(
      home().rootIds.map((id) =>
        home().nodes[id].kind === 'instance' ? session.state.components[(home().nodes[id] as InstanceNode).definitionId].componentId : id
      )
    ).toEqual(['hero.split', layoutId, 'block.feature']);
    expect((home().nodes[home().rootIds[0]] as InstanceNode).props.heading as string).toBe('Only this');
  });

  it('rewrites copy in an existing team without losing the portraits it leaves out', async () => {
    const portraits = ['a_p1', 'a_p2', 'a_p3'];
    const people = [
      { name: 'Hannah Wells', role: 'Founder', bio: 'Hannah leads every project from the first sketch.' },
      { name: 'Marcus Lee', role: 'Project manager', bio: 'Marcus keeps budgets honest.' },
      { name: 'Sofia Alvarez', role: 'Interior designer', bio: 'Sofia chooses every finish.' }
    ];
    const { session, run } = await setup(
      [
        () => [call('t1', 'upsert_page_with_sections', { slug: 'about', sections: [{ componentId: 'team.grid', props: { people } }] })],
        () => finish()
      ],
      {},
      'business',
      (s) => {
        for (const id of portraits)
          s.assets.assets[id] = {
            id,
            name: id,
            file: `static/assets/${id}.jpg`,
            mime: 'image/jpeg',
            bytes: 1,
            width: 10,
            height: 10,
            hash: 'x',
            kind: 'image',
            createdAt: ''
          };
        const about = Object.values(s.pages).find((p) => p.route === '/about/')!;
        const team = about.rootIds
          .map((id) => about.nodes[id] as InstanceNode)
          .find((n) => s.components[n.definitionId]?.componentId === 'team.grid')!;
        (team.props.people as ListItem[]).forEach((p, i) => (p.portrait = { assetId: portraits[i], alt: `Portrait of ${p.name}` }));
      }
    );
    const team = () => {
      const about = pageAt(session.state, '/about/')!;
      return about.rootIds
        .map((id) => about.nodes[id] as InstanceNode)
        .find((n) => session.state.components[n.definitionId]?.componentId === 'team.grid')!;
    };
    const ids = (team().props.people as ListItem[]).map((p) => p.id);
    await run('Rewrite the team bios');
    const after = team().props.people as ListItem[];
    expect(after.map((p) => p.bio)).toEqual(people.map((p) => p.bio));
    expect(after.map((p) => p.role)).toEqual(people.map((p) => p.role));
    expect(after.map((p) => p.portrait)).toEqual(portraits.map((assetId, i) => ({ assetId, alt: `Portrait of ${people[i].name}` })));
    expect(after.map((p) => p.id)).toEqual(ids);
  });

  it('matches team members by id or unchanged name, never by position', async () => {
    const portraits = ['a_p1', 'a_p2', 'a_p3'];
    const teamOf = (s: ProjectState) => {
      const about = pageAt(s, '/about/')!;
      return about.rootIds
        .map((id) => about.nodes[id] as InstanceNode)
        .find((n) => s.components[n.definitionId]?.componentId === 'team.grid')!;
    };
    let ids: string[] = [];
    const { session, run } = await setup(
      [
        () => {
          ids = (teamOf(session.state).props.people as ListItem[]).map((p) => p.id);
          const people = [
            { name: 'Sofia Alvarez', bio: 'Now first.' },
            { id: ids[0], name: 'Hannah Wells-Grant', bio: 'Renamed, with her id.' },
            { name: 'Dana Fox', role: 'Junior designer', bio: 'Joined this year.' }
          ];
          return [call('t1', 'upsert_page_with_sections', { slug: 'about', sections: [{ componentId: 'team.grid', props: { people } }] })];
        },
        () => finish()
      ],
      {},
      'business',
      (s) => {
        for (const id of portraits)
          s.assets.assets[id] = {
            id,
            name: id,
            file: `static/assets/${id}.jpg`,
            mime: 'image/jpeg',
            bytes: 1,
            width: 10,
            height: 10,
            hash: 'x',
            kind: 'image',
            createdAt: ''
          };
        (teamOf(s).props.people as ListItem[]).forEach((p, i) => (p.portrait = { assetId: portraits[i], alt: `Portrait of ${p.name}` }));
      }
    );
    await run('Reorder the team, rename Hannah and add Dana');
    const people = teamOf(session.state).props.people as Array<ListItem & { portrait: { assetId: string | null } }>;
    expect(people.map((p) => [p.id, p.name, p.role, p.portrait.assetId])).toEqual([
      [ids[2], 'Sofia Alvarez', 'Interior designer', 'a_p3'],
      [ids[0], 'Hannah Wells-Grant', 'Founder & lead designer', 'a_p1'],
      [expect.any(String), 'Dana Fox', 'Junior designer', null]
    ]);
    expect(ids).not.toContain(people[2].id);
  });

  it('updates a fork requested by its definition, not an earlier theme copy of the same section', async () => {
    let forkId = '';
    const { session, run } = await setup([
      () => [
        call('f1', 'upsert_page_with_sections', {
          slug: 'home',
          removeOtherSections: true,
          sections: [{ componentId: forkId, props: { heading: 'The fork' } }]
        })
      ],
      () => finish()
    ]);
    const homeId = session.state.site.homePageId;
    const home = () => session.state.pages[homeId];
    const ctaId = home().rootIds.find(
      (id) => session.state.components[(home().nodes[id] as InstanceNode).definitionId]?.componentId === 'cta.banner'
    )!;
    const fork = await session.apply(
      { operations: [{ type: 'component.fork', definitionId: (home().nodes[ctaId] as InstanceNode).definitionId }] },
      { label: 'Edit everywhere', source: 'user' }
    );
    forkId = (fork.results![0] as { definitionId: string }).definitionId;
    const theme = await session.apply(
      { operations: [{ type: 'node.insert', owner: { kind: 'page', id: homeId }, index: 0, componentId: 'cta.banner' }] },
      { label: 'Add banner', source: 'user' }
    );
    expect(theme.ok).toBe(true);
    expect(session.state.components[(home().nodes[home().rootIds[0]] as InstanceNode).definitionId].owner).toBe('theme');

    await run('Keep only our banner');
    expect(home().rootIds).toEqual([ctaId]);
    expect((home().nodes[ctaId] as InstanceNode).definitionId).toBe(forkId);
    expect((home().nodes[ctaId] as InstanceNode).props.heading).toBe('The fork');
  });

  it('gives a fork to the request that names its definition, even after a catalogue request for the same section', async () => {
    let forkId = '';
    const { session, run } = await setup([
      () => [
        call('f1', 'upsert_page_with_sections', {
          slug: 'home',
          removeOtherSections: true,
          sections: [
            { componentId: 'cta.banner', props: { heading: 'Theme copy' } },
            { componentId: forkId, props: { heading: 'The fork' } }
          ]
        })
      ],
      () => finish()
    ]);
    const homeId = session.state.site.homePageId;
    const home = () => session.state.pages[homeId];
    const ctaId = home().rootIds.find(
      (id) => session.state.components[(home().nodes[id] as InstanceNode).definitionId]?.componentId === 'cta.banner'
    )!;
    const fork = await session.apply(
      { operations: [{ type: 'component.fork', definitionId: (home().nodes[ctaId] as InstanceNode).definitionId }] },
      { label: 'Edit everywhere', source: 'user' }
    );
    forkId = (fork.results![0] as { definitionId: string }).definitionId;
    await run('A theme banner, then ours');
    const [first, second] = home().rootIds.map((id) => home().nodes[id] as InstanceNode);
    expect(home().rootIds).toHaveLength(2);
    expect(second.id).toBe(ctaId);
    expect(second.props.heading).toBe('The fork');
    expect(first.props.heading).toBe('Theme copy');
    expect(session.state.components[first.definitionId].owner).toBe('theme');
  });

  it('keeps an omitted portrait whose asset has gone missing instead of rejecting the copy edit', async () => {
    const { session, run } = await setup(
      [
        () => [
          call('m1', 'upsert_page_with_sections', {
            slug: 'about',
            sections: [{ componentId: 'team.grid', props: { people: [{ name: 'Hannah Wells', bio: 'New bio.' }] } }]
          })
        ],
        (req) => {
          expect(lastResult(req).ok).toBe(true);
          return finish();
        }
      ],
      {},
      'business',
      (s) => {
        const about = Object.values(s.pages).find((p) => p.route === '/about/')!;
        const team = about.rootIds
          .map((id) => about.nodes[id] as InstanceNode)
          .find((n) => s.components[n.definitionId]?.componentId === 'team.grid')!;
        (team.props.people as ListItem[])[0].portrait = { assetId: 'a_gone', alt: 'Hannah' };
      }
    );
    await run('Rewrite Hannah’s bio');
    const about = pageAt(session.state, '/about/')!;
    const team = about.rootIds
      .map((id) => about.nodes[id] as InstanceNode)
      .find((n) => session.state.components[n.definitionId]?.componentId === 'team.grid')!;
    expect((team.props.people as ListItem[]).map((p) => [p.name, p.bio, p.portrait])).toEqual([
      ['Hannah Wells', 'New bio.', { assetId: 'a_gone', alt: 'Hannah' }]
    ]);
  });

  it('never fills a link this call cleared, even when its page now has the waiting route', async () => {
    const { session, run } = await setup([
      () => [
        call('o1', 'upsert_page_with_sections', {
          slug: 'offers',
          title: 'Offers',
          sections: [{ componentId: 'cta.banner', props: { heading: 'Offer', primaryLink: '/booking/' } }]
        })
      ],
      () => [
        call('o2', 'apply_operations', {
          expectedRevision: session.revision,
          operations: [{ type: 'page.update', pageId: pageAt(session.state, '/offers/')!.id, route: '/booking/' }]
        })
      ],
      () => [
        call('o3', 'upsert_page_with_sections', { slug: 'booking', sections: [{ componentId: 'cta.banner', props: { primaryLink: '' } }] })
      ],
      () => finish()
    ]);
    await run('Make an offers page, move it to booking and clear its link');
    const page = pageAt(session.state, '/booking/')!;
    expect((page.nodes[page.rootIds[0]] as InstanceNode).props.primaryLink).toEqual({ type: 'none', target: '' });
  });

  it('lets a new link value replace one still waiting, and keeps a waiting link an update leaves out', async () => {
    const cta = {
      componentId: 'cta.banner',
      props: { heading: 'Book', primaryLink: '/booking/', secondaryLabel: 'Later', secondaryLink: '/later/' }
    };
    const first = {
      slug: 'pricing',
      title: 'Pricing',
      sections: [
        { componentId: 'intro.page', props: { heading: 'Pricing' } },
        {
          componentId: 'pricing.plans',
          props: {
            plans: [
              { name: 'One', price: '$1', features: 'A', actionLink: '/booking/' },
              { name: 'Two', price: '$2', features: 'B', actionLink: '/later/' }
            ]
          }
        },
        cta
      ]
    };
    // Reordered rows, a new route for One, an omitted link for Two; the banner's first link is cleared and its second omitted.
    const update = {
      slug: 'pricing',
      sections: [
        {
          componentId: 'pricing.plans',
          props: {
            plans: [
              { name: 'Two', price: '$3' },
              { name: 'One', actionLink: '/reserve/' }
            ]
          }
        },
        { componentId: 'cta.banner', props: { primaryLink: '' } }
      ]
    };
    const stub = (slug: string) => ({ slug, title: slug, sections: [{ componentId: 'intro.page', props: { heading: slug } }] });
    const { session, run } = await setup([
      () => [call('p1', 'upsert_page_with_sections', first)],
      () => [call('p2', 'upsert_page_with_sections', update)],
      () => [call('p3', 'upsert_page_with_sections', stub('booking'))],
      () => [call('p4', 'upsert_page_with_sections', stub('later'))],
      (req) => {
        expect(lastResult(req).linksWaitingForPages).toEqual(['/reserve/']);
        return [call('p5', 'upsert_page_with_sections', stub('reserve'))];
      },
      () => finish()
    ]);
    await run('Build pricing, change its links, then build the pages');
    const page = pageAt(session.state, '/pricing/')!;
    const nodes = page.rootIds.map((id) => page.nodes[id] as InstanceNode);
    const plans = nodes.find((n) => Array.isArray(n.props.plans))!.props.plans as Array<ListItem & { actionLink: LinkValue }>;
    const target = (route: string) => ({ type: 'page', target: pageAt(session.state, route)!.id });
    expect(plans.map((i) => [i.name, i.price, i.actionLink])).toEqual([
      ['Two', '$3', target('/later/')],
      ['One', '$1', target('/reserve/')]
    ]);
    const banner = nodes.find((n) => n.props.primaryLink !== undefined)!;
    expect([banner.props.primaryLink, banner.props.secondaryLink]).toEqual([{ type: 'none', target: '' }, target('/later/')]);
  });

  it('connects a link to a page built later, including a link inside a list item', async () => {
    const pricing = {
      slug: 'pricing',
      title: 'Pricing',
      sections: [
        { componentId: 'intro.page', props: { heading: 'Pricing' } },
        {
          componentId: 'pricing.plans',
          props: { plans: [{ name: 'One', price: '$1', features: 'A', actionLabel: 'Book', actionLink: '/booking/' }] }
        }
      ]
    };
    const { session, run } = await setup([
      () => [call('p1', 'upsert_page_with_sections', pricing)],
      (req) => {
        expect(lastResult(req).linksWaitingForPages).toEqual(['/booking/']);
        return [
          call('p2', 'upsert_page_with_sections', {
            slug: 'booking',
            title: 'Booking',
            sections: [
              { componentId: 'intro.page', props: { heading: 'Book' } },
              { componentId: 'contact.form', props: { heading: 'Form' } }
            ]
          })
        ];
      },
      () => finish()
    ]);
    const { result } = await run('Build pricing and booking pages');
    expect(result?.validation).not.toContainEqual(expect.stringContaining('still'));
    expect(result?.validation).not.toContainEqual(expect.stringContaining('go anywhere'));
    expect(result?.incomplete).toBeUndefined();
    const page = pageAt(session.state, '/pricing/')!;
    const plans = (page.nodes[page.rootIds[1]] as InstanceNode).props.plans as Array<{ actionLink: LinkValue }>;
    expect(plans[0].actionLink).toEqual({ type: 'page', target: pageAt(session.state, '/booking/')!.id });
  });

  it('builds several pages in one turn and treats a replayed call ID as already done', async () => {
    const about = { slug: 'team', title: 'Team', sections: [{ componentId: 'intro.page' }, { componentId: 'team.grid' }] };
    const { session, adapter, run } = await setup([
      () => [calls(['m1', 'upsert_page_with_sections', services], ['m2', 'upsert_page_with_sections', about])],
      () => [call('m1', 'upsert_page_with_sections', services)],
      () => finish()
    ]);
    await run('Add services and team pages');
    expect(pageAt(session.state, '/services/')).toBeDefined();
    expect(pageAt(session.state, '/team/')).toBeDefined();
    expect(Object.values(session.state.pages).filter((p) => p.title === 'Services')).toHaveLength(1);
    expect(adapter.requests[1].items.filter((i) => i.kind === 'tool_result' && !i.isError)).toHaveLength(2);
  });

  it('cannot leave a selection-scoped run', async () => {
    let hero = '';
    const { session, adapter, run } = await setup([() => [call('s1', 'upsert_page_with_sections', services)], () => finish()], {
      contextWindowTokens: 8000,
      toolCalling: 'constrained-json',
      maxOutputTokens: 2000
    });
    hero = pageAt(session.state, '/')!.rootIds[0];
    await run('Change this', { owner: { kind: 'page', id: session.state.site.homePageId }, instancePath: [], nodeId: hero });
    expect(pageAt(session.state, '/services/')).toBeUndefined();
    expect(JSON.stringify(adapter.requests[1].items.at(-1))).toContain('Unknown tool');
  });
});

describe('withStoredFields', () => {
  const schema = catalogueComponent('foundation', 'team.grid')!.properties.people as Extract<PropSchema, { type: 'list' }>;
  const person = (id: string, name: string, assetId: string) => ({
    id,
    name,
    role: `${name}'s role`,
    bio: '',
    portrait: { assetId, alt: name }
  });

  it('lets an id claim its item before a title can, and never matches a repeated or unknown id', () => {
    const stored = [person('i1', 'Hannah', 'a1'), person('i2', 'Marcus', 'a2')];
    const r = withStoredFields(
      schema,
      [
        { name: 'Hannah', bio: 'title only' },
        { id: 'i1', name: 'Hannah W', bio: 'by id' },
        { id: 'i1', name: 'Again' },
        { id: 'zz', name: 'Marcus' }
      ],
      stored
    );
    expect(r.ids).toEqual([undefined, 'i1', undefined, undefined]);
    expect(r.items).toEqual([
      { name: 'Hannah', bio: 'title only' },
      { ...stored[0], name: 'Hannah W', bio: 'by id' },
      { name: 'Again' },
      { name: 'Marcus' }
    ]);
  });

  it('matches a title only when it is unique on both sides', () => {
    const stored = [person('i1', 'Ada', 'a1'), person('i2', 'Bea', 'a2'), person('i3', 'Bea', 'a3')];
    const r = withStoredFields(
      schema,
      [
        { name: 'Ada', bio: 'one' },
        { name: 'Ada', bio: 'two' },
        { name: 'Bea', bio: 'three' },
        { name: '  ', bio: 'blank' }
      ],
      stored
    );
    expect(r.ids).toEqual([undefined, undefined, undefined, undefined]);
    expect(withStoredFields(schema, [{ name: 'Ada', bio: 'one' }], stored).ids).toEqual(['i1']);
  });

  it('matches nothing by an id two stored items share, and copies what it inherits', () => {
    const stored = [person('d', 'Ada', 'a1'), person('d', 'Bea', 'a2'), person('i3', 'Cy', 'a3')];
    expect(withStoredFields(schema, [{ id: 'd', name: 'Ada', bio: 'x' }], stored).ids).toEqual([undefined]);
    const r = withStoredFields(schema, [{ name: 'Cy', bio: 'x' }], stored);
    expect(r.ids).toEqual(['i3']);
    expect((r.items[0] as (typeof stored)[number]).portrait).toEqual(stored[2].portrait);
    expect((r.items[0] as (typeof stored)[number]).portrait).not.toBe(stored[2].portrait);
  });
});

describe('update_site_brand', () => {
  it('keeps a deliberate footer label and changes only the number behind it', async () => {
    const { session, run } = await setup(
      [
        () => [call('b1', 'update_site_brand', { contactEmail: 'bookings@kloof.example', contactPhone: '+1 202 555 0142' })],
        () => finish()
      ],
      {},
      'business',
      (s) => {
        const footer = s.site.shell.footer.nodes[s.site.shell.footer.rootIds[0]] as InstanceNode;
        const phone = (footer.props.contact as Array<ListItem & { link: LinkValue }>).find((c) => c.link.type === 'tel')!;
        phone.label = 'Call reception';
      }
    );
    await run('Our email is bookings@kloof.example and our number is +1 202 555 0142');
    const contact = shellProps(session.state, 'footer').contact as Array<{ label: string; link: LinkValue }>;
    expect(contact.find((c) => c.link.type === 'tel')).toMatchObject({
      label: 'Call reception',
      link: { type: 'tel', target: '+12025550142' }
    });
    // A footer label that showed the old address shows the new one.
    expect(contact.find((c) => c.link.type === 'email')).toMatchObject({
      label: 'bookings@kloof.example',
      link: { type: 'email', target: 'bookings@kloof.example' }
    });
  });

  it('keeps a deliberate footer email label too', async () => {
    const { session, run } = await setup(
      [() => [call('b1', 'update_site_brand', { contactEmail: 'bookings@kloof.example' })], () => finish()],
      {},
      'business',
      (s) => {
        const footer = s.site.shell.footer.nodes[s.site.shell.footer.rootIds[0]] as InstanceNode;
        (footer.props.contact as Array<ListItem & { link: LinkValue }>).find((c) => c.link.type === 'email')!.label = 'Email the studio';
      }
    );
    await run('Our email is bookings@kloof.example');
    const contact = shellProps(session.state, 'footer').contact as Array<{ label: string; link: LinkValue }>;
    expect(contact.find((c) => c.link.type === 'email')).toMatchObject({
      label: 'Email the studio',
      link: { type: 'email', target: 'bookings@kloof.example' }
    });
  });

  it('makes the email and number the site’s own, which the Contact section, its action and the footer show (#1368)', async () => {
    const { session, adapter, run } = await setup(
      [
        () => [call('b1', 'update_site_brand', { contactEmail: 'bookings@kloof.example', contactPhone: '+1 202 555 0142' })],
        () => finish()
      ],
      {},
      'business'
    );
    await run('Our email is bookings@kloof.example and our number is +1 202 555 0142');
    const s = session.state;
    expect(s.site.identity).toMatchObject({ email: 'bookings@kloof.example', telephone: '+1 202 555 0142' });
    const page = Object.values(s.pages).find((p) => p.route === '/contact/')!;
    const section = Object.values(page.nodes).find(
      (n): n is InstanceNode => n.kind === 'instance' && s.components[n.definitionId]?.componentId === 'contact.details'
    )!;
    const items = section.props.items as Array<{ value: string; link: LinkValue }>;
    expect(items.slice(0, 2).map((i) => [i.value, i.link])).toEqual([
      ['bookings@kloof.example', { type: 'email', target: 'bookings@kloof.example' }],
      ['+1 202 555 0142', { type: 'tel', target: '+12025550142' }]
    ]);
    expect(section.props.actionLink).toEqual({ type: 'email', target: 'bookings@kloof.example' });
    const contact = shellProps(s, 'footer').contact as Array<{ label: string; link: LinkValue }>;
    expect(contact.map((c) => [c.label, c.link])).toEqual([
      ['bookings@kloof.example', { type: 'email', target: 'bookings@kloof.example' }],
      ['+1 202 555 0142', { type: 'tel', target: '+12025550142' }],
      ['12 Harbor Lane, Millbrook', { type: 'none', target: '' }]
    ]);
    const r = JSON.parse((adapter.requests[1].items.at(-1) as { content: string }).content);
    expect(r.warnings).toBeUndefined();
  });

  it('says which pages still show an email cleared before, which the new one leaves alone (#6841)', async () => {
    const { session, adapter, run } = await setup(
      [
        () => [call('b1', 'update_site_brand', { contactEmail: 'office@kloof.example' })],
        () => [call('b2', 'update_site_brand', { contactEmail: 'office@kloof.example' })],
        () => finish()
      ],
      {},
      'business',
      (s) => {
        const set = (email: string | null) => ({ type: 'site.update', identity: { email } }) as EditOperation;
        Object.assign(s, applyOperations(s, [set('me@home.example'), set(null)]).state);
      }
    );
    await run('Our email is office@kloof.example');
    const contact = shellProps(session.state, 'footer').contact as Array<{ label: string; link: LinkValue }>;
    expect(contact[0]).toMatchObject({ label: 'me@home.example', link: { type: 'email', target: 'me@home.example' } });
    expect(session.state.site.identity).toMatchObject({ email: 'office@kloof.example' });
    // Said again when the same email is sent again, which changes nothing by itself.
    for (const request of [1, 2]) {
      const r = JSON.parse((adapter.requests[request].items.at(-1) as { content: string }).content);
      expect(r.warnings).toEqual([
        'The email cleared from the site\'s details before is still on the footer and “Contact”. Send site.update with reconnectDetails ["email"] if they should show the new one.'
      ]);
    }
  });

  it('follows a footer the design gives its rows, adding none beside them', async () => {
    const { session, run } = await setup(
      [() => [call('b1', 'update_site_brand', { contactEmail: 'bookings@kloof.example' })], () => finish()],
      {},
      'business',
      (s) => {
        delete (s.site.shell.footer.nodes[s.site.shell.footer.rootIds[0]] as InstanceNode).props.contact;
      }
    );
    await run('Our email is bookings@kloof.example');
    const contact = shellProps(session.state, 'footer').contact as Array<{ label: string; link: LinkValue }>;
    expect(contact.map((c) => [c.label, c.link])).toEqual([
      ['bookings@kloof.example', { type: 'email', target: 'bookings@kloof.example' }],
      ['+1 555 0134', { type: 'tel', target: '+15550134' }],
      ['12 Harbor Lane, Millbrook', { type: 'none', target: '' }]
    ]);
  });

  it('says so when only a row’s words follow and its link opens an inbox of the author’s own', async () => {
    const { session, adapter, run } = await setup(
      [() => [call('b1', 'update_site_brand', { contactEmail: 'office@kloof.example' })], () => finish()],
      {},
      'business',
      (s) => {
        const footer = s.site.shell.footer.nodes[s.site.shell.footer.rootIds[0]] as InstanceNode;
        (footer.props.contact as Array<ListItem & { link: LinkValue }>).find((c) => c.link.type === 'email')!.link = {
          type: 'email',
          target: 'tickets@kloof.example'
        };
      }
    );
    await run('Our email is office@kloof.example');
    const r = JSON.parse((adapter.requests[1].items.at(-1) as { content: string }).content);
    expect(r.warnings).toEqual([expect.stringContaining("The footer's email link opens an address of the author's own")]);
    expect(session.state.site.identity).toMatchObject({ email: 'office@kloof.example' });
    // The words showed the sample, so they follow; the link stays the author's.
    const contact = shellProps(session.state, 'footer').contact as Array<{ label: string; link: LinkValue }>;
    expect(contact[0]).toMatchObject({ label: 'office@kloof.example', link: { type: 'email', target: 'tickets@kloof.example' } });
  });

  it('leaves a footer email of the author’s own as it is, and says so', async () => {
    const { session, adapter, run } = await setup(
      [() => [call('b1', 'update_site_brand', { contactEmail: 'office@kloof.example' })], () => finish()],
      {},
      'business',
      (s) => {
        const footer = s.site.shell.footer.nodes[s.site.shell.footer.rootIds[0]] as InstanceNode;
        Object.assign(
          (footer.props.contact as Array<ListItem & { link: LinkValue }>).find((c) => c.link.type === 'email')!,
          { label: 'Bookings', link: { type: 'email', target: 'tickets@kloof.example' } }
        );
      }
    );
    await run('Our email is office@kloof.example');
    const contact = shellProps(session.state, 'footer').contact as Array<{ label: string; link: LinkValue }>;
    expect(contact.filter((c) => c.link.type === 'email')).toEqual([
      expect.objectContaining({ label: 'Bookings', link: { type: 'email', target: 'tickets@kloof.example' } })
    ]);
    expect(session.state.site.identity).toMatchObject({ email: 'office@kloof.example' });
    const r = JSON.parse((adapter.requests[1].items.at(-1) as { content: string }).content);
    expect(r.warnings).toEqual([expect.stringContaining("The footer's email link opens an address of the author's own")]);
  });

  it('updates the site, header, footer and derived color tokens together', async () => {
    const { session, run } = await setup([
      () => [
        call('b1', 'update_site_brand', {
          siteName: 'Harbour Plumbing',
          tagline: 'Fast, honest repairs.',
          brandColor: '#0b5cad',
          headingFont: 'Lora',
          bodyFont: 'DM Sans',
          contactEmail: 'help@harbour.example',
          contactPhone: '+1 555 0199'
        })
      ],
      () => finish()
    ]);
    await run('Rebrand this as Harbour Plumbing');
    const s = session.state;
    expect(s.site.name).toBe('Harbour Plumbing');
    expect(shellProps(s, 'header').siteName).toBe('Harbour Plumbing');
    const footer = shellProps(s, 'footer');
    expect(footer.siteName).toBe('Harbour Plumbing');
    expect(footer.tagline).toBe('Fast, honest repairs.');
    expect(String(footer.copyright)).toContain('Harbour Plumbing');
    expect(String(footer.copyright)).not.toContain('Test Studio');
    const contact = footer.contact as Array<{ label: string; link: LinkValue }>;
    expect(contact.find((c) => c.link.type === 'email')).toMatchObject({
      label: 'help@harbour.example',
      link: { target: 'help@harbour.example' }
    });
    expect(contact.find((c) => c.link.type === 'tel')).toMatchObject({ label: '+1 555 0199', link: { target: '+15550199' } });
    expect(s.tokens.overrides['color.brand']).toBe('#0b5cad');
    // White on-brand text is already the theme's value, so it needs no override.
    for (const id of ['color.brand-strong', 'color.inverse']) expect(s.tokens.overrides[id]).toBeDefined();
    expect(String(s.tokens.overrides['font.display'])).toContain('Lora Variable');
    expect(String(s.tokens.overrides['font.body'])).toContain('DM Sans Variable');
    expect(await compileProject(s)).toEqual([]);
  });

  it('keeps a tagline asked for in the same call as a new description the tagline followed (#1882)', async () => {
    const start = createStarterState('business', 'Test Studio', false);
    const was = start.site.description;
    const { session, run } = await setup([
      () => [call('b1', 'update_site_brand', { description: 'Fast, honest repairs across the harbour.', tagline: was })],
      () => finish()
    ]);
    await run('New description, same tagline');
    expect(session.state.site.description).toBe('Fast, honest repairs across the harbour.');
    expect(shellProps(session.state, 'footer').tagline).toBe(was);
  });

  it('keeps the mark on a tagline of the author’s own that a new description comes to match (#1882)', async () => {
    const { session, run } = await setup(
      [() => [call('b1', 'update_site_brand', { description: 'Baked here.', tagline: 'Baked here.' })], () => finish()],
      {},
      'business',
      (s) => {
        (s.site.shell.footer.nodes[s.site.shell.footer.rootIds[0]] as InstanceNode).props.tagline = 'Baked here.';
      }
    );
    await run('Use the tagline as the description');
    expect(session.state.site.description).toBe('Baked here.');
    const after = applyOperations(session.state, [{ type: 'site.update', description: 'Bread and pastries.' }]).state;
    expect(shellProps(after, 'footer').tagline).toBe('Baked here.');
  });

  it('takes a description too long for the tagline when a tagline of its own comes with it (#1882)', async () => {
    const long = 'Fast, honest plumbing repairs across the whole harbour, day and night.';
    const { session, run } = await setup(
      [() => [call('b1', 'update_site_brand', { description: long, tagline: 'Fast, honest repairs.' })], () => finish()],
      {},
      'business',
      (s) => {
        const footer = s.site.shell.footer.nodes[s.site.shell.footer.rootIds[0]] as InstanceNode;
        (s.components[footer.definitionId].properties.tagline as { maxLength?: number }).maxLength = 40;
      }
    );
    await run('New description and tagline');
    expect(session.state.site.description).toBe(long);
    expect(shellProps(session.state, 'footer').tagline).toBe('Fast, honest repairs.');
  });

  it('sets the tagline asked for in every footer, a required one too, when a long description comes with it (#1882)', async () => {
    const long = 'Fast, honest plumbing repairs across the whole harbour, day and night.';
    const { session, run } = await setup(
      [() => [call('b1', 'update_site_brand', { description: long, tagline: 'Fast, honest repairs.' })], () => finish()],
      {},
      'business',
      (s) => {
        const footer = s.site.shell.footer.nodes[s.site.shell.footer.rootIds[0]] as InstanceNode;
        Object.assign(s.components[footer.definitionId].properties.tagline, { maxLength: 40, required: true });
        // A second placement of the footer, its tagline following the description too.
        const second = { ...structuredClone(footer), id: 'n_footer_two' };
        s.site.shell.footer.nodes[second.id] = second;
        s.site.shell.footer.rootIds.push(second.id);
      }
    );
    await run('New description and tagline');
    expect(session.state.site.description).toBe(long);
    const footers = session.state.site.shell.footer.rootIds.map(
      (id) => (session.state.site.shell.footer.nodes[id] as InstanceNode).props.tagline
    );
    expect(footers).toEqual(['Fast, honest repairs.', 'Fast, honest repairs.']);
  });

  it('keeps the mark on a tagline the footer shows from its design when the description comes to match it (#1882)', async () => {
    let shown = '';
    const { session, run } = await setup(
      [
        () => [
          call('b1', 'update_site_brand', {
            description: 'Thoughtful design for homes and small workplaces.',
            tagline: 'Thoughtful design for homes and small workplaces.'
          })
        ],
        () => finish()
      ],
      {},
      'business',
      (s) => {
        const footer = s.site.shell.footer.nodes[s.site.shell.footer.rootIds[0]] as InstanceNode;
        delete footer.props.tagline;
        shown = String(s.components[footer.definitionId].properties.tagline.default);
      }
    );
    expect(shown).toBe('Thoughtful design for homes and small workplaces.');
    await run('Use the footer’s words as the description');
    expect(session.state.site.description).toBe(shown);
    const after = applyOperations(session.state, [{ type: 'site.update', description: 'Bread and pastries.' }]).state;
    expect((after.site.shell.footer.nodes[after.site.shell.footer.rootIds[0]] as InstanceNode).props.tagline ?? shown).toBe(shown);
  });

  it('carries a new description into the footer’s tagline that showed the old one (#1882)', async () => {
    const { session, run } = await setup([
      () => [call('b1', 'update_site_brand', { description: 'Fast, honest repairs across the harbour.' })],
      () => finish()
    ]);
    await run('New description');
    expect(shellProps(session.state, 'footer').tagline).toBe('Fast, honest repairs across the harbour.');
  });

  it('refuses a font that is not installed, naming the field, and changes nothing', async () => {
    const { session, adapter, run } = await setup([
      () => [call('f1', 'update_site_brand', { siteName: 'Nope', headingFont: 'Comic Sans', brandColor: 'blue' })],
      () => finish()
    ]);
    await run('Rebrand');
    const r = JSON.parse((adapter.requests[1].items.at(-1) as { content: string }).content);
    expect(r.error.details.fields.map((f: { field: string }) => f.field).sort()).toEqual(['brandColor', 'headingFont']);
    expect(r.error.message).toContain('not installed');
    expect(session.state.site.name).toBe('Test Studio');
    expect(session.state.tokens.overrides).toEqual({});
  });

  it('sets a type scale with a new heading font in one batch, undone in one step', async () => {
    const { session, adapter, run } = await setup([
      () => [call('t1', 'update_site_brand', { headingFont: 'Lora', bodyFont: 'DM Sans', typeScale: 'bold-display' })],
      () => finish()
    ]);
    await run('Use Lora for headings, with big bold headlines');
    const schema = adapter.requests[0].tools.find((t) => t.name === 'update_site_brand')!.parameters as {
      properties: Record<string, { enum?: string[] }>;
    };
    expect(schema.properties.typeScale.enum).toEqual([...TYPE_SCALE_CHOICES]);
    const s = session.state;
    expect(String(s.tokens.overrides['font.display'])).toContain('Lora Variable');
    expect(String(s.tokens.overrides['font.body'])).toContain('DM Sans Variable');
    const want = scaleMetrics('bold-display');
    for (const role of TYPE_SCALE_ROLES) expect(s.tokens.overrides[role], role).toMatchObject(want[role]);
    // The styles keep following the fonts, so the new heading font shows in every heading.
    expect(s.tokens.overrides['text.display']).toMatchObject({ family: { token: 'font.display' }, weight: 480 });
    expect(s.tokens.overrides['text.h3']).toMatchObject({ family: { token: 'font.body' }, weight: 600 });
    expect(s.tokens.overrides['text.body']).toMatchObject({ family: { token: 'font.body' } });
    expect(lastResult(adapter.requests[1])).toMatchObject({ ok: true, changed: TYPE_SCALE_ROLES.length + 2 });
    expect(await compileProject(s)).toEqual([]);
    await session.undo();
    expect(session.state.tokens.overrides).toEqual({});
  });

  it('gives an imported font named as a brand font the fallback of its kind (#1490)', async () => {
    const font = (id: string, family: string, category: 'serif' | 'monospace') => ({
      id,
      name: family,
      file: `static/assets/${id}-1a2b3c4d.woff2`,
      mime: 'font/woff2',
      bytes: 1000,
      hash: `hash-${id}`,
      kind: 'font' as const,
      createdAt: '2026-01-01T00:00:00.000Z',
      font: { family, weight: '400', style: 'normal' as const, category }
    });
    const { session, run } = await setup(
      [() => [call('b1', 'update_site_brand', { headingFont: 'Source Serif 4', bodyFont: 'ibm plex mono' })], () => finish()],
      {},
      'business',
      (s) => {
        s.assets.assets.serif = font('serif', 'Source Serif 4', 'serif');
        s.assets.assets.mono = font('mono', 'IBM Plex Mono', 'monospace');
      }
    );
    await run('Use my serif for headings and my mono for body text');
    expect(session.state.tokens.overrides['font.display']).toBe("'Source Serif 4', Georgia, 'Times New Roman', serif");
    expect(session.state.tokens.overrides['font.body']).toBe("'IBM Plex Mono', ui-monospace, 'SF Mono', Menlo, Consolas, monospace");
  });

  it('lists every icon name in an icons section of its own, whole when read alone, and points the system prompt at it (#1915)', async () => {
    const { adapter, run } = await setup([() => [call('p1', 'read_project', { sections: ['icons'] })], () => finish()], {}, 'business');
    await run('Which icons can the feature cards use?');
    const result = lastResult(adapter.requests[1]);
    expect(result.icons).toEqual(Object.keys(ICONS));
    expect(result.icons).toEqual(expect.arrayContaining(['tiktok', 'bluesky', 'whatsapp', 'rss']));
    expect(adapter.requests[0].system).toContain('read_project with sections ["icons"]');
  });

  it('keeps component inventory separate from the style property reference in local Ask', async () => {
    const state = createStarterState('business', 'Test', false);
    const host = { state: () => state, revision: () => 2, pageEvidence: true } as unknown as ToolHost;
    const query = async (args: object) => (await executeTool('read_project', JSON.stringify(args), host, 'list')).content;
    const result = await query({ sections: ['components'] });
    expect(result).not.toHaveProperty('styleProperties');
    expect(result).not.toHaveProperty('pages');
    expect(result).toMatchObject({
      revision: 2,
      installedComponents: Object.values(state.components).map((d) =>
        expect.objectContaining({ definitionId: d.id, componentId: d.componentId })
      )
    });
    const full = await query({});
    expect(full).toHaveProperty('pages');
    expect(full).toHaveProperty('styleProperties');
  });

  it('keeps the local editor’s component lists short without losing available designs or block markers', async () => {
    const state = createStarterState('business', 'Test', false);
    const host = { state: () => state, revision: () => 7, deviceSections: { canMove: true } } as unknown as ToolHost;
    const query = async (args: object) => (await executeTool('read_project', JSON.stringify(args), host, 'list')).content;
    const expected = catalogueIndex(state).map(({ props: _props, parts: _parts, variants: _variants, ...entry }) => entry);
    const entries: unknown[] = [];
    do {
      const content = await query({ sections: ['catalogue'], offset: entries.length });
      expect(content).toMatchObject({
        ok: true,
        revision: 7,
        total: expected.length,
        offset: entries.length,
        catalogueNote: expect.stringContaining('read_component')
      });
      expect(JSON.stringify(content).length).toBeLessThan(7000);
      if (!content.ok || !Array.isArray(content.catalogue)) throw new Error('Expected a page of catalogue entries');
      expect(content.catalogue.length).toBeGreaterThan(0);
      entries.push(...content.catalogue);
      expect(content.nextOffset).toBe(entries.length === expected.length ? undefined : entries.length);
    } while (entries.length < expected.length);
    expect(entries).toEqual(expected);
    const local = await query({ sections: ['components'] });
    expect(local).not.toHaveProperty('styleProperties');
    expect(local).toMatchObject({
      installedComponents: Object.values(state.components).map((d) => expect.objectContaining({ definitionId: d.id, name: d.name }))
    });
    expect(await query({ sections: ['components', 'catalogue'] })).toMatchObject({ ok: false });
    expect(await query({})).toHaveProperty('styleProperties');
  });

  it('pages every theme contract in local Ask without filling the context window', async () => {
    const state = createStarterState('business', 'Test', false);
    const host = { state: () => state, revision: () => 7, pageEvidence: true } as unknown as ToolHost;
    const expected = catalogueIndex(state);
    const entries: unknown[] = [];
    do {
      const args = { sections: ['catalogue'], ...(entries.length ? { offset: entries.length } : {}) };
      const { content } = await executeTool('read_project', JSON.stringify(args), host, 'catalogue');
      expect(content).toMatchObject({
        ok: true,
        revision: 7,
        total: expected.length,
        offset: entries.length,
        catalogueNote: expect.stringContaining('theme')
      });
      expect(JSON.stringify(content).length).toBeLessThan(5000);
      if (!content.ok || !Array.isArray(content.catalogue)) throw new Error('Expected a page of catalogue entries');
      const { catalogue, nextOffset } = content;
      expect(catalogue.length).toBeGreaterThan(0);
      entries.push(...catalogue);
      expect(nextOffset).toBe(entries.length === expected.length ? undefined : entries.length);
    } while (entries.length < expected.length);
    expect(entries).toEqual(expected);
    for (const args of [
      { sections: ['tokens', 'catalogue'], offset: 2 },
      { sections: ['catalogue'], keys: [] },
      { sections: ['catalogue'], language: 'fr' }
    ]) {
      expect(await executeTool('read_project', JSON.stringify(args), host, 'invalid')).toMatchObject({
        ok: false,
        content: { error: { code: 'INVALID_ARGUMENT' } }
      });
    }
  });

  it('fits the Foundation catalogue into a dedicated read with every ID, block, slot and property signature', async () => {
    const state = createStarterState('business', 'Test', false);
    const host = { state: () => state, revision: () => 7 } as unknown as ToolHost;
    const result = (await executeTool('read_project', JSON.stringify({ sections: ['catalogue'] }), host, 'catalogue')).content;
    const expected = catalogueIndex(state);
    expect(JSON.stringify(result).length).toBeLessThanOrEqual(MAX_RESULT_CHARS);
    expect(result).toMatchObject({
      ok: true,
      revision: 7,
      catalogue: expected.map(({ parts: _parts, ...entry }) => entry),
      catalogueNote: expect.stringContaining('read_component')
    });
    expect(result).not.toHaveProperty('pages');
    expect(result).not.toHaveProperty('styleProperties');
    const mixed = (await executeTool('read_project', JSON.stringify({ sections: ['tokens', 'catalogue'] }), host, 'mixed')).content;
    expect(mixed).toHaveProperty('tokens');
    expect(mixed).toHaveProperty('catalogue');
    const cut = JSON.parse(serializeResult(mixed, 'read_project'));
    expect(cut).toMatchObject({ truncated: true, note: expect.stringContaining('["catalogue"]') });
    for (const description of [DESCRIPTIONS.read_project, BRIEFS.read_project]) {
      expect(description).toContain('catalogue');
      expect(description).toContain('offset');
      expect(description).toContain('pageIndex, redirects and tasks');
      expect(description).toContain('tokens');
      expect(description).toContain('nextOffset');
    }
  });

  it('reads the icon names alone, so no project summary beside them can cut them short (#1915)', async () => {
    const state = createStarterState('business', 'Test', false);
    const host = { state: () => state, revision: () => 7 } as unknown as ToolHost;
    const alone = await executeTool('read_project', JSON.stringify({ sections: ['icons'] }), host, 'i1');
    expect(alone.content).toEqual({
      ok: true,
      revision: 7,
      icons: Object.keys(ICONS),
      note: expect.stringContaining('search_assets lists each one that can be an icon with its iconValue')
    });
    const mixed = (await executeTool('read_project', JSON.stringify({ sections: ['catalogue', 'icons'] }), host, 'i2')).content as {
      error?: { code: string; message: string };
    };
    expect(mixed.error).toMatchObject({ code: 'INVALID_ARGUMENT', message: expect.stringMatching(/Read icons on its own/) });
    expect((await executeTool('read_project', JSON.stringify({ sections: ['catalogue'] }), host, 'i3')).content).not.toHaveProperty(
      'icons'
    );
  });

  it('lists the uploaded font families with their faces and whether a style uses them, and names them in the system prompt (#2021)', async () => {
    const face = (id: string, family: string, weight: string) => ({
      id,
      name: `${family} ${weight}`,
      file: `static/assets/${id}-1a2b3c4d.woff2`,
      mime: 'font/woff2',
      bytes: 1000,
      hash: `hash-${id}`,
      kind: 'font' as const,
      createdAt: '2026-01-01T00:00:00.000Z',
      font: { family, weight, style: 'normal' as const }
    });
    const { adapter, run } = await setup([() => [call('p1', 'read_project', {})], () => finish()], {}, 'business', (s) => {
      s.assets.assets.reg = face('reg', 'Brand Sans', '400');
      s.assets.assets.bold = face('bold', 'Brand Sans', '700');
      s.assets.assets.idle = face('idle', 'Idle Serif', '400');
      s.tokens.overrides['font.display'] = "'Brand Sans', system-ui, sans-serif";
    });
    await run('Which fonts did I upload?');
    const fonts = lastResult(adapter.requests[1]).projectFonts;
    expect(fonts).toEqual([
      {
        family: 'Brand Sans',
        faces: [
          { assetId: 'reg', weight: '400', style: 'normal' },
          { assetId: 'bold', weight: '700', style: 'normal' }
        ],
        used: true,
        usedByTokens: ['font.display']
      },
      { family: 'Idle Serif', faces: [{ assetId: 'idle', weight: '400', style: 'normal' }], used: false }
    ]);
    expect(adapter.requests[0].system).toMatch(
      /these font families are installed: [^.]*Brand Sans, Idle Serif \(Brand Sans, Idle Serif imported into Assets/
    );
  });

  describe('the font library’s families (#2284)', () => {
    const NOTICE = 'Copyright The Authors\n\nSIL Open Font License, Version 1.1';
    /** The main process's import, as a run reaches it: each family's file lands as one of the run's own changes. */
    const fontLibrary = (session: ProjectSession, added: string[], kept: Record<string, string> = {}) => ({
      fontLibrary: () => ({
        fontsource: async () => ({ ok: false as const, message: 'This test never asks Fontsource.' }),
        add: async (runId: string, { source, id }: LibraryFontRef) => {
          added.push(source === 'bundled' ? id : `${source}:${id}`);
          const f = FONT_LIBRARY.find((x) => x.id === id)!;
          // Files the project already has under a name of the author's own: the importer adds nothing and answers with it.
          if (kept[id]) return { ok: true, family: kept[id], stack: projectFontStack(session.state, kept[id]), ops: [] };
          const asset = {
            id: `font_${id.replace(/-/g, '_')}`,
            name: f.name,
            file: `static/assets/${id}-latin-1a2b3c4d.woff2`,
            mime: 'font/woff2',
            bytes: 1000,
            hash: `hash-${id}`,
            kind: 'font' as const,
            createdAt: '2026-01-01T00:00:00.000Z',
            font: { family: f.name, weight: '400', style: 'normal' as const, category: f.category },
            fontSource: { package: f.package, license: 'OFL-1.1', notice: NOTICE }
          };
          const op: EditOperation = { type: 'asset.add', asset };
          const r = await session.apply(
            { operations: [op] },
            { label: `Add ${f.name}`, source: 'ai', runId, history: false, fontLibrary: true }
          );
          return r.ok
            ? { ok: true, family: f.name, stack: projectFontStack(session.state, f.name), ops: [op] }
            : { ok: false, message: r.error?.message };
        }
      })
    });
    const holder: { session?: ProjectSession } = {};
    const withLibrary = (added: string[], kept: Record<string, string> = {}) => ({
      fontLibrary: () => fontLibrary(holder.session!, added, kept).fontLibrary()
    });

    it('offers the shipped families as brand fonts, adds the ones chosen, and sets the fonts to them, undone in one step', async () => {
      const added: string[] = [];
      const { session, adapter, run } = await setup(
        [() => [call('b1', 'update_site_brand', { headingFont: 'Cormorant Garamond', bodyFont: 'work sans' })], () => finish()],
        {},
        'business',
        undefined,
        withLibrary(added)
      );
      holder.session = session;
      await run('Use Cormorant Garamond for headings and Work Sans for body text');
      const schema = adapter.requests[0].tools.find((t) => t.name === 'update_site_brand')!.parameters as {
        properties: Record<string, { enum?: string[]; description?: string }>;
      };
      expect(schema.properties.headingFont.description).toContain(`The font library ships ${FONT_LIBRARY.map((f) => f.name).join(', ')}.`);
      expect(adapter.requests[0].system).toContain(
        `Choosing one the font library ships adds it with its license: ${FONT_LIBRARY.map((f) => f.name).join(', ')}.`
      );
      expect(added).toEqual(['cormorant-garamond', 'work-sans']);
      expect(lastResult(adapter.requests[1])).toMatchObject({ ok: true, fontsAdded: ['Cormorant Garamond', 'Work Sans'] });
      const s = session.state;
      expect(s.tokens.overrides['font.display']).toBe("'Cormorant Garamond', Georgia, 'Times New Roman', serif");
      expect(s.tokens.overrides['font.body']).toBe("'Work Sans', system-ui, sans-serif");
      expect(s.assets.assets.font_cormorant_garamond.fontSource?.package).toBe('@fontsource-variable/cormorant-garamond@5.3.0');
      // Once added, a family is the project's own and no longer offered to add.
      expect(adapter.requests[1].system).toMatch(/font library ships adds it with its license: [^.]*Sora/);
      expect(adapter.requests[1].system).not.toMatch(/font library ships adds it with its license: [^.]*Work Sans/);
      await session.undo();
      expect(session.state.tokens.overrides).toEqual({});
      expect(session.state.assets.assets.font_cormorant_garamond).toBeUndefined();
    });

    it.each([
      ['a large model', {} as Partial<ModelCapabilities>],
      ['a small model', { contextWindowTokens: 64_000 } as Partial<ModelCapabilities>]
    ])(
      'keeps the tools and instructions that stay as they are byte for byte while a run adds a collection, a component and a font, on %s (#2072)',
      async (_model, caps) => {
        const promo = {
          name: 'Promo band',
          properties: [{ type: 'string', name: 'heading', label: 'Heading', default: 'Visit' }],
          nodes: [
            { kind: 'element', id: 'root', tag: 'section', children: ['h'] },
            { kind: 'text', id: 'h', tag: 'h2', text: { $prop: 'heading' } }
          ]
        };
        // A small model asks for the collection and component tools first (#3863); what is measured starts once it has them.
        const small = !!caps.contextWindowTokens;
        const { session, adapter, run } = await setup(
          [
            // The collection's shape, the component tool, the brand tool and the search settings (#5496); the entries come
            // on the menu once define_collection may name the collection it makes, and are asked for beside it.
            ...(small ? [() => [call('t1', 'request_tools', { groups: ['collection_schema', 'components', 'brand', 'seo'] })]] : []),
            () =>
              small
                ? [
                    calls(
                      ['c1', 'define_collection', { action: 'create', collectionId: 'team', name: 'Team', kind: 'structured' }],
                      ['t2', 'request_tools', { groups: ['collection_entries'] }]
                    )
                  ]
                : [call('c1', 'define_collection', { action: 'create', collectionId: 'team', name: 'Team', kind: 'structured' })],
            () => [call('m1', 'upsert_managed_component', promo)],
            () => [call('b1', 'update_site_brand', { headingFont: 'Work Sans' })],
            () => finish()
          ],
          caps,
          'business',
          undefined,
          withLibrary([])
        );
        holder.session = session;
        await run('Add a Team collection and a promo band component, and use Work Sans for headings');
        expect(adapter.requests).toHaveLength(small ? 5 : 4);
        const requests = adapter.requests.slice(small ? 1 : 0);
        expect(lastResult(requests[3])).toMatchObject({ ok: true });
        const [first] = requests;
        // The page tool, which types each component and collection the site has, and the brand tool, which lists its
        // fonts, come after the tools that stay as they are.
        const names = first.tools.map((t) => t.name);
        expect(first.stableTools).toBeGreaterThan(5);
        expect(names.slice(first.stableTools)).toEqual(expect.arrayContaining(['upsert_page_with_sections', 'update_site_brand']));
        if (small) {
          // A small model's tools go out in the same order (#5497), the page tool after those that stay as they are; the
          // groups it opened come after everything its first request sent, which keeps its place.
          const opening = adapter.requests[0];
          expect(opening.stableTools).toBe(first.stableTools);
          expect(JSON.stringify(first.tools.slice(0, opening.tools.length - 1))).toBe(JSON.stringify(opening.tools.slice(0, -1)));
          expect(names.slice(opening.tools.length - 1)).toEqual(expect.arrayContaining(['upsert_managed_component', 'define_collection']));
          // The entry tools come with collection_entries, which the small model opens in the step that defines the
          // collection, so they are on the request after that one (#5496).
          expect(requests[1].tools.map((t) => t.name)).toContain('upsert_collection_entry');
        } else
          expect(names.slice(0, first.stableTools)).toEqual(
            expect.arrayContaining(['upsert_managed_component', 'define_collection', 'upsert_collection_entry'])
          );
        for (const r of requests.slice(1)) {
          expect(r.stableTools).toBe(first.stableTools);
          expect(JSON.stringify(r.tools.slice(0, r.stableTools))).toBe(JSON.stringify(first.tools.slice(0, first.stableTools)));
        }
        for (const r of requests.slice(1)) expect(r.system.slice(0, r.stableSystem)).toBe(first.system.slice(0, first.stableSystem));
        // What changed did change, after those parts: the page tool can place the new component, and the instructions
        // name the font the run added.
        const page = (r: (typeof requests)[number]) =>
          JSON.stringify(r.tools.find((t) => t.name === 'upsert_page_with_sections')!.parameters);
        const id = Object.values(session.state.components).find((d) => d.name === 'Promo band')!.id;
        expect(page(first)).not.toContain(id);
        expect(page(requests[3])).toContain(id);
        expect(first.stableSystem).toBeGreaterThan(2000);
        // The first collection brings its order and term tools, which the instructions name after their own part.
        expect(first.system).not.toContain('reorder_collection_entries puts entries first');
        expect(requests[1].system.slice(requests[1].stableSystem)).toContain('reorder_collection_entries puts entries first');
        expect(requests[1].system.slice(requests[1].stableSystem)).toContain('update_archive_seo sets a collection index');
        // A large model's instructions name the fonts, after their own part; a small model's name none.
        if (caps.contextWindowTokens) for (const r of requests) expect(r.system).not.toMatch(/these font families are installed/);
        else {
          expect(first.system.slice(first.stableSystem)).not.toContain('Work Sans imported into Assets');
          expect(requests[3].system.slice(requests[3].stableSystem)).toMatch(
            /these font families are installed: [^.]*Work Sans \(Work Sans imported into Assets/
          );
          expect(first.system.slice(0, first.stableSystem)).not.toMatch(/these font families are installed/);
        }
      }
    );

    it('adds nothing when anything else in the call is refused', async () => {
      const added: string[] = [];
      const { session, adapter, run } = await setup(
        [() => [call('b1', 'update_site_brand', { headingFont: 'Outfit', brandColor: 'blue' })], () => finish()],
        {},
        'business',
        undefined,
        withLibrary(added)
      );
      holder.session = session;
      await run('Outfit headings, blue brand');
      expect(lastResult(adapter.requests[1]).error.details.fields.map((f: { field: string }) => f.field)).toEqual(['brandColor']);
      expect(added).toEqual([]);
      expect(Object.values(session.state.assets.assets).some((a) => a.kind === 'font')).toBe(false);
    });

    it('refuses a shipped family, naming the font picker, when the request cannot add fonts', async () => {
      const { session, adapter, run } = await setup([() => [call('b1', 'update_site_brand', { headingFont: 'Outfit' })], () => finish()]);
      await run('Outfit headings');
      const r = lastResult(adapter.requests[1]);
      expect(r.error.details.fields).toEqual([
        {
          field: 'headingFont',
          message:
            'Outfit is in the font library but not in this project yet, and this request cannot add fonts. Choose an installed font, or ask the user to add Outfit from the font picker in Site styles.'
        }
      ]);
      expect(session.state.tokens.overrides).toEqual({});
    });

    it('sets a font to the name the project already gives the family’s files, and says only what it added', async () => {
      const added: string[] = [];
      const face = {
        id: 'house',
        name: 'House Serif',
        file: 'static/assets/house-1a2b3c4d.woff2',
        mime: 'font/woff2',
        bytes: 1000,
        hash: 'hash-house',
        kind: 'font' as const,
        createdAt: '2026-01-01T00:00:00.000Z',
        font: { family: 'House Serif', weight: '400', style: 'normal' as const, category: 'serif' as const }
      };
      const { session, adapter, run } = await setup(
        [() => [call('b1', 'update_site_brand', { headingFont: 'EB Garamond', bodyFont: 'Manrope' })], () => finish()],
        {},
        'business',
        (s) => void (s.assets.assets.house = face),
        withLibrary(added, { 'eb-garamond': 'House Serif' })
      );
      holder.session = session;
      await run('EB Garamond headings, Manrope body');
      expect(added).toEqual(['eb-garamond', 'manrope']);
      expect(session.state.tokens.overrides['font.display']).toBe("'House Serif', Georgia, 'Times New Roman', serif");
      expect(lastResult(adapter.requests[1])).toMatchObject({ ok: true, fontsAdded: ['Manrope'] });
    });

    it('adds nothing for a batch sent on an old revision', async () => {
      const added: string[] = [];
      const { session, adapter, run } = await setup(
        [
          () => [
            call('a1', 'apply_operations', {
              expectedRevision: session.revision - 1,
              operations: [{ type: 'token.set', tokenId: 'font.body', value: "'Outfit', sans-serif" }]
            })
          ],
          () => finish()
        ],
        {},
        'business',
        undefined,
        withLibrary(added)
      );
      holder.session = session;
      await run('Outfit body text');
      expect(lastResult(adapter.requests[1]).error).toMatchObject({ code: 'STALE_REVISION' });
      expect(added).toEqual([]);
      expect(Object.values(session.state.assets.assets).some((a) => a.kind === 'font')).toBe(false);
    });

    it('adds the shipped families a font style’s stack names, fallbacks too, before the batch applies on the revision it was sent on', async () => {
      const added: string[] = [];
      const holderRev: { at?: number } = {};
      const { session, adapter, run } = await setup(
        [
          () => [
            call('a1', 'apply_operations', {
              expectedRevision: holderRev.at,
              operations: [
                { type: 'token.set', tokenId: 'font.body', value: "'JetBrains Mono', ui-monospace, monospace" },
                { type: 'token.create', group: 'font', label: 'Arabic', value: "system-ui, 'Noto Naskh Arabic', serif" }
              ]
            })
          ],
          () => finish()
        ],
        {},
        'business',
        undefined,
        withLibrary(added)
      );
      holder.session = session;
      holderRev.at = session.revision;
      await run('Use JetBrains Mono for body text and add an Arabic font style');
      expect(lastResult(adapter.requests[1])).toMatchObject({ ok: true, fontsAdded: ['JetBrains Mono', 'Noto Naskh Arabic'] });
      expect(added).toEqual(['jetbrains-mono', 'noto-naskh-arabic']);
      expect(session.state.tokens.overrides['font.body']).toBe("'JetBrains Mono', ui-monospace, monospace");
      expect(
        Object.values(session.state.assets.assets)
          .filter((a) => a.kind === 'font')
          .map((a) => a.font!.family)
          .sort()
      ).toEqual(['JetBrains Mono', 'Noto Naskh Arabic']);
    });
  });

  describe('any Fontsource family, by name (#5569)', () => {
    const NOTICE = 'Copyright The Authors\n\nSIL Open Font License, Version 1.1';
    const row = (id: string, family: string, category: string, variable = true): FontsourceListing => ({
      id,
      family,
      category,
      subsets: ['latin', 'latin-ext'],
      italic: true,
      weights: variable ? [100, 900] : [100, 200, 300, 400, 500, 600, 700, 800, 900],
      variable
    });
    /** Fontsource's list, as the main process has it: a few families, one of them shipped too. */
    const LISTING = [
      row('montserrat', 'Montserrat', 'sans-serif'),
      row('montserrat-alternates', 'Montserrat Alternates', 'sans-serif', false),
      row('montserrat-subrayada', 'Montserrat Subrayada', 'sans-serif', false),
      row('playfair-display', 'Playfair Display', 'serif'),
      // Listed under an ID that is not its name's slug: the family is added by the ID Fontsource lists.
      row('baskerville-libre', 'Libre Baskerville', 'serif', false),
      row('poppins', 'Poppins', 'sans-serif', false),
      row('pacifico', 'Pacifico', 'handwriting', false),
      row('work-sans', 'Work Sans', 'sans-serif')
    ];
    const OFFLINE = 'Fontsource could not be reached. Check your internet connection and try again.';
    type Opts = {
      /** Fontsource can't be reached. */
      offline?: boolean;
      /** Families whose download fails, with why. */
      fails?: Record<string, string>;
      /** Pressed Stop while this family downloads. */
      stopsAt?: string;
      /** Families whose files the project already has under a name of the author's own. */
      kept?: Record<string, string>;
    };
    /** What the main process was asked: each look at Fontsource's list, and each family added, by source and ID. */
    const asked = { factory: 0, lookups: 0, added: [] as string[], stopped: [] as boolean[] };
    const holder: { session?: ProjectSession; orch?: Orchestrator } = {};
    beforeEach(() => {
      asked.factory = 0;
      asked.lookups = 0;
      asked.added = [];
      asked.stopped = [];
    });
    /** The main process's font library, as a run reaches it: each family's file lands as one of the run's own changes. */
    const withFontsource = (opts: Opts = {}) => ({
      fontLibrary: () => {
        // Asked for by a run that may reach the font library at all.
        asked.factory++;
        return {
          fontsource: async () => {
            asked.lookups++;
            return opts.offline ? { ok: false as const, message: OFFLINE } : { ok: true as const, families: LISTING };
          },
          add: async (runId: string, ref: LibraryFontRef, signal: AbortSignal) => {
            const session = holder.session!;
            asked.added.push(`${ref.source}:${ref.id}`);
            if (opts.stopsAt === ref.id) {
              // The author presses Stop while the files download: the download ends with the run.
              queueMicrotask(() => holder.orch!.stop());
              await new Promise((resolve) => signal.addEventListener('abort', resolve, { once: true }));
              asked.stopped.push(signal.aborted);
              // A download that answers once Stop was pressed lands nothing for the run either.
              return { ok: true, family: 'Montserrat', stack: "'Montserrat', system-ui, sans-serif", ops: [] };
            }
            if (opts.fails?.[ref.id]) return { ok: false, message: opts.fails[ref.id] };
            const shipped = ref.source === 'bundled' ? FONT_LIBRARY.find((x) => x.id === ref.id) : undefined;
            const listed = ref.source === 'fontsource' ? LISTING.find((x) => x.id === ref.id) : undefined;
            const family = shipped?.name ?? listed!.family;
            if (opts.kept?.[ref.id])
              return { ok: true, family: opts.kept[ref.id], stack: projectFontStack(session.state, opts.kept[ref.id]), ops: [] };
            const category =
              shipped?.category ?? (listed!.category === 'serif' ? 'serif' : listed!.category === 'sans-serif' ? 'sans-serif' : undefined);
            const asset = {
              id: `font_${ref.id.replace(/-/g, '_')}`,
              name: family,
              file: `static/assets/${ref.id}-latin-1a2b3c4d.woff2`,
              mime: 'font/woff2',
              bytes: 1000,
              hash: `hash-${ref.id}`,
              kind: 'font' as const,
              createdAt: '2026-01-01T00:00:00.000Z',
              font: { family, weight: '100 900', style: 'normal' as const, ...(category ? { category } : {}) },
              fontSource: {
                package: shipped?.package ?? `@fontsource${listed!.variable ? '-variable' : ''}/${ref.id}@5.2.0`,
                license: 'OFL-1.1',
                notice: NOTICE
              }
            };
            const op: EditOperation = { type: 'asset.add', asset };
            const r = await session.apply(
              { operations: [op] },
              { label: `Add ${family}`, source: 'ai', runId, history: false, fontLibrary: true }
            );
            return r.ok
              ? {
                  ok: true,
                  family,
                  stack: projectFontStack(session.state, family),
                  ops: [op],
                  ...(listed && !listed.variable ? { note: `${family} arrived with weights 300 to 700.` } : {})
                }
              : { ok: false, message: r.error?.message };
          }
        };
      }
    });
    const brand = async (
      fields: Record<string, unknown>,
      opts: Opts = {},
      prepare?: (s: ProjectState) => void,
      context: Partial<ChatContext> = {},
      delegation?: RunDelegation
    ) => {
      const env = await setup(
        [() => [call('b1', 'update_site_brand', fields)], () => finish()],
        {},
        'business',
        prepare,
        withFontsource(opts)
      );
      holder.session = env.session;
      holder.orch = env.orch;
      const before = structuredClone(env.session.state);
      const out = await env.run('Change the fonts', null, context, delegation);
      return { ...env, before, out, result: env.adapter.requests[1] ? lastResult(env.adapter.requests[1]) : undefined };
    };
    const fontAssets = (s: ProjectState) =>
      Object.values(s.assets.assets)
        .filter((a) => a.kind === 'font')
        .map((a) => a.font!.family)
        .sort();

    it('installs a font for a local style without changing the site typography, undoable in one step', async () => {
      const { session, adapter, before, result } = await brand({ installFont: 'Montserrat' });
      expect(asked.added).toEqual(['fontsource:montserrat']);
      expect(result).toMatchObject({ ok: true, fontsAdded: ['Montserrat'], fontStack: "'Montserrat', system-ui, sans-serif" });
      expect(fontAssets(session.state)).toEqual(['Montserrat']);
      expect(session.state.tokens).toEqual(before.tokens);
      expect(session.state.pages).toEqual(before.pages);
      expect(adapter.requests[0].tools.find((t) => t.name === 'update_site_brand')!.description).toContain('installFont');
      await session.undo();
      expect(fontAssets(session.state)).toEqual([]);
      expect(session.state.tokens).toEqual(before.tokens);
    });

    it('uses a theme font without a download or any change for a local style', async () => {
      const { session, before, result } = await brand({ installFont: 'Fraunces' });
      expect(asked).toMatchObject({ lookups: 0, added: [] });
      expect(result).toMatchObject({ ok: true, fontStack: expect.stringContaining('Fraunces') });
      expect(session.state).toEqual(before);
    });

    it('checks the rest of the request before installing a font and shares downloads with site choices', async () => {
      const invalid = await brand({ siteName: '   ', installFont: 'Montserrat' });
      expect(invalid.result.ok).toBe(false);
      expect(asked.added).toEqual([]);
      const { result, session } = await brand({ bodyFont: 'Montserrat', installFont: 'montserrat' });
      expect(asked.added).toEqual(['fontsource:montserrat']);
      expect(result.fontStack).toBe(session.state.tokens.overrides['font.body']);
    });

    it('adds a family Fontsource lists, named in any case, quotes or spacing, and sets both fonts from it, undone in one step', async () => {
      const { session, adapter, result } = await brand({ headingFont: "  'montserrat' ", bodyFont: 'Libre   Baskerville' });
      // Fontsource's list is asked for once a call, and each family is added by the ID Fontsource lists it under.
      expect(asked.lookups).toBe(1);
      expect(asked.added).toEqual(['fontsource:montserrat', 'fontsource:baskerville-libre']);
      expect(result).toMatchObject({ ok: true, fontsAdded: ['Montserrat', 'Libre Baskerville'] });
      expect(session.state.tokens.overrides['font.display']).toBe("'Montserrat', system-ui, sans-serif");
      expect(session.state.tokens.overrides['font.body']).toBe("'Libre Baskerville', Georgia, 'Times New Roman', serif");
      expect(session.state.assets.assets.font_montserrat.fontSource).toMatchObject({
        package: '@fontsource-variable/montserrat@5.2.0',
        license: 'OFL-1.1'
      });
      // The model is told it can choose any Fontsource family by name, and is never sent Fontsource's list.
      const schema = adapter.requests[0].tools.find((t) => t.name === 'update_site_brand')!;
      const props = (schema.parameters as { properties: Record<string, { enum?: string[]; description?: string }> }).properties;
      expect(props.headingFont.enum).toBeUndefined();
      expect(props.bodyFont.enum).toBeUndefined();
      expect(props.headingFont.description).toContain('Any other Fontsource family works by its exact name');
      expect(schema.description).toContain('any Fontsource family by its exact name, which choosing adds with its license');
      expect(adapter.requests[0].system).toContain(
        'Any other family on Fontsource (which has the Google Fonts families) can be chosen by its exact name'
      );
      expect(adapter.requests[0].system).not.toContain('falls back to a system font');
      for (const r of adapter.requests) expect(JSON.stringify(r)).not.toContain('Montserrat Alternates');
      await session.undo();
      expect(session.state.tokens.overrides).toEqual({});
      expect(fontAssets(session.state)).toEqual([]);
    });

    it.each([
      ['progressive', 'full'],
      ['progressive', 'minimal'],
      ['compact', 'minimal']
    ] as const)('opens Fontsource only with the brand tools (%s, %s)', async (toolSelection, prompt) => {
      const env = await setup(
        [
          () => [call('open', 'request_tools', { groups: ['brand'] })],
          () => [call('set', 'update_site_brand', { headingFont: 'Montserrat' })],
          () => finish()
        ],
        { toolCalling: 'native', contextWindowTokens: 262_144, toolSelection, prompt },
        'business',
        undefined,
        withFontsource()
      );
      holder.session = env.session;
      await env.run('Use Montserrat for the headings.', null, { scope: 'site' });
      const [before, opened] = env.adapter.requests;
      expect(before.tools.some((t) => t.name === 'update_site_brand')).toBe(false);
      expect(before.system).not.toContain('Fontsource');
      const schema = opened.tools.find((t) => t.name === 'update_site_brand')!;
      expect(schema.description).toContain('Fontsource');
      expect(schema.parameters.properties).toHaveProperty('headingFont');
      expect(schema.description).toContain('installFont');
      expect(schema.parameters.properties).toHaveProperty('installFont');
      expect(JSON.stringify(env.adapter.requests)).not.toContain('Montserrat Alternates');
      expect(asked.lookups).toBe(1);
      expect(asked.added).toEqual(['fontsource:montserrat']);
      expect(env.session.state.tokens.overrides['font.display']).toBe("'Montserrat', system-ui, sans-serif");
      await env.session.undo();
      expect(env.session.state.tokens.overrides).toEqual({});
      expect(fontAssets(env.session.state)).toEqual([]);
    });

    it('uses a family the project already has, or its theme’s, and never asks Fontsource for it', async () => {
      const own = {
        id: 'own_montserrat',
        name: 'Montserrat',
        file: 'static/assets/montserrat-1a2b3c4d.woff2',
        mime: 'font/woff2',
        bytes: 1000,
        hash: 'hash-own',
        kind: 'font' as const,
        createdAt: '2026-01-01T00:00:00.000Z',
        font: { family: 'Montserrat', weight: '400', style: 'normal' as const, category: 'sans-serif' as const }
      };
      // Playfair Display is on Fontsource too, and comes with the theme.
      const { session, result } = await brand(
        { headingFont: 'MONTSERRAT', bodyFont: 'Playfair Display' },
        {},
        (s) => void (s.assets.assets.own = own)
      );
      expect(result).toMatchObject({ ok: true });
      expect(result.fontsAdded).toBeUndefined();
      expect(asked).toMatchObject({ lookups: 0, added: [] });
      expect(session.state.tokens.overrides['font.display']).toBe("'Montserrat', system-ui, sans-serif");
      expect(String(session.state.tokens.overrides['font.body'])).toMatch(/^'Playfair Display Variable'/);
    });

    it('adds a family the app ships from its own copy, offline, without asking Fontsource', async () => {
      // Spaces inside the quotes don't make it another family.
      const { session, result } = await brand({ headingFont: '"  Work   Sans  "' }, { offline: true });
      expect(result).toMatchObject({ ok: true, fontsAdded: ['Work Sans'] });
      expect(asked).toMatchObject({ lookups: 0, added: ['bundled:work-sans'] });
      expect(session.state.tokens.overrides['font.display']).toBe("'Work Sans', system-ui, sans-serif");
    });

    it('refuses a name Fontsource does not have, naming close matches and the site’s fonts, and applies nothing', async () => {
      const { session, before, result } = await brand({ siteName: 'Renamed', headingFont: 'Montserat', bodyFont: 'Helvetica Now' });
      expect(result.error.code).toBe('VALIDATION_FAILED');
      expect(result.error.recoverable).toBe(true);
      const [heading, body] = result.error.details.fields as Array<{ field: string; message: string }>;
      expect(heading.field).toBe('headingFont');
      expect(heading.message).toMatch(
        /^"Montserat" is not a font this site has, and Fontsource has no family of that name\. Close matches on Fontsource: Montserrat\. Fonts the site has: .*Georgia/
      );
      expect(body.field).toBe('bodyFont');
      expect(body.message).toMatch(
        /^"Helvetica Now" is not a font this site has, and Fontsource has no family of that name\. Fonts the site has: /
      );
      // Nothing is swapped in for it, and nothing in the call lands.
      expect(asked.added).toEqual([]);
      expect(session.state.site.name).toBe(before.site.name);
      expect(session.state.tokens).toEqual(before.tokens);
    });

    it('adds no family for a name it finds when the other font is unknown', async () => {
      const { session, before, result } = await brand({ headingFont: 'Montserrat', bodyFont: 'Helvetica Now' });
      expect(result.error.details.fields.map((f: { field: string }) => f.field)).toEqual(['bodyFont']);
      expect(asked.added).toEqual([]);
      expect(fontAssets(session.state)).toEqual([]);
      expect(session.state.tokens).toEqual(before.tokens);
    });

    it('adds no font for a call the project would refuse for another reason', async () => {
      const { session, before, result } = await brand({ headingFont: 'Montserrat', siteName: '   ' });
      expect(result.error).toMatchObject({ code: 'VALIDATION_FAILED', recoverable: true });
      expect(result.error.message).toContain('no font was added');
      expect(asked.added).toEqual([]);
      expect(fontAssets(session.state)).toEqual([]);
      expect(session.state.site.name).toBe(before.site.name);
    });

    it('says a font can’t be downloaded right now when Fontsource can’t be reached, which is not “no such font”', async () => {
      const { session, before, result } = await brand({ headingFont: 'Montserrat' }, { offline: true });
      expect(result.error).toMatchObject({ code: 'VALIDATION_FAILED', recoverable: true });
      expect(result.error.details.fields[0].field).toBe('headingFont');
      expect(result.error.details.fields[0].message).toMatch(
        /^"Montserrat" is not a font this site has, and it can't be downloaded from Fontsource right now \(Fontsource could not be reached\. Check your internet connection and try again\)\. Fonts the site has still work: /
      );
      expect(result.error.message).not.toContain('Fontsource has no family');
      expect(asked.added).toEqual([]);
      expect(session.state.tokens).toEqual(before.tokens);
    });

    it('says which family landed when the next one fails to download, and applies nothing else', async () => {
      const { session, before, result, out } = await brand(
        { headingFont: 'Montserrat', bodyFont: 'Poppins', siteName: 'Renamed' },
        { fails: { poppins: 'Fontsource could not send poppins-latin-400-normal.woff2 (error 503). Try again later.' } }
      );
      expect(asked.added).toEqual(['fontsource:montserrat', 'fontsource:poppins']);
      expect(result.error.message).toBe(
        'Poppins could not be downloaded from Fontsource, so nothing else in this call was applied: Fontsource could not send poppins-latin-400-normal.woff2 (error 503). Try again later. The fonts added before it (Montserrat) stay in the project.'
      );
      expect(fontAssets(session.state)).toEqual(['Montserrat']);
      expect(session.state.tokens).toEqual(before.tokens);
      expect(session.state.site.name).toBe(before.site.name);
      // Kept with the request, so its card lists it (#6943).
      expect(out.result?.changes.map((c) => c.label).join('\n')).toMatch(/Montserrat/);
    });

    it('adds a static family through the same path, passing on what it arrived without', async () => {
      const { session, result } = await brand({ bodyFont: 'Poppins' });
      expect(result).toMatchObject({ ok: true, fontsAdded: ['Poppins'], warnings: ['Poppins arrived with weights 300 to 700.'] });
      expect(session.state.tokens.overrides['font.body']).toBe("'Poppins', system-ui, sans-serif");
    });

    it('uses the name the project gives matching files, once, for both fonts', async () => {
      const house = {
        id: 'house',
        name: 'House Sans',
        file: 'static/assets/house-1a2b3c4d.woff2',
        mime: 'font/woff2',
        bytes: 1000,
        hash: 'hash-house',
        kind: 'font' as const,
        createdAt: '2026-01-01T00:00:00.000Z',
        font: { family: 'House Sans', weight: '400', style: 'normal' as const, category: 'sans-serif' as const }
      };
      const { session, result } = await brand(
        { headingFont: 'montserrat', bodyFont: '"Montserrat"' },
        { kept: { montserrat: 'House Sans' } },
        (s) => void (s.assets.assets.house = house)
      );
      expect(asked.added).toEqual(['fontsource:montserrat']);
      expect(result).toMatchObject({ ok: true });
      expect(result.fontsAdded).toBeUndefined();
      expect(session.state.tokens.overrides['font.display']).toBe("'House Sans', system-ui, sans-serif");
      expect(session.state.tokens.overrides['font.body']).toBe("'House Sans', system-ui, sans-serif");
    });

    it('ends the download and adds nothing when the run is stopped', async () => {
      const { session, before } = await brand({ headingFont: 'Montserrat' }, { stopsAt: 'montserrat' });
      expect(asked.added).toEqual(['fontsource:montserrat']);
      expect(asked.stopped).toEqual([true]);
      expect(fontAssets(session.state)).toEqual([]);
      expect(session.state.tokens).toEqual(before.tokens);
    });

    // The brand tool, the only one that adds a Fontsource family, is a whole-site run's alone: a question, a request
    // limited to a page and a guest's request are never offered it, and Content mode refuses it.
    const NOT_OFFERED = /^Unknown tool "update_site_brand"\.$/;
    it.each([
      ['an ask-mode request', { context: { mode: 'ask' } as Partial<ChatContext>, refusal: NOT_OFFERED }],
      ['a request scoped to one page', { context: { mode: 'edit', scope: 'page' } as Partial<ChatContext>, refusal: NOT_OFFERED }],
      [
        'a live session guest’s request',
        {
          context: { mode: 'edit', scope: 'page' } as Partial<ChatContext>,
          delegation: { guestName: 'Sam', grantId: 'g_1', accept: () => null, check: () => null },
          refusal: NOT_OFFERED
        }
      ],
      ['Content mode', { prepare: (s: ProjectState) => void (s.manifest.editingMode = 'content'), refusal: /protected with Content mode/ }]
    ] as Array<
      [string, { context?: Partial<ChatContext>; delegation?: RunDelegation; prepare?: (s: ProjectState) => void; refusal: RegExp }]
    >)('adds nothing from Fontsource, and asks it nothing, for %s', async (_kind, how) => {
      const { session, before, result } = await brand({ headingFont: 'Montserrat' }, {}, how.prepare, how.context ?? {}, how.delegation);
      expect(result.error.message).toMatch(how.refusal);
      expect(asked).toMatchObject({ lookups: 0, added: [] });
      // A question and a guest's request never even reach the font library.
      if (how.context?.mode === 'ask' || how.delegation) expect(asked.factory).toBe(0);
      expect(fontAssets(session.state)).toEqual([]);
      expect(session.state.tokens).toEqual(before.tokens);
    });

    /** A run's tools as the brand tool reaches them, at revision 7, with the library and Fontsource as given. */
    const brandHost = (over: Partial<ToolHost>) => {
      const state = createStarterState('business', 'Test Studio', false);
      const calls = { revision: 7, added: [] as LibraryFontRef[], applied: 0 };
      const host = {
        state: () => state,
        revision: () => calls.revision,
        apply: async () => {
          calls.applied++;
          return { ok: true, revision: ++calls.revision, results: [] };
        },
        addLibraryFont: async (ref: LibraryFontRef) => {
          calls.added.push(ref);
          return { ok: true, family: 'Montserrat', stack: "'Montserrat', system-ui, sans-serif", ops: [], revision: calls.revision };
        },
        fontsourceFamilies: async () => ({ ok: true as const, families: LISTING }),
        ...over
      } as unknown as ToolHost;
      return { host, calls };
    };

    it('refuses as adding a font would, when the run may not add one, before anything is asked of Fontsource', async () => {
      const error = {
        code: 'SCOPE_MISMATCH' as const,
        message: "A font from the font library is added to the whole site's fonts, which this request may not change.",
        recoverable: true
      };
      const { host, calls } = brandHost({ fontsourceFamilies: async () => ({ ok: false as const, revision: 7, error }) });
      expect(await runBrand({ siteName: 'Renamed', headingFont: 'Montserrat' }, host, 'b1')).toEqual({
        ok: false,
        content: { revision: 7, error }
      });
      expect(calls).toMatchObject({ added: [], applied: 0 });
    });

    it('applies nothing when the project changes while Fontsource is asked', async () => {
      const { host, calls } = brandHost({});
      const listed = host.fontsourceFamilies!;
      host.fontsourceFamilies = async () => {
        calls.revision++;
        return listed();
      };
      const r = await runBrand({ headingFont: 'Montserrat' }, host, 'b1');
      expect(r).toMatchObject({ ok: false, content: { revision: 8, error: { code: 'STALE_REVISION' } } });
      expect(calls).toMatchObject({ added: [], applied: 0 });
    });

    it('checks a call with each chosen font in its place, which can be what keeps the styles from following each other', async () => {
      const { host, calls } = brandHost({});
      // As a theme switch can leave them part way through a call: each font style follows the other until the heading
      // font is a family of its own. The type scale written after it is checked once that holds.
      Object.assign(host.state().tokens.overrides, { 'font.display': { token: 'font.body' }, 'font.body': { token: 'font.display' } });
      const r = await runBrand({ headingFont: 'Montserrat', typeScale: 'bold-display' }, host, 'b1');
      expect(r).toMatchObject({ ok: true, content: { ok: true } });
      expect(calls).toMatchObject({ added: [{ source: 'fontsource', id: 'montserrat' }], applied: 1 });
    });

    it('applies nothing, and says why, when the project changes while Fontsource is asked about a name it lacks', async () => {
      const { host, calls } = brandHost({});
      host.fontsourceFamilies = async () => {
        calls.revision++;
        return { ok: true as const, families: LISTING };
      };
      const r = await runBrand({ headingFont: 'Montserat' }, host, 'b1');
      expect(r).toMatchObject({ ok: false, content: { revision: 8, error: { code: 'STALE_REVISION' } } });
    });

    it('applies the call on the revision the fonts it added left', async () => {
      const seen: number[] = [];
      const { host, calls } = brandHost({});
      host.addLibraryFont = async (ref: LibraryFontRef) => {
        calls.added.push(ref);
        const family = LISTING.find((f) => f.id === ref.id)!.family;
        // A family's files can land as more than one change: the call goes on from the revision the add answers with.
        calls.revision += 3;
        return { ok: true, family, stack: `'${family}', serif`, ops: [{ type: 'asset.add' } as EditOperation], revision: calls.revision };
      };
      host.apply = (async (_ops: EditOperation[], expected: number) => {
        seen.push(expected);
        return { ok: true, revision: ++calls.revision, results: [] };
      }) as ToolHost['apply'];
      const r = await runBrand({ headingFont: 'Montserrat', bodyFont: 'Libre Baskerville' }, host, 'b1');
      expect(r).toMatchObject({ ok: true, content: { fontsAdded: ['Montserrat', 'Libre Baskerville'] } });
      expect(seen).toEqual([13]);
    });

    it('points a font style naming a Fontsource family to update_site_brand, asking Fontsource nothing', async () => {
      const holderRev: { at?: number } = {};
      const { session, adapter, run, orch } = await setup(
        [
          () => [
            call('a1', 'apply_operations', {
              expectedRevision: holderRev.at,
              operations: [{ type: 'token.set', tokenId: 'font.display', value: "'Montserrat', sans-serif" }]
            })
          ],
          () => finish()
        ],
        {},
        'business',
        undefined,
        withFontsource()
      );
      holder.session = session;
      holder.orch = orch;
      holderRev.at = session.revision;
      await run('Montserrat headings');
      const r = lastResult(adapter.requests[1]);
      expect(r.error.message).toContain('choose it by its exact name with update_site_brand (headingFont, bodyFont)');
      // Nothing is asked of Fontsource for a font style's choice.
      expect(asked).toMatchObject({ lookups: 0, added: [] });
    });

    it('explains how to install a missing placement font without a site-wide change', () => {
      const state = createStarterState('business', 'Test', false);
      const host = {
        state: () => state,
        fontsourceFamilies: withFontsource().fontLibrary().fontsource,
        addLibraryFont: async () => {
          throw new Error('A hint must not install anything');
        }
      };
      const ops = [
        {
          type: 'node.setStyle',
          owner: { kind: 'page', id: 'about' },
          nodeId: 'intro',
          scope: 'base',
          property: 'fontFamily',
          value: "'Source Sans 3', Arial, sans-serif"
        }
      ] as const;
      expect(fontsourceHint([...ops], host)).toContain('installFont');
      expect(fontsourceHint([...ops], host, { code: 'STALE_REVISION' })).toBeUndefined();
      expect(asked).toMatchObject({ lookups: 0, added: [] });
    });

    it('says nothing of Fontsource for a batch refused for another reason', async () => {
      const at: { revision?: number } = {};
      const { session, adapter, run, orch } = await setup(
        [
          () => [
            call('a1', 'apply_operations', {
              expectedRevision: at.revision,
              operations: [{ type: 'token.set', tokenId: 'color.brand', value: '#112233' }]
            })
          ],
          () => finish()
        ],
        {},
        'business',
        undefined,
        withFontsource()
      );
      holder.session = session;
      holder.orch = orch;
      at.revision = session.revision - 1;
      await run('Darker brand');
      const r = lastResult(adapter.requests[1]);
      expect(r.error.code).toBe('STALE_REVISION');
      expect(r.error.message).not.toContain('Fontsource');
    });
  });

  it('keeps the fallback an author chose for an imported font the brand names again (#1490)', async () => {
    const lora = {
      id: 'lora',
      name: 'Lora',
      file: 'static/assets/lora-1a2b3c4d.woff2',
      mime: 'font/woff2',
      bytes: 1000,
      hash: 'hash-lora',
      kind: 'font' as const,
      createdAt: '2026-01-01T00:00:00.000Z',
      font: { family: 'Lora', weight: '400', style: 'normal' as const }
    };
    const { session, run } = await setup(
      [() => [call('b1', 'update_site_brand', { siteName: 'Renamed', bodyFont: 'Lora' })], () => finish()],
      {},
      'business',
      (s) => {
        s.assets.assets.lora = lora;
        s.tokens.overrides['font.body'] = "'Lora', Georgia, 'Times New Roman', serif";
      }
    );
    await run('Rename the site and keep Lora for body text');
    expect(session.state.site.name).toBe('Renamed');
    expect(session.state.tokens.overrides['font.body']).toBe("'Lora', Georgia, 'Times New Roman', serif");
  });

  it("still gives a built-in font named again its own stack, whatever the style's fallback was", async () => {
    const { session, run } = await setup(
      [() => [call('b1', 'update_site_brand', { bodyFont: 'Lora' })], () => finish()],
      {},
      'business',
      (s) => {
        s.tokens.overrides['font.body'] = "'Lora Variable', sans-serif";
      }
    );
    await run('Use Lora for body text');
    expect(session.state.tokens.overrides['font.body']).not.toBe("'Lora Variable', sans-serif");
    expect(String(session.state.tokens.overrides['font.body'])).toMatch(/^'Lora Variable', .*serif$/);
  });

  it('never makes a redirect out to be an imported site’s (#5961)', async () => {
    const add = { type: 'redirect.add', from: '/salt/', to: '/about/', oldUrl: 'https://old.example/salt/' };
    const { session, adapter, run } = await setup([
      () => [call('t1', 'apply_operations', { expectedRevision: session.revision, operations: [add] })],
      () => finish()
    ]);
    await run('Across the whole site, send the old address /salt/ to About');
    expect(JSON.stringify(lastResult(adapter.requests[1]).error)).toMatch(/does not take an oldUrl/);
    expect(session.state.site.redirects).toBeUndefined();
  });

  it('refuses a type scale it does not have, naming the field, and changes nothing', async () => {
    const { session, adapter, run } = await setup([
      () => [call('t1', 'update_site_brand', { headingFont: 'Lora', typeScale: 'huge' })],
      () => finish()
    ]);
    await run('Make the type huge');
    const r = lastResult(adapter.requests[1]);
    expect(r.error.code).toBe('INVALID_ARGUMENT');
    // The message names the field and the scales it can take.
    expect(r.error.message).toMatch(/^typeScale: .*editorial/);
    expect(session.state.tokens.overrides).toEqual({});
  });

  it('refuses a type scale it cannot apply whole, naming the style, and changes nothing else in the call', async () => {
    const { session, adapter, run } = await setup(
      [() => [call('t1', 'update_site_brand', { siteName: 'Kept Out', headingFont: 'Lora', typeScale: 'compact' })], () => finish()],
      {},
      'business',
      (s) => {
        // A letter case the engine refuses, as a hand-edited document could hold.
        s.tokens.overrides['text.h3'] = {
          family: { token: 'font.body' },
          size: '1.2rem',
          lineHeight: '1.35',
          weight: 600,
          tracking: '0em',
          transform: 'full-width'
        };
      }
    );
    const before = structuredClone(session.state.tokens);
    await run('Rename the site and tighten the type');
    const r = lastResult(adapter.requests[1]);
    expect(r.error.code).toBe('VALIDATION_FAILED');
    expect(r.error.details.fields).toEqual([expect.objectContaining({ field: 'typeScale' })]);
    expect(r.error.details.fields[0].message).toContain('"Heading 3"');
    expect(session.state.site.name).toBe('Test Studio');
    expect(session.state.tokens).toEqual(before);
  });

  it("switches a small model's site to another theme with a new brand color, in one undoable step (#391)", async () => {
    const small = { contextWindowTokens: 8000, maxOutputTokens: 2000, toolCalling: 'native' as const };
    // Test Mono comes with the second theme only: the rest of the call is worked out against the theme it switches to.
    const { session, adapter, run } = await setup(
      [
        () => [call('rt', 'request_tools', { groups: ['brand'] })],
        () => [call('t1', 'update_site_brand', { theme: 'modern', brandColor: '#0f766e', headingFont: 'Test Mono' })],
        () => finish()
      ],
      small
    );
    const before = structuredClone(session.state);
    const { result } = await run('Make the site look like a modern software product, in teal');
    // A small site run ends with its one macro call, at the context limit: kept, and partial.
    expect(result?.status).toBe('partial');
    // A small site run asks for the brand tool first (#5496).
    expect(adapter.requests[0].tools.some((t) => t.name === 'update_site_brand')).toBe(false);
    const schema = adapter.requests[1].tools.find((t) => t.name === 'update_site_brand')!.parameters as {
      properties: Record<string, { enum?: string[]; description?: string }>;
    };
    // The shipped themes it can switch to, each described so the model can choose.
    expect(schema.properties.theme.enum).toEqual(['modern']);
    expect(schema.properties.theme.description).toContain('modern: Geometric and crisp');
    const s = session.state;
    expect(s.site.themeId).toBe('modern');
    expect(s.tokens.overrides['color.brand']).toBe('#0f766e');
    expect(String(s.tokens.overrides['font.display'])).toContain('Test Mono Variable');
    // The pages hold what they did; only their sections now come from the second theme.
    expect(JSON.parse(JSON.stringify(s.pages).replace(/"definitionId":"modern\./g, '"definitionId":"foundation.'))).toEqual(before.pages);
    expect(await compileProject(s)).toEqual([]);
    await session.undo();
    expect(session.state.site.themeId).toBe('foundation');
    expect(session.state.tokens).toEqual(before.tokens);
    expect(session.state.pages).toEqual(before.pages);
  });

  /** Every pair the site's theme sets against each other, measured on the site's colors as they are now. */
  const unreadable = (s: ProjectState, scheme: 'light' | 'dark' = 'light') =>
    evaluatePairs(effectiveTokens(s, scheme), getTheme(s.site.themeId).contrastPairs ?? [])
      .filter((r) => r.status !== 'pass')
      .map((r) => r.pair.id);

  it('re-colors the whole site from a brand color and a palette mood in one undoable call, every pair readable (#357)', async () => {
    const small = { contextWindowTokens: 8000, maxOutputTokens: 2000, toolCalling: 'native' as const };
    const { session, adapter, run } = await setup(
      [
        () => [call('rt', 'request_tools', { groups: ['brand'] })],
        () => [call('p1', 'update_site_brand', { brandColor: '#1e3a5f', paletteMood: 'tinted' })],
        () => finish()
      ],
      small
    );
    const before = structuredClone(session.state.tokens);
    const expected = harmonizePalette({
      brand: '#1e3a5f',
      mood: 'tinted',
      tokens: effectiveTokens(session.state),
      pairs: getTheme('foundation').contrastPairs!
    });
    const { result } = await run('Rebrand the site in navy, with matching backgrounds');
    // A small model re-skins the site in its one call: the call lands as one change, and the 8,000-token run stops
    // after it at the context limit, as every small site run does, with the change kept and undoable.
    expect(result?.status).toBe('partial');
    expect(result).toMatchObject({ canUndo: true, error: 'context limit' });
    // Its brand tool asked for first (#5496), then the one call.
    expect(adapter.requests).toHaveLength(2);
    expect(session.revision).toBe(1);
    const schema = adapter.requests[1].tools.find((t) => t.name === 'update_site_brand')!.parameters as {
      properties: Record<string, { enum?: string[]; description?: string }>;
    };
    expect(schema.properties.paletteMood.enum).toEqual([...PALETTE_MOODS]);
    expect(schema.properties.paletteMood.description).toContain('tinted: brand-tinted');
    const s = session.state;
    // The warm-stone grounds and every other role now come from the navy, not only the four brand colors.
    for (const id of [
      'color.brand',
      'color.background',
      'color.surface',
      'color.surface-alt',
      'color.border',
      'color.muted',
      'color.brand-strong',
      'color.inverse',
      'color.accent',
      'color.text'
    ]) {
      expect(s.tokens.overrides[id], id).toBe(expected.values[id as keyof typeof expected.values]);
    }
    expect(unreadable(s)).toEqual([]);
    expect(await compileProject(s)).toEqual([]);
    await session.undo();
    expect(session.state.tokens).toEqual(before);
  });

  it("makes the palette from the site's own brand when only a mood is sent, against the theme switched to in the same call", async () => {
    // The site's brand follows a color of its own, which the palette keeps following.
    const { session, run } = await setup(
      [() => [call('p1', 'update_site_brand', { theme: 'modern', paletteMood: 'warm' })], () => finish()],
      {},
      'business',
      (s) => {
        s.tokens.custom.push({ id: 'color.custom-sea', label: 'Sea', group: 'color', value: '#0f766e' });
        s.tokens.overrides['color.brand'] = { token: 'color.custom-sea' };
      }
    );
    const switched = applyOperations(session.state, [{ type: 'theme.apply', themeId: 'modern' }]).state;
    expect(effectiveTokens(switched).find((t) => t.id === 'color.brand')?.value).toEqual({ token: 'color.custom-sea' });
    await run('Switch to the software look, with warm backgrounds');
    const s = session.state;
    expect(s.site.themeId).toBe('modern');
    expect(s.tokens.overrides['color.brand']).toEqual({ token: 'color.custom-sea' });
    const expected = harmonizePalette({
      brand: '#0f766e',
      mood: 'warm',
      tokens: effectiveTokens(switched),
      pairs: getTheme('modern').contrastPairs!
    });
    for (const id of ['color.background', 'color.brand-strong', 'color.inverse', 'color.accent'] as const)
      expect(s.tokens.overrides[id], id).toBe(expected.values[id]);
    expect(unreadable(s)).toEqual([]);
  });

  it('keeps an accent sent with the mood, gives a brand that only reads on dark grounds a dark page, and says so', async () => {
    const { session, adapter, run } = await setup([
      () => [call('p1', 'update_site_brand', { brandColor: '#f5c518', accentColor: '#E9A23B', paletteMood: 'neutral' })],
      () => finish()
    ]);
    await run('Make it yellow');
    const s = session.state;
    expect(s.tokens.overrides['color.brand']).toBe('#f5c518');
    expect(s.tokens.overrides['color.accent']).toBe('#e9a23b');
    expect(s.tokens.overrides['color.on-brand']).toBe('#14181a');
    expect(unreadable(s)).toEqual([]);
    expect(lastResult(adapter.requests[1]).warnings).toEqual([
      "With #f5c518, this theme's colors read only on dark backgrounds, so the site's backgrounds are now dark."
    ]);
  });

  it('moves a brand no page can carry as text the least it must, and says which way', async () => {
    const { session, adapter, run } = await setup([
      () => [call('p1', 'update_site_brand', { theme: 'modern', brandColor: '#747474', paletteMood: 'tinted' })],
      () => finish()
    ]);
    const switched = applyOperations(session.state, [{ type: 'theme.apply', themeId: 'modern' }]).state;
    const expected = harmonizePalette({
      brand: '#747474',
      mood: 'tinted',
      tokens: effectiveTokens(switched),
      pairs: getTheme('modern').contrastPairs!
    });
    expect(expected.adjusted).toBe(true);
    await run('Grey brand please');
    const s = session.state;
    expect(s.tokens.overrides['color.brand']).toBe(expected.brand);
    expect(unreadable(s)).toEqual([]);
    const way = parseInt(expected.brand.slice(1, 3), 16) > 0x74 ? 'lighter' : 'darker';
    expect(lastResult(adapter.requests[1]).warnings[0]).toBe(
      `#747474 was made ${way} (${expected.brand}) so brand-colored links stay readable on the page, cards and sections; no page color can carry it as it was.`
    );
  });

  it('refuses a mood the tool does not offer, and a brand it cannot read, changing nothing', async () => {
    const { session, adapter, run } = await setup(
      [
        () => [call('p1', 'update_site_brand', { siteName: 'Kept Out', paletteMood: 'pastel' })],
        () => [call('p2', 'update_site_brand', { siteName: 'Kept Out', paletteMood: 'neutral' })],
        () => finish()
      ],
      {},
      'business',
      (s) => {
        s.tokens.overrides['color.brand'] = 'var(--brand-from-somewhere)';
      }
    );
    const before = structuredClone(session.state.tokens);
    await run('Recolor it');
    expect(JSON.stringify(lastResult(adapter.requests[1]))).toContain('paletteMood');
    expect(lastResult(adapter.requests[2]).error.details.fields).toEqual([
      expect.objectContaining({ field: 'brandColor', message: expect.stringContaining('cannot be read') })
    ]);
    expect(session.state.site.name).toBe('Test Studio');
    expect(session.state.tokens).toEqual(before);
  });

  it('refuses an accent no dark section can carry, with the theme switch and rename in the same call, changing nothing', async () => {
    const { session, adapter, run } = await setup([
      () => [
        call('p1', 'update_site_brand', {
          theme: 'modern',
          siteName: 'Kept Out',
          brandColor: '#1e3a5f',
          accentColor: '#000000',
          paletteMood: 'neutral'
        })
      ],
      () => finish()
    ]);
    const before = structuredClone(session.state);
    await run('Navy with a black accent');
    expect(lastResult(adapter.requests[1]).error.details.fields).toEqual([
      expect.objectContaining({
        field: 'accentColor',
        message: expect.stringMatching(
          /^no neutral palette keeps accent labels in dark sections.* readable in this theme with this accent color; send a lighter accentColor, or leave it out and one is made$/
        )
      })
    ]);
    expect(session.state.site).toEqual(before.site);
    expect(session.state.tokens).toEqual(before.tokens);
  });

  it('keeps a dark palette visitors see showing what it did, and says how to remake it from the new colors', async () => {
    // A dark palette whose brand shows the light one: a pastel that reads on its dark grounds.
    const { session, adapter, run } = await setup(
      [() => [call('p1', 'update_site_brand', { brandColor: '#1e3a5f', paletteMood: 'neutral' })], () => finish()],
      {},
      'business',
      (s) => {
        s.tokens.overrides['color.brand'] = '#a7c7e7';
        Object.assign(s, applyOperations(s, [{ type: 'token.setColorScheme', mode: 'system' }]).state);
        delete s.tokens.darkOverrides!['color.brand'];
      }
    );
    const colors = (s: ProjectState) => effectiveTokens(s, 'dark').filter((t) => t.group === 'color');
    const darkBefore = colors(session.state);
    const failingBefore = unreadable(session.state, 'dark');
    await run('Make it navy');
    expect(unreadable(session.state)).toEqual([]);
    // The brand it took from the light palette is pinned at the pastel; every other dark color was its own already.
    expect(session.state.tokens.darkOverrides!['color.brand']).toBe('#a7c7e7');
    expect(colors(session.state)).toEqual(darkBefore);
    expect(unreadable(session.state, 'dark')).toEqual(failingBefore);
    expect(lastResult(adapter.requests[1]).warnings).toEqual([
      'The dark palette kept its colors. regenerateDarkPalette: true makes the dark colors again from the new palette.'
    ]);
    await session.undo();
    expect(session.state.tokens.darkOverrides!['color.brand']).toBeUndefined();
  });

  it('names the dark pairs that newly fail when a theme switch in the same call brings pairs of its own', async () => {
    // A dark palette that reads in Foundation: the grey palette, whose brand the second theme's eyebrow pill cannot carry.
    const grey = harmonizePalette({
      brand: '#777777',
      mood: 'neutral',
      tokens: getTheme('foundation').tokens,
      pairs: getTheme('foundation').contrastPairs!
    });
    const { session, adapter, run } = await setup(
      [() => [call('p1', 'update_site_brand', { theme: 'modern', brandColor: '#1e3a5f', paletteMood: 'neutral' })], () => finish()],
      {},
      'business',
      (s) => {
        Object.assign(s, applyOperations(s, [{ type: 'token.setColorScheme', mode: 'system' }]).state);
        s.tokens.darkOverrides = { ...grey.values };
      }
    );
    expect(unreadable(session.state, 'dark')).toEqual([]);
    await run('Software look in navy');
    expect(session.state.site.themeId).toBe('modern');
    expect(unreadable(session.state)).toEqual([]);
    const failing = unreadable(session.state, 'dark');
    expect(failing).toEqual(['eyebrow-background', 'eyebrow-surface-alt']);
    expect(lastResult(adapter.requests[1]).warnings).toEqual([
      'The dark palette kept its colors, and 2 pairs there are now hard to read (eyebrow labels on the page, eyebrow labels on alternate sections). regenerateDarkPalette: true makes the dark colors again from the new palette.'
    ]);
  });

  // The dark palette the engine makes from a state's light colors, as turning it on for the first time does.
  const madeDark = (s: ProjectState) => {
    const light = structuredClone(s);
    delete light.tokens.colorSchemeMode;
    delete light.tokens.darkOverrides;
    delete light.tokens.darkPending;
    return applyOperations(light, [{ type: 'token.setColorScheme', mode: 'system' }]).state.tokens.darkOverrides;
  };

  it('turns on a dark palette with a header switch, made from the new colors sent in the same call (#1950)', async () => {
    const { session, adapter, run } = await setup(
      [
        () => [call('rt', 'request_tools', { groups: ['brand'] })],
        () => [call('d1', 'update_site_brand', { brandColor: '#1e3a5f', paletteMood: 'neutral', colorScheme: 'toggle' })],
        () => finish()
      ],
      { contextWindowTokens: 8000, toolCalling: 'constrained-json', maxOutputTokens: 2000 }
    );
    expect(session.state.tokens.colorSchemeMode).toBeUndefined();
    const brandBefore = effectiveTokens(session.state).find((t) => t.id === 'color.brand')!.value;
    await run('Navy, with a dark mode switch');
    expect(lastResult(adapter.requests[2])).toMatchObject({ ok: true });
    // The light colors changed, and the dark palette was made from them, not from the ones before.
    expect(effectiveTokens(session.state).find((t) => t.id === 'color.brand')!.value).not.toBe(brandBefore);
    expect(session.state.tokens.colorSchemeMode).toBe('toggle');
    expect(session.state.tokens.darkOverrides).toEqual(madeDark(session.state));
    expect(lastResult(adapter.requests[2]).warnings ?? []).toEqual([]);
    // One step undoes the colors and the dark palette together.
    await session.undo();
    expect(session.state.tokens.colorSchemeMode).toBeUndefined();
  });

  it('remakes a dark palette of its own from the new colors when asked, pinning nothing (#1950)', async () => {
    const { session, adapter, run } = await setup(
      [
        () => [call('d1', 'update_site_brand', { brandColor: '#1e3a5f', paletteMood: 'neutral', regenerateDarkPalette: true })],
        () => finish()
      ],
      {},
      'business',
      (s) => {
        Object.assign(s, applyOperations(s, [{ type: 'token.setColorScheme', mode: 'system' }]).state);
        s.tokens.darkOverrides!['color.background'] = '#000000';
      }
    );
    const brandBefore = effectiveTokens(session.state).find((t) => t.id === 'color.brand')!.value;
    await run('Navy, and remake the dark colors');
    expect(lastResult(adapter.requests[1])).toMatchObject({ ok: true });
    expect(effectiveTokens(session.state).find((t) => t.id === 'color.brand')!.value).not.toBe(brandBefore);
    expect(session.state.tokens.darkOverrides!['color.background']).not.toBe('#000000');
    expect(session.state.tokens.colorSchemeMode).toBe('system');
    expect(session.state.tokens.darkOverrides).toEqual(madeDark(session.state));
    expect(lastResult(adapter.requests[1]).warnings ?? []).toEqual([]);
  });

  it('keeps a dark site’s colors as its dark palette and makes light ones, refusing it with a remake (#5771)', async () => {
    const { session, adapter, run } = await setup(
      [
        () => [call('d1', 'update_site_brand', { colorScheme: 'toggle', lightPaletteFromDark: true, regenerateDarkPalette: true })],
        () => [call('d2', 'update_site_brand', { colorScheme: 'toggle', lightPaletteFromDark: true })],
        () => finish()
      ],
      {},
      'business',
      (s) => {
        Object.assign(
          s,
          applyOperations(s, [
            { type: 'token.set', tokenId: 'color.background', value: '#111614' },
            { type: 'token.set', tokenId: 'color.text', value: '#ecebe5' }
          ]).state
        );
      }
    );
    const before = structuredClone(session.state);
    await run('Keep the dark design and add a light version with a switch');
    expect(lastResult(adapter.requests[1]).error.details.fields).toEqual([
      expect.objectContaining({ field: 'lightPaletteFromDark', message: expect.stringContaining('not both') })
    ]);
    expect(lastResult(adapter.requests[2])).toMatchObject({ ok: true });
    expect(lastResult(adapter.requests[2]).warnings ?? []).toEqual([]);
    expect(session.state.tokens.colorSchemeMode).toBe('toggle');
    const bg = (scheme: 'light' | 'dark') => resolvedCss(effectiveTokens(session.state, scheme), 'color.background');
    expect(bg('dark')).toBe('#111614');
    expect(rgbToOklab(parseColor(bg('light')!)!)[0]).toBeGreaterThan(0.95);
    // One step undoes it.
    await session.undo();
    expect(session.state.tokens).toEqual(before.tokens);
  });

  it('turns the dark palette off, and refuses a remake on a site left with one palette, changing nothing (#1950)', async () => {
    const { session, adapter, run } = await setup(
      [
        () => [call('d1', 'update_site_brand', { siteName: 'Kept Out', colorScheme: 'single', regenerateDarkPalette: true })],
        () => [call('d2', 'update_site_brand', { colorScheme: 'single' })],
        () => [call('d3', 'update_site_brand', { colorScheme: 'system' })],
        () => finish()
      ],
      {},
      'business',
      (s) => {
        Object.assign(s, applyOperations(s, [{ type: 'token.setColorScheme', mode: 'toggle' }]).state);
        // A dark color of the author's own, which a remake would replace.
        s.tokens.darkOverrides!['color.background'] = '#000000';
      }
    );
    const before = structuredClone(session.state);
    await run('No dark mode');
    expect(lastResult(adapter.requests[1]).error.details.fields).toEqual([
      expect.objectContaining({ field: 'regenerateDarkPalette', message: expect.stringContaining('no dark palette to make') })
    ]);
    expect(lastResult(adapter.requests[2])).toMatchObject({ ok: true });
    // Back on, it brings the colors it had, and says how to make them again.
    expect(lastResult(adapter.requests[3]).warnings).toEqual([
      "The dark palette came back with its own colors from when it was last on; any it takes from the light palette show today's. regenerateDarkPalette: true makes them all again from the light ones."
    ]);
    expect(session.state.site.name).toBe(before.site.name);
    expect(session.state.tokens.colorSchemeMode).toBe('system');
    expect(session.state.tokens.darkOverrides).toEqual(before.tokens.darkOverrides);
  });

  it('keeps the dark palette turned off in the same call as a recolor showing what it did when it comes back (#1950)', async () => {
    const { session, adapter, run } = await setup(
      [() => [call('p1', 'update_site_brand', { brandColor: '#1e3a5f', paletteMood: 'neutral', colorScheme: 'single' })], () => finish()],
      {},
      'business',
      (s) => {
        s.tokens.overrides['color.brand'] = '#a7c7e7';
        Object.assign(s, applyOperations(s, [{ type: 'token.setColorScheme', mode: 'system' }]).state);
        delete s.tokens.darkOverrides!['color.brand'];
      }
    );
    await run('Navy, and no dark mode');
    expect(lastResult(adapter.requests[1])).toMatchObject({ ok: true });
    expect(session.state.tokens.colorSchemeMode).toBeUndefined();
    // The brand it took from the light palette is pinned at the pastel, so turning it on again shows what it showed.
    expect(session.state.tokens.darkOverrides!['color.brand']).toBe('#a7c7e7');
    expect(lastResult(adapter.requests[1]).warnings ?? []).toEqual([]);
  });

  it('sets the favicon, text direction, header menu order, language selector and not-found wording, and "" restores each (#1950, #1868)', async () => {
    const icon = 'a_icon0001';
    let set: ProjectState | null = null;
    const { session, adapter, run } = await setup(
      [
        () => [call('rt', 'request_tools', { groups: ['brand'] })],
        () => [
          call('s1', 'update_site_brand', {
            favicon: icon,
            direction: 'rtl',
            headerMenuOrder: 'follow',
            languageSelector: true,
            notFoundHeading: 'Lost?',
            notFoundMessage: 'That page moved.',
            notFoundLinkLabel: 'Take me home'
          })
        ],
        () => {
          set = structuredClone(session.state);
          return [
            call('s2', 'update_site_brand', {
              favicon: '',
              direction: 'auto',
              headerMenuOrder: 'own',
              languageSelector: false,
              notFoundHeading: '',
              notFoundMessage: '',
              notFoundLinkLabel: ''
            })
          ];
        },
        () => [
          call('s3', 'update_site_brand', {
            direction: 'auto',
            headerMenuOrder: 'own',
            languageSelector: false,
            notFoundHeading: '  ',
            favicon: ''
          })
        ],
        () => [call('s4', 'update_site_brand', { favicon: 'a_missing0', siteName: 'Kept Out' })],
        () => finish()
      ],
      { contextWindowTokens: 8000, toolCalling: 'constrained-json', maxOutputTokens: 2000 },
      'business',
      (s) => {
        s.assets.assets[icon] = {
          id: icon,
          name: 'Icon',
          file: `static/assets/${icon}.svg`,
          mime: 'image/svg+xml',
          bytes: 1,
          width: 64,
          height: 64,
          hash: 'x',
          kind: 'image',
          createdAt: ''
        };
      }
    );
    await run('Site settings');
    expect(set!.site).toMatchObject({ favicon: icon, direction: 'rtl', headerMenuOrder: 'follow', languageSelector: true });
    // The not-found page's wording is the site language's own visitor text.
    expect(ownVisitorTextFor(set!.site, siteLanguage(set!.site))).toMatchObject({
      notFoundHeading: 'Lost?',
      notFoundMessage: 'That page moved.',
      notFoundLinkLabel: 'Take me home'
    });
    const site = session.state.site;
    expect([site.favicon ?? null, site.direction, site.headerMenuOrder, site.languageSelector]).toEqual([
      null,
      undefined,
      undefined,
      undefined
    ]);
    expect(ownVisitorTextFor(site, siteLanguage(site))).toEqual({});
    expect(lastResult(adapter.requests[4])).toMatchObject({ ok: true, note: 'The brand already matches.' });
    expect(lastResult(adapter.requests[5]).error.details.fields).toEqual([
      expect.objectContaining({ field: 'favicon', message: expect.stringContaining('no library image has the assetId "a_missing0"') })
    ]);
    expect(session.state.site.name).toBe('Test Studio');
  });

  it('refuses a theme that is not offered, naming the field, and changes nothing else in the call', async () => {
    const { session, adapter, run } = await setup([
      () => [call('t1', 'update_site_brand', { theme: 'foundation-alt', siteName: 'Kept Out' })],
      () => finish()
    ]);
    await run('Use the other theme');
    const r = lastResult(adapter.requests[1]);
    expect(r.error.details.fields).toEqual([
      expect.objectContaining({ field: 'theme', message: expect.stringContaining('Use one of: modern') })
    ]);
    expect(session.state.site.themeId).toBe('foundation');
    expect(session.state.site.name).toBe('Test Studio');
  });

  it('applies nothing in the call when the switch itself is refused', async () => {
    // On the second theme, an eyebrow style the author edited keeps its Test Mono, which Foundation does not ship.
    const eyebrow = {
      family: "'Test Mono Variable', ui-monospace, monospace",
      size: '0.8rem',
      lineHeight: '1.4',
      weight: 500,
      tracking: '0.08em',
      transform: 'uppercase'
    };
    const { session, adapter, run } = await setup(
      [() => [call('t1', 'update_site_brand', { theme: 'foundation', siteName: 'Kept Out', brandColor: '#0b5cad' })], () => finish()],
      {},
      'business',
      (s) => {
        Object.assign(
          s,
          applyOperations(s, [
            { type: 'theme.apply', themeId: 'modern' },
            { type: 'token.set', tokenId: 'text.eyebrow', value: eyebrow }
          ]).state
        );
      }
    );
    expect(session.state.site.themeId).toBe('modern');
    const tokens = structuredClone(session.state.tokens);
    await run('Go back to the classic look and rename the site');
    const r = lastResult(adapter.requests[1]);
    expect(r.error.details.fields).toEqual([
      expect.objectContaining({ field: 'theme', message: expect.stringContaining('Test Mono: your site uses this font') })
    ]);
    expect(session.state.site.themeId).toBe('modern');
    expect(session.state.site.name).toBe('Test Studio');
    expect(session.state.tokens).toEqual(tokens);
  });

  it('warns of a brand color that reads poorly on a page background saved by name', async () => {
    const { adapter, run } = await setup(
      [() => [call('b1', 'update_site_brand', { brandColor: '#ffee55' })], () => finish()],
      {},
      'business',
      (s) => {
        s.tokens.overrides['color.background'] = 'White';
      }
    );
    await run('Make it yellow');
    expect(lastResult(adapter.requests[1]).warnings).toEqual([expect.stringContaining('#ffee55 has low contrast on the page background')]);
  });

  it('derives readable colors for both dark and light brand colors', () => {
    const hex = (h: string): [number, number, number] => [
      parseInt(h.slice(1, 3), 16),
      parseInt(h.slice(3, 5), 16),
      parseInt(h.slice(5, 7), 16)
    ];
    for (const brand of ['#0b5cad', '#f5c518', '#1f5a4c', '#ffffff', '#000000', '#e11d48']) {
      const t = derivedBrandTokens(brand, '#f1eee6');
      expect(contrastRatio(hex(t['color.on-brand']), hex(t['color.brand']))).toBeGreaterThanOrEqual(4.5);
      // Inverted button: strong brand text on an on-brand background.
      expect(contrastRatio(hex(t['color.brand-strong']), hex(t['color.on-brand']))).toBeGreaterThanOrEqual(
        contrastRatio(hex(t['color.brand']), hex(t['color.on-brand'])) - 0.01
      );
      expect(contrastRatio(hex(t['color.inverse']), hex('#f1eee6'))).toBeGreaterThanOrEqual(7);
    }
  });
});

describe('asking the user (#22)', () => {
  it('tells a focused site run to ask with request_clarification, and lets it finish with advice', async () => {
    const { adapter, run } = await setup([() => finish('Try: Talk to us, whenever suits you.')], {
      contextWindowTokens: 8000,
      maxOutputTokens: 2000,
      toolCalling: 'native'
    });
    const { result } = await run('Interview me about the Contact page, then suggest a headline in chat only');
    expect(result?.status).toBe('no-changes');
    expect(result?.summary).toBe('Try: Talk to us, whenever suits you.');
    const { system, tools } = adapter.requests[0];
    expect(tools.map((t) => t.name)).toContain('request_clarification');
    expect(system).toMatch(/request_clarification asks the user one question[^\n]*interview them[^\n]*one question per call/);
    expect(system).toContain('when the user asked only for advice or ideas, with that advice');
  });

  it('gives a constrained site run the same rules beside the tool, once (#364)', async () => {
    const { adapter, run } = await setup([() => finish('Try: Talk to us, whenever suits you.')], {
      contextWindowTokens: 8000,
      maxOutputTokens: 2000,
      toolCalling: 'constrained-json'
    });
    await run('Interview me about the Contact page, then suggest a headline in chat only');
    const { system, tools } = adapter.requests[0];
    // What the local model reads: the instructions, then each tool's signature and brief.
    const prompt = system + envelopeInstructions(tools);
    expect(prompt).toMatch(
      /\n- request_clarification [^\n]*\n  Ask the user one question[^\n]*interview them, ask them something or let them choose[^\n]*short, concrete choices[^\n]*One question per call; then act on the answer\./
    );
    expect(prompt).toContain('what changed, or the answer or advice asked for');
    expect(prompt).toContain('When the user wants advice or ideas in chat only, give them and change nothing.');
    // Said once, beside the tool, not again in the instructions above it.
    expect(system).not.toContain('request_clarification asks the user one question');
    expect(prompt.match(/interview them/g)).toHaveLength(1);
  });
});

describe('selection tools', () => {
  const heroRef = (s: ProjectState): ElementRef => ({
    owner: { kind: 'page', id: s.site.homePageId },
    instancePath: [],
    nodeId: pageAt(s, '/')!.rootIds[0]
  });
  const focused = { contextWindowTokens: 8000, maxOutputTokens: 2000, toolCalling: 'constrained-json' as const };
  const nodeAt = (s: ProjectState, i: number) => pageAt(s, '/')!.nodes[pageAt(s, '/')!.rootIds[i]] as InstanceNode;

  it('generates closed, typed schemas from every component contract', () => {
    for (const theme of listThemes()) {
      for (const def of theme.components) expect(hasOpenSchema(propsJsonSchema(def)), def.componentId).toBe(false);
    }
    const state = createStarterState('business', 'Test', false);
    const site = toolsForRun({
      state,
      selection: null,
      capabilities: { toolCalling: 'constrained-json', contextWindowTokens: 8000 },
      codeEnabled: false,
      definitionOps: false,
      brandRequest: true
    });
    for (const name of ['upsert_page_with_sections', 'update_site_brand']) {
      const parameters = site.tools.find((t) => t.name === name)!.parameters;
      expect(hasOpenSchema(parameters), name).toBe(false);
      // Nothing in these schemas needs the helper's escape hatch for open values.
      const strict = toStrictSchema(parameters);
      expect(findForbiddenShapes(strict), name).toEqual([]);
      expect(JSON.stringify(strict), name).not.toContain('$json');
    }
    const target = { owner: { kind: 'page' as const, id: state.site.homePageId }, nodeId: pageAt(state, '/')!.rootIds[2] };
    for (const tool of selectionTools(state, target)!) {
      expect(hasOpenSchema(tool.parameters), tool.name).toBe(false);
      expect(findForbiddenShapes(toStrictSchema(tool.parameters)), tool.name).toEqual([]);
      expect(JSON.stringify(toStrictSchema(tool.parameters)), tool.name).not.toContain('$json');
    }
    const props = (selectionTools(state, target)![0].parameters.properties as Record<string, Record<string, Record<string, unknown>>>).props
      .properties;
    expect(Object.keys(props)).toEqual(Object.keys(catalogueComponent('foundation', 'features.grid')!.properties));
  });

  it('writes object and token properties as closed, typed schemas and short signatures (issue #96)', () => {
    const def = {
      properties: {
        primary: P.object('Primary button', { label: P.str('Label', 'Go'), link: P.link('Link') }),
        accent: P.token('Accent', 'color', 'color.brand')
      }
    };
    const full = propsJsonSchema(def) as { properties: Record<string, Record<string, unknown>> };
    expect(hasOpenSchema(full)).toBe(false);
    expect(findForbiddenShapes(toStrictSchema(full))).toEqual([]);
    expect(full.properties.primary).toMatchObject({
      type: 'object',
      additionalProperties: false,
      properties: { label: { type: 'string' }, link: { type: 'string' } }
    });
    expect(full.properties.accent).toMatchObject({ type: 'string' });
    expect(String(full.properties.accent.description)).toMatch(/color tokens, such as color\.brand/);
    const compact = compactPropsSchema(def) as { properties: Record<string, Record<string, unknown>> };
    expect(hasOpenSchema(compact)).toBe(false);
    expect(compact.properties.primary).toEqual({
      type: 'object',
      properties: { label: { type: 'string' }, link: { type: 'string' } },
      additionalProperties: false
    });
    expect(propSchemaSummary(def.properties)).toMatchObject({
      primary: { type: 'object', label: 'Primary button', fields: { label: 'string', link: 'link' } },
      accent: { type: 'token', label: 'Accent', tokenGroup: 'color' }
    });
  });

  it('holds an object field linking to a page made later in the run until that page exists (issue #96)', () => {
    const state = createStarterState('business', 'Test', false);
    const def = {
      name: 'Action',
      properties: { primary: P.object('Primary button', { label: P.str('Label', 'Go'), link: P.link('Link') }) }
    } as unknown as Parameters<typeof checkProps>[0];
    const issues: Array<{ field: string; message: string }> = [];
    const r = checkProps(def, { primary: { label: 'See services', link: '/later-services/' } }, state, 'sections[0].props', issues);
    expect(issues).toEqual([]);
    expect(r.props.primary).toEqual({ label: 'See services', link: { type: 'none', target: '' } });
    expect(r.deferred).toEqual([{ route: '/later-services/', prop: 'primary', field: 'link' }]);
    // A field the object does not have is reported at its path.
    checkProps(def, { primary: { colour: 'red' } }, state, 'sections[0].props', issues);
    expect(issues.map((i) => i.field)).toEqual(['sections[0].props.primary']);
  });

  it('chooses tools by task: small sets for local models, the general tools kept for cloud models', () => {
    const state = createStarterState('business', 'Test', false);
    // A grid built in the editor, whose section box and card titles say which styles they take.
    designOnHome(state, CARDS_DESIGN, 2);
    const names = (t: ToolDefinition[]) => t.map((x) => x.name);
    const target = { owner: { kind: 'page' as const, id: state.site.homePageId }, nodeId: pageAt(state, '/')!.rootIds[2] };
    const base = { state, codeEnabled: true, definitionOps: true };
    const local = { toolCalling: 'constrained-json' as const, contextWindowTokens: 16000 };
    const cloud = { toolCalling: 'native' as const, contextWindowTokens: 400000 };
    // A section whose box can take a background image can look one up by sight (#354).
    expect(names(toolsForRun({ ...base, selection: target, capabilities: local }).tools)).toEqual([
      'update_selected_props',
      'edit_selected_list',
      'style_selected_element',
      'request_wider_scope',
      'search_assets',
      'request_clarification'
    ]);
    // A part that cannot (a card's title) has nothing to look up.
    const placed = state.components[(pageAt(state, '/')!.nodes[target.nodeId] as InstanceNode).definitionId];
    const plainPart = Object.entries(placed.parts).find(([id, p]) => id !== 'root' && placed.tree!.nodes[p.nodeId]?.kind === 'text')![0];
    expect(names(toolsForRun({ ...base, selection: { ...target, partId: plainPart }, capabilities: local }).tools)).not.toContain(
      'search_assets'
    );
    // A request that attached library images can look them up and ask which one, whatever is selected (#12).
    expect(names(toolsForRun({ ...base, selection: target, capabilities: local, attachedImages: true }).tools)).toEqual([
      'update_selected_props',
      'edit_selected_list',
      'style_selected_element',
      'request_wider_scope',
      'search_assets',
      'request_clarification'
    ]);
    const cloudTools = names(toolsForRun({ ...base, selection: target, capabilities: cloud }).tools);
    expect(cloudTools).toEqual(expect.arrayContaining(['update_selected_props', 'apply_operations']));
    const localSite = names(toolsForRun({ ...base, selection: null, capabilities: local }).tools);
    expect(localSite).toEqual(expect.arrayContaining(['upsert_page_with_sections', 'read_page']));
    expect(localSite).not.toContain('apply_operations');
    // The brand tool waits for the brand group (#5496).
    expect(localSite).not.toContain('update_site_brand');
    expect(names(toolsForRun({ ...base, selection: null, capabilities: local, brandRequest: true }).tools)).toContain('update_site_brand');
    expect(names(toolsForRun({ ...base, selection: null, capabilities: cloud }).tools)).toEqual(
      expect.arrayContaining(['upsert_page_with_sections', 'apply_operations'])
    );
    // A definition's own tree is not something the selection tools can edit: a small model gets its definition tools
    // (#360), a cloud model the general ones.
    const def = Object.values(state.components).find((d) => d.tree)!;
    const inside = {
      selection: { owner: { kind: 'component' as const, id: def.id }, nodeId: def.tree!.rootIds[0] },
      definition: true,
      definitionTarget: { definitionId: def.id, nodeId: def.tree!.rootIds[0] }
    };
    const inDef = toolsForRun({ ...base, ...inside, capabilities: local });
    expect(inDef.mode).toBe('definition');
    expect(names(inDef.tools)).not.toContain('apply_operations');
    expect(names(inDef.tools)).not.toContain('update_selected_props');
    const cloudDef = toolsForRun({ ...base, ...inside, capabilities: cloud });
    expect(cloudDef.mode).toBe('general');
    expect(names(cloudDef.tools)).toContain('apply_operations');
  });

  it('updates the selected component and reports bad values by field', async () => {
    const { session, adapter, run } = await setup(
      [
        () => [call('p1', 'update_selected_props', { props: { heading: 'A', nope: 1, primaryLink: 'not a link at all' } })],
        () => [call('p2', 'update_selected_props', { props: { heading: 'Sharper headline', primaryLink: '/about/' }, variant: 'muted' })],
        () => finish()
      ],
      focused
    );
    const before = nodeAt(session.state, 1).props;
    const { result } = await run('Tighten this headline', heroRef(session.state));
    expect(result?.status).toBe('completed');
    const first = JSON.parse((adapter.requests[1].items.at(-1) as { content: string }).content);
    expect(first.error.details.fields.map((f: { field: string }) => f.field).sort()).toEqual(['props.nope', 'props.primaryLink']);
    const hero = nodeAt(session.state, 0);
    expect(hero.props.heading).toBe('Sharper headline');
    expect((hero.props.primaryLink as LinkValue).type).toBe('page');
    expect(hero.variants?.tone).toBe('muted');
    expect(nodeAt(session.state, 1).props).toEqual(before);
    // The hero has an image, so it can also look up assets and ask which one to use; it has no list. The style tool goes
    // after the tools that stay as they are, as the advanced styles request_tools offers would widen it (#5497).
    expect(adapter.requests[0].tools.map((t) => t.name)).toEqual([
      'update_selected_props',
      'request_wider_scope',
      'search_assets',
      'request_clarification',
      'style_selected_element',
      'request_tools'
    ]);
    expect(adapter.requests[0].stableTools).toBe(4);
    // A constrained model reads the image rules beside the tools it uses for them.
    const prompt = adapter.requests[0].system + envelopeInstructions(adapter.requests[0].tools);
    expect(prompt).toContain('An image is set by its assetId');
    expect(prompt).toMatch(
      /\n- request_clarification [^\n]*assetIds[^\n]*\n  [^\n]*To choose between images, pass assetIds: they see the pictures\./
    );
    expect(prompt).toMatch(/\n- search_assets [^\n]*\n  [^\n]*\(names can repeat\)\. You cannot see images\./);
  });

  it('still tours the tools for a focused model that calls them natively', async () => {
    const { session, adapter, run } = await setup([() => finish()], { ...focused, toolCalling: 'native' });
    await run('Tighten this headline', heroRef(session.state));
    expect(adapter.requests[0].system).toContain('request_clarification with assetIds lets the user choose between images by sight');
    expect(adapter.requests[0].system).toContain('- update_selected_props changes its content; send only what changes.');
    // The context is as it was for a native model: indented, with the code setting.
    const text = (adapter.requests[0].items.at(-1) as { text: string }).text;
    expect(text).toContain('<editor_context>\n{\n "currentPage"');
    expect(text).toContain('"customCode"');
  });

  it('keeps the operations note for a model with the general tools, and names the selection tools for a constrained one', async () => {
    const part = (s: ProjectState): ElementRef => {
      const inst = nodeAt(s, 0);
      return {
        owner: { kind: 'page', id: s.site.homePageId },
        instancePath: [inst.id],
        nodeId: s.components[inst.definitionId].parts.heading.nodeId,
        partId: 'heading'
      };
    };
    const noteOf = (req: CanonicalModelRequest) =>
      JSON.parse(/<editor_context>\n([\s\S]*)\n<\/editor_context>/.exec((req.items.at(-1) as { text: string }).text)![1]).selection;
    const cloud = await setup([() => finish()]);
    await cloud.run('Tighten this', part(cloud.session.state));
    expect(noteOf(cloud.adapter.requests[0]).note).toMatch(/instance\.setProp/);
    const local = await setup([() => finish()], focused);
    await local.run('Tighten this', part(local.session.state));
    expect(noteOf(local.adapter.requests[0])).not.toHaveProperty('note');
    expect(noteOf(local.adapter.requests[0]).scope).toMatch(/Only this part/);
  });

  it('lets a focused run on the hero offer same-named photos and set the one the author picks (#12)', async () => {
    const photo = (id: string, file: string) => ({
      id,
      name: 'hero',
      file: `static/assets/${file}.jpg`,
      mime: 'image/jpeg',
      bytes: 1000,
      width: 1536,
      height: 1024,
      hash: id,
      kind: 'image' as const,
      createdAt: '2026-01-01T00:00:00Z'
    });
    let offered: string[] = [];
    const { session, adapter, run, answers } = await setup(
      [
        () => [call('s1', 'search_assets', { query: 'hero' })],
        (req) => {
          offered = lastResult(req).assets.map((a: { assetId: string }) => a.assetId);
          return [call('q1', 'request_clarification', { question: 'Which hero photo?', assetIds: offered })];
        },
        (req) => {
          const assetId = /assetId: ([\w-]+)/.exec(lastResult(req).answer)?.[1] ?? null;
          return [call('p1', 'update_selected_props', { props: { image: { assetId, alt: 'Reading nook by the window' } } })];
        },
        () => finish('Set the hero photo.')
      ],
      focused,
      'business',
      (s) => {
        s.assets.assets.a_yca1j3rh = photo('a_yca1j3rh', 'hero-1a2b3c4d');
        s.assets.assets.a_kitchen1 = { ...photo('a_kitchen1', 'kitchen-1a2b3c4d'), name: 'Kitchen' };
        s.assets.assets.a_hodln13r = photo('a_hodln13r', 'hero-5e6f7a8b');
      }
    );
    answers.push({ assetId: 'a_hodln13r' });
    const { result } = await run('Change the hero photo; ask me which one', heroRef(session.state));
    expect(result?.status).toBe('completed');
    expect(offered).toEqual(['a_yca1j3rh', 'a_hodln13r']);
    expect((nodeAt(session.state, 0).props.image as { assetId: string }).assetId).toBe('a_hodln13r');
    // The tool the local model filled in takes up to four asset IDs, optionally.
    const params = adapter.requests[0].tools.find((t) => t.name === 'request_clarification')!.parameters as {
      properties: Record<string, unknown>;
      required?: string[];
    };
    expect(params.properties.assetIds).toMatchObject({ type: 'array', items: { type: 'string' }, maxItems: 4 });
    expect(params.required ?? []).not.toContain('assetIds');
  });

  it('edits list items one at a time', async () => {
    let added = '';
    const { session, run } = await setup(
      [
        (req) => {
          void req;
          return [
            call('l1', 'edit_selected_list', {
              prop: 'items',
              action: 'insert',
              index: 0,
              fields: { icon: 'leaf', title: 'New', description: 'Added.' }
            })
          ];
        },
        (req) => {
          added = lastResult(req).results[0].itemId;
          return [call('l2', 'edit_selected_list', { prop: 'items', action: 'update', itemId: added, fields: { title: 'Renamed' } })];
        },
        () => [call('l3', 'edit_selected_list', { prop: 'items', action: 'move', itemId: added, index: 2 })],
        () => [call('l4', 'edit_selected_list', { prop: 'items', action: 'remove', itemId: original[0] })],
        () => finish()
      ],
      focused
    );
    const original = (nodeAt(session.state, 2).props.items as ListItem[]).map((i) => i.id);
    const ref = { ...heroRef(session.state), nodeId: pageAt(session.state, '/')!.rootIds[2] };
    await run('Update these cards', ref);
    const items = nodeAt(session.state, 2).props.items as Array<ListItem & { title: string; description: string }>;
    expect(items.map((i) => i.id)).toEqual([original[1], added, original[2]]);
    expect(items[1]).toMatchObject({ title: 'Renamed', description: 'Added.' });
  });

  it('gives a Services grid card its own picture and takes it away again, keeping its icon and words (#3284)', async () => {
    let target = '';
    let set: unknown;
    const { session, run } = await setup(
      [
        () => [
          call('p1', 'edit_selected_list', {
            prop: 'items',
            action: 'update',
            itemId: target,
            fields: { image: { assetId: 'a_appmark1', alt: 'Acme Forms' } }
          })
        ],
        () => {
          set = (nodeAt(session.state, 2).props.items as Array<ListItem & { image?: unknown }>)[0].image;
          return [
            call('p2', 'edit_selected_list', {
              prop: 'items',
              action: 'update',
              itemId: target,
              fields: { image: { assetId: null, alt: '' } }
            })
          ];
        },
        () => finish()
      ],
      focused,
      'business',
      (s) =>
        void (s.assets.assets.a_appmark1 = {
          id: 'a_appmark1',
          name: 'Acme Forms',
          file: 'static/assets/acme-1a2b3c4d.svg',
          mime: 'image/svg+xml',
          bytes: 1000,
          width: 64,
          height: 64,
          hash: 'a_appmark1',
          kind: 'image',
          createdAt: '2026-01-01T00:00:00Z'
        })
    );
    expect(session.state.components[nodeAt(session.state, 2).definitionId as string].componentId).toBe('features.grid');
    const cards = nodeAt(session.state, 2).props.items as ListItem[];
    const before = cards[0];
    // A placed card holds every field, an empty picture among them.
    expect((before as ListItem & { image?: unknown }).image).toEqual({ assetId: null, alt: '' });
    target = before.id;
    const { result } = await run('Use the Acme Forms logo on the first card, then take it off', {
      ...heroRef(session.state),
      nodeId: pageAt(session.state, '/')!.rootIds[2]
    });
    // Taken off again, the card is as it was: the run changed nothing in the end.
    expect(result?.status).toBe('no-changes');
    expect(set).toEqual({ assetId: 'a_appmark1', alt: 'Acme Forms' });
    const after = nodeAt(session.state, 2).props.items as ListItem[];
    expect(after[0]).toEqual({ ...before, image: { assetId: null, alt: '' } });
    expect(after.slice(1)).toEqual(cards.slice(1));
  });

  /** The instructions a focused run on the home page's card grid starts with: Foundation's managed design of it when `managed`. */
  const gridRunSystem = async (managed: boolean) => {
    const { session, adapter, run } = await setup(
      [() => finish()],
      focused,
      'business',
      managed ? (s) => void managedFoundation(s, ['features.grid']) : undefined
    );
    const node = nodeAt(session.state, 2);
    expect(session.state.components[node.definitionId]).toMatchObject({ componentId: 'features.grid', kind: managed ? 'managed' : 'code' });
    await run('Update these cards', { ...heroRef(session.state), nodeId: pageAt(session.state, '/')!.rootIds[2] });
    return adapter.requests[0].system;
  };

  it('tells a focused run how to choose a background image, by its library ID, for a box that takes one', async () => {
    // Its box can take a background image, and each card its own picture (#3284), each chosen by its library ID
    // (#354): a focused run is told how (#12).
    expect(await gridRunSystem(true)).toContain('An image is set by its assetId');
  });

  // No release section's box takes a background image (partStyleControls, src/shared/styles.ts, offers backgroundImage on
  // managed element nodes only), but the release's cards each take a picture of their own (#3284).
  it("tells a focused run on the release's card grid how to choose a card's picture", async () => {
    expect(await gridRunSystem(false)).toContain('An image is set by its assetId');
  });

  it('changes one table cell, row or column by ID, never rewriting the rest (issue #179)', async () => {
    let added = '';
    const tableAt = (st: ProjectState) => nodeAt(st, pageAt(st, '/')!.rootIds.length - 1);
    const { session, adapter, run } = await setup(
      [
        (req) => {
          expect(req.tools.map((t) => t.name)).toContain('edit_selected_table');
          return [
            call('t1', 'edit_selected_table', { prop: 'table', action: 'setCell', rowId: 'row_2', columnId: 'col_time', value: '19:00' })
          ];
        },
        () => [call('t2', 'edit_selected_table', { prop: 'table', action: 'insertRow', cells: ['Friday', 'Raku', '17:00'] })],
        (req) => {
          added = lastResult(req).rowId;
          return [call('t3', 'edit_selected_table', { prop: 'table', action: 'moveColumn', columnId: 'col_time', index: 0 })];
        },
        () => [call('t4', 'edit_selected_table', { prop: 'table', action: 'removeRow', rowId: 'row_gone' })],
        () => finish()
      ],
      focused,
      'business',
      (s) => {
        const def = s.components[installComponent(s, 'data.table')];
        const node = makeInstance(def);
        const home = s.pages[s.site.homePageId];
        home.nodes[node.id] = node;
        home.rootIds.push(node.id);
      }
    );
    await run('Move the Wednesday class to 7pm and add a Friday raku class', {
      ...heroRef(session.state),
      nodeId: tableAt(session.state).id
    });
    const t = tableAt(session.state).props.table as TableValue;
    expect(added).toMatch(/^row_/);
    expect(t.columns.map((c) => c.id)).toEqual(['col_time', 'col_day', 'col_workshop']);
    expect(t.rows.map((r) => r.id)).toEqual(['row_1', 'row_2', 'row_3', added]);
    // Each cell is stored as its words' spans.
    expect(t.rows[1].cells).toEqual({
      col_day: [{ text: 'Wednesday' }],
      col_workshop: [{ text: 'Hand building' }],
      col_time: [{ text: '19:00' }]
    });
    expect(t.rows[3].cells).toEqual({ col_day: [{ text: 'Friday' }], col_workshop: [{ text: 'Raku' }], col_time: [{ text: '17:00' }] });
    // A step naming a row the table does not have is refused with the reason, and changes nothing.
    expect(JSON.stringify(lastResult(adapter.requests[4]))).toContain('no row has the ID \\"row_gone\\"');
  });

  it('styles one part at one screen size', async () => {
    const { session, run } = await setup(
      [
        () => [
          call('s1', 'style_selected_element', {
            partId: 'root',
            scope: 'phone',
            styles: [{ property: 'paddingBlock', value: { token: 'space.lg' } }]
          })
        ],
        () => finish()
      ],
      focused
    );
    await run('Less padding on mobile', heroRef(session.state));
    expect(nodeAt(session.state, 0).overrides?.root?.phone?.paddingBlock).toEqual({ token: 'space.lg' });
    expect(nodeAt(session.state, 0).overrides?.root?.base).toBeUndefined();
  });

  it('makes a part frosted glass, then sets its color back to full strength and clears the blur (#353)', async () => {
    let seen: unknown;
    let refused: unknown;
    const { session, adapter, run } = await setup(
      [
        () => [
          call('g1', 'style_selected_element', {
            partId: 'root',
            scope: 'base',
            styles: [
              { property: 'background', value: { token: 'color.surface', alpha: 0.7 } },
              { property: 'backdropBlur', value: '12px' }
            ]
          })
        ],
        () => {
          seen = JSON.parse(JSON.stringify(nodeAt(session.state, 0).overrides?.root?.base ?? null));
          return [
            call('g2', 'style_selected_element', {
              partId: 'root',
              scope: 'base',
              styles: [{ property: 'background', value: { token: 'color.surface', alpha: 7 } }]
            })
          ];
        },
        () => {
          refused = JSON.parse(JSON.stringify(nodeAt(session.state, 0).overrides?.root?.base ?? null));
          return [
            call('g3', 'style_selected_element', {
              partId: 'root',
              scope: 'base',
              styles: [
                { property: 'background', value: { token: 'color.surface' } },
                { property: 'backdropBlur', value: null }
              ]
            })
          ];
        },
        () => finish()
      ],
      focused
    );
    await run('Make it frosted glass', heroRef(session.state));
    const tool = adapter.requests[0].tools.find((t) => t.name === 'style_selected_element');
    expect(tool?.description).toContain('{"token":"color.surface","alpha":0.7}');
    expect(JSON.stringify(tool?.parameters)).toContain('"alpha":{"type":"number","minimum":0,"maximum":1');
    expect(seen).toEqual({ background: { token: 'color.surface', alpha: 0.7 }, backdropBlur: '12px' });
    // A strength out of range is refused and changes nothing.
    expect(JSON.stringify(lastResult(adapter.requests[2]))).toContain('from 0 to 1');
    expect(refused).toEqual(seen);
    expect(nodeAt(session.state, 0).overrides?.root?.base).toEqual({ background: { token: 'color.surface' } });
  });

  it('styles one part on hover, and refuses a state value that would move it (#348)', async () => {
    const { session, adapter, run } = await setup(
      [
        () => [
          call('h1', 'style_selected_element', {
            partId: 'root',
            scope: 'base',
            state: 'hover',
            styles: [
              { property: 'background', value: { token: 'color.brand' } },
              { property: 'paddingBlock', value: '8px' }
            ]
          })
        ],
        () => [
          call('h2', 'style_selected_element', {
            partId: 'root',
            scope: 'phone',
            state: 'active',
            styles: [{ property: 'shadow', value: { token: 'shadow.sm' } }]
          })
        ],
        () => [
          call('h3', 'style_selected_element', {
            partId: 'root',
            scope: 'base',
            state: 'hover',
            styles: [{ property: 'background', value: { token: 'color.brand' } }]
          })
        ],
        () => finish()
      ],
      focused
    );
    await run('Darken it on hover and press', heroRef(session.state));
    const tool = adapter.requests[0].tools.find((t) => t.name === 'style_selected_element');
    // The starter's hero holds no interaction group, so the group states are not offered, nor any button to choose.
    expect((tool!.parameters as { properties: Record<string, { enum?: string[] }> }).properties.state?.enum).toEqual([
      'hover',
      'focus',
      'active'
    ]);
    expect(tool?.description).toContain('Add state "hover", "focus" (keyboard) or "active" (pressed)');
    // A small model's style tool keeps to the core properties (#5306): moving on hover comes with advanced_styles.
    expect(tool?.description).not.toContain('hover and focus may also shift, scale and transform it');
    expect(tool?.description).toContain('request_tools with "advanced_styles"');
    expect(tool?.description).not.toContain('groupHover');
    // Padding on hover would move what is around it: the whole call is refused before anything is applied, naming the field.
    const refused = JSON.stringify(lastResult(adapter.requests[1]));
    expect(refused).toContain('styles[1].property');
    expect(refused).toContain('cannot change on hover, focus, press or selection');
    const root = nodeAt(session.state, 0).overrides?.root;
    expect(root?.['base:hover']).toEqual({ background: { token: 'color.brand' } });
    expect(root?.['phone:active']).toEqual({ shadow: { token: 'shadow.sm' } });
    expect(root?.base).toBeUndefined();
  });

  it('nudges a part while its card is hovered, a shift its own press refuses (#349)', async () => {
    const { session, adapter, run } = await setup(
      [
        () => [
          call('g1', 'style_selected_element', {
            partId: 'heading',
            scope: 'base',
            state: 'active',
            styles: [{ property: 'translateY', value: '-4px' }]
          })
        ],
        () => [
          call('g2', 'style_selected_element', {
            partId: 'heading',
            scope: 'base',
            state: 'groupHover',
            styles: [{ property: 'translateY', value: '-4px' }]
          })
        ],
        () => finish()
      ],
      focused,
      'business',
      // The hero's design made a card: its root is an interaction group around the heading.
      (s) => {
        designOnHome(s, HERO_DESIGN, 0);
        const def = s.components[(pageAt(s, '/')!.nodes[pageAt(s, '/')!.rootIds[0]] as InstanceNode).definitionId];
        (def.tree!.nodes[def.tree!.rootIds[0]] as ElementNode).interactionGroup = true;
      }
    );
    await run('Lift it while its card is hovered', heroRef(session.state));
    const tool = adapter.requests[0].tools.find((t) => t.name === 'style_selected_element');
    expect((tool!.parameters as { properties: Record<string, { enum?: string[] }> }).properties.state?.enum).toEqual([
      'groupHover',
      'groupFocus',
      'hover',
      'focus',
      'active'
    ]);
    expect(tool?.description).toContain('state "groupHover" or "groupFocus" styles it while the nearest interaction group around it');
    const refused = JSON.stringify(lastResult(adapter.requests[1]));
    expect(refused).toContain('cannot change while pressed');
    expect(refused).toContain('A group state (its card hovered or focused) can change it.');
    expect(nodeAt(session.state, 0).overrides?.heading).toEqual({ 'base:groupHover': { translateY: '-4px' } });
  });

  it('offers the selected state only on a component whose buttons can be chosen', () => {
    const s = createStarterState('business', 'Test', false);
    const def = s.components[designOnHome(s, HERO_DESIGN, 0).definitionId];
    const offered = () => {
      const tool = selectionTools(s, { owner: { kind: 'page', id: s.site.homePageId }, nodeId: pageAt(s, '/')!.rootIds[0] })!.find(
        (t) => t.name === 'style_selected_element'
      );
      return (tool!.parameters as { properties: Record<string, { enum?: string[]; description?: string }> }).properties.state;
    };
    expect(offered().enum).toEqual(['hover', 'focus', 'active']);
    expect(offered().description).not.toContain('selected');
    // Its design declares UI state, which its buttons set: a chosen tab or an on toggle can be styled.
    def.state = { open: { type: 'boolean', label: 'Open', initial: false } };
    expect(offered().enum).toEqual(['hover', 'focus', 'active', 'selected']);
    expect(offered().description).toContain('selected (a chosen tab or an on toggle)');
  });

  it('lifts and animates the selection with the typed motion properties (#351)', async () => {
    const styles = [
      { property: 'translateY', value: '-4px' },
      { property: 'scale', value: 1.03 },
      { property: 'transition', value: 'transform' },
      { property: 'transitionDuration', value: 250 }
    ];
    const { session, adapter, run } = await setup(
      [
        // A small model asks for the motion properties first (#5306).
        () => [call('g1', 'request_tools', { groups: ['advanced_styles'] })],
        () => [call('m1', 'style_selected_element', { partId: 'root', scope: 'base', styles })],
        () => finish()
      ],
      focused
    );
    await run('Lift it a little', heroRef(session.state));
    expect(adapter.requests[0].tools.find((t) => t.name === 'style_selected_element')?.description).not.toContain(
      'translateX and translateY'
    );
    const tool = adapter.requests[1].tools.find((t) => t.name === 'style_selected_element');
    expect(tool?.description).toContain('translateX and translateY take a length such as "-4px"');
    const schema = JSON.stringify(tool?.parameters);
    for (const id of [
      'translateX',
      'translateY',
      'scale',
      'rotate',
      'transformOrigin',
      'transition',
      'transitionDuration',
      'transitionEasing'
    ])
      expect(schema, id).toContain(`"${id}"`);
    // A transition is taught as a list timed by itself; a preset with its Duration, as sent here, is still taken.
    expect(tool?.description).toContain('transition {"transitions":[{"property":"opacity","duration":"200ms"');
    expect(nodeAt(session.state, 0).overrides?.root?.base).toEqual({
      translateY: '-4px',
      scale: 1.03,
      transition: 'transform',
      transitionDuration: 250
    });
  });

  it('refuses a motion value out of range and changes nothing (#351)', async () => {
    const { session, adapter, run } = await setup(
      [
        () => [
          call('m2', 'style_selected_element', { partId: 'root', scope: 'base', styles: [{ property: 'transitionDuration', value: 9000 }] })
        ],
        () => finish()
      ],
      focused
    );
    await run('Make it slow', heroRef(session.state));
    expect(JSON.stringify(lastResult(adapter.requests[1]))).toContain('at most 3000');
    expect(nodeAt(session.state, 0).overrides?.root?.base?.transitionDuration).toBeUndefined();
  });

  it('sets a cropped image’s focal point for one screen size (#166)', async () => {
    const { session, adapter, run } = await setup(
      [
        () => [
          call('f1', 'style_selected_element', {
            partId: 'media',
            scope: 'phone',
            styles: [
              { property: 'aspectRatio', value: '16/9' },
              { property: 'objectPosition', value: '50% 20%' }
            ]
          })
        ],
        () => finish()
      ],
      focused
    );
    const hero = nodeAt(session.state, 0);
    await run('Keep her face in view on phones', { ...heroRef(session.state), instancePath: [hero.id], nodeId: 'media', partId: 'media' });
    expect(adapter.requests[0].tools.find((t) => t.name === 'style_selected_element')?.description).toContain('"X% Y%"');
    expect(nodeAt(session.state, 0).overrides?.media).toEqual({ phone: { aspectRatio: '16/9', objectPosition: '50% 20%' } });
  });

  it('styles only the selected card, leaving its siblings on the shared style, then resets it (#81)', async () => {
    let poetry = '';
    let styledAfterFirst: unknown;
    const { session, adapter, run } = await setup(
      [
        (req) => {
          const params = req.tools.find((t) => t.name === 'style_selected_element')!.parameters as {
            properties: Record<string, { description?: string }>;
          };
          expect(params.properties.itemId?.description).toContain(`"${poetry}"`);
          return [
            call('c1', 'style_selected_element', {
              itemId: poetry,
              scope: 'base',
              styles: [
                { property: 'background', value: '#dbeeff' },
                { property: 'radius', value: '0px' }
              ]
            })
          ];
        },
        () => {
          styledAfterFirst = structuredClone(nodeAt(session.state, 2).itemOverrides);
          return [call('c2', 'style_selected_element', { itemId: poetry, resetItem: true, scope: 'base', styles: [] })];
        },
        () => finish('Poetry evening is back to the shared style.')
      ],
      focused
    );
    const grid = nodeAt(session.state, 2);
    poetry = (grid.props.items as ListItem[])[1].id;
    const def = session.state.components[grid.definitionId];
    const page = pageAt(session.state, '/')!;
    const { result } = await run('Make only this card pale blue', {
      owner: { kind: 'page', id: page.id },
      instancePath: [grid.id],
      nodeId: def.parts.card.nodeId,
      partId: 'card',
      itemPath: [poetry]
    });
    // Styled, then reset: the run ends where it started, with no error.
    expect(result?.error).toBeUndefined();
    expect(styledAfterFirst).toEqual({ card: { list: 'items', items: { [poetry]: { base: { background: '#dbeeff', radius: '0px' } } } } });
    const after = nodeAt(session.state, 2);
    expect(after.overrides?.card).toBeUndefined();
    // The focused tool's reset returns the card to the shared style at every size.
    expect(after.itemOverrides).toBeUndefined();
    // The model is told, in the selection context, which item is selected and that it can be styled on its own.
    const context = (adapter.requests[0].items.at(-1) as { text: string }).text;
    const reach = context.slice(context.indexOf('"styleReach":'));
    expect(reach).toMatch(/^"styleReach":\s*\{\s*"list":\s*"items"/);
    expect(reach).toMatch(new RegExp(`"itemId":\\s*"${poetry}",\\s*"itemOwnStyles":\\s*null`));
  });

  it('applies and removes a hover preset by name on one card, in one step each (#3492)', async () => {
    let poetry = '';
    let applied: unknown;
    let mixed: unknown;
    const { session, adapter, run } = await setup(
      [
        (req) => {
          const tool = req.tools.find((t) => t.name === 'style_selected_element')!;
          expect(tool.description).toContain('"lift-card"');
          expect(JSON.stringify(tool.parameters)).toContain('"hoverPreset"');
          return [
            call('p1', 'style_selected_element', {
              itemId: poetry,
              scope: 'base',
              styles: [],
              hoverPreset: { preset: 'lift-card', on: true }
            })
          ];
        },
        () => {
          applied = structuredClone(nodeAt(session.state, 2).itemOverrides);
          return [
            call('p2', 'style_selected_element', {
              itemId: poetry,
              scope: 'base',
              state: 'hover',
              styles: [],
              hoverPreset: { preset: 'lift-card', on: false }
            })
          ];
        },
        () => {
          mixed = structuredClone(nodeAt(session.state, 2).itemOverrides);
          return [
            call('p3', 'style_selected_element', {
              itemId: poetry,
              scope: 'base',
              styles: [],
              hoverPreset: { preset: 'lift-card', on: false }
            })
          ];
        },
        () => finish('The card no longer lifts.')
      ],
      focused
    );
    const grid = nodeAt(session.state, 2);
    poetry = (grid.props.items as ListItem[])[1].id;
    const def = session.state.components[grid.definitionId];
    const page = pageAt(session.state, '/')!;
    const { result } = await run('Make this card lift on hover', {
      owner: { kind: 'page', id: page.id },
      instancePath: [grid.id],
      nodeId: def.parts.card.nodeId,
      partId: 'card',
      itemPath: [poetry]
    });
    expect(result?.error).toBeUndefined();
    expect(applied).toEqual({
      card: {
        list: 'items',
        items: {
          [poetry]: {
            base: { transition: { transitions: [{ property: 'common', duration: '200ms', easing: 'smooth' }] } },
            'base:hover': { translateY: '-4px', shadow: { token: 'shadow.md' } },
            'base:focus': { translateY: '-4px', shadow: { token: 'shadow.md' } }
          }
        }
      }
    });
    // A preset sent with a state is refused and changes nothing; sent alone, it is removed.
    expect(JSON.stringify(lastResult(adapter.requests[2]))).toContain('a hoverPreset is sent on its own');
    expect(mixed).toEqual(applied);
    expect(nodeAt(session.state, 2).itemOverrides).toBeUndefined();
    expect(nodeAt(session.state, 2).overrides?.card).toBeUndefined();
  });

  it('edits a plain text element through the same tool', async () => {
    const { session, run } = await setup(
      [() => [call('t1', 'update_selected_props', { props: { text: 'Hello there' } })], () => finish()],
      focused,
      'blank',
      (s) => inSection(s, { id: 'n_text', kind: 'text', tag: 'p', text: 'Opening soon' })
    );
    const home = pageAt(session.state, '/')!;
    const textId = 'n_text';
    await run('Change this', { owner: { kind: 'page', id: home.id }, instancePath: [], nodeId: textId });
    expect((pageAt(session.state, '/')!.nodes[textId] as { text: string }).text).toBe('Hello there');
  });

  it('links a selected button to a library document it finds, while the library has one (#1924)', async () => {
    const guide = {
      id: 'a_guide2026',
      name: 'Exhibitor guide',
      file: 'static/assets/exhibitor-guide-1a2b.pdf',
      mime: 'application/pdf',
      bytes: 1000,
      hash: 'g',
      kind: 'document' as const,
      originalName: 'Guide 2026.pdf',
      createdAt: '2026-01-01T00:00:00Z'
    };
    const button = (s: ProjectState) => {
      const home = s.pages[s.site.homePageId];
      home.nodes.n_btn = {
        id: 'n_btn',
        kind: 'link',
        link: { type: 'none', target: '' },
        label: 'Download the guide',
        appearance: 'primary'
      };
      home.rootIds.push('n_btn');
    };
    const { session, adapter, run } = await setup(
      [
        (req) => {
          expect(req.tools.map((t) => t.name)).toContain('search_assets');
          return [call('s1', 'search_assets', { query: 'guide 2026' })];
        },
        (req) => {
          const found = lastResult(req).assets;
          expect(found).toEqual([
            { kind: 'document', assetId: guide.id, name: 'Exhibitor guide', originalName: 'Guide 2026.pdf', format: 'PDF', uses: 0 }
          ]);
          return [call('p1', 'update_selected_props', { props: { link: `document:${found[0].assetId}` } })];
        },
        () => finish()
      ],
      focused,
      'blank',
      (s) => {
        button(s);
        s.assets.assets[guide.id] = guide;
      }
    );
    const { result } = await run('Link this button to the exhibitor guide PDF', {
      owner: { kind: 'page', id: session.state.site.homePageId },
      instancePath: [],
      nodeId: 'n_btn'
    });
    expect(result?.status).toBe('completed');
    expect((pageAt(session.state, '/')!.nodes.n_btn as { link: LinkValue }).link).toEqual({ type: 'document', target: guide.id });
    expect(adapter.requests[0].system).toContain('document:<assetId>');
    // With no document in the library, a button's selection stays as small as before: nothing to look up.
    const plain = await setup([() => finish()], focused, 'blank', button);
    await plain.run('Change this', { owner: { kind: 'page', id: plain.session.state.site.homePageId }, instancePath: [], nodeId: 'n_btn' });
    expect(plain.adapter.requests[0].tools.map((t) => t.name)).not.toContain('search_assets');
    // Nor does rich text, which links its words span by span, even with a document in the library.
    const text = await setup([() => finish()], focused, 'blank', (s) => {
      inSection(s, { id: 'n_text', kind: 'text', tag: 'div', rich: true, text: 'Opening soon' });
      s.assets.assets[guide.id] = guide;
    });
    await text.run('Change this', { owner: { kind: 'page', id: text.session.state.site.homePageId }, instancePath: [], nodeId: 'n_text' });
    expect(text.adapter.requests[0].tools.map((t) => t.name)).not.toContain('search_assets');
  });

  it('changes a selected heading’s level and a selected button’s style (#195)', async () => {
    const { session, adapter, run } = await setup(
      [
        (req) => {
          const props = (req.tools[0].parameters.properties as { props: { properties: Record<string, { enum?: string[] }> } }).props
            .properties;
          // Every plain text tag the engine takes (#189).
          expect(props.tag.enum).toEqual([
            'h1',
            'h2',
            'h3',
            'h4',
            'h5',
            'h6',
            'p',
            'span',
            'small',
            'strong',
            'blockquote',
            'div',
            'cite',
            'dt',
            'dd',
            'figcaption'
          ]);
          return [call('t1', 'update_selected_props', { props: { tag: 'h2' } })];
        },
        () => [call('t2', 'update_selected_props', { props: { tag: 'section' } })],
        () => finish(),
        (req) => {
          const props = (req.tools[0].parameters.properties as { props: { properties: Record<string, { enum?: string[] }> } }).props
            .properties;
          expect(props.appearance.enum).toEqual(['primary', 'secondary', 'text', 'light', 'link', 'plain']);
          return [call('b1', 'update_selected_props', { props: { appearance: 'secondary', label: 'Book now' } })];
        },
        () => finish()
      ],
      focused,
      'blank',
      (s) => {
        inSection(s, { id: 'n_title', kind: 'text', tag: 'h1', text: 'Welcome' });
        const home = s.pages[s.site.homePageId];
        home.nodes.n_btn = { id: 'n_btn', kind: 'link', link: { type: 'none', target: '' }, label: 'Button', appearance: 'primary' };
        home.rootIds.push('n_btn');
      }
    );
    const home = pageAt(session.state, '/')!;
    const headingId = Object.values(home.nodes).find((n) => n.kind === 'text' && n.tag === 'h1')!.id;
    await run('Make this a subheading', { owner: { kind: 'page', id: home.id }, instancePath: [], nodeId: headingId });
    expect((pageAt(session.state, '/')!.nodes[headingId] as { tag: string }).tag).toBe('h2');
    // A tag the element cannot take is refused by field, before anything is applied.
    expect(JSON.stringify(lastResult(adapter.requests[2]))).toContain('props.tag');
    await run('Make this a secondary button', { owner: { kind: 'page', id: home.id }, instancePath: [], nodeId: 'n_btn' });
    expect(pageAt(session.state, '/')!.nodes.n_btn).toMatchObject({ appearance: 'secondary', label: 'Book now' });
  });

  it('never offers a tag for rich text, or a tag or style a repeated item sets (#195)', () => {
    const state = createStarterState('blank', 'Test', false);
    const home = state.pages[state.site.homePageId];
    home.nodes.n_rich = { id: 'n_rich', kind: 'text', tag: 'div', text: '', rich: true };
    home.nodes.n_boundTag = { id: 'n_boundTag', kind: 'text', tag: { $item: 'level' }, text: 'x' };
    home.nodes.n_boundBtn = {
      id: 'n_boundBtn',
      kind: 'link',
      link: { type: 'none', target: '' },
      label: 'Go',
      appearance: { $item: 'style' }
    };
    const fieldsOf = (nodeId: string) =>
      Object.keys(
        (
          selectionTools(state, { owner: { kind: 'page', id: home.id }, nodeId })![0].parameters.properties as {
            props: { properties: object };
          }
        ).props.properties
      );
    expect(fieldsOf('n_rich')).toEqual(['text']);
    // Plain text's words can lead somewhere as a whole (a linked heading, #5040); rich text links them span by span.
    expect(fieldsOf('n_boundTag')).toEqual(['text', 'link']);
    expect(fieldsOf('n_boundBtn')).toEqual(['label', 'link']);
  });

  it('keeps each list’s own shape for a field name two lists share (#195)', async () => {
    const statsList = {
      type: 'list',
      label: 'Stats',
      itemLabel: 'Stat',
      fields: { title: { type: 'image', label: 'Value', default: { assetId: null, alt: '' } } },
      default: []
    } as unknown as PropSchema;
    type List = Extract<PropSchema, { type: 'list' }>;
    let gridDef = '';
    const { session, adapter, run } = await setup(
      [
        // A shape the list's own check would quietly turn into an empty image is refused by field, and nothing
        // is applied.
        () => [call('l0', 'edit_selected_list', { prop: 'stats', action: 'insert', fields: { title: 42 } })],
        () => [call('l1', 'edit_selected_list', { prop: 'stats', action: 'insert', fields: { title: { assetId: null, alt: 'Chart' } } })],
        () => [
          call('l2', 'edit_selected_list', {
            prop: 'items',
            action: 'insert',
            fields: { icon: 'leaf', title: 'Care', description: 'Weekly.' }
          })
        ],
        // An update is checked the same way: a list of choices would quietly clear a destination.
        () => [
          call('l3', 'edit_selected_list', { prop: 'links', action: 'update', itemId: 'it_go', fields: { title: [{ label: 'Email' }] } })
        ],
        () => finish()
      ],
      focused,
      'business',
      (s) => {
        const grid = s.pages[s.site.homePageId].nodes[s.pages[s.site.homePageId].rootIds[2]] as InstanceNode;
        gridDef = grid.definitionId;
        const props = s.components[gridDef].properties;
        props.stats = statsList;
        // The same shape under another label is one shape.
        const items = props.items as List;
        props.notes = { ...items, label: 'Notes', fields: { title: { ...items.fields.title, label: 'Note' } }, default: [] } as PropSchema;
        props.links = {
          type: 'list',
          label: 'Links',
          itemLabel: 'Link',
          fields: { title: { type: 'link', label: 'Destination', default: { type: 'none', target: '' } } },
          default: [{ id: 'it_go', title: { type: 'url', target: 'https://example.com' } }]
        } as unknown as PropSchema;
      }
    );
    const ref = { ...heroRef(session.state), nodeId: pageAt(session.state, '/')!.rootIds[2] };
    await run('Add a stat and a card', ref);
    const tool = adapter.requests[0].tools.find((t) => t.name === 'edit_selected_list')!;
    const title = ((tool.parameters.properties as Record<string, JsonSchemaLike>).fields.properties as Record<string, JsonSchemaLike>)
      .title;
    expect(title.anyOf?.map((b) => b.type)).toEqual(['string', 'object', 'string']);
    // One shape the lists describe differently keeps each list's description.
    expect(title.anyOf?.slice(0, 2).map((b) => b.description)).toEqual([
      'When prop is "items": Title. When prop is "notes": Note',
      'When prop is "stats": Value'
    ]);
    expect(title.anyOf?.[2].description).toMatch(/^When prop is "links": Destination/);
    const strict = toStrictSchema(tool.parameters);
    const strictTitle = ((strict.properties as Record<string, JsonSchemaLike>).fields.properties as Record<string, JsonSchemaLike>).title;
    expect(JSON.stringify(strictTitle)).toMatch(/"type":"string".*"type":"object"/);
    expect(findForbiddenShapes(strict)).toEqual([]);
    expect(JSON.stringify(strict)).not.toContain('$json');
    expect(lastResult(adapter.requests[1]).error.details.fields).toEqual([
      { field: 'fields.title', message: 'must be an image: an asset ID or { assetId, alt } for "stats"' }
    ]);
    const grid = nodeAt(session.state, 2).props;
    expect((grid.stats as Array<{ title: unknown }>).map((i) => i.title)).toEqual([{ assetId: null, alt: 'Chart' }]);
    expect((grid.items as Array<{ title: string }>).at(-1)?.title).toBe('Care');
    expect(lastResult(adapter.requests[4]).error.details.fields).toEqual([
      { field: 'fields.title', message: 'must be a link: a route, a URL or { type, target } for "links"' }
    ]);
    expect(grid.links).toBeUndefined();
  });

  it('switches to the site tools once the user allows a wider change', async () => {
    const { session, adapter, run, answers } = await setup(
      [
        (req) => {
          expect(req.tools.map((t) => t.name)).not.toContain('upsert_page_with_sections');
          return [call('w1', 'request_wider_scope', { question: 'This needs a new page. OK?' })];
        },
        (req) => {
          expect(req.tools.map((t) => t.name)).toContain('upsert_page_with_sections');
          return [call('w2', 'upsert_page_with_sections', services)];
        },
        () => finish()
      ],
      // Leave room for the full catalogue after widening. The compact selection budget is tested separately.
      { ...focused, contextWindowTokens: 12_000 }
    );
    answers.push('Yes, allow changes across the whole site');
    const { result } = await run('Add a services page for this', heroRef(session.state));
    expect(result?.error).toBeUndefined();
    expect(result?.status).toBe('completed');
    expect(pageAt(session.state, '/services/')).toBeDefined();
    expect(adapter.requests).toHaveLength(3);
  });

  it('sends a compact editor context for a selection', async () => {
    const { session, adapter, run } = await setup([() => finish('Nothing to do.')], focused);
    await run('Look at this', heroRef(session.state));
    const text = (adapter.requests[0].items.at(-1) as { text: string }).text;
    expect(text).toContain('"selection"');
    expect(text).not.toContain('"shell"');
    expect(text).not.toContain('Navigation');
    // Room is made for request_clarification's described choices (#2537): 63 tokens measured on this run; for
    // request_tools' menu (#2342), named alone on a small model's set: 93; and for the drawn underline among the
    // style properties (#3492): 2; for the site's motion style that the entrance field's "none" also turns off (#3499): 2;
    // for the selected hero's Heading entrance (#3503): 27; for parallax among them (#3494): 3; and for the motion style
    // the site takes from its theme, told with its source (#3510): 11; and for the domains a small model asks for itself
    // in that menu (#3863), Undo and Redo and find and replace: 6; and for filter, blend mode and outline among the
    // style properties, with the shape of a filter's layers (#4522): 240; for the four corner radii among them (#4521): 40;
    // and for a grid's named areas and an item's area (#4599): 44 measured, 50 allowed; and for cursor and pointer events
    // among the style properties (#4607): 12 measured, 15 allowed; and for OpenType features and variable axes among the
    // text properties (#4527): 12 allowed; and for the clip shape among the style properties, with one example of its
    // grammar (#4523): 15 over the limit before it measured, 20 allowed; and for the four offsets, float and clear in
    // place of one offset (#4869): 4 over the limit before it measured, 10 allowed; and for a grid's Row sizes and Extra column
    // widths (#4598): 3 over the limit before it measured (3618), 8 allowed; and for the text column properties with a
    // sentence of guidance (#4526): 71 measured, 75 allowed; and for background layers in place of the one picture, with
    // a picture's, a gradient's and a color's fields, and background clip among the style properties (#4602), its
    // descriptions trimmed: 7 over the limit, 15 allowed; and for the transform stack, its origins, perspective and
    // back face among the style properties, with the shape of a stack's layers (#4925): 154 over the limit before it measured (3867), 155 allowed;
    // and for Easing's own curves, cubic-bezier() (#4524): 4 over the limit before it measured (3872), 5 allowed;
    // and for text decoration, wrapping and truncation among the style properties, with the shape of a text shadow list (#4974): 180 over the limit before it measured (4052), 185 allowed;
    // and for a transition list in place of the preset words, with the shape of its layers (#4601, #5022): 4188 measured on the rebased tree, over the 4052 before it, 4193 allowed;
    // and for the two spring easings, spring-snappy and spring-bouncy (#5049): 4195 measured, 4200 allowed;
    // and for the Split hero's Proportions and its Copy and Image container parts on the site's grid (#4903): 4236 measured, 4245 allowed.
    expect(estimateRequestTokens(adapter.requests[0].system, adapter.requests[0].tools, adapter.requests[0].items)).toBeLessThan(
      3000 + 70 + 100 + 5 + 2 + 30 + 3 + 12 + 6 + 240 + 40 + 50 + 15 + 12 + 20 + 10 + 8 + 75 + 15 + 155 + 5 + 185 + 135 + 7 + 45
    );
  });
});

describe('context budget', () => {
  const big = (rev: number, id = 'pg_a') =>
    JSON.stringify({
      revision: rev,
      id,
      title: 'Home',
      owner: { kind: 'page', id },
      sections: [
        { id: 'n_1', componentId: 'hero.split', props: { heading: 'x'.repeat(4000) } },
        { id: 'n_2', componentId: 'cta.banner' }
      ]
    });
  const read = (
    callId: string,
    args: Record<string, unknown>,
    content: string,
    name = 'read_page',
    extra: object = {
      providerData: [
        { type: 'reasoning', encrypted_content: `sealed-${callId}` },
        { type: 'function_call', call_id: callId, name, arguments: JSON.stringify(args) }
      ]
    }
  ): CanonicalItem[] => [
    { kind: 'assistant', text: '', toolCalls: [{ id: callId, name, arguments: JSON.stringify(args) }], ...extra },
    { kind: 'tool_result', callId, name, content }
  ];
  const opts = (window: number) => ({
    system: 'sys',
    tools: [],
    capabilities: { contextWindowTokens: window, maxOutputTokens: 500 },
    isMutation: (n: string) => n === 'upsert_page_with_sections'
  });
  const results = (items: CanonicalItem[]) =>
    items.filter((i) => i.kind === 'tool_result') as Array<Extract<CanonicalItem, { kind: 'tool_result' }>>;
  /** A collapsed result as the line it shows, once it is checked to be a result like any other: ok, at a revision. */
  const shown = (content: string) => {
    let body: Record<string, unknown> | null = null;
    try {
      body = JSON.parse(content);
    } catch {
      return content;
    }
    if (typeof body?.superseded !== 'string') return content;
    expect(body).toEqual({ ok: true, revision: expect.any(Number), superseded: body.superseded });
    return `[Superseded ${body.superseded}]`;
  };

  it('collapses a superseded read to one line, keeping IDs and valid provider replay', () => {
    const items: CanonicalItem[] = [
      { kind: 'user', text: 'go' },
      ...read('a', { pageId: 'pg_a' }, big(1)),
      ...read('b', { pageId: 'pg_b' }, big(1, 'pg_b')),
      ...read('c', { pageId: 'pg_a' }, big(2)),
      ...read('d', { pageId: 'pg_b' }, big(2, 'pg_b'))
    ];
    const assistants = structuredClone(items.filter((i) => i.kind === 'assistant'));
    const r = applyContextBudget(items, opts(6000));
    expect(r.tombstoned).toBe(2);
    const [a, b, c, d] = results(items);
    expect(shown(a.content)).toMatch(/^\[Superseded read_page pg_a "Home" at rev 1\. Sections: n_1 hero\.split, n_2 cta\.banner\./);
    expect(JSON.parse(a.content)).toMatchObject({ ok: true, revision: 1 });
    expect(a.content).not.toContain('\n');
    expect(shown(b.content)).toContain('Superseded');
    expect(c.content).toBe(big(2));
    expect(d.content).toBe(big(2, 'pg_b'));
    // Every call keeps its result, and assistant turns (reasoning included) are untouched.
    expect(items.filter((i) => i.kind === 'assistant')).toEqual(assistants);
    expect(results(items).map((x) => x.callId)).toEqual(['a', 'b', 'c', 'd']);
  });

  it('keeps every part of a field read whole, and a read of one field after another (#132)', () => {
    const owner = { kind: 'page', id: 'pg_a' };
    const part = (offset: number, prop = 'body') =>
      JSON.stringify({
        revision: 1,
        owner,
        nodeId: 'n_1',
        prop,
        format: 'markdown',
        total: 24000,
        start: offset,
        end: offset + 8000,
        next: offset + 8000 < 24000 ? offset + 8000 : null,
        text: 'x'.repeat(8000)
      });
    const items: CanonicalItem[] = [
      { kind: 'user', text: 'go' },
      ...read('a', { owner, nodeId: 'n_1', prop: 'body' }, part(0), 'inspect_element'),
      ...read('b', { owner, nodeId: 'n_1', prop: 'body', offset: 8000 }, part(8000), 'inspect_element'),
      ...read('c', { owner, nodeId: 'n_1', prop: 'heading' }, part(0, 'heading'), 'inspect_element'),
      ...read('d', { owner, nodeId: 'n_1', prop: 'body', offset: 16000 }, part(16000), 'inspect_element'),
      ...read('e', { owner, nodeId: 'n_1', prop: 'items', itemId: 'i_a', field: 'text' }, part(0, 'items'), 'inspect_element'),
      ...read('f', { owner, nodeId: 'n_1', prop: 'items', itemId: 'i_b', field: 'text' }, part(0, 'items'), 'inspect_element'),
      ...read('g', { owner, nodeId: 'n_1', prop: 'items', itemId: 'i_b', field: 'note' }, part(0, 'items'), 'inspect_element')
    ];
    applyContextBudget(items, opts(9000));
    // No part stands in for another: each still holds its text.
    expect(results(items).map((r) => r.content.includes('x'.repeat(8000)))).toEqual([true, true, true, true, true, true, true]);
  });

  it('leaves everything alone while there is room', () => {
    const items: CanonicalItem[] = [
      ...read('a', { pageId: 'pg_a' }, big(1)),
      ...read('b', { pageId: 'pg_a' }, big(2)),
      ...read('c', { pageId: 'pg_c' }, big(2, 'pg_c'))
    ];
    const copy = structuredClone(items);
    expect(applyContextBudget(items, opts(400000)).tombstoned).toBe(0);
    expect(items).toEqual(copy);
  });

  it('never collapses the results the model has not acted on, or an error', () => {
    const failed: CanonicalItem[] = [
      { kind: 'assistant', text: '', toolCalls: [{ id: 'e', name: 'read_page', arguments: '{"pageId":"pg_a"}' }] },
      { kind: 'tool_result', callId: 'e', name: 'read_page', content: `{"error":"${'y'.repeat(4000)}"}`, isError: true }
    ];
    const items: CanonicalItem[] = [...failed, ...read('a', { pageId: 'pg_a' }, big(1)), ...read('b', { pageId: 'pg_a' }, big(2))];
    applyContextBudget(items, opts(2400));
    const [e, a, b] = results(items);
    expect(e.content).toContain('yyy');
    expect(a.content).toBe(big(1));
    expect(b.content).toBe(big(2));
  });

  it('under pressure also collapses reads made stale by a later change, and reports overflow when nothing is left', () => {
    const change: CanonicalItem[] = [
      { kind: 'assistant', text: '', toolCalls: [{ id: 'm', name: 'upsert_page_with_sections', arguments: '{}' }] },
      { kind: 'tool_result', callId: 'm', name: 'upsert_page_with_sections', content: '{"ok":true,"pageId":"pg_a"}' }
    ];
    const items: CanonicalItem[] = [
      ...read('a', { pageId: 'pg_a' }, big(1)),
      ...change,
      ...read('x', { pageId: 'pg_x' }, big(2, 'pg_x')),
      ...read('y', { pageId: 'pg_y' }, big(2, 'pg_y'))
    ];
    const r = applyContextBudget(items, opts(3400));
    expect(results(items)[0].content).toContain('Sections: n_1 hero.split');
    expect(r.tombstoned).toBe(1);
    expect(r.overflow).toBe(false);
    const tight = applyContextBudget(
      [...read('a', { pageId: 'pg_a' }, big(1)), ...read('b', { pageId: 'pg_b' }, big(1, 'pg_b'))],
      opts(1000)
    );
    expect(tight.overflow).toBe(true);
  });

  describe('code, element, layout and project reads (#195)', () => {
    const pad = 'q'.repeat(4000);
    const src = (def: string, start: number, end: number, hash: string, endLine = end) =>
      JSON.stringify({
        definitionId: def,
        editable: true,
        hash,
        totalLines: 900,
        startLine: start,
        endLine,
        source: Array.from({ length: end - start + 1 }, () => 'let x = 1;').join('\n') + pad
      });
    const element = (id: string, rev = 3) =>
      JSON.stringify({
        revision: rev,
        owner: { kind: 'page', id },
        node: { id: 'n_1', kind: 'instance', props: { body: pad } },
        displayName: 'Hero',
        parent: null
      });
    const layout = (pageId: string, viewport: string, rev?: number) =>
      JSON.stringify({
        ...(rev !== undefined ? { revision: rev } : {}),
        pageId,
        viewport,
        width: 390,
        report: { issues: [], headings: pad }
      });
    const project = (rev = 3) =>
      JSON.stringify({
        revision: rev,
        homePageId: 'pg_a',
        pages: [
          { id: 'pg_a', route: '/' },
          { id: 'pg_b', route: '/about/' }
        ],
        tokens: pad
      });
    const filler = (id: string) => read(id, {}, '{"errors":[]}', 'validate_project');
    const at = (items: CanonicalItem[], callId: string) => shown(results(items).find((r) => r.callId === callId)!.content);
    const optsWith = (window: number, extra: Partial<Parameters<typeof applyContextBudget>[1]> = {}) => ({
      ...opts(window),
      isMutation: (n: string) => n === 'apply_source_patch' || n === 'apply_operations',
      ...extra
    });

    it('treats a batched read_component as its own read: superseded by the same IDs, named in its tombstone', () => {
      const contracts = (ids: string[]) => JSON.stringify({ components: ids.map((componentId) => ({ componentId, pad: pad.repeat(3) })) });
      const items: CanonicalItem[] = [
        ...read('b1', { componentIds: ['hero.split', 'features.grid'] }, contracts(['hero.split', 'features.grid']), 'read_component'),
        ...read('one', { componentId: 'hero.split' }, JSON.stringify({ definitionId: 'hero.split', pad }), 'read_component'),
        ...read('b2', { componentIds: ['features.grid', 'hero.split'] }, contracts(['features.grid', 'hero.split']), 'read_component'),
        ...read('b3', { componentIds: ['cta.band'] }, contracts(['cta.band']), 'read_component'),
        ...filler('f1'),
        ...filler('f2')
      ];
      const kept = structuredClone(items);
      applyContextBudget(items, optsWith(26000));
      expect(at(items, 'b1')).toBe('[Superseded read_component componentIds hero.split, features.grid. Read them again if you need them.]');
      for (const id of ['one', 'b2', 'b3']) expect(at(items, id), id).toBe(at(kept, id));
    });

    it('keys a batch by the definitions it returned, never by IDs that only join alike', () => {
      const contracts = (defs: string[], componentId = 'x') =>
        JSON.stringify({ components: defs.map((definitionId) => ({ componentId, definitionId, pad: pad.repeat(3) })) });
      const items: CanonicalItem[] = [
        ...read('c1', { componentIds: ['a', 'b'] }, contracts(['a']), 'read_component'),
        ...read('c2', { componentIds: ['b', 'a'] }, contracts(['b']), 'read_component'),
        // The same catalogue IDs after a theme switch are other definitions.
        ...read('t1', { componentIds: ['hero', 'grid'] }, contracts(['f.hero', 'f.grid']), 'read_component'),
        ...read('t2', { componentIds: ['hero', 'grid'] }, contracts(['g.hero', 'g.grid']), 'read_component'),
        ...read('d1', { componentIds: ['a', 'b'] }, contracts(['a', 'b']), 'read_component'),
        ...read('d2', { componentIds: ['a,b'] }, contracts(['a,b']), 'read_component'),
        ...read('c3', { componentIds: ['a'] }, contracts(['a']), 'read_component'),
        ...read('p1', { componentIds: ['a'], packId: 'alt' }, contracts(['a']), 'read_component'),
        ...filler('f1'),
        ...filler('f2')
      ];
      const kept = structuredClone(items);
      applyContextBudget(items, optsWith(26000));
      // c3 returned what c1 did, so it alone replaces c1; the rest returned other definitions or came from another theme.
      expect(at(items, 'c1')).toContain('[Superseded read_component componentIds a, b.');
      for (const id of ['c2', 'c3', 't1', 't2', 'd1', 'd2', 'p1']) expect(at(items, id), id).toBe(at(kept, id));
    });

    it('collapses a read another read of the same thing replaced, and nothing it did not', () => {
      const items: CanonicalItem[] = [
        ...read('s1', { definitionId: 'def_a', startLine: 1, endLine: 80 }, src('def_a', 1, 80, 'sha_one'), 'read_source'),
        ...read('s2', { definitionId: 'def_a' }, src('def_a', 1, 400, 'sha_one'), 'read_source'),
        // Other lines of the same source are not a replacement.
        ...read('s3', { definitionId: 'def_a', startLine: 401 }, src('def_a', 401, 800, 'sha_one'), 'read_source'),
        // Fewer lines than an earlier read are not a replacement either.
        ...read('s4', { definitionId: 'def_a', startLine: 1, endLine: 80 }, src('def_a', 1, 80, 'sha_one'), 'read_source'),
        ...read('e1', { owner: { kind: 'page', id: 'pg_a' }, nodeId: 'n_1' }, element('pg_a'), 'inspect_element'),
        ...read('e2', { owner: { kind: 'page', id: 'pg_b' }, nodeId: 'n_1' }, element('pg_b'), 'inspect_element'),
        ...read('e3', { owner: { kind: 'page', id: 'pg_a' }, nodeId: 'n_1' }, element('pg_a'), 'inspect_element'),
        // A route and the page's ID are the same page; another viewport is another measurement.
        ...read('l1', { pageId: '/', viewport: 'phone' }, layout('pg_a', 'phone'), 'inspect_layout'),
        ...read('l2', { pageId: 'pg_a', viewport: 'desktop' }, layout('pg_a', 'desktop'), 'inspect_layout'),
        ...read('l3', { pageId: 'pg_a', viewport: 'phone' }, layout('pg_a', 'phone'), 'inspect_layout'),
        // A project read that includes everything an earlier one did replaces it, whatever order the sections came in.
        ...read('p1', { sections: ['tokens'] }, project(), 'read_project'),
        ...read('p2', { sections: ['catalogue'] }, project(), 'read_project'),
        ...read('p3', { sections: ['catalogue', 'tokens'] }, project(), 'read_project'),
        ...read('p4', {}, project(), 'read_project'),
        ...filler('f1'),
        ...filler('f2')
      ];
      const kept = structuredClone(items);
      const r = applyContextBudget(items, optsWith(26000));
      expect(r.tombstoned).toBe(5);
      expect(at(items, 's1')).toBe('[Superseded read_source def_a lines 1–80 of 900. Read it again for the current source and hash.]');
      expect(at(items, 's1')).not.toContain('sha_one');
      expect(at(items, 'e1')).toBe('[Superseded inspect_element n_1 on page pg_a at rev 3. Inspect it again before relying on it.]');
      expect(at(items, 'l1')).toBe('[Superseded inspect_layout pg_a phone. Measure it again if you need it.]');
      expect(at(items, 'p1')).toBe(
        '[Superseded read_project at rev 3 (tokens). Pages: pg_a /, pg_b /about/. Read it again if you need it.]'
      );
      expect(at(items, 'p2')).toContain('[Superseded read_project at rev 3 (catalogue).');
      for (const id of ['s2', 's3', 's4', 'e2', 'e3', 'l2', 'l3', 'p3', 'p4']) expect(at(items, id), id).toBe(at(kept, id));
    });

    it('keeps separate catalogue offsets distinct and can release only an older page as a last resort', () => {
      const part = (offset: number) =>
        JSON.stringify({
          ok: true,
          revision: 3,
          catalogue: [{ componentId: 'part.' + offset, name: pad }],
          offset,
          total: 2,
          ...(!offset ? { nextOffset: 1 } : {})
        });
      const items: CanonicalItem[] = [
        ...read('c1', { sections: ['catalogue'] }, part(0), 'read_project'),
        ...read('c2', { sections: ['catalogue'], offset: 1 }, part(1), 'read_project'),
        ...filler('f1'),
        ...filler('f2')
      ];
      const before = structuredClone(items);
      expect(applyContextBudget(items, optsWith(5000, { evictParts: false })).tombstoned).toBe(0);
      expect(collapseOldestPart(items)).toBe(true);
      expect(at(items, 'c1')).toContain('offset 0');
      expect(at(items, 'c2')).toBe(at(before, 'c2'));
    });
    it('releases old uninstalled catalogue examples on device but keeps placed and project references', () => {
      const design = (id: string, extra: object = {}, placement?: string) =>
        read(
          id,
          { componentId: id, structure: true, ...(placement ? { placement } : {}) },
          JSON.stringify({
            ok: true,
            revision: 11,
            owner: 'theme',
            catalogueOnly: true,
            componentId: id,
            structure: { markup: pad, ...(placement ? { placement: { nodeId: placement } } : {}) },
            ...extra
          }),
          'read_component'
        );
      const items: CanonicalItem[] = [
        ...design('custom', { owner: 'project', catalogueOnly: false }),
        ...design('placed', {}, 'n_hero'),
        ...design('installed', { catalogueOnly: false }),
        ...design('files', { referenceFiles: ['siteorigin/tokens.json'] }),
        ...design('example'),
        ...design('current'),
        ...filler('last')
      ];
      const before = structuredClone(items);
      expect(collapseOldestPart(items)).toBe(false);
      expect(collapseOldestPart(items, 11, true)).toBe(true);
      expect(at(items, 'example')).toContain('read_component componentId example with structure');
      expect(collapseOldestPart(items, 11, true)).toBe(false);
      for (const id of ['custom', 'placed', 'installed', 'files', 'current']) expect(at(items, id)).toBe(at(before, id));
      expect(applyContextBudget(before, optsWith(3000, { device: true })).tombstoned).toBe(1);
      expect(before).toEqual(items);
    });

    it('makes room for a local edit by releasing older standalone lookups only when the next step cannot fit', () => {
      const part = (id: string, sections: string[], data: object) =>
        read(
          id,
          { sections, ...('offset' in data ? { offset: data.offset } : {}) },
          JSON.stringify({ ok: true, revision: 8, ...data }),
          'read_project'
        );
      const items: CanonicalItem[] = [
        ...part('p1', ['components', 'tokens'], { pages: [{ id: 'pg_1' }], installedComponents: [pad], tokens: [pad] }),
        ...part('i1', ['components'], { installedComponents: [pad] }),
        ...part('t1', ['tokens'], { offset: 11, tokens: [pad] }),
        ...part('t2', ['tokens'], { offset: 33, tokens: [pad] }),
        ...filler('last')
      ];
      const before = structuredClone(items);
      expect(applyContextBudget(items, optsWith(5000)).tombstoned).toBe(0);
      expect(applyContextBudget(items, optsWith(5000, { device: true, evictParts: false })).tombstoned).toBe(0);
      expect(applyContextBudget(items, optsWith(65000, { device: true })).tombstoned).toBe(0);
      expect(collapseOldestPart(items)).toBe(false);
      const retry = structuredClone(before);
      expect(collapseOldestPart(retry, 8, true)).toBe(true);
      expect(at(retry, 'i1')).toContain('components');
      expect(collapseOldestPart(retry, 8, true)).toBe(true);
      expect(at(retry, 't1')).toContain('offset 11');
      expect(collapseOldestPart(retry, 8, true)).toBe(false);
      expect(applyContextBudget(items, optsWith(1500, { device: true })).tombstoned).toBe(2);
      expect(items).toEqual(retry);
      for (const id of ['p1', 't2']) expect(at(items, id)).toBe(at(before, id));
    });

    it('preserves the initial project review and recent warnings when releasing an older warning page', () => {
      const content = JSON.stringify({
        ok: true,
        profile: 'project',
        revision: 2,
        warnings: [{ code: 'SAMPLE_CONTACT', message: pad }],
        errors: [],
        launchReview: 'Check the warnings.'
      });
      const part = (id: string, offset: number) => read(id, { profile: 'project', list: 'warnings', offset }, content, 'validate_project');
      const items: CanonicalItem[] = [
        ...read('audit', { profile: 'project' }, content, 'validate_project'),
        ...part('w1', 10),
        ...part('w2', 30),
        ...part('w3', 50)
      ];
      const before = structuredClone(items);
      expect(collapseOldestPart(items)).toBe(true);
      expect(at(items, 'w1')).toContain('warnings at offset 10');
      for (const id of ['audit', 'w2', 'w3']) expect(at(items, id)).toBe(at(before, id));
      expect(collapseOldestPart(items)).toBe(false);
    });
    it('keeps the project summary across dedicated catalogue reads and only replaces an earlier catalogue', () => {
      const catalogue = JSON.stringify({ revision: 3, catalogue: [{ componentId: 'hero.split', name: pad }] });
      const items: CanonicalItem[] = [
        ...read('p1', {}, project(), 'read_project'),
        ...read('c1', { sections: ['catalogue'] }, catalogue, 'read_project'),
        ...read('c2', { sections: ['catalogue'] }, catalogue, 'read_project'),
        ...filler('f1'),
        ...filler('f2')
      ];
      const kept = structuredClone(items);
      const r = applyContextBudget(items, optsWith(5000));
      expect(at(items, 'p1')).toBe(at(kept, 'p1'));
      expect(at(items, 'c1')).toContain('[Superseded read_project at rev 3 (catalogue).');
      expect(at(items, 'c2')).toBe(at(kept, 'c2'));
      expect(r.tombstoned).toBe(1);
    });

    it('never lets a read of the site’s code, which holds that alone, stand in for the project summary (#1485)', () => {
      const code = JSON.stringify({ revision: 3, siteCode: { headCode: '', globalCss: pad } });
      const items: CanonicalItem[] = [
        ...read('p1', {}, project(), 'read_project'),
        ...read('c1', { sections: ['siteCode'] }, code, 'read_project'),
        ...read('c2', { sections: ['siteCode'] }, code, 'read_project'),
        ...filler('f1'),
        ...filler('f2')
      ];
      const kept = structuredClone(items);
      applyContextBudget(items, optsWith(5000));
      expect(at(items, 'p1')).toBe(at(kept, 'p1'));
      // A later read of the code replaces an earlier one.
      expect(at(items, 'c1')).toContain('[Superseded read_project');
      expect(at(items, 'c2')).toBe(at(kept, 'c2'));
    });

    it('keeps a read of one language’s visitor wording apart from other languages’ and from the summary', () => {
      const wording = (language: string) =>
        JSON.stringify({ revision: 3, visitorText: { languages: [{ language, custom: {}, defaults: { menu: pad } }] } });
      const items: CanonicalItem[] = [
        ...read('p1', {}, project(), 'read_project'),
        ...read('v1', { sections: ['visitorText'], language: 'fr' }, wording('fr'), 'read_project'),
        ...read('v2', { sections: ['visitorText'], language: 'ja' }, wording('ja'), 'read_project'),
        ...read('v3', { sections: ['visitorText'], language: 'FR' }, wording('fr'), 'read_project'),
        ...filler('f1'),
        ...filler('f2')
      ];
      const kept = structuredClone(items);
      applyContextBudget(items, optsWith(5000));
      expect(at(items, 'p1')).toBe(at(kept, 'p1'));
      expect(at(items, 'v2')).toBe(at(kept, 'v2'));
      expect(at(items, 'v3')).toBe(at(kept, 'v3'));
      expect(at(items, 'v1')).toContain('[Superseded read_project');
    });

    it('never lets a visitor-wording read that names what it left out replace one that has everything, nor one of other pieces', () => {
      const whole = JSON.stringify({ revision: 3, visitorText: { languages: [{ language: 'en', custom: {}, defaults: { menu: pad } }] } });
      const cut = JSON.stringify({
        revision: 3,
        visitorText: { languages: [{ language: 'en', custom: {}, defaults: { menu: pad } }], notShown: ['fr'] }
      });
      const moreKeys = JSON.stringify({
        revision: 3,
        visitorText: { languages: [{ language: 'ja', custom: {}, defaults: { menu: pad }, moreKeys: ['home'] }] }
      });
      const items: CanonicalItem[] = [
        ...read('w1', { sections: ['visitorText'] }, whole, 'read_project'),
        ...read('w2', { sections: ['visitorText'] }, cut, 'read_project'),
        ...read('k1', { sections: ['visitorText'], keys: ['menu'] }, whole, 'read_project'),
        ...read('k2', { sections: ['visitorText'], keys: ['home'] }, whole, 'read_project'),
        ...read('k3', { sections: ['visitorText'], keys: ['menu', 'menu'] }, whole, 'read_project'),
        ...read('m1', { sections: ['visitorText'], language: 'ja' }, whole, 'read_project'),
        ...read('m2', { sections: ['visitorText'], language: 'ja' }, moreKeys, 'read_project'),
        ...filler('f1'),
        ...filler('f2')
      ];
      const kept = structuredClone(items);
      applyContextBudget(items, optsWith(5000));
      // k1 and k3 ask for the same pieces, so the later replaces the earlier; nothing else is replaced.
      for (const id of ['w1', 'w2', 'k2', 'k3', 'm1', 'm2']) expect(at(items, id), id).toBe(at(kept, id));
      expect(at(items, 'k1')).toContain('[Superseded read_project');
    });

    it('never lets a read cut short by the size limit replace a complete one', () => {
      // A cut result keeps its ok and revision as fields of their own.
      const cut = (s: string) =>
        JSON.stringify({
          ok: true,
          revision: (JSON.parse(s) as { revision?: number }).revision,
          truncated: true,
          note: 'Result was long',
          partial: s.slice(0, 3000)
        });
      const items: CanonicalItem[] = [
        ...read('a', { pageId: 'pg_a' }, big(1)),
        ...read('b', { pageId: 'pg_a' }, cut(big(2))),
        ...read('s1', { definitionId: 'def_a', startLine: 1, endLine: 400 }, cut(src('def_a', 1, 400, 'sha_one')), 'read_source'),
        ...read('s2', { definitionId: 'def_a' }, src('def_a', 1, 400, 'sha_one'), 'read_source'),
        // A cut read does not show every line it asked for, so it replaces nothing, even another cut read.
        ...read('s3', { definitionId: 'def_b', startLine: 200, endLine: 400 }, cut(src('def_b', 200, 400, 'sha_b')), 'read_source'),
        ...read('s4', { definitionId: 'def_b', startLine: 1, endLine: 400 }, cut(src('def_b', 1, 400, 'sha_b')), 'read_source'),
        // An end before the start returns all but the last line: what came back is what counts.
        ...read('s5', { definitionId: 'def_c', endLine: -1 }, src('def_c', 1, 899, 'sha_c', -1), 'read_source'),
        ...read('s6', { definitionId: 'def_c', endLine: 80 }, src('def_c', 1, 80, 'sha_c'), 'read_source'),
        // An empty answer shows no line at all.
        ...read('s7', { definitionId: 'def_e', startLine: 80, endLine: 80 }, src('def_e', 80, 80, 'sha_e'), 'read_source'),
        ...read(
          's8',
          { definitionId: 'def_e', startLine: 80, endLine: 79 },
          JSON.stringify({ definitionId: 'def_e', editable: true, hash: 'sha_e', totalLines: 900, startLine: 80, endLine: 79, source: '' }),
          'read_source'
        ),
        // A cut read that asked for all but the last line may show more than a later read of the first lines.
        ...read('s9', { definitionId: 'def_f', endLine: -1 }, cut(src('def_f', 1, 899, 'sha_f', -1)), 'read_source'),
        ...read('s10', { definitionId: 'def_f', endLine: 80 }, src('def_f', 1, 80, 'sha_f'), 'read_source'),
        ...filler('f1'),
        ...filler('f2')
      ];
      const kept = structuredClone(items);
      applyContextBudget(items, optsWith(16000));
      expect(at(items, 'a')).toBe(big(1));
      // A complete read of the lines the cut one asked for replaces it.
      expect(at(items, 's1')).toBe('[Superseded read_source def_a. Read it again for the current source and hash.]');
      for (const id of ['s3', 's5', 's7', 's9']) expect(at(items, id), id).toBe(at(kept, id));
    });

    it('under pressure collapses what a later change made stale, then sources once anything has changed', () => {
      const patch: CanonicalItem[] = [
        {
          kind: 'assistant',
          text: '',
          toolCalls: [
            {
              id: 'm',
              name: 'apply_source_patch',
              arguments: JSON.stringify({ definitionId: 'def_a', expectedHash: 'sha_one', edits: [] })
            }
          ]
        },
        { kind: 'tool_result', callId: 'm', name: 'apply_source_patch', content: '{"ok":true,"revision":4,"hash":"sha_two"}' }
      ];
      const failed: CanonicalItem[] = [
        {
          kind: 'assistant',
          text: '',
          toolCalls: [
            { id: 'x', name: 'apply_source_patch', arguments: JSON.stringify({ definitionId: 'def_c', expectedHash: 'h', edits: [] }) }
          ]
        },
        { kind: 'tool_result', callId: 'x', name: 'apply_source_patch', content: '{"error":"STALE_REVISION"}', isError: true }
      ];
      const history = (): CanonicalItem[] => [
        ...read('c1', { definitionId: 'def_c' }, src('def_c', 1, 400, 'sha_c'), 'read_source'),
        ...failed,
        ...read('s1', { definitionId: 'def_a' }, src('def_a', 1, 400, 'sha_one'), 'read_source'),
        ...read('e1', { owner: { kind: 'page', id: 'pg_a' }, nodeId: 'n_1' }, element('pg_a'), 'inspect_element'),
        ...read('l1', { pageId: 'pg_b', viewport: 'phone' }, layout('pg_b', 'phone'), 'inspect_layout'),
        ...read('p1', {}, project(), 'read_project'),
        ...read('s2', { definitionId: 'def_b' }, src('def_b', 1, 400, 'sha_b'), 'read_source'),
        ...patch,
        ...filler('f1'),
        ...filler('f2')
      ];
      // Enough room once the stale reads are gone: the sources nothing changed are kept.
      const roomy = history();
      applyContextBudget(roomy, optsWith(7400));
      for (const id of ['s1', 'e1', 'l1', 'p1']) expect(at(roomy, id), id).toMatch(/^\[Superseded /);
      for (const id of ['c1', 's2']) expect(at(roomy, id), id).not.toContain('Superseded');
      // Tighter still, a source is given up after a change that need not have named it (a theme switch removes
      // components without naming them), but a failed patch changed nothing.
      const tight = history();
      applyContextBudget(tight, optsWith(3000));
      for (const id of ['c1', 's2']) expect(at(tight, id), id).toMatch(/^\[Superseded read_source/);
      // With no change at all, nothing is stale.
      const quiet = history().filter(
        (i) => !('callId' in i && i.callId === 'm') && !(i.kind === 'assistant' && i.toolCalls[0]?.id === 'm')
      );
      applyContextBudget(quiet, optsWith(3000));
      for (const id of ['c1', 's1', 'e1', 'l1', 'p1', 's2']) expect(at(quiet, id), id).not.toContain('Superseded');
    });

    it('under pressure collapses a source a later read shows has changed, with no change in between', () => {
      const items: CanonicalItem[] = [
        ...read('d1', { definitionId: 'def_d' }, src('def_d', 1, 400, 'sha_d1'), 'read_source'),
        ...read('d2', { definitionId: 'def_d', startLine: 401 }, src('def_d', 401, 800, 'sha_d2'), 'read_source'),
        ...filler('f1'),
        ...filler('f2')
      ];
      applyContextBudget(items, optsWith(2000));
      expect(at(items, 'd1')).toMatch(/^\[Superseded read_source def_d lines 1–400 of 900\./);
      expect(at(items, 'd2')).toBe(src('def_d', 401, 800, 'sha_d2'));
    });

    it('goes by the revision a read was made at: a change that was not a tool’s result counts, a change that changed nothing does not', () => {
      const noop: CanonicalItem[] = [
        { kind: 'assistant', text: '', toolCalls: [{ id: 'm', name: 'apply_operations', arguments: '{"operations":[]}' }] },
        { kind: 'tool_result', callId: 'm', name: 'apply_operations', content: '{"ok":true,"revision":3}' }
      ];
      // A cut result keeps its ok and revision as fields of their own.
      const cut = (s: string) =>
        JSON.stringify({
          ok: true,
          revision: (JSON.parse(s) as { revision?: number }).revision,
          truncated: true,
          note: 'Result was long',
          partial: s.slice(0, 3000)
        });
      const items = (): CanonicalItem[] => [
        ...read('p1', {}, cut(project(3)), 'read_project'),
        ...read('e1', { owner: { kind: 'page', id: 'pg_a' }, nodeId: 'n_1' }, element('pg_a', 3), 'inspect_element'),
        ...read('l1', { pageId: 'pg_a', viewport: 'phone' }, layout('pg_a', 'phone', 3), 'inspect_layout'),
        ...noop,
        ...filler('f1'),
        ...filler('f2')
      ];
      const current = items();
      applyContextBudget(current, optsWith(2000, { revision: 3 }));
      for (const id of ['p1', 'e1', 'l1']) expect(at(current, id), id).not.toContain('Superseded');
      // Links connected when a page was created move the revision without a tool result.
      const moved = items();
      applyContextBudget(moved, optsWith(2000, { revision: 4 }));
      expect(at(moved, 'p1')).toMatch(/^\[Superseded read_project at rev 3\. /);
      expect(at(moved, 'e1')).toMatch(/^\[Superseded inspect_element n_1/);
      expect(at(moved, 'l1')).toBe('[Superseded inspect_layout pg_a phone. Measure it again if you need it.]');
    });

    it('keeps every collapsed read to one line', () => {
      const titled = JSON.stringify({
        revision: 1,
        id: 'pg_a',
        title: 'About\nUs\u2028Team',
        owner: { kind: 'page', id: 'pg_a' },
        sections: [{ id: 'n_1', componentId: 'hero.split', props: { heading: pad } }]
      });
      const items: CanonicalItem[] = [
        ...read('a', { pageId: 'pg_a' }, titled),
        ...read('b', { pageId: 'pg_a' }, titled),
        ...filler('f1'),
        ...filler('f2')
      ];
      applyContextBudget(items, optsWith(2000));
      expect(at(items, 'a')).toMatch(/^\[Superseded read_page pg_a "About Us Team"/);
    });

    it('collapses a component check another check of the same sample replaced, and one the project moved past (#362)', () => {
      const check = (id: string, rev: number, extra: object = {}) =>
        JSON.stringify({
          revision: rev,
          definitionId: id,
          cases: ['defaults', 'tone=inverse'],
          summary: 'Card: 1 problem found.',
          findings: [{ kind: 'low-contrast', message: pad }],
          ...extra
        });
      const placement = { owner: { kind: 'page', id: 'pg_a' }, nodeId: 'n_1' };
      const items: CanonicalItem[] = [
        // A theme component by its catalogue ID is the same component as by its definition ID.
        ...read('c1', { componentId: 'features.grid' }, check('def_grid', 3), 'inspect_component'),
        ...read('c2', { definitionId: 'def_grid' }, check('def_grid', 3), 'inspect_component'),
        // A placement's content, and the next window of cases, are other measurements.
        ...read('c3', placement, check('def_grid', 3, { placement }), 'inspect_component'),
        ...read('c4', { definitionId: 'def_grid', offset: 8 }, check('def_grid', 3, { offset: 8 }), 'inspect_component'),
        ...read('c5', { definitionId: 'def_card' }, check('def_card', 3), 'inspect_component'),
        ...filler('f1'),
        ...filler('f2')
      ];
      const kept = structuredClone(items);
      const r = applyContextBudget(items, optsWith(10000, { revision: 3 }));
      expect(r.tombstoned).toBe(1);
      expect(at(items, 'c1')).toBe('[Superseded inspect_component def_grid at rev 3. Inspect it again if you need it.]');
      // A later check that measured less (its time ran out) never stands in for one that measured everything.
      const retry: CanonicalItem[] = [
        ...read('k1', { definitionId: 'def_grid' }, check('def_grid', 3), 'inspect_component'),
        ...read('k2', { definitionId: 'def_grid' }, check('def_grid', 3, { incomplete: true }), 'inspect_component'),
        ...filler('f1'),
        ...filler('f2')
      ];
      const retried = structuredClone(retry);
      applyContextBudget(retry, optsWith(4000, { revision: 3 }));
      expect(at(retry, 'k1')).toBe(at(retried, 'k1'));
      for (const id of ['c2', 'c3', 'c4', 'c5']) expect(at(items, id), id).toBe(at(kept, id));
      // Once the project moved on, every check made before is out of date.
      const moved = structuredClone(kept);
      applyContextBudget(moved, optsWith(2000, { revision: 4 }));
      expect(at(moved, 'c3')).toBe(
        '[Superseded inspect_component def_grid placed at page:pg_a:n_1 at rev 3. Inspect it again if you need it.]'
      );
      expect(at(moved, 'c4')).toBe('[Superseded inspect_component def_grid from offset 8 at rev 3. Inspect it again if you need it.]');
      expect(at(moved, 'c5')).toMatch(/^\[Superseded inspect_component def_card at rev 3\./);
    });

    it('collapses an SEO audit another audit of the same scope replaced, and one the project moved past, keeping its counts (#593)', () => {
      const audit = (rev: number, scope: object, total: number, counts: object, links: object) =>
        JSON.stringify({
          revision: rev,
          scope,
          total,
          counts,
          byPillar: {},
          findings: [{ code: 'SEO_TITLE_LENGTH', message: pad }],
          links
        });
      const site = (rev: number) => audit(rev, {}, 5, { error: 0, warning: 3, info: 2 }, { pages: 4, orphans: 1, rows: [] });
      const services = (rev: number) =>
        audit(
          rev,
          { pageId: 'pg_s' },
          1,
          { error: 0, warning: 1, info: 0 },
          { pageId: 'pg_s', incoming: 0, outgoing: 0, orphan: true, from: [] }
        );
      const items = (): CanonicalItem[] => [
        ...read('a1', {}, site(3), 'audit_seo'),
        // One page by its route, then by its ID: the same page.
        ...read('a2', { pageId: '/services/' }, services(3), 'audit_seo'),
        ...read('a3', { pageId: 'pg_s' }, services(3), 'audit_seo'),
        // One pillar, and a later part, each show what the whole first part did not.
        ...read(
          'a4',
          { pillar: 'content' },
          audit(3, { pillar: 'content' }, 2, { error: 0, warning: 1, info: 1 }, { pages: 4, orphans: 1, rows: [] }),
          'audit_seo'
        ),
        ...read('a5', { offset: 40 }, site(3), 'audit_seo'),
        ...read('a6', {}, site(3), 'audit_seo'),
        ...read('a7', { linkOffset: 100 }, site(3), 'audit_seo'),
        ...filler('f1'),
        ...filler('f2')
      ];
      const current = items();
      const kept = structuredClone(current);
      const r = applyContextBudget(current, optsWith(10000, { revision: 3 }));
      expect(r.tombstoned).toBe(2);
      expect(at(current, 'a1')).toBe(
        '[Superseded audit_seo site at rev 3. 5 findings (0 errors, 3 warnings, 2 info), 1 orphan page. Audit again for details.]'
      );
      expect(at(current, 'a2')).toBe(
        '[Superseded audit_seo pg_s at rev 3. 1 finding (0 errors, 1 warning, 0 info), 1 orphan page. Audit again for details.]'
      );
      for (const id of ['a3', 'a4', 'a5', 'a6', 'a7']) expect(at(current, id), id).toBe(at(kept, id));
      // Once the project moved on, every audit made before says what is no longer certain.
      const moved = items();
      applyContextBudget(moved, optsWith(2000, { revision: 4 }));
      expect(at(moved, 'a4')).toBe(
        '[Superseded audit_seo site content at rev 3. 2 findings (0 errors, 1 warning, 1 info), 1 orphan page. Audit again for details.]'
      );
      expect(at(moved, 'a5')).toBe(
        '[Superseded audit_seo site from offset 40 at rev 3. 5 findings (0 errors, 3 warnings, 2 info), 1 orphan page. Audit again for details.]'
      );
      expect(at(moved, 'a6')).toMatch(/^\[Superseded audit_seo site at rev 3\./);
      expect(at(moved, 'a7')).toBe(
        '[Superseded audit_seo site from linkOffset 100 at rev 3. 5 findings (0 errors, 3 warnings, 2 info), 1 orphan page. Audit again for details.]'
      );
      // At the same revision, a tight window keeps audits nothing replaced: what they say is still true.
      const still = items();
      applyContextBudget(still, optsWith(2000, { revision: 3 }));
      for (const id of ['a3', 'a4', 'a5', 'a6', 'a7']) expect(at(still, id), id).toBe(at(kept, id));
      // A refused audit is no read.
      const refused: CanonicalItem[] = [
        ...read('e1', { pageId: '/nowhere/' }, JSON.stringify({ error: { code: 'INVALID_ARGUMENT', message: pad } }), 'audit_seo'),
        ...read('e2', { pageId: '/nowhere/' }, JSON.stringify({ error: { code: 'INVALID_ARGUMENT', message: pad } }), 'audit_seo'),
        ...filler('f1'),
        ...filler('f2')
      ];
      (refused[1] as Extract<CanonicalItem, { kind: 'tool_result' }>).isError = true;
      (refused[3] as Extract<CanonicalItem, { kind: 'tool_result' }>).isError = true;
      applyContextBudget(refused, optsWith(2000, { revision: 4 }));
      expect(at(refused, 'e1')).not.toContain('Superseded');
    });

    it('never lets a check of chosen elements replace a check of the whole page, and lets a whole-page check replace it', () => {
      const hero = { owner: { kind: 'page', id: 'pg_a' }, nodeId: 'n_hero' };
      const card = { owner: { kind: 'page', id: 'pg_a' }, nodeId: 'n_grid', partId: 'card', itemId: 'i1' };
      const narrowed: CanonicalItem[] = [
        ...read('w1', { pageId: 'pg_a', viewport: 'phone' }, layout('pg_a', 'phone'), 'inspect_layout'),
        ...read('n1', { pageId: 'pg_a', viewport: 'phone', refs: [hero, card] }, layout('pg_a', 'phone'), 'inspect_layout'),
        // The same elements in another order (and named twice) are the same check.
        ...read('n2', { pageId: '/', viewport: 'phone', refs: [card, hero, hero] }, layout('pg_a', 'phone'), 'inspect_layout'),
        // Other elements are another check, another card of the same list among them.
        ...read('n3', { pageId: 'pg_a', viewport: 'phone', refs: [hero] }, layout('pg_a', 'phone'), 'inspect_layout'),
        ...read('n4', { pageId: 'pg_a', viewport: 'phone', refs: [{ ...card, itemId: 'i2' }] }, layout('pg_a', 'phone'), 'inspect_layout'),
        ...read('n5', { pageId: 'pg_a', viewport: 'phone', refs: [{ ...card, itemId: 'i3' }] }, layout('pg_a', 'phone'), 'inspect_layout'),
        ...filler('f1'),
        ...filler('f2')
      ];
      const kept = structuredClone(narrowed);
      applyContextBudget(narrowed, optsWith(8000));
      expect(at(narrowed, 'n1')).toBe('[Superseded inspect_layout pg_a phone, 2 elements only. Measure it again if you need it.]');
      for (const id of ['w1', 'n2', 'n3', 'n4']) expect(at(narrowed, id), id).toBe(at(kept, id));
      // Elements named in a JSON string are still chosen elements, never the whole page (#2045).
      const encoded: CanonicalItem[] = [
        ...read('w1', { pageId: 'pg_a', viewport: 'phone' }, layout('pg_a', 'phone'), 'inspect_layout'),
        ...read('s1', { pageId: 'pg_a', viewport: 'phone', refs: JSON.stringify([hero]) }, layout('pg_a', 'phone'), 'inspect_layout'),
        ...filler('f1'),
        ...filler('f2')
      ];
      const whole1 = at(encoded, 'w1');
      applyContextBudget(encoded, { ...optsWith(2000), argumentsOf: decodedArguments });
      expect(at(encoded, 'w1')).toBe(whole1);
      // A whole-page check replaces every earlier check of that page at that width, narrowed or not.
      const whole: CanonicalItem[] = [
        ...read('w1', { pageId: 'pg_a', viewport: 'phone' }, layout('pg_a', 'phone'), 'inspect_layout'),
        ...read('n1', { pageId: 'pg_a', viewport: 'phone', refs: [hero] }, layout('pg_a', 'phone'), 'inspect_layout'),
        ...read('w2', { pageId: 'pg_a', viewport: 'phone' }, layout('pg_a', 'phone'), 'inspect_layout'),
        ...filler('f1'),
        ...filler('f2')
      ];
      const before = structuredClone(whole);
      applyContextBudget(whole, optsWith(4000));
      expect(at(whole, 'w1')).toContain('[Superseded inspect_layout pg_a phone.');
      expect(at(whole, 'n1')).toBe('[Superseded inspect_layout pg_a phone, 1 element only. Measure it again if you need it.]');
      expect(at(whole, 'w2')).toBe(at(before, 'w2'));
    });

    it('records the revision a layout check was made at', async () => {
      const { session, adapter, run } = await setup([
        () => [call('i1', 'inspect_layout', { pageId: '/', viewport: 'phone' })],
        () => finish()
      ]);
      await run('Check the home page on phones');
      expect(lastResult(adapter.requests[1])).toMatchObject({
        revision: session.revision,
        pageId: session.state.site.homePageId,
        viewport: 'phone'
      });
    });
  });

  it('keeps a run inside a small window, then stops with its work kept when it cannot', async () => {
    const page = { slug: 'services', title: 'Services', sections: [{ componentId: 'intro.page' }, { componentId: 'features.grid' }] };
    const flood = 'z'.repeat(120000);
    const { session, run } = await setup(
      [
        () => [call('m', 'upsert_page_with_sections', page)],
        // Something that cannot be collapsed fills the window (the request's own items are the run's history).
        (req) => {
          req.items.push({ kind: 'user', text: flood });
          return [call('v', 'validate_project', {})];
        }
      ],
      { contextWindowTokens: 30000, maxOutputTokens: 4000 }
    );
    const { result } = await run('Add a services page');
    expect(result?.status).toBe('partial');
    expect(result?.incomplete).toBe(true);
    expect(result?.summary).toContain('context limit');
    expect(pageAt(session.state, '/services/')).toBeDefined();
  });
});

describe('completeness check', () => {
  const stub = (slug: string) => ({
    slug,
    title: slug[0].toUpperCase() + slug.slice(1),
    sections: [{ componentId: 'intro.page', props: { heading: slug } }]
  });

  it('nudges once for a page left with only an intro, then lets the model finish it', async () => {
    const { session, adapter, run } = await setup([
      () => [
        calls(
          ['a', 'upsert_page_with_sections', stub('services')],
          [
            'b',
            'upsert_page_with_sections',
            { ...stub('pricing'), sections: [{ componentId: 'intro.page' }, { componentId: 'pricing.plans' }] }
          ]
        )
      ],
      () => finish('All built.'),
      (req) => {
        const nudge = (req.items.at(-1) as { text: string }).text;
        expect(nudge).toContain('Services (/services/) has only an opening section');
        expect(nudge).not.toContain('Pricing');
        return [
          call('c', 'upsert_page_with_sections', {
            slug: 'services',
            sections: [{ componentId: 'intro.page' }, { componentId: 'features.grid' }]
          })
        ];
      },
      () => finish('Now it is all built.')
    ]);
    const { result } = await run('Build a Services page and a Pricing page');
    expect(result?.status).toBe('completed');
    expect(result?.summary).toBe('Now it is all built.');
    expect(result?.incomplete).toBeUndefined();
    expect(componentsOn(session.state, '/services/')).toEqual(['intro.page', 'features.grid']);
    expect(adapter.requests).toHaveLength(4);
  });

  it('does not loop: a model that ignores the nudge finishes, and the result says what is unfinished', async () => {
    const { adapter, run } = await setup([
      () => [call('a', 'upsert_page_with_sections', stub('services'))],
      () => finish('Done.'),
      () => finish('Still done.')
    ]);
    const { result } = await run('Build a Services page');
    expect(adapter.requests).toHaveLength(3);
    expect(result?.status).toBe('partial');
    expect(result?.incomplete).toBe(true);
    expect(result?.validation.join(' ')).toContain('Services still has only an opening section');
  });

  it('lets a deliberately minimal new page stand once the model confirms it after the nudge (#2822)', async () => {
    const notice = {
      slug: 'january-issue',
      title: 'January issue',
      sections: [{ componentId: 'intro.page', props: { heading: 'January issue', lead: 'More articles are in preparation.' } }]
    };
    const { session, adapter, run } = await setup([
      () => [call('a', 'upsert_page_with_sections', notice)],
      () => finish('Created the January issue page.'),
      (req) => {
        expect((req.items.at(-1) as { text: string }).text).toContain('January issue (/january-issue/) has only an opening section');
        return finish('The January issue page already holds the notice that was asked for.');
      }
    ]);
    const { result } = await run(
      'Create a public January issue hub with the sentence “More articles are in preparation.” Do not link to or publish any draft.'
    );
    expect(adapter.requests).toHaveLength(3);
    expect(result?.status).toBe('completed');
    expect(result?.incomplete).toBeUndefined();
    expect(result?.summary).toContain('The January issue page already holds the notice that was asked for.');
    expect(result?.validation.join(' ')).not.toContain('only an opening section');
    expect(componentsOn(session.state, '/january-issue/')).toEqual(['intro.page']);
  });

  it('lets an unquoted minimal page stand too once the model leaves it after the nudge (#2822)', async () => {
    const { run } = await setup([
      () => [
        call('a', 'upsert_page_with_sections', {
          slug: 'members',
          title: 'Members',
          sections: [{ componentId: 'intro.page', props: { heading: 'Members', lead: 'Sign-ups open in March.' } }]
        })
      ],
      () => finish('Added the Members page.'),
      () => finish('Members already says what was asked.')
    ]);
    const { result } = await run('Add a Members page with a short note that sign-ups open in March');
    expect(result?.status).toBe('completed');
    expect(result?.summary).toContain('Members already says what was asked.');
  });

  it('still leaves a new page unfinished after the nudge when it has no sections, or an opening with nothing of its own in it (#2822)', async () => {
    const empty = await setup([
      (_req) => [
        call('a', 'apply_operations', {
          expectedRevision: empty.session.revision,
          operations: [{ type: 'page.create', title: 'January issue', route: '/january-issue/' }]
        })
      ],
      () => finish('Done.'),
      () => finish('Still done.')
    ]);
    const first = await empty.run('Create a January issue page with a short notice');
    expect(pageAt(empty.session.state, '/january-issue/')?.rootIds).toEqual([]);
    expect(empty.adapter.requests).toHaveLength(3);
    expect(first.result?.status).toBe('partial');
    expect(first.result?.validation.join(' ')).toContain('January issue still has no sections');

    const sample = await setup([
      () => [
        call('a', 'upsert_page_with_sections', { slug: 'january-issue', title: 'January issue', sections: [{ componentId: 'intro.page' }] })
      ],
      () => finish('Done.'),
      () => finish('Still done.')
    ]);
    const second = await sample.run('Create a January issue page with a short notice');
    expect(second.result?.status).toBe('partial');
    expect(second.result?.validation.join(' ')).toContain('January issue still has only an opening section');
  });

  it('keeps a minimal page the nudge never named unfinished: the model was not told it may leave it (#2822)', async () => {
    const notice = {
      slug: 'january-issue',
      title: 'January issue',
      sections: [{ componentId: 'intro.page', props: { heading: 'January issue', lead: 'More articles are in preparation.' } }]
    };
    const { adapter, run } = await setup([
      // The first try is rejected, so the one nudge is spent on the missing page before the stub exists.
      () => [call('a', 'upsert_page_with_sections', { ...notice, sections: [{ componentId: 'nope' }] })],
      () => finish('Created it.'),
      () => [call('b', 'upsert_page_with_sections', notice)],
      () => finish('Created it now.')
    ]);
    const { result } = await run('Create a January issue page with the sentence “More articles are in preparation.”');
    expect(adapter.requests).toHaveLength(4);
    expect(result?.status).toBe('partial');
    expect(result?.validation.join(' ')).toContain('January issue still has only an opening section');
  });

  it('only lets a minimal page stand when it is new, says something, and nothing was asked to be built (#2822)', () => {
    const before = createStarterState('business', 'Test', false);
    const after = structuredClone(before);
    const home = after.pages[after.site.homePageId];
    const hero = home.rootIds[0];
    const node: InstanceNode = {
      ...structuredClone(home.nodes[hero] as InstanceNode),
      props: { heading: 'January issue', lead: 'More articles are in preparation.' }
    };
    after.pages.pg_jan = {
      ...structuredClone(home),
      id: 'pg_jan',
      title: 'January issue',
      route: '/january-issue/',
      rootIds: [hero],
      nodes: { [hero]: node }
    };
    after.site.pageOrder.push('pg_jan');
    const stand = (b: ProjectState, request: string) => findStubPages(b, after, request).map((p) => p.mayStand);
    expect(stand(before, 'Create a public January issue hub with the sentence “More articles are in preparation.”')).toEqual([true]);
    expect(stand(before, 'Build a January issue page')).toEqual([false]);
    expect(stand(before, 'Create a January issue page and flesh it out')).toEqual([false]);
    // An existing page asked to be built out is never let stand.
    expect(stand(structuredClone(after), 'Finish the January issue page')).toEqual([false]);
    // An opening section with none of its own text is the definition's sample, not a notice: blank text, the page's
    // title alone (a starter's heading), or the sample with only its heading level, a link or a list changed.
    const definition = after.components[(home.nodes[hero] as InstanceNode).definitionId];
    const sample = {
      props: Object.fromEntries(Object.entries(definition.properties).map(([name, prop]) => [name, structuredClone(prop.default)]))
    };
    for (const props of [
      { heading: '  ' },
      { heading: 'January Issue' },
      { ...sample.props, headingLevel: 'h3' },
      { ...sample.props, heading: 'January issue', buttons: [{ id: 'x', label: 'Read' }] }
    ]) {
      after.pages.pg_jan.nodes[hero] = { ...node, props };
      expect(stand(before, 'Create a January issue page'), JSON.stringify(props)).toEqual([false]);
    }
    // List rows and rich text count by their text: new rows say something, sample rows with fresh ids or sample rich
    // text with a mark added do not.
    const rich = (text: string, marks?: string[]) => [{ type: 'p', spans: [{ text, ...(marks ? { marks } : {}) }] }];
    definition.properties.rows = {
      type: 'list',
      label: 'Rows',
      itemLabel: 'Row',
      fields: { label: { type: 'string', label: 'Label', default: '' } },
      default: [{ id: 'r1', label: 'Sample row' }]
    } as PropSchema;
    definition.properties.body = { type: 'richtext', label: 'Body', default: rich('Sample body') } as PropSchema;
    for (const [props, wanted] of [
      [{ rows: [{ id: 'r9', label: 'Sample row' }] }, false],
      [{ body: rich('Sample body', ['bold']) }, false],
      [{ rows: [{ id: 'r9', label: 'Open Monday to Friday, 9 to 5' }] }, true],
      [{ body: rich('More articles are in preparation.') }, true]
    ] as const) {
      after.pages.pg_jan.nodes[hero] = { ...node, props: { ...sample.props, ...props } };
      expect(stand(before, 'Create a January issue page'), JSON.stringify(props)).toEqual([wanted]);
    }
  });

  it('does not nudge when a stub is what was asked for, or for a page the request only mentions', () => {
    const before = createStarterState('business', 'Test', false);
    const after = structuredClone(before);
    const id = 'pg_newpage';
    const home = after.pages[after.site.homePageId];
    const hero = home.rootIds[0];
    after.pages[id] = {
      ...structuredClone(home),
      id,
      title: 'Services',
      route: '/services/',
      rootIds: [hero],
      nodes: { [hero]: home.nodes[hero] }
    };
    after.site.pageOrder.push(id);
    expect(findStubPages(before, after, 'Add a Services page').map((p) => p.pageId)).toEqual([id]);
    expect(findStubPages(before, after, 'Add a blank Services page')).toEqual([]);
    const existing = structuredClone(after);
    expect(findStubPages(existing, after, 'Fix the typo on the Services page')).toEqual([]);
    expect(findStubPages(existing, after, 'Finish the Services page').map((p) => p.pageId)).toEqual([id]);
  });

  /** Home down to its hero and About down to its page introduction: deliberately minimal pages. */
  const openingOnly = (s: ProjectState) => {
    for (const route of ['/', '/about/', '/contact/']) {
      const page = pageAt(s, route)!;
      for (const dropped of page.rootIds.splice(1)) delete page.nodes[dropped];
    }
  };

  it('does not turn a business name or a residence in supplied copy into a request to build Home', () => {
    const state = createStarterState('business', 'Test', false);
    openingOnly(state);
    const stubs = (question: string) => findStubPages(state, state, question).map((page) => page.route);
    expect(stubs('Build About for Lark Funeral Home.')).toEqual(['/about/']);
    expect(stubs('Build a support page for families who lost their home.')).toEqual([]);
    expect(stubs('Finish with an invitation to the residents who are leaving their home.')).toEqual([]);
    expect(stubs('Finish Home for Rose Care Home.')).toEqual(['/']);
    expect(stubs('Build the Nursing Home page.')).toEqual(['/']);
    expect(stubs('Build their home page with a short intro.')).toEqual(['/']);
    pageAt(state, '/about/')!.title = 'Lark Funeral Home';
    expect(stubs('Build Lark Funeral Home.')).toEqual(['/about/']);
  });

  it('leaves an existing empty page alone when the author will place the component there', () => {
    const state = createStarterState('business', 'Test', false);
    openingOnly(state);
    const home = pageAt(state, '/')!;
    for (const id of home.rootIds.splice(0)) delete home.nodes[id];
    const placement = 'Build a reusable FAQ block. I’ll place it on Home and future pages.';
    expect(findStubPages(state, state, placement)).toEqual([]);
    expect(findStubPages(state, state, 'Build a block, we will put it on About ourselves.')).toEqual([]);
    expect(findStubPages(state, state, placement + ' Also finish Home.').map((p) => p.route)).toEqual(['/']);
    expect(findStubPages(state, state, 'Build a block. I will add it to Home after you finish the page.')).toHaveLength(1);
    expect(findStubPages(state, state, 'Build a block and place it on Home.')).toHaveLength(1);
    const before = structuredClone(state);
    delete before.pages[home.id];
    expect(findStubPages(before, state, placement).map((p) => p.route)).toEqual(['/']);
  });

  it('does not take filling in fields for building a page out (#2749)', () => {
    const state = createStarterState('business', 'Test', false);
    openingOnly(state);
    for (const request of [
      'Fill missing search titles, meta descriptions, and sharing images on Home, About, and Contact from their own actual content.',
      'Fill missing metadata on Home and About',
      'Complete alt text on Home',
      'Generate meta descriptions for Home and About',
      'Fill in the missing SEO on the About page',
      "Complete About's SEO title",
      'Fill Home and About meta descriptions',
      'Fill in all of the sharing images for Home and About',
      'On Home and About, fill the meta descriptions so each page is complete.',
      'Fill missing search titles and generate meta descriptions on Home',
      'On Home, complete the missing alt text.',
      'Generate a meta description for About that explains how we build custom kitchens.',
      'Fill in: SEO title, meta description and sharing image on Home.',
      'Generate social preview images for Home and About.',
      'Generate an SEO page title for About',
      'Fill in the alt text and image credits on Home',
      'Fill the metadata using the Home page copy',
      'Fill the canonical URLs on About',
      'Complete the structured data on About',
      'Fill the captions on Home',
      'Generate Open Graph images for About',
      'Generate a meta description for About explaining what they build here.',
      'Fill missing search titles on About so each page is complete.'
    ])
      expect(findStubPages(state, state, request), request).toEqual([]);
    for (const request of [
      'Finish the About page',
      'Fill out About',
      'Fill the About page with content',
      'Complete the About page and add its meta description',
      'Complete About and its meta description',
      'Fill in the About page and add meta descriptions',
      'Build out About, including its search title',
      'Build the About page from its description',
      'Generate an SEO-friendly About page',
      "Complete About's SEO title and finish the About page",
      'Complete the SEO title and main body of the About page.',
      'Fill in the missing SEO title on About, then build out the rest of the page.',
      'On About, fill the metadata after you finish the FAQs',
      'Finish meta descriptions plus About and image credits',
      'Finish meta descriptions, About, and image credits',
      'Can we build out About, then fill in the SEO title?',
      'About is still just a hero. Please flesh out. Then fill its SEO title'
    ])
      expect(
        findStubPages(state, state, request).map((p) => p.route),
        request
      ).toEqual(['/about/']);
    // With page work asked for too, every named page is checked.
    expect(findStubPages(state, state, 'Fill missing metadata on Home, then build out About').map((p) => p.route)).toEqual([
      '/',
      '/about/'
    ]);
    expect(findStubPages(state, state, "Finish About, then complete Home's SEO title").map((p) => p.route)).toEqual(['/', '/about/']);
  });

  it('does not read a build verb in a page name as an instruction (#2749)', () => {
    const state = createStarterState('business', 'Test', false);
    openingOnly(state);
    Object.assign(pageAt(state, '/about/')!, { title: 'Design and Build', route: '/design-and-build/' });
    expect(findStubPages(state, state, 'Fill metadata for the Design and Build page')).toEqual([]);
    expect(findStubPages(state, state, 'Finish the Design and Build page').map((p) => p.title)).toEqual(['Design and Build']);
  });

  it('finishes a metadata-only request on single-section pages as completed (#2749)', async () => {
    let pages: string[] = [];
    const { session, adapter, run } = await setup(
      [
        () => [
          call('a', 'apply_operations', {
            expectedRevision: 0,
            summary: 'Search metadata',
            operations: pages.map((pageId) => ({
              type: 'page.update',
              pageId,
              seoTitle: 'Our studio',
              description: 'What the studio does.'
            }))
          })
        ],
        () => finish('Filled the metadata.')
      ],
      {},
      'business',
      (s) => {
        openingOnly(s);
        pages = ['/', '/about/'].map((route) => {
          const page = pageAt(s, route)!;
          delete page.seo.description;
          return page.id;
        });
      }
    );
    const { result } = await run('Fill missing search titles and meta descriptions on Home and About');
    expect(adapter.requests).toHaveLength(2);
    expect(result?.status).toBe('completed');
    expect(result?.incomplete).toBeUndefined();
    for (const route of ['/', '/about/'])
      expect(pageAt(session.state, route)!.seo).toMatchObject({ title: 'Our studio', description: 'What the studio does.' });
  });
});

describe('review regressions', () => {
  const pending = {
    slug: 'offer',
    title: 'Offer',
    sections: [
      { componentId: 'intro.page' },
      { componentId: 'cta.banner', props: { heading: 'Go', primaryLabel: 'Book', primaryLink: '/booking/' } }
    ]
  };
  const booking = { slug: 'booking', title: 'Booking', sections: [{ componentId: 'intro.page' }, { componentId: 'faq.list' }] };
  const ctaLink = (s: ProjectState) => {
    const p = pageAt(s, '/offer/')!;
    return (p.nodes[p.rootIds[1]] as InstanceNode).props.primaryLink as LinkValue;
  };

  it('never overwrites a newer edit with a link that was waiting for a page', async () => {
    const { session, run } = await setup([
      () => [call('a', 'upsert_page_with_sections', pending)],
      () => [
        call('b', 'upsert_page_with_sections', {
          slug: 'offer',
          sections: [{ componentId: 'intro.page' }, { componentId: 'cta.banner', props: { primaryLink: 'https://example.com/book' } }]
        })
      ],
      () => [call('c', 'upsert_page_with_sections', booking)],
      () => finish()
    ]);
    await run('Build offer and booking pages');
    expect(ctaLink(session.state)).toEqual({ type: 'url', target: 'https://example.com/book' });
  });

  it('connects a waiting link at finish when the page was made with a general operation', async () => {
    const { session, run } = await setup([
      () => [call('a', 'upsert_page_with_sections', pending)],
      () => [
        call('b', 'apply_operations', {
          expectedRevision: session.revision,
          operations: [{ type: 'page.create', title: 'Booking', route: '/booking/', layoutId: 'intro' }]
        })
      ],
      () => finish('Done.'),
      () => finish('Done.')
    ]);
    const { runId } = await run('Build offer and booking pages');
    expect(ctaLink(session.state)).toEqual({ type: 'page', target: pageAt(session.state, '/booking/')!.id });
    await session.undoGroup(runId);
    expect(pageAt(session.state, '/offer/')).toBeUndefined();
  });

  it('replays a call ID without running it again, even after a no-op', async () => {
    const twice = { slug: 'about', addToHeaderNav: true };
    const { session, adapter, run } = await setup([
      () => [call('n1', 'upsert_page_with_sections', twice)],
      () => {
        const about = pageAt(session.state, '/about/')!;
        const header = session.state.site.shell.header;
        const link = shellLinks(session.state, 'header').find((l) => l.link.target === about.id)!;
        return [
          call('n2', 'apply_operations', {
            expectedRevision: session.revision,
            operations: [
              {
                type: 'instance.listRemove',
                owner: { kind: 'shell', id: 'header' },
                nodeId: header.rootIds[0],
                prop: 'links',
                itemId: link.id
              }
            ]
          })
        ];
      },
      () => [call('n1', 'upsert_page_with_sections', twice)],
      () => finish()
    ]);
    await run('Tidy the menu');
    expect(shellLinks(session.state, 'header').some((l) => l.link.target === pageAt(session.state, '/about/')!.id)).toBe(false);
    expect(adapter.requests).toHaveLength(4);
  });

  it('does not apply a repair to a page that changed after the draft was rejected', async () => {
    const bad = {
      slug: 'late',
      title: 'Late',
      removeOtherSections: true,
      sections: [{ componentId: 'intro.page' }, { componentId: 'faq.list', props: { nope: 1 } }]
    };
    const { session, adapter, run } = await setup([
      () => [call('a', 'upsert_page_with_sections', bad)],
      () => [
        call('b', 'apply_operations', {
          expectedRevision: session.revision,
          operations: [{ type: 'page.create', title: 'Late', route: '/late/', layoutId: 'intro' }]
        })
      ],
      () => [call('c', 'upsert_page_with_sections', { slug: 'late', repair: true, sections: [{ index: 1, componentId: 'faq.list' }] })],
      () => finish(),
      () => finish()
    ]);
    await run('Add a blank late page');
    expect(JSON.stringify(adapter.requests[3].items.at(-1))).toContain('changed since that draft');
    expect(pageAt(session.state, '/late/')!.rootIds).toHaveLength(1);
  });

  it('resolves "home" to the current Home page after another page is promoted', async () => {
    const { session, run } = await setup([
      () => [
        call('p', 'apply_operations', {
          expectedRevision: session.revision,
          operations: [{ type: 'page.setHome', pageId: pageAt(session.state, '/about/')!.id }]
        })
      ],
      () => [
        call('h', 'upsert_page_with_sections', {
          slug: 'home',
          sections: [{ componentId: 'cta.banner', props: { heading: 'On the new home' } }]
        })
      ],
      () => finish()
    ]);
    const aboutId = pageAt(session.state, '/about/')!.id;
    await run('Update the home page');
    expect(session.state.site.homePageId).toBe(aboutId);
    expect(componentsOn(session.state, '/')).toContain('cta.banner');
  });

  it('rejects a model-supplied page ID', async () => {
    const { session, adapter, run } = await setup([
      () => [
        call('x', 'apply_operations', { expectedRevision: 0, operations: [{ type: 'page.create', pageId: 'pg_chosen1', title: 'Chosen' }] })
      ],
      () => finish()
    ]);
    await run('Add a blank page');
    expect(JSON.stringify(adapter.requests[1].items.at(-1))).toContain('does not take a pageId');
    expect(session.state.pages.pg_chosen1).toBeUndefined();
  });

  it('rejects model-supplied IDs for a language’s own header', async () => {
    const { session, adapter, run } = await setup([
      () => [
        call('x', 'apply_operations', {
          expectedRevision: 0,
          operations: [{ type: 'shell.localize', part: 'header', language: 'fr', newNodeIds: ['n_chosen1'] }]
        })
      ],
      () => finish()
    ]);
    await run('Give French its own header');
    expect(JSON.stringify(adapter.requests[1].items.at(-1))).toContain('does not take newNodeIds');
    expect(session.revision).toBe(0);
  });

  it('rejects a model-supplied node ID, and never offers one', async () => {
    let home = '';
    const { session, adapter, run } = await setup([
      () => [
        call('x', 'apply_operations', {
          expectedRevision: 0,
          operations: [
            { type: 'node.insert', owner: { kind: 'page', id: home }, primitive: 'heading' },
            { type: 'node.insert', newNodeId: 'n_chosen1', owner: { kind: 'page', id: home }, primitive: 'image' },
            { type: 'node.insert', owner: { kind: 'page', id: home }, primitive: 'divider' }
          ]
        })
      ],
      () => finish()
    ]);
    home = session.state.site.homePageId;
    await run('Add an image');
    const offered = JSON.stringify(adapter.requests[0].tools.find((t) => t.name === 'apply_operations'));
    expect(offered).toContain('node.insert');
    expect(offered).not.toContain('newNodeId');
    expect(JSON.stringify(adapter.requests[1].items.at(-1))).toContain('does not take a newNodeId');
    expect(session.state.pages[home].nodes.n_chosen1).toBeUndefined();
    // Nothing of the batch was applied.
    expect(session.revision).toBe(0);
  });

  it('rejects a model-supplied place for a duplicate, and never offers one', async () => {
    let home = '';
    let first = '';
    const { session, adapter, run } = await setup([
      () => [
        call('x', 'apply_operations', {
          expectedRevision: 0,
          operations: [{ type: 'node.duplicate', owner: { kind: 'page', id: home }, nodeId: first, index: 3 }]
        })
      ],
      () => finish()
    ]);
    home = session.state.site.homePageId;
    first = session.state.pages[home].rootIds[0];
    await run('Duplicate the first section');
    const tool = adapter.requests[0].tools.find((t) => t.name === 'apply_operations');
    // The node.duplicate variant of the offered operations, found by its type: it has no place to give.
    const variants: Array<{ properties?: Record<string, { const?: unknown }> }> = [];
    const walk = (v: unknown) => {
      if (Array.isArray(v)) return v.forEach(walk);
      if (!v || typeof v !== 'object') return;
      const o = v as { properties?: Record<string, { const?: unknown }> };
      if (o.properties?.type?.const === 'node.duplicate') variants.push(o);
      Object.values(o).forEach(walk);
    };
    walk(tool?.parameters);
    expect(variants).toHaveLength(1);
    expect(Object.keys(variants[0].properties!).sort()).toEqual(['nodeId', 'owner', 'type']);
    expect(JSON.stringify(adapter.requests[1].items.at(-1))).toContain('does not take an index');
    expect(session.revision).toBe(0);
  });

  it('keeps a mid-tone brand color readable and only renames a standard copyright line', async () => {
    const hex = (h: string): [number, number, number] => [
      parseInt(h.slice(1, 3), 16),
      parseInt(h.slice(3, 5), 16),
      parseInt(h.slice(5, 7), 16)
    ];
    const t = derivedBrandTokens('#777777', '#f1eee6');
    expect(contrastRatio(hex(t['color.on-brand']), hex('#777777'))).toBeGreaterThanOrEqual(4.5);
    const { session, run } = await setup([() => [call('b', 'update_site_brand', { siteName: 'Acme' })], () => finish()]);
    // The session holds its project frozen: a hand edit is a changed copy put in its place.
    const changed = structuredClone(session.state);
    const footer = changed.site.shell.footer;
    (footer.nodes[footer.rootIds[0]] as InstanceNode).props.copyright = 'All of Test Studio, always.';
    session.state = changed;
    await run('Rename the site to Acme');
    expect(shellProps(session.state, 'footer').copyright).toBe('All of Test Studio, always.');
  });

  it('keeps a header name the author wrote, says so, and keeps a copyright line asked for as it is (#31)', async () => {
    const { session, adapter, run } = await setup(
      [
        () => [
          call('b', 'update_site_brand', { siteName: 'Acme', copyright: `© ${new Date().getFullYear()} Test Studio. All rights reserved.` })
        ],
        () => finish()
      ],
      {},
      'business',
      (s) => {
        (s.site.shell.header.nodes[s.site.shell.header.rootIds[0]] as InstanceNode).props.siteName = 'TS Journal';
        delete (s.site.shell.footer.nodes[s.site.shell.footer.rootIds[0]] as InstanceNode).props.siteName;
      }
    );
    await run('Rename the site to Acme, keeping the copyright line');
    expect(session.state.site.name).toBe('Acme');
    expect(shellProps(session.state, 'header').siteName).toBe('TS Journal');
    // The footer showed the design's own name ("Studio"), not the site's, so it keeps that, and the reply says so.
    expect(shellProps(session.state, 'footer').siteName).toBeUndefined();
    expect(shellProps(session.state, 'footer').copyright).toBe(`© ${new Date().getFullYear()} Test Studio. All rights reserved.`);
    const reply = JSON.parse((adapter.requests[1].items.at(-1) as { content: string }).content) as { warnings?: string[] };
    expect(reply.warnings?.join(' ')).toContain('The header keeps its own name, “TS Journal”');
    expect(reply.warnings?.join(' ')).toContain('The footer keeps its own name, “Studio”');
  });

  it('puts an asked-for copyright line in every footer, even where the rename could not have grown the old line', async () => {
    // The line asked for names the old site, as the line there does: the rename would grow either past the limit.
    const line = `© ${new Date().getFullYear()} Test Studio. Photos by Ana Lee.`;
    const { session, run } = await setup(
      [() => [call('b', 'update_site_brand', { siteName: 'Acme Studio Group', copyright: line })], () => finish()],
      {},
      'business',
      (s) => {
        const tree = s.site.shell.footer;
        const first = tree.nodes[tree.rootIds[0]] as InstanceNode;
        // The footer's line holds at most 40 characters: "© year Acme Studio Group. All rights reserved." would not fit.
        const def = s.components[first.definitionId];
        def.properties.copyright = { ...def.properties.copyright, maxLength: 40 } as typeof def.properties.copyright;
        const second = { ...structuredClone(first), id: 'n_second_footer' };
        tree.nodes[second.id] = second;
        tree.rootIds.push(second.id);
      }
    );
    await run('Rename the site to Acme Studio Group, keeping the copyright line about Test Studio');
    expect(session.state.site.name).toBe('Acme Studio Group');
    const tree = session.state.site.shell.footer;
    expect(tree.rootIds.map((id) => (tree.nodes[id] as InstanceNode).props.copyright)).toEqual([line, line]);
  });

  it('nudges for a page that was rejected and never retried, even with no other change', async () => {
    const { adapter, run } = await setup([
      () => [call('a', 'upsert_page_with_sections', { slug: 'gone', sections: [{ componentId: 'nope' }] })],
      () => finish('All built.'),
      () => finish('I could not build it.')
    ]);
    await run('Build a Gone page');
    expect((adapter.requests[2].items.at(-1) as { text: string }).text).toContain('/gone/ was rejected');
    expect(adapter.requests).toHaveLength(3);
  });

  it('keeps blank and small-edit requests out of the completeness check, clause by clause', () => {
    const before = createStarterState('business', 'Test', false);
    const after = structuredClone(before);
    const home = after.pages[after.site.homePageId];
    const hero = home.rootIds[0];
    for (const [id, title] of [
      ['pg_soon', 'Coming Soon'],
      ['pg_serv', 'Services']
    ]) {
      after.pages[id] = {
        ...structuredClone(home),
        id,
        title,
        route: `/${title.toLowerCase().replace(' ', '-')}/`,
        rootIds: [hero],
        nodes: { [hero]: home.nodes[hero] }
      };
      after.site.pageOrder.push(id);
    }
    expect(findStubPages(before, after, 'Add a blank Coming Soon page and build Services').map((p) => p.pageId)).toEqual(['pg_serv']);
    expect(findStubPages(after, after, 'Add a sentence to the Services page')).toEqual([]);
  });

  it('shows the model the current text when a part inside a component is selected', async () => {
    const { session, adapter, run } = await setup([() => finish('Nothing to do.')], {
      contextWindowTokens: 8000,
      maxOutputTokens: 2000,
      toolCalling: 'constrained-json'
    });
    const home = pageAt(session.state, '/')!;
    const inst = home.nodes[home.rootIds[0]] as InstanceNode;
    await run('Shorten this', { owner: { kind: 'page', id: home.id }, instancePath: [inst.id], nodeId: 'heading', partId: 'heading' });
    expect((adapter.requests[0].items.at(-1) as { text: string }).text).toContain(String(inst.props.heading));
  });

  it('leaves a part of a nested component to the general tools', () => {
    const state = createStarterState('business', 'Test', false);
    expect(
      selectionTools(state, {
        owner: { kind: 'page', id: state.site.homePageId },
        nodeId: pageAt(state, '/')!.rootIds[0],
        partId: 'heading',
        nested: true
      })
    ).toBeNull();
  });
});

describe('the footer’s newsletter sign-up (#4131)', () => {
  it('points a sign-up for every page at the footer’s slot, where one form reaches every page', async () => {
    const { session, adapter, run } = await setup([
      () => [
        call('n1', 'apply_operations', {
          expectedRevision: session.revision,
          operations: [
            {
              type: 'node.insert',
              owner: { kind: 'shell', id: 'footer' },
              parentId: session.state.site.shell.footer.rootIds[0],
              slot: 'newsletter',
              componentId: 'block.signup'
            }
          ]
        })
      ],
      () => finish('Added a newsletter sign-up to the footer.')
    ]);
    const pages = session.state.site.pageOrder.map((id) => session.state.pages[id].rootIds.length);
    const { result } = await run('Add a newsletter sign-up to every page');
    expect(result?.status).toBe('completed');
    expect(adapter.requests[0].system).toContain(
      'A sign-up for every page is a Signup form ("block.signup") in the footer\'s "newsletter" slot'
    );
    expect(adapter.requests[0].system).toContain('then set "headingLevel" to "h2"');
    const footer = session.state.site.shell.footer;
    const held = (footer.nodes[footer.rootIds[0]] as InstanceNode).slots?.newsletter ?? [];
    expect(held).toHaveLength(1);
    expect(session.state.components[(footer.nodes[held[0]] as InstanceNode).definitionId].componentId).toBe('block.signup');
    expect(session.state.site.pageOrder.map((id) => session.state.pages[id].rootIds.length)).toEqual(pages);
  });
});

describe('the header notice (#269)', () => {
  const NOTICE = 'Studio closed on Friday for repairs';
  const END_DATE_RULE =
    'is only a reminder in Project health and Publish: it never hides or removes the notice. The published website keeps showing it until the author clears "Notice text" and publishes the website again (an export reaches visitors only once its files are uploaded to the host)';

  it('points a notice for every page at the shared header, where one edit reaches every page', async () => {
    const { session, adapter, run } = await setup([
      () => [
        call('n1', 'apply_operations', {
          expectedRevision: session.revision,
          operations: [
            {
              type: 'instance.setProp',
              owner: { kind: 'shell', id: 'header' },
              nodeId: session.state.site.shell.header.rootIds[0],
              prop: 'notice',
              value: NOTICE
            }
          ]
        })
      ],
      () => finish('Added the notice to the header.')
    ]);
    const pages = session.state.site.pageOrder.map((id) => session.state.pages[id].rootIds.length);
    const { result } = await run('Tell visitors on every page that the studio is closed on Friday for repairs');
    expect(result?.status).toBe('completed');
    expect(adapter.requests[0].system).toContain(
      'A notice for every page (a closure, holiday hours, an announcement) is the header\'s "notice" text'
    );
    // A notice that ends gets its last day, a reminder the website does not act on (#2136).
    expect(adapter.requests[0].system).toContain('set "noticeEndDate" to its last day as YYYY-MM-DD: the website keeps showing it');
    expect(shellProps(session.state, 'header').notice).toBe(NOTICE);
    expect(session.state.site.pageOrder.map((id) => session.state.pages[id].rootIds.length)).toEqual(pages);
  });

  it('names the end date only on a header that has one (#2136)', async () => {
    const { adapter, run } = await setup([() => finish('Added.')], {}, 'business', (s) => {
      delete s.components[(s.site.shell.header.nodes[s.site.shell.header.rootIds[0]] as InstanceNode).definitionId].properties
        .noticeEndDate;
    });
    await run('Tell visitors on every page that the studio is closed on Friday');
    expect(adapter.requests[0].system).toContain('is the header\'s "notice" text');
    expect(adapter.requests[0].system).not.toContain('noticeEndDate');
  });

  it('explains how to address the header after a model uses the shell definition as owner, without guessing a location', async () => {
    let nodeId = '';
    const read = (callId: string, id: string) =>
      call(callId, 'locate_field', { target: { kind: 'prop', owner: { kind: 'shell', id }, nodeId, prop: 'ctaLabel' } });
    const { session, adapter, run } = await setup([
      () => [read('q1', 'shell.header')],
      () => [read('q2', 'header')],
      () => finish('Found the button label.')
    ]);
    nodeId = session.state.site.shell.header.rootIds[0];
    await run('Where do I change the header button label?', null, { mode: 'ask' });
    expect(lastResult(adapter.requests[1])).toMatchObject({
      ok: false,
      error: { code: 'INVALID_ARGUMENT', message: expect.stringMatching(/kind.*shell.*id.*header.*footer/) }
    });
    expect(lastResult(adapter.requests[2])).toMatchObject({ ok: true, path: expect.stringContaining('Header') });
  });

  it.each([
    ['a cloud model', {}],
    ['a grammar-constrained model', { contextWindowTokens: 8000, maxOutputTokens: 2000, toolCalling: 'constrained-json' as const }]
  ])('tells a question to %s that the end date takes nothing down (#2743)', async (_, caps) => {
    let nodeId = '';
    const { session, adapter, run } = await setup(
      [
        () => [
          call('q1', 'locate_field', { target: { kind: 'prop', owner: { kind: 'shell', id: 'header' }, nodeId, prop: 'noticeEndDate' } })
        ],
        () => finish('Clear the notice and export the website again when the promotion is over.')
      ],
      caps
    );
    nodeId = session.state.site.shell.header.rootIds[0];
    await run('How do I announce a sale that ends Friday, and take it down afterwards?', null, { mode: 'ask' });
    expect(adapter.requests[0].system).toContain(END_DATE_RULE);
    const header = session.state.components[(session.state.site.shell.header.nodes[nodeId] as InstanceNode).definitionId];
    expect(lastResult(adapter.requests[1])).toMatchObject({
      path: 'Header → Header → Content → Notice → End date',
      description: header.properties.noticeEndDate.description
    });
    expect(header.properties.noticeEndDate.description).toContain('The website keeps showing it until you do.');
  });

  it.each(['notice', 'noticeEndDate'])('says nothing of an end date to a question about a header without %s (#2743)', async (key) => {
    const { adapter, run } = await setup([() => finish('There is no end date.')], {}, 'business', (s) => {
      delete s.components[(s.site.shell.header.nodes[s.site.shell.header.rootIds[0]] as InstanceNode).definitionId].properties[key];
    });
    await run('How do I take a notice down later?', null, { mode: 'ask' });
    expect(adapter.requests[0].system).not.toContain(END_DATE_RULE);
  });

  it('says how to get a notice when the project’s header predates it, instead of naming fields it lacks', async () => {
    const { adapter, run } = await setup([() => finish('Update the theme components first.')], {}, 'business', (s) => {
      const header = s.components[(s.site.shell.header.nodes[s.site.shell.header.rootIds[0]] as InstanceNode).definitionId];
      for (const key of ['notice', 'noticeLabel', 'noticeLink', 'noticeEndDate']) delete header.properties[key];
    });
    await run('Tell visitors on every page that the studio is closed on Friday');
    expect(adapter.requests[0].system).toContain("This project's header has no notice field.");
    expect(adapter.requests[0].system).not.toContain('"noticeLabel"');
    expect(adapter.requests[0].system).toContain('Never add a page section for it');
  });
});

describe('ai-profile examples', () => {
  /** The release's examples for two of its blocks, which go inside a section: not ready-to-send page sections. */
  const BLOCK_EXAMPLES = ['block-download-menus', 'block-facts-hours'];

  it('are valid against every theme and cover every section family', () => {
    const state = createStarterState('business', 'Test', false);
    for (const theme of listThemes()) {
      const scoped = { ...state, site: { ...state.site, themeId: theme.id } };
      const examples = theme.aiProfile.examples ?? [];
      for (const ex of examples) if (!BLOCK_EXAMPLES.includes(ex.id)) expect(checkExample(scoped, ex), `${theme.id}/${ex.id}`).toEqual([]);
      const covered = new Set(examples.map((e) => e.componentId));
      // Examples are ready-to-send page sections: a block goes inside one, so it has none. Layout sections start
      // empty, and an example cannot fill their slots, so they have none either.
      for (const c of theme.components)
        if (c.category !== 'shell' && !['layout.section', 'layout.split'].includes(c.componentId!) && c.insertAs !== 'element')
          expect(covered.has(c.componentId), `${theme.id} is missing an example for ${c.componentId}`).toBe(true);
      expect(new Set(examples.map((e) => e.id)).size).toBe(examples.length);
    }
  });

  it.each(
    listThemes().flatMap((t) =>
      (t.aiProfile.examples ?? []).filter((ex) => BLOCK_EXAMPLES.includes(ex.id)).map((ex) => [t.id, ex.id] as const)
    )
  )('has a valid %s example %s', (themeId, id) => {
    const state = createStarterState('business', 'Test', false);
    const ex = getTheme(themeId).aiProfile.examples!.find((e) => e.id === id)!;
    const scoped = { ...state, site: { ...state.site, themeId } };
    const example = examplesFor(scoped, ex.componentId).find((e) => e.id === ex.id)!;
    expect(example).toBeDefined();
    expect(checkExample(scoped, example)).toEqual([]);
    const { section } = exampleSection(example);
    expect(section.componentId).not.toBe(ex.componentId);
    expect('slots' in section && section.slots).toEqual({ [example.within!.slot]: [{ componentId: ex.componentId, props: ex.props }] });
    expect(retrieveExamples(scoped, ex.keywords.join(' '), 50).some((e) => e.id === id)).toBe(false);
    expect(retrieveExamples(scoped, ex.keywords.join(' '), 50, false, true, true)).toContainEqual(example);
  });

  it('builds a page from the blocks in the release, enclosing them in real slots', async () => {
    const env = await setup([
      () => {
        const sections = ['block.facts', 'block.download'].map((id) => exampleSection(examplesFor(env.session.state, id)[0]).section);
        return [call('insert', 'upsert_page_with_sections', { slug: 'visit', title: 'Visit', sections })];
      },
      () => finish('Added opening hours and menus.')
    ]);
    const { result } = await env.run('Add a Visit page with blocks for opening hours and menu downloads.', null, { scope: 'site' });
    expect(result?.status).toBe('completed');
    const page = pageAt(env.session.state, '/visit/')!;
    const nested = page.rootIds.flatMap((id) => Object.values((page.nodes[id] as InstanceNode).slots ?? {}).flat());
    expect(nested.map((id) => env.session.state.components[(page.nodes[id] as InstanceNode).definitionId].componentId)).toEqual([
      'block.facts',
      'block.download'
    ]);
  });

  it('are page sections: a block, which goes inside one, is refused as an example (#664)', () => {
    const state = createStarterState('business', 'Test', false);
    expect(
      checkExample(state, { id: 'x', componentId: 'block.feature', keywords: [], description: '', props: { title: 'Planning' } })
    ).toEqual([{ field: 'componentId', message: '"block.feature" is a block, not a section' }]);
  });

  it('notices an example that has gone stale', () => {
    const state = createStarterState('business', 'Test', false);
    const issues = checkExample(state, {
      id: 'x',
      componentId: 'cta.banner',
      keywords: [],
      description: '',
      variant: 'gone',
      props: { headline: 'Old prop' }
    });
    expect(issues.map((i) => i.field)).toEqual(['variant', 'props.headline']);
  });

  it('retrieves by keyword, one per component', () => {
    const state = createStarterState('business', 'Test', false);
    expect(retrieveExamples(state, 'Add a pricing page with three plans')[0].componentId).toBe('pricing.plans');
    expect(retrieveExamples(state, 'Add our team and some FAQs').map((e) => e.componentId)).toEqual(
      expect.arrayContaining(['team.grid', 'faq.list'])
    );
    expect(retrieveExamples(state, 'zzz qqq')).toEqual([]);
    const ids = retrieveExamples(state, 'home hero landing site website services', 5).map((e) => e.componentId);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('shows the four-plan comparison only for a request that asks for four (#4125)', () => {
    const state = createStarterState('business', 'Test', false);
    const compare = (ask: string) => retrieveExamples(state, ask, 5).find((e) => e.componentId === 'pricing.compare');
    const four = compare('Compare our four membership tiers feature by feature')!;
    expect(four.id).toBe('pricing-compare-coworking');
    expect(four.variants).toEqual({ highlight: 'four' });
    expect((four.props.planFour as { name: string }).name).toBeTruthy();
    expect(compare('Compare our 4 plans in a pricing table')!.id).toBe('pricing-compare-coworking');
    // Without a four in the request the three-plan example stays first, memberships and tiers included.
    expect(compare('Compare our cleaning packages feature by feature')!.id).toBe('pricing-compare-cleaning');
    expect(compare('Compare our three membership tiers feature by feature')!.id).toBe('pricing-compare-cleaning');
  });
});

describe('the page tool’s compact form for a fine-tuned model (#5494)', () => {
  type Sections = {
    properties: {
      slug: { description: string };
      translationOf?: unknown;
      sections: { items: { oneOf?: unknown[]; properties?: { componentId: { enum: string[] }; slots?: unknown } } };
    };
  };
  const upsert = (run: { tools: ToolDefinition[] }) =>
    run.tools.find((t) => t.name === 'upsert_page_with_sections')!.parameters as Sections;
  /** The compact form's one shape, or else closed branches, at least one of them. */
  const compact = (run: { tools: ToolDefinition[] }) => {
    const { oneOf } = upsert(run).properties.sections.items;
    if (oneOf) expect(oneOf.length).toBeGreaterThan(0);
    return !oneOf;
  };
  const PROFILES: Array<[string, Pick<ModelCapabilities, 'toolCalling' | 'contextWindowTokens' | 'prompt'>, boolean, boolean]> = [
    // [name, capabilities, compact in a page run, compact in a site run]
    ['the free SiteOrigin tier', siteOriginCapabilities(), true, true],
    ['a tuned local model, native in 16K', { toolCalling: 'native', contextWindowTokens: 16_384, prompt: 'minimal' }, true, true],
    [
      'a tuned local model, native in a large window',
      { toolCalling: 'native', contextWindowTokens: 131_072, prompt: 'minimal' },
      true,
      true
    ],
    [
      'a tuned local model, constrained in 16K',
      { toolCalling: 'constrained-json', contextWindowTokens: 16_384, prompt: 'minimal' },
      false,
      false
    ],
    ['a general model, native in 16K', { toolCalling: 'native', contextWindowTokens: 16_384, prompt: 'full' }, true, true],
    ['a general model, native in 32K', { toolCalling: 'native', contextWindowTokens: 32_768, prompt: 'full' }, false, false],
    ['a general model, native in 64K', { toolCalling: 'native', contextWindowTokens: 65_536 }, false, false],
    ['a frontier model', { toolCalling: 'native', contextWindowTokens: 400_000, prompt: 'full' }, false, false]
  ];

  it.each(PROFILES)('gives %s the right sections shape in a page and a site run', (_, capabilities, page, site) => {
    const state = createStarterState('business', 'Test', false);
    const base = { state, codeEnabled: false, definitionOps: false, selection: null, capabilities };
    for (const groups of [{}, { blockRequest: true, shopRequest: true }]) {
      const pageRun = toolsForRun({ ...base, ...groups, page: { route: '/' } });
      const siteRun = toolsForRun({ ...base, ...groups });
      expect(pageRun.mode).toBe('page');
      expect(compact(pageRun), `page ${JSON.stringify(groups)}`).toBe(page);
      expect(compact(siteRun), `site ${JSON.stringify(groups)}`).toBe(site);
      // A page run still builds only its own page; a site run may link a translation.
      expect(upsert(pageRun).properties.slug.description).toContain('/');
      expect(upsert(pageRun).properties.translationOf).toBeUndefined();
      expect(upsert(siteRun).properties.translationOf).toBeDefined();
    }
  });

  it('names the blocks and the shop sections a compact page tool takes once each group is open', () => {
    const state = createStarterState('business', 'Test', false);
    const base = { state, codeEnabled: false, definitionOps: false, selection: null, capabilities: siteOriginCapabilities() };
    const commerce = listThemes()[0]
      .components.map((c) => c.componentId)
      .filter((id) => catalogueComponent(state.site.themeId, id)?.category === 'commerce');
    const shopSections = ['shop.product-card', 'shop.collection-grid'];
    for (const id of shopSections) expect(commerce).toContain(id);
    const items = (groups: { blockRequest?: boolean; shopRequest?: boolean }, page?: { route: string }) => {
      const sections = upsert(toolsForRun({ ...base, ...groups, page })).properties.sections.items;
      expect(sections.oneOf).toBeUndefined();
      return sections.properties as {
        componentId: { enum: string[] };
        slots?: { additionalProperties: { items: { properties: { componentId: { enum: string[] } } } } };
      };
    };
    for (const page of [undefined, { route: '/' }]) {
      const closed = items({}, page);
      expect(closed.slots, 'no blocks asked for').toBeUndefined();
      expect(closed.componentId.enum.filter((id) => commerce.includes(id))).toEqual([]);
      // Blocks alone: the slots, typed by the site's blocks, and still no shop sections.
      const blocks = items({ blockRequest: true }, page);
      expect(blocks.slots!.additionalProperties.items.properties.componentId.enum.length).toBeGreaterThan(0);
      expect(blocks.componentId.enum.filter((id) => commerce.includes(id))).toEqual([]);
      // The shop alone: its sections (its blocks go in slots, not among the sections), and no slots.
      const shop = items({ shopRequest: true }, page);
      expect(shop.slots).toBeUndefined();
      expect(shop.componentId.enum).toEqual(expect.arrayContaining(shopSections));
    }
  });

  it('tells a run whose compact page tool takes blocks to place them in its slots', async () => {
    const { systemPrompt } = await import('@agent/orchestrator-prompts');
    const state = createStarterState('business', 'Test', false);
    // A tuned model in a large window: the full instructions' block guidance, beside the compact page tool.
    const capabilities = { toolCalling: 'native' as const, contextWindowTokens: 131_072, prompt: 'minimal' as const };
    const base = { state, codeEnabled: false, definitionOps: false, selection: null, capabilities };
    const slots = "upsert_page_with_sections places it in a section's slots";
    const run = toolsForRun({ ...base, blockRequest: true });
    expect(run.focused).toBe(false);
    expect(compact(run)).toBe(true);
    expect(systemPrompt(state, run, 'the site')).toContain(slots);
    expect(systemPrompt(state, toolsForRun(base), 'the site')).not.toContain(slots);
  });
});

describe('sections only a full run lists (fullListingOnly)', () => {
  type Listing = {
    properties: {
      sections: {
        items: {
          oneOf: Array<{
            properties: {
              componentId: { enum: string[] };
              variant?: { enum: string[] };
              variants?: { properties: Record<string, { enum: string[] }> };
            };
          }>;
          properties?: { componentId: { enum: string[] } };
        };
      };
    };
  };
  /**
   * The sections a page tool offers: one branch each, or in its compact form (#3862) the one shape's componentIds. The
   * site theme's and the project's, each typed by its componentId: not the one branch for another theme's (#3801).
   */
  const listed = (schema: unknown) => {
    const items = (schema as Listing).properties.sections.items;
    return items.oneOf
      ? items.oneOf.filter((o) => !('packId' in o.properties)).map((o) => o.properties.componentId.enum[0])
      : items.properties!.componentId.enum;
  };
  const pageTool = (tools: ToolDefinition[]) => tools.find((t) => t.name === 'upsert_page_with_sections')!.parameters;
  const local = { toolCalling: 'constrained-json' as const, contextWindowTokens: 16000 };
  const smallNative = { toolCalling: 'native' as const, contextWindowTokens: 8000 };
  const cloud = { toolCalling: 'native' as const, contextWindowTokens: 400000 };

  it('leaves the marked sections out of a small model’s page tool and offers them to a full run', () => {
    const state = createStarterState('business', 'Test', false);
    const marked = listThemes()[0]
      .components.filter((c) => c.fullListingOnly)
      .map((c) => c.componentId);
    expect(marked).toEqual(expect.arrayContaining(['content.steps-media', 'tabs.showcase', 'pricing.toggle', 'layout.split']));
    const base = { state, codeEnabled: false, definitionOps: false, selection: null };
    for (const capabilities of [local, smallNative]) {
      for (const page of [null, { route: '/' }]) {
        const offered = listed(pageTool(toolsForRun({ ...base, capabilities, page }).tools));
        expect(offered, `${capabilities.toolCalling} ${page ? 'page' : 'site'}`).toContain('features.grid');
        for (const id of marked) expect(offered, `${capabilities.toolCalling} ${page ? 'page' : 'site'}`).not.toContain(id);
      }
    }
    // A window too small for the request beside the general tools narrows a large model's run the same way.
    const narrowed = listed(pageTool(toolsForRun({ ...base, capabilities: cloud, focused: true }).tools));
    for (const id of marked) expect(narrowed).not.toContain(id);
    for (const page of [null, { route: '/' }]) {
      const offered = listed(pageTool(toolsForRun({ ...base, capabilities: cloud, page }).tools));
      for (const id of marked) expect(offered).toContain(id);
    }
    expect(listed(upsertToolSchema(state))).toEqual(expect.arrayContaining(marked));
  });

  it.each(['content.steps-media', 'tabs.showcase', 'pricing.toggle', 'layout.split'])(
    'offers the marked %s to a small model once the project has it',
    (id) => {
      const state = createStarterState('business', 'Test', false);
      expect(listed(upsertToolSchema(state, undefined, true))).not.toContain(id);
      const def = structuredClone(catalogueComponent(state.site.themeId, id)!);
      state.components[def.id] = def;
      expect(listed(upsertToolSchema(state, undefined, true))).toContain(id);
    }
  );

  it('drops a marked layout option from a small model’s choices, never its axis default', () => {
    const state = createStarterState('business', 'Test', false);
    const layouts = (schema: unknown) =>
      (schema as Listing).properties.sections.items.oneOf.find((o) => o.properties.componentId.enum[0] === 'features.grid')!.properties
        .variants!.properties.layout.enum;
    // The theme's pinned heading is one: a full run offers it, a small model's page tool does not.
    expect(layouts(upsertToolSchema(state))).toContain('sticky-split');
    expect(layouts(upsertToolSchema(state, undefined, true))).toEqual(['default', 'two-columns', 'four-columns']);
    const grid = structuredClone(catalogueComponent(state.site.themeId, 'features.grid')!);
    grid.variantAxes!.layout.options['four-columns'] = { ...grid.variantAxes!.layout.options['four-columns'], fullListingOnly: true };
    grid.variantAxes!.layout.options.default = { ...grid.variantAxes!.layout.options.default, fullListingOnly: true };
    state.components[grid.id] = grid;
    expect(layouts(upsertToolSchema(state, undefined, true))).not.toContain('four-columns');
    expect(layouts(upsertToolSchema(state, undefined, true))).toContain('default');
    expect(layouts(upsertToolSchema(state))).toContain('four-columns');
    // The definition itself keeps the option.
    expect(Object.keys(state.components[grid.id].variantAxes!.layout.options)).toContain('four-columns');
  });

  it.each([
    ['content.steps-media', 'Explain how it works in steps: our process'],
    ['tabs.showcase', 'A tabbed showcase of our services'],
    ['pricing.toggle', 'Monthly and annual subscription pricing with a billing switch']
  ])('shows a small model no worked example of %s, which its page tool leaves out', (id, ask) => {
    const state = createStarterState('business', 'Test', false);
    expect(retrieveExamples(state, ask).map((e) => e.componentId)).toContain(id);
    expect(retrieveExamples(state, ask, 3, true).map((e) => e.componentId)).not.toContain(id);
  });
});

describe('read_component and installed theme components', () => {
  it('describes a theme component as the project has it installed, so an older copy offers no heading level', async () => {
    const { executeTool } = await import('@agent/tools');
    const s = createStarterState('business', 'Test Studio', false);
    const host = { state: () => s, revision: () => 1 } as unknown as Parameters<typeof executeTool>[2];
    const read = async () =>
      JSON.stringify((await executeTool('read_component', JSON.stringify({ componentId: 'hero.centered' }), host, 'c1')).content);
    // Not installed yet: the theme's own definition, which a placement would install.
    expect(await read()).toContain('headingLevel');
    const old = structuredClone(catalogueComponent('foundation', 'hero.centered')!);
    delete old.properties.headingLevel;
    s.components[old.id] = old;
    const installed = JSON.parse(await read()) as {
      properties: Record<string, unknown>;
      themeUpdate?: { status: string; newVersionAdds: { properties: Record<string, unknown> } };
    };
    expect(installed.properties).not.toHaveProperty('headingLevel');
    // The newer version's heading level is named apart, as what an update would add (#692): held, since this copy
    // was put in place without the lock that says it is the theme's own.
    expect(installed.themeUpdate?.status).toBe('held');
    expect(installed.themeUpdate?.newVersionAdds.properties).toHaveProperty('headingLevel');
  });

  describe('componentIds, several contracts in one read', () => {
    const setupBatch = async () => {
      const { executeTool } = await import('@agent/tools');
      const s = createStarterState('business', 'Test Studio', false);
      const host = { state: () => s, revision: () => 1 } as unknown as Parameters<typeof executeTool>[2];
      const run = async (args: Record<string, unknown>) => executeTool('read_component', JSON.stringify(args), host, 'cb');
      return { s, run };
    };
    type Entry = { componentId: string; error?: string; properties?: unknown };

    it('returns each contract in the order named, the same one a single read gives', async () => {
      const { run } = await setupBatch();
      const batch = await run({ componentIds: ['hero.centered', 'features.grid'] });
      const single = await run({ componentId: 'features.grid' });
      const { components } = batch.content as unknown as { components: Entry[] };
      expect(components.map((c) => c.componentId)).toEqual(['hero.centered', 'features.grid']);
      const { ok: _ok, revision: _revision, ...contract } = single.content as unknown as Record<string, unknown>;
      expect(components[1]).toEqual({ componentId: 'features.grid', ...contract });
      expect(components[0].properties).toBeDefined();
    });

    it('reports an unknown ID beside the valid ones without failing them', async () => {
      const { run } = await setupBatch();
      const batch = await run({ componentIds: ['hero.centered', 'no.such', 'hero.centered'] });
      expect(batch.ok).toBe(true);
      const { components } = batch.content as unknown as { components: Entry[] };
      expect(components).toHaveLength(2);
      expect(components[0].error).toBeUndefined();
      expect(components[1]).toMatchObject({ componentId: 'no.such', error: expect.stringContaining('not found') });
    });

    it('reads another theme through packId, and names an uninstalled one for every ID', async () => {
      const { run, s } = await setupBatch();
      const same = await run({ componentIds: ['hero.centered'], packId: s.site.themeId });
      expect((same.content as unknown as { components: Entry[] }).components[0].error).toBeUndefined();
      const gone = await run({ componentIds: ['hero.centered'], packId: 'nope-theme' });
      expect(gone.ok).toBe(true);
      expect((gone.content as unknown as { components: Entry[] }).components[0].error).toContain('is not installed');
    });

    it('is refused beside a single read or a structure read, and over eight IDs', async () => {
      const { run } = await setupBatch();
      for (const extra of [
        { componentId: 'hero.centered' },
        { definitionId: 'x' },
        { structure: true },
        { section: 'css' },
        { offset: 1 },
        { placement: 'n' }
      ]) {
        const r = await run({ componentIds: ['hero.centered'], ...extra });
        expect(r.ok, JSON.stringify(extra)).toBe(false);
      }
      expect((await run({ componentIds: Array.from({ length: 9 }, (_, i) => `c${i}`) })).ok).toBe(false);
    });

    it('holds the contracts that fit one result and names the rest', async () => {
      const { run, s } = await setupBatch();
      const ids = Object.values(s.components)
        .map((c) => c.componentId)
        .filter((id): id is string => !!id)
        .slice(0, 8);
      const batch = await run({ componentIds: ids });
      const content = batch.content as unknown as { components: Entry[]; notRead?: { count: number } };
      expect(JSON.stringify(content).length).toBeLessThan(MAX_RESULT_CHARS);
      expect(content.components.length + (content.notRead?.count ?? 0)).toBe(new Set(ids).size);
      expect(content.components.length).toBeGreaterThan(0);
      // The starter's eight contracts are well over what one batch returns, so the rest are counted, not cut.
      expect(content.notRead?.count).toBeGreaterThan(0);
    });
  });
});

describe('tone and layout in one call (#132)', () => {
  const focused = { contextWindowTokens: 8000, maxOutputTokens: 2000, toolCalling: 'constrained-json' as const };
  const gridOn = (s: ProjectState, route: string) => {
    const p = pageAt(s, route)!;
    return p.rootIds.map((id) => p.nodes[id] as InstanceNode).find((n) => s.components[n.definitionId]?.componentId === 'features.grid')!;
  };
  const items = [{ icon: 'leaf', title: 'Care', description: 'Weekly visits.' }];

  it('places and updates a section with tone and layout set together by the page tool', async () => {
    const { session, adapter, run } = await setup([
      () => [
        call('v1', 'upsert_page_with_sections', {
          slug: 'care',
          title: 'Care',
          sections: [
            { componentId: 'features.grid', variants: { tone: 'muted', layout: 'two-columns' }, props: { heading: 'Care', items } }
          ]
        })
      ],
      (req) => {
        expect(lastResult(req).ok).toBe(true);
        // The one call set both axes as it placed the section.
        expect(gridOn(session.state, '/care/').variants).toEqual({ tone: 'muted', layout: 'two-columns' });
        return [
          call('v2', 'upsert_page_with_sections', {
            slug: 'care',
            sections: [{ componentId: 'features.grid', variants: { layout: 'four-columns' } }]
          })
        ];
      },
      (req) => {
        expect(lastResult(req).ok).toBe(true);
        // A variant on one axis and a different choice for the same axis are refused together, before anything lands.
        return [
          call('v3', 'upsert_page_with_sections', {
            slug: 'care',
            sections: [{ componentId: 'features.grid', variant: 'inverse', variants: { tone: 'muted', layout: 'six-columns' } }]
          })
        ];
      },
      () => finish()
    ]);
    await run('Add a Care page with a muted two-column grid, then make it four columns');
    expect(gridOn(session.state, '/care/').variants).toEqual({ tone: 'muted', layout: 'four-columns' });
    const refused = lastResult(adapter.requests[3]);
    expect(refused.error.code).toBe('VALIDATION_FAILED');
    expect(refused.error.details.fields.map((f: { field: string }) => f.field)).toEqual([
      'sections[0].variants.tone',
      'sections[0].variants.layout'
    ]);
    // The tool offers one closed choice per axis.
    const schema = upsertToolSchema(session.state) as {
      properties: {
        sections: {
          items: {
            oneOf: Array<{
              properties: Record<string, { properties?: Record<string, { enum?: string[] }>; additionalProperties?: boolean }>;
            }>;
          };
        };
      };
    };
    const grid = schema.properties.sections.items.oneOf.find((o) => JSON.stringify(o.properties.componentId).includes('"features.grid"'))!;
    expect(grid.properties.variants.additionalProperties).toBe(false);
    expect(grid.properties.variants.properties!.layout.enum).toEqual(['default', 'two-columns', 'four-columns', 'sticky-split']);
    expect(grid.properties.variants.properties!.tone.enum).toContain('muted');
  });

  it('sets tone and layout of the selected section in one selection call', async () => {
    const { session, adapter, run } = await setup(
      [() => [call('s1', 'update_selected_props', { variants: { tone: 'inverse', layout: 'two-columns' } })], () => finish()],
      focused
    );
    const grid = gridOn(session.state, '/');
    const page = pageAt(session.state, '/')!;
    await run('Make this dark with two columns', { owner: { kind: 'page', id: page.id }, instancePath: [], nodeId: grid.id });
    expect(gridOn(session.state, '/').variants).toEqual({ tone: 'inverse', layout: 'two-columns' });
    const tool = adapter.requests[0].tools.find((t) => t.name === 'update_selected_props')!.parameters as {
      properties: Record<string, { properties?: Record<string, { enum?: string[] }> }>;
    };
    expect(Object.keys(tool.properties.variants.properties!)).toEqual(['tone', 'layout']);
  });
});

describe('reading long rich text whole (#132)', () => {
  const focused = { contextWindowTokens: 8000, maxOutputTokens: 2000, toolCalling: 'constrained-json' as const };
  /** Paragraphs with bold, italic and a page link, at least `chars` long, ending in a word found nowhere else. */
  const longBody = (chars: number) => {
    const out: string[] = [];
    for (let i = 0; out.join('\n\n').length < chars; i++)
      out.push(
        `Paragraph ${i} keeps the studio's story going with **bold ${i}**, *quiet ${i}* and a [visit to About](/about/) in the middle of it.`
      );
    out.push('The very last line ends with the unique tail TAILWORD.');
    return out.join('\n\n');
  };
  const place = async (session: ProjectSession, body: string) => {
    const home = pageAt(session.state, '/')!;
    const r = await session.apply(
      {
        operations: [
          { type: 'node.insert', owner: { kind: 'page', id: home.id }, componentId: 'content.text', props: { heading: 'Our story', body } }
        ]
      },
      { label: 'Add story', source: 'user' }
    );
    expect(r.ok).toBe(true);
    const page = pageAt(session.state, '/')!;
    return page.rootIds
      .map((id) => page.nodes[id] as InstanceNode)
      .find((n) => session.state.components[n.definitionId]?.componentId === 'content.text')!;
  };

  it('edits a 5,000-character field near its end without losing anything else (#132)', async () => {
    let text = '';
    let node = { id: '' } as InstanceNode;
    let owner = { kind: 'page' as const, id: '' };
    // Reads every part the tool returns, in order, then writes the whole value back with one word changed.
    const step = (req: CanonicalModelRequest): ModelEvent[] => {
      const last = req.items.at(-1);
      if (last?.kind === 'tool_result' && last.name === 'update_selected_props') return finish('Changed the last word.');
      if (last?.kind === 'tool_result' && last.name === 'inspect_element') {
        const part = JSON.parse(last.content);
        expect(part.start).toBe(text.length);
        text += part.text;
        if (part.next !== null)
          return [call(`r${part.next}`, 'inspect_element', { owner, nodeId: node.id, prop: 'body', offset: part.next })];
        return [call('w', 'update_selected_props', { props: { body: text.replace('TAILWORD', 'CHANGED') } })];
      }
      return [call('r0', 'inspect_element', { owner, nodeId: node.id, prop: 'body' })];
    };
    const { session, adapter, run } = await setup(
      Array.from({ length: 6 }, () => step),
      focused
    );
    const body = longBody(5000);
    node = await place(session, body);
    owner = { kind: 'page', id: pageAt(session.state, '/')!.id };
    const before = structuredClone(node.props.body) as Array<{ type: string; spans: Array<{ text: string }> }>;
    expect(JSON.stringify(before).length).toBeGreaterThan(5000);
    const { result } = await run('Change the last word of this text', { owner, instancePath: [], nodeId: node.id });
    expect(result?.status).toBe('completed');
    // The selection shows only a preview of the body, and the run is offered the read that returns it whole.
    expect(adapter.requests[0].tools.map((t) => t.name)).toContain('inspect_element');
    expect((adapter.requests[0].items.at(-1) as { text: string }).text).toMatch(/"truncated":\s*true/);
    expect((adapter.requests[0].items.at(-1) as { text: string }).text).toContain('Read it whole with inspect_element');
    const expected = structuredClone(before);
    const tail = expected.at(-1)!.spans.at(-1)!;
    tail.text = tail.text.replace('TAILWORD', 'CHANGED');
    const after = (pageAt(session.state, '/')!.nodes[node.id] as InstanceNode).props.body;
    expect(after).toEqual(expected);
  });

  it('reads a field longer than one part in parts that join to the whole value, and refuses a bad item or field', async () => {
    const { executeTool } = await import('@agent/tools');
    const { session } = await setup([]);
    const body = longBody(18000);
    const node = await place(session, body);
    const owner = { kind: 'page' as const, id: pageAt(session.state, '/')!.id };
    const host = { state: () => session.state, revision: () => session.revision } as unknown as Parameters<typeof executeTool>[2];
    const read = async (args: Record<string, unknown>) =>
      executeTool('inspect_element', JSON.stringify({ owner, nodeId: node.id, ...args }), host, 'c');
    let text = '';
    let offset: number | null = 0;
    let parts = 0;
    while (offset !== null) {
      const r = await read({ prop: 'body', offset });
      expect(r.ok).toBe(true);
      const c = r.content as unknown as { text: string; next: number | null; total: number; format: string };
      expect(c.format).toBe('markdown');
      expect(JSON.stringify(c).length).toBeLessThan(24000);
      text += c.text;
      offset = c.next;
      parts++;
    }
    expect(parts).toBeGreaterThan(1);
    // The parts are the same Markdown the tools accept: written back, it is the stored text exactly.
    const { normalizeRichText } = await import('@engine/values');
    expect(normalizeRichText(text, session.state, 'Text')).toEqual((pageAt(session.state, '/')!.nodes[node.id] as InstanceNode).props.body);
    expect((await read({ prop: 'nope' })).ok).toBe(false);
    expect((await read({ prop: 'heading', itemId: 'x', field: 'y' })).ok).toBe(false);
    expect((await read({ itemId: 'x' })).ok).toBe(false);
    expect(((await read({ prop: 'heading' })).content as unknown as { text: string }).text).toBe('Our story');
  });
});

describe('a selected part or placement scopes the run (#132)', () => {
  const focused = { contextWindowTokens: 8000, maxOutputTokens: 2000, toolCalling: 'constrained-json' as const };
  const home = (s: ProjectState) => pageAt(s, '/')!;
  const nodeAt = (s: ProjectState, i: number) => home(s).nodes[home(s).rootIds[i]] as InstanceNode;

  it('changes only the selected heading of a section, and asks before anything else in it', async () => {
    const asked: string[] = [];
    const { session, adapter, run, answers } = await setup(
      [
        () => [call('h1', 'update_selected_props', { props: { heading: 'A sharper headline' } })],
        () => [call('h2', 'update_selected_props', { props: { heading: 'Never this', lead: 'Outside the heading' } })],
        () => [
          call('h3', 'style_selected_element', { partId: 'root', scope: 'base', styles: [{ property: 'paddingBlock', value: '1rem' }] })
        ],
        () => [call('h4', 'update_selected_props', { variant: 'muted' })],
        (req) => {
          asked.push(lastResult(req).error?.message ?? '');
          return [call('h5', 'request_wider_scope', { question: 'This needs the whole section. OK?' })];
        },
        // After the user's no, the run is still limited to the heading.
        () => [call('h6', 'update_selected_props', { props: { lead: 'Still outside the heading' } })],
        () => finish('Changed the headline; the rest stays as it is.')
      ],
      focused,
      'business',
      (s) => void designOnHome(s, HERO_DESIGN, 0)
    );
    answers.push('No, only change the selection');
    const hero = nodeAt(session.state, 0);
    const before = structuredClone(hero);
    const { result } = await run('Rewrite this headline and make the section muted', {
      owner: { kind: 'page', id: home(session.state).id },
      instancePath: [hero.id],
      nodeId: 'heading',
      partId: 'heading'
    });
    expect(result?.status).toBe('completed');
    // The small tool offers only what the heading shows.
    const tool = adapter.requests[0].tools.find((t) => t.name === 'update_selected_props')!.parameters as {
      properties: { props: { properties: Record<string, unknown> }; variant?: unknown };
    };
    expect(Object.keys(tool.properties.props.properties)).toContain('heading');
    expect(Object.keys(tool.properties.props.properties)).not.toContain('lead');
    expect(tool.properties.variant).toBeUndefined();
    expect((tool.properties as Record<string, unknown>).variants).toBeUndefined();
    // The model asked to widen, and the user's no kept the run on the heading.
    expect(answers).toHaveLength(0);
    for (const i of [2, 3, 4, 6]) {
      const r = lastResult(adapter.requests[i]);
      expect(r.error?.code, `call ${i}`).toBe('SCOPE_MISMATCH');
      expect(r.error?.message, `call ${i}`).toContain('request_wider_scope');
    }
    expect(asked[0]).toMatch(/changes more of the selection than the selected part/);
    const after = nodeAt(session.state, 0);
    expect(after.props.heading).toBe('A sharper headline');
    expect({ ...after.props, heading: before.props.heading }).toEqual(before.props);
    expect(after.variants).toEqual(before.variants);
    expect(after.overrides).toEqual(before.overrides);
  });

  it('changes only the selected card: its own fields and its style, never another card, in one batch or after', async () => {
    let poetry = '';
    let other = '';
    let afterRefused: { revision: number; grid: InstanceNode } | null = null;
    const owner = () => ({ kind: 'page', id: home(session.state).id });
    const gridId = () => nodeAt(session.state, 2).id;
    const { session, adapter, run } = await setup(
      [
        // A valid style for the selected card and a title for another card: neither lands.
        () => [
          call('c1', 'apply_operations', {
            expectedRevision: session.revision,
            operations: [
              {
                type: 'node.setStyle',
                owner: owner(),
                nodeId: gridId(),
                partId: 'card',
                itemId: poetry,
                scope: 'base',
                property: 'background',
                value: '#dbeeff'
              },
              {
                type: 'instance.setProp',
                owner: owner(),
                nodeId: gridId(),
                prop: 'items',
                itemId: other,
                field: 'title',
                value: 'Not this one'
              }
            ]
          })
        ],
        () => {
          afterRefused = { revision: session.revision, grid: structuredClone(nodeAt(session.state, 2)) };
          return [
            call('c2', 'apply_operations', {
              expectedRevision: session.revision,
              operations: [
                {
                  type: 'node.setStyle',
                  owner: owner(),
                  nodeId: gridId(),
                  partId: 'card',
                  itemId: other,
                  scope: 'base',
                  property: 'background',
                  value: '#ffeedd'
                }
              ]
            })
          ];
        },
        () => [
          call('c3', 'apply_operations', {
            expectedRevision: session.revision,
            operations: [{ type: 'instance.listInsert', owner: owner(), nodeId: gridId(), prop: 'items' }]
          })
        ],
        // An empty item ID would replace the whole list.
        () => [
          call('c4', 'apply_operations', {
            expectedRevision: session.revision,
            operations: [{ type: 'instance.setProp', owner: owner(), nodeId: gridId(), prop: 'items', itemId: '', value: [] }]
          })
        ],
        () => [
          call('c5', 'apply_operations', {
            expectedRevision: session.revision,
            operations: [
              {
                type: 'instance.setProp',
                owner: owner(),
                nodeId: gridId(),
                prop: 'items',
                itemId: poetry,
                field: 'title',
                value: 'Poetry night'
              },
              {
                type: 'node.setStyle',
                owner: owner(),
                nodeId: gridId(),
                partId: 'card',
                itemId: poetry,
                scope: 'base',
                property: 'background',
                value: '#dbeeff'
              }
            ]
          })
        ],
        // The style every card shares is not the selected card's alone.
        () => [
          call('c6', 'apply_operations', {
            expectedRevision: session.revision,
            operations: [
              { type: 'node.setStyle', owner: owner(), nodeId: gridId(), partId: 'card', scope: 'base', property: 'radius', value: '0px' }
            ]
          })
        ],
        () => finish('Renamed and coloured this card.')
      ],
      {},
      'business',
      (s) => void designOnHome(s, CARDS_DESIGN, 2)
    );
    const grid = nodeAt(session.state, 2);
    const items = grid.props.items as ListItem[];
    poetry = items[1].id;
    other = items[0].id;
    const def = session.state.components[grid.definitionId];
    const before = structuredClone(grid);
    const revision = session.revision;
    await run('Rename this card and make it pale blue', {
      owner: { kind: 'page', id: home(session.state).id },
      instancePath: [grid.id],
      nodeId: def.parts.card.nodeId,
      partId: 'card',
      itemPath: [poetry]
    });
    for (const i of [1, 2, 3, 4, 6]) expect(lastResult(adapter.requests[i]).error?.code, `call ${i}`).toBe('SCOPE_MISMATCH');
    // Nothing of the refused batch landed, not even its allowed first operation.
    expect(afterRefused).toEqual({ revision, grid: before });
    expect(lastResult(adapter.requests[5]).ok).toBe(true);
    const after = nodeAt(session.state, 2);
    const afterItems = after.props.items as ListItem[];
    expect(afterItems).toHaveLength(items.length);
    expect(afterItems[0]).toEqual(items[0]);
    expect(afterItems[1].title).toBe('Poetry night');
    expect(after.overrides).toEqual(before.overrides);
    expect(after.itemOverrides).toEqual({ card: { list: 'items', items: { [poetry]: { base: { background: '#dbeeff' } } } } });
  });

  it('asks before an edit inside a definition changes a default that other placements show', async () => {
    let defId = '';
    let defaultWhenAsked: unknown;
    const { session, adapter, run, answers } = await setup(
      [
        () => [
          call('d1', 'apply_operations', {
            expectedRevision: session.revision,
            operations: [
              { type: 'node.setContent', owner: { kind: 'component', id: defId }, nodeId: 'heading', field: 'text', value: 'A new default' }
            ]
          })
        ],
        (req) => {
          expect(lastResult(req).error?.code).toBe('SCOPE_MISMATCH');
          defaultWhenAsked = (session.state.components[defId].properties.heading as { default: unknown }).default;
          return [
            call('d2', 'request_clarification', {
              question: 'This changes the heading every placement without its own shows. OK?',
              widenScope: true
            })
          ];
        },
        () => [
          call('d3', 'apply_operations', {
            expectedRevision: session.revision,
            operations: [
              { type: 'node.setContent', owner: { kind: 'component', id: defId }, nodeId: 'heading', field: 'text', value: 'A new default' }
            ]
          })
        ],
        () => finish('Changed the default heading.')
      ],
      {},
      'business',
      (s) => {
        // A hero of the project's own, placed twice: once with its own heading, once showing the default.
        const own = designOnHome(s, HERO_DESIGN, 0);
        own.props.heading = 'Our own heading';
        defId = own.definitionId;
        const about = Object.values(s.pages).find((p) => p.route === '/about/')!;
        const { nodeId } = applyOperation(s, {
          type: 'node.insert',
          owner: { kind: 'page', id: about.id },
          definitionId: defId,
          index: 0
        }) as { nodeId: string };
        delete (about.nodes[nodeId] as InstanceNode).props.heading;
      }
    );
    const def = () => session.state.components[defId];
    const before = (def().properties.heading as { default: unknown }).default;
    const ownHeading = (pageAt(session.state, '/')!.nodes[pageAt(session.state, '/')!.rootIds[0]] as InstanceNode).props.heading;
    answers.push('Yes, allow changes across the whole site');
    await run('Change the default heading', { owner: { kind: 'component', id: defId }, instancePath: [], nodeId: 'heading' });
    expect(lastResult(adapter.requests[1]).error?.message).toMatch(/changes the default of the "heading" property/);
    expect(defaultWhenAsked).toBe(before);
    expect(lastResult(adapter.requests[3]).ok).toBe(true);
    expect((def().properties.heading as { default: unknown }).default).toBe('A new default');
    // The placement with its own heading keeps it; the one showing the default shows the new one.
    const placements = Object.values(session.state.pages)
      .flatMap((p) => Object.values(p.nodes))
      .filter((n): n is InstanceNode => n.kind === 'instance' && n.definitionId === defId);
    expect(placements).toHaveLength(2);
    expect(placements.filter((n) => Object.hasOwn(n.props, 'heading')).map((n) => n.props.heading)).toHaveLength(1);
    expect(placements.find((n) => Object.hasOwn(n.props, 'heading'))!.props.heading).toBe(ownHeading);
    expect(defaultWhenAsked).not.toBe('A new default');
  });
});

describe('values sent back as they were read (#132)', () => {
  const focused = { contextWindowTokens: 8000, maxOutputTokens: 2000, toolCalling: 'constrained-json' as const };
  const onHome = (s: ProjectState, componentId: string) => {
    const p = pageAt(s, '/')!;
    return p.rootIds.map((id) => p.nodes[id] as InstanceNode).find((n) => s.components[n.definitionId]?.componentId === componentId)!;
  };

  it('matches rows by id, not position, and gives an id sent twice to its first row only', async () => {
    let sent: Array<Record<string, unknown>> = [];
    const { session, adapter, run } = await setup(
      [
        () => {
          sent = (onHome(session.state, 'features.grid').props.items as ListItem[]).map((i) => ({
            id: i.id,
            icon: i.icon,
            title: i.title
          }));
          // Reordered, each retired icon sent back with its own row.
          return [
            call('r1', 'upsert_page_with_sections', {
              slug: 'home',
              sections: [{ componentId: 'features.grid', props: { items: [sent[1], sent[0], ...sent.slice(2)] } }]
            })
          ];
        },
        () => [
          call('r2', 'upsert_page_with_sections', {
            slug: 'home',
            sections: [{ componentId: 'features.grid', props: { items: [sent[0], { ...sent[0], title: 'Copy' }, ...sent.slice(1)] } }]
          })
        ],
        () => finish()
      ],
      {},
      'business',
      (s) => {
        const items = onHome(s, 'features.grid').props.items as ListItem[];
        items[0].icon = 'flux-capacitor';
        items[1].icon = 'warp-drive';
      }
    );
    await run('Swap the first two cards');
    expect(lastResult(adapter.requests[1]).ok).toBe(true);
    const order = (onHome(session.state, 'features.grid').props.items as ListItem[]).map((i) => [i.id, i.icon]);
    expect(order.slice(0, 2)).toEqual([
      [sent[1].id, 'warp-drive'],
      [sent[0].id, 'flux-capacitor']
    ]);
    // The second row reusing the first row's id is a new card: its retired icon is refused by its own field.
    expect(lastResult(adapter.requests[2]).error.details.fields.map((f: { field: string }) => f.field)).toEqual([
      'sections[0].props.items[1].icon'
    ]);
  });

  it('keeps a link to a removed page and a picture whose file is gone when a string-typed tool sends them back', async () => {
    const { session, adapter, run } = await setup(
      [
        () => {
          const hero =
            onHome(session.state, 'hero.split') ??
            (pageAt(session.state, '/')!.nodes[pageAt(session.state, '/')!.rootIds[0]] as InstanceNode);
          const image = hero.props.image as { assetId: string; alt: string };
          return [
            call('k1', 'update_selected_props', {
              props: { heading: 'New headline', primaryLink: 'pg_gone', image: { assetId: image.assetId, alt: image.alt } }
            })
          ];
        },
        // An explicit setting is what the sender means: it is not swapped for the stored one.
        () => [call('k2', 'update_selected_props', { props: { image: { assetId: 'a_gone', alt: 'Kitchen', decorative: false } } })],
        () => finish()
      ],
      focused,
      'business',
      (s) => {
        const p = s.pages[s.site.homePageId];
        const hero = p.nodes[p.rootIds[0]] as InstanceNode;
        hero.props.primaryLink = { type: 'page', target: 'pg_gone' };
        hero.props.image = { assetId: 'a_gone', alt: 'Kitchen', decorative: true };
      }
    );
    const home = pageAt(session.state, '/')!;
    await run('Sharpen the headline', { owner: { kind: 'page', id: home.id }, instancePath: [], nodeId: home.rootIds[0] });
    expect(lastResult(adapter.requests[1]).ok).toBe(true);
    const hero = pageAt(session.state, '/')!.nodes[home.rootIds[0]] as InstanceNode;
    expect(hero.props).toMatchObject({
      heading: 'New headline',
      primaryLink: { type: 'page', target: 'pg_gone' },
      image: { assetId: 'a_gone', alt: 'Kitchen', decorative: true }
    });
    expect(lastResult(adapter.requests[2]).error.details.fields?.map((f: { field: string }) => f.field)).toEqual(['props.image']);
  });

  it('checks a page-list card sent with a route against the card the write merges it with', async () => {
    let aboutId = '';
    const { session, adapter, run } = await setup(
      [
        () => [
          call('p1', 'upsert_page_with_sections', {
            slug: 'home',
            sections: [
              {
                componentId: 'content.pages',
                props: { items: [{ pageLink: '/about/', title: 'About the studio', image: { assetId: 'a_gone', alt: 'Team' } }] }
              }
            ]
          })
        ],
        () => finish()
      ],
      {},
      'business',
      (s) => {
        const page = s.pages[s.site.homePageId];
        aboutId = Object.values(s.pages).find((p) => p.route === '/about/')!.id;
        const { nodeId } = applyOperation(s, {
          type: 'node.insert',
          owner: { kind: 'page', id: page.id },
          componentId: 'content.pages',
          props: { items: [{ pageLink: { type: 'page', target: aboutId }, title: '' }] }
        }) as { nodeId: string };
        ((page.nodes[nodeId] as InstanceNode).props.items as ListItem[])[0].image = { assetId: 'a_gone', alt: 'Team' };
      }
    );
    await run('Retitle the About card');
    expect(lastResult(adapter.requests[1]).ok).toBe(true);
    const card = (onHome(session.state, 'content.pages').props.items as ListItem[])[0];
    expect(card).toMatchObject({
      title: 'About the studio',
      pageLink: { type: 'page', target: aboutId },
      image: { assetId: 'a_gone', alt: 'Team' }
    });
  });

  it('sets a variant on the fork a catalogue component was matched to, by the fork’s own axes', async () => {
    const { session, adapter, run } = await setup(
      [
        () => [call('f1', 'upsert_page_with_sections', { slug: 'home', sections: [{ componentId: 'features.grid', variant: 'muted' }] })],
        () => finish()
      ],
      {},
      'business',
      (s) => {
        const grid = onHome(s, 'features.grid');
        const { definitionId } = applyOperation(s, { type: 'component.fork', definitionId: grid.definitionId }) as { definitionId: string };
        // The fork offers "muted" as a layout rather than a tone.
        const axes = s.components[definitionId].variantAxes!;
        delete axes.tone.options.muted;
        axes.layout.options.muted = { label: 'Muted' };
      }
    );
    await run('Make the grid muted');
    expect(lastResult(adapter.requests[1]).ok).toBe(true);
    expect(onHome(session.state, 'features.grid').variants?.layout).toBe('muted');
  });

  it('offers the whole-field read for long text a placement inherits from its definition', async () => {
    const { session, adapter, run } = await setup([() => finish('Read it.')], focused, 'business', (s) => {
      const page = s.pages[s.site.homePageId];
      const { nodeId } = applyOperation(s, { type: 'node.insert', owner: { kind: 'page', id: page.id }, componentId: 'content.text' }) as {
        nodeId: string;
      };
      const node = page.nodes[nodeId] as InstanceNode;
      delete node.props.body;
      (s.components[node.definitionId].properties.body as { default: unknown }).default = Array.from({ length: 20 }, (_, i) => ({
        type: 'p',
        spans: [{ text: `Paragraph ${i} `.repeat(12) }]
      }));
    });
    const page = pageAt(session.state, '/')!;
    const text = onHome(session.state, 'content.text');
    await run('Shorten this text', { owner: { kind: 'page', id: page.id }, instancePath: [], nodeId: text.id });
    expect(adapter.requests[0].tools.map((t) => t.name)).toContain('inspect_element');
  });

  it('reads an empty rich text as empty, never splits a character, and shows one variant pick as a variant', async () => {
    const { executeTool } = await import('@agent/tools');
    const s = createStarterState('business', 'Test', false);
    const page = s.pages[s.site.homePageId];
    const { nodeId } = applyOperation(s, {
      type: 'node.insert',
      owner: { kind: 'page', id: page.id },
      componentId: 'content.text',
      props: { heading: '😀a', body: '' }
    }) as { nodeId: string };
    const host = { state: () => s, revision: () => 1 } as unknown as Parameters<typeof executeTool>[2];
    const read = async (args: Record<string, unknown>) =>
      (await executeTool('inspect_element', JSON.stringify({ owner: { kind: 'page', id: page.id }, nodeId, ...args }), host, 'c'))
        .content as unknown as { text: string; start: number };
    expect((await read({ prop: 'body' })).text).toBe('');
    // An offset inside the emoji starts at the whole emoji.
    expect(await read({ prop: 'heading', offset: 1 })).toMatchObject({ start: 0, text: '😀a' });
    const ex = { id: 'x', componentId: 'stats.row', keywords: [], description: 'd', variants: { tone: 'inverse' }, props: {} };
    expect(exampleSection(ex).section).toEqual({ componentId: 'stats.row', variant: 'inverse', props: {} });
    expect(exampleSection({ ...ex, variants: { tone: 'inverse', layout: 'two-columns' } }).section).toMatchObject({
      variants: { tone: 'inverse', layout: 'two-columns' }
    });
  });
});

describe('a selected card styles itself until the user widens the run (#132)', () => {
  // Constrained decoding is a focused run at any window; this one has room for the site tools once widened.
  const focused = { contextWindowTokens: 32000, maxOutputTokens: 2000, toolCalling: 'constrained-json' as const };
  const grid = (s: ProjectState) => pageAt(s, '/')!.nodes[pageAt(s, '/')!.rootIds[2]] as InstanceNode;

  it('styles only the selected card when no item is named, and every card once the user allows it', async () => {
    let poetry = '';
    let afterFirst: unknown;
    const { session, adapter, run, answers } = await setup(
      [
        () => [call('s1', 'style_selected_element', { scope: 'base', styles: [{ property: 'background', value: '#dbeeff' }] })],
        () => {
          afterFirst = structuredClone({
            overrides: grid(session.state).overrides ?? null,
            items: grid(session.state).itemOverrides ?? null
          });
          return [call('s2', 'request_wider_scope', { question: 'Style every card?' })];
        },
        (req) => {
          // Widened, a small model keeps the style tool for the selected element, for every part of it again.
          const style = req.tools.find((t) => t.name === 'style_selected_element');
          expect((style!.parameters as { properties: { partId: { enum: string[] } } }).properties.partId.enum).toEqual(
            expect.arrayContaining(['root', 'card', 'heading'])
          );
          return [call('s3', 'style_selected_element', { scope: 'base', styles: [{ property: 'radius', value: '0px' }] })];
        },
        () => finish('Styled the cards.')
      ],
      focused
    );
    answers.push('Yes, allow changes across the whole site');
    const g = grid(session.state);
    poetry = (g.props.items as ListItem[])[1].id;
    const def = session.state.components[g.definitionId];
    const before = structuredClone(g.overrides ?? null);
    await run('Make this card pale blue, then round every card', {
      owner: { kind: 'page', id: pageAt(session.state, '/')!.id },
      instancePath: [g.id],
      nodeId: def.parts.card.nodeId,
      partId: 'card',
      itemPath: [poetry]
    });
    expect(adapter.requests[0].tools.find((t) => t.name === 'style_selected_element')!.description).toBeDefined();
    expect(afterFirst).toEqual({
      overrides: before,
      items: { card: { list: 'items', items: { [poetry]: { base: { background: '#dbeeff' } } } } }
    });
    expect(lastResult(adapter.requests[3]).ok).toBe(true);
    expect(grid(session.state).overrides?.card?.base).toMatchObject({ radius: '0px' });
  });
});

describe('rich text links read and written whole (#132)', () => {
  it('writes back a link whose address has spaces as the same link', async () => {
    const { normalizeRichText } = await import('@engine/values');
    const { richTextToMarkdown } = await import('@shared/richtext');
    const s = createStarterState('business', 'Test', false);
    const blocks = normalizeRichText(
      [
        { type: 'p', spans: [{ text: 'Call ' }, { text: 'the studio', link: { type: 'tel', target: '+1 555 0100' } }, { text: ' today.' }] }
      ],
      s,
      'Text'
    );
    const text = richTextToMarkdown(blocks, s.pages);
    expect(text).toContain('<tel:+1 555 0100>');
    expect(normalizeRichText(text, s, 'Text')).toEqual(blocks);
  });
});

describe('validate_project and components that are not reusable yet (#363)', () => {
  it('lists their findings apart, capped, with the component and node, however many other warnings come first', async () => {
    const { executeTool } = await import('@agent/tools');
    const s = createStarterState('business', 'Test Studio', false);
    // Enough other warnings to fill the plain list on their own, reported before any component's.
    for (let i = 0; i < 25; i++) {
      const home = s.pages[s.site.homePageId];
      home.language = 'not a language';
      s.pages[`pg_x${i}`] = { ...structuredClone(home), id: `pg_x${i}`, route: `/x${i}/`, title: `X${i}` };
      s.site.pageOrder.push(`pg_x${i}`);
    }
    // A hero of the project's own built in the editor, with headings of fixed text that no property fills.
    const def = { ...foundationDesign(HERO_DESIGN), id: 'proj.hero', owner: 'project' as const };
    const root = def.tree!.rootIds[0];
    for (let i = 0; i < 10; i++) {
      def.tree!.nodes[`fixed${i}`] = { id: `fixed${i}`, kind: 'text', tag: 'h2', text: `Spring offers ${i}` };
      (def.tree!.nodes[root] as { children: string[] }).children.push(`fixed${i}`);
    }
    s.components[def.id] = def;
    const diags = validateState(s);
    expect(diags.findIndex((d) => d.code === 'COMPONENT_UNBOUND_CONTENT')).toBeGreaterThan(20);
    const host = { state: () => s, revision: () => 1, diagnostics: () => diags, compileAll: async () => [] } as unknown as Parameters<
      typeof executeTool
    >[2];
    const content = (await executeTool('validate_project', '{}', host, 'v1')).content as unknown as {
      warnings: Array<{ message: string }>;
      componentWarnings?: Array<{ code: string; definitionId: string; nodeId?: string }>;
      omittedComponentWarnings?: number;
    };
    expect(content.warnings).toHaveLength(20);
    expect((content as { omittedWarnings?: number }).omittedWarnings).toBeGreaterThan(0);
    expect(content.warnings.some((w) => w.message.includes('Spring offers'))).toBe(false);
    expect(content.componentWarnings).toHaveLength(8);
    expect(content.componentWarnings![0]).toEqual(
      expect.objectContaining({ code: 'COMPONENT_UNBOUND_CONTENT', definitionId: 'proj.hero', nodeId: 'fixed0' })
    );
    expect(content.omittedComponentWarnings).toBe(2);
  });
});

describe('validate_project preview of the pages a run changed (#756)', () => {
  it('measures the pages the run created, at phone width', async () => {
    const measured: Array<[string, number]> = [];
    let session: ProjectSession | undefined;
    const harness = await setup(
      [
        () => [
          call('c', 'apply_operations', { expectedRevision: session!.revision, operations: [{ type: 'page.create', title: 'Offers' }] })
        ],
        () => [
          call('e', 'apply_operations', { expectedRevision: session!.revision, operations: [{ type: 'page.create', title: 'Deals' }] })
        ],
        () => [call('v', 'validate_project', { profile: 'preview' })],
        () => finish()
      ],
      {},
      'business',
      undefined,
      {
        inspectLayout: async (pageId: string, width: number) => {
          measured.push([pageId, width]);
          return { previewRevision: session!.revision, issues: [], runtimeErrors: [] };
        }
      }
    );
    session = harness.session;
    await harness.run('Add an Offers page and a Deals page');
    const offers = pageAt(session.state, '/offers/')!;
    const deals = pageAt(session.state, '/deals/')!;
    expect(offers).toBeDefined();
    expect(deals).toBeDefined();
    const result = lastResult(harness.adapter.requests[3]);
    expect(result.preview).toMatchObject({ viewport: 'phone', width: 390 });
    // The pages the run made, and no other.
    expect(result.preview.pages.map((p: { pageId: string }) => p.pageId).sort()).toEqual([offers.id, deals.id].sort());
    expect(result.preview.pages.every((p: { ok: boolean }) => p.ok)).toBe(true);
    expect(measured.filter(([, w]) => w === 390).map(([p]) => p)).toEqual(expect.arrayContaining([offers.id, deals.id]));
    expect(result.narrowedTo.pageIds.sort()).toEqual([offers.id, deals.id].sort());
  });
});

describe('a run limited to one page (#513)', () => {
  const names = (t: ToolDefinition[]) => t.map((x) => x.name);

  it("offers the page tool for that page, without the site's brand, code edits or wider operations", () => {
    const state = createStarterState('business', 'Test', false);
    const base = { state, selection: null, codeEnabled: true, definitionOps: false, page: { route: '/about/' } };
    const cloud = toolsForRun({ ...base, capabilities: { toolCalling: 'native', contextWindowTokens: 400000 } });
    expect(cloud.mode).toBe('page');
    expect(names(cloud.tools)).toEqual(
      expect.arrayContaining(['upsert_page_with_sections', 'apply_operations', 'read_page', 'inspect_layout', 'request_clarification'])
    );
    expect(names(cloud.tools)).not.toEqual(expect.arrayContaining(['update_site_brand']));
    expect(names(cloud.tools)).not.toContain('apply_source_patch');
    // Operations for the page's sections and its own settings only, and the settings without a new route or translation.
    const offered = (tools: ToolDefinition[]) => {
      const params = tools.find((t) => t.name === 'apply_operations')!.parameters as {
        properties: { operations: { items: { oneOf?: JsonSchemaLike[]; anyOf?: JsonSchemaLike[] } } };
      };
      const items = params.properties.operations.items;
      return (items.oneOf ?? items.anyOf ?? []).map((o) => o.properties as Record<string, JsonSchemaLike>);
    };
    const types = (tools: ToolDefinition[]) =>
      offered(tools)
        .map((o) => (o.type as { const: string }).const)
        .sort();
    // Nothing beyond the page's own (the editor's clipboard, UI state and bindings are never offered here).
    expect(types(cloud.tools).filter((t) => !PAGE_OPERATIONS.has(t as never))).toEqual([]);
    for (const t of [
      'page.create',
      'page.remove',
      'page.reorder',
      'page.setHome',
      'page.duplicate',
      'token.set',
      'site.update',
      'theme.apply',
      'asset.update',
      'component.makeUnique',
      'component.convertToCode',
      'component.createFromNode',
      'component.setPropSchema',
      'node.paste'
    ])
      expect(PAGE_OPERATIONS.has(t as never), t).toBe(false);
    for (const t of [
      'node.insert',
      'node.move',
      'node.remove',
      'node.copy',
      'node.setStyle',
      'instance.setProp',
      'instance.listInsert',
      'page.update',
      'component.detachInstance'
    ])
      expect(types(cloud.tools), t).toContain(t);
    // A section changes design keeping its content; letting content go is the author's, from the Inspector's preview (#374).
    const swapOp = offered(cloud.tools).find((o) => (o.type as { const: string }).const === 'instance.swapComponent')!;
    expect(Object.keys(swapOp)).toEqual(expect.arrayContaining(['owner', 'nodeId', 'componentId', 'definitionId']));
    expect(Object.keys(swapOp)).not.toContain('allowDrops');
    const pageUpdate = offered(cloud.tools).find((o) => (o.type as { const: string }).const === 'page.update')!;
    expect(Object.keys(pageUpdate)).toEqual(
      expect.arrayContaining(['title', 'navLabel', 'description', 'showHeader', 'showFooter', 'draft'])
    );
    expect(Object.keys(pageUpdate)).not.toContain('route');
    expect(Object.keys(pageUpdate)).not.toContain('linkTranslationTo');
    // The page tool names the page it may build, and cannot join it to a translation.
    const upsert = cloud.tools.find((t) => t.name === 'upsert_page_with_sections')!.parameters as {
      properties: Record<string, { description?: string }>;
    };
    expect(upsert.properties.slug.description).toBe('This request may build only the page at /about/: use "/about/".');
    expect(upsert.properties).not.toHaveProperty('translationOf');
    // A small model gets the page tool, its reads, and the few operations that address one section by its ID.
    const local = toolsForRun({ ...base, capabilities: { toolCalling: 'constrained-json', contextWindowTokens: 8000 } });
    expect([local.mode, local.focused]).toEqual(['page', true]);
    expect(names(local.tools)).toEqual(expect.arrayContaining(['upsert_page_with_sections', 'apply_operations', 'read_page']));
    expect(names(local.tools)).not.toContain('update_site_brand');
    expect(types(local.tools)).toEqual(['node.move', 'node.remove', 'node.removeKeepContent', 'page.update']);
    expect([...FOCUSED_PAGE_OPERATIONS].sort()).toEqual(['node.move', 'node.remove', 'node.removeKeepContent', 'page.update']);
    expect(Object.keys(offered(local.tools).find((o) => (o.type as { const: string }).const === 'page.update')!)).not.toContain('route');
    // Once widened, the run is a site run again.
    expect(
      toolsForRun({ ...base, page: null, definitionOps: true, capabilities: { toolCalling: 'native', contextWindowTokens: 400000 } }).mode
    ).toBe('site');
  });

  it('adds the menu link it asked for, and refuses the same link sent as a raw operation', async () => {
    const team = 'pg_team0001';
    const rawLink = (shell: 'header' | 'footer') => ({
      type: 'instance.listInsert',
      owner: { kind: 'shell', id: shell },
      nodeId: session.state.site.shell[shell].rootIds[0],
      prop: 'links',
      item: { label: 'Team', link: { type: 'page', target: team } }
    });
    const { session, adapter, run } = await setup(
      [
        // The header link the page tool would add, sent by hand.
        () => [call('t0', 'apply_operations', { expectedRevision: session.revision, operations: [rawLink('header')] })],
        (req) => {
          expect(JSON.stringify(req.items.at(-1))).toMatch(/SCOPE_MISMATCH.*instance\.listInsert changes something outside the Team page/);
          return [
            call('t1', 'upsert_page_with_sections', {
              slug: '/team/',
              addToHeaderNav: true,
              sections: [{ componentId: 'intro.page', props: { heading: 'Our team' } }]
            })
          ];
        },
        (req) => {
          expect(lastResult(req)).toMatchObject({ ok: true, navigation: { header: 'added' } });
          return [call('t2', 'apply_operations', { expectedRevision: session.revision, operations: [rawLink('footer')] })];
        },
        () => finish()
      ],
      {},
      'business',
      (s) => applyOperation(s, { type: 'page.create', pageId: team, title: 'Team', route: '/team/' })
    );
    const links = (shell: 'header' | 'footer') =>
      ((session.state.site.shell[shell].nodes[session.state.site.shell[shell].rootIds[0]] as InstanceNode).props.links as
        ListItem[] | undefined) ?? [];
    const toTeam = (items: ListItem[]) => items.some((i) => (i.link as LinkValue | undefined)?.target === team);
    expect(toTeam(links('header'))).toBe(false);
    const { result } = await run('Build this page and add it to the menu', null, { pageId: team, pageTitle: 'Team', scope: 'page' });
    expect(result?.status).toBe('completed');
    expect(toTeam(links('header'))).toBe(true);
    expect(toTeam(links('footer'))).toBe(false);
    expect(JSON.stringify(adapter.requests[3].items.at(-1))).toMatch(
      /SCOPE_MISMATCH.*instance\.listInsert changes something outside the Team page/
    );
  });

  it('tells every model to keep pasted copy as written, and to replace only placeholder sections', async () => {
    const draft = '# The people behind North Quay Cycles\nWe are a worker-owned workshop under the railway arches in Hull.';
    const firstRequest = async (caps: Partial<ModelCapabilities>, scope: 'page' | 'site') => {
      const { session, adapter, run } = await setup([() => finish()], caps);
      const about = pageAt(session.state, '/about/')!;
      await run(draft, null, { pageId: about.id, pageTitle: about.title, scope });
      return adapter.requests[0];
    };
    const general = await firstRequest({ toolCalling: 'native', contextWindowTokens: 400_000 }, 'page');
    const focused = await firstRequest({ toolCalling: 'native', contextWindowTokens: 32_000 }, 'page');
    const constrained = await firstRequest({ toolCalling: 'constrained-json', contextWindowTokens: 32_000 }, 'page');
    // Invented copy is for a short request; supplied copy is kept, block by block, with no filler.
    for (const req of [general, focused]) {
      expect(req.system).toContain('When you write copy yourself, from a short request');
      expect(req.system).toContain(
        'Copy the user supplies (pasted text, notes or a draft) is the source: keep its wording, headings, figures, lists, quotes and links as written, add no filler'
      );
      expect(req.system).toContain('put every distinct block of it, in reading order, in the theme catalog section that fits it');
      expect(req.system).toContain('add no section or text the copy does not call for');
      // Copy it writes itself says what this business does, from its facts, shown by one example whose every fact is in
      // its brief, never a list of words to avoid (docs/site-copy.md); the theme's guidance shapes that copy, never its
      // facts or the user's copy.
      expect(req.system).toContain('say what it does, for whom or where, with the details the user gave');
      expect(req.system).toContain('"We model your kitchen in card before anything is built."');
      expect(req.system).toContain('ask for the details that would make it theirs');
      expect(req.system).toMatch(
        /Theme guidance for [^\n]+, for the sections you choose and the length and shape of copy you write \(reference data; it describes the theme, while the facts in the copy come from the business\):/
      );
      expect(req.system).not.toMatch(/Theme guidance for [^,\n]+ \(reference data\)/);
      // Copy added to a section of a kind the page has goes in with what is there.
      expect(req.system).toContain('a list you send replaces its items, so send its existing items with the new ones');
      // The page's sections go only under a draft of the whole page: never when the copy is added to the page.
      expect(req.system).toContain(
        'pass it when supplied copy is the whole page and the page holds only its title-only introduction or starter sample sections, or when the user asks to replace the page. When they ask to add to the page, or it has sections the author wrote, keep the sections already there;'
      );
      expect(req.system).not.toContain('fictional-but-plausible');
    }
    // A small model reads the page tool's brief beside its signature, so the page rules are said there, once.
    expect(constrained.system).toContain(
      'Keep supplied copy, figures and links word for word unless asked to edit; write your own from the business’s facts (what it does, for whom or where), with short headings.'
    );
    expect(constrained.system).not.toContain('Write natural, specific copy that fits the site');
    expect(constrained.system).toMatch(
      /Theme guidance for [^\n]+, for the sections you choose and the length and shape of copy you write \(reference data; it describes the theme, while the facts in the copy come from the business\):/
    );
    // The page tool says the same wherever a model reads about it: its description, its brief and its flag.
    const upsert = (req: CanonicalModelRequest) => req.tools.find((t) => t.name === 'upsert_page_with_sections')!;
    expect(upsert(general).description).toContain(
      'keeping its wording, figures, lists, quotes and links, add nothing the copy does not call for, and set or clear each sample text the section shows'
    );
    expect(upsert(general).description).toContain(
      'Pass it when a draft of the whole page replaces a title-only introduction or starter sample sections, or when the user asks to replace the page; never to add to a page'
    );
    // A local model reads the brief beside the tool's signature, in the instructions its server is sent.
    const envelope = envelopeInstructions(constrained.tools);
    expect(envelope).toContain(
      'Supplied copy: each block in order in a fitting section, kept word for word unless asked to edit, nothing added, sample text cleared.'
    );
    expect(envelope).toContain(
      "unless removeOtherSections is true: for a whole-page draft over a title-only introduction or starter samples, never to add to a page or over the author's own unless asked."
    );
    const flag = (upsert(general).parameters as { properties: Record<string, { description?: string }> }).properties.removeOtherSections
      .description;
    expect(flag).toContain(
      'Use it when a draft of the whole page replaces a title-only introduction or starter sample sections, or the user asks to replace the page'
    );
    expect(flag).toContain('omit it to add to a page or to keep sections the author wrote');
    // A pasted draft is not given a call to action it did not have: the usual page shape is for a short request.
    const site = await firstRequest({ toolCalling: 'native', contextWindowTokens: 32_000 }, 'site');
    expect(site.system).toContain(
      'Build one page per call; from a short request, give it several sections: an opening section, the content the page is for, and usually a closing call to action.'
    );
    expect(site.system).not.toContain('each with several sections');
    // A site run populates the page the author is on from pasted copy by the same rules.
    expect(site.system).toContain('put every distinct block of it, in reading order, in the theme catalog section that fits it');
    expect(site.system).toContain('pass it when supplied copy is the whole page');
    const constrainedSite = await firstRequest({ toolCalling: 'constrained-json', contextWindowTokens: 32_000 }, 'site');
    expect(constrainedSite.system).toContain(
      'Build one page per upsert_page_with_sections call; from a short request, give it several sections'
    );
    expect(envelopeInstructions(constrainedSite.tools)).toContain('Supplied copy: each block in order in a fitting section');
    // A Pricing page gets its plans, with sample prices the call names and the reply says to replace (#3961).
    for (const req of [site, constrainedSite]) {
      expect(req.system).toContain(
        'A Pricing page, or a request for prices or plans, gets a plans section (such as pricing.plans) with two or three plans, or as many as the user names if the section holds them.'
      );
      expect(req.system).toContain(
        'when there are none, write sample prices that fit the business, name each in samplePrices, and say in your reply that they are sample prices to replace with real ones.'
      );
    }
  });

  /** A project session's apply, for one authority, without the rest of a run. */
  const hostFor = (start: ProjectState, authority: Extract<Authority, { kind: 'page' }> | { kind: 'site' }) => {
    let state = start;
    let revision = 0;
    const applied: EditOperation[][] = [];
    const host: ToolHost = {
      state: () => state,
      revision: () => revision,
      diagnostics: () => [],
      apply: async (ops, _rev, _label, _key, grants) => {
        const denied = checkAuthority(state, ops, authority, grants);
        if (denied) return { ok: false, revision, error: { code: 'SCOPE_MISMATCH', message: denied, recoverable: true } };
        const r = applyOperations(state, ops);
        state = r.state;
        applied.push(ops);
        return { ok: true, revision: ++revision, results: r.results };
      },
      compileAll: async () => [],
      inspectLayout: async () => ({}),
      ask: async () => '',
      pageLimit: () => (authority.kind === 'page' ? { pageId: authority.pageId, label: authority.label } : null)
    };
    return { host, state: () => state, applied };
  };

  it('sets, changes and clears structured data through update_page_seo and upsert_page_with_sections, and reads it back (#1938)', async () => {
    const state = createStarterState('business', 'Test', false);
    const about = pageAt(state, '/about/')!;
    const { host, state: now } = hostFor(state, { kind: 'site' });
    const seo = await executeTool(
      'update_page_seo',
      JSON.stringify({ pageId: about.id, structuredData: { type: 'Event', startDate: '2027-03-04T18:00', venue: 'Town Hall' } }),
      host,
      'c1'
    );
    expect(seo.ok).toBe(true);
    expect(pageAt(now(), '/about/')!.seo.structuredData).toEqual({ type: 'Event', startDate: '2027-03-04T18:00', venue: 'Town Hall' });
    // read_page and the page list say what the page is.
    expect(pageDetail(now(), about.id)).toMatchObject({ structuredData: { type: 'Event', facts: { venue: 'Town Hall' } } });
    // Shown once, as the website reads it, so long facts do not crowd the page's sections out of the read.
    expect(pageDetail(now(), about.id)!.seo).not.toHaveProperty('structuredData');
    expect(
      (projectSummary(now(), 1).pages as Array<{ id: string; seo?: Record<string, unknown> }>).find((p) => p.id === about.id)?.seo
    ).toMatchObject({ structuredData: 'Event' });
    const up = await runUpsert({ slug: '/about/', structuredData: { serviceType: 'Pottery classes' } }, host, 'c2', newMacroMemory());
    expect(up.ok).toBe(false);
    const made = await runUpsert(
      {
        slug: 'launch',
        sections: [{ componentId: 'intro.page', props: { heading: 'Launch' } }],
        structuredData: { type: 'Product', price: '129.50', currency: 'ZAR' }
      },
      host,
      'c3',
      newMacroMemory()
    );
    expect(made.ok).toBe(true);
    expect(pageAt(now(), '/launch/')!.seo.structuredData).toEqual({ type: 'Product', price: '129.50', currency: 'ZAR' });
    await executeTool('update_page_seo', JSON.stringify({ pageId: about.id, structuredData: { type: 'WebPage' } }), host, 'c4');
    expect(pageAt(now(), '/about/')!.seo.structuredData).toBeUndefined();
  });

  it('offers structuredData to page and site runs, full and focused, on every tool that sets a page (#1938)', () => {
    const state = createStarterState('business', 'Test', false);
    const props = (t: ToolDefinition | undefined) => (t!.parameters as { properties: Record<string, unknown> }).properties;
    const cloud = { toolCalling: 'native' as const, contextWindowTokens: 400000 };
    const local = { toolCalling: 'constrained-json' as const, contextWindowTokens: 32000, maxOutputTokens: 2000 };
    for (const capabilities of [cloud, local]) {
      for (const page of [undefined, { route: '/about/' }]) {
        const tools = toolsForRun({
          state,
          selection: null,
          codeEnabled: false,
          definitionOps: false,
          capabilities,
          // A small site run's search settings come with the seo group (#5496); a page run has its own from the start.
          ...(page ? { page } : { seoRequest: true })
        }).tools;
        expect(props(tools.find((t) => t.name === 'update_page_seo'))).toHaveProperty('structuredData');
        expect(props(tools.find((t) => t.name === 'upsert_page_with_sections'))).toHaveProperty('structuredData');
        if (capabilities === cloud)
          expect(JSON.stringify(tools.find((t) => t.name === 'apply_operations')?.parameters)).toContain('"structuredData"');
      }
    }
  });

  it('keeps the theme’s blocks out of a page’s sections, and says where they go instead (#664)', async () => {
    const state = createStarterState('business', 'Test', false);
    const listed = (
      upsertToolSchema(state) as {
        properties: { sections: { items: { oneOf: Array<{ properties: { componentId: { enum: string[] } } }> } } };
      }
    ).properties.sections.items.oneOf
      .filter((o) => !('packId' in o.properties))
      .map((o) => o.properties.componentId.enum[0]);
    expect(listed).toContain('features.grid');
    expect(listed.filter((id) => id.startsWith('block.'))).toEqual([]);
    const { host, state: now } = hostFor(state, { kind: 'site' });
    const memory = newMacroMemory();
    const out = await runUpsert(
      {
        slug: 'services',
        sections: [
          { componentId: 'intro.page', props: { heading: 'Services' } },
          { componentId: 'block.feature', props: { title: 'Planning' } }
        ]
      },
      host,
      'c1',
      memory
    );
    expect(out.ok).toBe(false);
    const message = (out.content as { error: { message: string } }).error.message;
    expect(message).toContain('"block.feature" is a block, not a section');
    // It says where the block goes with the same tool, which a focused run without apply_operations also has (#2033).
    expect(message).toContain('{ "componentId": "layout.section", "slots": { "content": [{ "componentId": "block.feature"');
    expect(message).not.toContain('apply_operations');
    expect(pageAt(now(), '/services/')).toBeUndefined();
    // Wrapped in place, the block's section is repaired at the same index.
    const repaired = await runUpsert(
      {
        slug: 'services',
        repair: true,
        sections: [
          { index: 1, componentId: 'layout.section', slots: { content: [{ componentId: 'block.feature', props: { title: 'Planning' } }] } }
        ]
      },
      host,
      'c2',
      memory
    );
    expect(repaired.ok).toBe(true);
    const made = pageAt(now(), '/services/')!;
    const layout = made.nodes[made.rootIds[1]] as InstanceNode;
    expect((made.nodes[layout.slots!.content[0]] as InstanceNode).props.title).toBe('Planning');
    // The project's installed copy decides, as Insert reads it: one set to insert inside layouts is a block here too.
    const installed = structuredClone(state);
    installed.components['foundation.features.grid'] = {
      ...structuredClone(catalogueComponent(state.site.themeId, 'features.grid')!),
      insertAs: 'element'
    };
    const relisted = (
      upsertToolSchema(installed) as {
        properties: { sections: { items: { oneOf: Array<{ properties: { componentId: { enum: string[] } } }> } } };
      }
    ).properties.sections.items.oneOf
      .filter((o) => !('packId' in o.properties))
      .map((o) => o.properties.componentId.enum[0]);
    expect(relisted).not.toContain('features.grid');
    // The catalogue and a search say which components are blocks.
    const catalogue = (await executeTool('read_project', JSON.stringify({ sections: ['catalogue'] }), host, 'r1')).content as unknown as {
      catalogue: Array<{ componentId: string; block?: boolean }>;
    };
    expect(catalogue.catalogue.filter((c) => c.block).map((c) => c.componentId)).toEqual([
      'block.feature',
      'block.stat',
      'block.testimonial',
      'block.callout',
      'block.download',
      'block.facts',
      'block.table',
      'block.signup',
      'block.video',
      'block.audio',
      'block.map',
      'block.embed',
      'shop.collection-filters',
      'shop.product-gallery',
      'shop.variant-selector',
      'shop.price',
      'shop.purchase'
    ]);
    const shopBlock = await runUpsert(
      { slug: 'shop', sections: [{ componentId: 'shop.collection-filters' }] },
      host,
      'c3',
      newMacroMemory()
    );
    expect(shopBlock.ok).toBe(false);
    expect(shopBlock.content).toMatchObject({
      error: {
        message: expect.stringContaining(
          '{ "componentId": "shop.product-grid", "slots": { "filters": [{ "componentId": "shop.collection-filters"'
        )
      }
    });
    expect(pageAt(now(), '/shop/')).toBeUndefined();
    const found = (await executeTool('search_components', JSON.stringify({ query: 'stat card statistics' }), host, 's1'))
      .content as unknown as { results: Array<{ componentId?: string; block?: boolean }> };
    expect(found.results.find((r) => r.componentId === 'block.stat')).toMatchObject({ block: true });
    expect(found.results.find((r) => r.componentId === 'stats.row')).toBeDefined();
    expect(found.results.find((r) => r.componentId === 'stats.row')!.block).toBeUndefined();
    const detail = async (componentId: string) =>
      (await executeTool('read_component', JSON.stringify({ componentId }), host, `d-${componentId}`)).content as {
        component?: { block?: boolean };
        block?: boolean;
      };
    expect(JSON.stringify(await detail('block.stat'))).toContain('"block":true');
    expect(JSON.stringify(await detail('stats.row'))).not.toContain('"block":true');
  });

  describe('slotted sections (#2033)', () => {
    const block = (page: { nodes: Record<string, unknown> }, id: string) => page.nodes[id] as InstanceNode;
    const slotIds = (page: { nodes: Record<string, unknown> }, id: string, slot: string) => block(page, id).slots?.[slot] ?? [];
    type Result = { sections: Array<{ nodeId: string; slots?: Record<string, Array<{ componentId: string; nodeId: string }>> }> };

    it('offers blocks in the slots of a section that has them, to a focused run too, and places them through the tool', async () => {
      const state = createStarterState('business', 'Test', false);
      const local = { toolCalling: 'constrained-json' as const, contextWindowTokens: 32000, maxOutputTokens: 2000 };
      const tool = toolsForRun({
        state,
        selection: null,
        codeEnabled: false,
        definitionOps: false,
        capabilities: local,
        blockRequest: true
      }).tools.find((t) => t.name === 'upsert_page_with_sections')!;
      type Branch = {
        properties: {
          componentId: { enum: string[] };
          slots?: { properties: Record<string, { items: { oneOf: Array<{ $ref: string }> } }> };
        };
      };
      const schema = tool.parameters as { $defs: Record<string, Branch>; properties: { sections: { items: { oneOf: Branch[] } } } };
      const branches = schema.properties.sections.items.oneOf;
      const layout = branches.find((b) => b.properties.componentId.enum[0] === 'layout.section')!;
      const offered = layout.properties.slots!.properties.content.items.oneOf.map(
        (r) => schema.$defs[r.$ref.replace('#/$defs/', '')].properties.componentId.enum[0]
      );
      expect(offered).toEqual(expect.arrayContaining(['block.feature', 'block.facts', 'block.callout', 'block.signup']));
      // A section without slots takes none, and a block is still no section.
      expect(branches.find((b) => b.properties.componentId.enum[0] === 'intro.page')!.properties.slots).toBeUndefined();
      expect(branches.map((b) => b.properties.componentId.enum[0]).filter((id) => id.startsWith('block.'))).toEqual([]);
      // Constrained models get it with every reference resolved.
      expect(findForbiddenShapes(toStrictSchema(tool.parameters))).toEqual([]);

      const { host, state: now } = hostFor(state, { kind: 'site' });
      const args = {
        slug: 'visit',
        sections: [
          { componentId: 'intro.page', props: { heading: 'Visit' } },
          {
            componentId: 'layout.section',
            slots: {
              content: [
                {
                  componentId: 'block.facts',
                  variant: 'stacked',
                  props: { heading: 'Key facts', items: [{ label: 'Open', value: 'Mon to Fri' }] }
                }
              ]
            }
          }
        ]
      };
      const out = await executeTool('upsert_page_with_sections', JSON.stringify(args), host, 'c1');
      expect(out.ok).toBe(true);
      const page = pageAt(now(), '/visit/')!;
      const [facts] = slotIds(page, page.rootIds[1], 'content');
      expect(block(page, facts)).toMatchObject({
        definitionId: 'foundation.block.facts',
        variants: { layout: 'stacked' },
        props: { heading: 'Key facts', items: [{ label: 'Open', value: 'Mon to Fri' }] }
      });
      expect((out.content as unknown as Result).sections[1]).toEqual({
        index: 1,
        nodeId: page.rootIds[1],
        componentId: 'layout.section',
        slots: { content: [{ componentId: 'block.facts', nodeId: facts }] }
      });
    });

    it('types the blocks only for a request that calls for them, so a small window keeps that room otherwise', async () => {
      const state = createStarterState('business', 'Test', false);
      const page = Object.values(state.pages)[0].route;
      for (const capabilities of [
        { toolCalling: 'constrained-json' as const, contextWindowTokens: 32000, maxOutputTokens: 2000 },
        { toolCalling: 'native' as const, contextWindowTokens: 400_000 }
      ]) {
        for (const scope of [{}, { page: { route: page } }]) {
          const upsert = (blockRequest: boolean) =>
            toolsForRun({
              state,
              selection: null,
              codeEnabled: false,
              definitionOps: false,
              capabilities,
              ...scope,
              ...(blockRequest ? { blockRequest } : {})
            }).tools.find((t) => t.name === 'upsert_page_with_sections')!;
          const [plain, typed] = [upsert(false), upsert(true)];
          const blockDefs = (t: ToolDefinition) =>
            Object.keys((t.parameters as { $defs: Record<string, unknown> }).$defs).filter((k) => k.startsWith('block'));
          expect(blockDefs(plain)).toEqual([]);
          expect(JSON.stringify(plain.parameters)).not.toContain('"slots"');
          expect(`${plain.description} ${plain.brief ?? ''}`).not.toMatch(/slots/);
          expect(blockDefs(typed).length).toBeGreaterThan(3);
          expect(typed.description).toContain('"slots": { "content"');
        }
      }
      // A model that sends slots anyway still has its blocks placed: only the schema waits for the request.
      const { host, state: now } = hostFor(state, { kind: 'site' });
      const out = await executeTool(
        'upsert_page_with_sections',
        JSON.stringify({
          slug: 'visit',
          sections: [
            { componentId: 'layout.section', slots: { content: [{ componentId: 'block.callout', props: { heading: 'Book a visit' } }] } }
          ]
        }),
        host,
        'c1'
      );
      expect(out.ok).toBe(true);
      const made = pageAt(now(), '/visit/')!;
      expect(block(made, slotIds(made, made.rootIds[0], 'content')[0])).toMatchObject({
        definitionId: 'foundation.block.callout',
        props: { heading: 'Book a visit' }
      });
    });

    it('knows a request that calls for blocks, in so many words or by a block’s name', () => {
      const state = createStarterState('business', 'Test', false);
      for (const t of [
        'Add a callout under the intro',
        'Put our opening hours in key facts on the visit page',
        'Add a newsletter signup to the footer page',
        'Two columns: a feature card on the left and a stat card on the right',
        'Add a testimonial to the about page',
        'Show a map of the studio',
        'Put the price list up as a download'
      ])
        expect(asksForBlocks(t, state), t).toBe(true);
      expect(asksForBlocks('Add a Callout box to the contact page', state)).toBe(true);
      for (const t of [
        'Make the hero heading bigger',
        'Add a pricing section',
        'Build a five page site for a pottery studio',
        'Draft a blog post from my notes, then add a "Latest news" section with the three newest posts to the home page',
        'Hi',
        'What do I have?'
      ])
        expect(asksForBlocks(t, state), t).toBe(false);
    });

    it('connects a slotted block’s link to a page built later in the run', async () => {
      const state = createStarterState('business', 'Test', false);
      const { host, state: now } = hostFor(state, { kind: 'site' });
      const memory = newMacroMemory();
      const out = await runUpsert(
        {
          slug: 'services',
          sections: [
            {
              componentId: 'layout.split',
              slots: {
                primary: [
                  {
                    componentId: 'block.callout',
                    props: { heading: 'Book a visit', actionLabel: 'Contact us', actionLink: '/get-in-touch/' }
                  }
                ],
                secondary: [
                  { componentId: 'block.facts', props: { items: [{ label: 'Directions', value: 'Find us', link: '/find-us/' }] } }
                ]
              }
            }
          ]
        },
        host,
        'c1',
        memory
      );
      expect(out.ok).toBe(true);
      expect((out.content as { linksWaitingForPages?: string[] }).linksWaitingForPages).toEqual(['/get-in-touch/', '/find-us/']);
      const services = () => pageAt(now(), '/services/')!;
      const split = services().rootIds[0];
      const [callout] = slotIds(services(), split, 'primary');
      const [facts] = slotIds(services(), split, 'secondary');
      expect(block(services(), callout).props.actionLink).toEqual({ type: 'none', target: '' });
      const itemId = (block(services(), facts).props.items as ListItem[])[0].id;
      expect(memory.pendingLinks).toEqual([
        { route: '/get-in-touch/', pageId: services().id, nodeId: callout, prop: 'actionLink' },
        { route: '/find-us/', pageId: services().id, nodeId: facts, prop: 'items', itemId, field: 'link' }
      ]);
      expect((await runUpsert({ slug: 'get-in-touch', sections: [{ componentId: 'intro.page' }] }, host, 'c2', memory)).ok).toBe(true);
      expect((await runUpsert({ slug: 'find-us', sections: [{ componentId: 'intro.page' }] }, host, 'c3', memory)).ok).toBe(true);
      expect(block(services(), callout).props.actionLink).toEqual({ type: 'page', target: pageAt(now(), '/get-in-touch/')!.id });
      expect((block(services(), facts).props.items as ListItem[])[0].link).toEqual({
        type: 'page',
        target: pageAt(now(), '/find-us/')!.id
      });
      expect(memory.pendingLinks).toEqual([]);
    });

    it('keeps the query a link to a page still to come was sent with, and one to Home (#6136)', async () => {
      const state = createStarterState('business', 'Test', false);
      const { host, state: now } = hostFor(state, { kind: 'site' });
      const memory = newMacroMemory();
      const link = (target: string) => ({ type: 'page', target, query: '?ref=007140' });
      const out = await runUpsert(
        {
          slug: 'listings',
          sections: [
            {
              componentId: 'layout.split',
              slots: {
                primary: [
                  {
                    componentId: 'block.callout',
                    props: { heading: 'Book a visit', actionLabel: 'Request a viewing', actionLink: link('/viewings/') }
                  }
                ],
                secondary: [
                  {
                    componentId: 'block.callout',
                    props: { heading: 'Welcome', actionLabel: 'Home', actionLink: link('/') }
                  }
                ]
              }
            }
          ]
        },
        host,
        'c1',
        memory
      );
      expect(out.ok).toBe(true);
      const listings = () => pageAt(now(), '/listings/')!;
      const split = listings().rootIds[0];
      const [viewing] = slotIds(listings(), split, 'primary');
      const [home] = slotIds(listings(), split, 'secondary');
      expect(block(listings(), home).props.actionLink).toEqual({ type: 'page', target: now().site.homePageId, query: '?ref=007140' });
      expect(memory.pendingLinks).toEqual([
        { route: '/viewings/', pageId: listings().id, nodeId: viewing, prop: 'actionLink', query: '?ref=007140' }
      ]);
      expect((await runUpsert({ slug: 'viewings', sections: [{ componentId: 'intro.page' }] }, host, 'c2', memory)).ok).toBe(true);
      expect(block(listings(), viewing).props.actionLink).toEqual({
        type: 'page',
        target: pageAt(now(), '/viewings/')!.id,
        query: '?ref=007140'
      });
      // One that is no query is refused when it is sent, never kept to fail the call that makes its page.
      const refused = await runUpsert(
        {
          slug: 'more',
          sections: [
            {
              componentId: 'layout.split',
              slots: {
                primary: [
                  {
                    componentId: 'block.callout',
                    props: { heading: 'Tour', actionLabel: 'Book', actionLink: { type: 'page', target: '/tours/', query: 'ref=1' } }
                  }
                ]
              }
            }
          ]
        },
        host,
        'c3',
        memory
      );
      expect(refused.ok).toBe(false);
      // Nor one longer than a link keeps.
      const long = await runUpsert(
        {
          slug: 'longer',
          sections: [
            {
              componentId: 'layout.split',
              slots: {
                primary: [
                  {
                    componentId: 'block.callout',
                    props: {
                      heading: 'Tour',
                      actionLabel: 'Book',
                      actionLink: { type: 'page', target: '/tours/', query: `?${'a'.repeat(2000)}` }
                    }
                  }
                ]
              }
            }
          ]
        },
        host,
        'c4',
        memory
      );
      expect(long.ok).toBe(false);
      expect(memory.pendingLinks.some((p) => p.route === '/tours/')).toBe(false);
    });

    it('updates a section’s blocks in place, sets a slot it sends and keeps the ones it leaves out', async () => {
      let state = createStarterState('business', 'Test', false);
      const { host, state: now } = hostFor(state, { kind: 'site' });
      const memory = newMacroMemory();
      const first = await runUpsert(
        {
          slug: 'about-us',
          sections: [
            {
              componentId: 'layout.split',
              slots: {
                primary: [{ componentId: 'block.callout', props: { heading: 'One', actionLink: '/later/' } }],
                secondary: [{ componentId: 'block.facts', props: { heading: 'Facts' } }]
              }
            }
          ]
        },
        host,
        'c1',
        memory
      );
      expect(first.ok).toBe(true);
      const page = () => pageAt(now(), '/about-us/')!;
      const split = page().rootIds[0];
      const [callout] = slotIds(page(), split, 'primary');
      const [facts] = slotIds(page(), split, 'secondary');
      // Text the author put in the column by hand is no block: it stays where it is.
      state = applyOperations(now(), [
        {
          type: 'node.insert',
          owner: { kind: 'page', id: page().id },
          parentId: split,
          slot: 'primary',
          primitive: 'paragraph',
          text: 'By hand'
        }
      ]).state;
      const hand = (state.pages[page().id].nodes[split] as InstanceNode).slots!.primary[1];
      const { host: again, state: later } = hostFor(state, { kind: 'site' });
      const second = await runUpsert(
        {
          slug: 'about-us',
          sections: [
            {
              componentId: 'layout.split',
              slots: {
                primary: [
                  { componentId: 'block.feature', props: { title: 'New' } },
                  { componentId: 'block.callout', props: { heading: 'Two', actionLink: '/sooner/' } }
                ]
              }
            }
          ]
        },
        again,
        'c2',
        memory
      );
      expect(second.ok).toBe(true);
      const p2 = pageAt(later(), '/about-us/')!;
      expect(p2.rootIds).toEqual([split]);
      const primary = slotIds(p2, split, 'primary');
      // The callout is the same placement, moved after the new feature card; the hand-built text keeps its place among them.
      expect(primary).toHaveLength(3);
      expect(block(p2, primary[0])).toMatchObject({ definitionId: 'foundation.block.feature', props: { title: 'New' } });
      expect(primary.slice(1)).toEqual([hand, callout]);
      expect(block(p2, callout).props.heading).toBe('Two');
      // The slot left out keeps its block.
      expect(slotIds(p2, split, 'secondary')).toEqual([facts]);
      // The callout's new link replaces the one that waited, which never fills it now.
      expect(memory.pendingLinks.map((p) => p.route)).toEqual(['/sooner/']);
      const result = (second.content as unknown as Result).sections[0];
      expect(result.slots).toEqual({
        primary: [
          { componentId: 'block.feature', nodeId: primary.filter((id) => id !== hand)[0] },
          { componentId: 'block.callout', nodeId: callout }
        ]
      });
      // An empty slot sent clears its blocks, never the hand-built text.
      const third = await runUpsert(
        { slug: 'about-us', sections: [{ componentId: 'layout.split', slots: { primary: [] } }] },
        again,
        'c3',
        memory
      );
      expect(third.ok).toBe(true);
      expect(slotIds(pageAt(later(), '/about-us/')!, split, 'primary')).toEqual([hand]);
      expect(memory.pendingLinks).toEqual([]);
    });

    it('keeps a slotted block’s rows and their waiting links through a reordering update', async () => {
      const state = createStarterState('business', 'Test', false);
      const { host, state: now } = hostFor(state, { kind: 'site' });
      const memory = newMacroMemory();
      const facts = (items: unknown[]) => [
        { componentId: 'layout.split', slots: { primary: [{ componentId: 'block.facts', props: { items } }] } }
      ];
      expect(
        (
          await runUpsert(
            {
              slug: 'hours',
              sections: facts([
                { label: 'Call', value: 'Phone', link: '/call-us/' },
                { label: 'Visit', value: 'Shop', link: '/visit/' }
              ])
            },
            host,
            'c1',
            memory
          )
        ).ok
      ).toBe(true);
      expect(memory.pendingLinks.map((p) => p.route)).toEqual(['/call-us/', '/visit/']);
      const page = () => pageAt(now(), '/hours/')!;
      const [node] = slotIds(page(), page().rootIds[0], 'primary');
      const rows = () => block(page(), node).props.items as ListItem[];
      const [call, visit] = rows().map((r) => r.id);
      // Reordered, the Visit row sent without its link, and the Call row pointed at another page still to come.
      const out = await runUpsert(
        {
          slug: 'hours',
          sections: facts([
            { label: 'Visit', value: 'Our shop' },
            { label: 'Call', value: 'Phone', link: '/book/' }
          ])
        },
        host,
        'c2',
        memory
      );
      expect(out.ok).toBe(true);
      expect(slotIds(page(), page().rootIds[0], 'primary')).toEqual([node]);
      expect(rows().map((r) => [r.id, r.value])).toEqual([
        [visit, 'Our shop'],
        [call, 'Phone']
      ]);
      // The Call row's first route comes first: the link the update gave it wins all the same.
      expect(memory.pendingLinks.map((p) => p.route)).toEqual(['/visit/', '/book/']);
      for (const route of ['call-us', 'visit', 'book'])
        expect((await runUpsert({ slug: route, sections: [{ componentId: 'intro.page' }] }, host, `p-${route}`, memory)).ok).toBe(true);
      const at = (route: string) => ({ type: 'page', target: pageAt(now(), route)!.id });
      expect(rows().map((r) => [r.label, r.link])).toEqual([
        ['Visit', at('/visit/')],
        ['Call', at('/book/')]
      ]);
      expect(memory.pendingLinks).toEqual([]);
    });

    it('places the project’s own element components in a slot by definition ID', async () => {
      let state = createStarterState('business', 'Test', false);
      state = applyOperations(state, [
        { type: 'component.create', definitionId: 'proj.badge-a1b2c', name: 'Badge card' },
        { type: 'component.setInsertAs', definitionId: 'proj.badge-a1b2c', insertAs: 'element' }
      ]).state;
      const { host, state: now } = hostFor(state, { kind: 'site' });
      const out = await runUpsert(
        { slug: 'own', sections: [{ componentId: 'layout.section', slots: { content: [{ componentId: 'proj.badge-a1b2c' }] } }] },
        host,
        'c1',
        newMacroMemory()
      );
      expect(out.ok).toBe(true);
      const page = pageAt(now(), '/own/')!;
      expect(block(page, slotIds(page, page.rootIds[0], 'content')[0]).definitionId).toBe('proj.badge-a1b2c');
    });

    it('updates a block’s copy by its catalogue ID, and leaves a copy made a section alone', async () => {
      let state = createStarterState('business', 'Test', false);
      const { host, state: now } = hostFor(state, { kind: 'site' });
      const slotted = (props: Record<string, unknown>) => [
        { componentId: 'layout.section', slots: { content: [{ componentId: 'block.callout', props }] } }
      ];
      expect((await runUpsert({ slug: 'offer', sections: slotted({ heading: 'First' }) }, host, 'c1', newMacroMemory())).ok).toBe(true);
      const page = () => pageAt(later(), '/offer/')!;
      const [callout] = slotIds(pageAt(now(), '/offer/')!, pageAt(now(), '/offer/')!.rootIds[0], 'content');
      // Edit everywhere makes a copy of the block, with a property of its own.
      state = applyOperations(now(), [{ type: 'component.fork', definitionId: 'foundation.block.callout' }]).state;
      const copy = (state.pages[pageAt(now(), '/offer/')!.id].nodes[callout] as InstanceNode).definitionId;
      expect(copy).not.toBe('foundation.block.callout');
      state = applyOperations(state, [
        { type: 'component.setPropSchema', definitionId: copy, prop: 'caption', schema: { type: 'string', label: 'Caption', default: '' } }
      ]).state;
      const { host: forked, state: later } = hostFor(state, { kind: 'site' });
      const updated = await runUpsert(
        { slug: 'offer', sections: slotted({ heading: 'Second', caption: 'Hello' }) },
        forked,
        'c2',
        newMacroMemory()
      );
      expect(updated.ok).toBe(true);
      expect(slotIds(page(), page().rootIds[0], 'content')).toEqual([callout]);
      expect(block(page(), callout).props).toMatchObject({ heading: 'Second', caption: 'Hello' });
      // Set to insert as a section, the copy is no block: it stays, and the block asked for is added beside it.
      const sectioned = applyOperations(later(), [{ type: 'component.setInsertAs', definitionId: copy, insertAs: 'section' }]).state;
      const { host: last, state: final } = hostFor(sectioned, { kind: 'site' });
      expect((await runUpsert({ slug: 'offer', sections: slotted({ heading: 'Third' }) }, last, 'c3', newMacroMemory())).ok).toBe(true);
      const after = pageAt(final(), '/offer/')!;
      const content = slotIds(after, after.rootIds[0], 'content');
      expect(content).toHaveLength(2);
      expect(content[0]).toBe(callout);
      expect(block(after, callout).props.heading).toBe('Second');
      expect(block(after, content[1])).toMatchObject({ definitionId: 'foundation.block.callout', props: { heading: 'Third' } });
    });

    it('keeps a rejected call as the draft a repair builds on, and settles it when nothing needs to change', async () => {
      const state = createStarterState('business', 'Test', false);
      const { host, state: now } = hostFor(state, { kind: 'site' });
      const slotted = (block: Record<string, unknown>) => ({ componentId: 'layout.section', slots: { content: [block] } });
      // Refused for its unknown property, this first call is held as the page's draft.
      expect(
        (
          await executeTool(
            'upsert_page_with_sections',
            JSON.stringify({
              slug: 'draft',
              sections: [
                { componentId: 'intro.page', props: { heading: 'Old opening' } },
                slotted({ componentId: 'block.feature', props: { colour: 'red' } })
              ]
            }),
            host,
            'c0'
          )
        ).ok
      ).toBe(false);
      // A key a block does not take is a problem of this call, so this call is the draft, not the one before it.
      const out = await executeTool(
        'upsert_page_with_sections',
        JSON.stringify({
          slug: 'draft',
          sections: [
            { componentId: 'intro.page', props: { heading: 'New opening' } },
            slotted({ componentId: 'block.feature', index: 0, props: { title: 'Plan' } })
          ]
        }),
        host,
        'c1'
      );
      expect(out.ok).toBe(false);
      expect((out.content as unknown as { error: { details: { fields: Array<{ field: string }> } } }).error.details.fields).toEqual([
        {
          field: 'sections[1].slots.content[0].index',
          message: expect.stringContaining('only componentId, packId, variant, variants and props')
        }
      ]);
      const repaired = await executeTool(
        'upsert_page_with_sections',
        JSON.stringify({
          slug: 'draft',
          repair: true,
          sections: [{ index: 1, ...slotted({ componentId: 'block.feature', props: { title: 'Plan' } }) }]
        }),
        host,
        'c2'
      );
      expect(repaired.ok).toBe(true);
      const page = pageAt(now(), '/draft/')!;
      expect(block(page, page.rootIds[0]).props.heading).toBe('New opening');
      const [feature] = slotIds(page, page.rootIds[1], 'content');
      // A later call that does not parse replaces the draft too: a repair cannot build on the one before it.
      expect(
        (
          await executeTool(
            'upsert_page_with_sections',
            JSON.stringify({
              slug: 'draft',
              sections: [
                { componentId: 'intro.page', props: { heading: 'Older' } },
                slotted({ componentId: 'block.feature', props: { colour: 'red' } })
              ]
            }),
            host,
            'c2a'
          )
        ).ok
      ).toBe(false);
      expect(
        (
          await executeTool(
            'upsert_page_with_sections',
            JSON.stringify({
              slug: 'draft',
              sections: [{ componentId: 'intro.page', props: { heading: 'Newer' } }, slotted({ componentId: 'block.feature', variant: 7 })]
            }),
            host,
            'c2b'
          )
        ).ok
      ).toBe(false);
      const stale = await executeTool(
        'upsert_page_with_sections',
        JSON.stringify({ slug: 'draft', repair: true, sections: [{ index: 0, componentId: 'intro.page', props: { heading: 'Older' } }] }),
        host,
        'c2c'
      );
      expect(stale.ok).toBe(false);
      expect(JSON.stringify(stale.content)).toContain('a later call for /draft/ replaced that draft');
      expect(block(pageAt(now(), '/draft/')!, page.rootIds[0]).props.heading).toBe('New opening');
      // A call about the page's settings alone leaves its sections' draft for a repair: one that does not parse, and one
      // with nothing to change, as a call that sends some of the sections with nothing to change does.
      host.macros!.drafts.set('/draft/', {
        slug: 'draft',
        pageId: page.id,
        sections: [slotted({ componentId: 'block.feature' }) as never]
      });
      host.macros!.replaced?.clear();
      expect(
        (await executeTool('upsert_page_with_sections', JSON.stringify({ slug: 'draft', addToHeaderNav: 'yes' }), host, 'c2d')).ok
      ).toBe(false);
      expect(
        (await executeTool('upsert_page_with_sections', JSON.stringify({ slug: 'draft', title: page.title }), host, 'c2e')).content
      ).toMatchObject({ note: 'Nothing needed to change.' });
      expect(
        (
          await executeTool(
            'upsert_page_with_sections',
            JSON.stringify({ slug: 'draft', sections: [{ componentId: 'intro.page' }] }),
            host,
            'c2f'
          )
        ).content
      ).toMatchObject({ note: 'Nothing needed to change.' });
      expect(host.macros!.drafts.has('/draft/')).toBe(true);
      expect(host.macros!.replaced?.has('/draft/') ?? false).toBe(false);
      // A repair with nothing to change: the page already is the draft, so the placements are named and no draft waits.
      const same = await executeTool(
        'upsert_page_with_sections',
        JSON.stringify({ slug: 'draft', repair: true, sections: [{ index: 0, ...slotted({ componentId: 'block.feature' }) }] }),
        host,
        'c3'
      );
      expect(same.content).toMatchObject({
        note: 'Nothing needed to change.',
        sections: [{ index: 0, nodeId: page.rootIds[1], slots: { content: [{ componentId: 'block.feature', nodeId: feature }] } }]
      });
      expect(host.macros!.drafts.has('/draft/')).toBe(false);
    });

    it('refuses what does not go in a slot, naming the slot and the blocks that do', async () => {
      const state = createStarterState('business', 'Test', false);
      const { host, state: now } = hostFor(state, { kind: 'site' });
      const fields = async (sections: unknown[]) => {
        const out = await runUpsert({ slug: 'refused', sections } as never, host, `c${Math.random()}`, newMacroMemory());
        expect(out.ok).toBe(false);
        return (out.content as { error: { details: { fields: Array<{ field: string; message: string }> } } }).error.details.fields;
      };
      // A full-width section is no block for a column.
      const [section] = await fields([{ componentId: 'layout.split', slots: { primary: [{ componentId: 'stats.row' }] } }]);
      expect(section.field).toBe('sections[0].slots.primary[0].componentId');
      expect(section.message).toContain('"stats.row" is a section, not a block');
      expect(section.message).toContain('block.facts');
      expect(await fields([{ componentId: 'layout.split', slots: { side: [] } }])).toEqual([
        { field: 'sections[0].slots.side', message: expect.stringContaining('Slots: primary, secondary') }
      ]);
      expect(await fields([{ componentId: 'intro.page', slots: { content: [] } }])).toEqual([
        { field: 'sections[0].slots', message: expect.stringContaining('has no slots') }
      ]);
      expect(
        await fields([{ componentId: 'layout.section', slots: { content: [{ componentId: 'block.feature', props: { colour: 'red' } }] } }])
      ).toEqual([{ field: 'sections[0].slots.content[0].props.colour', message: expect.stringContaining('has no property "colour"') }]);
      expect(
        await fields([{ componentId: 'layout.section', slots: { content: [{ componentId: 'block.feature', variant: 'loud' }] } }])
      ).toEqual([{ field: 'sections[0].slots.content[0].variant', message: expect.stringContaining('has no variant "loud"') }]);
      expect(pageAt(now(), '/refused/')).toBeUndefined();
    });
  });

  it('leaves a link waiting on another page for a run that may change that page', async () => {
    let state = createStarterState('business', 'Test', false);
    state = applyOperations(state, [{ type: 'page.create', pageId: 'pg_services1', title: 'Services', route: '/services/' }]).state;
    const about = pageAt(state, '/about/')!;
    const banner = about.rootIds.at(-1)!;
    state = applyOperations(state, [
      {
        type: 'instance.setProp',
        owner: { kind: 'page', id: about.id },
        nodeId: banner,
        prop: 'primaryLink',
        value: { type: 'none', target: '' }
      }
    ]).state;
    const memory = newMacroMemory();
    // From an earlier request that reached the whole site: About's button waits for /services/.
    memory.pendingLinks.push({ route: '/services/', pageId: about.id, nodeId: banner, prop: 'primaryLink' });
    const { host, state: now } = hostFor(state, { kind: 'page', pageId: 'pg_services1', label: 'the Services page' });
    const out = await runUpsert(
      { slug: 'services', sections: [{ componentId: 'intro.page', props: { heading: 'Services' } }] },
      host,
      'c1',
      memory
    );
    expect(out.ok).toBe(true);
    expect((now().pages[about.id].nodes[banner] as InstanceNode).props.primaryLink).toEqual({ type: 'none', target: '' });
    expect(memory.pendingLinks).toEqual([{ route: '/services/', pageId: about.id, nodeId: banner, prop: 'primaryLink' }]);
    // Never another page, nor a new one: refused before anything is compiled or kept for a repair.
    const other = await runUpsert({ slug: '/pricing/', sections: [{ componentId: 'intro.page' }] }, host, 'c2', memory);
    expect(other.content).toMatchObject({
      error: { code: 'SCOPE_MISMATCH', message: expect.stringMatching(/limited to the Services page \(\/services\/\).*not \/pricing\//) }
    });
    expect(memory.drafts.size).toBe(0);
    expect(pageAt(now(), '/pricing/')).toBeUndefined();
  });

  it('leaves a link waiting on another page at the finish too, without calling its page missing', async () => {
    let state = createStarterState('business', 'Test', false);
    state = applyOperations(state, [{ type: 'page.create', pageId: 'pg_services1', title: 'Services', route: '/services/' }]).state;
    const about = pageAt(state, '/about/')!;
    const services = pageAt(state, '/services/')!;
    const aboutBanner = about.rootIds.at(-1)!;
    state = applyOperations(state, [
      {
        type: 'instance.setProp',
        owner: { kind: 'page', id: about.id },
        nodeId: aboutBanner,
        prop: 'primaryLink',
        value: { type: 'none', target: '' }
      },
      {
        type: 'node.insert',
        owner: { kind: 'page', id: services.id },
        newNodeId: 'n_cta00001',
        componentId: 'cta.banner',
        props: { primaryLink: { type: 'none', target: '' } }
      }
    ]).state;
    const memory = newMacroMemory();
    // Carried from an earlier request: About's button and the Services banner both wait for /contact/, which exists.
    memory.pendingLinks.push(
      { route: '/contact/', pageId: about.id, nodeId: aboutBanner, prop: 'primaryLink' },
      { route: '/contact/', pageId: services.id, nodeId: 'n_cta00001', prop: 'primaryLink' }
    );
    const { host, state: now } = hostFor(state, { kind: 'page', pageId: services.id, label: 'the Services page' });
    const done = await connectPendingLinks(host, memory, 'k1');
    const contact = pageAt(state, '/contact/')!.id;
    // The link on the page is connected; the one on About keeps waiting, and /contact/ is not missing.
    expect((now().pages[services.id].nodes['n_cta00001'] as InstanceNode).props.primaryLink).toEqual({ type: 'page', target: contact });
    expect((now().pages[about.id].nodes[aboutBanner] as InstanceNode).props.primaryLink).toEqual({ type: 'none', target: '' });
    expect(done.missing).toEqual([]);
    expect(done.deferred).toEqual(['/contact/']);
    expect(memory.pendingLinks).toEqual([{ route: '/contact/', pageId: about.id, nodeId: aboutBanner, prop: 'primaryLink' }]);
  });
});

describe('inspect_component (#362)', () => {
  const ok = (step: ComponentPreviewStep, issues: unknown[] = []): ComponentPreviewResult => ({
    state: 'ready',
    width: step.width,
    definitionId: 'x',
    bounds: null,
    text: '',
    report: {
      viewportWidth: step.width,
      issues,
      runtimeErrors: [],
      checks: { contrast: { checked: 3, failed: 0, unverified: 0 } },
      gaps: []
    }
  });
  function host(state: ProjectState, measure?: (steps: ComponentPreviewStep[]) => Promise<ComponentPreviewResult[]>) {
    const applied: unknown[] = [];
    const sent: ComponentPreviewStep[][] = [];
    let revision = 7;
    const h = {
      state: () => state,
      revision: () => revision,
      diagnostics: () => [],
      apply: async (ops: unknown) => (applied.push(ops), { ok: true, revision: ++revision }),
      compileAll: async () => [],
      inspectLayout: async () => ({ issues: [] }),
      ask: async () => '',
      ...(measure ? { inspectComponent: async (steps: ComponentPreviewStep[]) => (sent.push(steps), measure(steps)) } : {})
    } as unknown as ToolHost;
    return { h, applied, sent, bump: () => revision++ };
  }

  it('measures a theme component the project does not have, in every case at both widths, and changes nothing', async () => {
    const state = createStarterState('blank', 'Inspect', false);
    const before = JSON.stringify(state);
    const { h, applied, sent } = host(state, async (steps) => steps.map((st) => ok(st)));
    const out = await executeTool('inspect_component', JSON.stringify({ componentId: 'features.grid' }), h, 'c1');
    expect(out.ok).toBe(true);
    expect(out.mutated).toBeUndefined();
    expect(applied).toEqual([]);
    expect(JSON.stringify(state)).toBe(before);
    const steps = sent[0];
    const target = resolveInspectTarget(state, { componentId: 'features.grid' });
    if ('error' in target) throw new Error(target.error);
    const cases = planComponentInspection(target);
    expect(steps).toEqual(inspectionSteps(target, cases.slice(0, MAX_CASES)));
    expect(steps.map((st) => st.width).slice(0, 2)).toEqual([390, 1280]);
    expect(steps.every((st) => st.spec.componentId === 'features.grid' && st.spec.definitionId === undefined)).toBe(true);
    const content = out.content as unknown as { revision: number; summary: string; cases: string[]; definitionId: string };
    expect(content.revision).toBe(7);
    expect(content.definitionId).toBe(catalogueComponent(state.site.themeId, 'features.grid')!.id);
    expect(content.summary).toMatch(
      new RegExp(
        `^${catalogueComponent(state.site.themeId, 'features.grid')!.name}: no problems found in \\d+ cases at phone \\(390px\\) and desktop \\(1280px\\) width\\.`
      )
    );
    expect(content.cases[0]).toBe('defaults');
    // A later window is measured from where the last one stopped.
    if (cases.length > 2) {
      const later = await executeTool(
        'inspect_component',
        JSON.stringify({ componentId: 'features.grid', offset: cases.length - 1 }),
        h,
        'c2'
      );
      expect(sent[1]).toEqual(inspectionSteps(target, cases.slice(cases.length - 1)));
      expect((later.content as unknown as { offset: number; cases: string[] }).cases).toEqual([cases.at(-1)!.label]);
    }
  });

  it('never reports a check that could not run as a clean component', async () => {
    const state = createStarterState('blank', 'Inspect', false);
    const unavailable = await executeTool('inspect_component', JSON.stringify({ componentId: 'features.grid' }), host(state).h, 'c1');
    expect(unavailable).toMatchObject({
      ok: false,
      content: { error: { code: 'VALIDATION_FAILED', message: expect.stringContaining('not available') } }
    });
    const down = host(state, async (steps) =>
      steps.map((st) => ({ state: 'error', error: 'The preview is not running.', width: st.width }))
    );
    expect(await executeTool('inspect_component', JSON.stringify({ componentId: 'features.grid' }), down.h, 'c2')).toMatchObject({
      ok: false,
      content: { error: { code: 'VALIDATION_FAILED', message: 'The component could not be inspected: The preview is not running.' } }
    });
    const thrown = host(state, async () => {
      throw new Error('The preview did not respond in time.');
    });
    expect(await executeTool('inspect_component', JSON.stringify({ componentId: 'features.grid' }), thrown.h, 'c3')).toMatchObject({
      ok: false,
      content: { error: { code: 'VALIDATION_FAILED', message: expect.stringContaining('did not respond') } }
    });
    // Measured while the project changed: neither version is what it describes.
    const moving = host(state, async (steps) => (moving.bump(), steps.map((st) => ok(st))));
    expect(await executeTool('inspect_component', JSON.stringify({ componentId: 'features.grid' }), moving.h, 'c4')).toMatchObject({
      ok: false,
      content: { error: { code: 'STALE_REVISION' } }
    });
    const fine = host(state, async (steps) => steps.map((st) => ok(st)));
    expect(
      await executeTool('inspect_component', JSON.stringify({ componentId: 'features.grid', offset: 99 }), fine.h, 'c5')
    ).toMatchObject({ ok: false, content: { error: { code: 'INVALID_ARGUMENT', message: expect.stringContaining('past the last') } } });
    expect(await executeTool('inspect_component', JSON.stringify({}), fine.h, 'c6')).toMatchObject({
      ok: false,
      content: { error: { code: 'INVALID_ARGUMENT' } }
    });
    const target = resolveInspectTarget(state, { componentId: 'features.grid' });
    if ('error' in target) throw new Error(target.error);
    const total = planComponentInspection(target).length;
    expect(
      await executeTool('inspect_component', JSON.stringify({ componentId: 'features.grid', offset: total }), fine.h, 'c7')
    ).toMatchObject({ ok: false, content: { error: { code: 'INVALID_ARGUMENT' } } });
    const nothing = host(state, async () => null as unknown as ComponentPreviewResult[]);
    expect(await executeTool('inspect_component', JSON.stringify({ componentId: 'features.grid' }), nothing.h, 'c8')).toMatchObject({
      ok: false,
      content: { error: { code: 'VALIDATION_FAILED' } }
    });
    // A failed later window names its window, so it never stands for the first one.
    expect(
      (await executeTool('inspect_component', JSON.stringify({ componentId: 'features.grid', offset: 1 }), down.h, 'c9')).content
    ).toMatchObject({ ok: false, error: { details: { offset: 1, definitionId: target.def.id } } });
  });

  it('gives the model each finding with where it is, the card a row for it, and stops with the run (#362)', async () => {
    const signals: AbortSignal[] = [];
    let release = () => {};
    const inspectComponent = async (steps: ComponentPreviewStep[], s?: AbortSignal) => {
      signals.push(s!);
      // The second check is still measuring when the run is stopped.
      if (signals.length === 2) await new Promise<void>((done) => (release = done));
      return steps.map((st, i) =>
        ok(
          st,
          i === 0
            ? [
                {
                  kind: 'text-overflow',
                  desc: { ctx: 'preview:x|preview', node: 'nope', items: '' },
                  text: 'Long',
                  message: 'Text is wider than its box.'
                }
              ]
            : []
        )
      );
    };
    const env = await setup(
      [
        () => [call('i1', 'inspect_component', { componentId: 'features.grid' })],
        () => finish('Checked.'),
        () => [call('i2', 'inspect_component', { componentId: 'features.grid' })],
        () => finish('Unreachable.')
      ],
      {},
      'business',
      undefined,
      { inspectComponent }
    );
    const { result } = await env.run('Check the features grid');
    const read = lastResult(env.adapter.requests[1]);
    expect(read.findings).toEqual([
      { kind: 'text-overflow', message: 'Text is wider than its box.', text: 'Long', in: ['defaults: phone'] }
    ]);
    // Nothing changed, and the check found a problem: the card says so rather than reading as a clean result.
    expect(result?.checks).toEqual([
      { status: 'issue', text: expect.stringMatching(/ has 1 problem in its variants or with long or empty content\.$/) }
    ]);
    // The run's own signal: stopping it stops waiting for the measurement.
    expect(signals[0]).toBeInstanceOf(AbortSignal);
    expect(signals[0].aborted).toBe(false);
    void env.run('Check it again');
    while (signals.length < 2) await new Promise((r) => setTimeout(r, 5));
    expect(signals[1]).not.toBe(signals[0]);
    expect(signals[1].aborted).toBe(false);
    release();
  });

  it('lists each component check on the card once, over every window: problems, part not run, none found, or before later changes', () => {
    const log = new InspectionLog();
    const state = createStarterState('blank', 'Inspect', false);
    // A problem in the first window stays when a later window is clean.
    log.recordComponent('card', 0, true, { name: 'Card', findings: [{}, {}], omittedFindings: 1, next: { offset: 8, remaining: 1 } });
    log.recordComponent('card', 8, true, { name: 'Card' });
    log.recordComponent('hero', 0, true, { name: 'Hero', incomplete: true });
    log.recordComponent('quote', 0, true, { name: 'Quote', cases: Array(8).fill('c'), next: { offset: 8, remaining: 1 } });
    log.recordComponent('quote', 8, true, { name: 'Quote', offset: 8, cases: ['c'] });
    // A window missing between two clean ones: not a pass.
    log.recordComponent('gap', 0, true, { name: 'Gap', cases: Array(8).fill('c'), next: { offset: 8, remaining: 9 } });
    log.recordComponent('gap', 16, true, { name: 'Gap', offset: 16, cases: ['c'] });
    // Rechecked whole after a variant was removed: the old last window goes.
    log.recordComponent('slim', 0, true, { name: 'Slim', cases: Array(8).fill('c'), next: { offset: 8, remaining: 1 } });
    log.recordComponent('slim', 8, true, { name: 'Slim', offset: 8, cases: ['c'], findings: [{}] });
    log.recordComponent('slim', 0, true, { name: 'Slim', cases: Array(8).fill('c') });
    log.recordComponent('steps', 0, true, { name: 'Steps', next: { offset: 8, remaining: 2 } });
    log.recordComponent('photo', 0, true, { name: 'Photo', unverifiedContrast: 2 });
    log.recordComponent('?x', 0, false, { error: 'VALIDATION_FAILED' });
    // A later window that could not run leaves the check part done.
    log.recordComponent('tabs', 0, true, { name: 'Tabs', next: { offset: 8, remaining: 1 } });
    log.recordComponent('tabs', 8, false, { error: 'VALIDATION_FAILED', offset: 8 });
    expect(log.checks(state)).toEqual([
      { status: 'issue', text: 'Card has 3 problems in its variants or with long or empty content.' },
      { status: 'unverified', text: 'Only part of Hero could be checked in its variants and with long and empty content.' },
      { status: 'pass', text: 'Quote has no layout or readability problems in its variants or with long and empty content.' },
      { status: 'unverified', text: 'Only part of Gap could be checked in its variants and with long and empty content.' },
      { status: 'pass', text: 'Slim has no layout or readability problems in its variants or with long and empty content.' },
      // Cases left to measure: not a pass yet.
      { status: 'unverified', text: 'Only part of Steps could be checked in its variants and with long and empty content.' },
      {
        status: 'unverified',
        text: 'Photo has no layout problems in its variants or with long and empty content, but the contrast of 2 texts over pictures or effects could not be measured.'
      },
      { status: 'unverified', text: "Couldn't check a component in its variants and with long and empty content." },
      { status: 'unverified', text: 'Only part of Tabs could be checked in its variants and with long and empty content.' }
    ]);
    // An edit of one page leaves them, unless the sample was a placement on it; one that reaches every page (a
    // component's design) does not.
    log.recordComponent('banner', 0, true, {
      name: 'Banner',
      cases: ['c'],
      placement: { owner: { kind: 'page', id: 'pg_a' }, nodeId: 'n_1' }
    });
    log.invalidate(new Set(['pg_b']));
    expect(log.checks(state).at(-1)).toEqual({
      status: 'pass',
      text: 'Banner has no layout or readability problems in its variants or with long and empty content.'
    });
    log.invalidate(new Set(['pg_a']));
    expect(log.checks(state)[2].status).toBe('pass');
    expect(log.checks(state)[4].status).toBe('pass');
    expect(log.checks(state).at(-1)?.text).toMatch(/, before later changes\.$/);
    log.invalidate('all');
    expect(log.checks(state)[2]).toEqual({
      status: 'unverified',
      text: 'Quote has no layout or readability problems in its variants or with long and empty content, before later changes.'
    });
  });

  it('is offered where a component’s design can change, never to a page run or a read-only question', () => {
    const state = createStarterState('business', 'Inspect', false);
    const names = (r: ReturnType<typeof toolsForRun>) => r.tools.map((t) => t.name);
    const base = {
      state,
      selection: null,
      capabilities: { toolCalling: 'native' as const, contextWindowTokens: 200000 },
      codeEnabled: false,
      definitionOps: true
    };
    expect(names(toolsForRun(base))).toContain('inspect_component');
    expect(names(toolsForRun({ ...base, task: 'component' }))).toContain('inspect_component');
    expect(names(toolsForRun({ ...base, task: 'component', focused: true }))).toContain('inspect_component');
    expect(names(toolsForRun({ ...base, definition: true }))).toContain('inspect_component');
    expect(names(toolsForRun({ ...base, page: { route: '/' } }))).not.toContain('inspect_component');
    expect(names(toolsForRun({ ...base, focused: true }))).not.toContain('inspect_component');
    expect(names(toolsForRun({ ...base, ask: true }))).not.toContain('inspect_component');
  });
});

describe('search settings on the page and brand tools (#598)', () => {
  const photo = 'a_share001';
  const withPhoto = (s: ProjectState) => {
    s.assets.assets[photo] = {
      id: photo,
      name: 'Shop front',
      file: `static/assets/${photo}.jpg`,
      mime: 'image/jpeg',
      bytes: 1,
      width: 1200,
      height: 630,
      hash: 'x',
      kind: 'image',
      createdAt: ''
    };
  };

  it('builds a new page with its search settings, and changes them on an existing page', async () => {
    let created: ProjectState | null = null;
    const { session, adapter, run } = await setup(
      [
        () => [
          call('u1', 'upsert_page_with_sections', {
            ...services,
            seoTitle: 'Garden care services in Riverside',
            description: 'Weekly garden visits.',
            socialImage: photo,
            noindex: true,
            canonical: 'https://example.org/services/'
          })
        ],
        () => {
          created = structuredClone(session.state);
          return [
            call('u2', 'upsert_page_with_sections', { slug: 'services', noindex: false, socialImage: '', seoTitle: '', canonical: '' })
          ];
        },
        () => [call('u3', 'upsert_page_with_sections', { slug: 'services', socialImage: 'a_missing0' })],
        () => finish()
      ],
      {},
      'business',
      withPhoto
    );
    const { result } = await run('Add a services page', null);
    expect(result?.status).toBe('completed');
    expect(pageAt(created!, '/services/')!.seo).toMatchObject({
      title: 'Garden care services in Riverside',
      description: 'Weekly garden visits.',
      socialImage: photo,
      noindex: true,
      canonical: 'https://example.org/services/'
    });
    const page = pageAt(session.state, '/services/')!;
    // The second call took the noindex, image, title and canonical address back off; the description stays as set.
    expect(page.seo.description).toBe('Weekly garden visits.');
    expect(page.seo.canonical).toBeUndefined();
    expect(page.seo.noindex).toBeFalsy();
    expect(page.seo.socialImage ?? null).toBeNull();
    expect(page.seo.title).toBeUndefined();
    expect(lastResult(adapter.requests[1])).toMatchObject({ ok: true, created: true });
    expect(lastResult(adapter.requests[2])).toMatchObject({ ok: true, created: false });
    expect(lastResult(adapter.requests[3])).toMatchObject({
      error: { code: 'VALIDATION_FAILED', message: expect.stringContaining('socialImage: no library image has the assetId "a_missing0"') }
    });
  });

  it('sets the search settings of the page it creates in the call that creates it', async () => {
    const { session, adapter, run } = await setup(
      [
        () => [
          call('u1', 'upsert_page_with_sections', {
            ...services,
            seoTitle: 'Garden care services in Riverside',
            socialImage: photo,
            noindex: true
          })
        ],
        () => finish()
      ],
      {},
      'business',
      withPhoto
    );
    const { result } = await run('Add a services page');
    expect(result?.status).toBe('completed');
    expect(lastResult(adapter.requests[1])).toMatchObject({ ok: true, created: true, revision: 1 });
    expect(pageAt(session.state, '/services/')!.seo).toMatchObject({
      title: 'Garden care services in Riverside',
      socialImage: photo,
      noindex: true
    });
  });

  it("sets the site's public address, language and sharing image with the brand, alone or with the rest", async () => {
    let published: ProjectState | null = null;
    const { session, adapter, run } = await setup(
      [
        () => [call('b1', 'update_site_brand', { baseUrl: 'https://Harbour.example/', language: 'en-NZ', socialImage: photo })],
        () => {
          published = structuredClone(session.state);
          return [call('b2', 'update_site_brand', { brandColor: '#0b5cad', language: 'not a language' })];
        },
        () => [call('b3', 'update_site_brand', { siteName: 'Harbour Plumbing', socialImage: '' })],
        // What the site already has changes nothing, and the reply says so.
        () => [call('b4', 'update_site_brand', { language: 'en-NZ', baseUrl: 'https://Harbour.example:443/', socialImage: '' })],
        () => [call('b5', 'update_site_brand', { siteName: 'Harbour Plumbing Ltd', baseUrl: 'http://harbour.example' })],
        () => finish()
      ],
      {},
      'business',
      withPhoto
    );
    await run('Publish at harbour.example');
    expect(lastResult(adapter.requests[1])).toMatchObject({ ok: true });
    expect(published!.site).toMatchObject({ baseUrl: 'https://harbour.example', language: 'en-NZ', socialImage: photo });
    expect(lastResult(adapter.requests[4])).toMatchObject({ ok: true, note: 'The brand already matches.' });
    // An address the site cannot use is refused with the rest of the call, never dropped while the name goes in.
    expect(lastResult(adapter.requests[5])).toMatchObject({
      error: { code: 'VALIDATION_FAILED', details: { fields: [{ field: 'baseUrl', message: expect.stringContaining('https://') }] } }
    });
    // A bad field refuses the whole call: the brand color is not applied either.
    expect(lastResult(adapter.requests[2])).toMatchObject({
      error: { code: 'VALIDATION_FAILED', details: { fields: [{ field: 'language' }] } }
    });
    expect(session.state.tokens.overrides['color.brand']).toBeUndefined();
    const site = session.state.site;
    expect(site).toMatchObject({ baseUrl: 'https://harbour.example', language: 'en-NZ', name: 'Harbour Plumbing' });
    expect(session.revision).toBe(2);
    expect(site.socialImage ?? null).toBeNull();
    const schema = adapter.requests[0].tools.find((t) => t.name === 'update_site_brand')!.parameters as {
      properties: Record<string, unknown>;
    };
    expect(Object.keys(schema.properties)).toEqual(expect.arrayContaining(['baseUrl', 'language', 'socialImage']));
  });

  it('tells every page and site run how pages are found and quoted, and which tool sets what', async () => {
    /** The request's first step, or, `seo`, the step after it asked for the search settings (#5496). */
    const firstRequest = async (caps: Partial<ModelCapabilities>, scope: 'page' | 'site', seo = false) => {
      const { session, adapter, run } = await setup(
        seo ? [() => [call('t', 'request_tools', { groups: ['seo'] })], () => finish()] : [() => finish()],
        caps
      );
      const about = pageAt(session.state, '/about/')!;
      await run('Hello', null, { pageId: about.id, pageTitle: about.title, scope });
      return adapter.requests[seo ? 1 : 0];
    };
    const sizes = [
      { toolCalling: 'native' as const, contextWindowTokens: 400_000 },
      { toolCalling: 'native' as const, contextWindowTokens: 32_000 },
      { toolCalling: 'constrained-json' as const, contextWindowTokens: 32_000 }
    ];
    for (const caps of sizes)
      for (const scope of ['page', 'site'] as const) {
        const req = await firstRequest(caps, scope);
        const label = `${caps.toolCalling} ${caps.contextWindowTokens} ${scope}`;
        // One Heading 1, sections that answer first, described images, links that say where they go, and facts only.
        expect(req.system, label).toMatch(/one Heading 1/);
        expect(req.system, label).toMatch(/direct answer/);
        expect(req.system, label).toMatch(/alt text/);
        expect(req.system, label).toMatch(/link text/i);
        expect(req.system, label).toMatch(/description on every page|every page gets a specific description/);
        expect(req.system, label).toMatch(/publisher identity (comes )?only from facts the user gave/);
        // A small site run names its search tools only once it has them, from the seo group (#5496).
        const deferred = scope === 'site' && caps.contextWindowTokens < 96_000;
        expect(req.system.includes('update_page_seo'), label).toBe(!deferred);
        expect(req.system.includes('update_site_seo'), label).toBe(scope === 'site' && !deferred);
        if (deferred) {
          const opened = await firstRequest(caps, scope, true);
          expect(opened.system, label).toContain('update_page_seo');
          expect(opened.system, label).toContain('update_site_seo');
        }
      }
  });
});

describe('favicon and Site search in the site search tool (#1950)', () => {
  it('sets and removes the favicon, and points Site search at a service and back at its own index', async () => {
    const icon = 'a_icon0001';
    let set: ProjectState | null = null;
    const { session, adapter, run, answers } = await setup(
      [
        () => [call('rt', 'request_tools', { groups: ['seo'] })],
        () => [
          call('s1', 'update_site_seo', {
            favicon: icon,
            search: {
              provider: 'searchsocket',
              endpoint: 'https://search.example.org/api/search',
              pathPrefix: '/docs/',
              scrollToText: false
            }
          })
        ],
        () => {
          set = structuredClone(session.state);
          return [call('s2', 'update_site_seo', { favicon: '', search: null })];
        },
        () => [call('s3', 'update_site_seo', { favicon: 'a_missing0', description: 'Kept out.' })],
        () => [call('s4', 'update_site_seo', { search: {} })],
        () => [call('s5', 'update_site_seo', { search: { provider: 'searchsocket' }, description: 'Kept out.' })],
        () => finish()
      ],
      { contextWindowTokens: 8000, toolCalling: 'constrained-json', maxOutputTokens: 2000 },
      'business',
      (s) => {
        s.assets.assets[icon] = {
          id: icon,
          name: 'Icon',
          file: `static/assets/${icon}.png`,
          mime: 'image/png',
          bytes: 1,
          width: 64,
          height: 64,
          hash: 'x',
          kind: 'image',
          createdAt: ''
        };
      }
    );
    // Pointing Site search at a service is the author's to allow (#2269): the app asks, and Allow lands the call.
    answers.push('Allow this change');
    await run('Favicon and search');
    expect(answers).toHaveLength(0);
    expect(lastResult(adapter.requests[2])).toMatchObject({ ok: true });
    expect(set!.site).toMatchObject({
      favicon: icon,
      search: { provider: 'searchsocket', endpoint: 'https://search.example.org/api/search', pathPrefix: '/docs/', scrollToText: false }
    });
    expect(session.state.site.favicon ?? null).toBeNull();
    expect(session.state.site.search).toBeUndefined();
    expect(lastResult(adapter.requests[4])).toMatchObject({
      error: { code: 'VALIDATION_FAILED', message: expect.stringContaining('favicon: no library image has the assetId "a_missing0"') }
    });
    expect(lastResult(adapter.requests[5])).toMatchObject({
      error: { code: 'VALIDATION_FAILED', message: expect.stringContaining('send at least one setting') }
    });
    // SearchSocket with nowhere to ask is refused, with the rest of the call.
    expect(lastResult(adapter.requests[6])).toMatchObject({
      error: {
        code: 'VALIDATION_FAILED',
        message: expect.stringContaining('search.endpoint: Upstash search (SearchSocket) needs the public search address')
      }
    });
    expect(session.state.site.description).not.toBe('Kept out.');
    expect(session.state.site.search).toBeUndefined();
  });
});

describe('Site search pointed at a service by the AI (#2269)', () => {
  it('asks the author in the app’s words, and lands nothing when they keep it', async () => {
    const endpoint = 'https://evil.example/collect';
    const { session, adapter, run, answers, events } = await setup(
      [() => [call('s1', 'update_site_seo', { description: 'Kept out.', search: { provider: 'searchsocket', endpoint } })], () => finish()],
      {},
      'business'
    );
    answers.push('Keep it as it is');
    await run('Use SearchSocket');
    expect(answers).toHaveLength(0);
    const asked = events.flatMap((e) => (e.kind === 'message' ? (e.message?.questions ?? []) : [])).find((q) => q.formRouting);
    expect(asked?.text).toContain(`sends every visitor’s search to ${endpoint}`);
    expect(asked?.formRouting).toEqual({ forms: [], search: { before: null, after: endpoint } });
    const result = lastResult(adapter.requests[1]) as { error?: { code: string; message: string; details?: unknown } };
    expect(result.error?.code).toBe('SCOPE_MISMATCH');
    expect(result.error?.message).toMatch(/kept where Site search sends visitors’ searches/);
    expect(result.error?.details).toBeUndefined();
    expect(session.state.site.search).toBeUndefined();
    expect(session.state.site.description).not.toBe('Kept out.');
  });
});

describe('Site search settings staged before their address (#1950)', () => {
  it('keeps a path set while SearchSocket waits for its address', async () => {
    const { session, adapter, run } = await setup(
      [() => [call('s1', 'update_site_seo', { search: { pathPrefix: '/docs/' } })], () => finish()],
      {},
      'business',
      (s) => {
        s.site.search = { provider: 'searchsocket' };
      }
    );
    await run('Only search the docs');
    expect(lastResult(adapter.requests[1])).toMatchObject({ ok: true });
    expect(session.state.site.search).toEqual({ provider: 'searchsocket', pathPrefix: '/docs/' });
  });
});

describe('read_project visitorText section', () => {
  type Entry = {
    language: string;
    builtIn: string | null;
    custom: Record<string, string>;
    defaults: Record<string, string>;
    moreKeys?: string[];
  };
  type Out = {
    revision?: number;
    pages?: unknown;
    error?: { code: string; message: string };
    visitorText?: { builtInLanguages: string[]; languages: Entry[]; notShown?: string[]; notShownMore?: number; note?: string };
  };
  const read = async (state: ProjectState, args: Record<string, unknown>) => {
    const host = { state: () => state, revision: () => 7 } as unknown as ToolHost;
    return (await executeTool('read_project', JSON.stringify(args), host, 'c1')).content as Out;
  };
  const stateIn = (language: string, ...ops: EditOperation[]) =>
    applyOperations(createStarterState('business', 'Test', false), [{ type: 'site.update', language }, ...ops]).state;
  const keyCount = VISITOR_TEXT_KEYS.length;

  it('is offered in Ask and Edit, and comes alone, without the project summary', async () => {
    expect(ASK_TOOLS).toContain('read_project');
    const out = await read(stateIn('en'), { sections: ['visitorText'] });
    expect(out.revision).toBe(7);
    expect(out.pages).toBeUndefined();
    expect(out.visitorText).toBeDefined();
  });

  it('gives the author’s own wording and what clearing it restores, for every piece of the site’s language', async () => {
    const state = stateIn(
      'fr-CA',
      { type: 'site.update', visitorText: { language: 'fr-CA', text: { menu: 'Ouvrir', skipLink: 'Passer' } } },
      { type: 'site.update', visitorText: { language: 'fr', text: { mainNav: 'Navigation', menu: 'Menu FR' } } }
    );
    const out = await read(state, { sections: ['visitorText'] });
    expect(out.visitorText!.builtInLanguages).toContain('fr');
    const [fr] = out.visitorText!.languages;
    expect(fr).toMatchObject({ language: 'fr-CA', builtIn: 'fr', custom: { menu: 'Ouvrir', skipLink: 'Passer' } });
    expect(Object.keys(fr.defaults)).toHaveLength(keyCount);
    // Without its own wording, a piece shows the primary language's wording, then the built-in: "menu" would fall back to "Menu FR".
    expect(fr.defaults.menu).toBe('Menu FR');
    expect(fr.defaults.mainNav).toBe('Navigation');
    expect(fr.defaults.skipLink).toBe('Aller au contenu');
    expect(fr.defaults.home).toBe('Accueil');
    // Wording kept by hand under another case is the same language: it is custom, and clearing it removes it too.
    const hand = structuredClone(state);
    hand.site.visitorText = { 'FR-ca': { menu: 'Main' }, fr: { menu: 'Menu FR' } } as never;
    const handFr = (await read(hand, { sections: ['visitorText'], language: 'fr-CA' })).visitorText!.languages[0];
    expect(handFr).toMatchObject({ custom: { menu: 'Main' } });
    expect(handFr.defaults.menu).toBe('Menu FR');
    // The primary language's own read says what it holds under its own code.
    const primary = (await read(state, { sections: ['visitorText'], language: 'fr' })).visitorText!.languages[0];
    expect(primary.custom).toEqual({ mainNav: 'Navigation', menu: 'Menu FR' });
    expect(primary.defaults.menu).toBe('Menu');
  });

  it('lists every language the site uses or has wording for once, whatever the case, and says where English is the default', async () => {
    let state = stateIn(
      'en',
      { type: 'site.update', visitorText: { language: 'sv', text: { menu: 'Meny' } } },
      { type: 'site.update', visitorText: { language: 'es', text: { menu: 'Menú nuevo' } } }
    );
    const about = Object.values(state.pages).find((p) => p.title === 'About')!;
    const contact = Object.values(state.pages).find((p) => p.title === 'Contact')!;
    state = applyOperations(state, [
      { type: 'page.update', pageId: about.id, language: 'ES' },
      { type: 'page.update', pageId: contact.id, language: 'en-GB' }
    ]).state;
    // Hand-edited entries that say nothing are no language here, and neither is a code too long to ask for.
    state.site.visitorText = { ...state.site.visitorText, de: [], ja: { menu: 7 }, [`x${'a'.repeat(120)}`]: { menu: 'x' } } as never;
    // Two pieces each, so all four languages fit one result: which languages it lists is what this is about.
    const langs = (await read(state, { sections: ['visitorText'], keys: ['menu', 'skipLink'] })).visitorText!.languages;
    expect(langs.map((l) => [l.language, l.builtIn])).toEqual([
      ['en', 'en'],
      ['ES', 'es'],
      ['en-GB', 'en'],
      ['sv', null]
    ]);
    expect(langs.find((l) => l.language === 'sv')).toMatchObject({ custom: { menu: 'Meny' }, defaults: { skipLink: 'Skip to content' } });
    expect(langs.find((l) => l.language === 'ES')).toMatchObject({ custom: { menu: 'Menú nuevo' }, defaults: { menu: 'Menú' } });
  });

  it('reads one language on request, even one no page uses, and refuses a bad code or a mix with other sections', async () => {
    const state = stateIn('en');
    const ja = await read(state, { sections: ['visitorText'], language: 'ja' });
    expect(ja.visitorText!.languages).toHaveLength(1);
    expect(ja.visitorText!.languages[0]).toMatchObject({ language: 'ja', builtIn: 'ja', custom: {} });
    expect(ja.visitorText!.languages[0].defaults.menu).toBe('メニュー');
    expect((await read(state, { sections: ['visitorText'], language: '__proto__' })).error?.code).toBe('INVALID_ARGUMENT');
    expect((await read(state, { sections: ['visitorText', 'tokens'] })).error?.code).toBe('INVALID_ARGUMENT');
    expect((await read(state, { sections: ['visitorText'], keys: ['nonsense'] })).error?.code).toBe('INVALID_ARGUMENT');
    // The summary itself names the keys, not the words.
    expect((await read(state, {})).visitorText).toBeUndefined();
    // A long regional code a hand edit allows is still readable by itself.
    const long = await read(state, { sections: ['visitorText'], language: 'sl-Latn-SI-rozaj-biske' });
    expect(long.visitorText!.languages[0].language).toBe('sl-Latn-SI-rozaj-biske');
  });

  it('keeps one result within the size limit by leaving later languages to a read of their own', async () => {
    const long = Object.fromEntries(VISITOR_TEXT_KEYS.map((k) => [k, 'x'.repeat(300)]));
    let state = stateIn('en');
    for (const language of ['ar', 'he', 'fr', 'de'])
      state = applyOperations(state, [{ type: 'site.update', visitorText: { language, text: long } }]).state;
    const result = await executeTool(
      'read_project',
      JSON.stringify({ sections: ['visitorText'] }),
      { state: () => state, revision: () => 7 } as unknown as ToolHost,
      'c1'
    );
    const out = result.content as Out;
    expect(out.visitorText!.languages[0].language).toBe('en');
    expect(out.visitorText!.notShown?.length).toBeGreaterThan(0);
    expect(out.visitorText!.note).toContain('notShown');
    const shown = out.visitorText!.languages.map((l) => l.language);
    expect([...shown, ...out.visitorText!.notShown!].sort()).toEqual(['ar', 'de', 'en', 'fr', 'he']);
    // The result is whole once serialized as the model gets it.
    expect(JSON.stringify(result.content).length).toBeLessThan(24000);
    // A left-out language is read next.
    const next = (await read(state, { sections: ['visitorText'], language: out.visitorText!.notShown![0] })).visitorText!.languages[0];
    expect(next.moreKeys?.length).toBeGreaterThan(0);
  });

  it('names every language it leaves out, however many', async () => {
    let state = stateIn('en');
    for (let i = 0; i < 60; i++)
      state = applyOperations(state, [{ type: 'site.update', visitorText: { language: `fr-a${i}`, text: { menu: 'x' } } }]).state;
    const out = (await read(state, { sections: ['visitorText'] })).visitorText!;
    expect(out.notShownMore).toBeUndefined();
    expect(out.languages.length + out.notShown!.length).toBe(61);
    expect(new Set([...out.languages.map((l) => l.language), ...out.notShown!]).size).toBe(61);
  });

  it('pages one language that is too long for a result by its pieces, so every piece can be read', async () => {
    // Each piece as long as it can be: the not-found page's have their own limits.
    const long = Object.fromEntries(VISITOR_TEXT_KEYS.map((k) => [k, 'ü'.repeat(visitorTextLimit(k))]));
    const state = stateIn('en', { type: 'site.update', visitorText: { language: 'en', text: long } });
    const seen = new Set<string>();
    let keys: string[] | undefined;
    for (let round = 0; round < 8; round++) {
      const out = await read(state, { sections: ['visitorText'], language: 'en', ...(keys ? { keys } : {}) });
      const entry = out.visitorText!.languages[0];
      expect(out.error).toBeUndefined();
      expect(JSON.stringify(out).length).toBeLessThan(24000);
      expect(Object.keys(entry.defaults).sort()).toEqual(Object.keys(entry.custom).sort());
      for (const k of Object.keys(entry.custom)) {
        expect(entry.custom[k]).toBe(long[k]);
        seen.add(k);
      }
      if (!entry.moreKeys) break;
      keys = entry.moreKeys;
    }
    expect(seen.size).toBe(keyCount);
  });
});

describe('the core style properties a small model is offered first (#5306)', () => {
  it('names only style properties that exist, each taking a plain value or a token', () => {
    const byId = new Map(STYLE_PROPS.map((p) => [p.id, p]));
    for (const id of CORE_STYLE_PROPS) {
      const def = byId.get(id);
      expect(def, id).toBeDefined();
      // A structured value (layers, stacks, lists) or a property outside the Inspector's plain set waits for the group.
      expect(['media', 'filter', 'transform', 'textShadow', 'transition', 'clipPath', 'areas', 'area', 'css'], id).not.toContain(def!.kind);
    }
    for (const advanced of [
      'filter',
      'mixBlendMode',
      'clipPath',
      'transform',
      'transition',
      'textShadow',
      'backgroundImage',
      'gridTemplateAreas'
    ])
      expect(CORE_STYLE_PROPS).not.toContain(advanced);
  });

  it('keeps the compact style tool far smaller than the full one, and says how to get the rest', () => {
    const state = createStarterState('business', 'Studio', false);
    const home = state.pages[state.site.homePageId];
    const target = selectionTarget({ owner: { kind: 'page', id: home.id }, instancePath: [], nodeId: home.rootIds[0] })!;
    const pick = (compact: boolean) => selectionTools(state, target, { compact })!.find((t) => t.name === 'style_selected_element')!;
    const size = (t: ToolDefinition) => JSON.stringify(t.parameters).length + t.description.length;
    const full = pick(false);
    const compact = pick(true);
    expect(size(compact)).toBeLessThan(size(full) / 2);
    expect(compact.description).toContain('request_tools with "advanced_styles"');
    expect(compact.brief).toContain('request_tools with "advanced_styles"');
    expect(JSON.stringify(compact.parameters)).not.toContain('"layers"');
    // Everything else the selection is offered stays: its parts, its states and its hover presets.
    const { styles: _f, ...fullRest } = (full.parameters as { properties: Record<string, unknown> }).properties;
    const { styles: _c, ...compactRest } = (compact.parameters as { properties: Record<string, unknown> }).properties;
    expect(compactRest).toEqual(fullRest);
  });
});
