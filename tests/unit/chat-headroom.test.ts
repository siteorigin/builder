import { describe, expect, it } from 'vitest';
import { estimateRequestTokens } from '@agent/budget';
import { COMPACT_PAGE_TOOL_WINDOW_TOKENS, estimateTokens, FOCUSED_WINDOW_TOKENS } from '@shared/tokens';
import type { CanonicalModelRequest, ModelCapabilities } from '@agent/types';
import { runCase, ScriptedAdapter, type EvalCase } from '../../scripts/eval/harness';
import type { ChatMessage } from '@shared/api';
import type { RouteFacts } from '@shared/chat-route';
import type { ProjectState } from '@shared/types';
import { createStarterState } from '@catalogue/starters';
import { selectionTarget, selectionTools } from '@agent/selection';
import type { ElementRef, InstanceNode } from '@shared/types';
import { LOCAL_MODEL_PROFILES, localModelProfile } from '@shared/local-models';
import { siteOriginCapabilities } from '@agent/siteorigin';
import { deviceCapabilities } from '@agent/on-device';
import { SITEORIGIN_AI_MODEL } from '@shared/siteorigin-ai';
import {
  automaticMeter,
  estimatedContext,
  FULL_OVERHEAD_TOKENS,
  headroomWarning,
  LOCAL_OVERHEAD_TOKENS,
  meterWindow,
  MINIMAL_OVERHEAD_TOKENS,
  requestOverhead,
  SITE_OVERHEAD_TOKENS,
  UNLISTED_MODEL_WINDOW,
  messageRoom,
  NARROW_OVERHEAD_TOKENS,
  replayedWords,
  SMALL_OVERHEAD_TOKENS,
  smallToolsCover
} from '../../src/renderer/src/lib/chatHeadroom';

/**
 * What the first request of a page edit (or, with `selected`, an edit of Home's first section) really takes besides
 * its one-word message, with the tools a local model gets.
 */
async function overhead(caps: Partial<ModelCapabilities>, route: string, selected = false): Promise<number> {
  let first: CanonicalModelRequest | undefined;
  const select = (s: ProjectState) => ({
    ref: { owner: { kind: 'page' as const, id: s.site.homePageId }, instancePath: [], nodeId: s.pages[s.site.homePageId].rootIds[0] },
    label: 'Hero'
  });
  const c: EvalCase = {
    id: 'measure',
    version: 1,
    category: 'page',
    prompt: 'x',
    // '*': no page and nothing selected, as a whole-site request is sent.
    ...(selected ? { selection: select } : route === '*' ? {} : { pageScope: route }),
    grade: () => [],
    script: () => []
  };
  const capture = new ScriptedAdapter(
    [
      (req) => {
        first = req;
        return [{ type: 'done', stopReason: 'end', text: 'Done.', toolCalls: [] }];
      }
    ],
    caps
  );
  await runCase(c, { adapterName: 'measure', model: 'measure', provider: 'local', adapter: () => capture });
  return estimateRequestTokens(first!.system, first!.tools, first!.items, caps.toolCalling === 'constrained-json');
}

const a = (tokens: number) => 'a'.repeat(tokens * 4);
const warn = (draft: string, o: Partial<Parameters<typeof headroomWarning>[0]> = {}) =>
  headroomWarning({ draft, history: [], contextWindow: null, model: '', reportedWindow: null, toolMode: 'auto', pageTools: true, ...o });

describe('composer headroom for a local model', () => {
  const MODES: Array<[keyof typeof LOCAL_OVERHEAD_TOKENS, Partial<ModelCapabilities>]> = [
    ['constrained', { toolCalling: 'constrained-json', contextWindowTokens: 32_768 }],
    ['focused', { toolCalling: 'native', contextWindowTokens: 32_768 }],
    ['compactPage', { toolCalling: 'native', contextWindowTokens: 12_288 }]
  ];
  /** Home has the most sections of the starter's pages, so the most editor context. */
  const ROUTES = ['/', '/about/'];
  const reserves = async (mode: keyof typeof LOCAL_OVERHEAD_TOKENS) => {
    const caps = MODES.find(([m]) => m === mode)![1];
    for (const route of ROUTES) {
      const used = await overhead(caps, route);
      expect(used, `${mode} on ${route}`).toBeLessThanOrEqual(LOCAL_OVERHEAD_TOKENS[mode]);
      expect(LOCAL_OVERHEAD_TOKENS[mode] - used, `${mode} on ${route}`).toBeLessThan(1536);
    }
  };

  it('reserves at least what the instructions, tools and editor context take, and not much more', async () => {
    await reserves('constrained');
    // A This page request in a small native window, with the page tool's compact form (#3862).
    await reserves('compactPage');
    // The full native set, from the focused cutoff up, leaves the half of the window and a reply free.
    for (const route of ROUTES) {
      const full = await overhead({ toolCalling: 'native', contextWindowTokens: FOCUSED_WINDOW_TOKENS }, route);
      expect(full + 1024, route).toBeLessThanOrEqual(FOCUSED_WINDOW_TOKENS / 2);
    }
    // An edit of a selection carries the small tools: the reserve holds the larger of the two kinds of model.
    const selection = Math.max(...(await Promise.all(MODES.map(([, caps]) => overhead(caps, '/', true)))));
    expect(selection).toBeLessThanOrEqual(SMALL_OVERHEAD_TOKENS);
    expect(SMALL_OVERHEAD_TOKENS - selection).toBeLessThan(1536);
  }, 60000);

  it('reserves at least what a fine-tuned model’s page and site requests take with the compact page tool, and not much more (#5494)', async () => {
    // Tuned local models calling tools natively in smaller windows. The hosted tier uses progressive groups.
    const tuned: Array<Partial<ModelCapabilities>> = [
      { toolCalling: 'native', contextWindowTokens: COMPACT_PAGE_TOOL_WINDOW_TOKENS, prompt: 'minimal' },
      { toolCalling: 'native', contextWindowTokens: 65_536, prompt: 'minimal' }
    ];
    // '*': a whole-site request, with no page open.
    for (const [kind, routes] of [
      ['page', ROUTES],
      ['site', ['*']]
    ] as const) {
      const used = (await Promise.all(tuned.flatMap((caps) => routes.map((route) => overhead(caps, route))))).sort((x, y) => y - x);
      expect(used[0], `${kind}: ${used.join(', ')}`).toBeLessThanOrEqual(MINIMAL_OVERHEAD_TOKENS[kind]);
      expect(MINIMAL_OVERHEAD_TOKENS[kind] - used[0], `${kind}: ${used.join(', ')}`).toBeLessThan(1536);
      // From the focused cutoff up, the larger tool set beside the compact page tool, measured as the hosted ones are.
      const widened = { toolCalling: 'native' as const, contextWindowTokens: FOCUSED_WINDOW_TOKENS, prompt: 'minimal' as const };
      const reserve = MINIMAL_OVERHEAD_TOKENS[kind === 'page' ? 'widePage' : 'wideSite'];
      const wide = Math.max(...(await Promise.all(routes.map((route) => overhead(widened, route)))));
      const charged = requestOverhead(FOCUSED_WINDOW_TOKENS, 'native', true, kind === 'page', kind === 'site', false, 'minimal');
      expect(charged, `composer on a wide ${kind} request`).toBeGreaterThanOrEqual(wide);
      expect(wide, `wide ${kind}`).toBeLessThanOrEqual(reserve);
      expect(reserve - wide, `wide ${kind}`).toBeLessThan(2048);
    }
  }, 60000);

  it('keeps a small model’s first request about a selection well under half of an 8K window (#5306)', async () => {
    for (const caps of [
      { toolCalling: 'native', contextWindowTokens: 8192 },
      { toolCalling: 'constrained-json', contextWindowTokens: 8192 }
    ] as Array<Partial<ModelCapabilities>>) {
      const used = await overhead(caps, '/', true);
      expect(used, caps.toolCalling).toBeLessThanOrEqual(SMALL_OVERHEAD_TOKENS);
      expect(used / 8192, caps.toolCalling).toBeLessThan(0.4);
    }
    expect(SMALL_OVERHEAD_TOKENS / 8192).toBeLessThan(0.4);
    // The other requests without the page tools keep their own, larger reserve.
    expect(NARROW_OVERHEAD_TOKENS).toBeGreaterThan(SMALL_OVERHEAD_TOKENS);
  }, 60000);

  it('reserves not much more than the small native tools of a page run take', async () => {
    const caps = MODES.find(([m]) => m === 'focused')![1];
    for (const route of ROUTES) {
      const used = await overhead(caps, route);
      expect(LOCAL_OVERHEAD_TOKENS.focused - used, `focused on ${route}`).toBeLessThan(1536);
    }
  }, 60000);

  it.each(ROUTES)(
    'reserves at least what the small native tools of a page run take on %s',
    async (route) => {
      const used = await overhead(MODES.find(([m]) => m === 'focused')![1], route);
      expect(used, `focused on ${route}`).toBeLessThanOrEqual(LOCAL_OVERHEAD_TOKENS.focused);
    },
    60000
  );

  it('reserves the actual small native site tools and the compact page tool just beyond 16K', async () => {
    const small = await overhead({ toolCalling: 'native', contextWindowTokens: 16_384 }, '*');
    expect(small).toBeLessThanOrEqual(LOCAL_OVERHEAD_TOKENS.compactSite);
    expect(LOCAL_OVERHEAD_TOKENS.compactSite - small).toBeLessThan(1024);
    const used = await overhead({ toolCalling: 'native', contextWindowTokens: 32_768 }, '*');
    expect(used).toBeLessThanOrEqual(LOCAL_OVERHEAD_TOKENS.site);
    expect(LOCAL_OVERHEAD_TOKENS.site - used).toBeLessThan(1024);
    const page = await overhead({ toolCalling: 'native', contextWindowTokens: 16_385 }, '/');
    expect(page).toBeLessThanOrEqual(LOCAL_OVERHEAD_TOKENS.compactPage);
    expect(LOCAL_OVERHEAD_TOKENS.compactPage - page).toBeLessThan(1536);
  });

  it('reserves the whole-site schemas at the wide-window cutoff before promising draft space', () => {
    const window = FOCUSED_WINDOW_TOKENS;
    const room = window - SITE_OVERHEAD_TOKENS - 1024;
    expect(room).toBeGreaterThan(0);
    expect(messageRoom(window, 'native', true, false, false, true)).toBe(room);
    expect(warn(a(room + 1), { contextWindow: window, site: true, toolMode: 'native' })).toMatchObject({ kind: 'draft', roomTokens: room });
    // The smaller menus still leave half the window free.
    expect(messageRoom(window, 'native', true, false, false, true, 'minimal')).toBe(window / 2);
    expect(messageRoom(window, 'native', true, false, false, true, 'full', 'progressive')).toBe(window / 2);
    expect(messageRoom(200_000, 'native', true, false, false, true)).toBe(100_000);
  });

  it('gives the messages half the window, or less where the instructions leave less', () => {
    // Constrained JSON is what "auto" runs for a model with no profile of its own.
    expect(messageRoom(32_768, 'auto')).toBe(16_384);
    expect(messageRoom(32_768, 'constrained-json')).toBe(16_384);
    expect(messageRoom(8192, 'auto')).toBe(8192 - 4608 - 1024);
    // Native tools: the small set below FOCUSED_WINDOW_TOKENS, the full set from there.
    expect(messageRoom(12_288, 'native')).toBe(0);
    expect(messageRoom(65_536, 'native')).toBe(32_768);
    expect(messageRoom(8192, 'native')).toBe(0);
    expect(messageRoom(8192, 'constrained-json')).toBe(8192 - 4608 - 1024);
    // From the focused cutoff up the full set leaves the half free; under it, the small set's reserve can bind.
    expect(messageRoom(FOCUSED_WINDOW_TOKENS, 'native')).toBe(FOCUSED_WINDOW_TOKENS / 2);
    expect(messageRoom(20_000, 'native')).toBe(20_000 - LOCAL_OVERHEAD_TOKENS.focused - 1024);
    expect(messageRoom(20_000, 'auto')).toBe(10_000);
    // A request without the page tools (a component, a question) is charged its small tools only.
    expect(messageRoom(8192, 'native', false)).toBe(8192 - 4741 - 1024);
    // A small model's selection the small tools cover, less: its style tool keeps to the core properties (#5306).
    expect(messageRoom(8192, 'native', false, false, true)).toBe(8192 - SMALL_OVERHEAD_TOKENS - 1024);
    expect(messageRoom(8192, 'constrained-json', false, false, true)).toBe(8192 - SMALL_OVERHEAD_TOKENS - 1024);
    expect(messageRoom(200_000, 'native', false, false, true)).toBe(100_000);
    expect(messageRoom(11_531, 'native', false)).toBe(5765);
    expect(messageRoom(12_288, 'native', false)).toBe(6144);
    expect(messageRoom(6144, 'auto', false)).toBe(6144 - 4741 - 1024);
    expect(messageRoom(1024, 'native', false)).toBe(0);
    // This page in a small native window: its page tool's compact form leaves a draft room (#3862), where a request
    // that may reach the whole site still has the small set's reserve.
    expect(messageRoom(12_288, 'native', true, true)).toBe(12_288 - LOCAL_OVERHEAD_TOKENS.compactPage - 1024);
    expect(messageRoom(COMPACT_PAGE_TOOL_WINDOW_TOKENS, 'native', true, true)).toBe(
      Math.min(COMPACT_PAGE_TOOL_WINDOW_TOKENS / 2, COMPACT_PAGE_TOOL_WINDOW_TOKENS - LOCAL_OVERHEAD_TOKENS.compactPage - 1024)
    );
    expect(messageRoom(16_384, 'native', true, true)).toBe(16_384 - LOCAL_OVERHEAD_TOKENS.compactPage - 1024);
    expect(messageRoom(16_385, 'native', true, true)).toBe(16_385 - LOCAL_OVERHEAD_TOKENS.compactPage - 1024);
    expect(messageRoom(20_000, 'native', true, true)).toBe(20_000 - LOCAL_OVERHEAD_TOKENS.compactPage - 1024);
    expect(messageRoom(20_481, 'native', true, true)).toBe(messageRoom(20_481, 'native'));
    expect(messageRoom(12_288, 'constrained-json', true, true)).toBe(messageRoom(12_288, 'constrained-json'));
    expect(warn('Change the hero heading to Welcome', { contextWindow: 12_288, toolMode: 'native', pageOnly: true })).toBeNull();
    expect(warn('Change the hero heading to Welcome', { contextWindow: 12_288, toolMode: 'native' })?.kind).toBe('setup');
    // A fine-tuned model's page and site requests take the compact page tool in its own reserve (#5494).
    // Their reserves are small enough that the half of the window the messages never pass can be what binds in 16K.
    expect(messageRoom(16_384, 'native', true, true, false, false, 'minimal')).toBe(
      Math.min(8192, 16_384 - MINIMAL_OVERHEAD_TOKENS.page - 1024)
    );
    expect(messageRoom(16_384, 'native', true, false, false, true, 'minimal')).toBe(
      Math.min(8192, 16_384 - MINIMAL_OVERHEAD_TOKENS.site - 1024)
    );
    expect(messageRoom(8192, 'native', true, true, false, false, 'minimal')).toBe(8192 - MINIMAL_OVERHEAD_TOKENS.page - 1024);
    expect(messageRoom(8192, 'native', true, false, false, true, 'minimal')).toBe(8192 - MINIMAL_OVERHEAD_TOKENS.site - 1024);
    expect(messageRoom(16_384, 'native', true, false, false, true)).toBe(16_384 - LOCAL_OVERHEAD_TOKENS.compactSite - 1024);
    expect(messageRoom(16_385, 'native', true, false, false, true)).toBe(16_385 - LOCAL_OVERHEAD_TOKENS.site - 1024);
    expect(messageRoom(16_384, 'constrained-json', true, false, false, true, 'minimal')).toBe(messageRoom(16_384, 'constrained-json'));
  });

  it('lets a small model’s selection send a draft a question or a component design could not (#5306)', () => {
    // Between the two reserves: room for it about a selection, not for the same words about anything else.
    const draft = a(8192 - 1024 - NARROW_OVERHEAD_TOKENS + 200);
    expect(warn(draft, { contextWindow: 8192, toolMode: 'native', pageTools: false, selection: true })).toBeNull();
    expect(warn(draft, { contextWindow: 8192, toolMode: 'native', pageTools: false })?.kind).toBe('draft');
  });

  it('charges the page tools only to a request that may build pages', () => {
    // "Change this heading" about a selection on a small native window fits; the same words for the whole page do not.
    expect(warn('Change this heading to Services', { contextWindow: 8192, toolMode: 'native', pageTools: false })).toBeNull();
    expect(warn('Change this heading to Services', { contextWindow: 8192, toolMode: 'native' })?.kind).toBe('setup');
    expect(warn(a(1500), { contextWindow: 13_312, toolMode: 'native', pageTools: false })).toBeNull();
    expect(warn(a(1500), { contextWindow: 13_312, toolMode: 'native' })?.kind).toBe('setup');
    expect(warn(a(1500), { contextWindow: 18_000, toolMode: 'native' })?.kind).toBe('draft');
    // A window too small for any request says so, whatever the request is about.
    expect(warn('Hello', { contextWindow: 1024, pageTools: false })?.kind).toBe('setup');
  });

  it('tells a selection the small tools cover from one that takes the general tools, as the assistant does', () => {
    const state = createStarterState('business', 'Studio', false);
    const home = state.pages[state.site.homePageId];
    // A hand-built layout element (its content is in its children) and a text, at the top of the page.
    home.nodes.el_box = { id: 'el_box', kind: 'element', tag: 'div', children: ['tx_hi'] } as never;
    home.nodes.tx_hi = { id: 'tx_hi', kind: 'text', tag: 'p', text: 'Hi' } as never;
    home.nodes.dv_line = { id: 'dv_line', kind: 'divider' } as never;
    home.rootIds.push('el_box', 'dv_line');
    const page = { kind: 'page' as const, id: home.id };
    const hero = home.rootIds[0];
    const heroDef = state.components[(home.nodes[hero] as InstanceNode).definitionId];
    const refs: Array<[string, ElementRef, boolean]> = [
      ...home.rootIds
        .filter((r) => r !== 'el_box' && r !== 'dv_line')
        .map((r): [string, ElementRef, boolean] => [`section ${r}`, { owner: page, instancePath: [], nodeId: r }, true]),
      ['a part of the hero', { owner: page, instancePath: [hero], nodeId: heroDef.parts.heading.nodeId, partId: 'heading' }, true],
      ['the shared header', { owner: { kind: 'shell', id: 'header' }, instancePath: [], nodeId: state.site.shell.header.rootIds[0] }, true],
      ['a text', { owner: page, instancePath: [], nodeId: 'tx_hi' }, true],
      ['a divider', { owner: page, instancePath: [], nodeId: 'dv_line' }, true],
      ['a layout element', { owner: page, instancePath: [], nodeId: 'el_box' }, false],
      ['a part nested in a placement inside another', { owner: page, instancePath: [hero, 'inner'], nodeId: 'x' }, false],
      ["a component's own design", { owner: { kind: 'component', id: heroDef.id }, instancePath: [], nodeId: 'root' }, false],
      ['something no longer there', { owner: page, instancePath: [], nodeId: 'gone' }, false]
    ];
    for (const [label, ref, covered] of refs) {
      expect(smallToolsCover(state, ref), label).toBe(covered);
      expect(selectionTools(state, selectionTarget(ref)) !== null, label).toBe(covered);
    }
  });

  it('replays what the assistant replays: the last messages, and the questions asked with their answers', () => {
    const msg = (role: ChatMessage['role'], text: string, extra: Partial<ChatMessage> = {}): ChatMessage => ({
      id: `m${Math.random()}`,
      role,
      text,
      time: '',
      ...extra
    });
    const answer = 'お'.repeat(5000);
    const words = replayedWords([
      msg('user', 'Build the services page'),
      msg('assistant', 'Built it.', {
        questions: [
          { id: 'q1', text: 'Which services?', choices: ['Repairs', 'Checks'], answered: answer } as never,
          { id: 'q2', text: 'And the order?', choices: [] } as never
        ]
      })
    ]);
    // A long answer is replayed cut short; an unanswered question still says what it asked, without its choices, as the
    // assistant replays it.
    expect(words).toEqual([
      'Build the services page',
      'Which services?',
      'Repairs',
      'Checks',
      answer.slice(0, 4000),
      'And the order?',
      'Built it.'
    ]);
    // The messages a request replays count in full, and the older ones as the summary it sends before them.
    const many = Array.from({ length: 30 }, (_, i) => msg(i % 2 ? 'assistant' : 'user', `message ${i}`));
    const replayed = replayedWords(many);
    expect(replayed.slice(1)).toEqual(many.slice(-12).map((m) => m.text));
    expect(replayed[0]).toMatch(/^\[Summary of the earlier conversation/);
    expect(replayed[0]).toContain('The author asked: "message 0"');
    expect(replayed[0]).toContain('Reply: message 17');
    expect(replayed[0]).not.toContain('message 18');
    // A message that fits beside the recent messages alone can be tipped over by the summary.
    const room = messageRoom(8192, 'native', false);
    const recentTokens = replayed.slice(1).reduce((n, m) => n + estimateTokens(m), 0);
    const summaryTokens = estimateTokens(replayed[0]);
    const draft = a(room - recentTokens - Math.floor(summaryTokens / 2));
    expect(warn(draft, { contextWindow: 8192, history: replayed.slice(1), pageTools: false })).toBeNull();
    expect(warn(draft, { contextWindow: 8192, history: replayed, pageTools: false })?.kind).toBe('history');
    // A choice's line on what it entails is replayed with it, so it is counted (#2537).
    expect(
      replayedWords([
        msg('assistant', 'Done.', {
          questions: [
            {
              id: 'q',
              text: 'How?',
              choices: ['A Collection', 'Pages'],
              choiceDescriptions: ['One shared template.', null],
              answered: 'Pages'
            } as never
          ]
        })
      ])
    ).toEqual(['How?', 'A Collection (One shared template.)', 'Pages', 'Pages', 'Done.']);
    // An answer long enough to tip a follow-up over is counted.
    const history = replayedWords([
      msg('assistant', 'Done.', { questions: [{ id: 'q', text: 'Paste it?', choices: [], answered: answer } as never] })
    ]);
    expect(warn(a(2500), { contextWindow: 8192 })).toBeNull();
    expect(warn(a(2500), { contextWindow: 8192, history })?.kind).toBe('history');
  });

  it('says nothing while the message fits, and how to split it or make room once it does not', () => {
    expect(warn('')).toBeNull();
    expect(warn('   \n ')).toBeNull();
    // With no size set the default window is assumed, and said to be.
    expect(warn(a(16_384))).toBeNull();
    const over = warn(a(16_384) + 'a')!;
    expect(over).toMatchObject({ kind: 'draft', windowTokens: 32_768, roomTokens: 16_384, assumed: true, draftTokens: 16_385 });
    expect(over.text).toBe(
      "This message is longer than the local model's assumed 32,768-token context leaves room for (about 16,384 tokens). Send the copy a few sections at a time, or load the model with a larger context and set that size in AI settings."
    );
    // A size set in Settings is the one used; an unusable one is not.
    expect(warn(a(2560))).toBeNull();
    expect(warn(a(2561), { contextWindow: 8192 })).toMatchObject({ kind: 'draft', windowTokens: 8192, assumed: false });
    expect(warn(a(2561), { contextWindow: 8192 })!.text).toContain('match that size in AI settings');
    expect(warn(a(2561), { contextWindow: 3 })).toBeNull();
    // Chinese, Japanese and Korean characters count a token each, as the assistant counts them.
    expect(warn('お'.repeat(16_384))).toBeNull();
    expect(warn('お'.repeat(16_385))?.kind).toBe('draft');
  });

  it("uses the window the run would: Settings and the server's size, then the model's profile", () => {
    const model = 'Qwen3.5-2B-Instruct-Q4_K_M.gguf';
    const draft = a(20_000);
    // Too long for the window assumed for an unknown model, not for Qwen3.5-2B's.
    expect(warn(draft)).toMatchObject({ windowTokens: 32_768, assumed: true });
    expect(warn(draft, { model })).toBeNull();
    const long = warn(a(65_537), { model })!;
    expect(long).toMatchObject({ kind: 'draft', windowTokens: 131_072, roomTokens: 65_536, assumed: true });
    expect(long.text).toContain('assumed 131,072-token context');
    // The server's size replaces the profile's, in either direction, and is not an assumption.
    expect(warn(draft, { reportedWindow: 65_536 })).toBeNull();
    const small = warn(a(2561), { model, reportedWindow: 8192 })!;
    expect(small).toMatchObject({ kind: 'draft', windowTokens: 8192, assumed: false });
    // Nothing to change in AI settings when the size came from the server.
    expect(small.text).toBe(
      "This message is longer than the local model's 8,192-token context leaves room for (about 2,560 tokens). Send the copy a few sections at a time, or load the model with a larger context."
    );
    // With both, the smaller one.
    const held = warn(draft, { model, contextWindow: 8192, reportedWindow: 65_536 })!;
    expect(held).toMatchObject({ windowTokens: 8192, assumed: false });
    // The server already has more than Settings allows, so Settings is what to change.
    expect(held.text).toContain('or raise the context size in AI settings.');
    expect(warn(draft, { model, contextWindow: 65_536, reportedWindow: 8192 })).toMatchObject({ windowTokens: 8192, assumed: false });
    expect(warn(draft, { model, contextWindow: 65_536, reportedWindow: 8192 })!.text).toContain('match that size in AI settings');
    // A size set in Settings replaces the profile's too.
    expect(warn(draft, { model, contextWindow: 8192 })).toMatchObject({ windowTokens: 8192, assumed: false });
  });

  it("counts the tools of the model's profile when the tool mode is automatic", () => {
    const entry = { match: /^native-by-profile$/, profile: { toolCalling: 'native' as const } };
    LOCAL_MODEL_PROFILES.push(entry);
    try {
      // The small native tools take far more of a small window than constrained JSON does.
      expect(warn(a(600), { model: 'native-by-profile', contextWindow: 12_288 })).toMatchObject({
        roomTokens: messageRoom(12_288, 'native')
      });
      expect(warn(a(600), { model: 'native-by-profile', contextWindow: 12_288, toolMode: 'constrained-json' })).toBeNull();
    } finally {
      LOCAL_MODEL_PROFILES.splice(LOCAL_MODEL_PROFILES.indexOf(entry), 1);
    }
  });

  it('counts a fine-tuned local model’s compact page tool in a page and a whole-site request (#5494)', () => {
    const entry = { match: /^tuned-native$/, profile: { toolCalling: 'native' as const, prompt: 'minimal' as const } };
    LOCAL_MODEL_PROFILES.push(entry);
    try {
      const tuned = { model: 'tuned-native', contextWindow: 16_384 };
      expect(warn(a(600), { ...tuned, site: true })).toBeNull();
      expect(warn(a(9000), { ...tuned, site: true })).toMatchObject({
        kind: 'draft',
        roomTokens: Math.min(8192, 16_384 - MINIMAL_OVERHEAD_TOKENS.site - 1024)
      });
      expect(warn(a(7000), { ...tuned, contextWindow: 12_288, pageOnly: true })).toMatchObject({
        kind: 'draft',
        roomTokens: Math.min(6144, 12_288 - MINIMAL_OVERHEAD_TOKENS.page - 1024)
      });
      // Forced to grammar-constrained JSON, it keeps the closed sections and their reserve.
      expect(warn(a(6000), { ...tuned, contextWindow: 8192, site: true, toolMode: 'constrained-json' })).toMatchObject({
        roomTokens: 8192 - LOCAL_OVERHEAD_TOKENS.constrained - 1024
      });
    } finally {
      LOCAL_MODEL_PROFILES.splice(LOCAL_MODEL_PROFILES.indexOf(entry), 1);
    }
  });

  it('counts the earlier messages a request replays, and says to start a new conversation when they tip it over', () => {
    const history = [a(10_000), a(6000)];
    expect(warn(a(384), { history })).toBeNull();
    const tipped = warn(a(385), { history })!;
    expect(tipped).toMatchObject({ kind: 'history', draftTokens: 385, historyTokens: 16_000 });
    expect(tipped.text).toBe(
      "With this conversation's earlier messages, this message may not fit the local model's assumed 32,768-token context, so the assistant will shorten more of them to a summary. To keep them in full, send the copy a few sections at a time or start a new conversation."
    );
    // A message too long on its own is said to be, whatever came before it.
    expect(warn(a(16_385), { history })?.kind).toBe('draft');
  });

  it('says when the window is too small for the instructions, whatever the message', () => {
    const tiny = warn('Hello', { contextWindow: 8192, toolMode: 'native' })!;
    expect(tiny).toMatchObject({ kind: 'setup', roomTokens: 0 });
    expect(tiny.text).toBe(
      "The assistant's instructions fill most of the local model's 8,192-token context, so a request may not fit. To use it, load the model with a larger context and match that size in AI settings."
    );
  });
});

describe("the context ring's estimate (#4543)", () => {
  it("charges a hosted model's request what its instructions, full tools and editor context take, and not much more", async () => {
    const used = await Promise.all(
      ['/', '/about/'].map((route) => overhead({ toolCalling: 'native', contextWindowTokens: 200_000 }, route))
    );
    // Home has the most sections of the starter's pages, so the most editor context: the estimate holds it, and is not
    // far over it.
    expect(Math.max(...used), used.join(', ')).toBeLessThanOrEqual(FULL_OVERHEAD_TOKENS);
    expect(FULL_OVERHEAD_TOKENS - Math.max(...used), used.join(', ')).toBeLessThan(2048);
    // A whole-site request carries the general tools.
    const site = await overhead({ toolCalling: 'native', contextWindowTokens: 200_000 }, '*');
    expect(site).toBeLessThanOrEqual(SITE_OVERHEAD_TOKENS);
    expect(SITE_OVERHEAD_TOKENS - site).toBeLessThan(2048);
  }, 60000);

  it('charges each request the tools it would get, as the length warning does', () => {
    expect(requestOverhead(200_000, 'native')).toBe(FULL_OVERHEAD_TOKENS);
    expect(requestOverhead(200_000, 'native', false)).toBe(NARROW_OVERHEAD_TOKENS);
    // A selection's style tool is the full one from the focused cutoff up, and the core one under it (#5306).
    expect(requestOverhead(200_000, 'native', false, false, false, true)).toBe(NARROW_OVERHEAD_TOKENS);
    expect(requestOverhead(8192, 'native', false, false, false, true)).toBe(SMALL_OVERHEAD_TOKENS);
    expect(requestOverhead(32_768, 'constrained-json', false, false, false, true)).toBe(SMALL_OVERHEAD_TOKENS);
    expect(requestOverhead(8192, 'native', false)).toBe(NARROW_OVERHEAD_TOKENS);
    // The small set is a native model's under the focused cutoff, and a constrained one's at any size.
    expect(requestOverhead(FOCUSED_WINDOW_TOKENS - 1, 'native', false, false, false, true)).toBe(SMALL_OVERHEAD_TOKENS);
    expect(requestOverhead(FOCUSED_WINDOW_TOKENS, 'native', false, false, false, true)).toBe(NARROW_OVERHEAD_TOKENS);
    expect(requestOverhead(FOCUSED_WINDOW_TOKENS, 'constrained-json', false, false, false, true)).toBe(SMALL_OVERHEAD_TOKENS);
    expect(requestOverhead(200_000, 'native', true, false, true)).toBe(SITE_OVERHEAD_TOKENS);
    // Under the focused cutoff a whole-site request gets the small set too.
    expect(requestOverhead(65_536, 'native', true, false, true)).toBe(LOCAL_OVERHEAD_TOKENS.site);
    expect(requestOverhead(32_768, 'constrained-json')).toBe(LOCAL_OVERHEAD_TOKENS.constrained);
    expect(requestOverhead(20_000, 'native')).toBe(LOCAL_OVERHEAD_TOKENS.focused);
    expect(requestOverhead(12_288, 'native', true, true)).toBe(LOCAL_OVERHEAD_TOKENS.compactPage);
    // A fine-tuned model under the focused cutoff takes the compact page tool in a page and a site request alike (#5494):
    // a 64K window as much as a 16K one.
    for (const tokens of [COMPACT_PAGE_TOOL_WINDOW_TOKENS, 65_536]) {
      expect(requestOverhead(tokens, 'native', true, true, false, false, 'minimal')).toBe(MINIMAL_OVERHEAD_TOKENS.page);
      expect(requestOverhead(tokens, 'native', true, false, true, false, 'minimal')).toBe(MINIMAL_OVERHEAD_TOKENS.site);
      // A request about layers selected together gets the general operations, with no page tool.
      expect(requestOverhead(tokens, 'native', true, false, false, false, 'minimal')).toBe(LOCAL_OVERHEAD_TOKENS.focused);
      // Grammar-constrained, it keeps the closed sections and their reserve.
      expect(requestOverhead(tokens, 'constrained-json', true, false, true, false, 'minimal')).toBe(LOCAL_OVERHEAD_TOKENS.constrained);
    }
    // From the focused cutoff up, its own wider reserves, well under a general model's.
    for (const tokens of [FOCUSED_WINDOW_TOKENS, 200_000]) {
      expect(requestOverhead(tokens, 'native', true, true, false, false, 'minimal')).toBe(MINIMAL_OVERHEAD_TOKENS.widePage);
      expect(requestOverhead(tokens, 'native', true, false, true, false, 'minimal')).toBe(MINIMAL_OVERHEAD_TOKENS.wideSite);
    }
    expect(MINIMAL_OVERHEAD_TOKENS.widePage).toBeLessThan(FULL_OVERHEAD_TOKENS);
    expect(MINIMAL_OVERHEAD_TOKENS.wideSite).toBeLessThan(SITE_OVERHEAD_TOKENS);
    expect(requestOverhead(FOCUSED_WINDOW_TOKENS, 'native', true, false, false, false, 'minimal')).toBe(FULL_OVERHEAD_TOKENS);
    const tier = { tokens: 65_536, assumed: false, toolMode: 'native' as const, prompt: 'minimal' as const };
    expect(estimatedContext({ window: tier, pageTools: true, site: true, history: [], draft: '' })).toBe(MINIMAL_OVERHEAD_TOKENS.site);
    expect(estimatedContext({ window: tier, pageTools: true, pageOnly: true, history: [], draft: '' })).toBe(MINIMAL_OVERHEAD_TOKENS.page);
  });

  it.each([
    deviceCapabilities(12_288),
    deviceCapabilities(),
    { ...deviceCapabilities(12_288), prompt: 'full' as const },
    { ...deviceCapabilities(32_768), prompt: 'full' as const },
    { ...deviceCapabilities(16_384), prompt: 'full' as const, toolCalling: 'constrained-json' as const }
  ])('uses the compact menus in the meter and warning for $prompt $toolCalling at $contextWindowTokens', async (caps) => {
    const { contextWindowTokens: tokens, toolCalling: mode, prompt } = caps;
    for (const route of ['/', '*', 'selection']) {
      const selected = route === 'selection';
      const used = await overhead(caps, route, selected);
      const estimated = requestOverhead(tokens, mode, !selected, route === '/', route === '*', selected, prompt, 'compact');
      expect(estimated, route).toBeGreaterThanOrEqual(used);
      expect(estimated - used, route).toBeLessThan(512);
      expect(messageRoom(tokens, mode, !selected, route === '/', selected, route === '*', prompt, 'compact')).toBe(
        Math.min(tokens / 2, tokens - estimated - 1024)
      );
    }
  });

  it('covers the full native selection menu even when there is no page context', async () => {
    const caps = { ...deviceCapabilities(24_576), prompt: 'full' as const };
    const used = await overhead(caps, 'selection', true);
    expect(requestOverhead(24_576, 'native', false, false, false, true, 'full', 'compact')).toBeGreaterThanOrEqual(used);
  });

  it.each(['openai', 'siteorigin'] as const)('estimates what %s gets on its first step in each scope', async (provider) => {
    const local = { contextWindow: null, toolMode: 'auto' as const };
    const caps =
      provider === 'siteorigin'
        ? siteOriginCapabilities()
        : { toolCalling: 'native' as const, toolSelection: 'progressive' as const, contextWindowTokens: 200_000 };
    const id = provider === 'siteorigin' ? SITEORIGIN_AI_MODEL.id : 'gpt-a';
    const window = meterWindow({ provider, id }, { models: [{ id, label: 'A', contextWindow: caps.contextWindowTokens }] }, local, null)!;
    expect(window.tokens).toBe(provider === 'siteorigin' ? 1_048_576 : 200_000);
    for (const route of ['/', '*', 'selection']) {
      const selected = route === 'selection';
      const used = await overhead(caps, route, selected);
      const estimated = estimatedContext({
        window,
        pageTools: !selected,
        pageOnly: route === '/',
        site: route === '*',
        selection: selected,
        history: [],
        draft: ''
      });
      expect(estimated, route).toBeGreaterThanOrEqual(used);
      expect(estimated - used, route).toBeLessThan(1024);
    }
  });

  it('follows automatic routing, including a smaller allocation, an unloaded student and offline work', () => {
    const selection: RouteFacts = {
      mode: 'edit',
      reach: 'selection',
      selections: 1,
      attachedChars: 0,
      build: false,
      code: false,
      continuesLowerTier: false,
      pictures: false,
      branches: 0
    };
    const device = { state: 'ready' as const, model: 'Studio One 2B', windowTokens: 16_384 };
    const paid = {
      id: 'openai' as const,
      configured: true,
      models: [
        { id: 'default', label: 'Default', contextWindow: 400_000 },
        { id: 'chosen', label: 'Chosen', contextWindow: 272_000 }
      ]
    };
    const models = { openai: 'chosen' };
    const meter = (changes: Partial<RouteFacts>, offline = false) =>
      automaticMeter({ ...selection, ...changes }, device, paid, models, offline);
    expect(meter({})).toMatchObject({
      model: 'Studio One 2B on this computer',
      tokens: 16_384,
      prompt: 'minimal',
      toolSelection: 'compact',
      assumed: false
    });
    // The loaded student's profile is native and compact (#5501): one page's edit and a question start on it, as
    // routing has them, and one past its bounds on the free tier.
    expect(meter({ reach: 'page', selections: 0 })).toMatchObject({ tokens: 16_384, prompt: 'minimal', toolSelection: 'compact' });
    expect(meter({ mode: 'ask', reach: 'site', selections: 0 })).toMatchObject({
      tokens: 16_384,
      prompt: 'minimal',
      toolSelection: 'compact'
    });
    expect(meter({ reach: 'page', attachedChars: 5000 })).toMatchObject({
      tokens: 1_048_576,
      prompt: 'minimal',
      toolSelection: 'progressive'
    });
    expect(automaticMeter({ ...selection, reach: 'page' }, { state: 'unavailable' }, paid, models, false)?.tokens).toBe(1_048_576);
    expect(meter({ attachedChars: 5000 })?.tokens).toBe(1_048_576);
    expect(meter({ reach: 'site' })).toMatchObject({ tokens: 272_000, toolSelection: 'progressive' });
    expect(meter({ pictures: true })?.tokens).toBe(272_000);
    expect(meter({ continuesLowerTier: true })?.tokens).toBe(272_000);
    expect(meter({ reach: 'site' }, true)?.tokens).toBe(16_384);
    expect(automaticMeter(selection, { state: 'unavailable' }, paid, models, false)?.tokens).toBe(1_048_576);
    expect(automaticMeter(selection, { state: 'warming' }, paid, models, true)).toBeNull();
    expect(automaticMeter({ ...selection, reach: 'site' }, device, { ...paid, configured: false }, models, false)?.tokens).toBe(1_048_576);
  });

  it('measures against the window of the model the next message goes to', () => {
    const local = { contextWindow: null, toolMode: 'auto' as const };
    const openai = {
      models: [
        { id: 'gpt-a', label: 'A', contextWindow: 400_000 },
        { id: 'gpt-b', label: 'B', contextWindow: 272_000 }
      ]
    };
    expect(meterWindow({ provider: 'openai', id: 'gpt-b' }, openai, local, null)).toEqual({
      tokens: 272_000,
      assumed: false,
      toolMode: 'native',
      prompt: 'full',
      toolSelection: 'progressive'
    });
    // No model chosen: the provider's first, which a request goes to; a custom ID has the usual hosted window, assumed.
    expect(meterWindow({ provider: 'openai', id: null }, openai, local, null)).toMatchObject({ tokens: 400_000, assumed: true });
    expect(meterWindow({ provider: 'openai', id: 'custom' }, openai, local, null)).toEqual({
      tokens: UNLISTED_MODEL_WINDOW,
      assumed: true,
      toolMode: 'native',
      prompt: 'full',
      toolSelection: 'progressive'
    });
    expect(meterWindow(null, openai, local, null)).toBeNull();
    // A local model: the smaller of the size set in Settings and the one its server reports, else its profile's.
    const id = 'qwen3.5:2b';
    const qwen = { profile: localModelProfile(id) };
    expect(meterWindow({ provider: 'local', id }, undefined, local, 16_384)).toEqual({
      tokens: 16_384,
      assumed: false,
      toolMode: qwen.profile.toolCalling,
      prompt: qwen.profile.prompt,
      toolSelection: 'compact'
    });
    expect(meterWindow({ provider: 'local', id }, undefined, { contextWindow: 8192, toolMode: 'native' }, 16_384)).toEqual({
      tokens: 8192,
      assumed: false,
      toolMode: 'native',
      prompt: qwen.profile.prompt,
      toolSelection: 'compact'
    });
    expect(meterWindow({ provider: 'local', id }, undefined, local, null)).toMatchObject({
      tokens: qwen.profile.contextWindow,
      assumed: true
    });
    // The free SiteOrigin tier is fine-tuned for SiteOrigin Studio: its requests take the compact page tool (#5494).
    const siteorigin = { models: [{ id: SITEORIGIN_AI_MODEL.id, label: 'Qwen', contextWindow: SITEORIGIN_AI_MODEL.contextWindow }] };
    expect(meterWindow({ provider: 'siteorigin', id: SITEORIGIN_AI_MODEL.id }, siteorigin, local, null)).toEqual({
      tokens: SITEORIGIN_AI_MODEL.contextWindow,
      assumed: false,
      toolMode: 'native',
      prompt: 'minimal',
      toolSelection: 'progressive'
    });
    // A local model fine-tuned for SiteOrigin Studio, by its profile (#5494).
    const entry = { match: /^tuned-meter$/, profile: { toolCalling: 'native' as const, prompt: 'minimal' as const } };
    LOCAL_MODEL_PROFILES.push(entry);
    try {
      const tuned = meterWindow({ provider: 'local', id: 'tuned-meter' }, undefined, local, 16_384)!;
      expect(tuned).toEqual({ tokens: 16_384, assumed: false, toolMode: 'native', prompt: 'minimal' });
      expect(estimatedContext({ window: tuned, pageTools: true, site: true, history: [], draft: '' })).toBe(MINIMAL_OVERHEAD_TOKENS.site);
    } finally {
      LOCAL_MODEL_PROFILES.splice(LOCAL_MODEL_PROFILES.indexOf(entry), 1);
    }
    // The server's size, when it is the smaller.
    expect(meterWindow({ provider: 'local', id }, undefined, { contextWindow: 16_384, toolMode: 'native' }, 8192)).toMatchObject({
      tokens: 8192,
      assumed: false
    });
  });

  it('adds what comes before the messages, the conversation replayed and the message being written', () => {
    const window = { tokens: 200_000, assumed: false, toolMode: 'native' as const, prompt: 'full' as const };
    const empty = estimatedContext({ window, pageTools: true, history: [], draft: '' });
    expect(empty).toBe(FULL_OVERHEAD_TOKENS);
    expect(estimatedContext({ window, pageTools: true, history: [a(1000)], draft: a(500) })).toBe(FULL_OVERHEAD_TOKENS + 1500);
    expect(estimatedContext({ window, pageTools: false, history: [], draft: '' })).toBe(NARROW_OVERHEAD_TOKENS);
    const small = { tokens: 8192, assumed: false, toolMode: 'native' as const, prompt: 'full' as const };
    expect(estimatedContext({ window: small, pageTools: false, selection: true, history: [], draft: '' })).toBe(SMALL_OVERHEAD_TOKENS);
    expect(estimatedContext({ window, pageTools: true, history: [a(300), a(200)], draft: a(70) })).toBe(FULL_OVERHEAD_TOKENS + 570);
    expect(estimatedContext({ window, pageTools: true, site: true, history: [], draft: '' })).toBe(SITE_OVERHEAD_TOKENS);
  });
});
