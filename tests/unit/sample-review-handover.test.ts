/**
 * Sample content an author reviewed and kept goes with an editable project export (#6374): whoever opens it is asked
 * only about what was not reviewed, and nothing else of the author's workspace goes with it.
 */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { partOf } from './controller-parts';

const env = vi.hoisted(() => ({ userData: '' }));
vi.mock('electron', () => ({
  app: { isPackaged: false, getPath: () => env.userData, getVersion: () => '0.0.0', getAppPath: () => process.cwd() },
  BrowserWindow: class {},
  shell: { showItemInFolder: () => undefined },
  nativeImage: { createFromPath: () => ({ isEmpty: () => true }) },
  dialog: { showOpenDialog: async () => ({ canceled: true, filePaths: [] }), showSaveDialog: async () => ({ canceled: true }) },
  utilityProcess: { fork: () => undefined }
}));

const { Controller } = await import('../../src/main/controller');
const { ProjectSession } = await import('../../src/main/project/session');
const { copyProjectSource, projectInventory } = await import('../../src/main/export');
const { heldSampleReviews, SAMPLE_REVIEWS_FILE } = await import('../../src/main/project/held-sample-reviews');
const { readProjectZip, unpackProject } = await import('../../src/main/unzip');
const { createStarterState } = await import('@catalogue/starters');
const { isSampleFinding, keptSampleKey } = await import('@pipeline/sample-content');

type C = InstanceType<typeof Controller>;
const dirs: string[] = [];
const controllers: C[] = [];
const temp = (name: string) => {
  const d = realpathSync(mkdtempSync(join(tmpdir(), `so-reviews-${name}-`)));
  dirs.push(d);
  return d;
};
beforeEach(() => {
  env.userData = temp('userdata');
});
afterEach(async () => {
  for (const c of controllers.splice(0)) await c.close();
  dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true }));
});

async function open(dir: string): Promise<C> {
  const c = new Controller(() => null);
  c.send = () => undefined;
  partOf(c, 'runtime').startRuntime = async () => undefined;
  controllers.push(c);
  expect((await c.trustAndOpen(dir)).ok).toBe(true);
  await vi.waitFor(() => expect(c.snapshot()).not.toBeNull());
  await c.startingVersion;
  return c;
}
async function project(): Promise<string> {
  const dir = temp('project');
  await (await ProjectSession.create(dir, createStarterState('business', 'Bookshop', false))).close();
  return dir;
}
/** The sample content Project health names, by key. */
const named = (c: C) => c.snapshot()!.diagnostics.filter(isSampleFinding).map(keptSampleKey).sort();
const keep = (c: C, keptSampleContent: string[]) => c.saveLocalState({ keptSampleContent }, c.snapshot()!.workspaceKey);
const workspace = (dir: string) => JSON.parse(readFileSync(join(dir, '.siteorigin', 'workspace.json'), 'utf8'));
const held = (dir: string) => join(dir, SAMPLE_REVIEWS_FILE);

/** A project handed over in a folder, its sender having kept all the sample content but the first item. */
async function handedOver(): Promise<{ out: string; kept: string[]; left: string }> {
  const c = await open(await project());
  const [left, ...kept] = named(c);
  expect(kept.length).toBeGreaterThan(1);
  keep(c, kept);
  const out = join(temp('out'), 'handover');
  expect(await c.exportSourceTo(out, 'folder')).toMatchObject({ ok: true });
  await c.close();
  return { out, kept, left };
}

describe('sample content kept, in a project handed over (#6374)', () => {
  it.each([
    ['zip', false],
    ['folder', false],
    ['folder', true]
  ] as const)('stays off the recipient’s list, and only that [%s, published content only: %s]', async (format, publishedOnly) => {
    const c = await open(await project());
    const [left, ...kept] = named(c);
    const gone = keptSampleKey({ code: 'SAMPLE_STARTER_COPY', owner: { kind: 'page', id: 'pg_deleted' }, site: '{"kind":"element"}' });
    c.saveLocalState({ chatDrafts: { c_one: 'Between us' }, keptSampleContent: [...kept, gone] }, c.snapshot()!.workspaceKey);
    const out = join(temp('out'), format === 'zip' ? 'handover.zip' : 'handover');
    expect(await c.exportSourceTo(out, format, undefined, { publishedOnly })).toMatchObject({ ok: true });
    // The sender's own folder never holds the file.
    expect(existsSync(held(c.session!.dir))).toBe(false);
    await c.close();
    let received = out;
    if (format === 'zip') {
      const zip = await readProjectZip(out);
      if (zip.kind !== 'project') throw new Error('not a project ZIP');
      received = await unpackProject(out, zip, temp('received'), 'handover');
    }
    // What was kept and is still there, and nothing more of the sender's workspace.
    expect(JSON.parse(readFileSync(held(received), 'utf8'))).toEqual({ schemaVersion: expect.any(Number), kept });
    expect(existsSync(join(received, '.siteorigin'))).toBe(false);

    const client = await open(received);
    expect(named(client)).toEqual([left]);
    expect(client.snapshot()!.localState.keptSampleContent).toEqual(kept);
    await client.flushLocalState();
    expect(existsSync(held(received))).toBe(false);
    expect(workspace(received).keptSampleContent).toEqual(kept);
    await client.close();
    expect(named(await open(received))).toEqual([left]);
  });

  it('leaves the same sample open for review wherever it is added later', async () => {
    const { out, left, kept } = await handedOver();
    const c = await open(out);
    // A section holding sample content that was kept, its design placed a second time.
    const found = kept
      .map((key) => /^SAMPLE_DEFAULT\|page:(\w+)\|.*"nodeId":"(\w+)"/.exec(key))
      .map((m) => m && { id: m[1], node: c.session!.state.pages[m[1]].nodes[m[2]] })
      .find((f) => f?.node.kind === 'instance');
    if (found?.node.kind !== 'instance') throw new Error('no kept sample in a placed design');
    const before = new Set(Object.keys(c.session!.state.pages[found.id].nodes));
    const r = await c.apply({
      operations: [
        { type: 'node.insert', newNodeId: 'n_second', owner: { kind: 'page', id: found.id }, definitionId: found.node.definitionId }
      ]
    });
    expect(r).toMatchObject({ ok: true });
    const added = named(c).filter((k) => k !== left);
    expect(added.length).toBeGreaterThan(0);
    // Each in the section just added: what was kept in the first one stays kept.
    expect(added.filter((k) => before.has(/"nodeId":"(\w+)"/.exec(k)?.[1] ?? ''))).toEqual([]);
  });

  it.each([false, true])('says nothing of a page that is a draft now [published content only: %s]', async (publishedOnly) => {
    const c = await open(await project());
    const home = { kind: 'page' as const, id: c.session!.state.site.homePageId };
    const placed = Object.values(c.session!.state.pages[home.id].nodes).flatMap((n) => (n.kind === 'instance' ? [n.definitionId] : []));
    const r = await c.apply({
      operations: [
        { type: 'page.create', pageId: 'pg_later', title: 'Later', route: '/later/' },
        ...placed.map((definitionId, i) => ({
          type: 'node.insert' as const,
          newNodeId: `n_later${i}`,
          owner: { kind: 'page' as const, id: 'pg_later' },
          definitionId
        }))
      ]
    });
    expect(r).toMatchObject({ ok: true });
    const all = named(c);
    expect(all.some((k) => k.includes('pg_later'))).toBe(true);
    keep(c, all);
    expect(await c.apply({ operations: [{ type: 'page.update', pageId: 'pg_later', draft: true }] })).toMatchObject({ ok: true });
    const out = join(temp('out'), 'handover');
    expect(await c.exportSourceTo(out, 'folder', undefined, { publishedOnly })).toMatchObject({ ok: true });
    expect(existsSync(join(out, 'siteorigin/pages/pg_later.json'))).toBe(!publishedOnly);
    expect(JSON.parse(readFileSync(held(out), 'utf8')).kept).toEqual(all.filter((k) => !k.includes('pg_later')));
  });

  it('keeps the file for the next opening while this one can’t save it', async () => {
    const { out, left, kept } = await handedOver();
    // A workspace file that is there but can't be read is never written over with the sender's.
    mkdirSync(join(out, '.siteorigin'));
    writeFileSync(join(out, '.siteorigin', 'workspace.json'), '{"rightTab":');
    const c = await open(out);
    expect(named(c)).toEqual([left]);
    await c.flushLocalState();
    expect(existsSync(held(out))).toBe(true);
    expect(readFileSync(join(out, '.siteorigin', 'workspace.json'), 'utf8')).toBe('{"rightTab":');
    await c.close();
    // What this computer's author kept already stays kept.
    writeFileSync(join(out, '.siteorigin', 'workspace.json'), JSON.stringify({ keptSampleContent: [left] }));
    const again = await open(out);
    expect(named(again)).toEqual([]);
    await again.flushLocalState();
    expect(existsSync(held(out))).toBe(false);
    expect(workspace(out).keptSampleContent).toEqual([left, ...kept]);
  });

  it('applies in a project open read-only, which writes nothing', async () => {
    const { out, left } = await handedOver();
    const holder = await ProjectSession.open(out, 'another-app');
    // A session alone takes nothing in: the opening does, with the workspace.
    expect(existsSync(held(out))).toBe(true);
    try {
      const c = await open(out);
      expect(c.snapshot()!.readOnly).toBeTruthy();
      expect(named(c)).toEqual([left]);
      await c.flushLocalState();
      expect(existsSync(held(out))).toBe(true);
    } finally {
      await holder.close();
    }
  });

  it('writes no file when nothing was kept, and no other copy of the project takes one along', async () => {
    const c = await open(await project());
    const out = join(temp('out'), 'handover');
    expect(await c.exportSourceTo(out, 'folder')).toMatchObject({ ok: true });
    expect(existsSync(held(out))).toBe(false);
    const { fingerprint } = await projectInventory(out);
    writeFileSync(held(out), '{}');
    // Nor is it a change to the project, for an export under way as an opening removes it.
    expect((await projectInventory(out)).fingerprint).toBe(fingerprint);
    const copy = temp('copy');
    await copyProjectSource(out, copy, { keepPrivate: true });
    expect(existsSync(join(copy, 'siteorigin.project.json'))).toBe(true);
    expect(existsSync(held(copy))).toBe(false);
  });

  it('reads only a plain file this app wrote', async () => {
    const dir = temp('crafted');
    mkdirSync(join(dir, 'siteorigin'));
    expect(await heldSampleReviews(dir)).toEqual([]);
    const { out, kept } = await handedOver();
    const good = JSON.parse(readFileSync(held(out), 'utf8'));
    writeFileSync(held(dir), JSON.stringify({ ...good, kept: [...kept, 4, null] }));
    expect(await heldSampleReviews(dir)).toEqual(kept);
    for (const text of ['', 'null', '[]', '{"kept":', JSON.stringify({ kept }), JSON.stringify({ ...good, kept: 'all' })]) {
      writeFileSync(held(dir), text);
      expect(await heldSampleReviews(dir)).toEqual([]);
    }
    writeFileSync(held(dir), JSON.stringify({ ...good, pad: 'x'.repeat(5 * 1024 * 1024) }));
    expect(await heldSampleReviews(dir)).toEqual([]);
    rmSync(held(dir));
    symlinkSync(held(out), held(dir));
    expect(await heldSampleReviews(dir)).toEqual([]);
  });
});
