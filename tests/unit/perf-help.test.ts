/**
 * The Help search benchmark's judgement (`npm run perf:help`, scripts/perf/help-bench.ts): what it takes as a fault in
 * what its processes saw, how it finds search data left in the main isolate, the larger Help it makes up, and its report.
 * The measurement itself needs a build and is run on purpose.
 */
import { describe, expect, it } from 'vitest';
import { readHelpCorpus } from '@shared/help-docs/corpus';
import {
  countMarkers,
  HELP_FILES,
  helpProblems,
  helpReport,
  median,
  syntheticArticles,
  type CorpusResult,
  type Counts,
  type HelpBenchRun,
  type Reading
} from '../../scripts/perf/help-bench';

const MiB = 2 ** 20;
const counts = (starts: number, exits: number, dispatched: number): Counts => ({ starts, exits, dispatched });
const at = (heapUsed: number): Reading => ({ heapUsed, external: MiB, arrayBuffers: 1000, rss: 90 * MiB, footprint: null });
/** Each Help file read `thread` times by the threads, and the two a reader needs `main` times by the main isolate. */
const reads = (thread: number, main = 2) => ({
  thread: HELP_FILES.map(() => thread),
  main: HELP_FILES.map((f) => (f === 'manifest.json' || f === 'content.json' ? main : 0))
});

/** A run in which everything held: two warm searches, two more loads, and two in the checks. */
function sound(): CorpusResult {
  const thread = { heapUsed: 7 * MiB, heapTotal: 12 * MiB, external: MiB };
  return {
    name: 'skeleton',
    articles: 3,
    sections: 16,
    fileBytes: HELP_FILES.map((_, i) => 100_000 + i),
    trials: [
      {
        wrong: 0,
        listMs: 1,
        readMs: 1,
        coldMs: 90,
        coldDelayMs: 2,
        idleDelayMs: 1,
        warmMs: [0.5, 0.7],
        overlapMs: 1,
        reloadMs: [70, 80],
        baseline: at(3 * MiB),
        articles: at(3.1 * MiB),
        searching: { rss: 130 * MiB, footprint: null },
        peakRssBytes: 131 * MiB,
        maxRssBytes: 132 * MiB,
        idle: at(3.2 * MiB),
        cycles: [at(3.2 * MiB), at(3.2 * MiB)],
        threadAfterCold: thread,
        threadAfterWarm: thread,
        counts: {
          afterArticles: counts(0, 0, 0),
          afterWarm: counts(1, 0, 3),
          afterOverlap: counts(1, 0, 5),
          afterIdle: counts(1, 1, 5),
          afterCycles: counts(3, 3, 7)
        }
      }
    ],
    checks: {
      wrong: 0,
      refused: true,
      crashed: true,
      held: thread,
      arrayBufferGrowth: 100,
      afterArticles: { counts: counts(0, 0, 0), reads: reads(0) },
      afterCold: { counts: counts(1, 0, 1), reads: reads(1) },
      afterWarm: { counts: counts(1, 0, 6), reads: reads(1) },
      afterCycles: { counts: counts(3, 3, 8), reads: reads(3) },
      afterFailure: counts(4, 3, 9),
      readsBeforeRetry: reads(4),
      afterRetry: { counts: counts(5, 4, 10), reads: reads(5) },
      afterCrash: { counts: counts(7, 6, 12), reads: reads(6) },
      end: counts(7, 7, 12)
    },
    checkCycles: 2,
    markers: { thread: { tokenizer: 5000, index: 40 }, main: { tokenizer: 0, index: 0 }, texts: 0 },
    quitIdle: { code: 0, ms: 9 },
    quitBusy: { code: 0, ms: 6, answer: 'stopped', terminated: 1 }
  };
}

describe('what the Help search benchmark takes as a fault', () => {
  it('finds none in a sound run, whatever its times are', () => {
    expect(helpProblems(sound())).toEqual([]);
    const slow = sound();
    Object.assign(slow.trials[0], { coldMs: 9000, warmMs: [9000, 9000], reloadMs: [9000, 9000], coldDelayMs: 9000 });
    expect(helpProblems(slow)).toEqual([]);
  });

  it.each<[string, (r: CorpusResult) => void, RegExp]>([
    [
      'a thread started by reading',
      (r) => (r.trials[0].counts.afterArticles = counts(1, 0, 0)),
      /after listing and reading: 1 threads started/
    ],
    ['a second thread for searches at once', (r) => (r.trials[0].counts.afterOverlap = counts(2, 0, 5)), /searches at once: 2 threads/],
    [
      'a thread that outlives its idle time',
      (r) => (r.trials[0].counts.afterIdle = counts(1, 0, 5)),
      /once idle: 1 threads started, 0 ended/
    ],
    ['other sections found', (r) => (r.trials[0].wrong = 1), /1 answers were not the sections expected/],
    [
      'a main isolate that keeps a load each time',
      (r) => (r.trials[0].cycles = [at(3 * MiB), at(11 * MiB)]),
      /the main isolate grew by 8\.0 MiB/
    ],
    ['a file loaded twice by one thread', (r) => (r.checks.afterCold.reads.thread[3] = 2), /read index\.json 2 times, not 1/],
    ['a warm search that loads again', (r) => (r.checks.afterWarm.reads = reads(2)), /after the warm searches: the threads read/],
    ['search data read by the main isolate', (r) => (r.checks.afterCrash.reads.main[3] = 1), /the main isolate read index\.json/],
    ['search data left in the main isolate', (r) => (r.markers.main.index = 40), /40 entries of the index were left/],
    ['word pieces left in the main isolate', (r) => (r.markers.main.tokenizer = 3), /3 entries of the tokenizer were left/],
    ['a search file’s text left in the main isolate', (r) => (r.markers.texts = 1), /kept the text of 1 search files/],
    [
      'a main isolate that keeps buffers from each load',
      (r) => (r.trials[0].cycles = [at(3 * MiB), { ...at(3 * MiB), external: 10 * MiB }]),
      /the main isolate grew by 9\.0 MiB/
    ],
    ['a checked run with other sections found', (r) => (r.checks.wrong = 2), /checks: 2 answers/],
    ['a lost thread answered with sections', (r) => (r.checks.crashed = false), /whose thread was lost was not answered as unavailable/],
    [
      'a load after a lost thread that reads twice',
      (r) => (r.checks.afterCrash.reads = reads(8)),
      /after a lost thread: manifest\.json was read 3 times/
    ],
    ['a failed thread still there at its retry', (r) => (r.checks.afterRetry.counts = counts(5, 3, 10)), /failed thread had not ended/],
    ['a slow end', (r) => (r.quitIdle.ms = 60_000), /left idle did not end by itself/],
    ['a crash on quitting', (r) => (r.quitBusy.code = 1), /stopped during a load did not end by itself/],
    ['a stop that leaves the thread to finish', (r) => (r.quitBusy.terminated = 0), /did not end the thread/],
    ['a snapshot that shows none of it in the thread', (r) => (r.markers.thread.tokenizer = 0), /too few to look for/],
    ['a retained file buffer', (r) => (r.checks.arrayBufferGrowth = 100_004), /of buffers, as much as a semantic file/],
    ['a retry that loads nothing', (r) => (r.checks.afterRetry.reads.thread = reads(4).thread), /the retry: its thread read .* 0 times/],
    ['a failed search answered with sections', (r) => (r.checks.refused = false), /no index was not answered as unavailable/],
    ['a thread left at the end', (r) => (r.checks.end = counts(7, 6, 12)), /1 threads were left/],
    ['a process its idle thread holds open', (r) => (r.quitIdle = { code: null, ms: null }), /left idle did not end by itself/],
    ['a search lost on quitting', (r) => (r.quitBusy.answer = 'answered'), /answered answered, not stopped/]
  ])('finds %s', (_what, breakIt, problem) => {
    const run = sound();
    breakIt(run);
    expect(helpProblems(run).join('\n')).toMatch(problem);
  });
});

describe('search data in heap snapshots', () => {
  it('counts what the thread holds, leaving out what the main isolate had before any search', () => {
    const candidates = { tokenizer: ['##ation', '##ments', 'common'], index: ['saved versions', 'never loaded'] };
    const heaps = {
      before: new Set(['common']),
      thread: new Set(['##ation', '##ments', 'common', 'saved versions']),
      after: new Set(['common', '##ments'])
    };
    expect(countMarkers(candidates, heaps)).toEqual({ thread: { tokenizer: 2, index: 1 }, main: { tokenizer: 1, index: 0 }, texts: 0 });
  });

  it('finds a search file’s text kept whole, though a snapshot cuts it short', () => {
    const text = `{"terms":[${'"a",'.repeat(1000)}]}`;
    const heap = new Set([text.slice(0, 1024)]);
    const none = { tokenizer: [], index: [] };
    expect(countMarkers(none, { before: new Set(), thread: new Set(), after: heap }, [text, '{"docs":[]}']).texts).toBe(1);
  });
});

describe('the larger Help', () => {
  it('is valid Help, and the same every time', () => {
    const articles = syntheticArticles(12, ['pages', 'sections', 'pictures', 'export', 'versions', 'colors']);
    const corpus = readHelpCorpus(articles);
    expect(corpus.problems).toEqual([]);
    expect(corpus.locales.get('en')?.size).toBe(12);
    expect(syntheticArticles(12, ['pages', 'sections', 'pictures', 'export', 'versions', 'colors'])).toEqual(articles);
  });
});

describe('the report', () => {
  it('gives the median of each figure with its range, and no figure it does not have', () => {
    expect(median([3, 1, 2])).toBe(2);
    expect(median([4, 1, 2, 3])).toBe(2.5);
    const run: HelpBenchRun = {
      at: '2026-12-15T00:00:00.000Z',
      machine: { cpu: 'Test CPU', os: 'darwin 24', arch: 'arm64', cores: 8, memoryBytes: 2 ** 34, loadAverage: 1 },
      runtime: { electron: '45', node: '24', v8: '15' },
      codeBytes: 35_000,
      options: { trials: 1, cycles: 2, warm: 2, idleMs: 500, articles: 0 },
      corpora: [sound()]
    };
    const report = helpReport(run);
    expect(report).toContain('| Cold search, after an idle exit | 75 ms (70 ms to 80 ms) | 200 ms |');
    expect(report).toContain('not read here');
    expect(report).not.toMatch(/NaN|undefined/);
  });
});
