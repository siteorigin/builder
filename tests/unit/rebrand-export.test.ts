/**
 * A project reused for another client and renamed (#2755): the editable project it exports is named after the site as
 * it is called now, in siteorigin.project.json and in package.json with its lockfile while those still have the name
 * SiteOrigin Builder gave them, so nothing of the first client's name reaches whoever opens it, from its trust prompt on.
 */
import { chmodSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ProjectState } from '@shared/types';
import { partOf } from './controller-parts';

const env = vi.hoisted(() => ({ userData: '', chosen: [] as string[] }));
vi.mock('electron', () => ({
  app: { isPackaged: false, getPath: () => env.userData, getVersion: () => '0.0.0', getAppPath: () => process.cwd() },
  BrowserWindow: class {},
  shell: { showItemInFolder: () => undefined },
  nativeImage: { createFromPath: () => ({ isEmpty: () => true }) },
  dialog: {
    showOpenDialog: async () =>
      env.chosen.length ? { canceled: false, filePaths: [env.chosen.shift()!] } : { canceled: true, filePaths: [] },
    showSaveDialog: async () => ({ canceled: true })
  },
  utilityProcess: { fork: () => undefined }
}));

const { Controller } = await import('../../src/main/controller');
const { ProjectSession } = await import('../../src/main/project/session');
const { nameExportedProject } = await import('../../src/main/export');
const { createStarterState } = await import('@catalogue/starters');
const { applyOperations } = await import('@pipeline/apply');
const { packageNameFor } = await import('@shared/project-name');

const TEMPLATE = join(process.cwd(), 'templates/sveltekit-brochure/files');
const META = ['siteorigin.project.json', 'package.json', 'package-lock.json'];

const dirs: string[] = [];
const controllers: Array<InstanceType<typeof Controller>> = [];
const temp = (name: string) => {
  const d = realpathSync(mkdtempSync(join(tmpdir(), `so-rebrand-${name}-`)));
  dirs.push(d);
  return d;
};
beforeEach(() => {
  env.userData = temp('userdata');
  env.chosen = [];
});
afterEach(async () => {
  for (const c of controllers.splice(0)) await c.close();
  dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true }));
});

const json = (dir: string, file: string) => JSON.parse(readFileSync(join(dir, file), 'utf8'));

/** The template's package files named `name`, as creating a project writes them (tabs, a line end after). */
function writePackages(dir: string, name: string, opts: { lock?: boolean; lockName?: string } = {}) {
  const pkg = { ...json(TEMPLATE, 'package.json'), name };
  writeFileSync(join(dir, 'package.json'), JSON.stringify(pkg, null, '\t') + '\n');
  if (opts.lock === false) return;
  const lock = json(TEMPLATE, 'package-lock.json');
  lock.name = opts.lockName ?? name;
  lock.packages[''].name = opts.lockName ?? name;
  writeFileSync(join(dir, 'package-lock.json'), JSON.stringify(lock, null, '\t') + '\n');
}

/** A project made as "Amber Joinery", with the package files creating it wrote. */
async function amberJoinery(starter: 'blank' | 'business' = 'blank') {
  const dir = temp('project');
  const state = createStarterState(starter, 'Amber Joinery', false);
  state.manifest.generatedPackageName = packageNameFor('Amber Joinery');
  await (await ProjectSession.create(dir, state)).close();
  writePackages(dir, 'amber-joinery');
  return dir;
}

async function open(dir: string) {
  const c = new Controller(() => null);
  c.send = () => undefined;
  partOf(c, 'lifecycle').startRuntime = async () => undefined;
  controllers.push(c);
  expect((await c.trustAndOpen(dir)).ok).toBe(true);
  await vi.waitFor(() => expect(c.snapshot()).not.toBeNull());
  return c;
}

describe('exporting a renamed project (#2755)', () => {
  it('names the editable ZIP after the site as it is called now, and its trust prompt says so', async () => {
    const dir = await amberJoinery();
    // The author's own label for this copy, which names the first client too.
    const manifest = json(dir, 'siteorigin.project.json');
    writeFileSync(
      join(dir, 'siteorigin.project.json'),
      JSON.stringify({ ...manifest, workingCopyName: 'Amber Joinery for Blue Finch' }, null, 2) + '\n'
    );
    const c = await open(dir);
    for (const name of ['Blue Finch Pottery', 'Blue Finch Ceramics'])
      expect((await c.apply({ operations: [{ type: 'site.update', name }] })).ok).toBe(true);
    // The project's own file follows the rename at once; its package keeps its name until a copy is handed on.
    expect(json(dir, 'siteorigin.project.json')).toMatchObject({
      name: 'Blue Finch Ceramics',
      workingCopyName: 'Amber Joinery for Blue Finch'
    });
    expect(json(dir, 'package.json').name).toBe('amber-joinery');
    const zip = join(temp('out'), 'blue-finch-source.zip');
    const r = await c.exportSourceTo(zip, 'zip');
    expect(r.ok, r.message).toBe(true);

    // Whoever receives it is asked to trust Blue Finch Ceramics, and the copy it unpacks names nothing else.
    const parent = temp('recipient');
    env.chosen.push(parent);
    const recipient = new Controller(() => null);
    controllers.push(recipient);
    const asked = await recipient.open(zip);
    expect(asked.needsTrust?.name).toBe('Blue Finch Ceramics');
    const [folder] = readdirSync(parent);
    const unpacked = join(parent, folder);
    for (const file of META) expect(readFileSync(join(unpacked, file), 'utf8'), file).not.toMatch(/amber/i);
    expect(json(unpacked, 'siteorigin.project.json')).toMatchObject({
      name: 'Blue Finch Ceramics',
      generatedPackageName: 'blue-finch-ceramics'
    });
    expect(json(unpacked, 'siteorigin.project.json')).not.toHaveProperty('workingCopyName');
    // The sender's copy keeps its label and its package as they were.
    expect(json(dir, 'siteorigin.project.json').workingCopyName).toBe('Amber Joinery for Blue Finch');
    expect(json(dir, 'package-lock.json').name).toBe('amber-joinery');
    const pkg = json(unpacked, 'package.json');
    const lock = json(unpacked, 'package-lock.json');
    expect([pkg.name, lock.name, lock.packages[''].name]).toEqual(['blue-finch-ceramics', 'blue-finch-ceramics', 'blue-finch-ceramics']);
    // Nothing else of either file changes: the lockfile still locks exactly what package.json asks for.
    const template = { pkg: json(TEMPLATE, 'package.json'), lock: json(TEMPLATE, 'package-lock.json') };
    expect({ ...pkg, name: template.pkg.name }).toEqual(template.pkg);
    expect({
      ...lock,
      name: template.lock.name,
      packages: { ...lock.packages, '': { ...lock.packages[''], name: template.lock.name } }
    }).toEqual(template.lock);
    expect(readFileSync(join(unpacked, 'package.json'), 'utf8')).toMatch(/^\{\n\t"name": "blue-finch-ceramics",\n/);

    // Opened and renamed again, it hands on its own next name the same way.
    const reopened = await open(unpacked);
    expect((await reopened.apply({ operations: [{ type: 'site.update', name: 'Wren & Kiln' }] })).ok).toBe(true);
    const again = join(temp('out'), 'wren');
    expect((await reopened.exportSourceTo(again)).ok).toBe(true);
    expect([json(again, 'siteorigin.project.json').name, json(again, 'package.json').name, json(again, 'package-lock.json').name]).toEqual([
      'Wren & Kiln',
      'wren-and-kiln',
      'wren-and-kiln'
    ]);
  });

  it('keeps a package name of the developer’s own, its lockfile following it, and drops the record of the one the app gave it', async () => {
    const dir = await amberJoinery();
    // Renamed in package.json alone: the lockfile still has the name the app gave it.
    writePackages(dir, '@blue-finch/site', { lockName: 'amber-joinery' });
    const c = await open(dir);
    expect((await c.apply({ operations: [{ type: 'site.update', name: 'Blue Finch Ceramics' }] })).ok).toBe(true);
    const out = join(temp('out'), 'source');
    expect((await c.exportSourceTo(out)).ok).toBe(true);
    const lock = json(out, 'package-lock.json');
    expect([json(out, 'package.json').name, lock.name, lock.packages[''].name]).toEqual([
      '@blue-finch/site',
      '@blue-finch/site',
      '@blue-finch/site'
    ]);
    expect(json(out, 'siteorigin.project.json')).not.toHaveProperty('generatedPackageName');
    for (const file of META) expect(readFileSync(join(out, file), 'utf8'), file).not.toMatch(/amber/i);
  });
});

describe('nameExportedProject (#2755)', () => {
  const renamed = (state: ProjectState, name: string) => applyOperations(state, [{ type: 'site.update', name }]).state;
  /** A staged copy of `state`'s project file beside the package files the app named `pkg`. */
  function staged(state: ProjectState, pkg: string, opts: { lock?: boolean } = {}) {
    const dest = temp('staged');
    writeFileSync(join(dest, 'siteorigin.project.json'), JSON.stringify(state.manifest, null, 2) + '\n');
    writePackages(dest, pkg, opts);
    return dest;
  }

  it('renames package.json alone when there is no lockfile, and leaves both alone when the name is already the site’s', async () => {
    const amber = createStarterState('blank', 'Amber Joinery', false);
    amber.manifest.generatedPackageName = 'amber-joinery';
    // The staged project file is named after the site whatever name it was copied with.
    const dest = staged(amber, 'amber-joinery', { lock: false });
    await nameExportedProject(dest, renamed(amber, 'Blue Finch'));
    expect(json(dest, 'package.json').name).toBe('blue-finch');
    expect(json(dest, 'siteorigin.project.json')).toMatchObject({ name: 'Blue Finch', generatedPackageName: 'blue-finch' });
    expect(readdirSync(dest).sort()).toEqual(['package.json', 'siteorigin.project.json']);
    // A site named so its slug is the package's already leaves the package files as they are, byte for byte, and a
    // copied project file that needs no change is never written (a read-only one stays as it is).
    const same = staged(renamed(amber, 'amber joinery'), 'amber-joinery');
    for (const f of ['package.json', 'package-lock.json']) writeFileSync(join(same, f), readFileSync(join(same, f), 'utf8').trimEnd());
    const before = ['package.json', 'package-lock.json'].map((f) => readFileSync(join(same, f), 'utf8'));
    await nameExportedProject(same, renamed(amber, 'amber joinery'));
    expect(['package.json', 'package-lock.json'].map((f) => readFileSync(join(same, f), 'utf8'))).toEqual(before);
    expect(json(same, 'siteorigin.project.json')).toMatchObject({ name: 'amber joinery', generatedPackageName: 'amber-joinery' });
    chmodSync(join(same, 'siteorigin.project.json'), 0o444);
    await nameExportedProject(same, renamed(amber, 'amber joinery'));
    expect(json(same, 'siteorigin.project.json').name).toBe('amber joinery');
  });

  it.skipIf(process.platform === 'win32')(
    'renames a read-only or private package file with its permissions, and leaves a lockfile with a name of its own byte for byte',
    async () => {
      const amber = createStarterState('blank', 'Amber Joinery', false);
      amber.manifest.generatedPackageName = 'amber-joinery';
      const blue = renamed(amber, 'Blue Finch');
      const dest = staged(amber, 'amber-joinery');
      chmodSync(join(dest, 'package.json'), 0o444);
      chmodSync(join(dest, 'package-lock.json'), 0o600);
      await nameExportedProject(dest, blue);
      expect([json(dest, 'package.json').name, json(dest, 'package-lock.json').name]).toEqual(['blue-finch', 'blue-finch']);
      expect([statSync(join(dest, 'package.json')).mode & 0o777, statSync(join(dest, 'package-lock.json')).mode & 0o777]).toEqual([
        0o444, 0o600
      ]);
      // A developer's package whose lockfile already names it (written compactly, as no rewrite would) is left alone.
      const own = staged(amber, '@blue-finch/site');
      const compact = JSON.stringify({ ...json(own, 'package-lock.json'), name: '@blue-finch/site' });
      writeFileSync(join(own, 'package-lock.json'), compact);
      await nameExportedProject(own, blue);
      expect(readFileSync(join(own, 'package-lock.json'), 'utf8')).toBe(compact);
    }
  );

  it('keeps the name the Business starter wrote its sample text with only while that text is still there', async () => {
    const amber = createStarterState('business', 'Amber Joinery', false);
    // The sample text still names Amber Joinery: Project health has to know it as the starter's.
    const sample = renamed(amber, 'Blue Finch Ceramics');
    const kept = staged(sample, 'amber-joinery');
    await nameExportedProject(kept, sample);
    expect(json(kept, 'siteorigin.project.json')).toMatchObject({ name: 'Blue Finch Ceramics', starterSiteName: 'Amber Joinery' });
    // Rewritten everywhere, it has nothing left to know: the site's own name stands in for the first client's.
    const rewritten = JSON.parse(JSON.stringify(sample).replaceAll('Amber Joinery', 'Blue Finch Ceramics')) as ProjectState;
    rewritten.manifest.starterSiteName = 'Amber Joinery';
    const clean = staged(rewritten, 'amber-joinery');
    await nameExportedProject(clean, rewritten);
    expect(readFileSync(join(clean, 'siteorigin.project.json'), 'utf8')).not.toContain('Amber');
    expect(json(clean, 'siteorigin.project.json').starterSiteName).toBe('Blue Finch Ceramics');
    // Nor do the private brief or a longer word count as naming it: neither is the starter's text.
    const art = createStarterState('business', 'Art', false);
    const artisan = JSON.parse(JSON.stringify(renamed(art, 'Artisan Studio')).replace(/\bArt\b/g, 'Artisan Studio')) as ProjectState;
    artisan.manifest.starterSiteName = 'Art';
    artisan.brief = { schemaVersion: 1, description: '', notes: 'Rebrand of Art for its new owners.' };
    const fresh = staged(artisan, 'art');
    await nameExportedProject(fresh, artisan);
    expect(json(fresh, 'siteorigin.project.json').starterSiteName).toBe('Artisan Studio');
    // A name written with an accent of its own is another word too.
    const cafe = createStarterState('business', 'Cafe', false);
    const bistro = JSON.parse(JSON.stringify(renamed(cafe, 'Bistro')).replace(/\bCafe\b/g, 'Cafe\u0301 Bistro')) as ProjectState;
    bistro.manifest.starterSiteName = 'Cafe';
    const accented = staged(bistro, 'cafe');
    await nameExportedProject(accented, bistro);
    expect(json(accented, 'siteorigin.project.json').starterSiteName).toBe('Bistro');
  });
});
