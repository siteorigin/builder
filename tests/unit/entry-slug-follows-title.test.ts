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
import { deliveredEntries } from '@shared/collections';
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
});
