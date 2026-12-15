/**
 * The SEO coverage of the WordPress migration scorecard (#5796): each search and sharing setting of the posts and pages
 * an import brought, as WordPress had it, written by SiteOrigin Studio, or in need of the author, from an inventory as
 * the project's file holds it (#5770).
 */
import { describe, expect, it } from 'vitest';
import type { EditOperation } from '@shared/ops';
import type { ProjectState } from '@shared/types';
import type { WordpressMigrationItem } from '@shared/wordpress-migration';
import { wordpressMigrationDocProblem } from '@shared/wordpress-migration';
import { migrationSeo, type CoverageSetting } from '../../src/renderer/src/lib/migration-seo';
import { seoOverview } from '../../src/renderer/src/lib/seo-overview';
import { auditSite, run } from './fixtures/seo-site';

const SPRING = { kind: 'entry', collectionId: 'posts', entryId: 'en_spring' } as const;
const SERVICES = { kind: 'page', pageId: 'pg_services' } as const;
type Seo = WordpressMigrationItem['seo'];

let batches = 0;
/** `s` with one import's record of `items`, read back as its file is. */
const imported = (s: ProjectState, ...items: Array<[WordpressMigrationItem['target'], Seo]>): ProjectState => {
  const next = run(s, {
    type: 'wordpressMigration.record',
    batch: {
      id: `wm_test${++batches + 1000}`,
      importedAt: '2026-12-01T10:00:00.000Z',
      items: items.map(([target, seo], i) => ({ key: `wp:${i + 1}`, target, seo })),
      urls: []
    }
  } as EditOperation);
  const file = JSON.parse(JSON.stringify(next.wordpressMigration));
  expect(wordpressMigrationDocProblem(file)).toBeNull();
  return { ...next, wordpressMigration: file };
};
const coverage = (s: ProjectState) => migrationSeo(s, seoOverview(s));
/** One item's settings by field: its state, with the plugin or the gap. */
const fields = (s: ProjectState, key: string) => {
  const said = (x: CoverageSetting) => (x.state === 'preserved' ? `preserved ${x.plugin}` : x.state === 'attention' ? x.gap : x.state);
  const row = coverage(s)?.rows.find((r) => r.key === key);
  return row && Object.fromEntries(row.settings.map((x) => [x.field, said(x)]));
};
const spring = (s: ProjectState) => fields(s, 'entry:posts:en_spring');
const services = (s: ProjectState) => fields(s, 'page:pg_services');
const post = (s: ProjectState, change: object) =>
  run(s, { type: 'entry.update', collectionId: 'posts', entryId: 'en_spring', ...change } as EditOperation);
const page = (s: ProjectState, change: object) => run(s, { type: 'page.update', pageId: 'pg_services', ...change } as EditOperation);

describe('migrationSeo', () => {
  it('is none without a scorecard, or with nothing an import brought left in the project', () => {
    const { state } = auditSite();
    expect(coverage(state)).toBeNull();
    const s = imported(state, [SPRING, {}]);
    expect(coverage(s)!.rows).toHaveLength(1);
    expect(coverage(run(s, { type: 'wordpressMigration.manage', action: 'dismiss' }))).toBeNull();
    expect(coverage(run(s, { type: 'entry.remove', collectionId: 'posts', entryId: 'en_spring' }))).toBeNull();
    expect(coverage(run(imported(state, [SERVICES, {}]), { type: 'page.remove', pageId: 'pg_services' }))).toBeNull();
  });

  it('keeps each plugin’s settings apart from what SiteOrigin Studio writes, and counts both', () => {
    const { state } = auditSite();
    const s = imported(
      page(post(state, { seoTitle: 'Spring at the wheel', canonical: 'https://clay.example/spring' }), {
        seoTitle: 'Commissions by the river',
        description: 'Tableware made to order.',
        socialImage: 'img_bowls',
        socialTitle: 'Made for you'
      }),
      [
        SPRING,
        { title: { plugin: 'yoast', value: 'Spring at the wheel' }, canonical: { plugin: 'yoast', value: 'https://clay.example/spring' } }
      ],
      [
        SERVICES,
        {
          title: { plugin: 'rank-math', value: 'Commissions by the river' },
          description: { plugin: 'aioseo', value: 'Tableware made to order.' },
          socialImage: { plugin: 'rank-math', value: 'img_bowls' },
          socialTitle: { plugin: 'rank-math', value: 'Made for you' }
        }
      ]
    );
    // Its description is its excerpt and its picture the site's: complete, though WordPress gave neither.
    expect(spring(s)).toEqual({
      title: 'preserved yoast',
      description: 'generated',
      socialImage: 'generated',
      canonical: 'preserved yoast'
    });
    // The import recorded no canonical address: one that named the old page itself is left out, and Studio gives the new.
    expect(services(s)).toEqual({
      title: 'preserved rank-math',
      description: 'preserved aioseo',
      socialImage: 'preserved rank-math',
      canonical: 'generated',
      socialTitle: 'preserved rank-math'
    });
    expect(coverage(s)).toMatchObject({ counts: { attention: 0, preserved: 6, generated: 3 }, written: 0, noPublicUrl: false });
  });

  it('generates a canonical address only once the website has a Public URL', () => {
    const s = imported(run(auditSite().state, { type: 'site.update', baseUrl: '' }), [SPRING, {}]);
    expect(coverage(s)!.noPublicUrl).toBe(true);
    expect(spring(s)).toEqual({ title: 'generated', description: 'generated', socialImage: 'generated' });
    // One written out names its own address without it.
    expect(spring(post(s, { canonical: 'https://clay.example/spring' }))).toMatchObject({ canonical: 'written' });
  });

  it('counts what is missing, and what the author fills in since', () => {
    const { state } = auditSite();
    const bare = imported(
      run(post(state, { excerpt: null }), { type: 'site.update', socialImage: null }),
      [SPRING, {}],
      [
        SERVICES,
        {
          description: {
            plugin: 'yoast',
            value: 'Weekly wheel classes, private lessons and commissioned tableware made to order in the studio.'
          }
        }
      ]
    );
    expect(spring(bare)).toMatchObject({ description: 'description-site', socialImage: 'image-missing', canonical: 'generated' });
    expect(coverage(bare)!.counts.attention).toBe(3);
    const filled = post(bare, { description: 'Six weeks of throwing, trimming and glazing.' });
    expect(spring(filled)).toMatchObject({ description: 'written', socialImage: 'image-missing' });
    expect(coverage(filled)).toMatchObject({ counts: { attention: 2 }, written: 2 });
    const shared = run(filled, { type: 'site.update', socialImage: 'img_share' });
    expect(coverage(shared)!.counts.attention).toBe(0);
    // With no site description to fall back to, it has none at all.
    expect(spring(run(bare, { type: 'site.update', description: '' }))).toMatchObject({ description: 'description-missing' });
  });

  it('says a search title two pages share, one made from no title, and a sharing image gone from the library', () => {
    const { state } = auditSite();
    const title = 'Classes and commissions · Riverside Studio';
    const twin = imported(post(state, { seoTitle: title }), [SPRING, { title: { plugin: 'yoast', value: title } }]);
    expect(spring(twin)).toMatchObject({ title: 'title-duplicate' });
    const s = structuredClone(imported(post(state, { socialImage: 'img_bowls' }), [SPRING, {}]));
    s.collections.posts.entries.en_spring.title = ' ';
    delete s.assets.assets.img_bowls;
    expect(spring(s)).toMatchObject({ title: 'title-missing', socialImage: 'image-gone' });
  });

  it('counts a setting the author rewrote as theirs, also once a later import leaves it alone', () => {
    const { state } = auditSite();
    const s = imported(post(state, { seoTitle: 'From Yoast' }), [SPRING, { title: { plugin: 'yoast', value: 'From Yoast' } }]);
    // A later import that brings none leaves it WordPress's while it stands.
    expect(spring(imported(s, [SPRING, {}]))).toMatchObject({ title: 'preserved yoast' });
    const rewritten = post(s, { seoTitle: 'My own words' });
    expect(spring(rewritten)).toMatchObject({ title: 'written' });
    expect(coverage(rewritten)!.written).toBe(1);
    const again = imported(rewritten, [SPRING, {}]);
    expect(spring(again)).toMatchObject({ title: 'written' });
    expect(coverage(again)!.rows).toHaveLength(1);
    // Cleared, its title is made from its name again; and words a later import wrote are that one's plugin's.
    expect(spring(post(again, { seoTitle: '' }))).toMatchObject({ title: 'generated' });
    const later = imported(post(again, { seoTitle: 'From Yoast' }), [SPRING, { title: { plugin: 'aioseo', value: 'From Yoast' } }]);
    expect(spring(later)).toMatchObject({ title: 'preserved aioseo' });
  });

  it('asks no words for search of one hidden from it, and lets Home show the site’s description', () => {
    const { state, home } = auditSite();
    const s = imported(page(state, { description: '', noindex: true }), [SERVICES, {}]);
    expect(services(s)).toEqual({ title: 'written', socialImage: 'generated', canonical: 'generated' });
    expect(coverage(s)!.counts.attention).toBe(0);
    const front = imported(run(state, { type: 'page.update', pageId: home, description: '' }), [{ kind: 'page', pageId: home }, {}]);
    expect(fields(front, `page:${home}`)).toMatchObject({ description: 'generated' });
  });

  it('judges a draft as it will read once published', () => {
    const s = imported(post(auditSite().state, { draft: true, excerpt: null }), [SPRING, {}]);
    expect(coverage(s)!.rows[0]).toMatchObject({ draft: true });
    expect(spring(s)).toMatchObject({ description: 'description-site' });
  });
});
