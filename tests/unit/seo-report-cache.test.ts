/**
 * The site's search and AI readiness as one report (#4300): the SEO audit as Project health has it, the SEO view's
 * documents and its overview, worked out together in the editor's project worker (lib/seo-report.ts), and the one
 * cache every surface reads it through (lib/seo-report-cache.ts). The report is the same answer the editor's own
 * functions give, however it reaches the editor; the cache asks the worker once for each state, only while a surface
 * wants it, and never hands a surface a report of a state the editor no longer holds.
 */
import { describe, expect, it } from 'vitest';
import type { ProjectState } from '@shared/types';
import { auditForHealth } from '../../src/renderer/src/lib/seo-health';
import { seoOverview } from '../../src/renderer/src/lib/seo-overview';
import { seoDocuments } from '../../src/renderer/src/lib/seo-view';
import { seoReportOf, seoReportSteps, type SeoReport } from '../../src/renderer/src/lib/seo-report';
import { ProjectQueryError } from '../../src/renderer/src/lib/project-worker/bridge';
import { createMirror } from '../../src/renderer/src/lib/project-worker/mirror';
import type { FromWorker, QueryHandler, Stamp } from '../../src/renderer/src/lib/project-worker/protocol';
import { seoReport } from '../../src/renderer/src/lib/project-worker/queries/seo-report';
import seoReportAnswer from '../../src/renderer/src/lib/project-worker/queries/seo-report.worker-query';
import { BASELINE_SEO_RULES } from '@pipeline/seo-rules';
import { auditSite, copy, run, seoSite } from './fixtures/seo-site';

// The cache as the editor has it, beside its store: renderer code outside this test project's types, loaded by a path
// the type checker does not follow.
const load = (path: string) => import(/* @vite-ignore */ path);

interface Shown {
  state: ProjectState;
  report: SeoReport;
}
interface Source {
  project(): { opening: string; state: ProjectState } | null;
  subscribe(listener: () => void): () => void;
  packs(): number;
  day(): string;
  ask(input: { day: string }): Promise<SeoReport>;
  compute(state: ProjectState, day: string): Generator<void, SeoReport, void>;
  later(fn: () => void): void;
  timer(fn: () => void, ms: number): () => void;
  untilTomorrow(): number;
}
interface Cache {
  subscribe(listener: () => void): () => void;
  snapshot(): { opening: string | null; current: Shown | null; pending: boolean };
  want(): () => void;
  settled(): Promise<Shown | null>;
  live(shown: Shown): boolean;
  count(fn: (() => void) | null): void;
}
const { createSeoReportCache } = (await load('../../src/renderer/src/lib/seo-report-cache')) as {
  createSeoReportCache(source: Source): Cache;
};

const DAY = '2026-12-08';
const IDENTITY = 'SEO_ENTITY_IDENTITY_MISSING';
const sites = (): Array<[string, ProjectState]> => {
  const { state: audited } = auditSite();
  const { state: plain, services } = seoSite({ identity: false });
  const damaged = copy(plain);
  // A page with no address, written by hand: Project health reports it, and the rest is read.
  (damaged.pages[services] as { route?: string }).route = undefined;
  const ruled = copy(plain);
  ruled.manifest = { ...ruled.manifest, healthRules: { [IDENTITY]: 'off' } };
  return [
    ['a site the audit finds nothing on', audited],
    [
      'a site with findings, a draft and a repeated description',
      run(plain, { type: 'page.create', pageId: 'pg_draft', title: 'Services', route: '/draft/', draft: true })
    ],
    ['a site with a record too damaged to read', damaged],
    ['a site with a check turned off in Project health', ruled]
  ];
};

describe('the SEO report', () => {
  it.each(sites())('is what the editor’s own functions say of %s', (_name, state) => {
    const report = seoReportOf(state, DAY);
    expect(report).toEqual({ audit: auditForHealth(state), documents: seoDocuments(state), overview: seoOverview(state) });
    // It crosses to the editor as the worker sends it: a structured clone, whole.
    expect(structuredClone(report)).toEqual(report);
  });

  it('leaves out what Project health has turned off, as Project health does', () => {
    const codes = (state: ProjectState) => {
      const { audit } = seoReportOf(state, DAY);
      return audit.ok ? audit.findings.map((f) => f.code) : [];
    };
    const [, [, withFindings], , [, ruled]] = sites();
    expect(codes(withFindings)).toContain(IDENTITY);
    expect(codes(ruled)).not.toContain(IDENTITY);
  });

  it('keeps the audit’s findings when the SEO view can’t list a record', () => {
    const { state, entry } = seoSite({ identity: false });
    const broken = copy(state);
    // A draft whose address was hand-edited into something no route is made from: the view can't place it.
    const spring = broken.collections.posts.entries[entry] as unknown as { slug: unknown; draft: boolean };
    spring.slug = { toString: null };
    spring.draft = true;
    expect(() => seoDocuments(broken)).toThrow();
    const { audit, documents } = seoReportOf(broken, DAY);
    expect(audit.ok && audit.findings.some((f) => f.code === IDENTITY)).toBe(true);
    expect(Array.isArray(documents)).toBe(true);
  });

  it('is worked out a part at a time, the audit a rule at a time, so the worker takes a change of the project between them', () => {
    const steps = seoReportSteps(auditSite().state, DAY);
    let parts = 1;
    while (!steps.next().done) parts++;
    expect(parts).toBe(BASELINE_SEO_RULES.length + 3);
  });

  it('is the worker’s answer to its question, from the copy of the project it holds', () => {
    const { state } = seoSite({ identity: false });
    const sent: FromWorker[] = [];
    const tasks: Array<() => void> = [];
    let clock = 0;
    const mirror = createMirror([seoReportAnswer as QueryHandler], {
      post: (m) => void sent.push(structuredClone(m)),
      install: () => undefined,
      later: (fn) => void tasks.push(fn),
      now: () => (clock += 1)
    });
    const stamp: Stamp = { opening: 'riverside#1', seq: 1, revision: 1, packs: 1 };
    mirror.receive({ kind: 'seed', stamp, state: structuredClone(state), packs: [] });
    mirror.receive({ kind: 'query', id: 1, stamp, query: seoReport.id, input: { day: DAY } });
    while (tasks.length) tasks.shift()!();
    expect(sent).toEqual([{ kind: 'answer', id: 1, stamp, value: seoReportOf(state, DAY) }]);
  });
});

/** A report told apart by its number. */
const fake = (n: number): SeoReport => ({ audit: { ok: true, findings: [] }, documents: [], overview: [{ key: `r${n}` }] as never });
const stateOf = (name: string) => ({ name }) as unknown as ProjectState;

/** An editor and its project worker as the cache reads them, every answer held until the test gives it. */
function editor() {
  let project: { opening: string; state: ProjectState } | null = { opening: 'a', state: stateOf('one') };
  let packs = 1;
  let today = DAY;
  const listeners = new Set<() => void>();
  const asks: Array<{ day: string; state: ProjectState | undefined; resolve(r: SeoReport): void; reject(e: unknown): void }> = [];
  const later: Array<() => void> = [];
  const timers = new Set<{ fn: () => void; ms: number }>();
  const computed: Array<{ state: ProjectState; day: string }> = [];
  let asked = 0;
  const source: Source = {
    project: () => project,
    subscribe(l) {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    packs: () => packs,
    day: () => today,
    ask: ({ day }) => new Promise((resolve, reject) => asks.push({ day, state: project?.state, resolve, reject })),
    *compute(state, day) {
      computed.push({ state, day });
      yield;
      return fake(100 + computed.length);
    },
    later: (fn) => void later.push(fn),
    timer(fn, ms) {
      const t = { fn, ms };
      timers.add(t);
      return () => timers.delete(t);
    },
    untilTomorrow: () => 1000
  };
  const cache = createSeoReportCache(source);
  cache.count(() => asked++);
  const flush = () => new Promise<void>((r) => setTimeout(r, 0));
  return {
    cache,
    asks,
    computed,
    timers,
    listeners,
    get asked() {
      return asked;
    },
    /** The editor's store now holds `state` (of `opening`), or no project. */
    hold(state: ProjectState | null, opening = project?.opening ?? 'a') {
      project = state ? { opening, state } : null;
      for (const l of [...listeners]) l();
    },
    packs(n: number) {
      packs = n;
    },
    /** The clock passes midnight with no word to the cache yet. */
    today(day: string) {
      today = day;
    },
    midnight(day: string) {
      today = day;
      for (const t of [...timers]) (timers.delete(t), t.fn());
    },
    async settle() {
      await flush();
      while (later.length) later.shift()!();
      await flush();
    }
  };
}

describe('the SEO report’s cache', () => {
  it('asks nothing while no surface wants a report', async () => {
    const e = editor();
    e.hold(stateOf('two'));
    await e.settle();
    expect(e.asks).toHaveLength(0);
    expect(e.listeners.size).toBe(0);
    expect(e.timers.size).toBe(0);
    expect(e.cache.snapshot()).toEqual({ opening: null, current: null, pending: false });
  });

  it('asks once for every surface that wants the same state, and hands each the one answer', async () => {
    const e = editor();
    const chat = e.cache.want();
    const health = e.cache.want();
    const receipt = e.cache.settled();
    const seo = e.cache.want();
    expect(e.asks.map((a) => a.day)).toEqual([DAY]);
    expect(e.cache.snapshot()).toMatchObject({ opening: 'a', current: null, pending: true });
    e.asks[0].resolve(fake(1));
    await e.settle();
    const shown = e.cache.snapshot().current;
    expect(shown).toEqual({ state: stateOf('one'), report: fake(1) });
    expect(await receipt).toBe(shown);
    // A surface put away and shown again, or one opened later, reads the same answer without asking again.
    chat();
    const again = e.cache.want();
    expect(await e.cache.settled()).toBe(shown);
    expect(e.asks).toHaveLength(1);
    expect(e.asked).toBe(1);
    [health, seo, again].forEach((f) => f());
  });

  it('asks once for each new state, and lets an answer for a state since replaced go', async () => {
    const e = editor();
    const done = e.cache.want();
    const two = stateOf('two');
    e.hold(two);
    expect(e.asks.map((a) => a.state)).toEqual([stateOf('one'), two]);
    e.asks[0].resolve(fake(1));
    await e.settle();
    expect(e.cache.snapshot()).toMatchObject({ current: null, pending: true });
    e.asks[1].resolve(fake(2));
    await e.settle();
    expect(e.cache.snapshot().current).toEqual({ state: two, report: fake(2) });
    // A store change that keeps the state asks nothing more.
    e.hold(two);
    expect(e.asks).toHaveLength(2);
    done();
  });

  it('asks again when the project changed under the question, and works it out itself when the worker can’t answer', async () => {
    const e = editor();
    const done = e.cache.want();
    // Another theme catalogue was loaded with no change to the store: asked again, with the new one.
    e.packs(2);
    e.asks[0].reject(new ProjectQueryError('stale', 'The project changed before its question was answered.'));
    await e.settle();
    expect(e.asks).toHaveLength(2);
    e.asks[1].reject(new ProjectQueryError('failed', 'The project worker could not be started.'));
    await e.settle();
    expect(e.computed).toEqual([{ state: stateOf('one'), day: DAY }]);
    expect(e.cache.snapshot().current).toEqual({ state: stateOf('one'), report: fake(101) });
    done();
  });

  it('never works out a state the editor has moved on from when the worker failed it', async () => {
    const e = editor();
    const done = e.cache.want();
    e.asks[0].reject(new ProjectQueryError('failed', 'The project worker stopped.'));
    await Promise.resolve();
    e.hold(stateOf('two'));
    await e.settle();
    expect(e.computed).toEqual([]);
    expect(e.asks.map((a) => a.state)).toEqual([stateOf('one'), stateOf('two')]);
    done();
  });

  it('answers nothing of a project that closed or of another opening', async () => {
    const e = editor();
    const done = e.cache.want();
    const receipt = e.cache.settled();
    e.hold(stateOf('one'), 'b');
    expect(await receipt).toBeNull();
    e.asks[0].resolve(fake(1));
    await e.settle();
    expect(e.cache.snapshot()).toMatchObject({ opening: 'b', current: null, pending: true });
    e.asks[1].resolve(fake(2));
    await e.settle();
    expect(e.cache.snapshot().current?.report).toEqual(fake(2));
    e.hold(stateOf('two'), 'b');
    const waiting = e.cache.settled();
    e.hold(null);
    expect(await waiting).toBeNull();
    expect(e.cache.snapshot()).toEqual({ opening: null, current: null, pending: false });
    expect(await e.cache.settled()).toBeNull();
    done();
  });

  it('works the report out again for the next day, while a surface wants it', async () => {
    const e = editor();
    const done = e.cache.want();
    e.asks[0].resolve(fake(1));
    await e.settle();
    e.midnight('2026-12-09');
    expect(e.asks.map((a) => a.day)).toEqual([DAY, '2026-12-09']);
    expect(e.cache.snapshot()).toMatchObject({ current: null, pending: true });
    // And the day after.
    e.midnight('2026-12-10');
    expect(e.asks.map((a) => a.day)).toEqual([DAY, '2026-12-09', '2026-12-10']);
    done();
    // Wanted by none, it follows the clock no more, and asks nothing of the project's changes; it lets go of a report
    // of a state the editor no longer holds.
    expect(e.timers.size).toBe(0);
    e.hold(stateOf('three'));
    expect(e.asks).toHaveLength(3);
    expect(e.cache.snapshot()).toEqual({ opening: 'a', current: null, pending: false });
  });

  it('takes an answer worked out for a day that has since ended as no answer, and asks again for today', async () => {
    const e = editor();
    const done = e.cache.want();
    e.today('2026-12-09');
    e.asks[0].resolve(fake(1));
    await e.settle();
    expect(e.cache.snapshot().current).toBeNull();
    expect(e.asks.map((a) => a.day)).toEqual([DAY, '2026-12-09']);
    done();
  });

  it('never works out a project that closed while its question was out, wanted or not', async () => {
    const e = editor();
    const done = e.cache.want();
    done();
    e.hold(null);
    e.asks[0].reject(new ProjectQueryError('closed', 'The project closed before its question was answered.'));
    await e.settle();
    expect(e.computed).toEqual([]);
    expect(e.cache.snapshot()).toEqual({ opening: null, current: null, pending: false });
  });

  it('works a failed report out once, and hands it to a surface that asks meanwhile without asking the worker again', async () => {
    const e = editor();
    const done = e.cache.want();
    e.asks[0].reject(new ProjectQueryError('failed', 'The project worker stopped.'));
    await Promise.resolve();
    await Promise.resolve();
    const receipt = e.cache.settled();
    expect(e.asks).toHaveLength(1);
    await e.settle();
    expect(e.computed).toHaveLength(1);
    expect(await receipt).toBe(e.cache.snapshot().current);
    done();
  });

  it('asks again only so many times when the project keeps changing under the question, then works it out itself', async () => {
    const e = editor();
    const done = e.cache.want();
    for (let n = 0; n < 4; n++) {
      e.asks[n].reject(new ProjectQueryError('stale', 'The project changed before its question was answered.'));
      await e.settle();
    }
    expect(e.asks).toHaveLength(4);
    expect(e.computed).toEqual([{ state: stateOf('one'), day: DAY }]);
    done();
  });

  it('gives up working a failed report out once no surface wants it, and asks the worker again when one does', async () => {
    const e = editor();
    const done = e.cache.want();
    e.asks[0].reject(new ProjectQueryError('failed', 'The project worker stopped.'));
    await Promise.resolve();
    await Promise.resolve();
    done();
    await e.settle();
    expect(e.computed).toEqual([]);
    const again = e.cache.want();
    expect(e.asks).toHaveLength(2);
    again();
  });

  it('asks for today’s report when the day ends before a failed report is worked out', async () => {
    const e = editor();
    const done = e.cache.want();
    e.asks[0].reject(new ProjectQueryError('failed', 'The project worker stopped.'));
    await Promise.resolve();
    await Promise.resolve();
    e.today('2026-12-09');
    await e.settle();
    expect(e.computed).toEqual([]);
    expect(e.asks.map((a) => a.day)).toEqual([DAY, '2026-12-09']);
    expect(e.cache.snapshot().pending).toBe(true);
    done();
  });

  it('says a report is on its way again when a surface wants it again before it comes', () => {
    const e = editor();
    e.cache.want()();
    expect(e.cache.snapshot().pending).toBe(false);
    const done = e.cache.want();
    expect(e.cache.snapshot().pending).toBe(true);
    expect(e.asks).toHaveLength(1);
    done();
  });

  it('calls a report the project’s own only while the project, its themes and the day are still what it was worked out from', async () => {
    const e = editor();
    const done = e.cache.want();
    e.asks[0].resolve(fake(1));
    await e.settle();
    const shown = e.cache.snapshot().current!;
    expect(e.cache.live(shown)).toBe(true);
    // The very answer the cache holds, not one like it.
    expect(e.cache.live({ ...shown })).toBe(false);
    done();
    e.packs(2);
    expect(e.cache.live(shown)).toBe(false);
    e.packs(1);
    e.today('2026-12-09');
    expect(e.cache.live(shown)).toBe(false);
  });
});
