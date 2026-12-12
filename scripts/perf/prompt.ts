/**
 * What each model turn of an AI run sends, and how much of it a provider can serve from its prompt cache
 * (scripts/perf/README.md, "Prompts"): `npm run perf:prompt -- [--fixture small,large] [--scenario site,page,...]
 * [--iterations 3] [--out file] [--app <checkout>]`.
 *
 * Every model turn of a run sends the whole prompt again (the tools, the instructions and the conversation so far), and
 * what a provider does not have to process afresh is what it reads from its cache. That is only visible in what the
 * provider receives, which the built app sends to a provider's own address and nowhere else, so this measures the run
 * in-process instead: the orchestrator, the project session and the provider adapters (with their SDKs, serializing
 * each request exactly as they do in the app) run on the fixture's project, against scripted servers answered through
 * the adapters' `fetch`. No network, no live provider. The Messages server applies Anthropic's prompt caching rule
 * (prompt-cache.ts) to every request; the Responses server records what each request has in common with the one before
 * it, which OpenAI's automatic cache can reuse.
 *
 * Scenarios, the same for both providers (SCENARIOS below), each one or more requests of scripted model turns:
 * - `site`: a whole-site request of ten turns: read the project, read the home page, change the hero's heading, read
 *   the home page again, change the brand color, add a page, build a new component (which changes a tool on offer: the
 *   page tool can place it from then on), read the project's components, validate, and finish.
 * - `page`: a request limited to the home page: read it, change the hero's heading, set its description, finish.
 * - `selection`: a request about the selected hero: change its heading, finish.
 * - `ask`: a question: read the project, read the home page, answer.
 * - `state`: a whole-site request that changes what later turns are offered and told: define a collection, add an entry
 *   to it, build a component, place it on a new page, change the brand color and choose a heading font from the font
 *   library (which adds its files, as the app's importer does), validate, finish.
 * - `grant`: a page request that asks to change the whole site and is allowed to (#1732), adds a page, and finishes;
 *   then a second request in the same conversation, which starts site-wide: read the project, change the brand color,
 *   finish.
 * Each iteration starts from a fresh copy of the fixture's project.
 *
 * Profiles (`--profile`, all by default): the two cloud providers run every scenario whole, as above. Four local
 * profiles run each scenario's first request only, through the app's local adapter against a scripted
 * `/chat/completions` server that ends the run with a final answer (#3867): `local-lean`, a model fine-tuned for
 * Builder on the minimal system message (#3862) with grammar-constrained JSON, as the bundled Qwen3.5 profiles call
 * tools, in a 12,288-token window; `local-lean-native`, the same model calling tools natively in a 16,384-token window,
 * with the compact page tool in a page and a whole-site request alike (#5494), measured on every scenario, though on the
 * whole-site ones (`site`, `state`) on the small fixture only: the large one's collection entry tool and editor context
 * still take a first request past that window, and the app refuses it; `local-json`,
 * a general model on the full prompt with grammar-constrained JSON in 12,288 tokens; and `local-json-32k`, the same at
 * the default local window. Every profile reports its first turn's budget (prompt-budget.ts): `systemTokens`,
 * `selectedTools` and `toolTokens`, `firstTurnTokens` (the model's input as the app estimates it to fit the window),
 * `windowTokens`, and the body as sent (`firstTurnWireBytes`, `firstTurnWireTokens`, and the grammar's
 * `responseFormatBytes`).
 *
 * Checks, every iteration: the run asked for each scripted turn and every request ended with its scripted answer, every
 * tool call it made succeeded, and the project holds each change. A case with a failed iteration has no metrics.
 *
 * `--app <checkout>` runs that checkout's copy of this script in that checkout, so its own source is measured: the way to
 * measure the branch point beside the working tree.
 */
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { arch, cpus, platform, release, tmpdir, totalmem } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import type { AiEvent, ChatContext, ChatMessage } from '../../src/shared/api';
import type { AgentModelAdapter } from '../../src/agent/types';
import type { ProjectState } from '../../src/shared/types';
import type { EditOperation } from '../../src/shared/ops';
import { FONT_LIBRARY } from '../../src/catalogue/font-library';
import { projectFontStack } from '../../src/shared/fonts';
import { FIXTURES, fixtureHash, fixtureState, ROOT, type FixtureName } from './fixtures';
import {
  changedParts,
  commonPrefix,
  PromptCache,
  renderMessages,
  renderResponses,
  type RenderedRequest,
  type Served
} from './prompt-cache';
import { loadBundledPacks } from '../../src/main/packs/installed';
import { caseTable, median, summarizeCase, type CaseResult, type Iteration, type Measured, type RunResult } from './results';
import { capturingFirstTurn, finalChatReply, firstTurnBudget, type FirstTurn } from './prompt-budget';
import { DEFAULT_LOCAL_PROFILE, type PromptProfile } from '../../src/shared/local-models';
import { DEFAULT_LOCAL_CONTEXT_WINDOW } from '../../src/shared/local';

const { values } = parseArgs({
  options: {
    fixture: { type: 'string', default: 'small,large' },
    scenario: { type: 'string' },
    profile: { type: 'string' },
    iterations: { type: 'string', default: '3' },
    out: { type: 'string' },
    app: { type: 'string' },
    /** A folder to write every request's body into, as `<fixture>-<scenario>-<provider>-<iteration>-NN.json`. */
    dump: { type: 'string' }
  }
});

const HEADING = 'Calm, practical rooms, start to finish';
const BRAND = '#1f4e79';
const SLUG = 'studio-visits';
const COMPONENT = 'Promo band';
/** A family of the font library (#2284), which a run adds to the project's fonts when the brand names it. */
const FONT = 'Work Sans';
const DESCRIPTION = 'Calm, practical rooms designed and built with you, start to finish.';
const MODELS = { anthropic: 'claude-sonnet-5-5', openai: 'gpt-6.2-sol' } as const;
type Provider = keyof typeof MODELS;

/** The local profiles, measured on each scenario's first turn (see the top of this file). */
const LOCAL_PROFILES = {
  'local-lean': { model: 'builder-fine-tuned-2b', toolMode: 'constrained-json', contextWindow: 12_288, prompt: 'minimal' },
  'local-lean-native': {
    model: 'builder-fine-tuned-2b',
    toolMode: 'native',
    contextWindow: 16_384,
    prompt: 'minimal',
    // A whole-site first request on the large fixture is about 17,000 tokens, its page tool compact (#5494).
    fixtures: { site: ['small'], state: ['small'] }
  },
  'local-json': { model: 'general-local', toolMode: 'constrained-json', contextWindow: 12_288, prompt: 'full' },
  'local-json-32k': { model: 'general-local', toolMode: 'constrained-json', contextWindow: DEFAULT_LOCAL_CONTEXT_WINDOW, prompt: 'full' }
} as const satisfies Record<
  string,
  {
    model: string;
    toolMode: 'native' | 'constrained-json';
    contextWindow: number;
    prompt: PromptProfile;
    /** The fixtures a scenario is measured on, where not every one. */
    fixtures?: Partial<Record<string, readonly FixtureName[]>>;
  }
>;
type LocalProfile = keyof typeof LOCAL_PROFILES;
type Profile = Provider | LocalProfile;
const PROFILES = [...Object.keys(MODELS), ...Object.keys(LOCAL_PROFILES)] as Profile[];
const isLocal = (p: Profile): p is LocalProfile => Object.hasOwn(LOCAL_PROFILES, p);

/** What a scripted turn's arguments, or what it does when served, can read: the project as it is then, and the run. */
interface Live {
  state: () => ProjectState;
  /** Answers the question the run asked last with its first choice, a moment after the turn that asked it is served. */
  answerLast: () => void;
}

/** One scripted model turn: a sentence, and the tool it calls (none on the last of each request). */
interface ScriptTurn {
  text: string;
  tool?: { name: string; args: Record<string, unknown> | ((live: Live) => Record<string, unknown>) };
  served?: (live: Live) => void;
  /** Tools the request this turn answers must offer, and must not: what the run's scope gave it. */
  offered?: string[];
  withheld?: string[];
}

interface ScriptRequest {
  text: string;
  context: (state: ProjectState) => ChatContext;
  turns: ScriptTurn[];
}

interface Scenario {
  requests: (state: ProjectState) => ScriptRequest[];
  /** The project after the run: throws (through `expect`) when a change is missing. */
  check: (before: ProjectState, after: ProjectState, revision: number) => void;
}

/** The home page's first section with a text heading: the hero the runs change. */
function heroOf(state: ProjectState): string {
  const page = state.pages[state.site.homePageId];
  const id = page.rootIds.find((n) => typeof (page.nodes[n] as { props?: { heading?: unknown } })?.props?.heading === 'string');
  if (!id) throw new Error('The fixture has no hero with a heading on its home page.');
  return id;
}

const homeContext = (state: ProjectState, extra: Partial<ChatContext> = {}): ChatContext => {
  const home = state.site.homePageId;
  return { pageId: home, pageTitle: state.pages[home].title, selection: null, selectionLabel: null, viewport: 1280, ...extra };
};

const headingOf = (state: ProjectState) =>
  (state.pages[state.site.homePageId].nodes[heroOf(state)] as { props: { heading?: unknown } }).props.heading;
const hasPage = (state: ProjectState) => Object.values(state.pages).some((p) => p.route === `/${SLUG}/`);
const hasBrand = (state: ProjectState) => JSON.stringify(state.tokens).toLowerCase().includes(BRAND);
const promoOf = (state: ProjectState) => Object.values(state.components).find((d) => d.owner === 'project' && d.name === COMPONENT);

const PROMO = {
  name: COMPONENT,
  properties: [{ type: 'string', name: 'heading', label: 'Heading', default: 'Book a studio visit' }],
  nodes: [
    { kind: 'element', id: 'root', tag: 'section', children: ['h'] },
    { kind: 'text', id: 'h', tag: 'h2', text: { $prop: 'heading' } }
  ]
};

const SCENARIOS: Record<string, Scenario> = {
  site: {
    requests: (state) => {
      const home = state.site.homePageId;
      const hero = heroOf(state);
      return [
        {
          text: 'Change the hero heading and the brand color, add a Studio visits page, and build a promo band component.',
          context: (s) => homeContext(s),
          turns: [
            {
              text: 'Reading the project.',
              tool: { name: 'read_project', args: {} },
              offered: ['update_site_brand', 'upsert_managed_component', 'apply_operations']
            },
            { text: 'Reading the home page.', tool: { name: 'read_page', args: { pageId: home } } },
            {
              text: 'Changing the hero heading.',
              tool: {
                name: 'apply_operations',
                args: {
                  expectedRevision: 0,
                  scope: { kind: 'site', targetIds: [] },
                  operations: [
                    { type: 'instance.setProp', owner: { kind: 'page', id: home }, nodeId: hero, prop: 'heading', value: HEADING }
                  ]
                }
              }
            },
            { text: 'Checking the home page.', tool: { name: 'read_page', args: { pageId: home } } },
            { text: 'Changing the brand color.', tool: { name: 'update_site_brand', args: { brandColor: BRAND } } },
            {
              text: 'Adding the Studio visits page.',
              tool: {
                name: 'upsert_page_with_sections',
                args: {
                  slug: SLUG,
                  title: 'Studio visits',
                  sections: [{ componentId: 'hero.split' }, { componentId: 'features.grid' }, { componentId: 'cta.banner' }],
                  addToHeaderNav: true
                }
              }
            },
            { text: 'Building the promo band.', tool: { name: 'upsert_managed_component', args: PROMO } },
            { text: 'Reading the components.', tool: { name: 'read_project', args: { sections: ['components'] } } },
            { text: 'Opening checks.', tool: { name: 'request_tools', args: { groups: ['checks'] } }, withheld: ['validate_project'] },
            { text: 'Validating.', tool: { name: 'validate_project', args: {} }, offered: ['validate_project'] },
            { text: 'Changed the hero heading and brand color, added a Studio visits page and a Promo band component.' }
          ]
        }
      ];
    },
    check: (_before, state, revision) => {
      expect(revision === 4, `the run left the project at revision ${revision}, not 4`);
      expect(headingOf(state) === HEADING, 'the hero does not hold the new heading');
      expect(hasBrand(state), 'the project does not hold the new brand color');
      expect(hasPage(state), 'the project has no Studio visits page');
      expect(promoOf(state), 'the project has no Promo band component');
    }
  },
  page: {
    requests: (state) => {
      const home = state.site.homePageId;
      const hero = heroOf(state);
      return [
        {
          text: 'Change the hero heading and give the home page a better search description.',
          context: (s) => homeContext(s, { scope: 'page' }),
          turns: [
            {
              text: 'Reading the home page.',
              tool: { name: 'read_page', args: { pageId: home } },
              offered: ['update_page_seo', 'apply_operations'],
              withheld: ['update_site_brand', 'upsert_managed_component']
            },
            {
              text: 'Changing the hero heading.',
              tool: {
                name: 'apply_operations',
                args: {
                  expectedRevision: 0,
                  operations: [
                    { type: 'instance.setProp', owner: { kind: 'page', id: home }, nodeId: hero, prop: 'heading', value: HEADING }
                  ]
                }
              }
            },
            { text: 'Setting the description.', tool: { name: 'update_page_seo', args: { pageId: home, description: DESCRIPTION } } },
            { text: 'Changed the hero heading and the home page description.' }
          ]
        }
      ];
    },
    check: (_before, state, revision) => {
      expect(revision === 2, `the run left the project at revision ${revision}, not 2`);
      expect(headingOf(state) === HEADING, 'the hero does not hold the new heading');
      expect(state.pages[state.site.homePageId].seo?.description === DESCRIPTION, 'the home page does not hold the new description');
    }
  },
  selection: {
    requests: (state) => {
      const home = state.site.homePageId;
      const hero = heroOf(state);
      return [
        {
          text: 'Make this heading warmer.',
          context: (s) =>
            homeContext(s, {
              scope: 'selection',
              selection: { owner: { kind: 'page', id: home }, instancePath: [], nodeId: hero } as ChatContext['selection'],
              selectionLabel: 'Hero'
            }),
          turns: [
            {
              text: 'Changing the heading.',
              tool: { name: 'update_selected_props', args: { props: { heading: HEADING } } },
              offered: ['update_selected_props'],
              withheld: ['update_site_brand', 'upsert_page_with_sections']
            },
            { text: 'Changed the heading.' }
          ]
        }
      ];
    },
    check: (_before, state, revision) => {
      expect(revision === 1, `the run left the project at revision ${revision}, not 1`);
      expect(headingOf(state) === HEADING, 'the hero does not hold the new heading');
    }
  },
  ask: {
    requests: (state) => [
      {
        text: 'What does the home page say about us?',
        context: (s) => homeContext(s, { mode: 'ask' } as Partial<ChatContext>),
        turns: [
          {
            text: 'Reading the project.',
            tool: { name: 'read_project', args: {} },
            offered: ['read_project'],
            withheld: ['apply_operations', 'update_site_brand', 'upsert_page_with_sections']
          },
          { text: 'Reading the home page.', tool: { name: 'read_page', args: { pageId: state.site.homePageId } } },
          { text: 'It introduces the studio and invites visitors to get in touch.' }
        ]
      }
    ],
    check: (_before, _state, revision) => expect(revision === 0, `the question left the project at revision ${revision}, not 0`)
  },
  state: {
    requests: () => [
      {
        text: `Add a Team collection with one member, build a promo band component and put it on a new Studio visits page, then change the brand color and use ${FONT} for headings.`,
        context: (s) => homeContext(s),
        turns: [
          {
            text: 'Defining the Team collection.',
            tool: {
              name: 'define_collection',
              args: {
                action: 'create',
                collectionId: 'team',
                name: 'Team',
                singularName: 'Team member',
                kind: 'structured',
                fields: [{ name: 'role', type: 'string', label: 'Role' }]
              }
            }
          },
          {
            text: 'Adding a team member.',
            tool: {
              name: 'upsert_collection_entry',
              args: { collectionId: 'team', title: 'Ada Park', draft: false, values: [{ field: 'role', value: 'Designer' }] }
            }
          },
          { text: 'Building the promo band.', tool: { name: 'upsert_managed_component', args: PROMO } },
          {
            text: 'Adding the Studio visits page.',
            tool: {
              name: 'upsert_page_with_sections',
              args: (live) => ({
                slug: SLUG,
                title: 'Studio visits',
                sections: [{ componentId: 'hero.split' }, { componentId: promoOf(live.state())!.id }]
              })
            }
          },
          {
            text: 'Changing the brand color and heading font.',
            tool: { name: 'update_site_brand', args: { brandColor: BRAND, headingFont: FONT } }
          },
          { text: 'Opening checks.', tool: { name: 'request_tools', args: { groups: ['checks'] } }, withheld: ['validate_project'] },
          { text: 'Validating.', tool: { name: 'validate_project', args: {} }, offered: ['validate_project'] },
          { text: 'Added the Team collection, a Promo band on a new Studio visits page, and the new brand color and heading font.' }
        ]
      }
    ],
    check: (_before, state) => {
      expect(Object.hasOwn(state.collections ?? {}, 'team'), 'the project has no Team collection');
      const member = Object.values(state.collections.team.entries).find((e) => e.title === 'Ada Park');
      expect(member && JSON.stringify(member).includes('Designer'), 'the Team collection has no Ada Park with her role');
      const promo = promoOf(state);
      expect(promo, 'the project has no Promo band component');
      const page = Object.values(state.pages).find((p) => p.route === `/${SLUG}/`);
      expect(
        page && Object.values(page.nodes).some((n) => n.kind === 'instance' && n.definitionId === promo!.id),
        'the Studio visits page does not show the Promo band'
      );
      expect(hasBrand(state), 'the project does not hold the new brand color');
      expect(
        Object.values(state.assets.assets).some((a) => a?.kind === 'font' && a.font?.family === FONT),
        `the project has no ${FONT} font files`
      );
      expect(String(state.tokens.overrides['font.display'] ?? '').includes(FONT), `the headings do not use ${FONT}`);
    }
  },
  grant: {
    requests: (state) => [
      {
        text: 'Add a Studio visits page to the site.',
        context: (s) => homeContext(s, { scope: 'page' }),
        turns: [
          {
            text: 'Reading the home page.',
            tool: { name: 'read_page', args: { pageId: state.site.homePageId } },
            withheld: ['update_site_brand', 'upsert_managed_component']
          },
          {
            text: 'A new page reaches past this one.',
            tool: { name: 'request_clarification', args: { question: 'May I add a page to the site?', widenScope: true } },
            served: (live) => live.answerLast()
          },
          // Allowed, the run changes the whole site from its next step.
          {
            text: 'Adding the Studio visits page.',
            tool: {
              name: 'upsert_page_with_sections',
              args: {
                slug: SLUG,
                title: 'Studio visits',
                sections: [{ componentId: 'hero.split' }, { componentId: 'cta.banner' }],
                addToHeaderNav: true
              }
            },
            offered: ['upsert_page_with_sections', 'request_tools'],
            withheld: ['update_site_brand', 'upsert_managed_component']
          },
          { text: 'Added the Studio visits page.' }
        ]
      },
      {
        text: 'Now change the brand color to a deep blue.',
        // The conversation keeps the whole site once it was allowed (#1732): the composer sends what follows with it.
        context: (s) => homeContext(s, { scope: 'site' }),
        turns: [
          {
            text: 'Reading the project.',
            tool: { name: 'read_project', args: {} },
            offered: ['update_site_brand', 'request_tools'],
            withheld: ['upsert_managed_component']
          },
          { text: 'Changing the brand color.', tool: { name: 'update_site_brand', args: { brandColor: BRAND } } },
          { text: 'Changed the brand color.' }
        ]
      }
    ],
    check: (_before, state) => {
      expect(hasPage(state), 'the project has no Studio visits page');
      expect(hasBrand(state), 'the project does not hold the new brand color');
    }
  }
};

// ---------------------------------------------------------------------------
// Scripted servers
// ---------------------------------------------------------------------------

interface Sent {
  /** performance.now() when the request reached the server. */
  at: number;
  body: Record<string, unknown>;
  rendered: RenderedRequest;
  served?: Served;
}

const sse = (events: Array<{ event?: string; data: unknown }>) =>
  new Response(events.map((e) => `${e.event ? `event: ${e.event}\n` : ''}data: ${JSON.stringify(e.data)}\n\n`).join(''), {
    status: 200,
    headers: { 'content-type': 'text/event-stream' }
  });

/** Tokens for a usage report, at about four bytes each: what the app records, never what is measured. */
const tokens = (bytes: number) => Math.round(bytes / 4);

/** A turn's arguments as the project is when it is served, and what it does then (answering a question, say). */
function argsOf(turn: ScriptTurn, live: Live): Record<string, unknown> {
  turn.served?.(live);
  return typeof turn.tool?.args === 'function' ? turn.tool.args(live) : (turn.tool?.args ?? {});
}

async function bodyOf(input: string | URL | Request, init?: RequestInit): Promise<Record<string, unknown>> {
  const raw = init?.body ?? (input instanceof Request ? await input.text() : undefined);
  return raw ? (JSON.parse(String(raw)) as Record<string, unknown>) : {};
}

function messagesServer(turns: ScriptTurn[], sent: Sent[], live: Live): typeof fetch {
  const cache = new PromptCache();
  return (async (input: string | URL | Request, init?: RequestInit) => {
    const at = performance.now();
    const body = await bodyOf(input, init);
    const rendered = renderMessages(body);
    const served = cache.serve(rendered);
    sent.push({ at, body, rendered, served });
    const k = sent.length;
    const turn = turns[k - 1] ?? { text: 'Done.' };
    const args = argsOf(turn, live);
    const usage = {
      input_tokens: tokens(served.uncached),
      cache_creation_input_tokens: tokens(served.write),
      cache_read_input_tokens: tokens(served.read),
      output_tokens: 1
    };
    const blocks: Array<{ type: string; [k: string]: unknown }> = [
      { type: 'text', text: turn.text },
      ...(turn.tool ? [{ type: 'tool_use', id: `toolu_bench_${k}`, name: turn.tool.name, input: args }] : [])
    ];
    const events: Array<{ event?: string; data: unknown }> = [
      {
        event: 'message_start',
        data: {
          type: 'message_start',
          message: {
            id: `msg_bench_${k}`,
            type: 'message',
            role: 'assistant',
            model: body.model,
            content: [],
            stop_reason: null,
            stop_sequence: null,
            usage
          }
        }
      }
    ];
    blocks.forEach((b, index) => {
      if (b.type === 'text') {
        events.push({
          event: 'content_block_start',
          data: { type: 'content_block_start', index, content_block: { type: 'text', text: '' } }
        });
        events.push({
          event: 'content_block_delta',
          data: { type: 'content_block_delta', index, delta: { type: 'text_delta', text: b.text } }
        });
      } else {
        events.push({
          event: 'content_block_start',
          data: { type: 'content_block_start', index, content_block: { type: 'tool_use', id: b.id, name: b.name, input: {} } }
        });
        events.push({
          event: 'content_block_delta',
          data: { type: 'content_block_delta', index, delta: { type: 'input_json_delta', partial_json: JSON.stringify(b.input) } }
        });
      }
      events.push({ event: 'content_block_stop', data: { type: 'content_block_stop', index } });
    });
    events.push({
      event: 'message_delta',
      data: {
        type: 'message_delta',
        delta: { stop_reason: turn.tool ? 'tool_use' : 'end_turn', stop_sequence: null },
        usage: { output_tokens: 40 }
      }
    });
    events.push({ event: 'message_stop', data: { type: 'message_stop' } });
    return sse(events);
  }) as typeof fetch;
}

function responsesServer(turns: ScriptTurn[], sent: Sent[], live: Live): typeof fetch {
  return (async (input: string | URL | Request, init?: RequestInit) => {
    const at = performance.now();
    const body = await bodyOf(input, init);
    const rendered = renderResponses(body);
    const prev = sent.at(-1)?.rendered ?? null;
    sent.push({ at, body, rendered });
    const k = sent.length;
    const turn = turns[k - 1] ?? { text: 'Done.' };
    const args = argsOf(turn, live);
    const cached = commonPrefix(prev, rendered);
    const all = rendered.bytes.reduce((n, b) => n + b, 0);
    const output = [
      {
        type: 'message',
        id: `msg_bench_${k}`,
        role: 'assistant',
        status: 'completed',
        content: [{ type: 'output_text', text: turn.text, annotations: [] }]
      },
      ...(turn.tool
        ? [
            {
              type: 'function_call',
              id: `fc_bench_${k}`,
              call_id: `call_bench_${k}`,
              name: turn.tool.name,
              arguments: JSON.stringify(args),
              status: 'completed'
            }
          ]
        : [])
    ];
    const usage = {
      input_tokens: tokens(all),
      input_tokens_details: { cached_tokens: tokens(cached) },
      output_tokens: 40,
      output_tokens_details: { reasoning_tokens: 0 },
      total_tokens: tokens(all) + 40
    };
    return sse([
      {
        event: 'response.created',
        data: { type: 'response.created', response: { id: `resp_bench_${k}`, status: 'in_progress', output: [] } }
      },
      {
        event: 'response.output_text.delta',
        data: { type: 'response.output_text.delta', delta: turn.text, item_id: `msg_bench_${k}`, output_index: 0, content_index: 0 }
      },
      {
        event: 'response.completed',
        data: { type: 'response.completed', response: { id: `resp_bench_${k}`, status: 'completed', output, usage } }
      }
    ]);
  }) as typeof fetch;
}

// ---------------------------------------------------------------------------
// One run
// ---------------------------------------------------------------------------

/**
 * A stand-in for the main process's font library importer (controller.ts addLibraryFont): the family's record lands as
 * one of the run's own changes, as one synthetic face and no file (nothing here builds the site). What the run's tools
 * and instructions say about fonts follows from the record alone.
 */
async function addLibraryFont(session: import('../../src/main/project/session').ProjectSession, runId: string, id: string) {
  const f = FONT_LIBRARY.find((x) => x.id === id);
  if (!f) return { ok: false, message: 'That font is not in the font library.' };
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
    fontSource: { package: f.package, license: 'OFL-1.1', notice: 'SIL Open Font License, Version 1.1' }
  };
  const op: EditOperation = { type: 'asset.add', asset };
  const r = await session.apply({ operations: [op] }, { label: `Add ${f.name}`, source: 'ai', runId, history: false, fontLibrary: true });
  return r.ok
    ? { ok: true, family: f.name, stack: projectFontStack(session.state, f.name), ops: [op] }
    : { ok: false, message: r.error?.message };
}

/** The font library as a benchmark run reaches it: its shipped families, and never Fontsource, which it never asks (#5569). */
const perfFontLibrary = (session: import('../../src/main/project/session').ProjectSession) => ({
  add: (runId: string, ref: { source: 'bundled' | 'fontsource'; id: string }) =>
    ref.source === 'bundled'
      ? addLibraryFont(session, runId, ref.id)
      : Promise.resolve({ ok: false, message: 'The benchmark adds only the shipped families.' }),
  fontsource: async () => ({ ok: false as const, message: 'The benchmark never asks Fontsource.' })
});

class Failed extends Error {}
const expect = (ok: unknown, message: string): void => {
  if (!ok) throw new Failed(message);
};

/** Every tool result a request carried, by the call it answers, as the model reads it. */
function toolResults(provider: Provider, body: Record<string, unknown>): Array<{ id: string; ok?: unknown }> {
  const parse = (s: unknown) => {
    try {
      return JSON.parse(String(s)) as { ok?: unknown };
    } catch {
      return {};
    }
  };
  if (provider === 'anthropic')
    return ((body.messages as Array<{ content: unknown }>) ?? []).flatMap((m) =>
      Array.isArray(m.content)
        ? (m.content as Array<{ type: string; tool_use_id?: string; content?: unknown }>)
            .filter((b) => b.type === 'tool_result')
            .map((b) => ({ ...parse(b.content), id: String(b.tool_use_id) }))
        : []
    );
  return ((body.input as Array<{ type?: string; call_id?: string; output?: unknown }>) ?? [])
    .filter((i) => i.type === 'function_call_output')
    .map((i) => ({ ...parse(i.output), id: String(i.call_id) }));
}

/** The names of the tools a request offered. */
const offeredTools = (body: Record<string, unknown>): string[] =>
  ((body.tools as Array<{ name?: string }> | undefined) ?? []).map((t) => String(t.name));

async function runOnce(
  name: string,
  scenario: Scenario,
  provider: Provider,
  fixture: FixtureName,
  base: { state: ProjectState; files: Map<string, Buffer> },
  iteration: number | 'warm'
): Promise<Record<string, Measured>> {
  const { ProjectSession } = await import('../../src/main/project/session');
  const { Orchestrator } = await import('../../src/agent/orchestrator');
  const dir = mkdtempSync(join(tmpdir(), `so-perf-prompt-${fixture}-`));
  try {
    for (const [path, bytes] of base.files) {
      mkdirSync(join(dir, path, '..'), { recursive: true });
      writeFileSync(join(dir, path), bytes);
    }
    const session = await ProjectSession.create(dir, structuredClone(base.state));
    const before = structuredClone(session.state);
    const requests = scenario.requests(session.state);
    const turns = requests.flatMap((r) => r.turns);
    const sent: Sent[] = [];
    let orch!: InstanceType<typeof Orchestrator>;
    let question: { runId: string; id: string } | null = null;
    const live: Live = {
      state: () => session.state,
      // Answered once the turn that asks has been handed back, as an author clicks its first choice.
      answerLast: () => {
        const until = Date.now() + 5_000;
        // Tried until the question is there to answer; a run that never asks fails its own checks instead.
        setTimeout(function answer() {
          if ((!question || !orch.answer(question.runId, question.id, 'yes')) && Date.now() < until) setTimeout(answer, 5);
        }, 5);
      }
    };
    let wire: AgentModelAdapter;
    if (provider === 'anthropic') {
      const { AnthropicAdapter } = await import('../../src/agent/anthropic');
      wire = new AnthropicAdapter('sk-ant-bench', MODELS.anthropic, { fetch: messagesServer(turns, sent, live) });
    } else {
      const { OpenAIAdapter } = await import('../../src/agent/openai');
      wire = new OpenAIAdapter('sk-bench', MODELS.openai, { fetch: responsesServer(turns, sent, live) });
    }
    let first: Omit<FirstTurn, 'body'> | null = null;
    const adapter = capturingFirstTurn(wire, (request, capabilities) => (first = { request, capabilities }));
    /** When each tool call finished: the run reports its step done or failed as it ends. */
    const toolEnds: number[] = [];
    const seen = new Map<string, string>();
    let result: ChatMessage['result'] | undefined;
    let busy = false;
    orch = new Orchestrator({
      session: () => session,
      adapter: async () => ({ adapter, model: MODELS[provider], provider }),
      emit: (e: AiEvent) => {
        for (const a of e.message?.activities ?? []) {
          if (a.status !== 'running' && seen.get(a.id) === 'running') toolEnds.push(performance.now());
          seen.set(a.id, a.status);
        }
        const asked = e.message?.questions?.at(-1);
        if (asked?.id && orch.runId) question = { runId: orch.runId, id: asked.id };
        if (e.message?.result) result = e.message.result;
      },
      compileAll: async () => [],
      inspectLayout: async () => ({ issues: [] }),
      onBusyChange: (b: boolean) => (busy = b),
      codeEnabled: async () => false,
      fontLibrary: () => perfFontLibrary(session)
    } as ConstructorParameters<typeof Orchestrator>[0]);
    /** Where each request's model turns end in `sent`. */
    const ends: number[] = [];
    /** The cached input tokens each request's record says it was given. */
    let recordedCached = 0;
    try {
      for (const request of requests) {
        result = undefined;
        const started = await orch.send(request.text, request.context(session.state));
        expect(started.ok, `the request did not start: ${JSON.stringify(started)}`);
        const deadline = Date.now() + 120_000;
        while (orch.busy || busy) {
          expect(Date.now() < deadline, 'the run did not end within two minutes');
          await new Promise((r) => setTimeout(r, 5));
        }
        const summary = request.turns.at(-1)!.text;
        // Set by the run's events while it ran, which the narrowing above cannot see.
        const ended = result as ChatMessage['result'] | undefined;
        expect(
          ended?.status === 'completed' || ended?.status === 'no-changes',
          `the run ended ${ended?.status ?? 'without a result'}: ${ended?.summary ?? ''}`
        );
        expect(ended?.summary.includes(summary), `the run ended with "${ended?.summary ?? ''}", not "${summary}"`);
        recordedCached += (ended?.usage as { cachedInputTokens?: number } | undefined)?.cachedInputTokens ?? 0;
        ends.push(sent.length);
      }
    } finally {
      // What each request sent, kept whether or not the run or the checks below pass.
      if (values.dump) {
        mkdirSync(values.dump, { recursive: true });
        sent.forEach((s, i) =>
          writeFileSync(
            join(values.dump!, `${fixture}-${name}-${provider}-${iteration}-${String(i + 1).padStart(2, '0')}.json`),
            JSON.stringify(s.body, null, 1)
          )
        );
      }
    }
    // The run did its job: every scripted turn asked for, in each request, with the tools its scope gives; every call
    // answered, once and successfully, in the request that follows it; every change in the project.
    expect(sent.length === turns.length, `the run asked for ${sent.length} model turns, not ${turns.length}`);
    requests.forEach((request, i) =>
      expect(
        ends[i] - (ends[i - 1] ?? 0) === request.turns.length,
        `request ${i + 1} took ${ends[i] - (ends[i - 1] ?? 0)} model turns, not ${request.turns.length}`
      )
    );
    turns.forEach((turn, k) => {
      const names = offeredTools(sent[k].body);
      for (const n of turn.offered ?? []) expect(names.includes(n), `turn ${k + 1} was not offered ${n}`);
      for (const n of turn.withheld ?? []) expect(!names.includes(n), `turn ${k + 1} was offered ${n}`);
      if (!turn.tool) return;
      const id = provider === 'anthropic' ? `toolu_bench_${k + 1}` : `call_bench_${k + 1}`;
      const answered = toolResults(provider, sent[k + 1].body).filter((r) => r.id === id);
      expect(answered.length === 1, `${turn.tool.name} (turn ${k + 1}) was answered ${answered.length} times in the next request`);
      expect(answered[0].ok === true, `${turn.tool.name} (turn ${k + 1}) failed: ${JSON.stringify(answered[0])}`);
      // And still there, successful (whole or as its one-line summary), in the request's last turn.
      const end = ends.find((e) => e > k + 1)!;
      const kept = toolResults(provider, sent[end - 1].body).filter((r) => r.id === id);
      expect(kept.length === 1 && kept[0].ok === true, `${turn.tool.name} (turn ${k + 1}) is not in its request's last turn`);
    });
    scenario.check(before, session.state, session.revision);
    await session.close();

    const captured = first as Omit<FirstTurn, 'body'> | null;
    expect(captured, 'the run handed its adapter no first turn');
    const m: Record<string, Measured> = firstTurnBudget({ ...captured!, body: JSON.stringify(sent[0].body) });
    const count = (name: string, value: number) => (m[name] = { unit: 'count', value });
    const bytes = (name: string, value: number) => (m[name] = { unit: 'bytes', value });
    const ms = (name: string, value: number) => (m[name] = { unit: 'ms', value });
    const size = (r: RenderedRequest) => r.bytes.reduce((n, b) => n + b, 0);
    count('turns', sent.length);
    bytes(
      'promptBytes',
      sent.reduce((n, s) => n + size(s.rendered), 0)
    );
    bytes('firstPrompt', size(sent[0].rendered));
    bytes('lastPrompt', size(sent.at(-1)!.rendered));
    // What any prefix cache could reuse, turn on turn, and which parts of the prompt moved under it.
    bytes(
      'reusableBytes',
      sent.reduce((n, s, i) => n + commonPrefix(sent[i - 1]?.rendered ?? null, s.rendered), 0)
    );
    const changes = sent.slice(1).map((s, i) => changedParts(sent[i].rendered, s.rendered));
    count('toolsChanged', changes.filter((c) => c.tools).length);
    count('systemChanged', changes.filter((c) => c.system).length);
    count('historyRewritten', changes.filter((c) => c.history).length);
    count('markers', Math.max(...sent.map((s) => s.rendered.markers)));
    if (provider === 'anthropic') {
      const sum = (f: (s: Served) => number) => sent.reduce((n, s) => n + f(s.served!), 0);
      bytes(
        'cacheRead',
        sum((s) => s.read)
      );
      bytes(
        'cacheWrite',
        sum((s) => s.write)
      );
      bytes(
        'uncached',
        sum((s) => s.uncached)
      );
      // Processed by the provider rather than read from its cache: written to it, or not kept at all.
      bytes(
        'freshBytes',
        sum((s) => s.write + s.uncached)
      );
      sent.forEach((s, i) => {
        const k = String(i + 1).padStart(2, '0');
        bytes(`turn${k}.cacheRead`, s.served!.read);
        bytes(`turn${k}.fresh`, s.served!.write + s.served!.uncached);
      });
    }
    // What the run's record says came from the provider's cache, as the app reads the usage it was given.
    count('recordedCachedTokens', recordedCached);
    // From the end of each turn's last tool call to the next request reaching the server: the run preparing it. A
    // request's first turn follows no tool call of its own, so only the turns after it count.
    const firsts = new Set([0, ...ends.slice(0, -1)]);
    const prep = sent.flatMap((s, i) => (firsts.has(i) ? [] : [s.at - Math.max(...toolEnds.filter((t) => t <= s.at))]));
    expect(
      prep.every((p) => Number.isFinite(p) && p >= 0),
      'a request reached the server before any tool call of its turn had ended'
    );
    ms('prepMs', median(prep));
    ms('prepMsMax', Math.max(...prep));
    ms(
      'prepMsTotal',
      prep.reduce((n, p) => n + p, 0)
    );
    return m;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/**
 * A local profile's first turn of the scenario's first request: the run starts as the app starts it, its first request
 * is captured, and the scripted server ends the run with a final answer (any later turn, such as a nudge, gets the same
 * answer). A run that never sends its first turn, because it cannot fit the window, fails here with what it said.
 */
async function runFirstTurn(
  name: string,
  scenario: Scenario,
  profile: LocalProfile,
  fixture: FixtureName,
  base: { state: ProjectState; files: Map<string, Buffer> },
  iteration: number | 'warm'
): Promise<Record<string, Measured>> {
  const { ProjectSession } = await import('../../src/main/project/session');
  const { Orchestrator } = await import('../../src/agent/orchestrator');
  const { LocalAdapter } = await import('../../src/agent/local');
  const p = LOCAL_PROFILES[profile];
  const dir = mkdtempSync(join(tmpdir(), `so-perf-prompt-${fixture}-`));
  try {
    for (const [path, bytes] of base.files) {
      mkdirSync(join(dir, path, '..'), { recursive: true });
      writeFileSync(join(dir, path), bytes);
    }
    const session = await ProjectSession.create(dir, structuredClone(base.state));
    const request = scenario.requests(session.state)[0];
    const constrained = p.toolMode === 'constrained-json';
    const bodies: string[] = [];
    const server = (async (input: string | URL | Request, init?: RequestInit) => {
      const raw = String(init?.body ?? (input instanceof Request ? await input.text() : ''));
      bodies.push(raw);
      return finalChatReply('No edits were made.', constrained);
    }) as typeof fetch;
    const wire = new LocalAdapter(
      { baseURL: 'http://127.0.0.1:8080/v1', model: p.model, toolMode: p.toolMode, contextWindow: p.contextWindow },
      { fetch: server, profile: { ...DEFAULT_LOCAL_PROFILE, prompt: p.prompt } }
    );
    let first: Omit<FirstTurn, 'body'> | null = null;
    const adapter = capturingFirstTurn(wire, (req, capabilities) => (first = { request: req, capabilities }));
    let result: ChatMessage['result'] | undefined;
    let busy = false;
    const orch = new Orchestrator({
      session: () => session,
      adapter: async () => ({ adapter, model: p.model, provider: 'local' }),
      emit: (e: AiEvent) => {
        if (e.message?.result) result = e.message.result;
      },
      compileAll: async () => [],
      inspectLayout: async () => ({ issues: [] }),
      onBusyChange: (b: boolean) => (busy = b),
      codeEnabled: async () => false,
      fontLibrary: () => perfFontLibrary(session)
    } as ConstructorParameters<typeof Orchestrator>[0]);
    try {
      const started = await orch.send(request.text, request.context(session.state));
      expect(started.ok, `the request did not start: ${JSON.stringify(started)}`);
      const deadline = Date.now() + 120_000;
      while (orch.busy || busy) {
        expect(Date.now() < deadline, 'the run did not end within two minutes');
        await new Promise((r) => setTimeout(r, 5));
      }
    } finally {
      // A run still going (past the deadline) stops before its project folder goes.
      if (orch.busy || busy) {
        orch.stop();
        const until = Date.now() + 5_000;
        while ((orch.busy || busy) && Date.now() < until) await new Promise((r) => setTimeout(r, 5));
      }
      if (values.dump) {
        mkdirSync(values.dump, { recursive: true });
        bodies.forEach((b, i) =>
          writeFileSync(
            join(values.dump!, `${fixture}-${name}-${profile}-${iteration}-${String(i + 1).padStart(2, '0')}.json`),
            JSON.stringify(JSON.parse(b), null, 1)
          )
        );
      }
      await session.close();
    }
    const captured = first as Omit<FirstTurn, 'body'> | null;
    const ended = result as ChatMessage['result'] | undefined;
    expect(
      captured && bodies.length,
      `the first turn was never sent: the run ended ${ended?.status ?? 'without a result'}: ${ended?.summary ?? ''}`
    );
    // The scripted answer ends the run cleanly; a run that failed on it (an answer the adapter would not take) measured
    // a turn the app does not complete.
    expect(
      ended?.status === 'no-changes' || ended?.status === 'completed',
      `the run ended ${ended?.status ?? 'without a result'} after its first turn: ${ended?.summary ?? ''}`
    );
    return firstTurnBudget({ ...captured!, body: bodies[0] });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

// ---------------------------------------------------------------------------
// The run
// ---------------------------------------------------------------------------

function git(args: string[], cwd: string): string | null {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8' });
  return r.status === 0 ? r.stdout.trim() : null;
}

async function main() {
  const out = resolve(values.out ?? join(ROOT, '.tmp/perf/results', `prompt-${new Date().toISOString().replace(/[:.]/g, '-')}.json`));
  if (values.app && resolve(values.app) !== ROOT) {
    // That checkout's own copy of this script, so its own source is what runs.
    const app = resolve(values.app);
    const r = spawnSync(
      'npx',
      [
        'tsx',
        '--tsconfig',
        join(app, 'tsconfig.node.json'),
        join(app, 'scripts/perf/prompt.ts'),
        '--fixture',
        values.fixture!,
        ...(values.scenario ? ['--scenario', values.scenario] : []),
        ...(values.profile ? ['--profile', values.profile] : []),
        ...(values.dump ? ['--dump', resolve(values.dump)] : []),
        '--iterations',
        values.iterations!,
        '--out',
        out
      ],
      { cwd: app, stdio: 'inherit' }
    );
    process.exit(r.status ?? 2);
  }
  // The theme releases committed in resources/, as the app loads them at startup.
  await loadBundledPacks(ROOT);
  const fixtures = values.fixture!.split(',').map((f) => f.trim()) as FixtureName[];
  for (const f of fixtures) if (!FIXTURES[f]) throw new Error(`Unknown fixture ${f}.`);
  const iterations = Math.max(1, Number(values.iterations));
  const scenarios = (values.scenario ?? Object.keys(SCENARIOS).join(',')).split(',').map((s) => s.trim());
  for (const s of scenarios)
    if (!Object.hasOwn(SCENARIOS, s)) throw new Error(`Unknown scenario ${s}: ${Object.keys(SCENARIOS).join(', ')}.`);
  const profiles = (values.profile ? values.profile.split(',').map((s) => s.trim()) : PROFILES) as Profile[];
  for (const p of profiles) if (!PROFILES.includes(p)) throw new Error(`Unknown profile ${p}: ${PROFILES.join(', ')}.`);
  const cases: CaseResult[] = [];
  for (const fixture of fixtures) {
    const base = fixtureState(FIXTURES[fixture]);
    const hash = fixtureHash(base.state, base.files);
    for (const name of scenarios)
      for (const provider of profiles) {
        const only = isLocal(provider)
          ? (LOCAL_PROFILES[provider] as { fixtures?: Partial<Record<string, readonly FixtureName[]>> }).fixtures?.[name]
          : undefined;
        if (only && !only.includes(fixture)) {
          console.log(`perf: prompt.${name}.${provider} ${fixture}: skipped (measured on ${only.join(', ')} only)`);
          continue;
        }
        const id = `prompt.${name}.${provider}`;
        const run = (i: number | 'warm') =>
          isLocal(provider)
            ? runFirstTurn(name, SCENARIOS[name], provider, fixture, base, i)
            : runOnce(name, SCENARIOS[name], provider, fixture, base, i);
        // One untimed run first, as the app has run its code before a person's second request.
        await run('warm').catch(() => undefined);
        const its: Iteration[] = [];
        for (let i = 1; i <= iterations; i++) {
          try {
            its.push({ index: i, ok: true, trace: '', metrics: await run(i) });
            console.log(`perf: ${id} ${fixture} #${i}: ok`);
          } catch (e) {
            const message = e instanceof Error ? e.message : String(e);
            its.push({ index: i, ok: false, trace: '', error: { stage: e instanceof Failed ? 'check' : 'run', message } });
            console.log(`perf: ${id} ${fixture} #${i}: FAILED (${message})`);
          }
        }
        const metrics = summarizeCase(its);
        cases.push({
          scenario: id,
          fixture,
          fixtureHash: hash,
          status: metrics ? 'passed' : 'failed',
          iterations: its,
          ...(metrics ? { metrics } : {})
        });
      }
  }
  if (!cases.length) throw new Error(`Nothing to measure: ${profiles.join(', ')} on ${scenarios.join(', ')} has no case.`);
  const head = git(['rev-parse', 'HEAD'], ROOT);
  const dirty = git(['status', '--porcelain', '--', 'src', 'scripts/perf'], ROOT);
  const result: RunResult = {
    schemaVersion: 1,
    createdAt: new Date().toISOString(),
    // Run from source, not a build: the commit is the checkout's, and the fingerprint its source tree's.
    build: {
      commit: head ? head.slice(0, 12) : null,
      builtAt: null,
      fingerprint: createHash('sha256')
        .update(git(['rev-parse', 'HEAD:src'], ROOT) ?? '')
        .update(dirty ?? '')
        .digest('hex')
        .slice(0, 16),
      head,
      dirty: dirty === null ? null : dirty !== '',
      appDir: ROOT,
      counters: null
    },
    machine: {
      platform: platform(),
      arch: arch(),
      osRelease: release(),
      cpu: cpus()[0]?.model ?? null,
      cores: cpus().length,
      memoryGiB: Math.round(totalmem() / 2 ** 30),
      node: process.versions.node,
      electron: null
    },
    config: { iterations, scenarios: cases.map((c) => c.scenario).filter((id, i, all) => all.indexOf(id) === i), fixtures, settleMs: 0 },
    cases
  };
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(`${out}.partial`, JSON.stringify(result, null, 2) + '\n');
  renameSync(`${out}.partial`, out);
  console.log('\n' + cases.map(caseTable).join('\n\n'));
  console.log(`\nperf: result in ${relative(ROOT, out)}`);
  process.exitCode = cases.some((c) => c.status === 'failed') ? 1 : 0;
}

main().catch((e) => {
  console.error(e);
  process.exit(2);
});
