import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { checkRecordImport, planRecordImport, recordCheckFailures } from '@pipeline/record-import';
import type { EditOperation } from '@shared/ops';
import { EngineError } from '@engine/tree';
import { checkPlan, planCheckFailures, planPostImport, readerPages } from '../../src/main/posts-import/plan';
import { readWordPress, readWxr } from '../../src/main/posts-import/wxr';
import { XmlError } from '../../src/main/posts-import/xml';
import { readCsvTable, RecordFileError } from '@shared/record-table';
import {
  caseProject,
  checkedPlan,
  checkRead,
  crashed,
  HarnessFailure,
  harnessStep,
  importAndCheck,
  isRefusal,
  plantedLeaks,
  today
} from './helpers/import-harness';
import { readWhole } from './helpers/import-harness-files';
import { readSavedPage, savedAddresses, savedFile, savedSite } from './helpers/import-harness-address';
import { checkWebflowCsv, webflowCsvFields } from './helpers/import-harness-sources';
import { checkWebflowPaste } from './helpers/import-harness-paste';
import { WEBFLOW_TOO_LARGE } from '@engine/webflow-paste';

const EXPORT = 'tests/unit/fixtures/posts-import/wordpress/export.xml';

/** The fixture export, read as Import reads it. */
async function exportSource() {
  const read = await readWordPress(EXPORT, readerPages(caseProject()));
  if ('sites' in read) throw new Error('The fixture is one site.');
  return read;
}

describe('the import harness’s check 1', () => {
  it('takes a reader’s own error, saying why, as a refusal', () => {
    expect(isRefusal(new Error('notes.xml is not a WordPress export.'))).toBe(true);
    expect(isRefusal(new RecordFileError('people.csv is empty.'))).toBe(true);
    // A cause that is itself a refusal changes nothing.
    expect(isRefusal(new Error('notes.xml can’t be read.', { cause: new Error('ENOENT') }))).toBe(true);
  });

  it('keeps the very error a reader met behind the refusal it words, and fails it when it is a crash', () => {
    const crash = new TypeError('progress is broken');
    let thrown: unknown;
    try {
      readWxr('<rss><channel></channel></rss>', 'notes.xml', () => {
        throw crash;
      });
    } catch (e) {
      thrown = e;
    }
    expect((thrown as Error).message).toMatch(/notes\.xml is not a WordPress export that can be read: it is damaged\./);
    expect((thrown as Error).cause).toBe(crash);
    expect(isRefusal(thrown)).toBe(false);
  });

  it('takes the readers’ own wording of a damaged file as a refusal, with the error they read it by', () => {
    const xml = (() => {
      try {
        return readWxr('<rss><channel><item>', 'notes.xml');
      } catch (e) {
        return e;
      }
    })();
    expect(xml).toBeInstanceOf(Error);
    expect((xml as Error).cause).toBeInstanceOf(XmlError);
    expect(isRefusal(xml)).toBe(true);
    const csv = (() => {
      try {
        return readCsvTable('people.csv', 'name\n"never closed');
      } catch (e) {
        return e;
      }
    })();
    expect(csv).toBeInstanceOf(RecordFileError);
    expect(((csv as Error).cause as Error).message).toMatch(/never closed/);
    expect(isRefusal(csv)).toBe(true);
  });

  it('fails a JavaScript error, the harness’s own, and a refusal worded around either', () => {
    expect(isRefusal(new TypeError('x is undefined'))).toBe(false);
    expect(isRefusal(new HarnessFailure('A network read gave its sites again.'))).toBe(false);
    expect(isRefusal(Object.assign(new Error('expected 1 to be 2'), { name: 'AssertionError' }))).toBe(false);
    expect(isRefusal(new Error(''))).toBe(false);
    expect(isRefusal(new Error('wrapped', { cause: new SyntaxError('x') }))).toBe(false);
    // However deep it is kept.
    let deep: Error = new ReferenceError('x is not defined');
    for (let i = 0; i < 40; i++) deep = new Error(`layer ${i}`, { cause: deep });
    expect(isRefusal(deep)).toBe(false);
    // A chain that loops back on itself ends.
    const a = new Error('a');
    const b = new Error('b', { cause: a });
    a.cause = b;
    expect(isRefusal(a)).toBe(true);
    // A reader that words a crash as a refusal keeps the crash as its cause, and the case fails.
    const worded = new Error('notes.xml is not a WordPress export that can be read: it is damaged.', {
      cause: new TypeError('x is undefined')
    });
    expect(isRefusal(worded)).toBe(false);
    expect(
      isRefusal(new RecordFileError('people.csv can’t be read.', { cause: new Error('deeper', { cause: new RangeError('too far') }) }))
    ).toBe(false);
  });

  it('fails a read whose refusal hides a crash, and passes one that says why', async () => {
    await expect(checkRead(() => Promise.reject(new Error('damaged', { cause: new TypeError('x') })), 'crash')).rejects.toThrow(
      /crash crashed its reader/
    );
    await expect(checkRead(() => Promise.reject(new Error('notes.xml is not a WordPress export.')), 'refused')).resolves.toEqual({
      refused: 'notes.xml is not a WordPress export.'
    });
  });

  it('takes Import’s check refusing a plan the engine refuses as a refusal, not a crash', async () => {
    const source = await exportSource();
    // A block of a kind the engine doesn't know: the plan is made, and its check refuses it.
    const damaged = { ...source, posts: [{ ...source.posts[0]!, body: [{ type: 'zz', spans: [{ text: 'a' }] }] as never }] };
    const r = await checkRead(() => Promise.resolve(damaged), 'unknown block');
    expect(r).toEqual({
      refused: expect.stringMatching(/^The posts can’t be imported: .*text: expected text or blocks/) as unknown as string
    });
    // What stopped the check is kept, and is no failure.
    const plan = planPostImport(caseProject(), damaged, today);
    expect(planCheckFailures.get(plan)).toBeInstanceOf(Error);
    expect(planCheckFailures.get(plan)).not.toBeInstanceOf(TypeError);
    expect(crashed(planCheckFailures.get(plan))).toBe(false);
  });

  it('fails a plan whose check was stopped by a crash, though Import words it as a problem', async () => {
    const state = caseProject();
    const plan = planPostImport(state, await exportSource(), today, { check: false });
    // A menu the check can't read: it crashes where the check offers the menus, after the engine took the plan.
    plan.menus = [null as never];
    checkPlan(state, plan);
    expect(plan.problems).toEqual([expect.stringMatching(/^The posts can’t be imported: /)]);
    expect(() => checkedPlan(plan, 'menu')).toThrow(/menu crashed Import’s check of its plan: TypeError/);
  });

  it('takes a step of the harness’s own failing, such as removing its scratch folder, as its failure, never a refusal', () => {
    let thrown: unknown;
    try {
      harnessStep('Removing the scratch folder', () => {
        throw Object.assign(new Error('EPERM: operation not permitted'), { code: 'EPERM' });
      });
    } catch (e) {
      thrown = e;
    }
    expect(thrown).toBeInstanceOf(HarnessFailure);
    expect((thrown as Error).message).toBe('Removing the scratch folder: EPERM: operation not permitted');
    expect(isRefusal(thrown)).toBe(false);
    expect(harnessStep('Counting', () => 5)).toBe(5);
  });

  it('fails a file given to Import whole when the harness has no scratch folder, rather than taking it as refused', async () => {
    const nowhere = join(tmpdir(), 'so-harness-no-such-folder', 'nested');
    vi.stubEnv('TMPDIR', nowhere);
    vi.stubEnv('TMP', nowhere);
    vi.stubEnv('TEMP', nowhere);
    try {
      await expect(checkRead((state) => readWhole(EXPORT, state), 'no scratch')).rejects.toThrow(
        /no scratch crashed its reader: .*No scratch folder to read/
      );
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('fails a plan that crashes the planner, as it did before the check', async () => {
    const source = await exportSource();
    const damaged = { ...source, posts: [{ ...source.posts[0]!, body: [{ type: 'p', spans: [null] }] as never }] };
    await expect(checkRead(() => Promise.resolve(damaged), 'null span')).rejects.toThrow(TypeError);
  });

  it('keeps what stopped the check of records, and takes the engine refusing one as a refusal', () => {
    const state = applyOperations(createStarterState('business', 'Corpus', false), [
      {
        type: 'collection.create',
        collectionId: 'records',
        name: 'Records',
        kind: 'structured',
        hasBody: false,
        route: '/records/',
        fields: {}
      }
    ] as EditOperation[]).state;
    const table = readCsvTable('people.csv', 'title\nExample');
    const plan = planRecordImport(state, 'records', table, ['title'], 'skip', { check: false });
    expect(plan.problems).toEqual([]);
    // A record into a collection the project doesn't have: the operation is well formed, and the engine refuses it.
    plan.records[0]!.op = { ...plan.records[0]!.op, collectionId: 'nowhere' } as never;
    checkRecordImport(state, table, plan);
    expect(plan.problems).toHaveLength(1);
    expect(recordCheckFailures.get(plan)).toBeInstanceOf(EngineError);
    expect(crashed(recordCheckFailures.get(plan))).toBe(false);
  });
});

describe('the import harness’s Webflow readers (#5609)', () => {
  const WEBFLOW = 'tests/unit/fixtures/webflow';
  const scratch = () => mkdtempSync(join(tmpdir(), 'so-import-harness-'));

  it('imports a Webflow CMS export as Import maps one: its flags honoured, its rich text as rich text, its pictures counted', async () => {
    const r = await checkWebflowCsv(join(WEBFLOW, 'blog-posts.csv'), 'blog-posts.csv');
    if (!('ok' in r)) throw new Error(r.refused);
    // Two published; a draft, an archived item and one both archived and a draft as drafts.
    expect(r.summary).toEqual({ webflow: true, entries: 5, published: 2, drafts: 3, richText: 5, pictures: 2 });
    const records = r.state.collections.records;
    const field = (label: string) => Object.entries(records.settings.fields ?? {}).find(([, f]) => f.label === label)!;
    expect([field('Post Body')[1].type, field('Main Image')[1].type, field('Featured?')[1].type]).toEqual(['richtext', 'image', 'boolean']);
    const entry = (slug: string) => Object.values(records.entries).find((e) => e.slug === slug)!;
    expect(
      Object.fromEntries(
        ['planting-a-winter-garden', 'soil-compost-and-you', 'our-2023-seed-swap', 'pruning-roses-old-notes'].map((s) => [
          s,
          entry(s).draft
        ])
      )
    ).toEqual({
      'planting-a-winter-garden': false,
      'soil-compost-and-you': true,
      'our-2023-seed-swap': true,
      'pruning-roses-old-notes': true
    });
    const [body, image] = [field('Post Body')[0], field('Main Image')[0]];
    // The HTML as formatted text, its bold kept; the picture as the library image standing in for its download.
    expect(JSON.stringify(entry('planting-a-winter-garden').values[body])).toContain('little');
    expect(Array.isArray(entry('planting-a-winter-garden').values[body])).toBe(true);
    const picture = (slug: string) => (entry(slug).values[image] as { assetId: string }).assetId;
    expect(r.state.assets.assets[picture('planting-a-winter-garden')]?.kind).toBe('image');
    expect(r.state.assets.assets[picture('tomatoes-on-a-balcony')]?.kind).toBe('image');
    // Each picture its own library image.
    expect(picture('tomatoes-on-a-balcony')).not.toBe(picture('planting-a-winter-garden'));
    // Webflow's own columns are the items' details, never fields of the collection.
    expect(Object.values(records.settings.fields ?? {}).map((f) => f.label)).toEqual([
      'Post Body',
      'Post Summary',
      'Main Image',
      'Featured?'
    ]);
  });

  it('refuses a damaged picture address in a column of pictures as Import does, rather than taking the column as text', async () => {
    const dir = scratch();
    try {
      const file = join(dir, 'damaged.csv');
      const csv = readFileSync(join(WEBFLOW, 'blog-posts.csv'), 'utf8');
      // The damaged address after a good one, and before it.
      for (const picture of ['6571d2c1_tomato.jpg', '6571d2c1_winter.jpg']) {
        writeFileSync(file, csv.replace(`https://cdn.prod.website-files.com/6571d2a0e4b0c1a2f3d4e4ff/${picture}`, 'htps:/cdn'));
        expect(await checkWebflowCsv(file, 'damaged.csv'), picture).toEqual({ refused: expect.stringMatching(/Main Image: .*htps:\/cdn/) });
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('gives a mutant its seed’s fields, so a damaged picture or yes-or-no cell meets its own field’s check', async () => {
    const dir = scratch();
    try {
      const seed = join(WEBFLOW, 'blog-posts.csv');
      const fields = await webflowCsvFields(seed);
      const csv = readFileSync(seed, 'utf8');
      const file = join(dir, 'mutant.csv');
      // Its pictures' addresses without their extensions: text, by the mutant's own cells; still pictures, by its seed's.
      writeFileSync(file, csv.replaceAll('.jpg,', ','));
      expect(await checkWebflowCsv(file, 'mutant.csv')).toMatchObject({ ok: true, summary: { pictures: 0 } });
      expect(await checkWebflowCsv(file, 'mutant.csv', fields)).toMatchObject({ ok: true, summary: { pictures: 2 } });
      // A yes or no that is neither.
      writeFileSync(file, csv.replace('6571d2c1_winter.jpg,true', '6571d2c1_winter.jpg,vrue'));
      expect(await checkWebflowCsv(file, 'mutant.csv', fields)).toEqual({ refused: expect.stringMatching(/Featured\?: .*vrue/) });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('adds an item with no slug again on a second import, its picture the library image the first one added', async () => {
    const dir = scratch();
    try {
      const file = join(dir, 'unnamed.csv');
      writeFileSync(file, readFileSync(join(WEBFLOW, 'blog-posts.csv'), 'utf8').replace(',planting-a-winter-garden,', ',,'));
      expect(await checkWebflowCsv(file, 'unnamed.csv')).toMatchObject({ ok: true, summary: { entries: 5, pictures: 2 } });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('gives a column of the collection’s own the field its cells want, and leaves Webflow’s details out', async () => {
    const dir = scratch();
    try {
      const file = join(dir, 'plain.csv');
      // Not a Webflow export: its page column holds a link, not a picture.
      writeFileSync(file, 'Title,Body,Page\nOne,<p>Hi</p>,https://example.com/one\n');
      expect(await checkWebflowCsv(file, 'plain.csv')).toMatchObject({
        ok: true,
        summary: { webflow: false, entries: 1, published: 0, drafts: 1, richText: 1, pictures: 0 }
      });
      // Only Webflow's own header makes a Name column the title: without it, Import asks which column is.
      writeFileSync(file, 'Name,Body\nOne,<p>Hi</p>\n');
      expect(await checkWebflowCsv(file, 'plain.csv')).toEqual({ refused: expect.stringMatching(/need a title/) });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('pastes the same section from Designer’s JSON as plain text and from Chromium’s web custom data', async () => {
    const json = await checkWebflowPaste(join(WEBFLOW, 'designer-section.json'), 'designer-section.json');
    const entry = await checkWebflowPaste(join(WEBFLOW, 'designer-section.web-custom-data.bin'), 'designer-section.bin');
    if (!('ok' in json) || !('ok' in entry)) throw new Error('The paste was refused.');
    expect(json.summary).toMatchObject({ pictures: 1 });
    expect(json.summary.elements).toBeGreaterThan(10);
    expect(entry.summary).toEqual(json.summary);
    // The same section, element for element: its nodes' IDs aside, which each paste makes anew.
    const tree = (state: typeof json.state) => {
      const page = state.pages[state.site.homePageId];
      // Each node in place of its ID wherever it is named, its own ID left out.
      const inline = (v: unknown): unknown =>
        typeof v === 'string' && Object.hasOwn(page.nodes, v)
          ? inline(Object.fromEntries(Object.entries(page.nodes[v]).filter(([k]) => k !== 'id')))
          : Array.isArray(v)
            ? v.map(inline)
            : v && typeof v === 'object'
              ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, inline(x)]))
              : v;
      return inline(page.rootIds);
    };
    expect(JSON.stringify(tree(json.state))).toContain('Gardens that grow with you');
    expect(tree(entry.state)).toEqual(tree(json.state));
  });

  it('takes a clipboard holding nothing of Webflow’s, or a damaged copy, as a refusal saying why', async () => {
    const dir = scratch();
    try {
      const other = join(dir, 'other.json');
      writeFileSync(other, '{"type":"@figma/node"}');
      expect(await checkWebflowPaste(other, 'other.json')).toEqual({ refused: expect.stringMatching(/nothing copied from Webflow/) });
      const cut = join(dir, 'cut.bin');
      writeFileSync(cut, readFileSync(join(WEBFLOW, 'designer-section.web-custom-data.bin')).subarray(0, 300));
      // Designer's copy by its start, the rest of it cut off: too large to have been read whole.
      expect(await checkWebflowPaste(cut, 'cut.bin')).toEqual({ refused: WEBFLOW_TOO_LARGE });
      const broken = join(dir, 'broken.json');
      writeFileSync(broken, '{"type":"@webflow/XscpData","payload":{"nodes":[]}}');
      expect(await checkWebflowPaste(broken, 'broken.json')).toEqual({ refused: 'The copied Webflow content holds no elements.' });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('the import harness’s check 7', () => {
  it('finds each planted value in the project or in any file written to its folder, and nothing else', () => {
    const dir = mkdtempSync(join(tmpdir(), 'so-harness-planted-'));
    try {
      mkdirSync(join(dir, '.siteorigin', 'history'), { recursive: true });
      writeFileSync(join(dir, '.siteorigin', 'history', 'entry.json'), '{"note":"sk-leakcheck-123"}');
      writeFileSync(join(dir, 'site.json'), '{}');
      writeFileSync(join(dir, 'page.html'), '<a href="https://example.org/?reply=kept%40corpus.example">Reply</a>');
      const state = { ...caseProject(), site: { ...caseProject().site, name: 'Hillside leak-check@example.com' } };
      expect(plantedLeaks(['leak-check@example.com', 'sk-leakcheck-123', 'kept@corpus.example', 'never-there'], state, dir)).toEqual([
        'the project: leak-check@example.com',
        '.siteorigin/history/entry.json: sk-leakcheck-123',
        // As an address carries it.
        'page.html: kept@corpus.example'
      ]);
      expect(plantedLeaks(['never-there'], state, dir)).toEqual([]);
      expect(plantedLeaks([], state, dir)).toEqual([]);
      // A value JSON escapes is found as JSON writes it.
      const quoted = { ...state, site: { ...state.site, name: 'say "sk-quoted"' } };
      expect(plantedLeaks(['"sk-quoted"'], quoted, dir)).toEqual(['the project: "sk-quoted"']);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('fails an import that brings a planted value into the project, read as a file given to Import', { timeout: 60_000 }, async () => {
    // The fixture's post title stands in for a secret its reader lets through.
    await expect(importAndCheck('file', EXPORT, {}, ['Spring menu'])).rejects.toThrow(
      /planted secrets in the project .*export\.xml was imported into/
    );
    await expect(importAndCheck('file', EXPORT, {}, ['leak-check@example.com'])).resolves.toMatchObject({
      summary: { posts: 3, pages: 1 }
    });
  });
});

describe('pages read by their address (#5608)', () => {
  const SITE = 'tests/import-corpus/saved-pages/harbour-bakery';
  const HOME = 'https://harbour-bakery.example.com/';
  const ABOUT = 'https://harbour-bakery.example.com/about/';
  const STYLESHEET = '1 stylesheet: the page takes the theme’s design, so the old site’s styles don’t come with it.';

  /** The page at `address` in the site saved in `folder`, read as Import reads it, and planned as its review plans it. */
  async function planned(folder: string, address: string) {
    const asked: string[] = [];
    const source = await readSavedPage(folder, address, readerPages(caseProject()), asked);
    return { page: JSON.stringify(source.pages), plan: planPostImport(caseProject(), source, today), asked: asked.sort() };
  }

  it('names each saved file by the address it came from', () => {
    expect(savedAddresses('studionine.com/work/index.html')).toEqual({
      addresses: ['https://studionine.com/work/index.html', 'https://studionine.com/work/'],
      type: 'text/html; charset=utf-8'
    });
    // A query kept in the name, encoded as encodeURIComponent writes it: the very address a srcset names.
    expect(savedAddresses('framerusercontent.com/images/lake.jpg%3Fscale-down-to%3D512')).toEqual({
      addresses: ['https://framerusercontent.com/images/lake.jpg?scale-down-to=512'],
      type: 'image/jpeg'
    });
    expect(() => savedAddresses('index.html')).toThrow(/<host>\/<path>/);
    expect(savedFile(SITE, ABOUT)).toMatch(/harbour-bakery\.example\.com[\\/]about[\\/]index\.html$/);
    // A fragment is never asked for.
    expect(savedFile(SITE, `${ABOUT}#team`)).toBe(savedFile(SITE, ABOUT));
  });

  it('answers the addresses its addresses.json names: a page with no extension, a redirect, a type its name doesn’t say', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'so-harness-address-'));
    try {
      mkdirSync(join(dir, 'studio.framer.app', 'about'), { recursive: true });
      mkdirSync(join(dir, 'framerusercontent.com', 'images'), { recursive: true });
      const jpeg = readFileSync(join(SITE, 'media.harbourcdn.example.com', 'images', 'loaves.jpg'));
      writeFileSync(
        join(dir, 'studio.framer.app', 'about.html'),
        '<!doctype html><html><head><title>About</title></head><body><h1>About the studio</h1><p>We draw houses by lakes.</p>' +
          '<img src="https://framerusercontent.com/images/a.png?width=1600&src=/x/y" alt="A house"></body></html>'
      );
      // Beside the extensionless page, a file in the folder of its name.
      writeFileSync(join(dir, 'studio.framer.app', 'about', 'team.html'), '<h1>Team</h1>');
      writeFileSync(join(dir, 'framerusercontent.com', 'images', 'a-1600.png'), jpeg);
      writeFileSync(
        join(dir, 'addresses.json'),
        JSON.stringify({
          'https://studio.framer.app/about': { file: 'studio.framer.app/about.html' },
          'https://studio.framer.app/about/': { redirect: '/about', status: 308 },
          // A query with a slash in it, and a CDN sending a JPEG at a .png address.
          'https://framerusercontent.com/images/a.png?width=1600&src=/x/y': {
            file: 'framerusercontent.com/images/a-1600.png',
            type: 'image/jpeg'
          }
        })
      );
      const site = savedSite(dir);
      expect(site.get('https://studio.framer.app/about/team.html')).toMatchObject({ type: 'text/html; charset=utf-8' });
      // A file a named address answers is no address of its own.
      expect(site.has('https://studio.framer.app/about.html')).toBe(false);
      for (const address of ['https://studio.framer.app/about', 'https://studio.framer.app/about/']) {
        const read = await planned(dir, address);
        expect(read.page).toContain('We draw houses by lakes.');
        expect(read.plan.media).toHaveLength(1);
        expect(read.plan.missing).toEqual([]);
      }
      // The redirect is followed, by the app's fetch and by a fuzzer finding the page it replaces.
      expect((await planned(dir, 'https://studio.framer.app/about/')).asked).toEqual([
        'https://framerusercontent.com/images/a.png?width=1600&src=/x/y',
        'https://studio.framer.app/about',
        'https://studio.framer.app/about/'
      ]);
      expect(savedFile(dir, 'https://studio.framer.app/about/')).toBe(savedFile(dir, 'https://studio.framer.app/about'));
      expect(savedFile(dir, 'https://studio.framer.app/about')).toMatch(/about\.html$/);
      // A redirect safeFetch wouldn't follow, and a link in place of a file, are refused as the folder is read.
      const names = JSON.parse(readFileSync(join(dir, 'addresses.json'), 'utf8'));
      writeFileSync(
        join(dir, 'addresses.json'),
        JSON.stringify({ ...names, 'https://studio.framer.app/old': { redirect: '/about', status: 304 } })
      );
      expect(() => savedSite(dir)).toThrow(/redirect status safeFetch doesn.t follow \(304\)/);
      symlinkSync(join(dir, 'studio.framer.app', 'about.html'), join(dir, 'studio.framer.app', 'linked.html'));
      writeFileSync(
        join(dir, 'addresses.json'),
        JSON.stringify({ ...names, 'https://studio.framer.app/linked': { file: 'studio.framer.app/linked.html' } })
      );
      expect(() => savedSite(dir)).toThrow(/isn't a file in the folder/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it(
    'imports each page of a saved site through the app’s fetch, stylesheets and picture downloads, with every check',
    { timeout: 60_000 },
    async () => {
      // Importing a page by its address again adds it again (#5617): the harness checks it still does.
      const known = { reimportDuplicates: 5617 };
      // The home page's sign isn't saved: it answers 404, as on the web, and the review counts it missing.
      expect(await importAndCheck('web-address', SITE, known, [], HOME)).toEqual({
        summary: { posts: 0, pages: 1, pictures: 1, missingPictures: 1, offeredDownloads: 0, skipped: [STYLESHEET] }
      });
      expect(await importAndCheck('web-address', SITE, known, [], ABOUT)).toEqual({
        summary: { posts: 0, pages: 1, pictures: 1, missingPictures: 0, offeredDownloads: 0, skipped: [STYLESHEET] }
      });
    }
  );

  it(
    'reads the copy of the design its stylesheet shows a large screen, and every copy when the stylesheet is missing',
    { timeout: 30_000 },
    async () => {
      const shown = await planned(SITE, HOME);
      // Every address asked for is the site's own or its pictures' second host, each answered by the local server.
      expect(shown.asked).toEqual([
        'https://harbour-bakery.example.com/',
        'https://harbour-bakery.example.com/css/site.css',
        'https://media.harbourcdn.example.com/images/loaves.jpg',
        'https://media.harbourcdn.example.com/images/old-sign.jpg'
      ]);
      expect(shown.page).toContain('baked before dawn');
      expect(shown.page).not.toContain('on your phone');
      expect(shown.plan.media.map((m) => basename(m.path ?? ''))).toEqual(['loaves.jpg']);
      // The picture on the second host that isn't saved, left out because the download failed.
      expect(shown.plan.missing).toEqual([
        expect.objectContaining({
          ref: 'https://media.harbourcdn.example.com/images/old-sign.jpg',
          problem: 'it could not be downloaded: media.harbourcdn.example.com answered 404',
          downloadFailed: true
        })
      ]);

      const dir = mkdtempSync(join(tmpdir(), 'so-harness-address-'));
      try {
        cpSync(SITE, dir, { recursive: true });
        rmSync(join(dir, 'harbour-bakery.example.com', 'css', 'site.css'));
        const unstyled = await planned(dir, HOME);
        // Without it, nothing can be hidden: the phone's copy comes too, with its picture.
        expect(unstyled.page).toContain('baked before dawn');
        expect(unstyled.page).toContain('on your phone');
        expect(unstyled.plan.media.map((m) => basename(m.path ?? '')).sort()).toEqual(['loaves.jpg', 'phone-banner.png']);
        expect(unstyled.plan.missing).toHaveLength(1);
        expect(unstyled.asked).toContain('https://media.harbourcdn.example.com/images/phone-banner.png');
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    }
  );

  it('refuses an address with no saved page as Import refuses a page that isn’t there', async () => {
    const gone = readSavedPage(SITE, 'https://harbour-bakery.example.com/gone/', readerPages(caseProject()));
    await expect(gone).rejects.toThrow(/answered with an error \(HTTP 404\), so there is no page to import/);
    expect(isRefusal(await gone.catch((e: unknown) => e))).toBe(true);
  });
});
