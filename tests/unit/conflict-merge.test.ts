/**
 * Settling a file conflict with the two versions merged difference by difference (#4624): the merged file is written
 * only over the file on disk that was compared, only once the project is still valid with it, and both versions it
 * replaces are kept under Saved copies.
 */
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createStarterState } from '@catalogue/starters';
import { ProjectSession } from '../../src/main/project/session';
import { sha, toJson } from '../../src/main/project/fsutil';
import { MERGE_LIMIT } from '../../src/main/project/session-conflicts';

const dirs: string[] = [];
const sessions: ProjectSession[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  for (const s of sessions.splice(0)) await s.close().catch(() => undefined);
  dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true }));
});

const SITE = 'siteorigin/site.json';
const bytes = (dir: string, rel: string) => readFileSync(join(dir, rel));
const text = (dir: string, rel: string) => readFileSync(join(dir, rel), 'utf8');

async function make() {
  const dir = mkdtempSync(join(tmpdir(), 'so-merge-'));
  dirs.push(dir);
  const s = await ProjectSession.create(dir, createStarterState('business', 'Persist', false));
  sessions.push(s);
  return { dir, s };
}

/** An AI run that renamed the site (and added a page), with site.json then edited outside the app, rolled back. */
async function heldSite(addPage = false) {
  const { dir, s } = await make();
  await s.beginRun('run_a');
  const ops = [{ type: 'site.update' as const, name: 'AI name' }, ...(addPage ? [{ type: 'page.create' as const, title: 'AI page' }] : [])];
  expect((await s.apply({ operations: ops }, { label: 'AI', source: 'ai', runId: 'run_a', history: false })).ok).toBe(true);
  const site = JSON.parse(text(dir, SITE));
  site.description = 'Edited in another editor';
  writeFileSync(join(dir, SITE), toJson(site));
  await s.abortRun();
  expect(s.conflicts).toEqual([expect.objectContaining({ path: SITE, kind: 'canonical' })]);
  return { dir, s };
}

/** Builder's version of site.json with a description of its own, laid out as no save of the app's would be. */
function mergedSite(s: ProjectSession, description: string) {
  const site = JSON.parse((s as unknown as { pending: Map<string, string> }).pending.get(SITE)!);
  site.description = description;
  return JSON.stringify(site, null, 4).replace(/\n/g, '\r\n') + '\r\n';
}

describe('merging a conflict difference by difference (#4624)', () => {
  it('writes the merged file exactly, keeps both versions it replaced, and is a step Undo takes back', async () => {
    const { dir, s } = await heldSite();
    const disk = bytes(dir, SITE);
    const builder = (s as unknown as { pending: Map<string, string> }).pending.get(SITE)!;
    const content = mergedSite(s, 'Merged by hand');
    const r = await s.resolveConflict(SITE, 'merge', { expect: sha(disk), content });
    expect(r).toEqual({ ok: true });
    expect(text(dir, SITE)).toBe(content);
    expect(s.state.site.description).toBe('Merged by hand');
    expect(s.state.site.name).toBe('Persist');
    expect(s.conflicts).toEqual([]);
    // The file on disk, SiteOrigin Builder's version and what the AI request tried to save, each kept as it was.
    const copies = s.savedCopies.filter((c) => c.path === SITE);
    expect(copies.map((c) => c.side).sort()).toEqual(['attempted', 'builder', 'external']);
    expect(bytes(dir, copies.find((c) => c.side === 'external')!.file).equals(disk)).toBe(true);
    expect(text(dir, copies.find((c) => c.side === 'builder')!.file)).toBe(builder);
    expect(s.historyInfo().undoLabel).toBe('Merge external change');
    // The watch telling of the merge's own write reads it as the project already holds it: nothing new.
    const revision = s.revision;
    expect(await s.reloadChanged([SITE])).toEqual({ ok: true });
    expect(s.conflicts).toEqual([]);
    expect(s.revision).toBe(revision);
    expect(s.historyInfo().undoLabel).toBe('Merge external change');
    expect((await s.undo()).ok).toBe(true);
    expect(s.state.site.description).not.toBe('Merged by hand');
    expect((await s.redo()).ok).toBe(true);
    expect(s.state.site.description).toBe('Merged by hand');
    expect((await s.apply({ operations: [{ type: 'site.update', name: 'After' }] }, { label: 'x' })).ok).toBe(true);
  });

  it('refuses a file on disk that is no longer the one compared, and changes nothing', async () => {
    const { dir, s } = await heldSite();
    const compared = bytes(dir, SITE);
    const site = JSON.parse(compared.toString('utf8'));
    site.description = 'Saved again in the other editor';
    writeFileSync(join(dir, SITE), toJson(site));
    const r = await s.resolveConflict(SITE, 'merge', { expect: sha(compared), content: mergedSite(s, 'Merged') });
    expect(r).toMatchObject({ ok: false, changed: true });
    expect(r.message).toMatch(/changed since you compared/);
    expect(JSON.parse(text(dir, SITE)).description).toBe('Saved again in the other editor');
    expect(s.conflicts.map((c) => c.path)).toEqual([SITE]);
    expect(s.savedCopies.filter((c) => c.path === SITE && c.side !== 'attempted')).toEqual([]);
  });

  it('never replaces a file saved again while the versions it replaces were being kept', async () => {
    const { dir, s } = await heldSite();
    const compared = bytes(dir, SITE);
    const late = toJson({ ...JSON.parse(compared.toString('utf8')), description: 'Saved again meanwhile' });
    const host = s as unknown as { saveCopy: (...args: unknown[]) => Promise<void> };
    const saveCopy = host.saveCopy.bind(s);
    vi.spyOn(host, 'saveCopy').mockImplementation(async (...args: unknown[]) => {
      await saveCopy(...args);
      if (args[2] === 'builder') writeFileSync(join(dir, SITE), late);
    });
    const r = await s.resolveConflict(SITE, 'merge', { expect: sha(compared), content: mergedSite(s, 'Merged') });
    expect(r).toMatchObject({ ok: false, changed: true });
    expect(text(dir, SITE)).toBe(late);
    expect(s.conflicts.map((c) => c.path)).toEqual([SITE]);
    // What it would have replaced is kept all the same, the compared file among it.
    const external = s.savedCopies.find((c) => c.path === SITE && c.side === 'external')!;
    expect(bytes(dir, external.file).equals(compared)).toBe(true);
  });

  it('refuses a merged file that is not valid JSON, or that leaves the site inconsistent, and writes nothing', async () => {
    const { dir, s } = await heldSite(true);
    const disk = bytes(dir, SITE);
    const broken = await s.resolveConflict(SITE, 'merge', { expect: sha(disk), content: '{ "name": "Persist",\n' });
    expect(broken.ok).toBe(false);
    expect(broken.message).toMatch(/merged version of siteorigin\/site\.json could not be read/);
    // The disk's page order names the AI page the rollback removed: merged in, it names a page with no file.
    const inconsistent = await s.resolveConflict(SITE, 'merge', { expect: sha(disk), content: disk.toString('utf8') });
    expect(inconsistent.ok).toBe(false);
    expect(inconsistent.message).toMatch(/Using the merged version of siteorigin\/site\.json would leave the site inconsistent/);
    expect(bytes(dir, SITE).equals(disk)).toBe(true);
    expect(s.conflicts.map((c) => c.path)).toEqual([SITE]);
    expect(s.savedCopies.filter((c) => c.path === SITE && c.side !== 'attempted')).toEqual([]);
  });

  it('refuses a merge without the digest of the file compared, or with no file to write', async () => {
    const { dir, s } = await heldSite();
    const disk = bytes(dir, SITE);
    expect((await s.resolveConflict(SITE, 'merge', { content: mergedSite(s, 'Merged') })).ok).toBe(false);
    expect((await s.resolveConflict(SITE, 'merge', { expect: sha(disk) })).ok).toBe(false);
    expect(await s.resolveConflict(SITE, 'merge', { expect: sha(disk), content: '{}\u0000' })).toEqual({
      ok: false,
      message: 'Choose which version of each difference to keep.'
    });
    expect((await s.resolveConflict(SITE, 'merge', { expect: sha(disk), content: ' '.repeat(MERGE_LIMIT + 1) })).message).toBe(
      'Choose which version of each difference to keep.'
    );
    expect(bytes(dir, SITE).equals(disk)).toBe(true);
    expect(s.conflicts.map((c) => c.path)).toEqual([SITE]);
  });

  it('settles whole a file on disk that is not text, or a link, whatever was compared', async () => {
    const { dir, s } = await heldSite();
    const content = mergedSite(s, 'Merged');
    const binary = Buffer.from([0x7b, 0x7d, 0x00, 0xff]);
    writeFileSync(join(dir, SITE), binary);
    expect(await s.resolveConflict(SITE, 'merge', { expect: sha(binary), content })).toEqual({
      ok: false,
      message: `${SITE} can’t be merged difference by difference. Use one version whole.`
    });
    expect(bytes(dir, SITE).equals(binary)).toBe(true);
    // A link to another of the project's files would write that file, never checked as this one.
    const other = 'siteorigin/tokens.json';
    unlinkSync(join(dir, SITE));
    symlinkSync(join(dir, other), join(dir, SITE));
    const tokens = bytes(dir, other);
    expect((await s.resolveConflict(SITE, 'merge', { expect: sha(tokens), content })).message).toBe(
      `${SITE} is a link to another file, so it can’t be merged. Use one version whole.`
    );
    expect(bytes(dir, other).equals(tokens)).toBe(true);
    expect(s.conflicts.map((c) => c.path)).toEqual([SITE]);
  });

  it('refuses to merge a generated file, which is only ever restored', async () => {
    const { dir, s } = await make();
    const rel = 'src/routes/+page.svelte';
    const edited = `${text(dir, rel)}\n<!-- edited by hand -->\n`;
    writeFileSync(join(dir, rel), edited);
    await s.checkGeneratedFiles([rel]);
    expect(s.conflicts).toContainEqual(expect.objectContaining({ path: rel, kind: 'generated' }));
    const r = await s.resolveConflict(rel, 'merge', { expect: sha(Buffer.from(edited)), content: '<p>Merged</p>\n' });
    expect(r).toEqual({
      ok: false,
      message: 'A generated file can’t be merged. Restore it, then make your edits in the page or a code component.'
    });
    expect(text(dir, rel)).toBe(edited);
  });

  it('merges a code component’s Svelte file only when the merged code passes its check', async () => {
    const { dir, s } = await make();
    const made = await s.apply(
      { operations: [{ type: 'component.createCode', name: 'Two Columns', source: '<p>Two columns</p>\n' }] },
      { label: 'Add Two Columns' }
    );
    expect(made.ok).toBe(true);
    const def = Object.values(s.state.components).find((d) => d.name === 'Two Columns')!;
    const path = def.sourcePath!;
    await s.beginRun('run_c');
    const update = { type: 'component.updateSource' as const, definitionId: def.id, source: '<p>AI columns</p>\n' };
    expect((await s.apply({ operations: [update] }, { label: 'AI', source: 'ai', runId: 'run_c', history: false })).ok).toBe(true);
    writeFileSync(join(dir, path), '<p>Two columns</p>\n<p>Edited outside</p>\n');
    await s.abortRun();
    expect(s.conflicts.map((c) => c.path)).toEqual([path]);
    const disk = bytes(dir, path);
    const bad = await s.resolveConflict(path, 'merge', { expect: sha(disk), content: '<p>Two columns</p>\n{#if}\n' });
    expect(bad.ok).toBe(false);
    expect(bad.message).toMatch(/merged code for "Two Columns" has problems/);
    expect(bytes(dir, path).equals(disk)).toBe(true);
    const content = '<p>Two columns</p>\n<p>Merged</p>\n';
    expect(await s.resolveConflict(path, 'merge', { expect: sha(disk), content })).toEqual({ ok: true });
    expect(text(dir, path)).toBe(content);
    expect(s.state.components[def.id].source).toBe(content);
    expect(s.conflicts).toEqual([]);
    expect(readdirSync(join(dir, '.siteorigin/recovery')).some((f) => f.endsWith('.external'))).toBe(true);
    expect(existsSync(join(dir, path))).toBe(true);
  });
});
