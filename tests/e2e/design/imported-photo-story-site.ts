// The exported site that tests/e2e/design/imported-photo-story.mjs captures (#6291): WordPress pages that tell a short
// story around one photograph (a heading and a short paragraph, a captioned picture, a subheading with a few lines and
// a link), imported into the Business design by the posts import as an author's first import makes them, then generated
// exactly as an export generates them. Beside them, the pages the issue asks to judge them with: an article list after
// a picture and copy, a caption of two lines, a lead picture, a small supporting picture and a genuine gallery. Run by
// that script through tsx; writes the generated files, and the pictures the import added, over the site folder it is
// given, and prints each page's sections.
//
//   npx tsx --tsconfig tsconfig.node.json tests/e2e/design/imported-photo-story-site.ts /abs/site
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { loadBundledPacks } from '../../../src/main/packs/installed';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { generateProject } from '@generator/index';
import { validateOperation, type EditOperation } from '@shared/ops';
import type { AssetRecord, ProjectState } from '@shared/types';
import { readWordPress } from '../../../src/main/posts-import/wxr';
import { knownPosts, planOperations, planPostImport, readerPages, selectPlan } from '../../../src/main/posts-import/plan';

const ROOT = resolve(import.meta.dirname, '..', '..', '..');
await loadBundledPacks(ROOT);
const dir = process.argv[2];
if (!dir) throw new Error('usage: imported-photo-story-site.ts <site folder>');

const OLD = 'https://tidekiln.example';
const upload = (f: string) => `${OLD}/wp-content/uploads/2026/01/${f}`;
/** The pictures, from Foundation's own sample media, as the old site's uploads. */
const PICTURES: Record<string, string> = {
  'potter.webp': 'person-1.webp',
  'workroom.webp': 'studio.webp',
  'press.webp': 'reading.webp',
  'kiln.webp': 'kitchen.webp',
  'shelves.webp': 'dining.webp',
  'glaze.webp': 'bedroom.webp',
  'harbour.webp': 'hero.webp',
  'maker.webp': 'person-2.webp'
};

const figure = (file: string, alt: string, caption: string, cls = 'size-large') =>
  `<!-- wp:image {"sizeSlug":"large"} --><figure class="wp-block-image ${cls}"><img src="${upload(file)}" alt="${alt}"/>${caption ? `<figcaption class="wp-element-caption">${caption}</figcaption>` : ''}</figure><!-- /wp:image -->`;
const h = (level: 2 | 3, text: string) =>
  `<!-- wp:heading {"level":${level}} --><h${level} class="wp-block-heading">${text}</h${level}><!-- /wp:heading -->`;
const p = (html: string) => `<!-- wp:paragraph --><p>${html}</p><!-- /wp:paragraph -->`;
const ul = (items: string[]) =>
  `<!-- wp:list --><ul class="wp-block-list">${items.map((i) => `<li>${i}</li>`).join('')}</ul><!-- /wp:list -->`;

const PAGES: Array<{ id: number; slug: string; title: string; body: string }> = [
  {
    id: 20,
    slug: 'residencies',
    title: 'Artist residencies',
    body: [
      h(2, 'A season at the harbour'),
      p('Four weeks, one workbench and twenty kilos of clay. Apply before <strong>18 March</strong> to join the winter group.'),
      figure('potter.webp', 'A potter shaping a tall vessel at the wheel', 'Throwing a tall vessel at the wheel'),
      h(3, 'The shared workroom'),
      p('Every resident has a wheel, a lockable cupboard and two kiln shelves. Lodging is separate.'),
      p(`Meet <a href="${OLD}/journal/">last season’s makers</a>.`),
      p(`<a href="${OLD}/contact/">Ask about a place</a>`),
      h(2, 'What to bring'),
      ul(['Six images of recent work', 'A one-page firing plan', `<a href="${OLD}/terms/">Read the studio terms</a>`])
    ].join('\n')
  },
  {
    id: 21,
    slug: 'classes',
    title: 'Pottery workshops',
    body: [
      h(2, 'Learn the wheel in a small group'),
      p('Six seats at each session, with a teacher at every table.'),
      figure(
        'workroom.webp',
        'Students at their wheels in the long workroom',
        'The long workroom on a Saturday morning, with the glaze kitchen and the drying racks along the back wall behind the wheels.'
      ),
      h(3, 'Saturday mornings'),
      p('Pull a cylinder, trim a foot and choose a glaze. Your pots stay here to dry for <strong>three weeks</strong>.'),
      p(`Our step-free entrance is on <a href="${OLD}/visit/">Harbour Lane</a>.`),
      p(`<a href="${OLD}/contact/">Reserve a Saturday</a>`),
      h(2, 'Two ways to learn'),
      p('One Saturday costs R680 per person, with three hours on the wheel and two pieces fired for you.'),
      p('Four evenings cost R2100, with a shelf of your own and two glaze sessions.')
    ].join('\n')
  },
  {
    id: 22,
    slug: 'dispatch',
    title: 'Port Meridian Dispatch',
    body: [
      p(
        '<strong>Morning edition.</strong> An independent newspaper for the harbour districts. Browse the latest issue or start with the editor’s choice.'
      ),
      figure('press.webp', 'The reading room above the press', 'The first issue came off our press in January 2018.', 'size-medium'),
      h(2, 'From the ferry desk'),
      '<!-- wp:latest-posts {"postsToShow":4,"displayPostDate":true} /-->'
    ].join('\n')
  },
  {
    id: 23,
    slug: 'kiln',
    title: 'The wood kiln',
    body: [
      figure('kiln.webp', 'The long wood kiln at dusk, its stoke holes glowing', 'Firing the long kiln, day three', 'size-full alignwide'),
      p('Twice a year the long kiln burns for five days and nights. Residents take turns at the stoke holes in four-hour shifts.'),
      p('Ash settles on the shoulders of the pots and melts into a glaze no recipe can repeat.'),
      h(2, 'Join a firing'),
      p('Each firing takes twelve makers. Bring forty pieces, bisque fired, and a pair of leather gloves.'),
      p(`<a href="${OLD}/contact/">Ask for a shift</a>`)
    ].join('\n')
  },
  {
    id: 24,
    slug: 'gallery',
    title: 'Studio gallery',
    body: [
      h(2, 'Recent firings'),
      p('Pieces from the autumn and winter groups, photographed on the shelves before they went home.'),
      `<!-- wp:gallery {"linkTo":"none"} --><figure class="wp-block-gallery has-nested-images columns-3">${[
        ['shelves.webp', 'Bowls drying on the long shelf', 'Bowls on the long shelf'],
        ['glaze.webp', 'Glaze tests in a row', 'Glaze tests, ash over celadon'],
        ['maker.webp', 'A resident holding a finished jar', 'A finished jar'],
        ['harbour.webp', 'The harbour from the studio door', 'The view from the door'],
        ['potter.webp', 'Trimming a foot on the wheel', 'Trimming a foot']
      ]
        .map(([f, alt, cap]) => figure(f, alt, cap))
        .join('')}</figure><!-- /wp:gallery -->`,
      h(2, 'Visit the studio'),
      p('The gallery is open on Saturdays from ten until four.'),
      p(`<a href="${OLD}/visit/">Plan your visit</a>`)
    ].join('\n')
  }
];
const POSTS = [
  ['An earlier crossing for the school run in Otara Landing', '2026-10-12'],
  ['An earlier crossing for the school run in Moon Bay', '2026-06-06'],
  ['An earlier crossing for the school run in Kite Point', '2026-01-29'],
  ['An earlier crossing for the school run in Duke Square', '2025-09-23']
];

const cdata = (tag: string, v: string) => `<${tag}><![CDATA[${v}]]></${tag}>`;
const items = [
  ...Object.keys(PICTURES).map(
    (f, i) =>
      `<item>${cdata('title', f)}<wp:post_id>${100 + i}</wp:post_id>${cdata('wp:post_type', 'attachment')}${cdata('wp:attachment_url', upload(f))}</item>`
  ),
  ...PAGES.map(
    (pg) =>
      `<item>${cdata('title', pg.title)}<link>${OLD}/${pg.slug}/</link><wp:post_id>${pg.id}</wp:post_id>${cdata('wp:post_name', pg.slug)}${cdata('wp:status', 'publish')}${cdata('wp:post_type', 'page')}${cdata('wp:post_date', '2026-01-02 00:00:00')}<content:encoded><![CDATA[${pg.body}]]></content:encoded></item>`
  ),
  ...POSTS.map(
    ([title, date], i) =>
      `<item>${cdata('title', title)}<link>${OLD}/news/${i}/</link><wp:post_id>${200 + i}</wp:post_id>${cdata('wp:post_name', `crossing-${i}`)}${cdata('wp:status', 'publish')}${cdata('wp:post_type', 'post')}${cdata('wp:post_date', `${date} 08:00:00`)}${cdata('dc:creator', 'desk')}<content:encoded><![CDATA[${p('The ferry leaves twenty minutes earlier from Monday.')}]]></content:encoded></item>`
  )
];
const source = mkdtempSync(join(tmpdir(), 'so-photo-story-wp-'));
writeFileSync(
  join(source, 'export.xml'),
  `<?xml version="1.0"?><rss xmlns:wp="w" xmlns:content="c" xmlns:dc="d" xmlns:excerpt="e"><channel><link>${OLD}</link><wp:wxr_version>1.2</wp:wxr_version>${items.join('')}</channel></rss>`
);
mkdirSync(join(source, 'wp-content/uploads/2026/01'), { recursive: true });
for (const [to, from] of Object.entries(PICTURES))
  copyFileSync(join(ROOT, 'resources/packs/foundation/media', from), join(source, 'wp-content/uploads/2026/01', to));

let s: ProjectState = createStarterState('business', 'Tide Kiln Studio', false);
const read = await readWordPress(join(source, 'export.xml'), readerPages(s), undefined, knownPosts(s), true);
const plan = selectPlan(planPostImport(s, read, '2026-12-14'), 'skip');
if (plan.problems.length) throw new Error(`the import has problems: ${JSON.stringify(plan.problems)}`);
const assets: AssetRecord[] = plan.media.map((m, i) => {
  const bytes = readFileSync(m.path!);
  const [width, height] =
    m.path!.includes('maker') || m.path!.includes('potter') || m.path!.includes('harbour') ? [1024, 1280] : [1536, 1024];
  return {
    id: `a_img${i}`,
    name: m.key,
    file: `static/assets/img${i}-${(i + 1).toString(16).padStart(8, '0')}.webp`,
    mime: 'image/webp',
    bytes: bytes.length,
    width,
    height,
    hash: `h${i}`,
    kind: 'image',
    createdAt: '2026-01-01T00:00:00.000Z'
  };
});
const ids = new Map(plan.media.map((m, i) => [m.key, assets[i].id]));
const ops = planOperations(plan, ids, assets).map((op) => {
  const v = validateOperation(op);
  if (!('op' in v)) throw new Error(`an operation did not check: ${JSON.stringify(v)}`);
  return v.op as EditOperation;
});
s = applyOperations(s, ops).state;

const files = generateProject(s);
for (const [path, content] of files) {
  const to = join(dir, path);
  mkdirSync(dirname(to), { recursive: true });
  writeFileSync(to, content);
}
for (const [i, m] of plan.media.entries()) {
  const to = join(dir, assets[i].file);
  mkdirSync(dirname(to), { recursive: true });
  copyFileSync(m.path!, to);
}
// Each imported page's sections, for the capture to check and the review to read.
for (const pg of PAGES) {
  const page = Object.values(s.pages).find((x) => x.route === `/${pg.slug}/`);
  if (!page) throw new Error(`page /${pg.slug}/ was not imported`);
  const parts = page.rootIds.map((id) => {
    const n = page.nodes[id];
    if (n.kind !== 'instance') return n.kind;
    const props = n.props as Record<string, unknown>;
    const v = n.variants && Object.keys(n.variants).length ? JSON.stringify(n.variants) : '';
    return `${s.components[n.definitionId].componentId}${v}${props.heading ? ` “${props.heading}”` : ''}`;
  });
  console.log(`SECTIONS /${pg.slug}/ ${parts.join(' | ')}`);
}
console.log(`generated ${files.size} files into ${dir}`);
