/**
 * Static site generator archives (#2130): posts in nested year and topic folders, MDX files, JSON front matter, and
 * the old addresses a post's settings give.
 */
import { afterAll, describe, expect, it } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import type { ProjectState, RichText } from '@shared/types';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { validateOperation, type EditOperation } from '@shared/ops';
import { redirectRecords } from '@shared/redirects';
import { readMarkdownFolder } from '../../src/main/posts-import/folder';
import { planOperations, planPostImport, selectPlan } from '../../src/main/posts-import/plan';
import { generateHostRedirects } from '@generator/host-redirects';
import { publishedState } from '@engine/published-state';
import { postImportPreview } from '../../src/main/posts-import/preview';
import { cpuTime } from './cpu-time';

const scratch = mkdtempSync(join(tmpdir(), 'posts-archives-'));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

function folder(files: Record<string, string>): string {
  const dir = mkdtempSync(join(scratch, 'md-'));
  for (const [name, body] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, name)), { recursive: true });
    writeFileSync(join(dir, name), body);
  }
  return dir;
}

const post = (title: string, settings = '', body = 'Text.') => `---\ntitle: ${title}\ndate: 2024-01-01\n${settings}---\n${body}`;
const site = (): ProjectState => createStarterState('business', 'Riverside Bakery', false);
const words = (body: RichText) => body.map((b) => ('spans' in b ? b.spans.map((s) => s.text).join('') : '')).join('\n');

describe('nested folders', () => {
  it('reads posts at any depth, but not from `_`, `.` or node_modules folders', async () => {
    const source = await readMarkdownFolder(
      folder({
        'top.md': post('Top'),
        '2024/wood-ash-chemistry.md': post('Wood ash'),
        '2024/topics/glaze/index.md': post('Glaze'),
        '_drafts/no.md': post('No'),
        '.cache/no.md': post('No'),
        'node_modules/pkg/no.md': post('No'),
        '2024/_drafts/no.md': post('No'),
        '2024/node_modules/no.md': post('No')
      }),
      {}
    );
    expect(source.posts.map((p) => p.from).sort()).toEqual(['2024/topics/glaze/index.md', '2024/wood-ash-chemistry.md', 'top.md']);
    expect(source.posts.find((p) => p.title === 'Glaze')!.slug).toBe('glaze');
  });

  it('reads nested posts of a site’s posts folder', async () => {
    const source = await readMarkdownFolder(
      folder({ 'hugo.toml': '', 'content/about.md': post('About'), 'content/posts/2024/wood-ash/index.md': post('Wood ash') }),
      {}
    );
    expect(source.posts.map((p) => p.from)).toEqual(['content/posts/2024/wood-ash/index.md']);
  });
});

describe('MDX and JSON front matter', () => {
  it('reads .mdx posts, leaving out their JSX and saying so', async () => {
    const body =
      "import Chart from '../components/Chart.astro';\nexport const meta = { a: 1 };\n\nBefore.\n\n<Chart data={[1, 2]} />\n\n<Callout type=\"warn\">\nInside words.\n</Callout>\n\n{/* a comment */}\n\nUse `<Tag />` in code.\n\n```jsx\nimport x from 'y';\n<Kept />\n```\n";
    const source = await readMarkdownFolder(folder({ 'a.mdx': post('MDX', '', body) }), {});
    const [p] = source.posts;
    const all = words(p.body) + JSON.stringify(p.body);
    expect(all).toContain('Before.');
    expect(all).toContain('Inside words.');
    expect(all).toContain('<Tag />');
    expect(all).toContain('<Kept />');
    expect(all).toContain("import x from 'y';");
    expect(all).not.toContain('components/Chart');
    expect(all).not.toContain('export const');
    expect(all).not.toContain('a comment');
    expect(p.notes.join(' ')).toMatch(/MDX/);
    expect(p.notes.join(' ')).toContain('Chart');
    expect(p.notes.join(' ')).toContain('Callout');
  });

  it('reads JSON front matter', async () => {
    const source = await readMarkdownFolder(
      folder({
        'a.md': '{\n  "title": "From JSON",\n  "date": "2024-02-03",\n  "draft": false,\n  "tags": ["bread", "oven"]\n}\n\nBody { braces }.'
      }),
      {}
    );
    const [p] = source.posts;
    expect([p.title, p.date, p.draft, p.tags.map((t) => t.label)]).toEqual(['From JSON', '2024-02-03', false, ['bread', 'oven']]);
    expect(words(p.body)).toBe('Body { braces }.');
  });
});

describe('old addresses', () => {
  const files = {
    'a.md': post('Alpha', 'url: /2019/03/alpha/\naliases:\n  - /old/alpha/\n  - /older/alpha.html\n'),
    'b.md': post('Beta', 'permalink: /journal/beta/\nredirect_from: /b/\n'),
    'c.md': post('Gamma', 'permalink: /blog/c/\n')
  };

  it('keeps front-matter addresses and redirect lists working, and shows them in the review', async () => {
    const state = site();
    const source = await readMarkdownFolder(folder(files), {});
    const plan = selectPlan(planPostImport(state, source, '2026-11-24'), 'skip');
    expect(plan.problems).toEqual([]);
    const ops = planOperations(plan, new Map(), []).map((op) => (validateOperation(op) as { op: EditOperation }).op);
    const { state: after } = applyOperations(state, ops);
    expect(
      redirectRecords(after)
        .map((r) => r.from)
        .sort()
    ).toEqual(['/2019/03/alpha/', '/b/', '/journal/beta/', '/old/alpha/', '/older/alpha.html']);
    // Each to its own post.
    const id = (title: string) => plan.posts.find((p) => p.title === title)!.entryId;
    expect(Object.fromEntries(redirectRecords(after).map((r) => [r.from, r.entryId]))).toEqual({
      '/2019/03/alpha/': id('Alpha'),
      '/old/alpha/': id('Alpha'),
      '/older/alpha.html': id('Alpha'),
      '/journal/beta/': id('Beta'),
      '/b/': id('Beta')
    });
    const preview = postImportPreview('x', plan);
    expect(preview.redirects).toBe(5);
    expect(JSON.stringify(preview.posts.find((p) => p.title === 'Alpha'))).toContain('/older/alpha.html');
  });
});

/** Import `files` into `state`, as the review's commit does. */
async function bring(state: ProjectState, dir: string, existing: 'skip' | 'update' = 'skip') {
  const plan = selectPlan(planPostImport(state, await readMarkdownFolder(dir, {}), '2026-11-24'), existing);
  expect(plan.problems).toEqual([]);
  const ops = planOperations(plan, new Map(), []).map((op) => {
    const checked = validateOperation(op);
    expect(checked).toMatchObject({ ok: true });
    return (checked as { op: EditOperation }).op;
  });
  return { plan, after: applyOperations(state, ops).state };
}
const froms = (s: ProjectState) =>
  redirectRecords(s)
    .map((r) => r.from)
    .sort();

describe('page bundles', () => {
  const files = {
    'content/posts/guide/index.md': post('Guide'),
    'content/posts/guide/appendix.md': post('Appendix'),
    'content/posts/section/_index.md': post('Section'),
    'content/posts/section/one.md': post('One')
  };

  it('in a Hugo site, reads a folder with an index.md as one post', async () => {
    const source = await readMarkdownFolder(folder({ 'hugo.toml': '', ...files }), {});
    expect(source.posts.map((p) => p.title)).toEqual(['Guide', 'One']);
  });

  it('elsewhere, reads the posts beside an index too', async () => {
    const source = await readMarkdownFolder(
      folder({
        'astro.config.mjs': '',
        'src/content/blog/2024/index.mdx': post('Index'),
        'src/content/blog/2024/wood-ash.mdx': post('Wood ash')
      }),
      {}
    );
    expect(source.posts.map((p) => p.title)).toEqual(['Index', 'Wood ash']);
  });

  describe('translations (#3656)', () => {
    const gallery = {
      'Image Gallery/index.md': post('Image Gallery', 'slug: image-gallery\n'),
      'Image Gallery/index.ja.md': post('写真ギャラリー', 'slug: image-gallery\n'),
      'Image Gallery/index.zh-hant-tw.md': post('圖片庫', 'slug: image-gallery\n'),
      'Image Gallery/photo.jpg': 'jpg'
    };

    it('leaves out a page bundle’s translations when its posts folder is chosen, and keeps the address for the original', async () => {
      const state = site();
      const source = await readMarkdownFolder(folder(gallery), {});
      expect(source.posts.map((p) => p.from)).toEqual(['Image Gallery/index.md']);
      expect(source.skipped.filter((s) => /translation/.test(s))).toEqual([
        'Image Gallery/index.ja.md: it is a translation of Image Gallery/index.md, and an import brings each post in one language.',
        'Image Gallery/index.zh-hant-tw.md: it is a translation of Image Gallery/index.md, and an import brings each post in one language.'
      ]);
      const { plan } = await bring(state, folder(gallery));
      expect(plan.posts.map((p) => [p.title, p.slug])).toEqual([['Image Gallery', 'image-gallery']]);
    });

    it('names a page bundle’s translations when the whole site is chosen', async () => {
      const source = await readMarkdownFolder(
        folder({ 'hugo.toml': '', ...Object.fromEntries(Object.entries(gallery).map(([k, v]) => [`content/post/${k}`, v])) }),
        {}
      );
      expect(source.posts.map((p) => p.from)).toEqual(['content/post/Image Gallery/index.md']);
      expect(source.skipped.filter((s) => /translation/.test(s))).toEqual([
        'content/post/Image Gallery/index.ja.md: it is a translation of content/post/Image Gallery/index.md, and an import brings each post in one language.',
        'content/post/Image Gallery/index.zh-hant-tw.md: it is a translation of content/post/Image Gallery/index.md, and an import brings each post in one language.'
      ]);
    });

    it('leaves out a loose translation beside its post, in a folder or a site', async () => {
      const loose = {
        'winter.md': post('Winter'),
        'winter.fr.md': post('Hiver'),
        'Spring.md': post('Spring'),
        'spring.de.md': post('Frühling'),
        'summer.en-us.md': post('Summer'),
        'autumn.md': post('Autumn'),
        'autumn.sl-rozaj.md': post('Jesen'),
        ...Object.fromEntries(['notes', 'notes.old', 'notes.new', 'notes.v2', 'notes.fr-v2'].map((n) => [`${n}.md`, post(n)]))
      };
      const source = await readMarkdownFolder(folder(loose), {});
      // A name with a language in it but no post of that name beside it is a post, and so is one whose suffix is a word or
      // no language at all.
      const posts = [
        'Spring.md',
        'autumn.md',
        'notes.fr-v2.md',
        'notes.md',
        'notes.new.md',
        'notes.old.md',
        'notes.v2.md',
        'summer.en-us.md',
        'winter.md'
      ];
      expect(source.posts.map((p) => p.from)).toEqual(posts);
      // Hugo reads a file's name in lowercase, so `spring.de.md` is `Spring.md`'s.
      expect(source.skipped).toEqual([
        'autumn.sl-rozaj.md: it is a translation of autumn.md, and an import brings each post in one language.',
        'spring.de.md: it is a translation of Spring.md, and an import brings each post in one language.',
        'winter.fr.md: it is a translation of winter.md, and an import brings each post in one language.'
      ]);
      const inSite = await readMarkdownFolder(
        folder({ 'hugo.toml': '', ...Object.fromEntries(Object.entries(loose).map(([k, v]) => [`content/posts/${k}`, v])) }),
        {}
      );
      expect(inSite.posts.map((p) => p.from)).toEqual(posts.map((f) => `content/posts/${f}`));
      expect(inSite.skipped).toEqual(source.skipped.map((s) => `content/posts/${s.replace(' of ', ' of content/posts/')}`));
    });

    it('takes a site’s translated home page for no post of its own', async () => {
      const source = await readMarkdownFolder(
        folder({ 'index.md': post('Home'), 'index.ja.md': post('ホーム'), 'content/post/real.md': post('Real') }),
        {}
      );
      expect(source.posts.map((p) => p.from)).toEqual(['content/post/real.md']);
      expect(source.skipped).toEqual([]);
      // A word after the name is no translation: the folder's posts are its own.
      const own = await readMarkdownFolder(
        folder({ 'index.md': post('Home'), 'index.new.md': post('New'), 'content/post/real.md': post('Real') }),
        {}
      );
      expect(own.posts.map((p) => p.from)).toEqual(['index.md', 'index.new.md']);
    });
  });

  it('leaves an old site’s posts folder inside an archive to that site', async () => {
    const source = await readMarkdownFolder(
      folder({ 'mine.md': post('Mine'), 'src/content/blog/old.md': post('Old'), 'content/posts/older.md': post('Older') }),
      {}
    );
    expect(source.posts.map((p) => p.title)).toEqual(['Mine']);
  });
});

describe('links between nested and MDX posts', () => {
  it('goes to the other post by its file', async () => {
    const source = await readMarkdownFolder(folder({ '2023/a.mdx': post('A', '', '[next](../2024/b.mdx)'), '2024/b.mdx': post('B') }), {});
    expect(JSON.stringify(source.posts[0].body)).toContain('post:md:2024/b.mdx');
  });
});

describe('reading MDX', () => {
  const read = async (body: string) => (await readMarkdownFolder(folder({ 'a.mdx': post('A', '', body) }), {})).posts[0];

  it('keeps HTML elements, and words indented inside a component, as text', async () => {
    const p = await read(
      '<Note>\n    Indented words.\n</Note>\n\n<div className="x">\n\nIn a div.\n\n</div>\n\n> <Note>\n> Quoted words.\n> </Note>\n\n- <Kbd>Esc</Kbd> closes{" "}it'
    );
    expect(p.unread).toBeUndefined();
    expect(p.body.map((b) => b.type)).toEqual(['p', 'p', 'blockquote', 'ul']);
    expect(JSON.stringify(p.body)).toContain('Quoted words.');
    expect(JSON.stringify(p.body)).toContain('Esc closes it');
  });

  it('keeps a post whose MDX can’t be read as a draft, saying why', async () => {
    const p = await read('<Open>\n\nNever closed.');
    expect([p.unread, p.draft, p.body]).toEqual([true, true, []]);
    expect(p.notes.join(' ')).toContain('could not be read as MDX');
  });
});

describe('code laid out over lines', () => {
  const read = async (body: string) =>
    (await readMarkdownFolder(folder({ 'a.mdx': post('A', '', body), 'next.mdx': post('Next') }), {})).posts[0];

  it('keeps attributes of a tag split over lines out of the text', async () => {
    const p = await read('Before <Callout\n  tone="info">inside</Callout> after.');
    expect(words(p.body).replace(/\s+/g, ' ')).toBe('Before inside after.');
  });

  it('reads Markdown on its own lines inside an HTML element, and keeps its attributes', async () => {
    const p = await read('<div>\n**Bold** and [next](./next.mdx).\n</div>\n\nSee <a href="https://example.com/x">this</a>.');
    expect(words(p.body)).not.toContain('**');
    expect(JSON.stringify(p.body)).toContain('post:md:next.mdx');
    expect(JSON.stringify(p.body)).toContain('https://example.com/x');
  });

  it('keeps a list nested inside components nested', async () => {
    const p = await read('<Outer>\n  Intro.\n\n  <Inner>\n    - Parent\n      - Child\n  </Inner>\n</Outer>');
    expect(p.body.flatMap((b) => ('items' in b ? [[b.items.map((i) => i[0].text), b.depth ?? 0]] : []))).toEqual([
      [['Parent'], 0],
      [['Child'], 1]
    ]);
  });
});

describe('layouts and settings of the generators', () => {
  it('reads a Jekyll site’s category posts folders', async () => {
    const source = await readMarkdownFolder(
      folder({
        '_config.yml': '',
        '_posts/2024-01-01-news.md': post('News'),
        'movies/horror/_posts/2024-01-02-review.md': post('Review'),
        'about.md': post('About')
      }),
      {}
    );
    expect(source.posts.map((p) => p.title)).toEqual(['News', 'Review']);
  });

  it('reads an Astro site’s content/posts without Hugo’s bundle rule', async () => {
    const source = await readMarkdownFolder(
      folder({ 'astro.config.mjs': '', 'content/posts/2024/index.md': post('Index'), 'content/posts/2024/launch.md': post('Launch') }),
      {}
    );
    expect(source.posts.map((p) => p.title)).toEqual(['Index', 'Launch']);
  });

  it('reads fenced JSON, and JSON after a blank line, keeping a draft a draft', async () => {
    const source = await readMarkdownFolder(
      folder({
        'a.md': '---json\n{"title": "Fenced", "date": "2024-01-01", "draft": true}\n---\nBody',
        'b.md': '\n{"title": "Blank", "date": "2024-01-01", "draft": true}\n\nBody'
      }),
      {}
    );
    expect(source.posts.map((p) => [p.title, p.draft, words(p.body)])).toEqual([
      ['Fenced', true, 'Body'],
      ['Blank', true, 'Body']
    ]);
  });

  it('reads Eleventy’s JavaScript front matter without running it, and names what it can’t read (#3657)', async () => {
    const source = await readMarkdownFolder(
      folder({
        'fifthpost.md': '---js\nconst title = "This is a fifth post";\nconst date = "2023-01-23";\nconst draft = true;\n---\nBody',
        'object.md': "---js\n{\n  title: 'Object', // said\n  date: \"2024-02-03\",\n  tags: ['a', `b`],\n}\n---\nBody",
        'computed.md': '---js\nconst title = "Computed";\nconst date = new Date(Date.now());\n---\nBody',
        'published.md': '---js\nconst title = "Published";\nconst date = "2023-01-24";\nconst draft = false;\n---\nBody',
        'scheduled.md': '---js\nconst date = "2023-01-25";\nconst publishDate = lookup();\n---\nBody',
        '2024-01-01-later.md': '---js\nconst date = new Date("2099-01-01".trim());\n---\nBody',
        '2020-01-01-broken.md': '---js\n{ title: "Broken",\n---\nBody',
        'masked.md': '---js\nconst date = lookup();\nconst published_at = "2020-01-01";\n---\nBody',
        'published-at.md':
          '---js\nconst date = "2020-01-02";\nconst draft = false;\nconst published = true;\nconst published_at = lookup();\n---\nBody'
      }),
      {}
    );
    const byFile = Object.fromEntries(source.posts.map((p) => [p.from, p]));
    expect([
      byFile['fifthpost.md'].title,
      byFile['fifthpost.md'].date,
      byFile['fifthpost.md'].draft,
      words(byFile['fifthpost.md'].body)
    ]).toEqual(['This is a fifth post', '2023-01-23', true, 'Body']);
    expect([
      byFile['object.md'].title,
      byFile['object.md'].date,
      byFile['object.md'].draft,
      byFile['object.md'].tags.map((t) => t.label),
      words(byFile['object.md'].body)
    ]).toEqual(['Object', '2024-02-03', false, ['a', 'b'], 'Body']);
    const computed = byFile['computed.md'];
    expect(byFile['fifthpost.md'].draftReason).toBeUndefined();
    expect([byFile['published.md'].title, byFile['published.md'].date, byFile['published.md'].draft]).toEqual([
      'Published',
      '2023-01-24',
      false
    ]);
    expect([computed.title, computed.date, computed.draft, computed.draftReason, words(computed.body)]).toEqual([
      'Computed',
      null,
      true,
      'its date setting is JavaScript the import can’t read',
      'Body'
    ]);
    expect(computed.notes).toContain(
      'Some of its settings could not be read (its date is set by JavaScript the import can’t read; it runs JavaScript that could change its settings).'
    );
    // A publication day worked out when it runs may be still to come: held, its date kept.
    expect([byFile['scheduled.md'].date, byFile['scheduled.md'].draft, byFile['scheduled.md'].draftReason]).toEqual([
      '2023-01-25',
      true,
      'its publishdate setting is JavaScript the import can’t read'
    ]);
    // So may a date, whatever the file's name says.
    expect([byFile['2024-01-01-later.md'].draft, byFile['2024-01-01-later.md'].draftReason]).toEqual([
      true,
      'its date setting is JavaScript the import can’t read'
    ]);
    expect([byFile['masked.md'].draft, byFile['masked.md'].draftReason]).toEqual([
      true,
      'its date setting is JavaScript the import can’t read'
    ]);
    expect([byFile['published-at.md'].draft, byFile['published-at.md'].draftReason]).toEqual([
      true,
      'its published_at setting is JavaScript the import can’t read'
    ]);
    // JavaScript that can't be read at all: named, its text kept, the post held.
    const broken = byFile['2020-01-01-broken.md'];
    expect([broken.title, broken.date, broken.draft, broken.draftReason, words(broken.body)]).toEqual([
      'broken',
      '2020-01-01',
      true,
      'its draft setting is JavaScript the import can’t read',
      'Body'
    ]);
    expect(broken.notes).toContain('Some of its settings could not be read (its settings are JavaScript the import can’t read).');
  });

  it('reads a list under a comment, an .htm address as a file, and a link by a post’s old address', async () => {
    const source = await readMarkdownFolder(
      folder({
        'a.md': post('A', 'permalink: /archive/index.htm\naliases: # former\n  # first\n  - /legacy/special.html\n'),
        'special.md': post('Special'),
        'z.md': post('Z', '', '[old](/legacy/special.html)')
      }),
      {}
    );
    expect(source.posts[0].oldAddresses).toEqual(['/archive/index.htm', '/legacy/special.html']);
    expect(JSON.stringify(source.posts[2].body)).toContain('post:md:a.md');
  });

  it('keeps the spelling it can, and refuses one among the website’s pictures', async () => {
    const { plan, after } = await bring(site(), folder({ 'a.md': post('A', 'url: /Old/\naliases: [/old/, /assets/m1.png]\n') }));
    expect(froms(after)).toEqual(['/old/']);
    expect(plan.posts[0].lostAddresses).toBe(2);
  });
});

describe('the harder spellings', () => {
  it('keeps a draft a draft however its JSON is fenced, and leaves indented JSON as code', async () => {
    const json = '{"title": "Private", "draft": true, "permalink": "/p/"}';
    const source = await readMarkdownFolder(
      folder({ 'a.md': `--- json\n${json}\n---\nBody`, 'b.md': `---\n${json}\n---\nBody`, 'c.md': `\n    ${json}\n\nBody` }),
      {}
    );
    expect(source.posts.slice(0, 2).map((p) => [p.title, p.draft, p.oldAddresses, words(p.body)])).toEqual([
      ['Private', true, ['/p/'], 'Body'],
      ['Private', true, ['/p/'], 'Body']
    ]);
    expect(source.posts[2].title).toBe('c');
    expect(JSON.stringify(source.posts[2].body)).toContain('Private');
  });

  it('reads headings under a blank line inside a component as headings', async () => {
    const [p] = (await readMarkdownFolder(folder({ 'a.mdx': post('A', '', '<Note>\n\n    Intro.\n\n    ## Next\n\n</Note>') }), {})).posts;
    expect(p.body.map((b) => b.type)).toEqual(['p', 'h2']);
  });

  it('never links by an old address that can’t be kept, and lets one post’s bad spelling leave another’s', async () => {
    const dir = folder({
      'a.md': post('A', 'aliases: [/old/Special/]\n'),
      'b.md': post('B', 'aliases:\n  - /old/special/\n# more\n  - /two/\n'),
      'c.md': post('C', '', '[x](/old/special/)')
    });
    const source = await readMarkdownFolder(dir, {});
    expect(JSON.stringify(source.posts[2].body)).toContain('post:md:b.md');
    expect(source.posts[1].oldAddresses).toEqual(['/old/special/', '/two/']);
    const { after } = await bring(site(), dir);
    expect(froms(after)).toEqual(['/old/special/', '/two/']);
  });

  it('holds a draft whose JSON has spaces before it', async () => {
    const [p] = (await readMarkdownFolder(folder({ 'a.md': '  {"title": "Private", "draft": true}\n\nBody' }), {})).posts;
    expect([p.title, p.draft, words(p.body)]).toEqual(['Private', true, 'Body']);
  });

  it('keeps a list at the margin nested after indented words inside a component', async () => {
    const [p] = (await readMarkdownFolder(folder({ 'a.mdx': post('A', '', '<Note>\n\n    Intro.\n\n- Parent\n  - Child\n\n</Note>') }), {}))
      .posts;
    expect(p.body.flatMap((b) => ('items' in b ? [b.depth ?? 0] : []))).toEqual([0, 1]);
  });

  it('links by a file’s old address ending .md, but never by one the website can’t keep', async () => {
    const dir = folder({
      'a.md': post('A', 'aliases: [/archive/old.md, /old/-special/]\n'),
      'c.md': post('C', '', '[x](/archive/old.md) [y](/old/-special/)')
    });
    const body = JSON.stringify((await readMarkdownFolder(dir, {})).posts[1].body);
    expect(body.match(/post:md:a\.md/g)).toHaveLength(1);
  });

  it('reads a long tag split over many lines quickly', async () => {
    const body = `<Note a={\`\n${'>\n'.repeat(30_000)}\`}>inside</Note>`;
    const dir = folder({ 'a.mdx': post('A', '', body) });
    expect(await cpuTime(() => readMarkdownFolder(dir, {}))).toBeLessThan(2000);
  });

  it('keeps an Astro-like site beside a Gemfile from Hugo’s bundle rule', async () => {
    const source = await readMarkdownFolder(
      folder({
        Gemfile: '',
        'config.json': '{}',
        'content/posts/2024/index.md': post('Index'),
        'content/posts/2024/launch.md': post('Launch')
      }),
      {}
    );
    expect(source.posts.map((p) => p.title)).toEqual(['Index', 'Launch']);
  });

  it('takes a quoted expression for text, keeps a quoted tag’s line, and links by a deep address', async () => {
    const quoted = '> Before\n> <Note a="1"\n> >\n> ---\n> </Note>';
    const deep = '/docs/a/b/c/d/e/f/legacy/';
    const source = await readMarkdownFolder(
      folder({
        'a.mdx': '  {"Welcome"}\n\nText',
        'b.mdx': post('B', `aliases: [${deep}]\n`, quoted),
        'c.md': post('C', '', `[x](${deep})`)
      }),
      {}
    );
    expect(source.posts[0].notes.join(' ')).not.toContain('JSON');
    expect(source.posts[1].body.map((b) => b.type)).not.toContain('h2');
    expect(JSON.stringify(source.posts[2].body)).toContain('post:md:b.mdx');
  });

  it('keeps only so many old addresses from one import', async () => {
    const files = Object.fromEntries(
      Array.from({ length: 51 }, (_, i) => [
        `p${i}.md`,
        post(`P${i}`, `aliases: [${Array.from({ length: 50 }, (_, j) => `/o/${i}-${j}/`).join(', ')}]\n`)
      ])
    );
    const plan = planPostImport(site(), await readMarkdownFolder(folder(files), {}), '2026-11-24', { check: false });
    expect(plan.posts.reduce((n, p) => n + (p.addressRedirects?.length ?? 0), 0)).toBe(1000);
    expect(plan.posts.reduce((n, p) => n + (p.lostAddresses ?? 0), 0)).toBe(1550);
  });
});

describe('JSON front matter edges', () => {
  it('leaves a body opening with a shortcode alone, and holds back a post whose JSON is damaged', async () => {
    const source = await readMarkdownFolder(
      folder({ 'a.md': '{{< figure src="a.jpg" >}}\n\nText', 'b.md': '{\n "title": "B",\n "draft": true,\n}\n\nText' }),
      {}
    );
    expect(source.posts[0].notes.join(' ')).not.toContain('JSON');
    expect([source.posts[1].draft, source.posts[1].draftReason]).toEqual([true, 'its draft setting could not be read']);
  });

  it('reads braces inside its text, and passes over nested settings', async () => {
    const [p] = (
      await readMarkdownFolder(
        folder({ 'a.md': '{"title": "A } \\" {", "date": "2024-01-01", "params": {"x": 1}, "weight": 2}\nBody' }),
        {}
      )
    ).posts;
    expect([p.title, p.date, p.notes]).toEqual([
      'A } " {',
      '2024-01-01',
      ['Left out its frontmatter settings “weight”, “params”: a post has no place to keep them.']
    ]);
  });
});

describe('old addresses that need care', () => {
  it('reads a relative alias from beside the post’s url, and only then', async () => {
    const source = await readMarkdownFolder(
      folder({
        'a.md': post('A', 'url: /journal/2024/wood-ash.html\naliases: [../legacy/wood-ash.html, old/]\n'),
        'b.md': post('B', 'url: /a/b/\naliases: [c]\n'),
        'c.md': post('C', 'aliases: [old]\n')
      }),
      {}
    );
    expect(source.posts.map((p) => p.oldAddresses)).toEqual([
      ['/journal/2024/wood-ash.html', '/journal/legacy/wood-ash.html', '/journal/2024/old/'],
      ['/a/b/', '/a/c/'],
      undefined
    ]);
  });

  it('says which can’t keep working, and keeps the rest', async () => {
    const state = site();
    const taken = Object.values(state.pages).find((p) => p.route !== '/')!.route;
    const { plan, after } = await bring(
      state,
      folder({
        'a.md': post(
          'A',
          `permalink: /journal/:title/\nurl: https://old.example/2019/a/?x=1#top\naliases: [relative, ${taken}, /Mixed/Case/, /kept/, /KEPT/, /deep/er/than/a/page/goes/]\n`
        ),
        'b.md': post('B', 'redirect_from:\n  - https://old.example/old/b.html\n  - /shared/\npermalink: false\n'),
        'c.md': post('C', 'redirect_from: /shared/\n')
      })
    );
    expect(froms(after)).toEqual(['/deep/er/than/a/page/goes/', '/kept/', '/old/b.html']);
    const [a, b, c] = plan.posts;
    expect(a.lostAddresses).toBe(5);
    expect(a.notes.filter((n) => n.includes('can’t keep working'))).toHaveLength(5);
    expect([b.lostAddresses, c.lostAddresses]).toEqual([1, 1]);
    const preview = postImportPreview('x', plan);
    expect([preview.redirects, preview.redirectsLost]).toEqual([3, 7]);
  });

  it('sends a draft’s old addresses on only once it is published', async () => {
    const { plan, after } = await bring(
      site(),
      folder({ 'a.md': post('A', 'draft: true\naliases: [/one/, /two/]\n'), 'b.md': post('B', 'aliases: [/three/]\n') })
    );
    const preview = postImportPreview('x', plan);
    expect([preview.redirects, preview.redirectsPending]).toEqual([3, 2]);
    expect(froms(after)).toEqual(['/one/', '/three/', '/two/']);
    const rules = JSON.stringify(generateHostRedirects(publishedState(after)));
    expect(rules).toContain('/three/');
    expect(rules).not.toContain('/one/');
  });

  it('adds an address given since the last import only when the post is updated', async () => {
    const dir = folder({ 'a.md': post('A', 'aliases: [/one/]\n') });
    const { after: first } = await bring(site(), dir);
    writeFileSync(join(dir, 'a.md'), post('A', 'aliases: [/one/, /two/]\n'));
    const skipped = await bring(structuredClone(first), dir);
    expect(froms(skipped.after)).toEqual(['/one/']);
    expect(postImportPreview('x', planPostImport(first, await readMarkdownFolder(dir, {}), '2026-11-24')).update?.addresses).toEqual({
      kept: 1,
      pending: 0,
      lost: 0
    });
    const updated = await bring(structuredClone(first), dir, 'update');
    expect(froms(updated.after)).toEqual(['/one/', '/two/']);
    const again = await bring(structuredClone(updated.after), dir, 'update');
    expect(froms(again.after)).toEqual(['/one/', '/two/']);
    expect(again.plan.posts[0].lostAddresses).toBeUndefined();
  });
});
