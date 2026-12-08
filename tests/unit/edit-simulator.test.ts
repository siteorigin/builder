/**
 * The edit pipeline simulator (#4574, tests/sim): the real ProjectSession over an in-memory disk, driven by seeded
 * edits, undos, redos, external edits, lock takeovers and faults at named calls, with every invariant checked after
 * every step (tests/sim/run.ts says which). These tests check the simulator's own parts, run each fault point as a
 * scenario with what it must leave, and run seeds: the same seed must give the same trace, and the pinned seed the
 * pinned digest, on every machine and operating system.
 */
import { describe, expect, it, vi } from 'vitest';
import { promises as fsp, readFileSync, realpathSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { hostname, tmpdir } from 'node:os';
import { randomBytes } from 'node:crypto';
import type { EditOperation } from '@shared/ops';
import { Random } from '../sim/random';
import { mount, VirtualDisk } from '../sim/virtual-disk';
import { REQUIRED_OUTCOMES, simulate, type Simulation } from '../sim/run';

const ABOUT = 'pg_simabout';
const ABOUT_DOC = `siteorigin/pages/${ABOUT}.json`;
const JOURNAL = '.siteorigin/journal.json';

/**
 * The digest of seed 1's first 40 steps. A change to what the session does in a run (a revision more, a refusal where
 * there was a save) changes it: read the trace the failure prints, and pin the new digest once it is what the change
 * meant. It must never differ between machines or operating systems.
 */
const PINNED = { seed: 1, steps: 40, digest: '382142fa0b355ce63b866803665f7e23438d5c972540aa58f61cc5c80a384c2c' };

const title = (pageId: string, value: string) => ({ type: 'page.update', pageId, title: value }) as EditOperation;
/** `text`, a page document, with its title changed: the bytes a save of that title alone writes. */
const withTitle = (text: string, value: string) => JSON.stringify({ ...JSON.parse(text), title: value }, null, 2) + '\n';
const titleOf = (sim: Simulation, path: string) => (JSON.parse(sim.disk.readText(path) ?? '{}') as { title?: string }).title;

/** Run `script` against a fresh simulation of seed 1, its invariants checked after every step it takes. */
async function scripted(script: (sim: Simulation, home: string) => Promise<void>) {
  await simulate(1, 0, (sim) => script(sim, sim.session.state.site.homePageId));
}

describe('the seeded generator', () => {
  it('gives the same numbers for a seed everywhere, and keeps choices within range', () => {
    const r = new Random(1);
    expect([r.uint32(), r.uint32(), r.uint32()]).toEqual(FIRST_OF_SEED_1);
    const choices = new Random(7);
    for (let i = 0; i < 1000; i++) expect(choices.below(3)).toBeLessThan(3);
    expect(new Random(5).fork('a').uint32()).not.toBe(new Random(5).fork('b').uint32());
    expect(() => new Random(1.5)).toThrow(/whole number/);
    expect(() => new Random(-1)).toThrow(/whole number/);
  });
});

/** Seed 1's first three numbers, worked out once: integer arithmetic only, so the same on every machine. */
const FIRST_OF_SEED_1 = [1828152527, 3394835397, 2967886022];

describe('the simulated disk', () => {
  /** A mounted disk for one test: `fn` gets its root, and the real file system is back afterwards. */
  async function withDisk(fn: (disk: VirtualDisk, at: (rel: string) => string) => Promise<void>) {
    const disk = new VirtualDisk(resolve('/siteorigin-sim/contract'));
    disk.makeFolder('');
    const unmount = mount(disk);
    try {
      await fn(disk, (rel) => disk.abs(rel));
    } finally {
      unmount();
    }
  }

  it('keeps a file open by a handle as it was when a rename replaces its name', () =>
    withDisk(async (disk, at) => {
      await fsp.writeFile(at('a.json'), 'old');
      const held = await fsp.open(at('a.json'), 'r');
      const first = await held.stat({ bigint: true });
      await fsp.writeFile(at('b.json'), 'new');
      await fsp.rename(at('b.json'), at('a.json'));
      expect(await held.readFile('utf8')).toBe('old');
      await held.close();
      expect(await fsp.readFile(at('a.json'), 'utf8')).toBe('new');
      const now = await fsp.stat(at('a.json'), { bigint: true });
      expect(now.ino).not.toBe(first.ino);
      expect(now.mtimeNs % 1_000_000_000n).not.toBe(0n);
      expect(disk.files()).toEqual(['a.json']);
      expect(disk.openHandles).toBe(0);
    }));

  it('tells what is visible from what a power loss would keep until each is flushed', () =>
    withDisk(async (disk, at) => {
      expect(await fsp.mkdir(at('x/y'), { recursive: true })).toBe(at('x'));
      expect(await fsp.mkdir(at('x/y'), { recursive: true })).toBeUndefined();
      const h = await fsp.open(at('x/y/f.json'), 'wx');
      await h.writeFile('data');
      await h.close();
      expect(disk.files()).toEqual(['x/y/f.json']);
      expect([...disk.durableFiles().keys()]).toEqual([]);
      for (const dir of ['', 'x', 'x/y']) {
        const d = await fsp.open(at(dir), 'r');
        await d.sync();
        await d.close();
      }
      expect(disk.durableFiles().get('x/y/f.json')).toBeNull();
      const again = await fsp.open(at('x/y/f.json'), 'r+');
      await again.sync();
      await again.close();
      expect(disk.durableFiles().get('x/y/f.json')?.toString()).toBe('data');
    }));

  it('fails an armed call once, runs an armed hook once, and refuses what it does not simulate', () =>
    withDisk(async (disk, at) => {
      await fsp.writeFile(at('t.json'), '1');
      disk.arm({ label: 'busy', op: 'rename', path: 'u.json', code: 'EBUSY' });
      disk.hook({ label: 'outside', op: 'rename', path: 'u.json', when: 'after', run: () => disk.externalWrite('w.json', 'theirs') });
      await expect(fsp.rename(at('t.json'), at('u.json'))).rejects.toMatchObject({ code: 'EBUSY', syscall: 'rename' });
      await fsp.rename(at('t.json'), at('u.json'));
      expect(disk.fired).toEqual(['busy', 'outside']);
      expect(disk.readText('w.json')).toBe('theirs');
      expect(disk.disarm()).toEqual([]);
      await expect(fsp.copyFile(at('u.json'), at('v.json'))).rejects.toMatchObject({ code: 'ENOSYS' });
      expect(disk.violations).toEqual(['promises.copyFile is not simulated']);
    }));

  it('leaves other paths to the real disk until a run is armed, then refuses every one, and puts it back unmounted', async () => {
    const real = realpathSync.native;
    const codeOf = (f: () => unknown) => {
      try {
        f();
        return 'none';
      } catch (e) {
        return (e as { code?: string }).code;
      }
    };
    await withDisk(async (disk) => {
      expect(realpathSync.native).not.toBe(real);
      expect(statSync(tmpdir()).isDirectory()).toBe(true);
      expect(disk.violations).toEqual([]);
      disk.armed = true;
      expect(codeOf(() => statSync(tmpdir()))).toBe('EACCES');
      expect(codeOf(() => readFileSync('package.json'))).toBe('EACCES');
      expect(codeOf(() => realpathSync.native(tmpdir()))).toBe('EACCES');
      await expect(fsp.readFile(Buffer.from(tmpdir()))).rejects.toMatchObject({ code: 'EACCES' });
      disk.armed = false;
      expect(disk.violations).toEqual([
        `statSync outside the simulated disk: ${tmpdir()}`,
        'readFileSync outside the simulated disk: package.json',
        `realpathSync.native outside the simulated disk: ${tmpdir()}`,
        `promises.readFile outside the simulated disk: ${tmpdir()}`
      ]);
      await expect(fsp.readFile(join(disk.root, 'missing.json'))).rejects.toMatchObject({ code: 'ENOENT' });
    });
    expect(realpathSync.native).toBe(real);
  });
});

describe('a save stopped at each fault point', () => {
  it('a full disk before the journal leaves nothing of the save, and the next edit goes through', () =>
    scripted(async (sim) => {
      const before = sim.disk.readText(ABOUT_DOC);
      expect(await sim.step(0, { kind: 'edit', ops: [title(ABOUT, 'Full')], fault: 'journal-write' })).toMatchObject({
        outcome: 'write-failed',
        code: 'ENOSPC',
        kind: 'failed',
        fired: true
      });
      expect(sim.disk.readText(ABOUT_DOC)).toBe(before);
      expect(sim.session.saveFailure?.kind).toBe('failed');
      expect(await sim.step(1, { kind: 'edit', ops: [title(ABOUT, 'After')] })).toMatchObject({ outcome: 'applied' });
      expect(titleOf(sim, ABOUT_DOC)).toBe('After');
      expect(sim.session.saveFailure).toBeNull();
    }));

  it('a journal that never lands saves nothing more until a retry, and leaves the documents as they were', () =>
    scripted(async (sim) => {
      const before = sim.disk.readText(ABOUT_DOC);
      expect(await sim.step(0, { kind: 'edit', ops: [title(ABOUT, 'Lost')], fault: 'journal-rename' })).toMatchObject({
        outcome: 'write-failed',
        code: 'EIO',
        kind: 'blocked',
        fired: true
      });
      expect(sim.disk.read(JOURNAL)).toBeNull();
      expect(sim.disk.readText(ABOUT_DOC)).toBe(before);
      expect(await sim.step(1, { kind: 'edit', ops: [title(ABOUT, 'Blocked')] })).toMatchObject({
        outcome: 'save-blocked',
        code: 'CONFLICT'
      });
      expect(await sim.step(2, { kind: 'retry' })).toMatchObject({ outcome: 'retried' });
      expect(await sim.step(3, { kind: 'edit', ops: [title(ABOUT, 'Again')] })).toMatchObject({ outcome: 'applied' });
      expect(titleOf(sim, ABOUT_DOC)).toBe('Again');
    }));

  it('a journal in place whose folder cannot be flushed is not durable, and a retry finishes the save', () =>
    scripted(async (sim) => {
      const revision = sim.session.revision;
      expect(await sim.step(0, { kind: 'edit', ops: [title(ABOUT, 'Journaled')], fault: 'journal-flush' })).toMatchObject({
        outcome: 'not-durable',
        code: 'EIO',
        kind: 'unfinished',
        fired: true
      });
      expect(sim.disk.read(JOURNAL)).not.toBeNull();
      expect(titleOf(sim, ABOUT_DOC)).toBe('About');
      expect(sim.session.revision).toBe(revision);
      expect(sim.session.saveFailure?.kind).toBe('unfinished');
      expect(await sim.step(1, { kind: 'retry' })).toMatchObject({ outcome: 'retried' });
      expect(titleOf(sim, ABOUT_DOC)).toBe('Journaled');
      expect(sim.disk.read(JOURNAL)).toBeNull();
      expect(sim.session.saveFailure).toBeNull();
    }));

  it('the second of two documents failing leaves the first in place, unfinished, until a retry finishes both', () =>
    scripted(async (sim, home) => {
      const homeDoc = `siteorigin/pages/${home}.json`;
      const homeTitle = titleOf(sim, homeDoc);
      const revision = sim.session.revision;
      const steps = sim.history().entries.length;
      expect(await sim.step(0, { kind: 'edit', ops: [title(home, 'Home 2'), title(ABOUT, 'About 2')], fault: 'doc-rename' })).toMatchObject(
        {
          outcome: 'write-failed',
          code: 'EIO',
          kind: 'unfinished',
          fired: true
        }
      );
      expect([titleOf(sim, homeDoc), titleOf(sim, ABOUT_DOC)].sort()).toEqual(['About', 'Home 2']);
      expect(sim.session.revision).toBe(revision);
      expect(await sim.step(1, { kind: 'retry' })).toMatchObject({ outcome: 'retried' });
      expect([titleOf(sim, homeDoc), titleOf(sim, ABOUT_DOC)]).toEqual(['Home 2', 'About 2']);
      expect(sim.history().entries.length).toBe(steps + 1);
      // The finished save is in History, as one step: undoing it takes both documents back.
      expect(await sim.step(2, { kind: 'undo' })).toMatchObject({ outcome: 'undo-applied' });
      expect([titleOf(sim, homeDoc), titleOf(sim, ABOUT_DOC)]).toEqual([homeTitle, 'About']);
    }));

  it('the second of two documents failing, then the power going, is finished from the journal when the project reopens', () =>
    scripted(async (sim, home) => {
      const homeDoc = `siteorigin/pages/${home}.json`;
      const steps = sim.history().entries.length;
      const start = [sim.disk.readText(homeDoc), sim.disk.readText(ABOUT_DOC)];
      expect(await sim.step(0, { kind: 'edit', ops: [title(home, 'Home 2'), title(ABOUT, 'About 2')], fault: 'doc-rename' })).toMatchObject(
        { outcome: 'write-failed', kind: 'unfinished' }
      );
      const was = sim.session;
      expect(await sim.step(1, { kind: 'crash' })).toMatchObject({ outcome: 'recovered' });
      expect(sim.session).not.toBe(was);
      expect([titleOf(sim, homeDoc), titleOf(sim, ABOUT_DOC)]).toEqual(['Home 2', 'About 2']);
      expect(sim.session.state.pages[ABOUT].title).toBe('About 2');
      expect(sim.session.conflicts).toEqual([]);
      expect(sim.history().entries.length).toBe(steps + 1);
      expect(sim.disk.read(JOURNAL)).toBeNull();
      // The finished save is one step, and undoing it puts both documents back as they were, byte for byte.
      expect(await sim.step(2, { kind: 'undo' })).toMatchObject({ outcome: 'undo-applied' });
      expect([sim.disk.readText(homeDoc), sim.disk.readText(ABOUT_DOC)]).toEqual(start);
      expect(await sim.step(3, { kind: 'edit', ops: [title(ABOUT, 'After')] })).toMatchObject({ outcome: 'applied' });
    }));

  it('finishes a title edit joined to the page it made after a power loss, so one undo takes the page away', () =>
    scripted(async (sim) => {
      const id = 'pg_simnewx';
      const doc = `siteorigin/pages/${id}.json`;
      const steps = sim.history().entries.length;
      const make = { type: 'page.create', pageId: id, title: 'New', route: '/new/' } as EditOperation;
      expect(await sim.step(0, { kind: 'edit', ops: [make], coalesce: true })).toMatchObject({ outcome: 'applied' });
      expect(
        await sim.step(1, { kind: 'edit', ops: [title(id, 'Newer')], coalesce: true, wait: 1_000, fault: 'docs-flush' })
      ).toMatchObject({ outcome: 'not-durable', kind: 'landed' });
      expect(await sim.step(2, { kind: 'crash', wait: 0 })).toMatchObject({ outcome: 'recovered' });
      expect(sim.history().entries.length).toBe(steps + 1);
      expect(titleOf(sim, doc)).toBe('Newer');
      expect(await sim.step(3, { kind: 'undo' })).toMatchObject({ outcome: 'undo-applied' });
      expect(sim.disk.read(doc)).toBeNull();
      expect(sim.session.state.pages[id]).toBeUndefined();
    }));

  it('keeps the clock running through a power loss, so an edit after it is a step of its own', () =>
    scripted(async (sim) => {
      const steps = sim.history().entries.length;
      await sim.step(0, { kind: 'edit', ops: [title(ABOUT, 'Before')], coalesce: true });
      const time = Date.now();
      expect(await sim.step(1, { kind: 'crash', wait: 0 })).toMatchObject({ outcome: 'recovered' });
      expect(Date.now()).toBeGreaterThanOrEqual(time);
      await sim.step(2, { kind: 'edit', ops: [title(ABOUT, 'After')], coalesce: true });
      expect(sim.history().entries.length).toBe(steps + 2);
    }));

  it('documents in place whose folder cannot be flushed at the end have landed, but are not durable until a retry', () =>
    scripted(async (sim) => {
      const revision = sim.session.revision;
      expect(await sim.step(0, { kind: 'edit', ops: [title(ABOUT, 'Landed')], fault: 'docs-flush' })).toMatchObject({
        outcome: 'not-durable',
        code: 'EIO',
        kind: 'landed',
        fired: true
      });
      expect(titleOf(sim, ABOUT_DOC)).toBe('Landed');
      expect(sim.session.revision).toBe(revision + 1);
      expect(sim.disk.durableFiles().get(ABOUT_DOC)?.toString()).not.toBe(sim.disk.readText(ABOUT_DOC));
      expect(await sim.step(1, { kind: 'retry' })).toMatchObject({ outcome: 'retried' });
      expect(sim.disk.durableFiles().get(ABOUT_DOC)?.toString()).toBe(sim.disk.readText(ABOUT_DOC));
      expect(titleOf(sim, ABOUT_DOC)).toBe('Landed');
    }));

  it('a document busy for a moment is renamed again after a wait, and the save goes through', () =>
    scripted(async (sim) => {
      expect(await sim.step(0, { kind: 'edit', ops: [title(ABOUT, 'Waited')], fault: 'doc-busy' })).toMatchObject({
        outcome: 'applied',
        fired: true
      });
      expect(titleOf(sim, ABOUT_DOC)).toBe('Waited');
    }));
});

describe('an external edit racing a save', () => {
  it('saved while the rename waits to be tried again, it stays on disk and the save is a conflict', () =>
    scripted(async (sim) => {
      expect(await sim.step(0, { kind: 'edit', ops: [title(ABOUT, 'Mine')], fault: 'doc-busy-external' })).toMatchObject({
        outcome: 'conflict',
        code: 'CONFLICT',
        fired: true
      });
      expect(titleOf(sim, ABOUT_DOC)).toMatch(/^External \d+$/);
      expect(sim.disk.read(JOURNAL)).toBeNull();
      expect(await sim.step(1, { kind: 'notify' })).toMatchObject({ outcome: 'external-reloaded' });
      expect(sim.session.state.pages[ABOUT].title).toBe(titleOf(sim, ABOUT_DOC));
    }));

  it('saved just after the journal lands, it stops the save before any document is replaced', () =>
    scripted(async (sim, home) => {
      const homeBefore = sim.disk.readText(`siteorigin/pages/${home}.json`);
      expect(await sim.step(0, { kind: 'edit', ops: [title(ABOUT, 'Mine')], fault: 'external-after-journal' })).toMatchObject({
        outcome: 'conflict',
        fired: true
      });
      expect(titleOf(sim, ABOUT_DOC)).toMatch(/^External \d+$/);
      expect(sim.disk.readText(`siteorigin/pages/${home}.json`)).toBe(homeBefore);
      expect(sim.disk.read(JOURNAL)).toBeNull();
      expect(sim.session.saveFailure).toBeNull();
    }));

  /** A save of two documents raced by an external edit of the second, then retried: what each document holds. */
  async function raced(sim: Simulation, home: string) {
    const intended = new Map([
      [`siteorigin/pages/${home}.json`, 'Home 2'],
      [ABOUT_DOC, 'About 2']
    ]);
    const was = new Map([...intended.keys()].map((p) => [p, sim.disk.readText(p)!]));
    const rec = await sim.step(0, { kind: 'edit', ops: [title(home, 'Home 2'), title(ABOUT, 'About 2')], fault: 'external-between-docs' });
    expect(rec).toMatchObject({ outcome: 'conflict', kind: 'unfinished', fired: true });
    const [[path, text]] = [...sim.externals];
    const other = [...intended.keys()].find((p) => p !== path)!;
    expect(await sim.step(1, { kind: 'retry' })).toMatchObject({ outcome: 'retried' });
    // The retry finishes the save everywhere but the document saved meanwhile, which it holds in conflict.
    expect(sim.disk.readText(path)).toBe(text);
    expect(sim.disk.readText(other)).toBe(withTitle(was.get(other)!, intended.get(other)!));
    expect(sim.session.conflicts.find((c) => c.path === path)?.kind).toBe('canonical');
    return { path, text, mine: withTitle(was.get(path)!, intended.get(path)!) };
  }

  it('saved between two documents, it is never replaced: the retry holds it, and restoring puts the save back with a copy', () =>
    scripted(async (sim, home) => {
      const { path, text, mine } = await raced(sim, home);
      expect(await sim.step(2, { kind: 'resolve', path, choice: 'restore' })).toMatchObject({ outcome: 'conflict-resolved' });
      expect(sim.disk.readText(path)).toBe(mine);
      const kept = sim.savedCopies().filter((c) => c.path === path && c.side === 'external');
      expect(kept.map((c) => sim.disk.readText(c.file))).toEqual([text]);
      expect(sim.session.conflicts).toEqual([]);
      expect(await sim.step(3, { kind: 'edit', ops: [title(ABOUT, 'Settled')] })).toMatchObject({ outcome: 'applied' });
    }));

  it('saved between two documents and kept, it stays on disk and becomes what the session holds', () =>
    scripted(async (sim, home) => {
      const { path, text, mine } = await raced(sim, home);
      const steps = sim.history().entries.length;
      expect(await sim.step(2, { kind: 'resolve', path, choice: 'keep' })).toMatchObject({ outcome: 'conflict-resolved' });
      // Keeping it is a step of its own, which Undo can take back.
      expect(sim.history().entries.length).toBe(steps + 1);
      expect(sim.disk.readText(path)).toBe(text);
      expect(sim.memory().get(path)).toBe(text);
      // The session's own version is kept as a saved copy, byte for byte, before the external one takes its place.
      const kept = sim.savedCopies().filter((c) => c.path === path && c.side === 'builder');
      expect(kept.map((c) => sim.disk.readText(c.file))).toEqual([mine]);
      expect(sim.externals.size).toBe(0);
      expect(sim.session.conflicts).toEqual([]);
      // Undoing the choice puts the session's version back.
      expect(await sim.step(3, { kind: 'undo' })).toMatchObject({ outcome: 'undo-applied' });
      expect(sim.disk.readText(path)).toBe(mine);
      expect(await sim.step(4, { kind: 'edit', ops: [title(ABOUT, 'Settled')] })).toMatchObject({ outcome: 'applied' });
    }));
});

describe('edits, history and the lock', () => {
  it('refuses a whole batch when one of its operations reaches a locked node, applying none of it', () =>
    scripted(async (sim) => {
      const lock = { type: 'node.setLocked', owner: { kind: 'page', id: ABOUT }, nodeId: 'n_simtext', locked: true } as EditOperation;
      expect(await sim.step(0, { kind: 'edit', ops: [lock] })).toMatchObject({ outcome: 'applied' });
      const before = sim.disk.readText(ABOUT_DOC);
      const rename = { type: 'node.rename', owner: { kind: 'page', id: ABOUT }, nodeId: 'n_simtext', name: 'Renamed' } as EditOperation;
      expect(await sim.step(1, { kind: 'edit', ops: [title(ABOUT, 'Not saved'), rename] })).toMatchObject({ outcome: 'node-locked' });
      expect(sim.disk.readText(ABOUT_DOC)).toBe(before);
      const unlock = { ...lock, locked: false } as EditOperation;
      expect(await sim.step(2, { kind: 'edit', ops: [unlock, rename] })).toMatchObject({ outcome: 'applied' });
    }));

  it('undoes and redoes one entry at a time, back to the very bytes, and refuses a step there is not', () =>
    scripted(async (sim) => {
      const start = sim.disk.readText(ABOUT_DOC);
      expect(await sim.step(0, { kind: 'redo' })).toMatchObject({ outcome: 'undo-rejected' });
      expect(await sim.step(1, { kind: 'edit', ops: [title(ABOUT, 'One')] })).toMatchObject({ outcome: 'applied' });
      const one = sim.disk.readText(ABOUT_DOC);
      expect(await sim.step(2, { kind: 'undo' })).toMatchObject({ outcome: 'undo-applied' });
      expect(sim.disk.readText(ABOUT_DOC)).toBe(start);
      expect(await sim.step(3, { kind: 'redo' })).toMatchObject({ outcome: 'undo-applied' });
      expect(sim.disk.readText(ABOUT_DOC)).toBe(one);
      expect(await sim.step(4, { kind: 'external', path: ABOUT_DOC })).toMatchObject({ outcome: 'external-written' });
      expect(await sim.step(5, { kind: 'undo' })).toMatchObject({ outcome: 'undo-rejected', code: 'CONFLICT' });
    }));

  it('joins edits of one field made moments apart into one step, which one undo takes back', () =>
    scripted(async (sim) => {
      const start = sim.disk.readText(ABOUT_DOC);
      const steps = sim.history().entries.length;
      await sim.step(0, { kind: 'edit', ops: [title(ABOUT, 'Typing')], coalesce: true });
      await sim.step(1, { kind: 'edit', ops: [title(ABOUT, 'Typing more')], coalesce: true, wait: 3_999 });
      expect(titleOf(sim, ABOUT_DOC)).toBe('Typing more');
      expect(sim.history().entries.length).toBe(steps + 1);
      expect(await sim.step(2, { kind: 'undo' })).toMatchObject({ outcome: 'undo-applied' });
      expect(sim.disk.readText(ABOUT_DOC)).toBe(start);
      // Apart by more than History waits (four seconds), the same edits are two steps.
      await sim.step(3, { kind: 'edit', ops: [title(ABOUT, 'One')], coalesce: true });
      await sim.step(4, { kind: 'edit', ops: [title(ABOUT, 'Two')], coalesce: true, wait: 4_000 });
      expect(sim.history().entries.length).toBe(steps + 2);
    }));

  it('steps through several entries both ways, from inside History as well as at its ends', () =>
    scripted(async (sim) => {
      const titles = () => titleOf(sim, ABOUT_DOC);
      await sim.step(0, { kind: 'edit', ops: [title(ABOUT, 'One')] });
      await sim.step(1, { kind: 'edit', ops: [title(ABOUT, 'Two')] });
      const seen: Array<string | undefined> = [];
      for (const [i, kind] of (['undo', 'undo', 'redo', 'undo', 'redo', 'redo'] as const).entries()) {
        expect(await sim.step(2 + i, { kind })).toMatchObject({ outcome: 'undo-applied' });
        seen.push(titles());
      }
      expect(seen).toEqual(['One', 'About', 'One', 'About', 'One', 'Two']);
      expect(await sim.step(8, { kind: 'redo' })).toMatchObject({ outcome: 'undo-rejected' });
    }));

  it('keeps a second instance out, and once it takes the project over the first can save nothing', () =>
    scripted(async (sim) => {
      expect(await sim.step(0, { kind: 'contend' })).toMatchObject({ outcome: 'lock-contended' });
      const was = sim.session;
      expect(await sim.step(1, { kind: 'takeover' })).toMatchObject({ outcome: 'lock-taken', code: 'SCOPE_MISMATCH' });
      expect(sim.session).not.toBe(was);
      expect(await sim.step(2, { kind: 'edit', ops: [title(ABOUT, 'New owner')] })).toMatchObject({ outcome: 'applied' });
      expect(titleOf(sim, ABOUT_DOC)).toBe('New owner');
    }));
});

describe("a run's environment", () => {
  it('is put back whatever happens to the run: finished, failed part-way, or unable to start', async () => {
    const host = hostname();
    const bytes = randomBytes;
    const real = realpathSync.native;
    const unchanged = () => {
      expect(hostname()).toBe(host);
      expect(randomBytes).toBe(bytes);
      expect(realpathSync.native).toBe(real);
      expect(vi.isFakeTimers()).toBe(false);
    };
    await simulate(1, 3);
    unchanged();
    await expect(
      simulate(1, 0, async () => {
        throw new Error('part-way');
      })
    ).rejects.toThrow('part-way');
    unchanged();
    const other = new VirtualDisk(resolve('/siteorigin-sim/in-the-way'));
    other.makeFolder('');
    const unmount = mount(other);
    try {
      await expect(simulate(1, 3)).rejects.toThrow(/already mounted/);
    } finally {
      unmount();
    }
    unchanged();
  });
});

describe('seeded runs', () => {
  it('give the same trace for the same seed, whatever ran before', async () => {
    const first = await simulate(11, 40);
    await simulate(12, 40);
    const again = await simulate(11, 40);
    expect(again.trace).toEqual(first.trace);
    expect(again.digest).toBe(first.digest);
    expect((await simulate(12, 40)).digest).not.toBe(first.digest);
  });

  it('give the pinned digest for the pinned seed on every machine', async () => {
    const run = await simulate(PINNED.seed, PINNED.steps);
    expect(run.digest, `Seed ${PINNED.seed}'s trace:\n${run.trace.join('\n')}`).toBe(PINNED.digest);
  });

  it('keep every invariant and reach every outcome class across a few seeds', async () => {
    const reached = new Set<string>();
    for (const seed of [2, 3, 4]) {
      const run = await simulate(seed, 80);
      for (const [outcome, n] of Object.entries(run.counts)) if (n) reached.add(outcome);
    }
    expect(REQUIRED_OUTCOMES.filter((o) => !reached.has(o))).toEqual([]);
  });
});
