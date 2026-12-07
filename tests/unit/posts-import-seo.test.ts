/** A WordPress import brings each post's search settings from its SEO plugin's meta (#1514). */
import { afterAll, describe, expect, it } from 'vitest';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ProjectState } from '@shared/types';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { validateOperation } from '@shared/ops';
import { findEntry } from '@shared/collections';
import { entryMetadata } from '@generator/seo-metadata';
import { readWordPress } from '../../src/main/posts-import/wxr';
import { planOperations, planPostImport, selectPlan } from '../../src/main/posts-import/plan';
import { postImportPreview } from '../../src/main/posts-import/preview';
import type { ParsedSource } from '../../src/main/posts-import/source';

const scratch = mkdtempSync(join(tmpdir(), 'posts-import-seo-'));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

function wxr(items: string[], siteTitle = 'Old &amp; Grazing'): string {
  const dir = mkdtempSync(join(scratch, 'wxr-'));
  writeFileSync(
    join(dir, 'export.xml'),
    `<?xml version="1.0"?><rss xmlns:wp="w" xmlns:content="c" xmlns:dc="d" xmlns:excerpt="e"><channel><title>${siteTitle}</title><link>https://old.example</link><wp:wxr_version>1.2</wp:wxr_version>${items.map((i) => `<item>${i}</item>`).join('')}</channel></rss>`
  );
  return join(dir, 'export.xml');
}
const meta = (key: string, value: string) =>
  `<wp:postmeta><wp:meta_key>${key}</wp:meta_key><wp:meta_value><![CDATA[${value}]]></wp:meta_value></wp:postmeta>`;
const post = (id: number, title: string, ...metas: string[]) =>
  `<title>${title}</title><link>https://old.example/2019/03/post-${id}/</link><wp:post_id>${id}</wp:post_id><wp:post_name>post-${id}</wp:post_name><wp:post_type>post</wp:post_type><wp:status>publish</wp:status><wp:post_date>2019-03-01 10:00:00</wp:post_date><excerpt:encoded><![CDATA[A short excerpt for ${title}.]]></excerpt:encoded><content:encoded><![CDATA[<p>Text of ${title}.</p>]]></content:encoded>${metas.join('')}`;

const read = (...items: string[]) => readWordPress(wxr(items), {});
const readAs = (siteTitle: string, ...items: string[]) => readWordPress(wxr(items, siteTitle), {});
const site = (): ProjectState => createStarterState('business', 'Riverside Bakery', false);

function commit(state: ProjectState, source: ParsedSource, existing: 'skip' | 'update' = 'skip') {
  const plan = selectPlan(planPostImport(state, source, '2026-11-24'), existing);
  expect(plan.problems).toEqual([]);
  const ops = planOperations(plan, new Map());
  for (const op of ops) expect(validateOperation(op)).toMatchObject({ ok: true });
  const { state: after } = applyOperations(state, ops);
  return { plan, after, entry: (i: number) => findEntry(after, plan.posts[i].entryId)!.entry };
}

describe('search settings from a WordPress SEO plugin (#1514)', () => {
  it('gives each post its Yoast or Rank Math search title, description, canonical address and noindex, and its page shows them', async () => {
    const source = await read(
      post(
        1,
        'Counting the grazing paradox',
        meta('_yoast_wpseo_title', 'Grazing, counted'),
        meta('_yoast_wpseo_metadesc', 'SEO description for &quot;Counting&quot;'),
        meta('_yoast_wpseo_canonical', 'https://journal.example/grazing/'),
        meta('_yoast_wpseo_meta-robots-noindex', '1')
      ),
      post(
        2,
        'Fences',
        meta('rank_math_title', 'Fences that last'),
        meta('rank_math_description', 'How to build fences.'),
        meta('rank_math_canonical_url', 'https://journal.example/fences/'),
        meta('rank_math_robots', 'a:2:{i:0;s:7:"noindex";i:1;s:8:"nofollow";}')
      ),
      post(
        3,
        'Hedges',
        meta('_seopress_titles_title', 'Hedges, trimmed'),
        meta('_seopress_titles_desc', 'All about hedges.'),
        meta('_seopress_robots_index', 'yes')
      ),
      post(4, 'Plain')
    );
    expect(source.posts.map((p) => p.seo)).toEqual([
      {
        title: 'Grazing, counted',
        description: 'SEO description for "Counting"',
        canonical: 'https://journal.example/grazing/',
        noindex: true
      },
      { title: 'Fences that last', description: 'How to build fences.', canonical: 'https://journal.example/fences/', noindex: true },
      { title: 'Hedges, trimmed', description: 'All about hedges.', noindex: true },
      undefined
    ]);
    expect(source.posts.map((p) => p.notes)).toEqual([[], [], [], []]);
    const { plan, after, entry } = commit(site(), source);
    expect(entry(0).seo).toEqual({
      title: 'Grazing, counted',
      description: 'SEO description for "Counting"',
      canonical: 'https://journal.example/grazing/',
      noindex: true
    });
    expect(entry(3).seo).toBeUndefined();
    const page = entryMetadata(after, plan.collection.id, plan.posts[0].entryId)!;
    expect([page.title, page.description, page.canonical, page.noindex]).toEqual([
      'Grazing, counted',
      'SEO description for "Counting"',
      'https://journal.example/grazing/',
      true
    ]);
    // The post without settings keeps falling back to its excerpt.
    expect(entryMetadata(after, plan.collection.id, plan.posts[3].entryId)!.description).toBe('A short excerpt for Plain.');
    expect(postImportPreview('r', planPostImport(site(), source, '2026-11-24')).searchSettings).toBe(3);
  });

  it('counts the new pages that bring search settings apart from the posts (#2775)', async () => {
    const asPage = (item: string) => item.replace('<wp:post_type>post</wp:post_type>', '<wp:post_type>page</wp:post_type>');
    const pages = [
      asPage(post(11, 'Our mill', meta('_yoast_wpseo_title', 'The mill'))),
      asPage(post(12, 'Our ovens', meta('rank_math_description', 'Wood-fired.'))),
      asPage(post(13, 'Our flour', meta('_seopress_titles_title', 'Stone-ground'))),
      asPage(post(14, 'Plain page')),
      asPage(post(15, 'Our yard', meta('_yoast_wpseo_meta-robots-noindex', '1')))
    ];
    const counts = async (...items: string[]) => {
      const preview = postImportPreview(
        'r',
        planPostImport(site(), await readWordPress(wxr(items), {}, undefined, undefined, true), '2026-11-24')
      );
      return [preview.searchSettings, preview.pageSearchSettings];
    };
    expect(await counts(post(1, 'Fences', meta('_yoast_wpseo_title', 'Fences that last')), post(2, 'Plain'))).toEqual([1, 0]);
    expect(await counts(...pages)).toEqual([0, 4]);
    expect(await counts(post(1, 'Plain'), ...pages)).toEqual([0, 4]);
    expect(
      await counts(
        post(1, 'Fences', meta('_yoast_wpseo_title', 'Fences that last')),
        post(2, 'Hedges', meta('rank_math_title', 'Hedges, trimmed')),
        ...pages
      )
    ).toEqual([2, 4]);
    // Pages imported before take theirs only when they are updated, as posts do.
    const s = site();
    const withPages = () => readWordPress(wxr(pages), {}, undefined, undefined, true);
    const { after } = commit(s, await withPages());
    expect(
      await (async () => {
        const preview = postImportPreview('r', planPostImport(after, await withPages(), '2026-11-24'));
        return [preview.searchSettings, preview.pageSearchSettings];
      })()
    ).toEqual([0, 0]);
  });

  it('reads Yoast first, then Rank Math, then SEOPress, field by field', async () => {
    const source = await read(
      post(
        1,
        'Both',
        meta('_yoast_wpseo_metadesc', 'Yoast says.'),
        meta('rank_math_title', 'Rank Math title'),
        meta('rank_math_description', 'Rank Math says.')
      ),
      post(
        2,
        'All',
        meta('_seopress_titles_title', 'SEOPress title'),
        meta('rank_math_title', 'Rank Math title'),
        meta('_yoast_wpseo_title', 'Yoast title'),
        meta('_seopress_titles_desc', 'SEOPress says.')
      )
    );
    expect(source.posts.map((p) => p.seo)).toEqual([
      { title: 'Rank Math title', description: 'Yoast says.' },
      { title: 'Yoast title', description: 'SEOPress says.' }
    ]);
    // Each field the plugins give differently is flagged once, naming the plugin kept (#2785).
    expect(source.posts.map((p) => p.notes)).toEqual([
      ['Its SEO plugins disagree on its search description, so Yoast SEO’s was kept: check it in Search & sharing.'],
      ['Its SEO plugins disagree on its search title, so Yoast SEO’s was kept: check it in Search & sharing.']
    ]);
  });

  it('reads each value as the plain text the plugins save, never as HTML', async () => {
    const source = await read(
      post(
        1,
        'Code',
        meta('_yoast_wpseo_title', 'JavaScript <constructor> guide'),
        meta('_yoast_wpseo_metadesc', 'Use ?a=1&copy=2 when a<b &amp; more')
      )
    );
    expect(source.posts[0].seo).toEqual({ title: 'JavaScript <constructor> guide', description: 'Use ?a=1&copy=2 when a<b & more' });
    // The site's name too, which fills a title's placeholder.
    const named = await readAs(
      'JS &lt;constructor&gt; Guide',
      post(1, 'Oats', meta('_seopress_titles_title', '%%post_title%% at %%sitetitle%%'))
    );
    expect(named.posts[0].seo).toEqual({ title: 'Oats at JS <constructor> Guide' });
  });

  it('never makes more text of a placeholder used many times than a value holds', async () => {
    const source = await read(post(1, 'x'.repeat(1000), meta('_yoast_wpseo_metadesc', '%%title%%'.repeat(400))));
    expect(source.posts[0].seo!.description!.length).toBe(4000);
    const { entry } = commit(site(), source);
    expect(entry(0).seo!.description!.length).toBeLessThanOrEqual(320);
  });

  it('fills in the plugins’ placeholders, and leaves out their stock title and any placeholder it can’t fill', async () => {
    const source = await read(
      post(
        1,
        'Oats',
        meta('_yoast_wpseo_title', '%%title%% %%page%% %%sep%% %%sitename%%'),
        meta('_yoast_wpseo_metadesc', 'All about %%title%% at %%sitename%%')
      ),
      post(2, 'Barley', meta('rank_math_title', '%title% %sep% %sitename%')),
      post(3, 'Rye', meta('rank_math_title', 'Growing %title% %sep% %sitename%'), meta('rank_math_description', '%excerpt%')),
      post(
        4,
        'Spelt',
        meta('rank_math_title', '%title%'),
        meta('_yoast_wpseo_metadesc', '%%excerpt%%'),
        meta('rank_math_description', 'Rank Math’s own words.')
      ),
      // Yoast's stock title with a placeholder the import can't fill is not stock: Rank Math's title stands.
      post(
        5,
        'Emmer',
        meta('_yoast_wpseo_title', '%%title%% %%sep%% %%sitename%% %%sitedesc%%'),
        meta('rank_math_title', 'Ancient %title% %page%'),
        meta('_yoast_wpseo_metadesc', '%%title%% %%sep%% %%sitename%%')
      ),
      // Percent signs that are no plugin's placeholder are words; Rank Math's own with arguments is a placeholder.
      post(
        6,
        'Path',
        meta('_yoast_wpseo_title', 'Add a folder to %PATH% for 100% of users'),
        meta('rank_math_description', 'Updated %date(F j, Y)%')
      )
    );
    expect(source.posts.map((p) => p.seo)).toEqual([
      { description: 'All about Oats at Old & Grazing' },
      undefined,
      { title: 'Growing Rye - Old & Grazing', description: 'A short excerpt for Rye.' },
      { title: 'Spelt', description: 'A short excerpt for Spelt.' },
      { title: 'Ancient Emmer', description: 'Emmer - Old & Grazing' },
      { title: 'Add a folder to %PATH% for 100% of users', description: 'Updated March 1, 2019' }
    ]);
    // Spelt's two descriptions differ, so the kept one is flagged (#2785).
    expect(source.posts.map((p) => p.notes)).toEqual([
      [],
      [],
      [],
      ['Its SEO plugins disagree on its search description, so Yoast SEO’s was kept: check it in Search & sharing.'],
      [],
      []
    ]);
    const unknown = await read(post(7, 'Teff', meta('_yoast_wpseo_metadesc', 'More at %%sitedesc%%')));
    expect(unknown.posts[0].seo).toBeUndefined();
    expect(unknown.posts[0].notes).toEqual([
      'Its search description was left out: it uses the SEO plugin’s “sitedesc” placeholder, which the import can’t fill in.'
    ]);
  });

  it('leaves a canonical address naming the post’s own old address to the new page, and says which ones stay on the old site or can’t be used', async () => {
    const source = await read(
      post(1, 'Self', meta('_yoast_wpseo_canonical', 'https://old.example/2019/03/post-1')),
      post(2, 'Elsewhere on the old site', meta('_yoast_wpseo_canonical', 'https://old.example/2018/original/')),
      post(3, 'Broken', meta('_yoast_wpseo_canonical', '/relative/'), meta('rank_math_canonical_url', 'not a url')),
      post(
        4,
        'Fallback',
        meta('_yoast_wpseo_canonical', '/relative/'),
        meta('rank_math_canonical_url', 'https://journal.example/fallback/')
      ),
      post(5, 'Padded', meta('_yoast_wpseo_canonical', `${' '.repeat(3990)}https://journal.example/padded/`)),
      post(6, 'SEOPress', meta('_seopress_robots_canonical', 'https://journal.example/seopress/'))
    );
    // Its own: the new page's, said outright so updating a post already here puts that back (#2276).
    expect(source.posts.map((p) => p.seo)).toEqual([
      { canonical: '' },
      { canonical: 'https://old.example/2018/original/' },
      undefined,
      { canonical: 'https://journal.example/fallback/' },
      { canonical: 'https://journal.example/padded/' },
      { canonical: 'https://journal.example/seopress/' }
    ]);
    expect(source.posts[3].notes).toEqual([]);
    expect(source.posts[1].notes).toEqual([
      'Its canonical address (https://old.example/2018/original/) is on the old site: change it in Search & sharing if the new site replaces that address.'
    ]);
    expect(source.posts[2].notes).toEqual([
      'Its canonical address (/relative/) was left out: the canonical URL must be a full address starting with https:// (or http://).'
    ]);
  });

  it('takes a canonical address escaping its letters differently for the post’s own', async () => {
    const own = `<title>Café</title><link>https://old.example/caf%c3%a9/</link><wp:post_id>1</wp:post_id><wp:post_name>cafe</wp:post_name><wp:post_type>post</wp:post_type><wp:status>publish</wp:status><wp:post_date>2019-03-01 10:00:00</wp:post_date>${meta('_yoast_wpseo_canonical', 'https://old.example/caf%C3%A9')}`;
    expect((await read(own)).posts[0].seo).toEqual({ canonical: '' });
    // An escaped delimiter is another address: one query value, not two.
    const other = own
      .replace('caf%c3%a9/', 'tags/?tag=a&amp;b=c')
      .replace('https://old.example/caf%C3%A9', 'https://old.example/tags/?tag=a%26b=c');
    expect((await read(other)).posts[0].seo).toEqual({ canonical: 'https://old.example/tags/?tag=a%26b=c' });
  });

  it('keeps the first plugin’s search title, description and canonical address, and flags a later plugin that disagrees (#2785)', async () => {
    const note = (what: string, kept: string) =>
      `Its SEO plugins disagree on its ${what}, so ${kept === 'own' ? 'its page gives its own new address' : `${kept}’s was kept`}: check it in Search & sharing.`;
    const source = await read(
      post(
        1,
        'Kiln',
        meta('_yoast_wpseo_title', 'Kiln Studio | Small pottery classes'),
        meta('rank_math_title', 'CONFLICT_TITLE_DO_NOT_SILENTLY_CHOOSE'),
        meta('_yoast_wpseo_metadesc', 'Classes for six.'),
        meta('_seopress_titles_desc', 'Classes for twelve.'),
        meta('rank_math_canonical_url', 'https://journal.example/kiln/'),
        meta('_seopress_robots_canonical', 'https://journal.example/other-kiln/')
      ),
      // The same words, placeholders filled in the same, the same address written another way, and a stock title: no disagreement.
      post(
        2,
        'Agree',
        meta('_yoast_wpseo_title', 'Agree %%sep%% classes'),
        meta('rank_math_title', '  Agree %sep%   classes '),
        meta('_seopress_titles_title', '%%post_title%% %%sep%% %%sitename%%'),
        meta('_yoast_wpseo_metadesc', 'Caf\u00e9 &amp; said.'),
        meta('rank_math_description', 'Cafe\u0301 & said.'),
        meta('_yoast_wpseo_canonical', 'https://journal.example/agree/'),
        meta('rank_math_canonical_url', 'https://journal.example/agree')
      ),
      // A value a plugin can't give (an unknown placeholder, an address that is none) never disagrees.
      post(
        3,
        'Unknown',
        meta('_yoast_wpseo_title', 'Unknown title'),
        meta('rank_math_title', '%focuskw% classes'),
        meta('_yoast_wpseo_canonical', 'https://journal.example/unknown/'),
        meta('rank_math_canonical_url', '/relative/')
      ),
      // Two plugins naming the post's own old address agree; one naming another address doesn't.
      post(
        4,
        'Own',
        meta('_yoast_wpseo_canonical', 'https://old.example/2019/03/post-4/'),
        meta('rank_math_canonical_url', 'https://old.example/2019/03/post-4')
      ),
      post(
        5,
        'Own and other',
        meta('_yoast_wpseo_canonical', 'https://old.example/2019/03/post-5/'),
        meta('_seopress_robots_canonical', 'https://journal.example/own-and-other/')
      ),
      // A stock title first leaves the title to the page, whatever a later plugin says.
      post(6, 'Stock', meta('_yoast_wpseo_title', '%%title%% %%sep%% %%sitename%%'), meta('rank_math_title', 'Custom words')),
      // A third plugin that disagrees after one that agrees, and one past an address that is none.
      post(
        7,
        'Third',
        meta('_yoast_wpseo_title', 'Third'),
        meta('rank_math_title', 'Third'),
        meta('_seopress_titles_title', 'Fourth'),
        meta('_yoast_wpseo_canonical', 'https://journal.example/third/'),
        meta('rank_math_canonical_url', 'not a url'),
        meta('_seopress_robots_canonical', 'https://journal.example/fourth/')
      ),
      // An address on the old site that another plugin disagrees with: both said, in that order.
      post(
        8,
        'Old site',
        meta('_yoast_wpseo_canonical', 'https://old.example/2018/original/'),
        meta('rank_math_canonical_url', 'https://journal.example/original/')
      )
    );
    expect(source.posts.map((p) => p.seo)).toEqual([
      { title: 'Kiln Studio | Small pottery classes', description: 'Classes for six.', canonical: 'https://journal.example/kiln/' },
      { title: 'Agree - classes', description: 'Caf\u00e9 & said.', canonical: 'https://journal.example/agree/' },
      { title: 'Unknown title', canonical: 'https://journal.example/unknown/' },
      { canonical: '' },
      { canonical: '' },
      undefined,
      { title: 'Third', canonical: 'https://journal.example/third/' },
      { canonical: 'https://old.example/2018/original/' }
    ]);
    expect(source.posts.map((p) => p.notes)).toEqual([
      [note('search title', 'Yoast SEO'), note('search description', 'Yoast SEO'), note('canonical address', 'Rank Math')],
      [],
      [],
      [],
      [note('canonical address', 'own')],
      [],
      [note('search title', 'Yoast SEO'), note('canonical address', 'Yoast SEO')],
      [
        'Its canonical address (https://old.example/2018/original/) is on the old site: change it in Search & sharing if the new site replaces that address.',
        note('canonical address', 'Yoast SEO')
      ]
    ]);
  });

  it('lists a post as the site’s others are when its plugins disagree, or when one says to list it', async () => {
    const source = await read(
      post(1, 'Disagree', meta('_yoast_wpseo_meta-robots-noindex', '1'), meta('rank_math_robots', 'a:1:{i:0;s:5:"index";}')),
      post(4, 'Yoast lists it', meta('_yoast_wpseo_meta-robots-noindex', '2'), meta('rank_math_robots', 'a:1:{i:0;s:7:"noindex";}')),
      post(2, 'Index', meta('_yoast_wpseo_meta-robots-noindex', '2')),
      post(3, 'Default', meta('_yoast_wpseo_meta-robots-noindex', '0'))
    );
    // Listing it said outright, so updating a post already here clears a noindex it has (#2276).
    expect(source.posts.map((p) => p.seo)).toEqual([undefined, undefined, { noindex: false }, undefined]);
    expect(source.posts[1].notes).toEqual(source.posts[0].notes);
    expect(source.posts[0].notes).toEqual([
      'Its SEO plugins disagree on whether search engines may list it, so it is listed as the site’s other posts are: check Search & sharing.'
    ]);
  });

  it('shortens a search title and description over the project’s limits, and says so', async () => {
    const long = (n: number) => Array.from({ length: n }, () => 'word').join(' ');
    const source = await read(post(1, 'Long', meta('_yoast_wpseo_title', long(40)), meta('_yoast_wpseo_metadesc', long(100))));
    const { plan, entry } = commit(site(), source);
    expect(entry(0).seo!.title!.length).toBeLessThanOrEqual(120);
    expect(entry(0).seo!.description!.length).toBeLessThanOrEqual(320);
    expect([entry(0).seo!.title!.endsWith('…'), entry(0).seo!.description!.endsWith('…')]).toEqual([true, true]);
    expect(plan.posts[0].notes).toEqual([
      'Its search title was shortened to 120 characters.',
      'Its search description was shortened to 320 characters.'
    ]);
  });

  it('never cuts a character in two when shortening one without spaces', async () => {
    const source = await read(post(1, 'Emoji', meta('_yoast_wpseo_title', '😀'.repeat(100))));
    const { entry } = commit(site(), source);
    const t = entry(0).seo!.title!;
    expect(t.length).toBeLessThanOrEqual(120);
    expect(t).toBe(`${'😀'.repeat(59)}…`);
  });

  it('puts the search settings the export gives over a post already here when updating it (#2276), keeps the rest, and counts only new posts', async () => {
    const first = await read(post(1, 'Oats'));
    const { after } = commit(site(), first);
    const id = Object.values(after.collections.posts.entries)[0].id;
    const edited = applyOperations(after, [
      { type: 'entry.update', collectionId: 'posts', entryId: id, seoTitle: 'Hand-written', description: 'Written here.' }
    ]).state;
    const again = await read(
      post(1, 'Oats', meta('_yoast_wpseo_title', 'From Yoast')),
      post(2, 'Barley', meta('_yoast_wpseo_metadesc', 'New.'))
    );
    const preview = postImportPreview('r', planPostImport(edited, again, '2026-11-24'));
    expect(preview.searchSettings).toBe(1);
    const long = await read(post(1, 'Oats', meta('_yoast_wpseo_title', 'word '.repeat(40)), meta('_yoast_wpseo_meta-robots-noindex', '1')));
    expect(selectPlan(planPostImport(edited, long, '2026-11-24'), 'update').posts[0].notes).toEqual([
      'Its search title was shortened to 120 characters.'
    ]);
    const renamed = await read(
      post(
        1,
        'Oats, again',
        meta('_yoast_wpseo_title', 'From Yoast'),
        meta('_yoast_wpseo_canonical', 'https://journal.example/oats/'),
        meta('_yoast_wpseo_meta-robots-noindex', '1')
      )
    );
    // Skipped, it keeps its own.
    expect(findEntry(commit(edited, renamed, 'skip').after, id)!.entry.seo).toEqual({
      title: 'Hand-written',
      description: 'Written here.'
    });
    const { after: updated } = commit(edited, renamed, 'update');
    expect(findEntry(updated, id)!.entry.title).toBe('Oats, again');
    // The export's title, canonical address and noindex; the description it does not give stays the one written here.
    expect(findEntry(updated, id)!.entry.seo).toEqual({
      title: 'From Yoast',
      description: 'Written here.',
      canonical: 'https://journal.example/oats/',
      noindex: true
    });
    // An export with no search settings for it leaves them all.
    const plain = await read(post(1, 'Oats'));
    expect(findEntry(commit(updated, plain, 'update').after, id)!.entry.seo).toEqual({
      title: 'From Yoast',
      description: 'Written here.',
      canonical: 'https://journal.example/oats/',
      noindex: true
    });
  });
});

describe('SEO template placeholders filled from the item (#2231)', () => {
  const category = (slug: string, label: string) => `<category domain="category" nicename="${slug}"><![CDATA[${label}]]></category>`;
  const tag = (slug: string, label: string) => `<category domain="post_tag" nicename="${slug}"><![CDATA[${label}]]></category>`;
  const filed = [
    category('bread', 'Bread'),
    category('grain', 'Grain'),
    tag('rye', 'Rye'),
    tag('oat', 'Oat'),
    '<dc:creator>ada</dc:creator>',
    '<wp:post_modified>2020-12-22 09:00:00</wp:post_modified>'
  ].join('');
  /** An export in `language`, with an author and the categories' term IDs. */
  function readSite(language: string, ...items: string[]) {
    const file = wxr(items);
    const terms =
      '<wp:category><wp:term_id>3</wp:term_id><wp:category_nicename>bread</wp:category_nicename></wp:category><wp:category><wp:term_id>4</wp:term_id><wp:category_nicename>grain</wp:category_nicename></wp:category>';
    const author =
      '<wp:author><wp:author_login>ada</wp:author_login><wp:author_display_name><![CDATA[Ada Lovelace]]></wp:author_display_name></wp:author>';
    writeFileSync(file, readFileSync(file, 'utf8').replace('<channel>', `<channel><language>${language}</language>${author}${terms}`));
    return readWordPress(file, {}, undefined, undefined, true);
  }

  it('fills Yoast’s excerpt, terms, primary category, dates and author', async () => {
    const source = await readSite(
      'en-US',
      post(
        1,
        'Oats',
        filed,
        meta('_yoast_wpseo_primary_category', '4'),
        meta('_yoast_wpseo_title', '%%title%% in %%primary_category%% by %%name%%'),
        meta('_yoast_wpseo_metadesc', '%%excerpt%% %%category%%; %%tag%%; %%date%%; %%modified%%')
      )
    );
    expect(source.posts[0].seo).toEqual({
      title: 'Oats in Grain by Ada Lovelace',
      description: 'A short excerpt for Oats. Bread, Grain; Rye, Oat; March 1, 2019; December 22, 2020'
    });
    expect(source.posts[0].notes).toEqual([]);
  });

  it('takes the primary category by its ID, else SEOPress the first, and guesses neither from a mark it can’t read', async () => {
    const source = await readSite(
      'en-US',
      post(1, 'Marked', filed, meta('_yoast_wpseo_primary_category', '3'), meta('_yoast_wpseo_metadesc', '%%primary_category%%')),
      post(2, 'Unmarked', filed, meta('_seopress_titles_desc', '%%post_category%%')),
      post(
        3,
        'Unlisted',
        category('rye', 'Rye'),
        category('spelt', 'Spelt'),
        meta('_seopress_robots_primary_cat', '99'),
        meta('_seopress_titles_desc', '%%post_category%%')
      ),
      post(
        4,
        'Only',
        category('oats', 'Oats'),
        meta('_yoast_wpseo_primary_category', '99'),
        meta('_yoast_wpseo_metadesc', '%%primary_category%%')
      ),
      post(
        5,
        'Namesakes',
        category('bread', 'News'),
        category('grain', 'News'),
        meta('_yoast_wpseo_primary_category', '4'),
        meta('_yoast_wpseo_metadesc', '%%primary_category%%: %%category%%')
      )
    );
    expect(source.posts.map((p) => p.seo?.description)).toEqual(['Bread', 'Bread', undefined, 'Oats', 'News: News, News']);
    expect(source.posts[4].categories.map((c) => c.label)).toEqual(['News']);
  });

  it('takes SEOPress’s first category past a stale mark where the export lists the post’s categories', async () => {
    const source = await readSite(
      'en-US',
      post(1, 'Stale', filed, meta('_seopress_robots_primary_cat', '99'), meta('_seopress_titles_desc', '%%post_category%%'))
    );
    expect(source.posts[0].seo).toEqual({ description: 'Bread' });
  });

  it('reads a page whose excerpt holds a tag named like a part of every object', async () => {
    const page = post(1, 'Odd', meta('_yoast_wpseo_metadesc', '%%excerpt%%'))
      .replace('<wp:post_type>post</wp:post_type>', '<wp:post_type>page</wp:post_type>')
      .replace('A short excerpt for Odd.', '<constructor>Odd</constructor> words');
    const source = await readSite('en-US', page);
    expect(source.pages![0].seo).toEqual({ description: 'Odd words' });
  });

  it('never takes the words before a “more” marker for the excerpt a placeholder names', async () => {
    const item = post(1, 'Teased', meta('_yoast_wpseo_metadesc', '%%excerpt%%'))
      .replace(/<excerpt:encoded>.*<\/excerpt:encoded>/, '')
      .replace('<p>Text of Teased.</p>', '<p>Teaser.</p><!--more--><p>Rest.</p>');
    const source = await read(item);
    expect([source.posts[0].excerpt, source.posts[0].seo]).toEqual(['Teaser.', undefined]);
  });

  it('leaves out a Rank Math field with term options or an overlong date format', async () => {
    const source = await readSite(
      'en-US',
      post(
        1,
        'Options',
        filed,
        meta('rank_math_title', '%categories(limit=1)%'),
        meta('rank_math_description', `%date(${'F'.repeat(61)})%`)
      ),
      post(2, 'Longest', meta('rank_math_title', `%date(${'-'.repeat(59)}Y)%`))
    );
    expect(source.posts[0].seo).toBeUndefined();
    expect(source.posts[0].notes).toHaveLength(2);
    expect(source.posts[1].seo).toEqual({ title: `${'-'.repeat(59)}2019` });
  });

  it('gives Rank Math’s singular placeholders the first term, and writes a date as its format and the site’s language say', async () => {
    const source = await readSite(
      'en-US',
      post(
        1,
        'Rye',
        filed,
        meta('rank_math_title', '%category% %tag% %post_author% %date(Y-m-d)%'),
        meta('rank_math_description', '%categories%; %tags%; %date(D jS M y n)%; %modified(l, n/d \\a\\t F, jS)%')
      )
    );
    expect(source.posts[0].seo).toEqual({
      title: 'Bread Rye Ada Lovelace 2019-03-01',
      description: 'Bread, Grain; Rye, Oat; Fri 1st Mar 19 3; Tuesday, 12/22 at December, 22nd'
    });
    const french = await readSite(
      'fr-FR',
      post(1, 'Seigle', meta('rank_math_title', '%date(j F Y)%'), meta('rank_math_description', 'Publié le %date%'))
    );
    expect(french.posts[0].seo).toEqual({ title: '1 mars 2019', description: 'Publié le 1 mars 2019' });
  });

  it('fills SEOPress’s placeholders on a page, with one category and tag and at most 50 words of excerpt', async () => {
    const words = Array.from({ length: 60 }, (_, i) => `w${i}`).join(' ');
    const page = post(
      1,
      'About',
      filed,
      meta('_seopress_robots_primary_cat', '4'),
      meta('_seopress_titles_title', '%%post_category%% %%post_tag%% %%post_author%% %%post_date%% %%post_modified_date%%'),
      meta('_seopress_titles_desc', '%%post_excerpt%%')
    )
      .replace('<wp:post_type>post</wp:post_type>', '<wp:post_type>page</wp:post_type>')
      .replace('A short excerpt for About.', words);
    const source = await readSite('en-US', page);
    expect(source.pages![0].seo).toEqual({
      title: 'Grain Rye Ada Lovelace March 1, 2019 December 22, 2020',
      description: words.split(' ').slice(0, 50).join(' ')
    });
  });

  it('leaves out a field whose value the export doesn’t say, never guessing it', async () => {
    const bare = (id: number, ...metas: string[]) => post(id, 'Bare', ...metas).replace(/<excerpt:encoded>.*<\/excerpt:encoded>/, '');
    const unfilled = ['%%excerpt%%', '%%category%%', '%%tag%%', '%%name%%', '%%modified%%'];
    const source = await readSite(
      'en-US',
      ...unfilled.map((token, i) => bare(i + 1, '<dc:creator>nobody</dc:creator>', meta('_yoast_wpseo_metadesc', token))),
      post(6, 'Two', filed, meta('_yoast_wpseo_metadesc', '%%primary_category%%')),
      post(7, 'Time', meta('rank_math_description', '%date(H:i)%')),
      post(8, 'Locked', '<wp:post_password>secret</wp:post_password>', meta('_yoast_wpseo_metadesc', '%%excerpt%%'))
    );
    expect(source.posts.map((p) => p.seo)).toEqual(Array(8).fill(undefined));
    expect(source.posts.map((p) => p.notes.length)).toEqual(Array(8).fill(1));
  });

  it('names a post’s only category, and Uncategorized, and takes an empty excerpt_only as nothing', async () => {
    const source = await readSite(
      'en-US',
      post(
        1,
        'One',
        category('uncategorized', 'Uncategorized'),
        meta('_yoast_wpseo_title', '%%title%% %%sep%% %%sitename%% %%primary_category%%'),
        meta('_yoast_wpseo_metadesc', 'All about %%title%%. %%excerpt_only%%')
      ).replace(/<excerpt:encoded>.*<\/excerpt:encoded>/, ''),
      post(2, 'Stock', meta('_yoast_wpseo_title', '%%title%% %%sep%% %%sitename%% %%excerpt_only%%')).replace(
        /<excerpt:encoded>.*<\/excerpt:encoded>/,
        ''
      ),
      post(3, 'Own', meta('_yoast_wpseo_metadesc', '%%excerpt_only%%'))
    );
    expect(source.posts.map((p) => p.seo)).toEqual([
      { title: 'One - Old & Grazing Uncategorized', description: 'All about One.' },
      undefined,
      { description: 'A short excerpt for Own.' }
    ]);
    expect(source.posts.map((p) => p.notes)).toEqual([[], [], []]);
    expect(source.posts[0].categories).toEqual([]);
  });
});
