// Import posts (#399): a WordPress export (published posts, a draft, categories and tags, formatted block-editor and
// classic prose, a script, a frame, an embedded video, pictures in an uploads folder beside it) and a folder of
// Markdown posts are each chosen in Import (#3695), opened from Pages' options and the Content panel, which tells them
// apart by what they hold, reviewed, cancelled once, then imported as one change that Undo takes back and Redo brings
// again. Pictures become library images with their responsive copies, old WordPress addresses keep working, and
// nothing unsafe arrives. A hostile export (entity expansion) is refused while the editor keeps answering, and a file
// Import can't read is named in the dialog. The static website has the imported blog, its redirects and its sitemap. A ZIP
// file of the export with its uploads, imported into a second project, brings its pictures from inside it (#4283).
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import { answerChoosers, createProject, eventually, launch, scratch, step, withTimeout } from './harness.mjs';

const FIXTURES = join(dirname(fileURLToPath(import.meta.url)), '..', 'unit', 'fixtures', 'posts-import');
const { WORK, cleanup } = scratch('posts-import');
const { app, win, errors } = await launch(WORK);
await createProject(win, { name: 'Riverside Bakery', parentDir: join(WORK, 'sites'), starter: 'business', sampleImages: false });
const dir = join(WORK, 'sites', 'riverside-bakery');
const snapshot = () => win.evaluate(() => window.builder.project.snapshot());
const posts = async () => Object.values((await snapshot()).state.collections.posts?.entries ?? {});

/** A real picture: a gradient, so it decodes and gets responsive copies. */
async function picture(file, width, height, format) {
  mkdirSync(dirname(file), { recursive: true });
  const px = Buffer.alloc(width * height * 3);
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) px.set([(x * 255) / width, (y * 255) / height, 120], (y * width + x) * 3);
  const img = sharp(px, { raw: { width, height, channels: 3 } });
  await (format === 'png' ? img.png() : img.jpeg({ quality: 80 })).toFile(file);
}

step('a WordPress export with its uploads folder, and a folder of Markdown posts');
const wp = join(WORK, 'wordpress');
cpSync(join(FIXTURES, 'wordpress'), wp, { recursive: true });
// Readers' comments under a post and the page (#6284): two approved on each, and one under the post still waiting.
const comment = (approved) =>
  `<wp:comment><wp:comment_author>A reader</wp:comment_author><wp:comment_author_email>reader@private.example</wp:comment_author_email><wp:comment_content>A letter</wp:comment_content><wp:comment_approved>${approved}</wp:comment_approved><wp:comment_type>comment</wp:comment_type></wp:comment>`;
const commented = { 'Winter workshop &amp; tasting': ['1', '1', '0'], 'About us': ['1', '1'] };
let commentedItems = 0;
writeFileSync(
  join(wp, 'export.xml'),
  readFileSync(join(wp, 'export.xml'), 'utf8').replace(/<item>[^]*?<\/item>/g, (item) => {
    const found = Object.entries(commented).find(
      ([title]) => item.includes(title) && /post_type>(?:<!\[CDATA\[)?(?:post|page)\b/.test(item)
    );
    if (!found) return item;
    commentedItems++;
    return item.replace('</item>', `${found[1].map(comment).join('')}</item>`);
  })
);
assert.equal(commentedItems, 2, 'the export has a post and a page with comments');
await picture(join(wp, 'uploads/2019/03/loaf.jpg'), 1600, 1000, 'jpg');
await picture(join(wp, 'uploads/2019/03/snow.jpg'), 1200, 800, 'jpg');
await picture(join(wp, 'uploads/2019/04/tart.png'), 800, 600, 'png');
const md = join(WORK, 'markdown');
cpSync(join(FIXTURES, 'markdown'), md, { recursive: true });
await picture(join(md, 'images/oven.png'), 900, 600, 'png');
await picture(join(md, 'winter-hours/snow.jpg'), 700, 500, 'jpg');

step('Pages’ options menu reviews the same export, and Cancel brings nothing');
// A new project opens on Pages, where choosing its rail button again would hide the sidebar.
const pagesTab = win.locator('.rail [aria-label="Pages"]');
if ((await pagesTab.getAttribute('aria-pressed')) !== 'true') await pagesTab.click();
const untouched = (await snapshot()).revision;
await answerChoosers(app, [{ dialog: 'open', selection: 'file', paths: [join(wp, 'export.xml')] }]);
const pageOptions = win.getByRole('button', { name: 'Pages options' });
const importDialog = win.getByRole('dialog', { name: 'Import', exact: true });
await pageOptions.click();
await win.getByRole('menuitem', { name: /^Import…/ }).click();
await importDialog.getByText('goes into the site’s pages, and any posts into Posts').waitFor();
await importDialog.getByRole('button', { name: 'Choose a file…' }).click();
await win.locator('.modal').getByRole('heading', { name: 'Import 3 posts and 1 page' }).waitFor({ timeout: 30000 });
assert.equal(await importDialog.count(), 0, 'the review takes the place of Import');
await win.locator('.modal').getByRole('button', { name: 'Cancel' }).click();
await win.locator('.modal').waitFor({ state: 'detached' });
await eventually(async () =>
  assert.ok(await pageOptions.evaluate((el) => el === document.activeElement), 'focus returns to the options button')
);
assert.equal((await snapshot()).revision, untouched, 'a cancelled review changes nothing');
assert.equal((await snapshot()).state.collections.posts, undefined, 'no blog was made');

await win.locator('.rail [aria-label="Content"]').click();
const panel = win.locator('.posts-panel');
const modal = win.locator('.modal');
/** Import… in the Posts panel, then its chooser for a file or a folder (whichever `answer` takes), answered `answer`. */
async function chooseImport(answer) {
  await answerChoosers(app, [answer]);
  // The head's Import… while there is no collection yet; the collection's options menu once there is.
  const head = panel.getByTestId('posts-import');
  if (await head.isVisible()) await head.click();
  else {
    await panel
      .getByRole('button', { name: / options$/ })
      .first()
      .click();
    await win.getByRole('menuitem', { name: /^Import…/ }).click();
  }
  await chooseIn(answer);
}
/** In the Import dialog open now, the chooser `answer` is for. */
async function chooseIn(answer) {
  await answerChoosers(app, [answer]);
  await importDialog.getByRole('button', { name: answer.selection === 'folder' ? 'Choose a folder…' : 'Choose a file…' }).click();
}

step('the review says what the WordPress export would bring, and Cancel brings nothing');
const before = (await snapshot()).revision;
await chooseImport({ dialog: 'open', selection: 'file', paths: [join(wp, 'export.xml')] });
// The export's page comes with its posts (#1847): the starter's About page has its old address, so it goes beside it.
await modal.getByRole('heading', { name: 'Import 3 posts and 1 page' }).waitFor({ timeout: 30000 });
const summary = await modal.locator('.import-summary').first().innerText();
for (const fact of [
  /Posts\s+2 published and 1 draft/,
  /Pictures\s+3 found, 1 missing/,
  /Into\s+Posts, a new collection at \/blog\//,
  /Old addresses\s+3 keep working, 1 opens the starter’s page, 3 unverified/,
  /To check\s+1 page choice, and 3 posts, listed below/,
  /Pages\s+1 published/,
  /Reader comments\s+4 approved comments on 1 post and 1 page not imported\. Comments still waiting for approval are not imported or counted\./
])
  assert.match(summary, fact, summary);
assert.match(await modal.getByTestId('post-import-comments-list').innerText(), /About us \(page\): 2 approved comments/);
// What the import does on its own waits under Import details (#5953).
await modal.getByTestId('post-import-details').locator('summary').click();
const details = await modal.getByTestId('post-import-details').innerText();
for (const fact of [/From\s+export\.xml \(https:\/\/riverside\.example\)/, /Categories: News, Workshops\s+Tag: Bread/])
  assert.match(details, fact, details);
assert.doesNotMatch(summary, /only posts are imported/, summary);
// The page asks where it goes, beside the starter's page or in its place, and says where the old links lead (#5953).
assert.match(
  await modal.getByTestId('post-import-starter-pages').innerText(),
  /“About us” and the starter’s “[^”]+” both have \/about\/[^]*Keep both pages[^]*The old site’s links to \/about\/ still open the starter’s page\./
);
assert.equal(await modal.getByTestId('post-import-row').count(), 3);
const winterRow = await modal.getByTestId('post-import-row').first().innerText();
assert.match(winterRow, /was \/2019\/03\/winter-workshop\//, winterRow);
assert.match(winterRow, /Removed a script\./, winterRow);
assert.match(winterRow, /Left out an embedded frame or player \(https:\/\/ads\.example\/banner\)\./, winterRow);
assert.match(await modal.locator('.post-import-missing').innerText(), /1 picture will be left out[^]*missing\.jpg in “Summer plans”/);
await modal.getByRole('button', { name: 'Cancel' }).click();
await modal.waitFor({ state: 'detached' });
assert.equal((await snapshot()).revision, before, 'a cancelled review changes nothing');
assert.equal((await snapshot()).state.collections.posts, undefined, 'no blog was made');

step('importing makes one change: the posts, their pictures with responsive copies, terms and old addresses');
await chooseImport({ dialog: 'open', selection: 'file', paths: [join(wp, 'export.xml')] });
await modal.getByTestId('post-import-confirm').click();
// The result stays, with where to go next (#3779): the page, the draft that lost its picture, and the redirects.
await modal.getByTestId('post-import-result-lead').waitFor({ timeout: 60000 });
assert.match(
  await modal.getByTestId('post-import-result-lead').innerText(),
  /^The import is done, but 1 missing picture was left out, so its post shows without it\. Undo import takes the whole import back\.$/
);
assert.equal(await modal.getByRole('button', { name: 'Open About us', exact: true }).count(), 1, 'the imported page is offered');
assert.equal(await modal.getByRole('button', { name: 'Open Summer plans' }).count(), 1, 'the draft that lost its picture is offered');
assert.match(
  await modal.getByTestId('post-import-addresses-done').innerText(),
  /Added 7 redirects for those that moved and those unverified\./
);
assert.equal(await modal.getByRole('button', { name: 'Review redirects' }).count(), 1);
// The conversations left on the old site, each with where it is there, in Copy list too (#6284).
const threads = await modal.getByTestId('post-import-comments-done').innerText();
assert.match(threads, /4 approved comments on 1 post and 1 page not imported[^]*SiteOrigin Studio doesn’t move the old ones into it\./);
assert.match(threads, /2 approved comments at https:\/\/riverside\.example\/2019\/03\/winter-workshop\//, threads);
assert.equal(await modal.getByTestId('post-import-thread').getByRole('button').count(), 2, 'each opens here');
await win.evaluate(() => {
  window.copiedList = '';
  Object.defineProperty(navigator, 'clipboard', {
    configurable: true,
    value: { writeText: async (text) => void (window.copiedList = text) }
  });
});
await modal.getByTestId('post-import-copy-list').click();
const copied = await win.evaluate(() => window.copiedList);
assert.match(copied, /^About us: 2 approved comments not imported\. https:\/\/riverside\.example\/about\/$/m, copied);
await modal.getByRole('button', { name: 'Close' }).last().click();
await modal.waitFor({ state: 'detached' });
await eventually(async () => assert.equal((await posts()).length, 3, 'three posts are in the project'));
const s1 = await snapshot();
const entries = Object.values(s1.state.collections.posts.entries);
const winter = entries.find((e) => e.slug === 'winter-workshop');
const spring = entries.find((e) => e.slug === 'spring-menu');
const summer = entries.find((e) => e.slug === 'summer-plans');
assert.deepEqual([winter.draft, spring.draft, summer.draft], [false, false, true], 'the draft stays a draft');
assert.equal(winter.publishedAt, '2019-03-01');
// The WordPress user is an author profile of the site's directory (#4339), saved with the project.
const [sam] = Object.values(s1.state.authors?.authors ?? {});
assert.deepEqual(
  [sam?.name, sam?.slug, sam?.imported],
  ['Sam Baker', 'sam', { kind: 'wordpress', site: 'https://riverside.example', authorId: '1' }]
);
assert.ok(existsSync(join(dir, 'siteorigin/authors.json')), 'the author directory is saved');
assert.deepEqual(winter.authors, [{ authorId: sam.id }]);
assert.deepEqual(winter.terms, { categories: ['news', 'workshops'], tags: ['bread'] });
const types = winter.body.map((b) => b.type);
assert.deepEqual(types, ['p', 'h2', 'ul', 'blockquote', 'image', 'p'], `the text keeps its structure: ${types}`);
const stored = readFileSync(join(dir, 'siteorigin/collections/posts/entries', `${winter.id}.json`), 'utf8');
assert.ok(!/alert|ads\.example|<script/i.test(stored), 'nothing unsafe is stored');
assert.ok(!/A letter|private\.example/.test(stored), 'no comment is stored');
const loaf = s1.state.assets.assets[winter.body.find((b) => b.type === 'image').assetId];
assert.equal(loaf.width, 1600, 'the original upload is imported, not its resized copy');
assert.equal(loaf.originalName, 'loaf.jpg', 'the picture keeps the name of the file that was read');
assert.ok(loaf.variants?.length, 'the picture has responsive copies');
for (const f of [loaf.file, ...loaf.variants.map((v) => v.file)]) assert.ok(existsSync(join(dir, f)), `${f} is in the project`);
assert.ok(winter.featuredImage && s1.state.assets.assets[winter.featuredImage].name === 'snow', 'the featured picture is imported');
assert.deepEqual(s1.state.site.redirects, [
  { from: '/2019/03/winter-workshop/', entryId: winter.id },
  { from: '/2019/04/spring-menu/', entryId: spring.id },
  { from: '/category/news/', custom: true, to: '/blog/category/news/', archiveOf: 'posts' },
  { from: '/category/workshops/', custom: true, to: '/blog/category/workshops/', archiveOf: 'posts' },
  { from: '/tag/bread/', custom: true, to: '/blog/tag/bread/', archiveOf: 'posts' },
  { from: '/author/sam/', custom: true, to: '/blog/author/sam/', archiveOf: 'posts' },
  { from: '/feed/', custom: true, to: '/rss.xml' }
]);
assert.ok(JSON.stringify(spring.body).includes(`"target":"${winter.id}"`), 'a link between imported posts goes to the entry');
const applied = s1.history.entries.filter((e) => e.applied).map((e) => e.label);
assert.equal(applied.at(-1), 'Import 3 posts and a page', `one change in History: ${applied}`);
const aboutPage = Object.values(s1.state.pages).find((p) => p.route === '/about-2/');
assert.equal(aboutPage?.title, 'About us', 'the export’s page is a page of the site beside the address it had');
assert.match(JSON.stringify(aboutPage.nodes), /We bake\./, 'the page keeps its text');
await win.locator('.post-body').waitFor();
assert.match(await win.locator('.post-body').innerText(), /Join us for a bread-making workshop/, 'the first post opens in the writer');

step('Undo takes the whole import back, and Redo brings it again');
const undo = await win.evaluate(() => window.builder.project.undo());
assert.equal(undo.ok, true);
await eventually(async () => assert.equal((await snapshot()).state.collections.posts, undefined, 'Undo removes the blog it made'));
assert.equal((await snapshot()).state.site.redirects, undefined, 'and the old addresses');
const redo = await win.evaluate(() => window.builder.project.redo());
assert.equal(redo.ok, true);
await eventually(async () => assert.equal((await posts()).length, 3, 'Redo brings the posts back'));

step('a folder of Markdown posts joins them');
await chooseImport({ dialog: 'open', selection: 'folder', paths: [md] });
await modal.getByRole('heading', { name: 'Import 4 posts' }).waitFor({ timeout: 30000 });
assert.match(
  await modal.getByTestId('post-import-row').first().innerText(),
  /It links to “Winter hours”, which arrives as a draft: publish that post, or change the link, before the website is exported\./,
  'the review says a published post links to a draft'
);
await modal.getByTestId('post-import-confirm').click();
await modal.waitFor({ state: 'detached', timeout: 60000 });
await eventually(async () => assert.equal((await posts()).length, 7, 'seven posts in all'));
const open = (await posts()).find((e) => e.slug === 'open-day');
assert.equal(open.title, 'Open day: meet the bakers');
assert.equal(open.draft, false, 'a post without a draft setting stays published');
assert.deepEqual(
  open.body.map((b) => b.type),
  ['p', 'h2', 'ol', 'blockquote', 'image', 'p']
);
assert.equal((await posts()).find((e) => e.slug === 'winter-hours').draft, true);
const s2 = await snapshot();
assert.deepEqual(
  Object.values(s2.state.collections.posts.settings.taxonomies.categories.terms).map((t) => t.label),
  ['News', 'Workshops', 'Events'],
  'categories with the same name are one'
);
assert.equal(
  s2.state.assets.assets[open.featuredImage].id,
  open.body.find((b) => b.type === 'image').assetId,
  'the same picture as featured and in the text is one image'
);

step('a hostile export is refused with a reason, and the editor keeps answering');
const bad = join(WORK, 'bad');
mkdirSync(bad);
const laughs = `<?xml version="1.0"?><!DOCTYPE lolz [<!ENTITY lol "lol">${Array.from({ length: 9 }, (_, i) => `<!ENTITY lol${i + 1} "${`&lol${i || ''};`.repeat(10)}">`).join('')}]><rss><channel><wp:wxr_version>1.2</wp:wxr_version><item>&lol9;</item></channel></rss>`;
writeFileSync(join(bad, 'export.xml'), laughs);
const rev = (await snapshot()).revision;
await chooseImport({ dialog: 'open', selection: 'file', paths: [join(bad, 'export.xml')] });
const answered = await win.evaluate(async () => {
  const t0 = performance.now();
  await window.builder.app.info();
  return performance.now() - t0;
});
assert.ok(answered < 1000, `the editor answers while the file is read: ${answered} ms`);
// Said in Import, which stays for another try.
const said = importDialog.getByTestId('import-message');
await eventually(async () =>
  assert.match(await said.innerText(), /export\.xml is not a WordPress export that can be read: it declares a document type/)
);
assert.equal(await modal.count(), 1, 'no review opens');
writeFileSync(join(bad, 'export.xml'), `<rss><channel><wp:wxr_version>1.2</wp:wxr_version><item><title>Cut off`);
await chooseIn({ dialog: 'open', selection: 'file', paths: [join(bad, 'export.xml')] });
await eventually(async () => assert.match(await said.innerText(), /is never closed/));
// A file Import doesn't read is named, whatever it is called.
writeFileSync(join(bad, 'menu.xml'), '%PDF-1.7\n');
await chooseIn({ dialog: 'open', selection: 'file', paths: [join(bad, 'menu.xml')] });
await eventually(async () =>
  assert.equal(await said.innerText(), '“menu.xml” looks like a PDF document. A PDF for visitors to download is added in Assets.')
);
await win.keyboard.press('Escape');
await importDialog.waitFor({ state: 'detached' });
assert.equal((await snapshot()).revision, rev, 'nothing changed');

step('the static website has the imported blog, its old addresses and its sitemap');
// The author publishes the draft the open day links to, as the review asked, and gives the site its address.
const hours = (await posts()).find((e) => e.slug === 'winter-hours');
const site = await win.evaluate(
  (id) =>
    window.builder.project.apply(
      {
        operations: [
          { type: 'entry.update', collectionId: 'posts', entryId: id, draft: false },
          { type: 'site.update', baseUrl: 'https://riverside.example' }
        ]
      },
      { label: 'Publish' }
    ),
  hours.id
);
assert.equal(site.ok, true, site.error?.message);
const exportsDir = join(WORK, 'exports');
mkdirSync(exportsDir);
await answerChoosers(app, [{ dialog: 'open', selection: 'folder', paths: [exportsDir] }]);
const stat = await withTimeout(
  win.evaluate(() => window.builder.project.exportStatic()),
  300000,
  'Static export'
);
assert.equal(stat.ok, true, `static export succeeds: ${stat.message} ${stat.warnings?.join(' ')}`);
const page = (...path) => readFileSync(join(stat.path, ...path, 'index.html'), 'utf8').replace(/<!--[^]*?-->/g, '');
const built = page('blog', 'winter-workshop');
assert.match(built, /<h1[^>]*>Winter workshop &amp; tasting<\/h1>/, 'the post has its own page');
assert.match(built, /<strong>bread-making<\/strong>/, 'with its formatting');
assert.match(built, /<h2[^>]*>What to bring<\/h2>/);
const loafImg = [...built.matchAll(/<img [^>]*>/g)].map((m) => m[0]).find((t) => t.includes('loaf'));
assert.ok(loafImg, 'the post shows its picture');
assert.match(loafImg, /srcset="[^"]*\d+w/, `the picture in the text has its responsive copies: ${loafImg}`);
assert.match(built, /<figcaption[^>]*>Fresh from the oven<\/figcaption>/);
assert.match(built, /href="https:\/\/www\.youtube\.com\/watch\?v=abc123"/, 'the embedded video is a link');
assert.match(built, /<time datetime="2019-03-01">/);
const html = readdirSync(stat.path, { recursive: true })
  .filter((f) => /\.(html|js)$/.test(f))
  .map((f) => readFileSync(join(stat.path, f), 'utf8'))
  .join('\n');
assert.ok(!html.includes("alert('tracking')") && !html.includes('ads.example'), 'nothing unsafe reaches the website');
const refresh = page('2019', '03', 'winter-workshop').match(/<meta http-equiv="refresh" content="0; url=([^"]*)"/)?.[1];
assert.ok(refresh, 'the old WordPress address sends visitors on');
assert.equal(
  new URL(refresh.replace(/&amp;/g, '&'), 'https://riverside.example/2019/03/winter-workshop/').href,
  'https://riverside.example/blog/winter-workshop/',
  'it leads to the post on the same site'
);
assert.match(
  page('blog', 'open-day'),
  /We open our doors on <strong>Saturday<\/strong>\. This paragraph runs over two lines\./,
  'the Markdown post has its page'
);
assert.ok(existsSync(join(stat.path, 'blog', 'winter-hours', 'index.html')), 'the post published since has its page');
assert.ok(!existsSync(join(stat.path, 'blog', 'summer-plans')) && !existsSync(join(stat.path, 'blog', 'bad-draft')), 'drafts have no page');
assert.ok(existsSync(join(stat.path, 'blog', 'category', 'news', 'index.html')), 'categories get their archives');
assert.ok(existsSync(join(stat.path, 'blog', 'tag', 'bread', 'index.html')), 'and tags theirs');
const oldTag = page('tag', 'bread').match(/<meta http-equiv="refresh" content="0; url=([^"]*)"/)?.[1];
assert.equal(
  oldTag && new URL(oldTag.replace(/&amp;/g, '&'), 'https://riverside.example/tag/bread/').href,
  'https://riverside.example/blog/tag/bread/',
  'the old tag archive address sends visitors to the new one'
);
const sitemap = readFileSync(join(stat.path, 'sitemap.xml'), 'utf8');
assert.ok(
  sitemap.includes('<url><loc>https://riverside.example/blog/winter-workshop/</loc><lastmod>2019-03-01</lastmod></url>'),
  `the sitemap lists the imported post: ${sitemap}`
);
assert.ok(!sitemap.includes('summer-plans'), 'and never a draft');

step('a ZIP file of the export and its uploads brings its pictures, read from inside it by the import reader (#4283)');
// Made with the system's zip, which a computer without one (Windows) skips.
if (spawnSync('zip', ['-v'], { encoding: 'utf8' }).status === 0) {
  const zipped = join(WORK, 'riverside-export.zip');
  assert.equal(spawnSync('zip', ['-rq', zipped, '.'], { cwd: wp }).status, 0, 'the ZIP file is made');
  await createProject(win, { name: 'Archive Bakery', parentDir: join(WORK, 'sites'), starter: 'business', sampleImages: false });
  await win.locator('.rail [aria-label="Content"]').click();
  await chooseImport({ dialog: 'open', selection: 'file', paths: [zipped] });
  await modal.getByRole('heading', { name: 'Import 3 posts and 1 page' }).waitFor({ timeout: 30000 });
  assert.match(await modal.locator('.import-summary').first().innerText(), /Pictures\s+3 found, 1 missing/);
  await modal.getByTestId('post-import-confirm').click();
  await modal.getByTestId('post-import-result-lead').waitFor({ timeout: 60000 });
  await modal.getByRole('button', { name: 'Close' }).last().click();
  await modal.waitFor({ state: 'detached' });
  await eventually(async () =>
    assert.deepEqual(
      Object.values((await snapshot()).state.assets.assets)
        .map((a) => a.originalName)
        .sort(),
      ['loaf.jpg', 'snow.jpg', 'tart.png'],
      'each picture comes from inside the ZIP file'
    )
  );
  // Its reader's private folder for the pictures is gone with it.
  const reviews = join(await app.evaluate(({ app: electron }) => electron.getPath('userData')), 'post-reviews');
  await eventually(async () =>
    assert.deepEqual(
      (existsSync(reviews) ? readdirSync(reviews) : []).filter((n) => n.startsWith('pictures-')),
      [],
      'nothing of the pictures is left behind'
    )
  );
} else console.log('no zip tool here: the ZIP file step is skipped');

assert.deepEqual(errors, [], `no errors in the editor: ${errors.join('\n')}`);
await app.close();
cleanup();
console.log('posts-import: ok');
