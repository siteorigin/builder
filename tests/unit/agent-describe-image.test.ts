/**
 * The assistant describing library pictures (#4267): with an image describer (#4262) it has a picture with no words
 * described, writes its alt text from that and names it on the result for the author to check, offers a decorative
 * verdict rather than applying it, answers a question about a picture from it, and says where the picture goes. With
 * none, or when a description fails, it asks the author or leaves the alt text blank, as before (#3967).
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AiEvent, ChatContext, DescribeImageResult } from '@shared/api';
import type { ProjectState } from '@shared/types';
import { createStarterState } from '@catalogue/starters';
import { Orchestrator, type RunDelegation } from '@agent/orchestrator';
import { asksDecorative, describedAltChecks } from '@agent/alt-text';
import type { AgentModelAdapter, CanonicalItem, CanonicalModelRequest, ModelCapabilities, ModelEvent } from '@agent/types';
import { ProjectSession } from '../../src/main/project/session';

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

const call = (id: string, name: string, args: unknown): ModelEvent => ({
  type: 'done',
  stopReason: 'tool_use',
  text: '',
  toolCalls: [{ id, name, arguments: JSON.stringify(args) }]
});
const finish = (text: string): ModelEvent[] => [
  { type: 'text', delta: text },
  { type: 'done', stopReason: 'end', text, toolCalls: [] }
];
const resultOf = (req: CanonicalModelRequest, callId: string) =>
  JSON.parse(
    req.items.find((i): i is Extract<CanonicalItem, { kind: 'tool_result' }> => i.kind === 'tool_result' && i.callId === callId)!.content
  );
const lastSaid = (req: CanonicalModelRequest) => (req.items.at(-1) as { text?: string }).text ?? '';
const offered = (req: CanonicalModelRequest) => req.tools.map((t) => t.name);

const DESTINATION = "GPT-6 Luna, OpenAI's light model, over the internet";
const KITCHEN = 'A sunlit kitchen with an oak table';
const described = (text: string): DescribeImageResult => ({
  ok: true,
  description: { kind: 'alt', text },
  by: { provider: 'openai', model: 'gpt-6-luna' }
});

/** A photo picked by sight: no altSuggestion, no description, and a name that says nothing of it. */
const photo = {
  id: 'a_hodln13r',
  name: 'IMG_2041',
  file: 'static/assets/img-2041-5e6f7a8b.jpg',
  mime: 'image/jpeg',
  bytes: 1000,
  width: 1536,
  height: 1024,
  hash: 'a_hodln13r',
  kind: 'image' as const,
  createdAt: '2026-01-01T00:00:00Z'
};

const dirs: string[] = [];
afterEach(() => dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })));

async function setup(
  turns: Turn[],
  opts: {
    describer?: string | null;
    describe?: (request: { assetId: string }) => DescribeImageResult | Promise<DescribeImageResult>;
    caps?: Partial<ModelCapabilities>;
  } = {}
) {
  const dir = mkdtempSync(join(tmpdir(), 'so-describe-'));
  dirs.push(dir);
  const session = await ProjectSession.create(dir, createStarterState('business', 'Test', false));
  const added = await session.apply({ operations: [{ type: 'asset.add', asset: photo }] }, { label: 'Import', source: 'user' });
  expect(added.ok).toBe(true);
  const adapter = new FakeAdapter(turns, opts.caps);
  const describeImage = vi.fn(
    async (_session: unknown, request: { assetId: string }, _signal: AbortSignal, _disclosed: string): Promise<DescribeImageResult> =>
      (opts.describe ?? (() => described(KITCHEN)))(request)
  );
  const describer = vi.fn(async (_chat: { provider: string; model: string; localServer?: string | null }) =>
    opts.describer === undefined ? DESTINATION : opts.describer
  );
  const events: AiEvent[] = [];
  let busy = false;
  const orch = new Orchestrator({
    session: () => session,
    adapter: async () => ({ adapter, model: 'fake', provider: 'openai' }),
    emit: (e) => events.push(e),
    compileAll: async () => [],
    inspectLayout: async () => ({ issues: [] }),
    onBusyChange: (b) => (busy = b),
    describer,
    describeImage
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
    const msg = [...events].reverse().find((e) => e.kind === 'message' && e.message?.result)?.message;
    return { runId: r.runId!, result: msg?.result };
  };
  return { session, adapter, orch, run, events, describeImage, describer };
}

type Env = Awaited<ReturnType<typeof setup>>;

const home = (s: ProjectState) => s.pages[s.site.homePageId];
const heroImage = (s: ProjectState) =>
  (home(s).nodes[home(s).rootIds[0]] as { props: Record<string, unknown> }).props.image as
    { assetId: string | null; alt?: string; decorative?: boolean } | undefined;
/** The Home hero's photo set to the picked photo, with the alt text given. */
const setHero = (env: Env, id: string, alt: string): ModelEvent[] => [
  call(id, 'apply_operations', {
    expectedRevision: env.session.revision,
    operations: [
      {
        type: 'instance.setProp',
        owner: { kind: 'page', id: home(env.session.state).id },
        nodeId: home(env.session.state).rootIds[0],
        prop: 'image',
        value: { assetId: photo.id, alt }
      }
    ]
  })
];
const checks = (result: { checks?: Array<{ status: string; text: string }> } | undefined, status: string) =>
  result?.checks?.filter((c) => c.status === status).map((c) => c.text) ?? [];

describe('describing a picture the assistant places (#4267)', () => {
  it('describes a picked photo, writes its alt text from the description and names it on the result', async () => {
    let env!: Env;
    env = await setup([
      () => [call('d1', 'describe_image', { assetId: photo.id, pageId: env.session.state.site.homePageId })],
      (req) => setHero(env, 'e1', resultOf(req, 'd1').alt),
      () => finish(`Set the hero photo, with the alt text “${KITCHEN}” from a description.`)
    ]);
    const { result } = await env.run('Put IMG_2041 in the Home hero');
    const first = env.adapter.requests[0];
    expect(offered(first)).toContain('describe_image');
    // The instructions say a picture is sent, and to which model.
    expect(first.system).toContain(
      `call describe_image for it: a small copy of the picture, without its location or camera details, goes to ${DESTINATION}`
    );
    expect(first.system).toContain('A decorative verdict is only an offer: never mark the picture decorative for it');
    // Where it goes is asked for the chat's own provider, and the run tells it what it disclosed.
    expect(env.describer).toHaveBeenCalledWith({ provider: 'openai', model: 'fake', localServer: null });
    expect(env.describeImage.mock.calls[0][3]).toBe(DESTINATION);
    expect(env.describeImage).toHaveBeenCalledTimes(1);
    expect(env.describeImage.mock.calls[0][0]).toBe(env.session);
    expect(env.describeImage.mock.calls[0][1]).toEqual({ assetId: photo.id, pageId: env.session.state.site.homePageId });
    expect(env.describeImage.mock.calls[0][2]).toBeInstanceOf(AbortSignal);
    expect(resultOf(env.adapter.requests[1], 'd1')).toMatchObject({ ok: true, assetId: photo.id, alt: KITCHEN, describedBy: 'GPT-6 Luna' });
    expect(heroImage(env.session.state)).toMatchObject({ assetId: photo.id, alt: KITCHEN });
    // Nothing was asked, and the run was not sent back for a blank picture.
    expect(env.adapter.requests).toHaveLength(3);
    expect(env.events.some((e) => e.message?.questions?.length)).toBe(false);
    expect(result?.status).toBe('completed');
    expect(checks(result, 'unverified')).toEqual([
      `The alt text of IMG_2041, “${KITCHEN}”, was written from a description by GPT-6 Luna. Check that it says what matters.`
    ]);
    expect(checks(result, 'issue')).toEqual([]);
  });

  it('names no description on the result for a picture placed with other words', async () => {
    let env!: Env;
    env = await setup([
      () => [call('d1', 'describe_image', { assetId: photo.id })],
      () => setHero(env, 'e1', 'Our kitchen showroom'),
      () => finish('Set the hero photo.')
    ]);
    const { result } = await env.run('Put IMG_2041 in the Home hero, described as our kitchen showroom');
    expect(heroImage(env.session.state)?.alt).toBe('Our kitchen showroom');
    expect(checks(result, 'unverified')).toEqual([]);
  });

  it('offers a picture the describer finds decorative, and never marks it so', async () => {
    let env!: Env;
    env = await setup(
      [
        () => [call('d1', 'describe_image', { assetId: photo.id })],
        () => setHero(env, 'e1', ''),
        () => finish('Set the hero photo. It looks purely decorative: you can mark it decorative.'),
        () => finish('Set the hero photo. It looks purely decorative: you can mark it decorative.')
      ],
      { describe: () => ({ ok: true, description: { kind: 'decorative' }, by: { provider: 'openai', model: 'gpt-6-luna' } }) }
    );
    const { result } = await env.run('Put IMG_2041 in the Home hero');
    const answer = resultOf(env.adapter.requests[1], 'd1');
    expect(answer).toMatchObject({ ok: true, assetId: photo.id, decorative: true, describedBy: 'GPT-6 Luna' });
    expect(answer.note).toContain('Do not mark it decorative');
    expect(heroImage(env.session.state)?.decorative).not.toBe(true);
    expect(checks(result, 'unverified')).toContain(
      'GPT-6 Luna found IMG_2041 purely decorative. If it adds nothing the words around it don’t say, mark it decorative where it is placed.'
    );
  });
});

describe('a decorative verdict is never applied by the run (#4267)', () => {
  const decorative = (): DescribeImageResult => ({
    ok: true,
    description: { kind: 'decorative' },
    by: { provider: 'openai', model: 'gpt-6-luna' }
  });
  /** The Home hero's photo, marked decorative. */
  const markHero = (env: Env, id: string): ModelEvent[] => [
    call(id, 'apply_operations', {
      expectedRevision: env.session.revision,
      operations: [
        {
          type: 'instance.setProp',
          owner: { kind: 'page', id: home(env.session.state).id },
          nodeId: home(env.session.state).rootIds[0],
          prop: 'image',
          value: { assetId: photo.id, alt: '', decorative: true }
        }
      ]
    })
  ];

  it('refuses marking a picture decorative on the describer’s word alone', async () => {
    let env!: Env;
    env = await setup(
      [
        () => [call('d1', 'describe_image', { assetId: photo.id })],
        () => markHero(env, 'e1'),
        () => finish('It looks decorative: you can mark it so.'),
        () => finish('It looks decorative: you can mark it so.')
      ],
      { describe: decorative }
    );
    await env.run('Put IMG_2041 in the Home hero');
    const refused = resultOf(env.adapter.requests[2], 'e1');
    expect(refused.ok).toBe(false);
    expect(refused.error.message).toContain('IMG_2041 looks decorative to the image describer, but that is only an offer');
    expect(heroImage(env.session.state)?.decorative).not.toBe(true);
  });

  it('marks it decorative when the author asked for that', async () => {
    let env!: Env;
    env = await setup([() => [call('d1', 'describe_image', { assetId: photo.id })], () => markHero(env, 'e1'), () => finish('Done.')], {
      describe: decorative
    });
    await env.run('Put IMG_2041 in the Home hero as a decorative image');
    expect(resultOf(env.adapter.requests[2], 'e1').ok).toBe(true);
    expect(heroImage(env.session.state)?.decorative).toBe(true);
  });

  it('marks it decorative when the author chose that in answer to the run’s own question', async () => {
    let env!: Env;
    env = await setup(
      [
        () => [call('d1', 'describe_image', { assetId: photo.id })],
        () => {
          setTimeout(() => {
            const q = [...env.events]
              .reverse()
              .find((e) => e.kind === 'message' && e.message?.questions?.length)
              ?.message?.questions?.at(-1);
            env.orch.answer(env.orch.runId!, q!.id!, 'Mark it decorative');
          }, 20);
          return [
            call('q1', 'request_clarification', {
              question: 'IMG_2041 looks decorative. What does it show?',
              choices: ['Mark it decorative', 'Set it later']
            })
          ];
        },
        () => markHero(env, 'e1'),
        () => finish('Done.')
      ],
      { describe: decorative }
    );
    await env.run('Put IMG_2041 in the Home hero');
    expect(resultOf(env.adapter.requests[3], 'e1').ok).toBe(true);
    expect(heroImage(env.session.state)?.decorative).toBe(true);
  });

  it('refuses it when a later answer takes back the request’s decorative', async () => {
    let env!: Env;
    env = await setup(
      [
        () => [call('d1', 'describe_image', { assetId: photo.id })],
        () => {
          setTimeout(() => {
            const q = [...env.events]
              .reverse()
              .find((e) => e.kind === 'message' && e.message?.questions?.length)
              ?.message?.questions?.at(-1);
            env.orch.answer(env.orch.runId!, q!.id!, 'No, don’t make it decorative');
          }, 20);
          return [
            call('q1', 'request_clarification', {
              question: 'IMG_2041 looks decorative. What does it show?',
              choices: ['Mark it decorative', 'Set it later']
            })
          ];
        },
        () => markHero(env, 'e1'),
        () => finish('Done.'),
        () => finish('Done.')
      ],
      { describe: decorative }
    );
    await env.run('Put IMG_2041 in the Home hero as a decorative image');
    expect(resultOf(env.adapter.requests[3], 'e1').ok).toBe(false);
    expect(heroImage(env.session.state)?.decorative).not.toBe(true);
  });

  it('refuses it when the author answers no to a question about marking it decorative', async () => {
    let env!: Env;
    env = await setup(
      [
        () => [call('d1', 'describe_image', { assetId: photo.id })],
        () => {
          setTimeout(() => {
            const q = [...env.events]
              .reverse()
              .find((e) => e.kind === 'message' && e.message?.questions?.length)
              ?.message?.questions?.at(-1);
            env.orch.answer(env.orch.runId!, q!.id!, 'No');
          }, 20);
          return [
            call('q1', 'request_clarification', {
              question: 'IMG_2041 looks decorative. What does it show?',
              choices: ['Mark it decorative', 'Set it later']
            })
          ];
        },
        () => markHero(env, 'e1'),
        () => finish('Done.'),
        () => finish('Done.')
      ],
      { describe: decorative }
    );
    await env.run('Put IMG_2041 in the Home hero as a decorative image');
    expect(resultOf(env.adapter.requests[3], 'e1').ok).toBe(false);
    expect(heroImage(env.session.state)?.decorative).not.toBe(true);
  });
});

describe('when no picture can be described (#4267)', () => {
  it('offers no describer and keeps asking the author, as before', async () => {
    let env!: Env;
    env = await setup(
      [
        () => setHero(env, 'e1', ''),
        () => finish('Set the hero photo.'),
        () => finish('Set the hero photo; its alt text still needs writing.')
      ],
      { describer: null }
    );
    const { result } = await env.run('Put IMG_2041 in the Home hero');
    expect(offered(env.adapter.requests[0])).not.toContain('describe_image');
    expect(env.adapter.requests[0].system).toContain(
      'Alt text of a picture you place: you cannot see it, so the words come from the author or its altSuggestion'
    );
    expect(env.adapter.requests[0].system).not.toContain('describe_image');
    expect(lastSaid(env.adapter.requests[2])).toContain('You cannot see them.');
    expect(lastSaid(env.adapter.requests[2])).not.toContain('describe_image');
    expect(env.describeImage).not.toHaveBeenCalled();
    expect(checks(result, 'issue')).toEqual(['Home: an image has no alt text. Add a few words saying what it shows.']);
  });

  it('falls back to asking or leaving it blank when the description fails', async () => {
    let env!: Env;
    env = await setup(
      [
        () => [call('d1', 'describe_image', { assetId: photo.id })],
        () => setHero(env, 'e1', ''),
        () => finish('Set the hero photo.'),
        () => finish('Set the hero photo; its alt text still needs writing.')
      ],
      {
        describe: () => ({
          ok: false,
          reason: 'unavailable',
          unavailable: 'no-key',
          message: 'Add your OpenAI API key in Settings to describe images.'
        })
      }
    );
    const { result } = await env.run('Put IMG_2041 in the Home hero');
    const answer = resultOf(env.adapter.requests[1], 'd1');
    expect(answer.ok).toBe(false);
    expect(answer.error.message).toContain('Add your OpenAI API key in Settings to describe images.');
    expect(answer.error.message).toContain('Ask the author what the picture shows');
    // Sent back once for the blank photo, told to describe it or ask, and naming the photo by its assetId.
    const nudge = lastSaid(env.adapter.requests[3]);
    expect(nudge).toContain('Pictures this request placed have no alt text');
    expect(nudge).toContain(`assetId ${photo.id}`);
    expect(nudge).toContain('Otherwise call describe_image for it');
    expect(nudge).toContain('ask the author with request_clarification');
    expect(checks(result, 'issue')).toEqual(['Home: an image has no alt text. Add a few words saying what it shows.']);
    expect(checks(result, 'unverified')).toEqual([]);
  });

  it('never offers a live session guest the describer, and never reads where it would send', async () => {
    const env = await setup([() => finish('Done.')]);
    const delegation: RunDelegation = { guestName: 'Sam', grantId: 'g_1', accept: () => null, check: () => null };
    await env.run('Put IMG_2041 in the Home hero', { mode: 'edit', scope: 'page' }, delegation);
    // The guest's request reached the model, which was never offered the tool.
    expect(env.adapter.requests.length).toBeGreaterThan(0);
    for (const req of env.adapter.requests) expect(offered(req)).not.toContain('describe_image');
    expect(env.describer).not.toHaveBeenCalled();
  });
});

describe('a question about a picture, with a describer (#4267)', () => {
  it.each([
    ['a large model', undefined],
    ['a small model', { toolCalling: 'constrained-json' as const }]
  ])('tells %s it can have a picture described, by which model, and answers from it without changing anything', async (_, caps) => {
    let env!: Env;
    env = await setup(
      [
        () => [call('d1', 'describe_image', { assetId: photo.id })],
        () => finish(`A description by GPT-6 Luna says it shows ${KITCHEN.toLowerCase()}.`)
      ],
      { caps }
    );
    const revision = env.session.revision;
    const { result } = await env.run('What does IMG_2041 show?', { mode: 'ask' });
    const system = env.adapter.requests[0].system;
    expect(offered(env.adapter.requests[0])).toContain('describe_image');
    expect(system).toContain(
      `call describe_image: it sends a small copy of that picture, without its location or camera details, to ${DESTINATION}`
    );
    expect(system).toMatch(/Never ask the author to upload, attach or share an image or screenshot/);
    // The account of what the model receives says the same.
    expect(system).toContain(
      caps
        ? `describe_image sends a small copy of a library picture, without location or camera details, to ${DESTINATION} for alt text.`
        : `When describe_image is called, a small copy of that library picture, without its location or camera details, goes with the page's or post's title and language to ${DESTINATION}, in a request of its own`
    );
    expect(resultOf(env.adapter.requests[1], 'd1')).toMatchObject({ ok: true, alt: KITCHEN });
    expect(result).toMatchObject({ status: 'no-changes', changes: [] });
    expect(env.session.revision).toBe(revision);
  });

  it('keeps the plain rule for a question with no describer', async () => {
    const env = await setup([() => finish('I cannot see images. What does it show?')], { describer: null });
    await env.run('What does IMG_2041 show?', { mode: 'ask' });
    const system = env.adapter.requests[0].system;
    expect(offered(env.adapter.requests[0])).not.toContain('describe_image');
    expect(system).toMatch(/say plainly that you cannot see images and ask the author to describe in words what it shows/);
    expect(system).not.toContain('describe_image');
  });
});

describe('describedAltChecks (#4267)', () => {
  const base = () => {
    const s = createStarterState('business', 'Test', false);
    s.assets.assets[photo.id] = photo;
    s.collections = {
      blog: {
        settings: { name: 'Blog' },
        entries: {
          e1: { id: 'e1', title: 'Kiln day', body: [{ type: 'paragraph', text: 'Hello' }] }
        }
      }
    } as unknown as ProjectState['collections'];
    return s;
  };
  const by = new Map([[photo.id, { alts: new Map([[KITCHEN, 'GPT-6 Luna']]), decorative: null }]]);
  const entry = (s: ProjectState) => (s.collections.blog.entries as unknown as Record<string, Record<string, unknown>>).e1;
  const row = (alt: string, model = 'GPT-6 Luna') =>
    `The alt text of IMG_2041, “${alt}”, was written from a description by ${model}. Check that it says what matters.`;

  it('names a featured image alone, and each alt text with the model that wrote it', () => {
    const before = base();
    const after = structuredClone(before);
    Object.assign(entry(after), { featuredImage: photo.id, featuredImageAlt: KITCHEN });
    expect(describedAltChecks(before, after, by).map((r) => r.text)).toEqual([row(KITCHEN)]);
    const two = new Map([
      [
        photo.id,
        {
          alts: new Map([
            [KITCHEN, 'GPT-6 Luna'],
            ['A kiln', 'Qwen 4 2B']
          ]),
          decorative: null
        }
      ]
    ]);
    (entry(after).body as unknown[]).push({ type: 'image', assetId: photo.id, alt: 'A kiln' });
    expect(describedAltChecks(before, after, two).map((r) => r.text)).toEqual([row(KITCHEN), row('A kiln', 'Qwen 4 2B')]);
  });

  it('counts a second placement with the same words, and never a background image', () => {
    const before = base();
    (entry(before).body as unknown[]).push({ type: 'image', assetId: photo.id, alt: KITCHEN });
    const again = structuredClone(before);
    (entry(again).body as unknown[]).push({ type: 'image', assetId: photo.id, alt: KITCHEN });
    expect(describedAltChecks(before, again, by).map((r) => r.text)).toEqual([row(KITCHEN)]);
    const verdict = new Map([[photo.id, { alts: new Map<string, string>(), decorative: 'GPT-6 Luna' }]]);
    const painted = structuredClone(before);
    // Painted behind an element by its style rules: no words of its own to write.
    (entry(painted) as Record<string, unknown>).styles = { base: { backgroundImage: { assetId: photo.id } } };
    expect(describedAltChecks(before, painted, verdict)).toEqual([]);
    // A content field that happens to be called backgroundImage is a picture like any other.
    const shown = structuredClone(before);
    (entry(shown) as Record<string, unknown>).values = { backgroundImage: { assetId: photo.id, alt: KITCHEN } };
    expect(describedAltChecks(before, shown, by).map((r) => r.text)).toEqual([row(KITCHEN)]);
  });

  it('names alt text from a description in a post’s text and its featured image', () => {
    const before = base();
    const after = structuredClone(before);
    (entry(after).body as unknown[]).push({ type: 'image', assetId: photo.id, alt: KITCHEN });
    Object.assign(entry(after), { featuredImage: photo.id, featuredImageAlt: `  ${KITCHEN} ` });
    // The same words in two places are named once.
    expect(describedAltChecks(before, after, by)).toEqual([
      {
        status: 'unverified',
        text: `The alt text of IMG_2041, “${KITCHEN}”, was written from a description by GPT-6 Luna. Check that it says what matters.`
      }
    ]);
  });

  it('names nothing for words that were already there, another picture, or none described', () => {
    const before = base();
    (entry(before).body as unknown[]).push({ type: 'image', assetId: photo.id, alt: KITCHEN });
    expect(describedAltChecks(before, structuredClone(before), by)).toEqual([]);
    const other = structuredClone(before);
    (entry(other).body as unknown[]).push({ type: 'image', assetId: 'a_other', alt: KITCHEN });
    expect(describedAltChecks(before, other, by)).toEqual([]);
    expect(describedAltChecks(before, other, new Map())).toEqual([]);
  });

  it('offers a decorative verdict only for a placement the run made that is not marked decorative', () => {
    const verdict = new Map([[photo.id, { alts: new Map<string, string>(), decorative: 'GPT-6 Luna' }]]);
    const before = base();
    const marked = structuredClone(before);
    (entry(marked).body as unknown[]).push({ type: 'image', assetId: photo.id, alt: '', decorative: true });
    expect(describedAltChecks(before, marked, verdict)).toEqual([]);
    const plainOne = structuredClone(before);
    (entry(plainOne).body as unknown[]).push({ type: 'image', assetId: photo.id, alt: '' });
    expect(describedAltChecks(before, plainOne, verdict).map((r) => r.text)).toEqual([
      'GPT-6 Luna found IMG_2041 purely decorative. If it adds nothing the words around it don’t say, mark it decorative where it is placed.'
    ]);
  });
});

describe('asksDecorative (#4267)', () => {
  it('reads a request or an answer for decorative, never one that says not', () => {
    expect(asksDecorative('Put it in the hero as a decorative image')).toBe(true);
    expect(asksDecorative('Mark it decorative')).toBe(true);
    expect(asksDecorative('Keep this image not decorative')).toBe(false);
    expect(asksDecorative("It shouldn't be marked as decorative")).toBe(false);
    expect(asksDecorative('Don’t make it decorative')).toBe(false);
    expect(asksDecorative('Never mark the logo decorative')).toBe(false);
    expect(asksDecorative('Don’t, under any circumstances, mark it decorative')).toBe(false);
    // It errs towards no: any "not … decorative" refuses, and the run asks the author instead.
    expect(asksDecorative('Don’t mark it decorative yet')).toBe(false);
    expect(asksDecorative('Don’t mark it as a decorative image')).toBe(false);
    expect(asksDecorative('Don’t move the decorative border. Mark the logo decorative.')).toBe(false);
    expect(asksDecorative('Do not mark it as ‘decorative’.')).toBe(false);
    expect(asksDecorative('Do not mark it as "decorative"')).toBe(false);
    expect(asksDecorative('Keep it non-decorative')).toBe(false);
    expect(asksDecorative('Keep it non\u2011decorative')).toBe(false);
    expect(asksDecorative('Decorative? No. Keep the alt text.')).toBe(false);
    expect(asksDecorative('Keep the alt text instead of marking it decorative')).toBe(false);
    expect(asksDecorative('Set it later')).toBe(false);
  });
});
