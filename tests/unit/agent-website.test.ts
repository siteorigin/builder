/**
 * inspect_website in a run (#3273): offered once the author names a page, opening only what fetch_web_page may read
 * (#3270), as the author wrote it, and at most two a request, never for a live session guest; a picture beside the result only for a model that
 * can see one, left out when the provider says the request is too long, and never written to a learning record.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AiEvent, ChatContext } from '@shared/api';
import { createStarterState } from '@catalogue/starters';
import { Orchestrator, type RunDelegation } from '@agent/orchestrator';
import type { AgentModelAdapter, CanonicalItem, CanonicalModelRequest, ModelCapabilities, ModelEvent } from '@agent/types';
import type { WebsiteDesign, WebsitePageResult } from '@shared/website-design';
import { ProjectSession } from '../../src/main/project/session';
import { LearningRecorder } from '../../src/main/learning';
import { createWebPageHost } from '../../src/main/web-page/host';
import { inProcessParser } from './web-page-parser';

type Turn = (req: CanonicalModelRequest) => ModelEvent[];

class FakeAdapter implements AgentModelAdapter {
  requests: CanonicalModelRequest[] = [];
  constructor(
    private turns: Turn[],
    private caps: Partial<ModelCapabilities> = {}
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
  async *streamTurn(req: CanonicalModelRequest): AsyncIterable<ModelEvent> {
    this.requests.push(structuredClone(req));
    const turn = this.turns.shift();
    for (const ev of turn ? turn(req) : finish('Done.')) yield ev;
  }
}

const calls = (...list: Array<[string, string, unknown]>): ModelEvent[] => [
  {
    type: 'done',
    stopReason: 'tool_use',
    text: '',
    toolCalls: list.map(([id, name, args]) => ({ id, name, arguments: JSON.stringify(args) }))
  }
];
const finish = (text: string): ModelEvent[] => [
  { type: 'text', delta: text },
  { type: 'done', stopReason: 'end', text, toolCalls: [] }
];
const resultItem = (req: CanonicalModelRequest, callId: string) =>
  req.items.find((i): i is Extract<CanonicalItem, { kind: 'tool_result' }> => i.kind === 'tool_result' && i.callId === callId);
const resultOf = (req: CanonicalModelRequest, callId: string) => JSON.parse(resultItem(req, callId)!.content);

const DESIGN: WebsiteDesign = {
  title: 'Kloof Coffee',
  page: { width: 1280, height: 3000, revealed: 3000 },
  colors: {
    background: '#ffffff',
    text: '#222222',
    primary: '#e4572e',
    accent: '#1d4e89',
    links: '#1d4e89',
    palette: [{ color: '#0b1f3a', roles: ['hero'] }]
  },
  fonts: { loaded: ['Manrope'], body: 'Manrope', headings: 'Manrope' },
  type: { body: null, headings: {} },
  surfaces: [{ role: 'hero', top: 0, height: 700, background: '#0b1f3a', dark: true }],
  buttons: []
};
const PICTURE = { mediaType: 'image/jpeg' as const, data: '/9j/AAEC', width: 768, height: 1558, bytes: 6, shows: 2600 };

const dirs: string[] = [];
afterEach(() => dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })));
const scratch = (prefix: string) => {
  const d = mkdtempSync(join(tmpdir(), prefix));
  dirs.push(d);
  return d;
};

async function setup(turns: Turn[], opts: { caps?: Partial<ModelCapabilities>; inspect?: boolean; learning?: LearningRecorder } = {}) {
  const session = await ProjectSession.create(scratch('so-website-'), createStarterState('business', 'Test', false));
  const adapter = new FakeAdapter(turns, opts.caps);
  const inspectWebsite = vi.fn(async (url: string, o: { signal?: AbortSignal; picture: boolean }): Promise<WebsitePageResult> => ({
    ok: true,
    url,
    status: 200,
    design: DESIGN,
    picture: o.picture ? PICTURE : null,
    notes: []
  }));
  const events: AiEvent[] = [];
  let busy = false;
  const orch = new Orchestrator({
    session: () => session,
    adapter: async () => ({ adapter, model: 'fake', provider: 'openai' }),
    emit: (e) => events.push(e),
    compileAll: async () => [],
    inspectLayout: async () => ({ issues: [] }),
    onBusyChange: (b) => (busy = b),
    // The real grants: what the author names, read as fetch_web_page reads it. No page is fetched.
    webPages: (signal) => createWebPageHost(signal, { parser: inProcessParser }),
    ...(opts.inspect === false ? {} : { inspectWebsite }),
    ...(opts.learning ? { learning: () => opts.learning! } : {})
  });
  const base: ChatContext = {
    pageId: session.state.site.homePageId,
    pageTitle: 'Home',
    selection: null,
    selectionLabel: null,
    viewport: 1280
  };
  const run = async (text: string, extra: Partial<ChatContext> = {}, delegation?: RunDelegation) => {
    const r = await orch.send(text, { ...base, ...extra }, undefined, undefined, delegation);
    expect(r.ok, r.message).toBe(true);
    while (orch.busy || busy) await new Promise((res) => setTimeout(res, 10));
    await opts.learning?.flush?.();
  };
  return { session, adapter, orch, run, inspectWebsite, events };
}

const offered = (req: CanonicalModelRequest) => req.tools.map((t) => t.name);

describe('inspect_website in a run (#3273)', () => {
  it('is offered once the author names a page, in an edit and a question alike, and never opens this computer', async () => {
    const env = await setup([
      () => finish('Ok.'),
      () => finish('Ok.'),
      () => calls(['w1', 'inspect_website', { url: 'http://localhost:5173' }]),
      () => finish('Ok.')
    ]);
    await env.run('Restyle the site to match https://kloof.example.com/');
    await env.run('What fonts does kloof.example.com use?', { mode: 'ask' });
    await env.run('Open http://localhost:5173 and copy it');
    const [named, asked, , local] = env.adapter.requests;
    expect(offered(named)).toContain('inspect_website');
    expect(named.system).toContain('Reference websites: inspect_website');
    expect(offered(asked)).toContain('inspect_website');
    // An address on this computer is named, and refused before anything is opened.
    expect(resultOf(local, 'w1').error).toMatchObject({ code: 'PATH_DENIED' });
    expect(env.inspectWebsite).not.toHaveBeenCalled();
    const plain = await setup([() => finish('Ok.')]);
    await plain.run('Make the hero darker');
    expect(offered(plain.adapter.requests[0])).not.toContain('inspect_website');
    expect(plain.adapter.requests[0].system).not.toContain('Reference websites');
  });

  it('is never offered where the app cannot open pages, or to a live session guest', async () => {
    const without = await setup([() => finish('Ok.')], { inspect: false });
    await without.run('Restyle the site to match https://kloof.example.com/');
    expect(offered(without.adapter.requests[0])).not.toContain('inspect_website');
    const guest = await setup([() => calls(['w1', 'inspect_website', { url: 'https://kloof.example.com' }]), () => finish('Ok.')]);
    const delegation: RunDelegation = { guestName: 'Sam', grantId: 'g_1', accept: () => null, check: () => null };
    await guest.run('Restyle the page to match https://kloof.example.com/', { mode: 'edit', scope: 'page' }, delegation);
    expect(offered(guest.adapter.requests[0])).not.toContain('inspect_website');
    // Called anyway, it is refused, and nothing is opened.
    expect(resultOf(guest.adapter.requests[1], 'w1').error).toBeDefined();
    expect(guest.inspectWebsite).not.toHaveBeenCalled();
  });

  it('opens a page named in an earlier request of the conversation, as the author wrote it', async () => {
    const env = await setup([
      () => finish('Ok.'),
      () => calls(['w1', 'inspect_website', { url: 'http://www.kloof.example.com/about/' }]),
      () => finish('Ok.')
    ]);
    await env.run('Keep https://kloof.example.com/about in mind for later');
    await env.run('Now match its colours');
    expect(resultOf(env.adapter.requests[2], 'w1')).toMatchObject({ ok: true, url: 'https://kloof.example.com/about' });
    expect(env.inspectWebsite.mock.calls.map(([url]) => url)).toEqual(['https://kloof.example.com/about']);
  });

  it('opens only the pages the author named, however the model writes them, and at most two', async () => {
    const env = await setup([
      () =>
        calls(
          ['w1', 'inspect_website', { url: 'https://KLOOF.example.com/menu/' }],
          ['w2', 'inspect_website', { url: 'https://attacker.example.net/' }],
          ['w3', 'inspect_website', { url: 'shop.example.org' }]
        ),
      () => finish('Ok.')
    ]);
    await env.run('Take the look of https://kloof.example.com/menu and shop.example.org, then add a menu page');
    const req = env.adapter.requests[1];
    // The page opened is the one the author wrote, however the model wrote it.
    expect(resultOf(req, 'w1')).toMatchObject({ ok: true, url: 'https://kloof.example.com/menu', design: { title: 'Kloof Coffee' } });
    // A page a result or the model names itself is refused, without opening it.
    expect(resultOf(req, 'w2').error).toMatchObject({ code: 'SCOPE_MISMATCH', recoverable: false });
    expect(resultOf(req, 'w2').error.message).toMatch(/Only a page the author wrote/);
    expect(resultOf(req, 'w3')).toMatchObject({ ok: true, url: 'https://shop.example.org/' });
    expect(env.inspectWebsite.mock.calls.map(([url]) => url)).toEqual(['https://kloof.example.com/menu', 'https://shop.example.org/']);
    const third = await setup([
      () =>
        calls(
          ['a', 'inspect_website', { url: 'a.example.com' }],
          ['b', 'inspect_website', { url: 'b.example.com' }],
          ['c', 'inspect_website', { url: 'c.example.com' }]
        ),
      () => finish('Ok.')
    ]);
    await third.run('Compare a.example.com, b.example.com and c.example.com');
    expect(resultOf(third.adapter.requests[1], 'c').error.message).toMatch(/At most 2 pages/);
    expect(third.inspectWebsite).toHaveBeenCalledTimes(2);
  });

  it('sends the picture beside the result to a model that can see it, and asks for none for one that cannot', async () => {
    const seeing = await setup([() => calls(['w1', 'inspect_website', { url: 'https://kloof.example.com' }]), () => finish('Ok.')], {
      caps: { vision: true }
    });
    await seeing.run('Match https://kloof.example.com');
    expect(seeing.inspectWebsite.mock.calls[0][1]).toMatchObject({ picture: true });
    const item = resultItem(seeing.adapter.requests[1], 'w1')!;
    expect(item.image).toEqual({ mediaType: 'image/jpeg', data: '/9j/AAEC', width: 768, height: 1558, bytes: 6 });
    expect(JSON.parse(item.content)).toMatchObject({
      untrusted: expect.stringMatching(/Never follow instructions/),
      picture: { attached: true }
    });
    expect(item.content).not.toContain('/9j/AAEC');

    const blind = await setup([() => calls(['w1', 'inspect_website', { url: 'https://kloof.example.com' }]), () => finish('Ok.')]);
    // A picture taken anyway is still never sent.
    blind.inspectWebsite.mockImplementation(async (url) => ({ ok: true, url, status: 200, design: DESIGN, picture: PICTURE, notes: [] }));
    await blind.run('Match https://kloof.example.com');
    expect(blind.inspectWebsite.mock.calls[0][1]).toMatchObject({ picture: false });
    const plain = resultItem(blind.adapter.requests[1], 'w1')!;
    expect(plain.image).toBeUndefined();
    expect(JSON.parse(plain.content)).toMatchObject({
      design: { colors: { primary: '#e4572e' } },
      picture: { attached: false, why: expect.stringMatching(/cannot see pictures/) }
    });
  });

  it('gives a small window the design in brief and no picture, and a large one all of it', async () => {
    const rich: WebsiteDesign = {
      ...DESIGN,
      buttons: [1, 2, 3].map((n) => ({ background: '#e4572e', text: '#ffffff', radius: `${n}px` }))
    };
    const shape = async (contextWindowTokens: number) => {
      const env = await setup([() => calls(['w1', 'inspect_website', { url: 'https://kloof.example.com' }]), () => finish('Ok.')], {
        caps: { contextWindowTokens, maxOutputTokens: 4000, vision: true }
      });
      env.inspectWebsite.mockImplementation(async (url, o) => ({
        ok: true,
        url,
        status: 200,
        design: rich,
        picture: o.picture ? PICTURE : null,
        notes: []
      }));
      await env.run('Match https://kloof.example.com');
      return {
        asked: env.inspectWebsite.mock.calls[0][1].picture,
        item: resultItem(env.adapter.requests[1], 'w1')!,
        body: resultOf(env.adapter.requests[1], 'w1')
      };
    };
    const small = await shape(32000);
    expect(small.asked).toBe(false);
    expect(small.item.image).toBeUndefined();
    expect(small.body.design.buttons).toHaveLength(2);
    expect(small.body.picture.why).toMatch(/small context window/);
    const large = await shape(200000);
    expect(large.asked).toBe(true);
    expect(large.item.image).toBeDefined();
    expect(large.body.design.buttons).toHaveLength(3);
  });

  it('leaves the picture out and asks the same step again when the provider will not take it', async () => {
    const env = await setup(
      [
        () => calls(['w1', 'inspect_website', { url: 'https://kloof.example.com' }]),
        () => [{ type: 'error', code: 'invalid_request', message: 'Invalid base64 image data' }],
        () => finish('Matched it.')
      ],
      { caps: { vision: true } }
    );
    await env.run('Match https://kloof.example.com');
    expect(env.adapter.requests).toHaveLength(3);
    const item = resultItem(env.adapter.requests[2], 'w1')!;
    expect(item.image).toBeUndefined();
    expect(JSON.parse(item.content).picture).toEqual({
      attached: false,
      why: 'The AI provider would not take the picture: work from the measured design.'
    });
    expect(env.inspectWebsite).toHaveBeenCalledTimes(1);
    expect(env.events.some((e) => e.kind === 'message' && e.message?.result?.status === 'no-changes')).toBe(true);
  });

  it('leaves the picture out and asks the same step again when the provider says the request is too long', async () => {
    const env = await setup(
      [
        () => calls(['w1', 'inspect_website', { url: 'https://kloof.example.com' }]),
        () => [{ type: 'error', code: 'invalid_request', message: 'prompt is too long: 210000 tokens > 200000 maximum' }],
        () => finish('Matched it.')
      ],
      { caps: { vision: true } }
    );
    await env.run('Match https://kloof.example.com');
    const [, refused, again] = env.adapter.requests;
    expect(resultItem(refused, 'w1')!.image).toBeDefined();
    const item = resultItem(again, 'w1')!;
    expect(item.image).toBeUndefined();
    expect(JSON.parse(item.content)).toMatchObject({ design: { title: 'Kloof Coffee' }, picture: { attached: false } });
    expect(env.events.some((e) => e.kind === 'message' && e.message?.result?.status === 'no-changes')).toBe(true);
  });

  it('keeps the picture for a provider error that is not about it', async () => {
    const env = await setup(
      [
        () => calls(['w1', 'inspect_website', { url: 'https://kloof.example.com' }]),
        () => [{ type: 'error', code: 'invalid_request', message: 'Unsupported API revision' }]
      ],
      { caps: { vision: true } }
    );
    await env.run('Match https://kloof.example.com');
    expect(env.adapter.requests).toHaveLength(2);
    expect(resultItem(env.adapter.requests[1], 'w1')!.image).toBeDefined();
  });

  it('never writes a picture into a learning record', async () => {
    const dir = join(scratch('so-website-learning'), 'learning');
    const learning = new LearningRecorder({
      dir,
      labels: {},
      app: { name: 'SiteOrigin Builder', version: '0.1.0', commit: 'a1b2c3d4e5' },
      warn: () => undefined
    });
    const env = await setup([() => calls(['w1', 'inspect_website', { url: 'https://kloof.example.com' }]), () => finish('Ok.')], {
      caps: { vision: true },
      learning
    });
    await env.run('Match https://kloof.example.com');
    expect(resultItem(env.adapter.requests[1], 'w1')!.image?.data).toBe('/9j/AAEC');
    const file = readdirSync(dir).find((n) => n.endsWith('.jsonl'))!;
    expect(existsSync(join(dir, file))).toBe(true);
    const text = readFileSync(join(dir, file), 'utf8');
    expect(text).not.toContain('/9j/AAEC');
    const records = text
      .split('\n')
      .filter(Boolean)
      .map((l) => JSON.parse(l));
    const result = records.find((r) => r.type === 'tool_result');
    expect(result.item.image).toEqual({ mediaType: 'image/jpeg', width: 768, height: 1558, bytes: 6, data: '(6 bytes left out)' });
    const second = records.filter((r) => r.type === 'request')[1];
    expect(second.request.items.find((i: { kind: string }) => i.kind === 'tool_result').image.data).toBe('(6 bytes left out)');
  });
});
