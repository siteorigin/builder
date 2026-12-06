/**
 * The files a WordPress post links to (#3876): a PDF menu, a recording, a video, beside the pictures it shows. Each one
 * in the site's uploads is brought into Assets with the post, from the folder beside the export or, when the author
 * asks, downloaded from the old site; its links download it from the new site. One the library won't take, or that
 * can't be found, is named in the review, and its links keep the old site's addresses.
 */
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import type { AssetRecord, LinkValue, ProjectState, RichText } from '@shared/types';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { normalizeRichText } from '@engine/values';
import { validateState } from '@pipeline/validate';
import { validateOperation, type EditOperation } from '@shared/ops';
import { linkFromTarget, spanRuns } from '@shared/richtext';
import { linkRoutes } from '@shared/archives';
import { resolveLink } from '../../src/generator/index';
import { readWordPress } from '../../src/main/posts-import/wxr';
import { readMarkdownFolder } from '../../src/main/posts-import/folder';
import { emptyReport, htmlToRichText } from '../../src/main/posts-import/html';
import { planOperations, planPostImport } from '../../src/main/posts-import/plan';
import { postImportPreview } from '../../src/main/posts-import/preview';
import { createDownloadStore, downloadPictures } from '../../src/main/posts-import/download';
import { AdapterError } from '../../src/main/sources/registry';
import type { ImageFetcher } from '../../src/main/sources/run';

const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'posts-import-files-')));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

const SITE = 'https://riverside.example';
const UP = `${SITE}/wp-content/uploads/2024/05`;
const PDF = Buffer.from('%PDF-1.4\n1 0 obj\n<<>>\nendobj\ntrailer\n<<>>\n%%EOF\n');

/** A WordPress export of one post whose text is `body`, with `files` beside it in its uploads folder; `site`: its address, if it names one. */
function exportWith(body: string, files: Record<string, string | Buffer> = {}, site: string | null = SITE): string {
  const dir = mkdtempSync(join(scratch, 'wxr-'));
  const item = `<wp:post_id>1</wp:post_id><wp:post_type>post</wp:post_type><title><![CDATA[Menus]]></title><link><![CDATA[${site ?? ''}/2024/05/menus/]]></link><wp:status><![CDATA[publish]]></wp:status><wp:post_date><![CDATA[2024-05-01 00:00:00]]></wp:post_date><content:encoded><![CDATA[${body}]]></content:encoded>`;
  writeFileSync(
    join(dir, 'export.xml'),
    `<?xml version="1.0"?><rss xmlns:wp="w" xmlns:content="c" xmlns:dc="d" xmlns:excerpt="e"><channel>${site ? `<link>${site}</link>` : ''}<wp:wxr_version>1.2</wp:wxr_version><item>${item}</item></channel></rss>`
  );
  for (const [name, bytes] of Object.entries(files)) {
    mkdirSync(join(dir, 'uploads', '2024', '05'), { recursive: true });
    writeFileSync(join(dir, 'uploads', '2024', '05', name), bytes);
  }
  return join(dir, 'export.xml');
}

const links = (body: RichText): Array<[string, LinkValue]> =>
  body.flatMap((b) =>
    spanRuns(b)
      .flat()
      .flatMap((s) => (s.link ? [[s.text, s.link] as [string, LinkValue]] : []))
  );
const site = (): ProjectState => createStarterState('business', 'Riverside Bakery', false);

const BODY = [
  `<p>See our <a href="${UP}/menu.pdf">menu</a>, the <a href="/wp-content/uploads/2024/05/setup.exe">installer</a> and <a href="https://supplier.example/wp-content/uploads/spec.pdf">their spec sheet</a>.</p>`,
  `<p><img src="${UP}/logo.svg" alt="Logo"></p>`,
  `[audio mp3="${UP}/talk.mp3"][/audio]`,
  `<figure class="wp-block-video"><video controls src="${UP}/tour.mp4?_=1"><source src="${UP}/tour.mp4" type="video/mp4"><a href="${UP}/tour.mp4">tour.mp4</a></video></figure>`
].join('\n');

describe('reading the files a WordPress post links to (#3876)', () => {
  it('keeps each file of the uploads a post links to or plays, found beside the export or offered for downloading', async () => {
    const path = exportWith(BODY, { 'menu.pdf': PDF, 'logo.svg': '<svg xmlns="http://www.w3.org/2000/svg"/>' });
    const source = await readWordPress(path, {});
    const uploads = realpathSync(join(path, '..', 'uploads', '2024', '05'));
    const byRef = (end: string) => source.media.find((m) => m.ref.endsWith(end))!;
    expect(byRef('menu.pdf')).toMatchObject({ file: true, path: join(uploads, 'menu.pdf'), fallback: `${UP}/menu.pdf` });
    expect(byRef('menu.pdf').problem).toBeUndefined();
    // A kind the library doesn't take is never looked for, nor offered: the review names it at once.
    expect(byRef('setup.exe')).toMatchObject({
      file: true,
      problem: 'it is a .exe file, which is not a kind of file the library takes',
      fallback: `${UP}/setup.exe`
    });
    expect(byRef('setup.exe').download).toBeUndefined();
    // An SVG drawing the post shows is a picture now.
    expect(byRef('logo.svg')).toMatchObject({ path: join(uploads, 'logo.svg') });
    expect(byRef('logo.svg').file).toBeUndefined();
    // A player's file, missing beside the export, may be downloaded when the author asks; WordPress's `?_=1` names no other file.
    expect(byRef('talk.mp3')).toMatchObject({ file: true, notFound: true, download: `${UP}/talk.mp3` });
    expect(source.media.filter((m) => m.ref.includes('tour.mp4'))).toEqual([
      expect.objectContaining({ file: true, notFound: true, download: `${UP}/tour.mp4` })
    ]);
    // Another site's file stays a link to it.
    expect(source.media.some((m) => m.ref.includes('supplier.example'))).toBe(false);

    const read = links(source.posts[0].body);
    const keyOf = (end: string) => byRef(end).key;
    expect(read).toEqual([
      ['menu', { type: 'document', target: keyOf('menu.pdf') }],
      ['installer', { type: 'document', target: keyOf('setup.exe') }],
      ['their spec sheet', { type: 'url', target: 'https://supplier.example/wp-content/uploads/spec.pdf' }],
      ['talk.mp3', { type: 'document', target: keyOf('talk.mp3') }],
      ['tour.mp4', { type: 'document', target: keyOf('tour.mp4') }]
    ]);
    // A player turned into its link is not said to be dropped, nor its closing [/audio] said to be removed.
    expect(source.posts[0].notes.join(' ')).not.toMatch(/player|embed|\[audio\]/i);
  });

  it('drops a player that names no file, as before, and reads one left open', () => {
    const opts = { image: () => null, link: (href: string) => ({ type: 'url' as const, target: href }), wordpress: { footnotes: [] } };
    const report = emptyReport();
    expect(links(htmlToRichText('<p>Listen: <audio controls></audio></p>', opts, report))).toEqual([]);
    expect(report.embeds).toEqual(['']);
    // Its own file, each source's and the link it offers a browser that plays none: each a link of its own.
    expect(
      links(htmlToRichText(`<p><video src="${UP}/a.webm"><source src="${UP}/a.mp4"><a href="${UP}/a.ogv">Download</a>`, opts))
    ).toEqual([
      ['a.webm', { type: 'url', target: `${UP}/a.webm` }],
      ['a.mp4', { type: 'url', target: `${UP}/a.mp4` }],
      ['a.ogv', { type: 'url', target: `${UP}/a.ogv` }]
    ]);
    expect(links(htmlToRichText(`<p><audio controls><a href="${UP}/b.mp3">b</a></audio></p>`, opts))).toEqual([
      ['b.mp3', { type: 'url', target: `${UP}/b.mp3` }]
    ]);
    // WordPress's own `?_=N` names no other file, before a fragment too; many repeats never crowd out another file.
    const repeats = Array.from({ length: 20 }, (_, i) => `<source src="${UP}/c.mp3?_=${i}#t=5">`).join('');
    expect(links(htmlToRichText(`<p><audio src="${UP}/c.mp3?_=1#t=5">${repeats}<source src="${UP}/c.ogg"></audio></p>`, opts))).toEqual([
      ['c.mp3', { type: 'url', target: `${UP}/c.mp3#t=5` }],
      ['c.ogg', { type: 'url', target: `${UP}/c.ogg` }]
    ]);
    // Outside a WordPress post (a Markdown folder's), a player is left out as it always was.
    expect(links(htmlToRichText(`<p><video src="${UP}/a.webm"></video></p>`, { image: () => null, link: opts.link }))).toEqual([]);
  });
});

describe('which links are to the site’s own uploads (#3876)', () => {
  it('reads an old http:// link to the site as its https:// one, and a file named with a # by its escaped address', async () => {
    const path = exportWith(
      `<p><a href="http://riverside.example/wp-content/uploads/2024/05/menu.pdf">menu</a> <a href="${UP}/menu%23winter.pdf">winter</a> <a href="${UP}/guide.pdf#page=3">page 3</a></p>`,
      { 'menu.pdf': PDF, 'menu#winter.pdf': PDF }
    );
    const source = await readWordPress(path, {});
    const uploads = realpathSync(join(path, '..', 'uploads', '2024', '05'));
    expect(source.media.map((m) => [m.path, m.fallback, m.problem])).toEqual([
      [join(uploads, 'menu.pdf'), `${UP}/menu.pdf`, undefined],
      [join(uploads, 'menu#winter.pdf'), `${UP}/menu%23winter.pdf`, undefined],
      // One not beside the export keeps the page it opened at, should its link go to the old site.
      [undefined, `${UP}/guide.pdf#page=3`, expect.any(String)]
    ]);
    expect(source.media[2].download).toBe(`${UP}/guide.pdf`);
    expect(links(source.posts[0].body).map(([, l]) => l.type)).toEqual(['document', 'document', 'document']);
  });

  it('never keeps a user name or password an upload’s address was written with', async () => {
    const source = await readWordPress(
      exportWith('<p><a href="https://ann:secret@riverside.example/wp-content/uploads/2024/05/price-list.pdf">prices</a></p>'),
      {}
    );
    expect(source.media.map((m) => [m.ref, m.fallback])).toEqual([[`${UP}/price-list.pdf`, `${UP}/price-list.pdf`]]);
    const { state } = applyOperations(site(), planOperations(planPostImport(site(), source, '2026-11-24'), new Map(), []));
    expect(JSON.stringify(Object.values(state.collections.posts.entries)[0].body)).not.toContain('secret');
  });

  it('never takes another host named without a scheme for the site, when the export names no address', async () => {
    const source = await readWordPress(
      exportWith(
        '<p><a href="//cdn.example/wp-content/uploads/spec.pdf">spec</a> <a href="/wp-content/uploads/2024/05/menu.pdf">menu</a></p>',
        { 'menu.pdf': PDF },
        null
      ),
      {}
    );
    expect(source.media.map((m) => m.ref)).toEqual(['/wp-content/uploads/2024/05/menu.pdf']);
    expect(links(source.posts[0].body).map(([text, l]) => [text, l.type])).not.toContainEqual(['spec', 'document']);
  });
});

describe('a Markdown folder’s links to library files (#3876)', () => {
  it('keeps only the words of a link to a file of the project the post was written for', async () => {
    const dir = mkdtempSync(join(scratch, 'md-'));
    writeFileSync(
      join(dir, 'a.md'),
      '---\ntitle: A\ndate: 2024-04-04\n---\nGet [the guide](document:a_guide) or [the site](https://example.com).'
    );
    const source = await readMarkdownFolder(dir, {});
    expect(links(source.posts[0].body)).toEqual([['the site', { type: 'url', target: 'https://example.com' }]]);
    expect(JSON.stringify(source.posts[0].body)).toContain('the guide');
  });
});

describe('planning and importing the files a post links to (#3876)', () => {
  it('names each file left out in the review, and points the links at the library or the old site', async () => {
    const source = await readWordPress(exportWith(BODY, { 'menu.pdf': PDF, 'logo.svg': '<svg xmlns="http://www.w3.org/2000/svg"/>' }), {});
    const s = site();
    const plan = planPostImport(s, source, '2026-11-24');
    expect(plan.problems).toEqual([]);
    expect(plan.missing.map((m) => [m.ref.split('/').pop(), m.file ?? false, m.download !== undefined])).toEqual([
      ['setup.exe', true, false],
      ['talk.mp3', true, true],
      ['tour.mp4', true, true]
    ]);
    const preview = postImportPreview('r', plan);
    expect(preview).toMatchObject({ pictures: 1, files: 1, missingCount: 0, missingFileCount: 3, downloads: { offered: 2, files: 2 } });

    // The PDF and the drawing as the library adds them; the rest not added.
    const menu = plan.media.find((m) => m.ref.endsWith('menu.pdf'))!;
    const logo = plan.media.find((m) => m.ref.endsWith('logo.svg'))!;
    const assets: AssetRecord[] = [
      {
        id: 'a_menu',
        name: 'menu',
        file: 'static/assets/menu-1a2b3c4d.pdf',
        mime: 'application/pdf',
        bytes: PDF.length,
        hash: 'h1',
        kind: 'document',
        originalName: 'menu.pdf',
        createdAt: '2026-01-01T00:00:00.000Z'
      },
      {
        id: 'a_logo',
        name: 'logo',
        file: 'static/assets/logo-5e6f7a8b.svg',
        mime: 'image/svg+xml',
        bytes: 40,
        hash: 'h2',
        kind: 'image',
        createdAt: '2026-01-01T00:00:00.000Z'
      }
    ];
    const ops = planOperations(
      plan,
      new Map([
        [menu.key, 'a_menu'],
        [logo.key, 'a_logo']
      ]),
      assets
    );
    const checked = ops.map((op) => {
      const v = validateOperation(op);
      expect(v).toMatchObject({ ok: true });
      return (v as { op: EditOperation }).op;
    });
    const { state } = applyOperations(s, checked);
    const entry = Object.values(state.collections.posts.entries)[0];
    expect(links(entry.body as RichText)).toEqual([
      ['menu', { type: 'document', target: 'a_menu' }],
      ['installer', { type: 'url', target: `${UP}/setup.exe` }],
      ['their spec sheet', { type: 'url', target: 'https://supplier.example/wp-content/uploads/spec.pdf' }],
      ['talk.mp3', { type: 'url', target: `${UP}/talk.mp3` }],
      ['tour.mp4', { type: 'url', target: `${UP}/tour.mp4` }]
    ]);
    expect(validateState(state).filter((d) => d.code === 'LINK_BROKEN')).toEqual([]);
    // The site downloads the PDF from its own folder, under the name it was imported with.
    expect(resolveLink({ type: 'document', target: 'a_menu' }, { state } as Parameters<typeof resolveLink>[1])).toMatchObject({
      href: '/assets/menu-1a2b3c4d.pdf',
      download: 'menu.pdf'
    });
    // A recording's and a video's the same way; a picture's never.
    const files = structuredClone(state);
    files.assets.assets.a_talk = {
      id: 'a_talk',
      name: 'talk',
      file: 'static/assets/talk-1a2b3c4d.mp3',
      mime: 'audio/mpeg',
      bytes: 10,
      hash: 'h3',
      kind: 'audio',
      originalName: 'talk.mp3',
      createdAt: ''
    } as AssetRecord;
    files.assets.assets.a_tour = {
      id: 'a_tour',
      name: 'tour',
      file: 'static/assets/tour-1a2b3c4d.mp4',
      mime: 'video/mp4',
      bytes: 10,
      hash: 'h4',
      kind: 'video',
      originalName: 'tour.mp4',
      createdAt: ''
    } as AssetRecord;
    const ctx = { state: files } as Parameters<typeof resolveLink>[1];
    expect(resolveLink({ type: 'document', target: 'a_talk' }, ctx)).toMatchObject({
      href: '/assets/talk-1a2b3c4d.mp3',
      download: 'talk.mp3'
    });
    expect(resolveLink({ type: 'document', target: 'a_tour' }, ctx)).toMatchObject({
      href: '/assets/tour-1a2b3c4d.mp4',
      download: 'tour.mp4'
    });
    expect(resolveLink({ type: 'document', target: 'a_logo' }, ctx)).toBeNull();
  });

  it('keeps a link whose file could not be added at its old address, and a relative one with none as its words', async () => {
    const source = await readWordPress(exportWith(`<p><a href="${UP}/menu.pdf" target="_blank">menu</a></p>`, { 'menu.pdf': PDF }), {});
    const plan = planPostImport(site(), source, '2026-11-24');
    const { state } = applyOperations(site(), planOperations(plan, new Map(), []));
    expect(links(Object.values(state.collections.posts.entries)[0].body as RichText)).toEqual([
      ['menu', { type: 'url', target: `${UP}/menu.pdf`, newTab: true }]
    ]);

    // An export that names no site address: a missing file's relative link has nowhere to go, and keeps its words.
    const relative = await readWordPress(exportWith('<p>Our <a href="/wp-content/uploads/2024/05/menu.pdf">menu</a>.</p>', {}, null), {});
    expect(relative.media).toEqual([expect.objectContaining({ file: true, notFound: true })]);
    expect(relative.media[0].fallback).toBeUndefined();
    const lost = applyOperations(site(), planOperations(planPostImport(site(), relative, '2026-11-24'), new Map(), [])).state;
    const body = Object.values(lost.collections.posts.entries)[0].body as RichText;
    expect(links(body)).toEqual([]);
    expect(JSON.stringify(body)).toContain('menu');
  });
});

describe('downloading the files a post links to (#3876)', () => {
  const fetcher =
    (answers: Record<string, { mime: string; bytes: Uint8Array }>): ImageFetcher =>
    async (url, _max, _signal, check) => {
      const refused = check(url);
      if (refused) throw new AdapterError('image', refused);
      const a = answers[url];
      if (!a) throw new AdapterError('image', 'a picture could not be loaded (404)');
      return { ...a, size: a.bytes.byteLength };
    };

  it('keeps a file only when its server says it is the kind its address names, and it is no web page', async () => {
    const store = await createDownloadStore(realpathSync(mkdtempSync(join(scratch, 'dl-'))));
    const page = new TextEncoder().encode('<!DOCTYPE html><html><body>Not found</body></html>');
    const fetchImage = fetcher({
      [`${UP}/menu.pdf`]: { mime: 'application/pdf', bytes: new Uint8Array(PDF) },
      [`${UP}/talk.mp3`]: { mime: 'text/html; charset=utf-8', bytes: page },
      [`${UP}/price-list.pdf`]: { mime: 'application/octet-stream', bytes: page },
      [`${UP}/tour.mp4`]: { mime: 'video/mp4', bytes: new Uint8Array(0) },
      [`${UP}/logo.svg`]: { mime: 'image/svg+xml', bytes: new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"/>') },
      // A server that names no type sends the file itself, or a login page behind a byte-order mark and a comment.
      [`${UP}/hours.pdf`]: { mime: 'application/octet-stream', bytes: new Uint8Array(PDF) },
      [`${UP}/stock.csv`]: {
        mime: 'application/octet-stream',
        bytes: new Uint8Array([
          0xef,
          0xbb,
          0xbf,
          ...new TextEncoder().encode('<!-- cache -->\n<!DOCTYPE html><html><body>Sign in</body></html>')
        ])
      }
    });
    const urls = [
      `${UP}/menu.pdf`,
      `${UP}/talk.mp3`,
      `${UP}/price-list.pdf`,
      `${UP}/tour.mp4`,
      `${UP}/logo.svg`,
      `${UP}/hours.pdf`,
      `${UP}/stock.csv`
    ];
    await downloadPictures(store, urls, { signal: new AbortController().signal, fetchImage });
    const got = urls.map((u) => store.outcomes.get(u));
    expect(got[0]).toEqual({ path: expect.stringMatching(/menu\.pdf$/) });
    expect(got.slice(1, 4)).toEqual([
      { problem: 'riverside.example sent text/html, not the MP3 audio its address names' },
      { problem: 'riverside.example sent a web page instead of the file' },
      { problem: 'it arrived empty' }
    ]);
    expect(got[4]).toEqual({ path: expect.stringMatching(/logo\.svg$/) });
    expect(got[5]).toEqual({ path: expect.stringMatching(/hours\.pdf$/) });
    expect(readFileSync((got[5] as { path: string }).path).equals(PDF)).toBe(true);
    expect(got[6]).toEqual({ problem: 'riverside.example sent a web page instead of the file' });
    rmSync(store.dir, { recursive: true, force: true });
  });
});

describe('links to library files in text (#3876)', () => {
  const withFiles = () => {
    const s = site();
    s.assets.assets.a_talk = {
      id: 'a_talk',
      name: 'talk',
      file: 'static/assets/talk-1a2b3c4d.mp3',
      mime: 'audio/mpeg',
      bytes: 10,
      hash: 'h',
      kind: 'audio',
      createdAt: ''
    } as AssetRecord;
    s.assets.assets.a_tour = {
      id: 'a_tour',
      name: 'tour',
      file: 'static/assets/tour-1a2b3c4d.mp4',
      mime: 'video/mp4',
      bytes: 10,
      hash: 't',
      kind: 'video',
      createdAt: ''
    } as AssetRecord;
    s.assets.assets.a_pic = {
      id: 'a_pic',
      name: 'pic',
      file: 'static/assets/pic-1a2b3c4d.jpg',
      mime: 'image/jpeg',
      bytes: 10,
      hash: 'p',
      kind: 'image',
      createdAt: ''
    } as AssetRecord;
    return s;
  };

  it('keeps a download link in any text, to a document, a recording or a video, never to a picture', () => {
    const s = withFiles();
    const text = (target: string) => [{ type: 'p', spans: [{ text: 'Listen', link: { type: 'document', target } }] }];
    expect(normalizeRichText(text('a_talk'), s, 'Text')).toEqual([
      { type: 'p', spans: [{ text: 'Listen', link: { type: 'document', target: 'a_talk' } }] }
    ]);
    expect(normalizeRichText('[Listen](document:a_talk)', s, 'Text')).toEqual([
      { type: 'p', spans: [{ text: 'Listen', link: { type: 'document', target: 'a_talk' } }] }
    ]);
    expect(normalizeRichText(text('a_tour'), s, 'Text')).toEqual(text('a_tour'));
    expect(() => normalizeRichText(text('a_pic'), s, 'Text')).toThrow(/is not in the library/);
    // The token every editor writes reads back as the same link, whose file the project then checks.
    expect(linkFromTarget('document:a_tour', {})).toEqual({ type: 'document', target: 'a_tour' });
    expect(linkFromTarget('document:../x', {})).toBeNull();
  });

  it('reads a download back from the address a page shows it at, as text edited on the page sends it', () => {
    const s = withFiles();
    expect(linkFromTarget('/assets/talk-1a2b3c4d.mp3', {}, false, undefined, {}, linkRoutes(s))).toEqual({
      type: 'document',
      target: 'a_talk'
    });
    expect(linkFromTarget('/assets/tour-1a2b3c4d.mp4', {}, false, undefined, {}, linkRoutes(s))).toEqual({
      type: 'document',
      target: 'a_tour'
    });
    // A picture's file is no download.
    expect(linkFromTarget('/assets/pic-1a2b3c4d.jpg', {}, false, undefined, {}, linkRoutes(s))).toBeNull();
  });
});
