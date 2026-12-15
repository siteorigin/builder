/**
 * The properties a code part's computed picture can come from (#6440), read from its source: a photograph that takes
 * turns with others, a logo its code makes decorative beside the name, a phone's picture standing in for another.
 */
import { describe, expect, it } from 'vitest';
import type { ComponentDefinition, InstanceNode } from '@shared/types';
import { codePartPictureSources } from '@generator/code-part-pictures';
import { createStarterState } from '@catalogue/starters';
import { picturePlaces } from '../../src/renderer/src/lib/picture-places';

const image = (label = 'Image') => ({ type: 'image', label, default: { assetId: null, alt: '' } });
const list = (label: string, itemLabel: string, fields: Record<string, unknown>, more = {}) => ({
  type: 'list',
  label,
  itemLabel,
  default: [],
  fields,
  ...more
});
const def = (source: string, properties: Record<string, unknown>, part = 'media') =>
  ({
    id: 'c',
    componentId: 'c',
    kind: 'code',
    name: 'C',
    source,
    properties,
    parts: { [part]: { nodeId: part, label: 'Photograph' } },
    variants: {}
  }) as unknown as ComponentDefinition;
const from = (source: string, properties: Record<string, unknown>) =>
  codePartPictureSources(def(source, properties), 'media').map((s) => (s.field ? `${s.prop}.${s.field}` : s.prop));
const shown = (expr: string) => `<SoImage image={${expr}} class={['x', so_o?.media]} />`;

/** The Tenure hero's photographs, as its release writes them. */
const ROTATING = `<script>
	// The plaque's photographs: don't read this apostrophe, or \`this\`, as a string.
	let { image = { src: null, alt: '' }, badge = { src: null }, photographs = 'ten', moreImages = [], so_o, so_editing } = $props();
	const hasPhoto = $derived(has(image) && !has(badge));
	const slides = $derived.by(() => {
		if (!hasPhoto) return [];
		if (photographs === 'still' || !Array.isArray(moreImages)) return [image];
		return [image, ...moreImages.filter((item) => has(item?.image)).map((item) => item.image)];
	});
	let current = $state(0);
	const rotates = $derived(slides.length > 1 && !so_editing);
</script>
{#snippet slidesInFrame()}
	{#each slides as slide, index (index)}
		{#if index === 0 || rotates}
			<SoImage
				image={slide}
				aria-hidden={index > 0 ? 'true' : undefined}
				class={['hero__media', slide.width > 0 && slide.height > slide.width && 'portrait', index === current && 'current', so_o?.media]}
			/>
		{/if}
	{/each}
{/snippet}
<figure>{@render slidesInFrame()}</figure>
{#each routes as item}<SoImage image={item.image} class="route" />{/each}`;
const rotating = {
  badge: image('Badge'),
  image: image('Photograph'),
  moreImages: list('More photographs', 'Photograph', { image: image('Picture') }),
  routes: list('Routes', 'Route', { image: image('Picture') })
};

describe('where a code part’s picture comes from', () => {
  it('follows a rotating photograph to the main one and the list it takes turns with', () => {
    expect(from(ROTATING, rotating)).toEqual(['image', 'moreImages.image']);
  });

  it('follows a logo shown as a copy beside the name, and not what decides it', () => {
    const header = `<script>let { logo, badge, name } = $props(); const nameShown = $derived(!!name && !has(badge));</script>
${shown('nameShown ? { ...logo, decorative: true } : logo')}`;
    expect(from(header, { badge: image(), logo: image() })).toEqual(['logo']);
  });

  it('follows a picture standing in for a missing one, a renamed property and a helper’s copy', () => {
    const props = { image: image(), phone: image(), other: image() };
    expect(from(`<script>const screen = $derived(has(image) || !has(phone) ? image : phone);</script>${shown('screen')}`, props)).toEqual([
      'image',
      'phone'
    ]);
    expect(from(`<script>let { image: photo, other: image } = $props();</script>${shown('photo')}`, props)).toEqual(['image']);
    // The helper's own parameter is named as a property is.
    expect(from(`<script>const decorative = (image) => ({ ...image, alt: '' });</script>${shown('decorative(phone)')}`, props)).toEqual([
      'phone'
    ]);
    expect(from(shown('other && phone'), props)).toEqual(['phone']);
    expect(from(shown('image ?? phone'), props)).toEqual(['image', 'phone']);
  });

  it('follows an object’s picture, a list’s by the field shown, and a snippet’s argument', () => {
    const two = { image: image(), wide: image('Wide') };
    expect(from(shown('featured?.image'), { featured: { type: 'object', label: 'Featured', fields: two } })).toEqual(['featured.image']);
    const items = { items: list('Items', 'Item', two), other: list('Others', 'Other', two) };
    expect(from(`{#each items as item}${shown('item.wide')}{/each}`, items)).toEqual(['items.wide']);
    expect(
      from(`{#snippet print(step, i)}${shown('step.image')}{/snippet}{#each items as item, i}{@render print(item, i)}{/each}`, items)
    ).toEqual(['items.image']);
  });

  it('names nothing it can’t tell: a snippet’s parameter taken apart, a feed, a fixed picture, another picture’s words', () => {
    const props = { image: image(), backup: image(), stock: image() };
    expect(from(`{#snippet slide({ image = backup })}${shown('image')}{/snippet}{@render slide({ image: stock })}`, props)).toEqual([]);
    expect(from(`{#await load() then image}${shown('image')}{/await}`, props)).toEqual([]);
    expect(
      from(`{#each posts as post}${shown('post.image')}{/each}`, { posts: list('Posts', 'Post', { image: image() }, { feed: 'posts' }) })
    ).toEqual([]);
    expect(from(shown("{ src: '/image.jpg', alt: 'backup' }"), props)).toEqual([]);
    expect(from(shown('{ ...image, alt: backup.alt }'), props)).toEqual(['image']);
    expect(from(shown('{ ...image, src: stock.src }'), props)).toEqual(['stock']);
    expect(from(`<!-- ${shown('image')} --><script>const tag = '${shown('backup').replace(/'/g, '"')}';</script>`, props)).toEqual([]);
    // A part that is no picture, and one in another place.
    expect(from(`<div class={so_o?.media}><SoImage image={image} /></div>`, props)).toEqual([]);
  });

  it('leaves out what only tests a picture, or says its words', () => {
    const props = { badge: image(), photo: image(), fallback: image() };
    expect(from(`<script>const x = $derived(badge.assetId ? photo : fallback);</script>${shown('x')}`, props)).toEqual([
      'photo',
      'fallback'
    ]);
    expect(from(shown("{ src: '/placeholder.jpg', alt: badge.alt }"), props)).toEqual([]);
    expect(from(shown('{ src: photo.src, ...fallback }'), props)).toEqual(['fallback']);
    expect(from(shown('{ ...fallback, srcset: photo.srcset }'), props)).toEqual(['photo']);
    expect(from(shown('{ src: photo.src, ...{ alt: badge.alt } }'), props)).toEqual(['photo']);
    expect(from(shown('{ ...photo, ...(wide ? { alt: badge.alt } : {}) }'), props)).toEqual(['photo']);
    const cards = { cards: list('Cards', 'Card', { thumbnail: image(), hero: image() }), photo: image() };
    expect(
      from(
        `<script>const x = $derived(cards.filter((c) => { return has(photo) && c.thumbnail.assetId; }).map((c) => c.hero)[0]);</script>${shown('x')}`,
        cards
      )
    ).toEqual(['cards.hero']);
  });

  it('reads TypeScript: typed constants, and a helper that says what it returns', () => {
    const props = { image: image(), fallback: image() };
    expect(
      from(
        `<script lang="ts">const copy = (image: Pic): Pic => ({ ...image }); const x: Pic | null = $derived(copy(fallback));</script>${shown('x')}`,
        props
      )
    ).toEqual(['fallback']);
  });

  it('takes no longer for functions inside functions', () => {
    let expr = 'photo';
    for (let i = 0; i < 40; i++) expr = `[0].map(() => { return ${expr}; })[0]`;
    // Each level read twice over would never end.
    expect(from(`<script>const x = $derived(${expr});</script>${shown('x')}`, { photo: image() })).toEqual(['photo']);
  });

  it('is not held up by a long picture written in the code', () => {
    const inline = `'data:image/jpeg;base64,${'A'.repeat(200_000)}'`;
    const started = performance.now();
    expect(from(shown(`[wide ? (photo) : ${inline}][0]`), { photo: image() })).toEqual(['photo']);
    expect(performance.now() - started).toBeLessThan(2000);
  });

  it('ends where names lead round to themselves', () => {
    expect(from(`<script>let a = b; let b = a;</script>${shown('a')}`, { image: image() })).toEqual([]);
  });
});

describe('the ways to a part’s picture', () => {
  const state = createStarterState('business', 'Pictures', false);
  const d = def(ROTATING, rotating);
  const places = (props: Record<string, unknown>, more: Partial<InstanceNode> = {}) =>
    picturePlaces(state, d, { id: 'n', kind: 'instance', definitionId: 'c', props, ...more } as unknown as InstanceNode, 'media');
  const photo = (assetId: string | null) => ({ assetId, alt: '' });
  const row = (id: string, assetId: string | null) => ({ id, image: photo(assetId) });

  it('gives each picture apart, at its own row, and leaves out the rows with none', () => {
    expect(places({ image: photo('a'), moreImages: [row('x', null), row('y', 'b')] })).toEqual([
      { label: 'Photograph', assetId: 'a', at: { prop: 'image' } },
      { label: 'More photographs, photograph 2', assetId: 'b', at: { prop: 'moreImages', itemId: 'y', field: 'image' } }
    ]);
  });

  it('leaves out an empty list beside a picture, and gives every field while none has one', () => {
    expect(places({ image: photo('a') }).map((p) => p.label)).toEqual(['Photograph']);
    expect(places({}).map((p) => p.label)).toEqual(['Photograph', 'Open more photographs list']);
  });

  it('shows a picture an object’s own default gives', () => {
    const featured = { type: 'object', label: 'Featured', default: { image: photo('a') }, fields: { image: image() } };
    const own = def(shown('has(main) ? main : featured.image'), { main: image('Main'), featured });
    expect(picturePlaces(state, own, { id: 'n', props: { main: photo('b'), featured: {} } } as unknown as InstanceNode, 'media')).toEqual([
      { label: 'Main', assetId: 'b', at: { prop: 'main' } },
      { label: 'Featured image', assetId: 'a', at: { prop: 'featured', field: 'image' } }
    ]);
  });

  it('opens the list as a whole when it has many pictures or a collection fills it', () => {
    const many = Array.from({ length: 7 }, (_, i) => row(`r${i}`, 'a'));
    const whole = { label: 'Open more photographs list', list: true, at: { prop: 'moreImages' } };
    expect(places({ image: photo('a'), moreImages: many })[1]).toEqual(whole);
    expect(places({ image: photo('a'), moreImages: many.slice(1) })).toHaveLength(7);
    expect(places({ image: photo('a') }, { listSources: { moreImages: {} } } as never)[1]).toEqual(whole);
  });
});
