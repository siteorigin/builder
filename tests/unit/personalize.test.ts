/**
 * Personalize with AI (#4996): the home page's lead section a draft is offered for, how a reply is checked, the one
 * edit that writes it (one History entry, one Undo), and main's request, which asks the model bundled with the app and
 * nothing else: not while it is warming up or missing, and never one answered by a model that stopped meanwhile.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createStarterState } from '@catalogue/starters';
import { isUntouchedStarterSite } from '@catalogue/starter-mark';
import {
  openingStillStarter,
  personalizeOps,
  personalizeTarget,
  readPersonalizeDraft,
  readPersonalizeRecord,
  sameTarget,
  type BundledModelState
} from '@shared/personalize';
import { draftPersonalization, personalizePrompt } from '@agent/personalize';
import type { AgentModelAdapter, CanonicalModelRequest, ModelCapabilities, ModelEvent } from '@agent/types';
import { createBundledModel, type BundledModelRuntime } from '../../src/main/bundled-model';
import { createPersonalizer } from '../../src/main/personalize';
import { ProjectSession } from '../../src/main/project/session';
import type { InstanceNode } from '@shared/types';

const NAME = 'Kestrel Coffee Roasters';
const DRAFT = {
  eyebrow: 'Small-batch coffee roasters',
  heading: 'Fresh coffee, roasted every week in Leeds',
  lead: 'We roast single-origin beans for home brewers and local cafés, and deliver them within days of roasting.',
  primaryLabel: 'Get in touch'
};

class FakeAdapter implements AgentModelAdapter {
  requests: CanonicalModelRequest[] = [];
  constructor(private replies: Array<ModelEvent[] | ((signal: AbortSignal) => Promise<ModelEvent[]>)>) {}
  capabilities() {
    return {
      toolCalling: 'native',
      streaming: true,
      strictSchemas: false,
      parallelToolCalls: false,
      contextWindowTokens: 32000,
      maxOutputTokens: 4096
    } as ModelCapabilities;
  }
  async *streamTurn(req: CanonicalModelRequest, signal: AbortSignal): AsyncIterable<ModelEvent> {
    this.requests.push(structuredClone(req));
    const next = this.replies.shift() ?? said('{}');
    for (const ev of typeof next === 'function' ? await next(signal) : next) yield ev;
  }
}
const said = (text: string): ModelEvent[] => [{ type: 'done', stopReason: 'end', text, toolCalls: [] }];

/** A runtime the test drives, standing in for the process #128 starts. */
function fakeRuntime(adapter: AgentModelAdapter, state: BundledModelState = 'ready') {
  const listeners = new Set<() => void>();
  const runtime: BundledModelRuntime & { set(s: BundledModelState): void } = {
    state: () => state,
    model: () => 'siteorigin-local',
    open: () => (state === 'ready' ? { adapter, model: 'siteorigin-local' } : null),
    onChange(cb) {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    set(s) {
      state = s;
      for (const cb of listeners) cb();
    }
  };
  return runtime;
}

const business = () => createStarterState('business', NAME, false);
const targetOf = (kit: string, eyebrow = true) => personalizeTarget(createStarterState(kit as 'business', NAME, false), { eyebrow });

describe('the lead section a draft is offered for', () => {
  it('is the hero that opens each site kit’s home page, with its button’s destination in words', () => {
    for (const kit of ['business', 'studio', 'journal']) {
      const s = createStarterState(kit as 'business', NAME, false);
      const home = s.pages[s.site.homePageId];
      const t = personalizeTarget(s, { eyebrow: true })!;
      expect(t.pageId, kit).toBe(home.id);
      expect(t.nodeId, kit).toBe(home.rootIds[0]);
      expect(t.current.heading, kit).toBeTruthy();
      expect(t.current.lead, kit).toBeTruthy();
      expect(t.current.primaryLabel, kit).toBeTruthy();
      expect(t.current.eyebrow, kit).toBeTruthy();
      expect(t.fields, kit).toEqual(['eyebrow', 'heading', 'lead', 'primaryLabel']);
      const link = (home.nodes[home.rootIds[0]] as InstanceNode).props.primaryLink as { type: string; target: string };
      if (link.type === 'page') expect(t.leadsTo, kit).toBe(`the site's “${s.pages[link.target].title}” page`);
      else expect(t.leadsTo, kit).toBe(`the site's list of ${s.collections[link.target].settings.name}`);
    }
    expect(targetOf('business')!.current.heading).toBe('Calm, considered spaces for everyday life');
    expect(targetOf('journal')!.leadsTo).toMatch(/^the site's list of /);
  });

  it('rewrites the eyebrow only when asked to: a label the author wrote is never replaced', () => {
    const t = targetOf('business', false)!;
    expect(t.current.eyebrow).toBe('Interior design studio');
    expect(t.fields).toEqual(['heading', 'lead', 'primaryLabel']);
    expect(personalizeOps(t, DRAFT).map((op) => (op as { prop: string }).prop)).toEqual(['heading', 'lead', 'primaryLabel']);
  });

  it('is none for a blank site, or a hero whose main button leads nowhere', () => {
    expect(targetOf('blank')).toBeUndefined();
    // The showcase's hero has no button.
    expect(targetOf('showcase')).toBeUndefined();
    const nowhere = (link: { type: string; target: string }) => {
      const s = business();
      const home = s.pages[s.site.homePageId];
      (home.nodes[home.rootIds[0]] as InstanceNode).props.primaryLink = link;
      return personalizeTarget(s);
    };
    expect(nowhere({ type: 'none', target: 'pg_x' })).toBeUndefined();
    expect(nowhere({ type: 'page', target: '' })).toBeUndefined();
    expect(nowhere({ type: 'url', target: 'https://example.com' })).toBeDefined();
  });

  it('notices any change to what the section says', () => {
    const s = business();
    const a = personalizeTarget(s)!;
    expect(sameTarget(a, personalizeTarget(structuredClone(s)))).toBe(true);
    expect(sameTarget(a, targetOf('business'))).toBe(false);
    for (const f of ['eyebrow', 'heading', 'lead', 'primaryLabel'] as const)
      expect(sameTarget(a, { ...a, current: { ...a.current, [f]: 'Something else' } }), f).toBe(false);
    expect(sameTarget(a, { ...a, nodeId: 'other' })).toBe(false);
    expect(sameTarget(a, { ...a, pageId: 'other' })).toBe(false);
    expect(sameTarget(a, undefined)).toBe(false);
  });
});

describe('an opening a draft may write over (#6816)', () => {
  it('is one still as the kit made it, on a starter whose parts are marked', () => {
    const state = business();
    const target = personalizeTarget(state)!;
    expect(openingStillStarter(state, target)).toBe(true);
    (state.pages[target.pageId].nodes[target.nodeId] as InstanceNode).props.heading = 'We repair taps in Sydenham';
    expect(openingStillStarter(state, target)).toBe(false);
  });

  it('is any opening on a starter whose parts aren’t marked', () => {
    const state = business();
    delete state.manifest.starterParts;
    const target = personalizeTarget(state)!;
    (state.pages[target.pageId].nodes[target.nodeId] as InstanceNode).props.heading = 'We repair taps in Sydenham';
    expect(openingStillStarter(state, target)).toBe(true);
  });
});

describe('a reply', () => {
  const target = targetOf('business')!;

  it('is read as one JSON object, after finished thinking, fenced or not, each field one line without wrapping quotes', () => {
    const object = JSON.stringify({ ...DRAFT, heading: '  “Fresh coffee,\n roasted weekly”  ' });
    const want = { ...DRAFT, heading: 'Fresh coffee, roasted weekly' };
    // A draft the model tried while thinking is not its answer.
    const decoy = `<think>Maybe ${JSON.stringify({ ...DRAFT, heading: 'Decoy' })}?</think>\n`;
    expect(readPersonalizeDraft(`${decoy}\`\`\`json\n${object}\n\`\`\``, target)).toEqual(want);
    expect(readPersonalizeDraft(`${decoy}${object}`, target)).toEqual(want);
    // Thinking whose opening tag was in the prompt.
    expect(readPersonalizeDraft(`Hmm.</think>${object}`, target)).toEqual(want);
    // A tag in the answer's own words is just words.
    const tagged = { ...DRAFT, lead: 'We say </think> and <think> here.' };
    expect(readPersonalizeDraft(JSON.stringify(tagged), target)).toEqual(tagged);
    // Thinking that itself begins with an object: the answer is the one after it.
    expect(readPersonalizeDraft(`{"heading": "a guess"}</think>${object}`, target)).toEqual(want);
    expect(readPersonalizeDraft(`\`\`\`json\n{"heading": "a guess"}\n\`\`\`</think>${object}`, target)).toEqual(want);
  });

  it('is refused unfinished, wrapped in prose or a list, with a field missing, empty, not text or too long', () => {
    expect(readPersonalizeDraft(`<think>Possible draft: ${JSON.stringify(DRAFT)}`, target)).toMatch(/ended before/);
    expect(readPersonalizeDraft(`Sure! Here you go: ${JSON.stringify(DRAFT)}`, target)).toMatch(/only the draft/);
    expect(readPersonalizeDraft(`[${JSON.stringify(DRAFT)}]`, target)).toMatch(/only the draft/);
    expect(readPersonalizeDraft('{ not json }', target)).toMatch(/could not be read/);
    const { lead: _, ...noLead } = DRAFT;
    expect(readPersonalizeDraft(JSON.stringify(noLead), target)).toMatch(/left out the lead/);
    expect(readPersonalizeDraft(JSON.stringify({ ...DRAFT, lead: ' ' }), target)).toMatch(/left out the lead/);
    expect(readPersonalizeDraft(JSON.stringify({ ...DRAFT, heading: 42 }), target)).toMatch(/left out the heading/);
    expect(readPersonalizeDraft(JSON.stringify({ ...DRAFT, primaryLabel: 'x'.repeat(32) }), target)).toEqual({
      ...DRAFT,
      primaryLabel: 'x'.repeat(32)
    });
    expect(readPersonalizeDraft(JSON.stringify({ ...DRAFT, primaryLabel: 'x'.repeat(33) }), target)).toMatch(/too long/);
  });

  it('may leave the eyebrow out, which then stays as it is, and never writes one it wasn’t asked for', () => {
    const { eyebrow: _, ...rest } = DRAFT;
    expect(readPersonalizeDraft(JSON.stringify(rest), target)).toEqual(rest);
    expect(personalizeOps(target, rest).map((op) => (op as { prop: string }).prop)).toEqual(['heading', 'lead', 'primaryLabel']);
    const without = targetOf('business', false)!;
    expect(readPersonalizeDraft(JSON.stringify(DRAFT), without)).toEqual(rest);
  });
});

describe('the edit', () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
  });

  it('writes the draft as one History entry that one Undo takes back, leaving the site as its starter made it', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'so-personalize-'));
    dirs.push(dir);
    const session = await ProjectSession.create(dir, business());
    try {
      expect(isUntouchedStarterSite(session.state)).toBe(true);
      const target = personalizeTarget(session.state, { eyebrow: true })!;
      const entries = session.historyInfo().entries.length;
      const r = await session.apply(
        { operations: personalizeOps(target, DRAFT), expectedRevision: session.revision },
        { label: 'Personalize with AI', source: 'user' }
      );
      expect(r.ok).toBe(true);
      expect(session.historyInfo().entries.length).toBe(entries + 1);
      expect(personalizeTarget(session.state)!.current).toEqual(DRAFT);
      expect(isUntouchedStarterSite(session.state)).toBe(false);
      const undone = await session.undoEntry(r.entryId!);
      expect(undone.ok).toBe(true);
      expect(personalizeTarget(session.state)!.current).toEqual(target.current);
      expect(isUntouchedStarterSite(session.state)).toBe(true);
    } finally {
      await session.close();
    }
  });

  it('is refused once the project has moved on from the revision the draft was made for', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'so-personalize-'));
    dirs.push(dir);
    const session = await ProjectSession.create(dir, business());
    try {
      const target = personalizeTarget(session.state)!;
      const asked = session.revision;
      const home = session.state.site.homePageId;
      const typed = await session.apply(
        {
          operations: [
            { type: 'instance.setProp', owner: { kind: 'page', id: home }, nodeId: target.nodeId, prop: 'heading', value: 'Mine' }
          ]
        },
        { label: 'Edit heading', source: 'user' }
      );
      expect(typed.ok).toBe(true);
      const r = await session.apply(
        { operations: personalizeOps(target, DRAFT), expectedRevision: asked },
        { label: 'Personalize with AI', source: 'user' }
      );
      expect(r.ok).toBe(false);
      expect(r.error?.code).toBe('STALE_REVISION');
      expect(personalizeTarget(session.state)!.current.heading).toBe('Mine');
    } finally {
      await session.close();
    }
  });
});

describe('the request to the model', () => {
  const input = {
    name: NAME,
    language: 'en',
    brief: { doing: 'We roast coffee for cafés', next: 'Order beans' },
    target: targetOf('business')!
  };

  it('names the business, the brief, what the section says now, its button’s destination and each field’s limit', async () => {
    const adapter = new FakeAdapter([said(JSON.stringify(DRAFT))]);
    const r = await draftPersonalization(adapter, 'm', input, new AbortController().signal);
    expect(r).toEqual({ ok: true, draft: DRAFT });
    const req = adapter.requests[0];
    expect(req.tools).toEqual([]);
    expect(req.once).toBe(true);
    const text = (req.items[0] as { text: string }).text;
    expect(text).toBe(personalizePrompt(input));
    expect(text).toContain(JSON.stringify(NAME));
    expect(text).toContain('We roast coffee for cafés');
    // The starter's words are another business's: the model sees each field's length, never its words.
    const heading = input.target.current.heading!;
    expect(text).not.toContain(heading);
    expect(text).toContain(`- heading: ${heading.length} characters`);
    // Counted as the draft's limit is (fieldsOf): an emoji is two, there and here.
    const emoji = { ...input, target: { ...input.target, current: { ...input.target.current, heading: 'Coffee ☕️🌍' } } };
    expect(personalizePrompt(emoji)).toContain(`- heading: ${'Coffee ☕️🌍'.length} characters`);
    expect('Coffee ☕️🌍'.length).toBe(11);
    expect(text).toContain(input.target.leadsTo);
    expect(text).toMatch(/"primaryLabel": .*at most 32 characters/);
    // The words are this business's, from the owner's own details; the starter's words only show each field's length.
    expect(req.system).toContain('Say what this business does and for whom, with the owner’s own details');
  });

  it('asks once more, saying why, after a reply it can’t use, and gives up after that', async () => {
    const adapter = new FakeAdapter([said('Here is a draft!'), said(JSON.stringify(DRAFT))]);
    expect(await draftPersonalization(adapter, 'm', input, new AbortController().signal)).toEqual({ ok: true, draft: DRAFT });
    expect(adapter.requests).toHaveLength(2);
    expect((adapter.requests[1].items.at(-1) as { text: string }).text).toMatch(/only the draft/);
    const stubborn = new FakeAdapter([said('no'), said('still no'), said(JSON.stringify(DRAFT))]);
    expect(await draftPersonalization(stubborn, 'm', input, new AbortController().signal)).toMatchObject({ ok: false, reason: 'invalid' });
    expect(stubborn.requests).toHaveLength(2);
  });

  it('asks nothing more once the project has closed', async () => {
    let open = true;
    const adapter = new FakeAdapter([
      async () => {
        open = false;
        return said('not a draft');
      },
      said(JSON.stringify(DRAFT))
    ]);
    expect(await draftPersonalization(adapter, 'm', input, new AbortController().signal, () => open)).toMatchObject({
      ok: false,
      reason: 'cancelled'
    });
    expect(adapter.requests).toHaveLength(1);
  });

  it('treats a reply cut short as a failure', async () => {
    const adapter = new FakeAdapter([[{ type: 'done', stopReason: 'max_tokens', text: JSON.stringify(DRAFT), toolCalls: [] }]]);
    expect(await draftPersonalization(adapter, 'm', input, new AbortController().signal)).toMatchObject({ ok: false, reason: 'failed' });
  });
});

describe('main’s request', () => {
  const session = () => {
    const state = business();
    return { state, revision: 3, readOnly: null };
  };
  const request = { requestId: 'r1', opening: 'w', revision: 3, doing: 'We roast coffee for cafés', next: 'Order beans' };

  it('sends nothing while no bundled model is attached: a provider set up in Settings never stands in', async () => {
    const model = createBundledModel();
    const p = createPersonalizer({ model, aiOn: () => true });
    expect(model.status()).toEqual({ state: 'unavailable' });
    expect(await p.draft(session(), request, () => true)).toMatchObject({ ok: false, reason: 'unavailable' });
    // A runtime that fails to open its model is the same: nothing sent, and an answer rather than a thrown error.
    const broken = fakeRuntime(new FakeAdapter([]));
    broken.open = () => {
      throw new Error('The port closed.');
    };
    model.attach(broken);
    expect(await p.draft(session(), request, () => true)).toMatchObject({ ok: false, reason: 'unavailable' });
  });

  it('sends nothing while the model warms up, then drafts once it is ready', async () => {
    const adapter = new FakeAdapter([said(JSON.stringify(DRAFT))]);
    const runtime = fakeRuntime(adapter, 'warming');
    const model = createBundledModel();
    const heard: string[] = [];
    model.subscribe((s) => heard.push(s.state));
    model.attach(runtime);
    const p = createPersonalizer({ model, aiOn: () => true });
    expect(await p.draft(session(), request, () => true)).toMatchObject({ ok: false, reason: 'unavailable' });
    expect(adapter.requests).toHaveLength(0);
    runtime.set('ready');
    expect(heard).toEqual(['warming', 'ready']);
    const s = session();
    const r = await p.draft(s, request, () => true);
    // The site is as its starter made it: the starter's eyebrow is asked for too.
    expect(r).toEqual({ ok: true, draft: DRAFT, target: personalizeTarget(s.state, { eyebrow: true }), revision: 3 });
    expect(adapter.requests).toHaveLength(1);
  });

  it('leaves an eyebrow alone once the site has been changed', async () => {
    const adapter = new FakeAdapter([said(JSON.stringify(DRAFT))]);
    const model = createBundledModel();
    model.attach(fakeRuntime(adapter));
    const s = session();
    s.state.site.name = 'Kestrel Coffee';
    const r = await createPersonalizer({ model, aiOn: () => true }).draft(s, request, () => true);
    if (!r.ok || !('target' in r)) throw new Error('No draft of the home page’s opening.');
    expect(r.target.fields).toEqual(['heading', 'lead', 'primaryLabel']);
    expect(r.draft.eyebrow).toBeUndefined();
    expect((adapter.requests[0].items[0] as { text: string }).text).not.toContain('"eyebrow"');
  });

  it('never drafts over a home page opening the author has rewritten (#6816)', async () => {
    const adapter = new FakeAdapter([said(JSON.stringify(DRAFT))]);
    const model = createBundledModel();
    model.attach(fakeRuntime(adapter));
    const s = session();
    const target = personalizeTarget(s.state)!;
    (s.state.pages[target.pageId].nodes[target.nodeId] as InstanceNode).props.heading = 'We repair taps in Sydenham';
    const r = await createPersonalizer({ model, aiOn: () => true }).draft(s, request, () => true);
    expect(r).toMatchObject({ ok: false, reason: 'changed' });
    expect(adapter.requests).toHaveLength(0);
  });

  it('opens the model that is ready once admitted, though it changed meanwhile', async () => {
    const adapter = new FakeAdapter([said(JSON.stringify(DRAFT))]);
    const runtime = fakeRuntime(adapter);
    const model = createBundledModel();
    model.attach(runtime);
    let admit!: (on: boolean) => void;
    const p = createPersonalizer({ model, aiOn: () => new Promise<boolean>((r) => (admit = r)) });
    const asked = p.draft(session(), request, () => true);
    runtime.set('warming');
    runtime.set('ready');
    admit(true);
    expect(await asked).toMatchObject({ ok: true });
  });

  it('never returns a draft stopped after its last word, and says a model that threw', async () => {
    const model = createBundledModel();
    let p!: ReturnType<typeof createPersonalizer>;
    const adapter = new FakeAdapter([
      async () => {
        // Cancelled after the reply's last word, before main reads it.
        queueMicrotask(() => p.cancel('r1'));
        return said(JSON.stringify(DRAFT));
      }
    ]);
    model.attach(fakeRuntime(adapter));
    p = createPersonalizer({ model, aiOn: () => true });
    expect(await p.draft(session(), request, () => true)).toMatchObject({ ok: false, reason: 'cancelled' });

    const throwing: AgentModelAdapter = {
      capabilities: () => adapter.capabilities(),
      // eslint-disable-next-line require-yield
      async *streamTurn() {
        throw new Error('The server went away.');
      }
    };
    const model2 = createBundledModel();
    model2.attach(fakeRuntime(throwing));
    expect(await createPersonalizer({ model: model2, aiOn: () => true }).draft(session(), request, () => true)).toEqual({
      ok: false,
      reason: 'failed',
      message: 'The server went away.'
    });
  });

  it('sends nothing with AI features off, for a revision the editor didn’t see, or with a blank answer', async () => {
    const adapter = new FakeAdapter([]);
    const model = createBundledModel();
    model.attach(fakeRuntime(adapter));
    expect(await createPersonalizer({ model, aiOn: () => false }).draft(session(), request, () => true)).toMatchObject({
      ok: false,
      reason: 'unavailable'
    });
    const p = createPersonalizer({ model, aiOn: () => true });
    expect(await p.draft(session(), { ...request, revision: 2 }, () => true)).toMatchObject({ ok: false, reason: 'changed' });
    expect(await p.draft(session(), { ...request, next: '  ' }, () => true)).toMatchObject({ ok: false, reason: 'failed' });
    expect(await p.draft(session(), { ...request, doing: '' }, () => true)).toMatchObject({ ok: false, reason: 'failed' });
    expect(await p.draft(session(), { ...request, requestId: '' }, () => true)).toMatchObject({ ok: false, reason: 'failed' });
    expect(adapter.requests).toHaveLength(0);
  });

  it('drops an answer from a model that stopped or restarted while it wrote', async () => {
    let release!: () => void;
    const adapter = new FakeAdapter([() => new Promise<ModelEvent[]>((r) => (release = () => r(said(JSON.stringify(DRAFT)))))]);
    const runtime = fakeRuntime(adapter);
    const model = createBundledModel();
    model.attach(runtime);
    const p = createPersonalizer({ model, aiOn: () => true });
    const asked = p.draft(session(), request, () => true);
    await new Promise((r) => setTimeout(r, 0));
    // Stopped and back again before the answer comes: the model asked is not the one running now.
    runtime.set('warming');
    runtime.set('ready');
    release();
    expect(await asked).toMatchObject({ ok: false, reason: 'unavailable' });
  });

  it('is cancelled by its ID, and by the project closing meanwhile', async () => {
    const waits = () => (signal: AbortSignal) =>
      new Promise<ModelEvent[]>((r) =>
        signal.addEventListener('abort', () => r([{ type: 'error', code: 'cancelled', message: 'Canceled' }]))
      );
    const adapter = new FakeAdapter([waits()]);
    const model = createBundledModel();
    model.attach(fakeRuntime(adapter));
    const p = createPersonalizer({ model, aiOn: () => true });
    const asked = p.draft(session(), request, () => true);
    await new Promise((r) => setTimeout(r, 0));
    expect(p.cancel('r1')).toBe(true);
    expect(await asked).toMatchObject({ ok: false, reason: 'cancelled' });
    expect(p.cancel('r1')).toBe(false);

    let open = true;
    const late = new FakeAdapter([
      async () => {
        open = false;
        return said(JSON.stringify(DRAFT));
      }
    ]);
    const model2 = createBundledModel();
    model2.attach(fakeRuntime(late));
    expect(await createPersonalizer({ model: model2, aiOn: () => true }).draft(session(), request, () => open)).toMatchObject({
      ok: false,
      reason: 'cancelled'
    });
  });

  it('drops an answer for a project that moved on while the model wrote', async () => {
    const s = session();
    const adapter = new FakeAdapter([
      async () => {
        s.revision = 4;
        return said(JSON.stringify(DRAFT));
      }
    ]);
    const model = createBundledModel();
    model.attach(fakeRuntime(adapter));
    expect(await createPersonalizer({ model, aiOn: () => true }).draft(s, request, () => true)).toMatchObject({
      ok: false,
      reason: 'changed'
    });
  });
});

describe('the record a project keeps', () => {
  it('keeps only its own fields', () => {
    expect(readPersonalizeRecord(null)).toBeNull();
    expect(readPersonalizeRecord({ closed: true, drafted: true, doing: 'a', next: 'b', other: 1 })).toEqual({
      closed: true,
      drafted: true,
      doing: 'a',
      next: 'b'
    });
    expect(readPersonalizeRecord({ doing: 'x'.repeat(500) })?.doing).toHaveLength(400);
    expect(readPersonalizeRecord({ closed: 'yes', doing: 3 })).toEqual({});
  });

  it('keeps what Site details held for each contact detail, whole, or that it changed since (#6974)', () => {
    const address = 'a'.repeat(300);
    expect(readPersonalizeRecord({ email: 'a@b.co', contactBase: { email: '', phone: null, address, other: 'x' } })?.contactBase).toEqual({
      email: '',
      phone: null,
      address
    });
    expect(readPersonalizeRecord({ contactBase: { email: 3, phone: '', address: `${address}a` } })).toEqual({ contactBase: { phone: '' } });
    expect(readPersonalizeRecord({ contactBase: 'x' })).toEqual({});
    // What Site details held for each, as the card last saw it.
    expect(readPersonalizeRecord({ contactSeen: { email: '', phone: '0113 496 0000', address: `${address}a`, other: 'x' } })).toEqual({
      contactSeen: { email: '', phone: '0113 496 0000' }
    });
    expect(readPersonalizeRecord({ contactSeen: { email: null } })).toEqual({});
  });
});
