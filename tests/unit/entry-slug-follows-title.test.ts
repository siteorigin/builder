/**
 * An entry's address follows its title until it is published (#6936): renaming an entry no export has delivered, and
 * that came from no other site, gives it the new title's slug while its slug is still the one its old title gave it. A
 * slug chosen on purpose, one an export delivered and one an import brought stay as they are.
 */
import { describe, expect, it } from 'vitest';
import type { ProjectState } from '@shared/types';
import type { EditOperation } from '@shared/ops';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { generateProject } from '@generator/index';
import { publishedState } from '@engine/published-state';
import { withPublished } from '@shared/published';
import { deliveredEntries, entrySlugFollowsTitle, slugFromTitle } from '@shared/collections';
import { deliveredArchives } from '@shared/archives';

const exported = (s: ProjectState): ProjectState => {
  const live = publishedState(s);
  return { ...s, published: withPublished(s.published, live, deliveredEntries(live), deliveredArchives(live)) ?? s.published };
};

const run = (s: ProjectState, ...ops: EditOperation[]) => applyOperations(s, ops).state;
const retitle = (entryId: string, title: string, more: Partial<Extract<EditOperation, { type: 'entry.update' }>> = {}): EditOperation => ({
  type: 'entry.update',
  collectionId: 'posts',
  entryId,
  title,
  ...more
});
const slugOf = (s: ProjectState, entryId: string) => s.collections.posts.entries[entryId].slug;
const kept = (s: ProjectState) => s.site.redirects ?? [];

/** A site with a blog of two published posts, the second linking to the first, never exported. */
function blog(): ProjectState {
  return run(
    createStarterState('business', 'Riverside Studio', false),
    { type: 'site.update', baseUrl: 'https://example.com' },
    { type: 'collection.create', collectionId: 'posts' },
    {
      type: 'entry.create',
      collectionId: 'posts',
      entryId: 'en_brand',
      title: 'Brand strategy',
      publishedAt: '2026-01-12',
      draft: false,
      body: ['Plans.']
    },
    {
      type: 'entry.create',
      collectionId: 'posts',
      entryId: 'en_spring',
      title: 'Spring open studio',
      publishedAt: '2026-03-02',
      draft: false,
      body: ['Read about [our services](entry:en_brand).']
    }
  );
}

describe('an unpublished entry’s address follows its title (#6936)', () => {
  it('moves the address of an entry no export delivered, with no old address kept, and links follow it', () => {
    const s = run(blog(), retitle('en_brand', 'Tune-ups'));
    expect(slugOf(s, 'en_brand')).toBe('tune-ups');
    expect(kept(s)).toEqual([]);
    const files = generateProject(s);
    expect(files.has('src/routes/blog/tune-ups/+page.svelte')).toBe(true);
    expect(files.has('src/routes/blog/brand-strategy/+page.svelte')).toBe(false);
    expect(files.get('src/routes/blog/spring-open-studio/+page.svelte')).toContain('/blog/tune-ups/');
  });

  it('reports the new address in the operation’s result', () => {
    const { results } = applyOperations(blog(), [retitle('en_brand', 'Tune-ups')]);
    expect(results[0]).toMatchObject({ slug: 'tune-ups', route: '/blog/tune-ups/' });
  });

  it('numbers the new slug past anything holding the address, and follows a numbered slug', () => {
    let s = run(blog(), {
      type: 'entry.create',
      collectionId: 'posts',
      entryId: 'en_brand2',
      title: 'Brand strategy',
      publishedAt: '2026-01-13',
      draft: false
    });
    expect(slugOf(s, 'en_brand2')).toBe('brand-strategy-2');
    // Renamed to a title its sibling's address already answers to: numbered, as a new entry's is.
    s = run(s, retitle('en_brand2', 'Spring open studio'));
    expect(slugOf(s, 'en_brand2')).toBe('spring-open-studio-2');
    s = run(s, retitle('en_brand2', 'Repairs'));
    expect(slugOf(s, 'en_brand2')).toBe('repairs');
  });

  it('keeps a slug set on purpose, one an export delivered, and one given in the same change', () => {
    const custom = run(blog(), { type: 'entry.update', collectionId: 'posts', entryId: 'en_brand', slug: 'branding' });
    expect(slugOf(run(custom, retitle('en_brand', 'Tune-ups')), 'en_brand')).toBe('branding');

    const live = run(exported(blog()), retitle('en_brand', 'Tune-ups'));
    expect(slugOf(live, 'en_brand')).toBe('brand-strategy');

    const both = run(blog(), retitle('en_brand', 'Tune-ups', { slug: 'service' }));
    expect(slugOf(both, 'en_brand')).toBe('service');
  });

  it('keeps the slug of an entry imported from another site', () => {
    const s = run(blog(), {
      type: 'entry.create',
      collectionId: 'posts',
      entryId: 'en_kiln',
      title: 'Kiln day',
      publishedAt: '2026-02-01',
      draft: false,
      imported: { kind: 'wordpress', site: 'https://old.example.com', postId: '12', address: '/blog/kiln-day/' }
    });
    expect(slugOf(run(s, retitle('en_kiln', 'Firing day')), 'en_kiln')).toBe('kiln-day');
  });

  it('moves an entry made and renamed in one batch, and leaves a guest’s rename to the host', () => {
    const { state, results } = applyOperations(blog(), [
      { type: 'entry.create', collectionId: 'posts', entryId: 'en_new', title: 'Untitled', publishedAt: '2026-05-01' },
      retitle('en_new', 'Wheel truing')
    ]);
    expect(results[1]).toMatchObject({ slug: 'wheel-truing', route: '/blog/wheel-truing/' });
    expect(kept(state)).toEqual([]);
    const guest = applyOperations(blog(), [retitle('en_brand', 'Tune-ups')], { guest: true }).state;
    expect(slugOf(guest, 'en_brand')).toBe('brand-strategy');
  });

  it('keeps a slug its title’s stem gives whatever else changes in the title', () => {
    // "Brand Strategy!" gives the same slug: nothing to move, so its number stays, even once the unnumbered one is free.
    const s = run(
      blog(),
      { type: 'entry.create', collectionId: 'posts', entryId: 'en_brand2', title: 'Brand strategy', publishedAt: '2026-01-13' },
      retitle('en_brand', 'Tune-ups'),
      retitle('en_brand2', 'Brand Strategy!')
    );
    expect(slugOf(s, 'en_brand')).toBe('tune-ups');
    expect(s.collections.posts.entries.en_brand2).toMatchObject({ title: 'Brand Strategy!', slug: 'brand-strategy-2' });
  });

  it('keeps a slug an operation gave, even one its title would give, as an import’s', () => {
    const s = run(blog(), {
      type: 'entry.create',
      collectionId: 'posts',
      entryId: 'en_row',
      title: 'Summer school',
      slug: 'summer-school',
      publishedAt: '2026-05-01'
    });
    expect(slugOf(run(s, retitle('en_row', 'Summer term')), 'en_row')).toBe('summer-school');
    // Set to the slug its title gives, it is chosen all the same.
    const chosen = run(blog(), { type: 'entry.update', collectionId: 'posts', entryId: 'en_brand', slug: 'brand-strategy' });
    expect(slugOf(run(chosen, retitle('en_brand', 'Tune-ups')), 'en_brand')).toBe('brand-strategy');
  });

  it('moves an entry never exported once others have been, and keeps one at an address an export delivered for another', () => {
    const live = run(exported(blog()), {
      type: 'entry.create',
      collectionId: 'posts',
      entryId: 'en_new',
      title: 'Untitled',
      publishedAt: '2026-05-01'
    });
    expect(slugOf(run(live, retitle('en_new', 'Wheel truing')), 'en_new')).toBe('wheel-truing');
    // An export last delivered /blog/brand-strategy/ for another entry since deleted, and a version restored from before
    // brought this one back there: visitors know the address, so a new title leaves it.
    const entries = { ...live.published!.entries, '/blog/brand-strategy/': 'en_gone' };
    const restored: ProjectState = { ...live, published: { ...live.published!, entries } };
    expect(Object.values(entries)).not.toContain('en_brand');
    expect(slugOf(run(restored, retitle('en_brand', 'Tune-ups')), 'en_brand')).toBe('brand-strategy');
  });

  it('moves a record a spreadsheet made with its sheet’s slug never, so the sheet finds it again', () => {
    const s = run(blog(), {
      type: 'entry.create',
      collectionId: 'posts',
      entryId: 'en_sheet',
      title: 'Summer',
      slug: 'summer',
      publishedAt: '2026-05-01'
    });
    expect(slugOf(run(s, retitle('en_sheet', 'Summer school')), 'en_sheet')).toBe('summer');
  });
});

describe('whether an entry’s slug follows its title (#6936)', () => {
  it('reads a slug its title gives, numbered or cut to fit, and no other', () => {
    expect(slugFromTitle('brand-strategy', 'Brand strategy')).toBe(true);
    expect(slugFromTitle('brand-strategy-2', 'Brand strategy')).toBe(true);
    expect(slugFromTitle('brand-strategy-1', 'Brand strategy')).toBe(false);
    expect(slugFromTitle('brand-strategy-02', 'Brand strategy')).toBe(false);
    expect(slugFromTitle('branding', 'Brand strategy')).toBe(false);
    // A title with nothing an address keeps gives "entry".
    expect(slugFromTitle('entry-3', '!!!')).toBe(true);
    // A long title's slug is cut to fit a segment, and cut further to fit its number.
    const long = 'Everything you need to know about tuning a bicycle at home in winter';
    const made = run(
      blog(),
      { type: 'entry.create', collectionId: 'posts', entryId: 'en_a', title: long, publishedAt: '2026-05-01' },
      { type: 'entry.create', collectionId: 'posts', entryId: 'en_b', title: long, publishedAt: '2026-05-01' }
    );
    expect(slugOf(made, 'en_b')).toMatch(/-2$/);
    expect(slugFromTitle(slugOf(made, 'en_a'), long)).toBe(true);
    expect(slugFromTitle(slugOf(made, 'en_b'), long)).toBe(true);
  });

  it('is false once an export delivered the entry, for an import and for a synced collection', () => {
    const s = blog();
    const posts = s.collections.posts;
    expect(entrySlugFollowsTitle(s, posts, posts.entries.en_brand)).toBe(true);
    const live = exported(s);
    expect(entrySlugFollowsTitle(live, live.collections.posts, live.collections.posts.entries.en_brand)).toBe(false);
    // Delivered at an address it has since left (its document put back from before, say), it was still published.
    const moved = { ...live.collections.posts.entries.en_brand, slug: 'brand-strategy-2' };
    expect(moved.slugSet).toBeUndefined();
    expect(entrySlugFollowsTitle(live, live.collections.posts, moved)).toBe(false);
    // Another entry exported leaves one never exported following its title.
    const other = run(s, {
      type: 'entry.create',
      collectionId: 'posts',
      entryId: 'en_other',
      title: 'Other',
      publishedAt: '2026-01-01',
      draft: false
    });
    const otherLive = exported(run(other, { type: 'entry.update', collectionId: 'posts', entryId: 'en_brand', draft: true }));
    expect(entrySlugFollowsTitle(otherLive, otherLive.collections.posts, otherLive.collections.posts.entries.en_brand)).toBe(true);
    const imported = { ...posts.entries.en_brand, imported: { kind: 'source' as const, url: 'https://cms.example.com/a' } };
    expect(entrySlugFollowsTitle(s, posts, imported)).toBe(false);
    const synced = { ...posts, settings: { ...posts.settings, sourceId: 'src_cms' } };
    expect(entrySlugFollowsTitle(s, synced, posts.entries.en_brand)).toBe(false);
  });
});
