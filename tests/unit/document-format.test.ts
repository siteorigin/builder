/**
 * One document format: nothing upgrades a document of any other. Whatever holds one is refused, naming both formats,
 * and nothing is converted, replayed or half opened.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative, sep } from 'node:path';
import { SCHEMA_VERSION, type InstanceNode, type ProjectState } from '@shared/types';
import type { EditOperation } from '@shared/ops';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@engine/apply';
import { installComponent, makeInstance } from '@engine/install';
import { foreignDocument, readState } from '../../src/main/project/documents';
import { ProjectSession } from '../../src/main/project/session';
import { syncProject } from '../../src/main/sources/standalone';
import { sha, toJson } from '../../src/main/project/fsutil';

const dirs: string[] = [];
const open: ProjectSession[] = [];
afterEach(async () => {
  for (const s of open.splice(0)) await s.close().catch(() => undefined);
  dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true }));
});

/** A project holding every kind of versioned document. */
function everything(): ProjectState {
  return applyOperations(createStarterState('business', 'Test Studio', false), [
    { type: 'brief.update', notes: 'Notes' },
    { type: 'task.add', taskId: 'task_abcdefgh', title: 'Finish' },
    { type: 'collection.create', collectionId: 'posts' },
    { type: 'entry.create', collectionId: 'posts', entryId: 'en_spring', title: 'Spring', publishedAt: '2026-03-02', draft: false },
    { type: 'collection.create', collectionId: 'team', name: 'Team' },
    { type: 'source.upsert', sourceId: 'crew', name: 'Crew API', adapter: 'rest', collectionId: 'team', config: { url: 'http://127.0.0.1:1/v1/crew', itemsPath: 'data' }, mapping: { externalId: 'id', title: 'name' } }
  ] as EditOperation[]).state;
}

/** A closed project on disk holding `state`. */
async function project(state: ProjectState = everything()): Promise<string> {
  const dir = mkdtempSync(join(tmpdir(), 'so-format-'));
  dirs.push(dir);
  await (await ProjectSession.create(dir, state)).close();
  return dir;
}
async function session(dir: string, id = 'test') {
  const s = await ProjectSession.open(dir, id);
  open.push(s);
  return s;
}
const read = (dir: string, rel: string) => JSON.parse(readFileSync(join(dir, rel), 'utf8'));
const write = (dir: string, rel: string, v: unknown) => writeFileSync(join(dir, rel), toJson(v));
const stamp = (dir: string, rel: string, schemaVersion: unknown) => write(dir, rel, { ...read(dir, rel), schemaVersion });

/** Every file under a folder with its text, for proving that nothing was written. */
function tree(dir: string): Record<string, string> {
  const out: Record<string, string> = {};
  const walk = (d: string) => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const p = join(d, e.name);
      if (e.isDirectory()) walk(p);
      else out[relative(dir, p).split(sep).join('/')] = readFileSync(p, 'utf8');
    }
  };
  walk(dir);
  return out;
}

const refusal = (path: string, found: number) => `${path} is in format ${found}, from ${found > SCHEMA_VERSION ? 'a newer' : 'an older'} version of SiteOrigin Builder. This version reads only format ${SCHEMA_VERSION}.`;
const HOME = (dir: string) => `siteorigin/pages/${read(dir, 'siteorigin/site.json').homePageId}.json`;

describe('a project of another document format', () => {
  it('is refused for any one of its documents, older or newer, with nothing written', async () => {
    const dir = await project();
    const stored = Object.keys(tree(dir)).filter((p) => p === 'siteorigin.project.json' || (p.startsWith('siteorigin/') && p.endsWith('.json') && p !== 'siteorigin/generated-manifest.json'));
    // Every kind there is: the manifest, the five site documents, pages, components, collections, entries, sources.
    for (const kind of ['siteorigin.project.json', 'siteorigin/site.json', 'siteorigin/tokens.json', 'siteorigin/assets.json', 'siteorigin/theme-lock.json', 'siteorigin/brief.json', 'siteorigin/tasks.json', 'siteorigin/collections/posts/collection.json', 'siteorigin/collections/posts/entries/en_spring.json', 'siteorigin/sources/crew/source.json']) expect(stored, kind).toContain(kind);
    const samples = [...stored.filter((p) => !p.startsWith('siteorigin/pages/') && !p.startsWith('siteorigin/components/')), HOME(dir), stored.find((p) => p.startsWith('siteorigin/components/'))!];
    for (const [i, rel] of samples.entries()) {
      const original = readFileSync(join(dir, rel), 'utf8');
      const found = i % 2 ? SCHEMA_VERSION + 1 : SCHEMA_VERSION - 1;
      stamp(dir, rel, found);
      const before = tree(dir);
      await expect(ProjectSession.open(dir, 'app'), rel).rejects.toThrow(refusal(rel, found));
      // Not even for inspection, and not by the plain read.
      await expect(ProjectSession.openReadOnly(dir, { reason: 'Locked elsewhere.', canUnlock: true }), rel).rejects.toThrow(refusal(rel, found));
      await expect(readState(dir), rel).rejects.toThrow(refusal(rel, found));
      expect(tree(dir), rel).toEqual(before);
      writeFileSync(join(dir, rel), original);
    }
    expect((await session(dir)).state.manifest.schemaVersion).toBe(SCHEMA_VERSION);
  }, 60_000);

  it('never takes a document that names no format for an older one: it is damaged', async () => {
    const dir = await project();
    for (const rel of ['siteorigin/site.json', 'siteorigin/brief.json', HOME(dir)]) {
      const original = readFileSync(join(dir, rel), 'utf8');
      const doc = read(dir, rel);
      delete doc.schemaVersion;
      write(dir, rel, doc);
      const before = readFileSync(join(dir, rel), 'utf8');
      await expect(ProjectSession.open(dir, 'app'), rel).rejects.toThrow(/has no schema version/);
      expect(readFileSync(join(dir, rel), 'utf8'), rel).toBe(before);
      writeFileSync(join(dir, rel), original);
    }
  });

  it('is named by its format even when a broken file sorts before the document that says it', async () => {
    const dir = await project();
    writeFileSync(join(dir, 'siteorigin/assets.json'), '{ broken');
    stamp(dir, 'siteorigin/tokens.json', SCHEMA_VERSION - 1);
    expect(await foreignDocument(dir)).toEqual({ path: 'siteorigin/tokens.json', version: SCHEMA_VERSION - 1 });
    await expect(ProjectSession.open(dir, 'app')).rejects.toThrow(refusal('siteorigin/tokens.json', SCHEMA_VERSION - 1));
  });

  it('does not load a file put back from another format while the project is open, and keeps what it holds', async () => {
    const dir = await project();
    const s = await session(dir);
    const rel = HOME(dir);
    const loaded = toJson(s.state);
    stamp(dir, rel, SCHEMA_VERSION - 1);
    const stored = readFileSync(join(dir, rel), 'utf8');
    const r = await s.reloadFromDisk();
    expect(r.ok).toBe(false);
    expect(r.message).toContain(refusal(rel, SCHEMA_VERSION - 1));
    expect(toJson(s.state)).toBe(loaded);
    expect(readFileSync(join(dir, rel), 'utf8')).toBe(stored);
  });

  it('does not replay an unfinished save of another format', async () => {
    for (const found of [SCHEMA_VERSION - 1, SCHEMA_VERSION + 1]) {
      const dir = await project();
      mkdirSync(join(dir, '.siteorigin'), { recursive: true });
      write(dir, '.siteorigin/journal.json', { schemaVersion: found, writes: [], deletes: [] });
      const before = tree(dir);
      await expect(ProjectSession.open(dir, 'app'), String(found)).rejects.toThrow(new RegExp(`unfinished save is in format ${found}`));
      expect(tree(dir)).toEqual(before);
    }
  });

  it('does not roll an interrupted AI run back to documents of another format', async () => {
    const dir = await project();
    const rel = HOME(dir);
    // The run deleted the page and stopped; the project's files were then put back by hand, without that page.
    const body = toJson({ ...read(dir, rel), schemaVersion: SCHEMA_VERSION - 1 });
    const blob = sha(body);
    mkdirSync(join(dir, '.siteorigin/history/blobs'), { recursive: true });
    mkdirSync(join(dir, '.siteorigin/sessions'), { recursive: true });
    writeFileSync(join(dir, `.siteorigin/history/blobs/${blob}.json`), body);
    write(dir, '.siteorigin/sessions/active-run.json', { id: 'run1', paths: { [rel]: { before: blob, after: null, written: [null] } } });
    rmSync(join(dir, rel));
    const before = tree(dir);
    await expect(ProjectSession.open(dir, 'app')).rejects.toThrow(new RegExp(`unfinished AI change to ${rel} is in format ${SCHEMA_VERSION - 1}`));
    expect(existsSync(join(dir, rel))).toBe(false);
    expect(tree(dir)).toEqual(before);
  });

  it('keeps no undo step of another format', async () => {
    const dir = await project();
    const first = await session(dir);
    expect((await first.apply({ operations: [{ type: 'site.update', name: 'Renamed' }] }, { label: 'rename' })).ok).toBe(true);
    await first.close();
    open.splice(0);
    stamp(dir, '.siteorigin/history/history.json', SCHEMA_VERSION - 1);
    const s = await session(dir, 'again');
    expect(s.historyInfo().canUndo).toBe(false);
    expect((await s.undo()).ok).toBe(false);
  });

  it('does not restore a version saved in another format', async () => {
    const dir = await project();
    const s = await session(dir);
    const saved = await s.saveVersion('April');
    expect(saved.ok).toBe(true);
    (s as unknown as { versions: { versions: Array<{ schemaVersion: number }> } }).versions.versions[0].schemaVersion = SCHEMA_VERSION - 1;
    const r = await s.restoreVersion(saved.id!, s.revision);
    expect(r).toMatchObject({ ok: false, message: refusal('“April”', SCHEMA_VERSION - 1) });
  });

  it('is not synced from its sources', async () => {
    const dir = await project();
    stamp(dir, 'siteorigin/assets.json', SCHEMA_VERSION - 1);
    const before = tree(dir);
    const runner = (() => {
      throw new Error('No source is read.');
    }) as never;
    await expect(syncProject(dir, { env: {}, runner })).rejects.toThrow(refusal('siteorigin/assets.json', SCHEMA_VERSION - 1));
    expect(tree(dir)).toEqual(before);
  });
});

describe('a component put back from an older copy of the same format', () => {
  const GRID = 'siteorigin/components/foundation.features.grid/component.json';
  /** A project whose page chose four columns for its cards. */
  async function chosen() {
    const state = createStarterState('business', 'Test Studio', false);
    const home = state.pages[state.site.homePageId];
    const node = makeInstance(state.components[installComponent(state, 'features.grid')], {}, { layout: 'four-columns' });
    home.nodes[node.id] = node;
    home.rootIds.push(node.id);
    const dir = await project(state);
    return { dir, node: node.id, page: HOME(dir) };
  }
  const lacking = (dir: string, option: string) => {
    const def = read(dir, GRID);
    delete def.variantAxes.layout.options[option];
    write(dir, GRID, def);
  };

  it('is refused when it lacks an option a placement chose, and loads when nobody chose it (#103)', async () => {
    const { dir, node, page } = await chosen();
    const s = await session(dir);
    const loaded = toJson(s.state);
    const pageBytes = readFileSync(join(dir, page), 'utf8');
    const whole = readFileSync(join(dir, GRID), 'utf8');
    lacking(dir, 'four-columns');
    const r = await s.reloadFromDisk();
    expect(r.ok).toBe(false);
    expect(r.message).toMatch(/uses the layout “four-columns” of “.+”, which the changed component no longer has/);
    expect(toJson(s.state)).toBe(loaded);
    expect(readFileSync(join(dir, page), 'utf8')).toBe(pageBytes);
    writeFileSync(join(dir, GRID), whole);
    lacking(dir, 'two-columns');
    expect((await s.reloadFromDisk()).ok).toBe(true);
    // And a page that changes its own choice takes the component that no longer has the old one.
    const doc = read(dir, page);
    doc.nodes[node].variants = { layout: 'default' };
    write(dir, page, doc);
    lacking(dir, 'four-columns');
    expect((await s.reloadFromDisk()).ok).toBe(true);
    expect((s.state.pages[s.state.site.homePageId].nodes[node] as InstanceNode).variants).toEqual({ layout: 'default' });
  });

  it('opens when it was put back while the project was closed, keeping the page’s choice (#103)', async () => {
    const { dir, node } = await chosen();
    lacking(dir, 'four-columns');
    const s = await session(dir);
    expect((s.state.pages[s.state.site.homePageId].nodes[node] as InstanceNode).variants).toEqual({ layout: 'four-columns' });
    expect(s.diagnostics().some((d) => /four-columns/.test(d.message))).toBe(true);
  });
});

describe('a hold that was settled while the app was closed', () => {
  it('is forgotten', async () => {
    const dir = await project();
    const body = readFileSync(join(dir, 'siteorigin/site.json'), 'utf8');
    const blob = sha(body);
    mkdirSync(join(dir, '.siteorigin/history/blobs'), { recursive: true });
    writeFileSync(join(dir, `.siteorigin/history/blobs/${blob}.json`), body);
    write(dir, '.siteorigin/conflicts.json', { conflicts: [{ path: 'siteorigin/site.json', reason: 'Changed outside.', builder: blob }] });
    const s = await session(dir);
    expect(s.conflicts).toEqual([]);
    expect(existsSync(join(dir, '.siteorigin/conflicts.json'))).toBe(false);
  });
});
