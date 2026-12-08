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
  personalizeOps,
  personalizeTarget,
  readPersonalizeDraft,
  readPersonalizeRecord,
  sameTarget,
  type BundledModelState,
  type PersonalizeTarget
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
const targetOf = (kit: string) => personalizeTarget(createStarterState(kit as 'business', NAME, false));

describe('the lead section a draft is offered for', () => {
  it('is the hero that opens each site kit’s home page, with its button’s destination in words', () => {
    for (const kit of ['business', 'studio', 'journal']) {
      const t = targetOf(kit)!;
      expect(t, kit).toBeDefined();
      expect(t.current.heading, kit).toBeTruthy();
      expect(t.current.lead, kit).toBeTruthy();
      expect(t.current.primaryLabel, kit).toBeTruthy();
      expect(t.current.eyebrow, kit).toBeTruthy();
    }
    expect(targetOf('business')!.current.heading).toBe('Calm, considered spaces for everyday life');
    expect(targetOf('business')!.leadsTo).toMatch(/^the site's “.+” page$/);
    expect(targetOf('journal')!.leadsTo).toMatch(/^the site's list of /);
  });

  it('is none for a blank site, or a hero whose main button leads nowhere', () => {
    expect(targetOf('blank')).toBeUndefined();
    // The showcase's hero has no button.
    expect(targetOf('showcase')).toBeUndefined();
    const s = business();
    const home = s.pages[s.site.homePageId];
    (home.nodes[home.rootIds[0]] as InstanceNode).props.primaryLink = { type: 'none', target: '' };
    expect(personalizeTarget(s)).toBeUndefined();
  });

  it('notices any change to what the section says', () => {
    const s = business();
    const a = personalizeTarget(s)!;
    expect(sameTarget(a, personalizeTarget(structuredClone(s)))).toBe(true);
    expect(sameTarget(a, targetOf('business'))).toBe(false);
    expect(sameTarget(a, { ...a, current: { ...a.current, lead: 'Something else' } })).toBe(false);
    expect(sameTarget(a, undefined)).toBe(false);
  });
});

describe('a reply', () => {
  const target = targetOf('business')!;

  it('is read as a JSON object, after any thinking or fence, each field one line without wrapping quotes', () => {
    const reply = `<think>Let me think.</think>\n\`\`\`json\n${JSON.stringify({ ...DRAFT, heading: '  “Fresh coffee,\n roasted weekly”  ' })}\n\`\`\``;
    expect(readPersonalizeDraft(reply, target)).toEqual({ ...DRAFT, heading: 'Fresh coffee, roasted weekly' });
  });

  it('is refused with a field missing, empty or too long, or no object at all', () => {
    expect(readPersonalizeDraft('Sure! Here you go.', target)).toMatch(/no draft/);
    expect(readPersonalizeDraft('{ not json }', target)).toMatch(/could not be read/);
    expect(readPersonalizeDraft(JSON.stringify({ ...DRAFT, lead: ' ' }), target)).toMatch(/lead/);
    expect(readPersonalizeDraft(JSON.stringify({ ...DRAFT, primaryLabel: 'x'.repeat(33) }), target)).toMatch(/too long/);
  });

  it('writes no eyebrow for a section without one', () => {
    const plain: PersonalizeTarget = { ...target, current: { ...target.current } };
    delete plain.current.eyebrow;
    const { eyebrow: _, ...rest } = DRAFT;
    expect(readPersonalizeDraft(JSON.stringify(rest), plain)).toEqual(rest);
    expect(personalizeOps(plain, DRAFT).map((op) => (op as { prop: string }).prop)).toEqual(['heading', 'lead', 'primaryLabel']);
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
      const target = personalizeTarget(session.state)!;
      const r = await session.apply(
        { operations: personalizeOps(target, DRAFT), expectedRevision: session.revision },
        { label: 'Personalize with AI', source: 'user' }
      );
      expect(r.ok).toBe(true);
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
    expect(text).toContain('Calm, considered spaces for everyday life');
    expect(text).toContain(input.target.leadsTo);
    expect(text).toMatch(/"primaryLabel": .*at most 32 characters/);
  });

  it('asks once more, saying why, after a reply it can’t use, and gives up after that', async () => {
    const adapter = new FakeAdapter([said('Here is a draft!'), said(JSON.stringify(DRAFT))]);
    expect(await draftPersonalization(adapter, 'm', input, new AbortController().signal)).toEqual({ ok: true, draft: DRAFT });
    expect((adapter.requests[1].items.at(-1) as { text: string }).text).toMatch(/no draft/);
    const stubborn = new FakeAdapter([said('no'), said('still no')]);
    expect(await draftPersonalization(stubborn, 'm', input, new AbortController().signal)).toMatchObject({ ok: false, reason: 'invalid' });
  });

  it('treats a reply cut short as a failure', async () => {
    const adapter = new FakeAdapter([[{ type: 'done', stopReason: 'max_tokens', text: '{"heading": "Fresh', toolCalls: [] }]]);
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
    expect(r).toEqual({ ok: true, draft: DRAFT, target: personalizeTarget(s.state), revision: 3 });
    expect(adapter.requests).toHaveLength(1);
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
    expect(readPersonalizeRecord({ closed: true, doing: 'a', next: 'b', other: 1 })).toEqual({ closed: true, doing: 'a', next: 'b' });
    expect(readPersonalizeRecord({ closed: 'yes', doing: 3 })).toEqual({});
  });
});
