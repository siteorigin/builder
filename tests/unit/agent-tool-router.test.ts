/**
 * The pre-turn tool router (#5501): asked once before a focused run's first step, its choice from request_tools' menu
 * comes with that step, whatever language the request is in, and whatever else it answers, or a failure, leaves the
 * first step as it would have been. request_tools stays for the rest.
 */
import { describe, expect, it, vi } from 'vitest';
import { GROUP_TOOLS, offeredGroups } from '@agent/tool-groups';
import { estimateRequestTokens, MIN_OUTPUT_TOKENS } from '@agent/budget';
import { askToolRouter, TOOL_ROUTER_TIMEOUT_MS, type ToolRouter, type ToolRouterInput } from '@agent/tool-router';
import type { ChatRecord } from '@agent/learning';
import type { CanonicalModelRequest } from '@agent/types';
import { call, finish, setup, useTempDirs, type SetupOptions, type Turn } from './helpers/agent-harness';

useTempDirs();

/** Builder's own student, as on-device.ts declares it: native tool calls and the compact tool set. */
const STUDENT = { toolSelection: 'compact', toolCalling: 'native', contextWindowTokens: 262_144, prompt: 'minimal' } as const;
const SEO_REQUEST = 'Améliore le référencement de la page d’accueil.';
const SEO = { scope: 'site' } as const;

const names = (r: CanonicalModelRequest) => r.tools.map((t) => t.name);
const menu = (r: CanonicalModelRequest) => offeredGroups(r.tools.find((t) => t.name === 'request_tools'));
/** The request's own message, with the IDs each new project draws at random left out. */
const asked = (r: CanonicalModelRequest) => JSON.stringify(r.items.at(-1)).replace(/\b(?:pg|n)_[a-z0-9]{8}\b/g, 'ID');

async function routed(
  router: ToolRouter | undefined,
  turns: Turn[] = [() => finish('Fait.')],
  opts: SetupOptions = {},
  text = SEO_REQUEST,
  context: Record<string, unknown> = SEO
) {
  const records: ChatRecord[] = [];
  const env = await setup(turns, {
    capabilities: STUDENT,
    ...(router ? { routeToolGroups: router } : {}),
    learning: () => ({ record: (_id, r) => records.push(r) }),
    ...opts
  });
  const out = await env.run(text, context);
  return { ...env, ...out, records, routerRecords: () => records.filter((r) => r.type === 'tool_router') };
}

/** The first request a run without the router sends: what every fallback must send. */
async function baseline(text = SEO_REQUEST, context: Record<string, unknown> = SEO, opts: SetupOptions = {}) {
  const { adapter } = await routed(undefined, [() => finish('Fait.')], opts, text, context);
  return adapter.requests[0];
}

describe('the pre-turn tool router (#5501)', () => {
  it('opens the groups it names with the first step, asked as a router example is, and leaves request_tools for the rest', async () => {
    const before = await baseline();
    expect(names(before)).not.toContain('update_page_seo');
    expect(menu(before)).toContain('seo');
    const inputs: ToolRouterInput[] = [];
    const router = vi.fn<ToolRouter>(async (input) => {
      inputs.push(input);
      return ['seo'];
    });
    const { adapter, routerRecords } = await routed(router, [
      () => [call('more', 'request_tools', { groups: ['checks'] })],
      () => finish('Fait.')
    ]);
    expect(router).toHaveBeenCalledTimes(1);
    const [input] = inputs;
    // The author's words alone, the editor context the first request sends, and the menu with what each group brings.
    expect(input.message).toBe(SEO_REQUEST);
    expect(input.editorContext).toMatchObject({ allowedScope: 'whole site' });
    expect(input.focused).toBe(true);
    expect(input.toolMode).toBe('site');
    expect(input.tools).toEqual(names(before));
    expect(input.groups.map((g) => g.name)).toEqual(menu(before));
    expect(input.groups.find((g) => g.name === 'seo')?.tools).toEqual(expect.arrayContaining(['update_page_seo', 'update_site_seo']));
    expect(input.openGroups).not.toContain('seo');

    const [first, second] = adapter.requests;
    expect(names(first)).toEqual(expect.arrayContaining(['update_page_seo', 'update_site_seo', 'request_tools']));
    // Opened, it is no longer on the menu; the rest still are, and request_tools opens one of them mid-run.
    expect(menu(first)).not.toContain('seo');
    expect(menu(first)).toContain('checks');
    expect(names(first)).not.toContain('validate_project');
    expect(names(second)).toEqual(expect.arrayContaining(['update_page_seo', 'validate_project']));
    expect(routerRecords()).toEqual([
      expect.objectContaining({
        type: 'tool_router',
        source: 'pre_turn_router',
        outcome: 'ok',
        eligible: menu(before),
        chosen: ['seo'],
        opened: ['seo'],
        ignored: []
      })
    ]);
  });

  it('names the groups already open sorted, as a router example records them', async () => {
    const inputs: ToolRouterInput[] = [];
    await routed(
      async (input) => {
        inputs.push(input);
        return [];
      },
      undefined,
      {},
      'Go to the About page, then give me a download of the site as a ZIP.'
    );
    const open = inputs[0].openGroups;
    expect(open).toEqual(expect.arrayContaining(['download', 'open_page']));
    expect(open).toEqual([...open].sort());
  });

  it.each([
    ['rejects', (() => Promise.reject(new Error('router offline'))) as ToolRouter, 'error'],
    [
      'throws as it is called',
      (() => {
        throw new Error('no weights');
      }) as ToolRouter,
      'error'
    ],
    ['answers no list', (async () => 42 as unknown as string[]) as ToolRouter, 'invalid'],
    ['names only groups it was not offered', (async () => ['bogus', 'ask_author', 42]) as ToolRouter, 'invalid'],
    ['names none', (async () => []) as ToolRouter, 'ok']
  ])('sends the first step as it would have gone when the router %s', async (_, router, outcome) => {
    const before = await baseline();
    const { adapter, routerRecords, result } = await routed(router);
    expect(result?.status).not.toBe('failed');
    expect(names(adapter.requests[0])).toEqual(names(before));
    expect(JSON.stringify(adapter.requests[0].tools)).toBe(JSON.stringify(before.tools));
    expect(asked(adapter.requests[0])).toBe(asked(before));
    expect(routerRecords()).toEqual([expect.objectContaining({ outcome, opened: [] })]);
  });

  it('records what a failing router said', async () => {
    const { routerRecords } = await routed(() => Promise.reject(new Error('router offline')));
    expect(routerRecords()).toEqual([expect.objectContaining({ outcome: 'error', error: 'router offline', opened: [] })]);
  });

  it('keeps what it chose from the menu and ignores the rest of a mixed answer', async () => {
    const { adapter, routerRecords } = await routed(async () => ['seo', 'seo', 'bogus', 'ask_author']);
    expect(names(adapter.requests[0])).toContain('update_page_seo');
    expect(routerRecords()).toEqual([
      expect.objectContaining({
        outcome: 'invalid',
        chosen: ['seo'],
        opened: ['seo'],
        ignored: [
          { group: 'bogus', reason: 'unknown' },
          // A group the app has, which an edit is never offered.
          { group: 'ask_author', reason: 'not_offered' }
        ]
      })
    ]);
  });

  it('sends the first step without the router once it has taken too long', async () => {
    const before = await baseline();
    let aborted = false;
    const router: ToolRouter = (_input, signal) =>
      new Promise(() => {
        signal.addEventListener('abort', () => (aborted = true));
      });
    const { adapter, routerRecords } = await routed(router);
    expect(aborted).toBe(true);
    expect(JSON.stringify(adapter.requests[0].tools)).toBe(JSON.stringify(before.tools));
    expect(routerRecords()).toEqual([expect.objectContaining({ outcome: 'timeout', opened: [] })]);
    // After the router's whole allowance, and not long after it.
    expect(routerRecords()[0].ms).toBeGreaterThanOrEqual(TOOL_ROUTER_TIMEOUT_MS - 50);
    expect(routerRecords()[0].ms).toBeLessThan(TOOL_ROUTER_TIMEOUT_MS + 1000);
  });

  it('sends nothing once the run is stopped while the router reads it, whatever it answers later', async () => {
    let answer!: (groups: string[]) => void;
    let asked!: () => void;
    const reading = new Promise<void>((resolve) => (asked = resolve));
    const router: ToolRouter = () => {
      asked();
      return new Promise((resolve) => (answer = resolve));
    };
    const env = await setup([() => finish('Fait.')], { capabilities: STUDENT, routeToolGroups: router });
    const before = structuredClone(env.session.state);
    const sent = await env.orch.send(SEO_REQUEST, {
      pageId: env.session.state.site.homePageId,
      pageTitle: 'Home',
      selection: null,
      selectionLabel: null,
      viewport: 1280,
      ...SEO
    });
    await reading;
    expect((await env.orch.stopRun(sent.runId!)).stopped).toBe(true);
    answer(['seo']);
    await env.idle();
    expect(env.adapter.requests).toHaveLength(0);
    expect(env.session.state).toEqual(before);
    // The project is not left held: the next edit runs.
    const next = await env.run('Rends le titre plus court.', SEO);
    expect(next.result?.status).toBe('no-changes');
    expect(env.adapter.requests).toHaveLength(1);
  });

  it('keeps out of a question the groups only an edit is offered', async () => {
    const question = 'Que voit-on sur la page d’accueil ?';
    const before = await baseline(question, { mode: 'ask' });
    const [author] = GROUP_TOOLS.ask_author;
    expect(menu(before)).toContain('ask_author');
    expect(menu(before)).not.toContain('page_manage');
    expect(names(before)).not.toContain(author);
    const { adapter, routerRecords } = await routed(async () => ['page_manage', 'ask_author'], [() => finish('Voilà.')], {}, question, {
      mode: 'ask'
    });
    expect(names(adapter.requests[0])).toContain(author);
    expect(names(adapter.requests[0])).not.toContain('manage_pages');
    expect(routerRecords()).toEqual([
      expect.objectContaining({
        outcome: 'invalid',
        chosen: ['ask_author'],
        opened: ['ask_author'],
        ignored: [{ group: 'page_manage', reason: 'not_offered' }]
      })
    ]);
  });

  it('asks nothing of a run that is not focused, of a constrained-JSON model, or of a teacher', async () => {
    const router = vi.fn<ToolRouter>(async () => ['seo']);
    // A larger model's run has the domains from its first step.
    await routed(router, undefined, { capabilities: { toolCalling: 'native', contextWindowTokens: 400_000 } });
    // A general local model's grammar-constrained run is chosen as ever (#5501's boundaries).
    await routed(router, undefined, { capabilities: { ...STUDENT, toolCalling: 'constrained-json' } });
    // A teacher's recordings teach the choice through request_tools (#5498).
    await routed(router, undefined, {
      learning: () => ({ record: () => undefined, teacher: 'local-2b' })
    });
    expect(router).not.toHaveBeenCalled();
  });

  it('opens nothing when the first request with what it chose would not fit a known window', async () => {
    const size = (r: CanonicalModelRequest) => estimateRequestTokens(r.system, r.tools, r.items);
    const every: ToolRouter = async (input) => input.groups.map((g) => g.name);
    const wide = await routed(every);
    const base = size(await baseline());
    const full = size(wide.adapter.requests[0]);
    expect(full - base).toBeGreaterThan(2000);
    // Room for the first request as it is, and not for it with every group on the menu.
    const capabilities = {
      ...STUDENT,
      contextWindowKnown: true,
      contextWindowTokens: base + MIN_OUTPUT_TOKENS + Math.floor((full - base) / 2)
    };
    const before = await baseline(SEO_REQUEST, SEO, { capabilities });
    const router = vi.fn(every);
    const { adapter, routerRecords, result } = await routed(router, undefined, { capabilities });
    expect(router).toHaveBeenCalledTimes(1);
    expect(result?.status).not.toBe('failed');
    expect(adapter.requests).toHaveLength(1);
    expect(JSON.stringify(adapter.requests[0].tools)).toBe(JSON.stringify(before.tools));
    expect(asked(adapter.requests[0])).toBe(asked(before));
    expect(routerRecords()).toEqual([
      expect.objectContaining({ outcome: 'ok' }),
      expect.objectContaining({ discarded: 'context limit', groups: expect.arrayContaining(['seo']) })
    ]);
  });

  it('closes what it opened, and the step goes as it would have, when the provider finds that first request too long', async () => {
    const before = await baseline();
    const { adapter, routerRecords, result } = await routed(
      async () => ['seo'],
      [
        (req) =>
          names(req).includes('update_page_seo')
            ? [{ type: 'error', code: 'invalid_request', message: 'This request exceeds the maximum context length.' }]
            : finish('Fait.'),
        () => finish('Fait.')
      ]
    );
    expect(result?.status).not.toBe('failed');
    expect(adapter.requests).toHaveLength(2);
    expect(names(adapter.requests[0])).toContain('update_page_seo');
    expect(JSON.stringify(adapter.requests[1].tools)).toBe(JSON.stringify(before.tools));
    expect(asked(adapter.requests[1])).toBe(asked(before));
    expect(routerRecords()).toEqual([
      expect.objectContaining({ outcome: 'ok', opened: ['seo'] }),
      expect.objectContaining({ type: 'tool_router', source: 'pre_turn_router', discarded: 'context limit', groups: ['seo'] })
    ]);
  });
});

describe('askToolRouter', () => {
  const input: ToolRouterInput = {
    message: 'x',
    editorContext: null,
    toolMode: 'site',
    focused: true,
    openGroups: [],
    tools: [],
    groups: [
      { name: 'seo', tools: ['update_site_seo'] },
      { name: 'brand', tools: ['update_site_brand'] }
    ]
  };

  it('times out a router that never answers, and aborts its signal', async () => {
    let signalled: AbortSignal | undefined;
    const d = await askToolRouter(
      (_i, signal) => {
        signalled = signal;
        return new Promise(() => undefined);
      },
      input,
      new AbortController().signal,
      20
    );
    expect(d).toMatchObject({ outcome: 'timeout', chosen: [] });
    expect(signalled?.aborted).toBe(true);
  });

  it('is cancelled by the run’s own stop, and ignores an answer that comes after', async () => {
    const stop = new AbortController();
    let answer: ((g: string[]) => void) | undefined;
    let signalled: AbortSignal | undefined;
    const pending = askToolRouter(
      (_i, signal) => {
        signalled = signal;
        return new Promise((resolve) => (answer = resolve));
      },
      input,
      stop.signal,
      10_000
    );
    // Let the router be called, then stop, and only answer once the stop has settled.
    await Promise.resolve();
    stop.abort();
    expect(await pending).toBe('cancelled');
    expect(signalled?.aborted).toBe(true);
    answer?.(['seo']);
    const late = vi.fn(async () => ['seo']);
    expect(await askToolRouter(late, input, stop.signal)).toBe('cancelled');
    expect(late).not.toHaveBeenCalled();
  });

  it('names an answer that is no list, or holds what cannot be written out, and a failure that is no Error, without failing', async () => {
    const never = new AbortController().signal;
    expect(await askToolRouter(async () => 42 as never, input, never)).toMatchObject({ outcome: 'invalid', chosen: [], ignored: [] });
    const loop: Record<string, unknown> = {};
    loop.self = loop;
    expect(await askToolRouter(async () => [10n, loop, 'seo'], input, never)).toMatchObject({
      outcome: 'invalid',
      chosen: ['seo'],
      ignored: [
        { group: '(bigint)', reason: 'unknown' },
        { group: '(object)', reason: 'unknown' }
      ]
    });
    expect(await askToolRouter(() => Promise.reject(Object.create(null)), input, never)).toMatchObject({
      outcome: 'error',
      error: 'The router failed.'
    });
    expect(await askToolRouter(() => Promise.reject('weights missing'), input, never)).toMatchObject({
      outcome: 'error',
      error: 'weights missing'
    });
    const hostile = new Error('x');
    Object.defineProperty(hostile, 'message', {
      get() {
        throw new Error('no');
      }
    });
    expect(await askToolRouter(() => Promise.reject(hostile), input, never)).toMatchObject({
      outcome: 'error',
      error: 'The router failed.'
    });
    expect(await askToolRouter(async () => [...Array(1000).fill('brand'), 'seo'], input, never)).toMatchObject({
      outcome: 'invalid',
      chosen: ['brand']
    });
    expect(await askToolRouter(async () => [...Array(999).fill('brand'), 'seo'], input, never)).toMatchObject({
      outcome: 'ok',
      chosen: ['brand', 'seo']
    });
  });

  it('reads an answer by index, never through an iterator a router could make throw', async () => {
    const tricky = ['seo'];
    tricky[Symbol.iterator] = () => {
      throw new Error('no');
    };
    expect(await askToolRouter(async () => tricky, input, new AbortController().signal)).toMatchObject({ outcome: 'ok', chosen: ['seo'] });
    const unreadable = ['seo', 'brand'];
    Object.defineProperty(unreadable, 1, {
      get() {
        throw new Error('no');
      }
    });
    expect(await askToolRouter(async () => unreadable, input, new AbortController().signal)).toMatchObject({
      outcome: 'invalid',
      chosen: []
    });
  });

  it('counts a synchronous answer that held the timer back as late', async () => {
    let signalled: AbortSignal | undefined;
    const d = await askToolRouter(
      (_i, signal) => {
        signalled = signal;
        const until = Date.now() + 40;
        while (Date.now() < until);
        return ['seo'];
      },
      input,
      new AbortController().signal,
      10
    );
    expect(d).toMatchObject({ outcome: 'timeout', chosen: [] });
    expect(signalled?.aborted).toBe(true);
  });

  it('chooses from the menu as it was when asked, whatever the router does to its input', async () => {
    const d = await askToolRouter(
      async (i) => {
        i.groups.push({ name: 'ask_author', tools: [] });
        return ['ask_author', 'seo'];
      },
      structuredClone(input),
      new AbortController().signal
    );
    expect(d).toMatchObject({ outcome: 'invalid', chosen: ['seo'], ignored: [{ group: 'ask_author', reason: 'not_offered' }] });
  });

  it('keeps each offered group once, in the order named, and names what it ignored', async () => {
    const d = await askToolRouter(async () => ['brand', 'seo', 'brand', 'nope', null], input, new AbortController().signal);
    expect(d).toMatchObject({
      outcome: 'invalid',
      chosen: ['brand', 'seo'],
      ignored: [
        { group: 'nope', reason: 'unknown' },
        { group: '(null)', reason: 'unknown' }
      ]
    });
  });
});
