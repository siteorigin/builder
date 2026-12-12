/**
 * Import a plain static HTML website (#4562): a folder with its home page at its top, beside its other pages,
 * stylesheets and pictures, read into pages (the home page as the old site's front page), their links between them, the
 * pictures and files they use, and the stylesheets with the fonts and pictures they use; then planned into a project
 * as one batch the engine accepts. Nothing in the folder changes, and what can't come is said.
 */
import { afterAll, describe, expect, it } from 'vitest';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ProjectState, RichText } from '@shared/types';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { validateOperation, type EditOperation } from '@shared/ops';
import { redirectRecords } from '@shared/redirects';
import { readStaticSite, decodePage, firstHeading, pageFiles, pageParts, stylesheetRefs } from '../../src/main/posts-import/static-site';
import { importedPageId, planOperations, planPostImport, selectPlan } from '../../src/main/posts-import/plan';
import { postImportPreview } from '../../src/main/posts-import/preview';
import { importedFolderId } from '../../src/main/posts-import/source';

const scratch = mkdtempSync(join(tmpdir(), 'static-site-'));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0x10, 0x4a, 0x46, 0x49, 0x46]);
/** Whether the temporary folder's volume ignores case in file names, as macOS's usually does. */
const caseless = existsSync(tmpdir().toUpperCase());

function write(root: string, rel: string, data: string | Buffer) {
  mkdirSync(join(root, rel, '..'), { recursive: true });
  writeFileSync(join(root, rel), data);
}

/** A small bakery's site, as made by hand: three pages, a stylesheet importing another, a font, pictures, a PDF. */
function bakery(): string {
  const root = mkdtempSync(join(scratch, 'bakery-'));
  write(
    root,
    'index.html',
    `<!DOCTYPE html><html><head><meta charset="utf-8"><title>Riverside Bakery</title>
<meta name="description" content="Fresh bread every morning.">
<link rel="stylesheet" href="css/site.css"><link rel="stylesheet" href="css/gone.css"><link rel="stylesheet" href="https://fonts.example/x.css">
<script src="js/app.js"></script></head>
<body><nav><a href="index.html">Home</a> <a href="about.html">About</a></nav>
<main><h1>Fresh bread</h1><p>See <a href="about.html">who we are</a>, our <a href="team/">team</a>, the <a href="menu.pdf">menu</a>,
<a href="missing.html">old news</a>, <a href="../outside.html">elsewhere</a> and <a href="https://example.org/">friends</a>.</p>
<img src="images/loaf.jpg" alt="A loaf"><img src="images/lost.jpg" alt="Lost"></main>
<footer><p>Footer words</p></footer></body></html>`
  );
  write(
    root,
    'about.html',
    `<html><head><title>About us</title></head><body><nav><a href="/">Home</a></nav><h1>About</h1><p>Back <a href="/">home</a> or to the <a href="team">team</a>.</p></body></html>`
  );
  write(root, 'team/index.html', `<html><body><h1>Our team</h1><p>Read our <a href="../about.html#history">history</a>.</p></body></html>`);
  write(root, 'moved.html', `<html><head><meta http-equiv="refresh" content="0; url=about.html"></head><body></body></html>`);
  write(
    root,
    'css/site.css',
    `@import "print.css";\n@font-face { font-family: Brand; src: url("../fonts/brand.woff2") format("woff2"); }\nbody { background: url(../images/hero.jpg); }\n.x { background: url(data:image/png;base64,AAAA); }`
  );
  write(root, 'css/print.css', `@media print { .no { display: none } } .y { background: url('../images/missing-bg.png') }`);
  write(root, 'fonts/brand.woff2', 'wOF2 font');
  write(root, 'images/loaf.jpg', JPEG);
  write(root, 'images/hero.jpg', JPEG);
  write(root, 'menu.pdf', '%PDF-1.4');
  write(root, 'js/app.js', 'console.log(1)');
  write(root, 'robots.txt', 'User-agent: *');
  return root;
}

/** Every file of a folder, with its bytes and when it was last changed. */
const snapshot = (root: string) =>
  readdirSync(root, { recursive: true, withFileTypes: true })
    .filter((e) => e.isFile())
    .map((e) => {
      const p = join(e.parentPath, e.name);
      return [p, readFileSync(p).toString('base64'), statSync(p).mtimeMs];
    })
    .sort();

const words = (body: RichText) =>
  body.map((b) => ('spans' in b ? b.spans.map((s) => s.text).join('') : 'assetId' in b ? `[${b.assetId}]` : ''));
const linksOf = (body: RichText) => body.flatMap((b) => ('spans' in b ? b.spans.flatMap((s) => (s.link ? [[s.text, s.link]] : [])) : []));

/** Apply a plan as the commit does, each picture and file standing in as a library file of its own. */
function commit(state: ProjectState, plan: ReturnType<typeof planPostImport>) {
  expect(plan.problems).toEqual([]);
  const assets = plan.media.map((m, i) => ({
    id: `a_site${i}`,
    name: m.key,
    file: m.file ? `static/assets/menu${i}-1a2b3c4d.pdf` : `static/assets/img${i}-1a2b3c4d.jpg`,
    mime: m.file ? 'application/pdf' : 'image/jpeg',
    bytes: 10,
    hash: `h${i}`,
    kind: m.file ? ('document' as const) : ('image' as const),
    createdAt: '2026-01-01T00:00:00.000Z'
  }));
  const ids = new Map(plan.media.map((m, i) => [m.key, assets[i].id]));
  const ops = planOperations(plan, ids, assets).map((op) => {
    const v = validateOperation(op);
    expect(v).toMatchObject({ ok: true });
    return (v as { op: EditOperation }).op;
  });
  return applyOperations(state, ops).state;
}

describe('reading a plain static website (#4562)', () => {
  it('reads its pages, home page first, with their titles, text, links and old addresses', async () => {
    const root = bakery();
    const source = await readStaticSite(root, {});
    expect(source.kind).toBe('static-site');
    expect(source.posts).toEqual([]);
    expect(source.siteKey).toMatch(/^folder:[0-9a-f]{24}$/);
    const pages = source.pages!;
    expect(pages.map((p) => [p.from, p.title, p.slug, p.oldPath, !!p.frontPage])).toEqual([
      ['index.html', 'Riverside Bakery', 'home', '/', true],
      ['about.html', 'About us', 'about', '/about.html', false],
      ['team/index.html', 'Our team', 'team', '/team/', false]
    ]);
    const [home, about, team] = pages;
    expect(home.seo).toEqual({ description: 'Fresh bread every morning.' });
    // Its <main> alone: neither its navigation nor its footer.
    expect(words(home.body)).toEqual([
      'Fresh bread',
      'See who we are, our team, the menu, old news, elsewhere and friends.',
      expect.stringMatching(/^\[m\d+\]$/),
      expect.stringMatching(/^\[m\d+\]$/)
    ]);
    expect(linksOf(home.body)).toEqual([
      ['who we are', { type: 'page', target: 'page:html:about.html' }],
      ['team', { type: 'page', target: 'page:html:team/index.html' }],
      ['menu', { type: 'document', target: expect.stringMatching(/^m\d+$/) }],
      ['friends', { type: 'url', target: 'https://example.org/' }]
    ]);
    expect(home.notes).toEqual(
      expect.arrayContaining([
        'The link “missing.html” was left as plain words: the folder has no page there.',
        'The link “../outside.html” was left as plain words: it leads outside the chosen folder.'
      ])
    );
    // A page without <main> is its body less its navigation; a link to the site's top, or a folder by its name, finds its page.
    expect(words(about.body)).toEqual(['About', 'Back home or to the team.']);
    expect(linksOf(about.body)).toEqual([
      ['home', { type: 'page', target: 'page:html:index.html' }],
      ['team', { type: 'page', target: 'page:html:team/index.html' }]
    ]);
    // Up a folder, to a section of another page: the page, opened at its top, with why.
    expect(linksOf(team.body)).toEqual([['history', { type: 'page', target: 'page:html:about.html' }]]);
    expect(team.notes.join(' ')).toMatch(/opens its page at the top/);
    // The pictures and the PDF, found in the folder; the lost picture said to be missing.
    const byRef = new Map(source.media.map((m) => [m.ref, m]));
    expect(byRef.get('images/loaf.jpg')).toMatchObject({ path: join(root, 'images', 'loaf.jpg') });
    expect(byRef.get('images/lost.jpg')).toMatchObject({ problem: 'it is not in the chosen folder' });
    expect(byRef.get('/menu.pdf')).toMatchObject({ file: true, path: join(root, 'menu.pdf') });
    // The stylesheets kept, and the font and picture they use; what is missing named.
    expect(source.siteFiles!.stylesheets.map((s) => s.rel)).toEqual(['css/site.css', 'css/print.css']);
    expect(source.siteFiles!.fonts.map((s) => s.rel)).toEqual(['fonts/brand.woff2']);
    expect(source.siteFiles!.pictures.map((s) => s.rel)).toEqual(['images/hero.jpg']);
    expect(source.siteFiles!.stylesheets[0]).toMatchObject({ path: join(root, 'css', 'site.css'), stamp: expect.any(String) });
    const skipped = source.skipped.join('\n');
    expect(skipped).toContain('moved.html: it only sends visitors on to about.html, so it is not a page of its own.');
    // Kept in Assets, which the review says apart: never among what isn't imported.
    expect(skipped).not.toContain('css/site.css');
    expect(skipped).toContain('1 stylesheet a page links that isn’t in the folder (css/gone.css).');
    expect(skipped).toContain('images/missing-bg.png');
    expect(skipped).toContain('1 script (js/app.js)');
    expect(skipped).toContain(
      '2 links lead to a page or file the folder doesn’t have, or outside it (missing.html, ../outside.html): their words are kept without the link.'
    );
    expect(skipped).toContain('1 other file that no page shows or links to (robots.txt): it stays in the folder.');
  });

  it('changes nothing in the folder, and follows no link out of it', async () => {
    const root = bakery();
    const outside = mkdtempSync(join(scratch, 'outside-'));
    write(outside, 'secret.html', '<html><body><p>Secret</p></body></html>');
    symlinkSync(join(outside, 'secret.html'), join(root, 'secret.html'));
    symlinkSync(outside, join(root, 'elsewhere'));
    const before = snapshot(root);
    const source = await readStaticSite(root, {});
    expect(source.pages!.map((p) => p.from)).not.toContain('secret.html');
    expect(source.pages!.map((p) => p.from).join()).not.toMatch(/elsewhere/);
    expect(source.skipped).toContain('2 links to files or folders elsewhere: links are not followed.');
    expect(snapshot(root)).toEqual(before);
  });

  it('takes one page for a folder, says why a folder has no pages, and reads a page as it says it is written', async () => {
    const root = mkdtempSync(join(scratch, 'two-'));
    write(root, 'index.html', '<html><body><p>One</p></body></html>');
    write(root, 'index.htm', '<html><body><p>Two</p></body></html>');
    const source = await readStaticSite(root, {});
    expect(source.pages!.map((p) => p.from)).toEqual(['index.html']);
    expect(source.skipped).toContain('index.htm: the folder’s own page is index.html.');
    const empty = mkdtempSync(join(scratch, 'empty-'));
    write(empty, 'notes.txt', 'hi');
    await expect(readStaticSite(empty, {})).rejects.toThrow(/has no web pages \(\.html files\) in it/);
    // A page written in Latin-1 that says so, and one that doesn't.
    const latin = Buffer.concat([Buffer.from('<meta charset="iso-8859-1"><p>Caf'), Buffer.from([0xe9]), Buffer.from('</p>')]);
    expect(decodePage(latin)).toEqual({ text: expect.stringContaining('<p>Café</p>'), notUtf8: false });
    expect(decodePage(Buffer.concat([Buffer.from('<p>Caf'), Buffer.from([0xe9]), Buffer.from('</p>')])).notUtf8).toBe(true);
    // Its title from its <title>, its text from its <main>; a comment hides what it holds, and so does a script's or a
    // template's text.
    expect(pageParts('<title>A &amp; B</title><!-- <main>no</main> --><main><p>Yes</p></main>')).toMatchObject({
      title: 'A & B',
      body: '<p>Yes</p>'
    });
    expect(
      pageParts(
        '<head><script>const x = "<main>Loading</main>";</script></head><body><template><main>T</main></template><main><p>Real</p></main></body>'
      ).body
    ).toBe('<p>Real</p>');
    // A template in a template is hidden whole; a script never closed hides the rest of the page; a script's string
    // holding `<!--` hides nothing after the script.
    expect(pageParts('<template><template>a</template><main>Hidden</main></template><main><p>Shown</p></main>').body).toBe('<p>Shown</p>');
    expect(pageParts('<main><p>Shown</p></main><script>const m = "<main>Hidden</main>";').body).toBe('<p>Shown</p>');
    expect(pageParts('<script>const c = "<!--";</script><main><p>Shown</p></main>').body).toBe('<p>Shown</p>');
    // An element of the page's own whose name starts as one of those does is the page's: `<script-x>`, `<template-x>`,
    // `<main-nav>`.
    expect(pageParts('<script-x>a</script-x><template-x>b</template-x><main-nav>c</main-nav><main><p>Shown</p></main>').body).toBe(
      '<p>Shown</p>'
    );
    expect(pageParts('<body><script-x>Kept</script-x><p>Too</p></body>').body).toBe('<script-x>Kept</script-x><p>Too</p>');
    // A quoted value may hold `<` or `>` (`x-if="a < b"`): the tag still ends at its own `>`.
    expect(pageParts('<template x-if="a<b"><main>Hidden</main></template><main><p>Shown</p></main>').body).toBe('<p>Shown</p>');
    expect(pageParts('<script data-x="a<b">const m = "<main>Hidden</main>";</script><main><p>Shown</p></main>').body).toBe('<p>Shown</p>');
    expect(pageFiles('<script data-when="a>b" src="js/app.js"></script>').scripts).toEqual(['js/app.js']);
    expect(firstHeading('<h1 title="1 > 0">One</h1><h1>Two</h1>')).toBe('One');
    // A quote not after `=` is a letter of its value; and a tag's text in a quoted value is no tag.
    expect(pageParts("<template title=it's><main>Hidden</main></template><main><p>Shown</p></main>").body).toBe('<p>Shown</p>');
    expect(pageParts('<body><nav><a title="<nav>">Menu</a></nav><p>Text</p></body>').body).toBe('<p>Text</p>');
    expect(pageParts('<body><p title="<script>">Text</p><p>More</p></body>').body).toBe('<p title="<script>">Text</p><p>More</p>');
    expect(pageParts('<a title="<main>">Skip</a><main><p>Shown</p></main>').body).toBe('<p>Shown</p>');
    expect(pageParts('<body><img alt="<template>"><p>Text</p></body>').body).toBe('<img alt="<template>"><p>Text</p>');
    // A title's or a text box's text is no markup: a tag in it is none.
    expect(pageFiles('<title><a href="</title><link rel="stylesheet" href="real.css">').stylesheets).toEqual(['real.css']);
    expect(pageFiles('<textarea><style></textarea><link rel=stylesheet href=real.css>').stylesheets).toEqual(['real.css']);
    expect(pageParts('<body><textarea><nav></textarea><p>Text</p></body>').body).toBe('<textarea><nav></textarea><p>Text</p>');
    // What shows only without scripts, and a template, go from its text; what shows without scripts still names files.
    expect(pageFiles('<noscript><link rel="stylesheet" href="fallback.css"></noscript>').stylesheets).toEqual(['fallback.css']);
    // Every script, stylesheet and base address a page names, however many scripts come before them.
    expect(pageFiles('<script src=a.js></script><link rel=stylesheet href=real.css><script src=b.js></script><base href="/">')).toEqual({
      stylesheets: ['real.css'],
      scripts: ['a.js', 'b.js'],
      inline: 0,
      base: '/'
    });
    // A script written into the page counts, data for one never (#5561).
    expect(
      pageFiles(
        '<script>go()</script><script type="application/ld+json">{}</script><script type=module>x()</script><script type="application/json; charset=utf-8">{}</script><script type="text/javascript">y()</script><script type=importmap>{}</script>'
      ).inline
    ).toBe(3);
    // Two navigation bars both go; one never closed stays.
    expect(pageParts('<body><nav>A</nav><p>Text</p><nav>B</nav></body>').body).toBe('<p>Text</p>');
    expect(stylesheetRefs('a { background: url( "x.png" ) } b { background: url(y.png) }').urls).toEqual(['x.png', 'y.png']);
    // Templates nested deep, and a page of tags never closed, are read in about the time their length takes.
    const deep = `${'<template>'.repeat(20000)}x${'</template>'.repeat(20000)}<main><p>Shown</p></main>`;
    const started = performance.now();
    expect(pageParts(deep).body).toBe('<p>Shown</p>');
    for (const tag of ['<script ', '<nav>', '<head>', '<h1>', '<meta ', '<link ', '<template x="a<b">']) {
      const page = tag.repeat(100000);
      pageParts(page);
      pageFiles(page);
      firstHeading(page);
    }
    stylesheetRefs(`url(${' '.repeat(200000)}`);
    // Tags never closed whose quoted values run into the next, to the most a page may be.
    const chained = `<a x="${'<a " x="'.repeat(260000)}`;
    pageParts(chained);
    pageFiles(chained);
    stylesheetRefs('url('.repeat(200000));
    expect(performance.now() - started).toBeLessThan(3000);
    // In a folder too, `index.html` is its page before `index.htm`.
    const nested = mkdtempSync(join(scratch, 'nested-'));
    write(nested, 'index.html', '<p>Home</p>');
    write(nested, 'team/index.htm', '<p>Old</p>');
    write(nested, 'team/index.html', '<p>New</p>');
    const both = await readStaticSite(nested, {});
    expect(both.pages!.map((p) => p.from)).toEqual(['index.html', 'team/index.html']);
    expect(both.skipped).toContain('team/index.htm: the folder’s own page is team/index.html.');
  });

  it.skipIf(caseless)('takes one page of two whose names differ only in capitals', async () => {
    const root = mkdtempSync(join(scratch, 'caps-'));
    write(root, 'index.html', '<p>Home</p>');
    write(root, 'News.html', '<p>One</p>');
    write(root, 'news.html', '<p>Two</p>');
    const source = await readStaticSite(root, {});
    expect(source.pages!.map((p) => p.from)).toEqual(['index.html', 'News.html']);
    expect(source.skipped).toContain('news.html: its name differs from News.html only in capitals.');
  });

  it('reads a link of a query alone as one to its own page, and addresses from the folder its base address names', async () => {
    const root = mkdtempSync(join(scratch, 'base-'));
    write(root, 'index.html', '<p>Home</p>');
    write(root, 'about.html', '<p>Print <a href="?print=1">this page</a>.</p>');
    write(
      root,
      'team/index.html',
      '<html><head><base href="/"></head><body><p>See <a href="about.html">about</a>.</p><img src="images/logo.jpg" alt=""></body></html>'
    );
    write(root, 'images/logo.jpg', JPEG);
    const source = await readStaticSite(root, {});
    const [, about, team] = source.pages!;
    expect(linksOf(about.body)).toEqual([['this page', { type: 'page', target: 'page:html:about.html' }]]);
    expect(linksOf(team.body)).toEqual([['about', { type: 'page', target: 'page:html:about.html' }]]);
    expect(source.media.find((m) => m.ref === 'images/logo.jpg')).toMatchObject({ path: join(root, 'images', 'logo.jpg') });
  });

  it('reads a base address of `.` as its own folder, one naming a page as that page, and none from a script’s string', async () => {
    const root = mkdtempSync(join(scratch, 'bases-'));
    write(root, 'index.html', '<p>Home</p>');
    write(root, 'about.html', '<p>About</p>');
    write(root, 'blog/other.html', '<p>Other</p>');
    write(root, 'blog/dot.html', '<html><head><base href="."></head><body><p>See <a href="other.html">other</a>.</p></body></html>');
    write(
      root,
      'blog/named.html',
      '<html><head><base href="/about.html"></head><body><p>Print <a href="?print=1">it</a>.</p></body></html>'
    );
    write(root, 'blog/up.html', '<html><head><base href="../../"></head><body><p>Up</p></body></html>');
    write(
      root,
      'blog/scripted.html',
      `<html><head><script>document.write('<base href="/">');</script></head><body><p>See <a href="other.html">other</a>.</p></body></html>`
    );
    const source = await readStaticSite(root, {});
    const by = new Map(source.pages!.map((p) => [p.from, p]));
    expect(linksOf(by.get('blog/dot.html')!.body)).toEqual([['other', { type: 'page', target: 'page:html:blog/other.html' }]]);
    expect(linksOf(by.get('blog/named.html')!.body)).toEqual([['it', { type: 'page', target: 'page:html:about.html' }]]);
    expect(by.get('blog/up.html')!.notes.join(' ')).toContain('It reads its addresses from outside the chosen folder (its base address)');
    expect(linksOf(by.get('blog/scripted.html')!.body)).toEqual([['other', { type: 'page', target: 'page:html:blog/other.html' }]]);
    expect(by.get('blog/scripted.html')!.notes.join(' ')).not.toContain('base address');
  });

  it('says a stylesheet too large to keep is too large, and counts only new pages toward the most an import brings', async () => {
    const root = mkdtempSync(join(scratch, 'limits-'));
    write(root, 'index.html', '<link rel="stylesheet" href="big.css"><p>Home</p>');
    write(root, 'big.css', `body{}${' '.repeat(1024 * 1024 + 10)}`);
    for (let i = 1; i <= 200; i++) write(root, `p${String(i).padStart(3, '0')}.html`, `<p>Page ${i}</p>`);
    const source = await readStaticSite(root, {});
    const skipped = source.skipped.join('\n');
    expect(skipped).toContain('1 file the stylesheets use that is larger than the import takes (big.css: 1.0 MB)');
    expect(skipped).not.toMatch(/big\.css.*isn’t in the folder|no page shows or links to \(.*big\.css/);
    // 201 pages: the last waits for another import, which brings it once the first 200 are in the project.
    expect(source.pages).toHaveLength(200);
    expect(skipped).toContain(
      '1 more page: an import brings at most 200 new ones. Import the same folder again afterwards to bring the rest.'
    );
    const siteKey = source.siteKey!;
    const here = Object.fromEntries(
      source.pages!.map((p) => {
        const id = importedPageId(siteKey, p.postId!);
        return [id, { id, route: `/${p.slug}/` }];
      })
    );
    const next = await readStaticSite(root, here);
    expect(next.pages).toHaveLength(201);
  });
});

describe('a website’s declared colors and fonts (#5513)', () => {
  const tempSite = (files: Record<string, string>) => {
    const root = mkdtempSync(join(scratch, 'brand-'));
    for (const [rel, data] of Object.entries(files)) write(root, rel, data);
    return root;
  };
  const page = '<html><head><title>Home</title><link rel="stylesheet" href="css/site.css"></head><body><h1>Hi</h1></body></html>';

  it('reads them from its linked stylesheets, an imported one before the one importing it, and keeps the stylesheet whole', async () => {
    const root = tempSite({
      'index.html': page,
      'css/site.css': '@import "base.css";\nbody { color: #222; }',
      'css/base.css': 'body { color: #999; background-color: #fffaf0; }\n:root { --brand: #c0392b }'
    });
    const source = await readStaticSite(root, {});
    const by = Object.fromEntries((source.brandTokens ?? []).map((e) => [e.segments.join('.'), e.value]));
    expect(by).toEqual({ 'color.text': '#222222', 'color.background': '#fffaf0', 'color.brand': '#c0392b' });
    expect(source.siteFiles?.stylesheets.map((f) => f.rel)).toEqual(['css/site.css', 'css/base.css']);
  });

  it('takes a stylesheet once, where it is first reached: before the one importing it', async () => {
    const root = tempSite({
      'index.html':
        '<html><head><title>Home</title><link rel="stylesheet" href="a.css"><link rel="stylesheet" href="b.css"></head><body><h1>Hi</h1></body></html>',
      'a.css': '@import "b.css";\nbody { color: #111 }',
      'b.css': 'body { color: #222 }'
    });
    const by = Object.fromEntries(((await readStaticSite(root, {})).brandTokens ?? []).map((e) => [e.segments.join('.'), e.value]));
    expect(by['color.text']).toBe('#111111');
  });

  it('leaves a sheet imported for a media query out, and takes each sheet once where it is first reached', async () => {
    const root = tempSite({
      'index.html': page.replace('css/site.css', 'a.css'),
      'a.css':
        '@import "base.css";\n@import "override.css";\n@import url(print.css) print;\n@import "base.css";\n@import "layered.css" layer(x) supports(display: grid);',
      'base.css': 'body { color: #111 }',
      'override.css': 'body { color: #222; background-color: #eee }',
      'print.css': 'body { background-color: #000 }',
      'layered.css': ':root { --brand: #123456 }'
    });
    const by = Object.fromEntries(((await readStaticSite(root, {})).brandTokens ?? []).map((e) => [e.segments.join('.'), e.value]));
    expect(by).toEqual({ 'color.text': '#222222', 'color.background': '#eeeeee', 'color.brand': '#123456' });
    expect(
      stylesheetRefs(
        '@import "a.css" print; @import url("a.css"); @import "b.css" layer(x) supports(selector(:is(a, b))); @import "c.css" print; @import "d.css" supports(selector([x="("])) print; @import "e.css" supports(selector([x=")\\"("])) print;'
      ).conditional
    ).toEqual(['c.css', 'd.css', 'e.css']);
    // Diamonds of imports are put in order once each, the last a sheet is reached counting.
    const diamond = Object.fromEntries(
      Array.from({ length: 24 }, (_, i) => [
        `s${i}.css`,
        `@import "s${i + 1}.css"; @import "s${i + 1}.css";\nbody { color: #${String(i % 10).repeat(3)} }`
      ])
    );
    const wide = tempSite({ 'index.html': page.replace('css/site.css', 's0.css'), ...diamond, 's24.css': ':root { --brand: #abcdef }' });
    expect(((await readStaticSite(wide, {})).brandTokens ?? []).map((e) => e.value)).toEqual(['#000000', '#abcdef']);
    expect(stylesheetRefs('@import "a.css" print; @import url("b.css") screen and (min-width: 1px); @import "c.css";').conditional).toEqual(
      ['a.css', 'b.css']
    );
  });

  it('offers them in the plan and the preview, and sets them with one token.applyPreset only when applied', async () => {
    const root = tempSite({
      'index.html': page,
      'css/site.css': ':root { --brand: #c0392b } body { color: #222; font-family: Georgia, serif }'
    });
    const state = createStarterState('blank', 'Riverside Bakery', false);
    const plan = selectPlan(planPostImport(state, await readStaticSite(root, {}), '2026-12-07'), 'skip');
    expect(postImportPreview('review', plan).brandTokens?.map((t) => [t.label, t.value, t.theme])).toEqual([
      ['Primary text', '#222222', true],
      ['Body font', expect.stringContaining('Georgia'), true],
      ['Brand', '#c0392b', true]
    ]);
    // The import's operations never set a style by themselves: the review's choice adds the preset.
    expect(planOperations(plan, new Map()).some((o) => o.type === 'token.applyPreset')).toBe(false);
    const op = { type: 'token.applyPreset', styles: plan.brandTokens!.styles } as EditOperation;
    expect(applyOperations(state, [op]).state.tokens.overrides['color.brand']).toBe('#c0392b');
  });

  it('offers nothing for a site that declares nothing, a font the site can’t show, or when the plan brings no content', async () => {
    const state = createStarterState('blank', 'Riverside Bakery', false);
    const bare = tempSite({ 'index.html': page, 'css/site.css': '.x { color: red }' });
    expect((await readStaticSite(bare, {})).brandTokens).toBeUndefined();
    const web = tempSite({ 'index.html': page, 'css/site.css': 'body { font-family: "Some Webfont", serif }' });
    const plan = planPostImport(state, await readStaticSite(web, {}), '2026-12-07');
    expect(plan.brandTokens).toBeUndefined();
  });
});

describe('planning a plain static website into a project (#4562)', () => {
  it('puts its home page into Home when asked, each other page at its address, its links to the pages they become', async () => {
    const root = bakery();
    const state = createStarterState('blank', 'Riverside Bakery', false);
    const offered = planPostImport(state, await readStaticSite(root, {}), '2026-12-07');
    // The home page is offered for Home, and goes there only when asked.
    expect(offered.frontPage).toMatchObject({ title: 'Riverside Bakery', into: false });
    expect(offered.collection.create).toBe(false);
    const plan = selectPlan(planPostImport(state, await readStaticSite(root, {}), '2026-12-07', { frontPage: 'home' }), 'skip');
    expect(plan.frontPage).toMatchObject({ into: true });
    expect(plan.pages.map((p) => [p.from, p.route, p.redirectFrom ?? null])).toEqual([
      ['index.html', '/', null],
      ['about.html', '/about/', '/about.html'],
      ['team/index.html', '/team/', null]
    ]);
    expect(plan.siteFiles?.stylesheets.map((s) => s.rel)).toEqual(['css/site.css', 'css/print.css']);
    const after = commit(state, plan);
    const realRoot = (await import('node:fs')).realpathSync(root);
    const aboutId = importedPageId(`folder:${importedFolderId(realRoot)}`, 'about.html');
    expect(after.pages[aboutId]).toMatchObject({ route: '/about/', title: 'About us' });
    const home = after.pages[after.site.homePageId];
    expect(home.importedFrom).toBe(importedPageId(`folder:${importedFolderId(realRoot)}`, 'index.html'));
    // Home's links go to the pages made, by their IDs; the old address of a page is kept working.
    expect(JSON.stringify(home.nodes)).toContain(`"target":"${aboutId}"`);
    expect(redirectRecords(after).map((r) => r.from)).toContain('/about.html');
    // The review says where it comes from and what it left out.
    const preview = postImportPreview('p1', plan);
    expect(preview.kind).toBe('static-site');
    expect(preview.siteFiles).toEqual({ stylesheets: ['css/site.css', 'css/print.css'], fonts: 1, pictures: 1 });
  });

  it('replaces Home’s sections with its home page when asked, rather than adding it below them (#5311)', async () => {
    const root = bakery();
    const state = createStarterState('business', 'Riverside Bakery', false);
    const home = state.pages[state.site.homePageId];
    const before = [...home.rootIds];
    expect(before.length).toBeGreaterThan(0);
    // Offered while Home has sections, and chosen only when asked.
    const offered = planPostImport(state, await readStaticSite(root, {}), '2026-12-07');
    expect(offered.frontPage).toMatchObject({ into: false, sections: before.length, replaceable: true });
    expect(offered.frontPage?.replace).toBeUndefined();
    // Added to Home, its sections all stay above the import.
    const added = commit(
      state,
      selectPlan(planPostImport(state, await readStaticSite(root, {}), '2026-12-07', { frontPage: 'home' }), 'skip')
    );
    expect(added.pages[home.id].rootIds.slice(0, before.length)).toEqual(before);
    // In their place, they go: Home keeps its ID and address, and only the import's sections are on it.
    // What Home told search engines goes with its sections, leaving the import's own.
    home.seo = { ...home.seo, title: 'Interiors by Riverside', noindex: true, canonical: 'https://interiors.example/' };
    const plan = selectPlan(planPostImport(state, await readStaticSite(root, {}), '2026-12-07', { frontPage: 'replace' }), 'skip');
    expect(plan.frontPage).toMatchObject({ into: true, sections: before.length, replaceable: true, replace: true });
    expect(plan.pages.find((p) => p.from === 'index.html')?.notes).toContain(
      `It was the old website’s front page, so it takes the place of the Home page’s ${before.length} sections.`
    );
    const after = commit(state, plan);
    const replaced = after.pages[after.site.homePageId];
    expect(after.site.homePageId).toBe(home.id);
    expect(replaced.route).toBe('/');
    expect(replaced.rootIds.length).toBeGreaterThan(0);
    expect(replaced.rootIds.filter((id) => before.includes(id))).toEqual([]);
    for (const id of before) expect(Object.hasOwn(replaced.nodes, id)).toBe(false);
    expect(replaced.title).toBe('Riverside Bakery');
    expect(replaced.seo.title).toBeUndefined();
    expect(replaced.seo.noindex).toBeFalsy();
    expect(replaced.seo.canonical).toBeUndefined();
    expect(replaced.seo.description).toBe('Fresh bread every morning.');
    expect(JSON.stringify(replaced.nodes)).toContain('Fresh bread');
    // The shared header and footer stay, still linking to Home.
    expect(JSON.stringify(after.site.shell.header)).toContain(home.id);
    expect(JSON.stringify(after.site.shell.footer)).toContain(home.id);
    // Its review says what goes.
    expect(postImportPreview('p1', plan).frontPage).toMatchObject({ into: true, replace: true });
  });

  it('offers Replace Home only while Home has sections that can go (#5311)', async () => {
    const root = bakery();
    // An empty Home: adding to it is all there is.
    const blank = createStarterState('blank', 'Riverside Bakery', false);
    const empty = planPostImport(blank, await readStaticSite(root, {}), '2026-12-07', { frontPage: 'replace' });
    expect(empty.frontPage).toMatchObject({ into: true, sections: 0 });
    expect(empty.frontPage?.replaceable).toBeUndefined();
    expect(empty.frontPage?.replace).toBeUndefined();
    // A front page with nothing to put on Home never takes the place of its sections.
    const bare = mkdtempSync(join(scratch, 'bare-'));
    write(bare, 'index.html', '<html><head><title>Bare</title></head><body><script>go()</script></body></html>');
    write(bare, 'about.html', '<html><head><title>About</title></head><body><p>About</p></body></html>');
    const business = createStarterState('business', 'Riverside Bakery', false);
    const nothing = planPostImport(business, await readStaticSite(bare, {}), '2026-12-07', { frontPage: 'replace' });
    expect(nothing.frontPage?.sections).toBeGreaterThan(0);
    expect(nothing.frontPage?.replaceable).toBeUndefined();
    expect(nothing.frontPage?.replace).toBeUndefined();
    // Nor does one of pictures alone, which may not all be there by the time it is imported.
    write(bare, 'index.html', '<html><head><title>Bare</title></head><body><img src="a.jpg" alt=""></body></html>');
    write(bare, 'a.jpg', JPEG);
    const pictures = planPostImport(business, await readStaticSite(bare, {}), '2026-12-07', { frontPage: 'replace' });
    expect(pictures.frontPage?.sections).toBeGreaterThan(0);
    expect(pictures.frontPage?.replaceable).toBeUndefined();
    // A locked section stays, so nothing of Home is replaced.
    const state = createStarterState('business', 'Riverside Bakery', false);
    const home = state.pages[state.site.homePageId];
    const lockedFirst = structuredClone(state);
    lockedFirst.pages[home.id].nodes[home.rootIds[0]].locked = true;
    const locked = selectPlan(planPostImport(lockedFirst, await readStaticSite(root, {}), '2026-12-07', { frontPage: 'replace' }), 'skip');
    expect(locked.frontPage?.replaceable).toBeUndefined();
    expect(locked.frontPage?.replace).toBeUndefined();
    expect(commit(lockedFirst, locked).pages[home.id].rootIds.slice(0, home.rootIds.length)).toEqual(home.rootIds);
  });

  it('keeps a folder’s own page at the folder’s address before a page file of the same name, and spells it as routes are', async () => {
    const root = mkdtempSync(join(scratch, 'clash-'));
    write(root, 'index.html', '<html><body><p>Home</p></body></html>');
    write(root, 'about.html', '<html><head><title>About file</title></head><body><p>File</p></body></html>');
    write(root, 'about/index.html', '<html><head><title>About folder</title></head><body><p>Folder</p></body></html>');
    write(root, 'Contact.html', '<html><head><title>Contact</title></head><body><p>Write</p></body></html>');
    const state = createStarterState('blank', 'Riverside Bakery', false);
    const plan = planPostImport(state, await readStaticSite(root, {}), '2026-12-07');
    const at = new Map(plan.pages.map((p) => [p.from, [p.route, p.redirectFrom ?? null]]));
    // `/about/` was the folder's page's: it stays there, and the file's own old address still leads to the file's page.
    expect(at.get('about/index.html')).toEqual(['/about/', null]);
    expect(at.get('about.html')).toEqual(['/about-2/', '/about.html']);
    // A file named with a capital is the page at its address as routes spell it, its old address kept as it was.
    expect(at.get('Contact.html')).toEqual(['/contact/', '/Contact.html']);
    // An old address with letters beyond ASCII and a space is kept as a browser asks for it, unescaped.
    write(root, 'Café Menu.html', '<html><body><p>Menu</p></body></html>');
    const again = planPostImport(state, await readStaticSite(root, {}), '2026-12-07');
    expect(again.pages.find((p) => p.from === 'Café Menu.html')).toMatchObject({
      oldPath: '/Café Menu.html',
      redirectFrom: '/Café Menu.html'
    });
    commit(state, again);
  });

  it('gives a starter’s page at a folder’s address to that folder’s page, not a page file made into the same address', async () => {
    const root = mkdtempSync(join(scratch, 'starter-'));
    write(root, 'index.html', '<p>Home</p>');
    write(root, 'about.html', '<html><head><title>About file</title></head><body><p>File</p></body></html>');
    write(root, 'about/index.html', '<html><head><title>About folder</title></head><body><p>Folder</p></body></html>');
    const state = createStarterState('business', 'Riverside Bakery', false);
    const starterAbout = Object.values(state.pages).find((p) => p.route === '/about/')!;
    expect(starterAbout).toBeDefined();
    const offered = planPostImport(state, await readStaticSite(root, {}), '2026-12-07');
    const offers = (offered.starterPages ?? []).filter((o) => o.route === '/about/');
    expect(offers.map((o) => o.title)).toEqual(['About folder']);
    const plan = selectPlan(
      planPostImport(state, await readStaticSite(root, {}), '2026-12-07', { replaceStarter: [offers[0].key] }),
      'skip'
    );
    const at = new Map(plan.pages.map((p) => [p.from, [p.route, p.redirectFrom ?? null]]));
    expect(at.get('about/index.html')).toEqual(['/about/', null]);
    expect(at.get('about.html')).toEqual(['/about-2/', '/about.html']);
    const after = commit(state, plan);
    expect(after.pages[starterAbout.id]).toMatchObject({ route: '/about/', title: 'About folder' });
  });

  it('brings the same pages again as the same pages, wherever they have moved', async () => {
    const root = bakery();
    const state = createStarterState('blank', 'Riverside Bakery', false);
    const first = commit(state, selectPlan(planPostImport(state, await readStaticSite(root, {}), '2026-12-07'), 'skip'));
    const again = selectPlan(planPostImport(first, await readStaticSite(root, {}), '2026-12-07'), 'skip');
    expect(again.pages.every((p) => p.existing)).toBe(true);
  });
});

describe('pictures inside a page’s tables (#5300)', () => {
  /** A team page laid out as old sites were: a table, each cell a photo over a name, one photo missing from the folder. */
  function teamSite(): string {
    const root = mkdtempSync(join(scratch, 'team-'));
    write(
      root,
      'index.html',
      `<html><head><title>Our team</title></head><body><h1>Our team</h1>
<table><tr><td><img src="images/ann.jpg" alt="Ann"><br>Ann, baker</td><td><img src="images/bob.jpg" alt="Bob"><br>Bob, owner</td></tr>
<tr><td><table><tr><td><img src="images/cat.jpg" alt="Cat"></td></tr></table></td><td><figure><img src="images/ann.jpg" alt="Ann again"><figcaption>Ann at work</figcaption></figure></td></tr></table>
<table><tr><td><img src="images/bob.jpg" alt="Bob alone"></td></tr></table>
<table><tr><td><a href="ann.html"><img src="images/ann.jpg" alt="Ann linked"></a><br>Ann</td><td>Bob<img src="images/cat.jpg" alt="Cat beside"><br>Cat</td></tr></table>
<p>Come and say hello.</p></body></html>`
    );
    write(root, 'images/ann.jpg', JPEG);
    write(root, 'images/cat.jpg', JPEG);
    return root;
  }

  it('reads each picture in a table as a picture after the table, its words kept in the table', async () => {
    const root = teamSite();
    const source = await readStaticSite(root, {});
    const [page] = source.pages!;
    const ann = source.media.find((m) => m.ref === 'images/ann.jpg')!;
    const bob = source.media.find((m) => m.ref === 'images/bob.jpg')!;
    const cat = source.media.find((m) => m.ref === 'images/cat.jpg')!;
    expect(ann).toMatchObject({ path: join(root, 'images', 'ann.jpg') });
    expect(bob).toMatchObject({ problem: 'it is not in the chosen folder' });
    expect(page.body.map((b) => b.type)).toEqual([
      'h2',
      'table',
      'image',
      'image',
      'image',
      'image',
      'image',
      'table',
      'image',
      'image',
      'p'
    ]);
    expect(page.body.filter((b) => b.type === 'image')).toEqual([
      { type: 'image', assetId: ann.key, alt: 'Ann' },
      { type: 'image', assetId: bob.key, alt: 'Bob' },
      { type: 'image', assetId: cat.key, alt: 'Cat' },
      { type: 'image', assetId: ann.key, alt: 'Ann again', caption: 'Ann at work' },
      // A table that held only a picture leaves the picture alone.
      { type: 'image', assetId: bob.key, alt: 'Bob alone' },
      { type: 'image', assetId: ann.key, alt: 'Ann linked' },
      { type: 'image', assetId: cat.key, alt: 'Cat beside' }
    ]);
    // A caption goes with its picture, and the break under a photo with the photo: a row left with no words shows none.
    const table = page.body[1];
    expect(table.type === 'table' && table.rows.map((r) => r.map((c) => c.map((s) => s.text).join('')))).toEqual([
      ['Ann, baker', 'Bob, owner']
    ]);
    // A linked photo over a name leaves the name alone; a break after words still parts them from the words under it.
    const last = page.body[7];
    expect(last.type === 'table' && last.rows.map((r) => r.map((c) => c.map((s) => s.text).join('')))).toEqual([['Ann', 'Bob\nCat']]);
    // Each picture counted once, a nested table's too.
    expect(page.notes).toContain('7 pictures in its tables were moved out of them: a table holds words alone.');
  });

  it('brings a table’s pictures into Assets and onto the page, and names the one the folder lacks', async () => {
    const root = teamSite();
    const state = createStarterState('blank', 'Team', false);
    const plan = selectPlan(planPostImport(state, await readStaticSite(root, {}), '2026-12-07'), 'skip');
    expect(plan.media.map((m) => m.ref).sort()).toEqual(['images/ann.jpg', 'images/cat.jpg']);
    expect(plan.missing.map((m) => m.ref)).toContain('images/bob.jpg');
    // The review counts the two pictures found and names the one the folder lacks.
    const preview = postImportPreview('p1', plan);
    expect(preview).toMatchObject({ pictures: 2, missingCount: 1 });
    // Named for each place the page shows it, counted once.
    expect(preview.missing.map((m) => m.ref)).toEqual(['images/bob.jpg', 'images/bob.jpg']);
    expect(plan.pages[0].notes.join(' ')).not.toMatch(/the site’s design has no gallery/);
    // Each found picture comes into Assets and onto the page, after the table's words.
    const after = commit(state, plan);
    const assetIds = Object.keys(after.assets.assets);
    expect(assetIds).toHaveLength(2);
    const page = after.pages[importedPageId(`folder:${importedFolderId(realpathSync(root))}`, 'index.html')];
    const nodes = JSON.stringify(page.nodes);
    for (const id of assetIds) expect(nodes).toContain(`"${id}"`);
    expect(nodes.indexOf('Bob, owner')).toBeGreaterThan(-1);
    expect(nodes.indexOf('Bob, owner')).toBeLessThan(nodes.indexOf(`"${assetIds[0]}"`));
  });
});
