/**
 * What the trust prompt says a project holds (#2406): read before the project is trusted, from folder listings and
 * JSON documents only, never following a link, and never failing the prompt over a file it cannot read.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { trustSummary } from '../../src/main/project/trust-summary';
import { trustSummaryText } from '@shared/trust-summary';
import type { ProjectTrustSummary } from '@shared/api';

const dirs: string[] = [];
const temp = () => {
  const d = realpathSync(mkdtempSync(join(tmpdir(), 'so-trust-summary-')));
  dirs.push(d);
  return d;
};
afterEach(() => dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })));
const write = (dir: string, rel: string, text: string) => {
  mkdirSync(dirname(join(dir, rel)), { recursive: true });
  writeFileSync(join(dir, rel), text);
};
const json = (v: unknown) => JSON.stringify(v);
const STARTER_PKG = readFileSync(join(__dirname, '../../templates/sveltekit-brochure/files/package.json'), 'utf8');

/** A project of visual pages only, as a starter makes it. */
function plainProject(): string {
  const dir = temp();
  write(dir, 'siteorigin.project.json', json({ name: 'Harbor Lane' }));
  write(dir, 'siteorigin/site.json', json({ name: 'Harbor Lane', homePageId: 'home' }));
  for (const id of ['home', 'about', 'contact', 'services']) write(dir, `siteorigin/pages/${id}.json`, json({ id }));
  // A theme's own code component and a component made in the editor are not code of the project's.
  write(dir, 'siteorigin/components/theme-hero/component.json', json({ kind: 'code', owner: 'theme', source: '<h1>x</h1>' }));
  write(dir, 'siteorigin/components/card/component.json', json({ kind: 'managed', owner: 'project' }));
  write(dir, 'src/routes/+layout.svelte', '<slot />');
  write(dir, 'src/routes/about/+page.svelte', '');
  write(dir, 'package.json', STARTER_PKG);
  return dir;
}

describe('trustSummary', () => {
  it('counts the pages of a project of visual pages, and finds no code of its own', async () => {
    expect(await trustSummary(plainProject())).toEqual({
      pages: 4,
      codeComponents: 0,
      endpoints: 0,
      converters: 0,
      headCode: 'none',
      packages: 0
    } satisfies ProjectTrustSummary);
  });

  it('finds each kind of code a project brings', async () => {
    const dir = plainProject();
    write(dir, 'src/lib/siteorigin/custom/Booking.svelte', '<script>alert(1)</script>');
    // The definition of that same component counts it once; one with inline code of its own counts too.
    write(
      dir,
      'siteorigin/components/booking/component.json',
      json({ kind: 'code', owner: 'project', sourcePath: 'src/lib/siteorigin/custom/Booking.svelte' })
    );
    write(dir, 'siteorigin/components/map/component.json', json({ kind: 'code', owner: 'project', source: '<div />' }));
    write(dir, 'src/routes/api/contact/+server.ts', 'export const POST = () => new Response()');
    write(dir, 'src/routes/feed.json/+server.js', 'export const GET = () => new Response()');
    write(dir, 'siteorigin/sources/shop/source.json', json({ id: 'shop' }));
    write(dir, 'siteorigin/sources/shop/converter.mjs', 'export default () => []');
    write(dir, 'siteorigin/sources/blog/source.json', json({ id: 'blog' }));
    const site = JSON.parse(readFileSync(join(dir, 'siteorigin/site.json'), 'utf8'));
    write(dir, 'siteorigin/site.json', json({ ...site, headCode: '<!-- analytics -->\n<script src="https://example.com/a.js"></script>' }));
    const pkg = JSON.parse(STARTER_PKG);
    write(
      dir,
      'package.json',
      json({
        ...pkg,
        dependencies: { ...pkg.dependencies, 'left-pad': '1.0.0' },
        devDependencies: { ...pkg.devDependencies, sharp: '1' },
        optionalDependencies: { fsevents: '2' }
      })
    );
    // A folder named like a converter is none.
    mkdirSync(join(dir, 'siteorigin/sources/blog/converter.mjs'), { recursive: true });
    expect(await trustSummary(dir)).toEqual({ pages: 4, codeComponents: 2, endpoints: 2, converters: 1, headCode: 'scripts', packages: 3 });
  });

  it('counts no host’s build tools SiteOrigin Builder added as packages the project brings (#3823)', async () => {
    const dir = plainProject();
    const pkg = JSON.parse(STARTER_PKG);
    write(
      dir,
      'package.json',
      json({
        ...pkg,
        devDependencies: {
          ...pkg.devDependencies,
          '@sveltejs/adapter-cloudflare': '9.0.1',
          wrangler: '4.171.0',
          '@sveltejs/adapter-vercel': '7.0.5',
          '@sveltejs/adapter-netlify': '7.1.1',
          zod: '4.1.0'
        }
      })
    );
    expect((await trustSummary(dir)).packages).toBe(1);
  });

  it('tells head markup without scripts from scripts, comments aside', async () => {
    const dir = plainProject();
    write(
      dir,
      'siteorigin/site.json',
      json({ name: 'x', headCode: '<meta name="theme-color" content="#fff">\n<!-- <script>not run</script> -->' })
    );
    expect((await trustSummary(dir)).headCode).toBe('markup');
    write(dir, 'siteorigin/site.json', json({ name: 'x', headCode: '  ' }));
    expect((await trustSummary(dir)).headCode).toBe('none');
    write(dir, 'siteorigin/site.json', json({ name: 'x', headCode: '<SCRIPT SRC="https://example.com/a.js"></SCRIPT>' }));
    expect((await trustSummary(dir)).headCode).toBe('scripts');
  });

  it('says what it could not read, and still counts the rest, an endpoint beside damaged documents included', async () => {
    const dir = plainProject();
    write(dir, 'siteorigin/site.json', '{ not json');
    write(dir, 'package.json', '[]');
    write(dir, 'siteorigin/components/broken/component.json', '{');
    write(dir, 'src/routes/api/x/+server.js', '');
    expect(await trustSummary(dir)).toEqual({
      pages: 4,
      codeComponents: null,
      endpoints: 1,
      converters: 0,
      headCode: null,
      packages: null
    });
  });

  it('follows no link out of the project', async () => {
    const dir = plainProject();
    const elsewhere = temp();
    write(elsewhere, 'api/+server.js', '');
    write(elsewhere, 'pages/a.json', '{}');
    symlinkSync(join(elsewhere, 'api'), join(dir, 'src/routes/linked'));
    rmSync(join(dir, 'siteorigin/pages'), { recursive: true });
    symlinkSync(join(elsewhere, 'pages'), join(dir, 'siteorigin/pages'));
    const s = await trustSummary(dir);
    expect(s.pages).toBeNull();
    // A linked folder in the routes is not walked: the count stops short of it rather than reading through it.
    expect(s.endpoints).toBe(0);
  });

  it('says a converter reached through a link is unknown, never that there is none', async () => {
    const dir = plainProject();
    const elsewhere = temp();
    write(elsewhere, 'converter.mjs', 'export default () => []');
    write(dir, 'siteorigin/sources/shop/source.json', json({ id: 'shop' }));
    symlinkSync(join(elsewhere, 'converter.mjs'), join(dir, 'siteorigin/sources/shop/converter.mjs'));
    expect((await trustSummary(dir)).converters).toBeNull();
  });

  it('reads no document through a link, whether the document or a folder on its way is the link', async () => {
    const dir = plainProject();
    const elsewhere = temp();
    write(elsewhere, 'site.json', json({ headCode: '<script>1</script>' }));
    write(elsewhere, 'package.json', json({ dependencies: { a: '1' } }));
    rmSync(join(dir, 'package.json'));
    symlinkSync(join(elsewhere, 'package.json'), join(dir, 'package.json'));
    // The whole documents folder a link to another project's.
    rmSync(join(dir, 'siteorigin'), { recursive: true });
    symlinkSync(elsewhere, join(dir, 'siteorigin'));
    const s = await trustSummary(dir);
    expect(s.headCode).toBeNull();
    expect(s.packages).toBeNull();
    expect(s.pages).toBeNull();
  });

  it('reads a folder with no project documents at all without failing', async () => {
    expect(await trustSummary(temp())).toEqual({ pages: 0, codeComponents: 0, endpoints: 0, converters: 0, headCode: 'none', packages: 0 });
  });
});

describe('trustSummaryText', () => {
  const plain: ProjectTrustSummary = { pages: 4, codeComponents: 0, endpoints: 0, converters: 0, headCode: 'none', packages: 0 };

  it('says a project of visual pages brings no code of its own', () => {
    expect(trustSummaryText(plain)).toEqual({
      pages: '4 pages.',
      code: [],
      other: [],
      none: 'It has no custom code components, API endpoints, source converters, head scripts or added npm packages.',
      partial: null
    });
    expect(trustSummaryText({ ...plain, pages: 1 }).pages).toBe('1 page.');
  });

  it('lists each kind of code it brings, counted', () => {
    const t = trustSummaryText({ pages: 2, codeComponents: 1, endpoints: 3, converters: 1, headCode: 'scripts', packages: 2 });
    expect(t.code).toEqual([
      '1 custom code component',
      '3 API endpoints',
      '1 external source converter',
      'Scripts of its own in every page’s <head>',
      '2 npm packages beyond the website’s own tools'
    ]);
    expect(t.none).toBeNull();
  });

  it('notes head markup without scripts apart from code', () => {
    const t = trustSummaryText({ ...plain, headCode: 'markup' });
    expect(t.code).toEqual([]);
    expect(t.other).toEqual(['Its own markup in every page’s <head>, with no scripts']);
  });

  it('never claims there is no code when part could not be read', () => {
    const t = trustSummaryText({ ...plain, pages: null, endpoints: null });
    expect(t.pages).toBeNull();
    expect(t.none).toBe(
      'None of these were found in the files that could be read: custom code components, API endpoints, source converters, head scripts or added npm packages.'
    );
    // Any one part unread is enough to say so.
    expect(trustSummaryText({ ...plain, packages: null }).partial).not.toBeNull();
    expect(trustSummaryText({ ...plain, headCode: null }).partial).not.toBeNull();
    expect(t.partial).toMatch(/couldn’t be read/);
    // What was found is still listed.
    expect(trustSummaryText({ ...plain, endpoints: null, codeComponents: 2 }).code).toEqual(['2 custom code components']);
  });
});
