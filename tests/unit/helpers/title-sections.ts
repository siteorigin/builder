/**
 * Home pages whose title is written in ways a theme's sections write it (#6420): a code section put first on a kit's
 * home page in place of the one that leads it, so its H1 is the page's.
 */
import { createStarterState } from '@catalogue/starters';
import { homeHeading } from '@shared/first-steps';
import type { ComponentDefinition, ProjectState, PropSchema } from '@shared/types';

const level = (label: string, value: string): PropSchema =>
  ({ type: 'enum', label, default: value, options: ['h1', 'h2', 'h3'].map((v) => ({ value: v, label: v })) }) as PropSchema;
const words = (label: string, value: string): PropSchema => ({ type: 'string', label, default: value }) as PropSchema;

/** The kit's home page led by a code section of this source, `n_lead`, with the kit's own lead gone. */
export function ledBy(
  kit: 'business' | 'journal',
  source: string,
  properties: Record<string, PropSchema>,
  props: Record<string, unknown> = {}
): ProjectState {
  const s = createStarterState(kit, 'Harbour Lane Studio', false);
  const home = s.pages[s.site.homePageId];
  const was = homeHeading(s)!.nodeId;
  const like = Object.values(s.components).find((c) => c.kind === 'code')!;
  const def = { ...like, id: 'test.lead', name: 'Lead', properties, slots: {}, source, outline: undefined } as ComponentDefinition;
  const node = { id: 'n_lead', kind: 'instance' as const, definitionId: def.id, props };
  return {
    ...s,
    components: { ...s.components, [def.id]: def },
    pages: {
      ...s.pages,
      [home.id]: { ...home, nodes: { ...home.nodes, n_lead: node }, rootIds: ['n_lead', ...home.rootIds.filter((id) => id !== was)] }
    }
  };
}

/** A title in two fields, with a line under it that a property named `title` holds. */
export const splitTitle = (props: Record<string, unknown> = {}) =>
  ledBy(
    'business',
    `<section class={so_o?.root}>
	<svelte:element this={headingLevel} class={['lead__heading', so_o?.heading]}>
		{#if has(before)}<span data-so-text={so_text?.('before')}>{before}</span>{/if}
		{#if has(after)}<span data-so-text={so_text?.('after')} class="lead__after">{after}</span>{/if}
	</svelte:element>
	{#if has(title)}<p data-so-text={so_text?.('title')}>{title}</p>{/if}
</section>`,
    {
      headingLevel: level('Heading level', 'h1'),
      before: words('First part', 'Raise a hand,'),
      after: words('Second part', 'and we stop.'),
      title: words('Title', 'Dentists in Linden Green')
    },
    props
  );

/** A title at a level property of its own, beside a smaller heading. */
export const promisedTitle = (props: Record<string, unknown> = {}) =>
  ledBy(
    'business',
    `<section>
	<svelte:element this={headingLevel} data-so-text={so_text?.('heading')}>{heading}</svelte:element>
	<svelte:element this={promiseLevel} data-so-text={so_text?.('promise')}>{promise}</svelte:element>
</section>`,
    {
      headingLevel: level('Heading level', 'h2'),
      heading: words('Heading', 'Which key opens the blue door?'),
      promiseLevel: level('Promise level', 'h1'),
      promise: words('Promise', 'Useful things, sent on Fridays')
    },
    props
  );

/** A title a section's code writes around a line of its own named `heading`, at the level branch a wrapper is in. */
export const writtenTitle = (inner: string, props: Record<string, unknown> = {}) =>
  ledBy(
    'business',
    `<section>
	{#if headingLevel === 'h1'}
		<div><h1 class={so_o?.heading} data-caption = {note}>${inner}<!-- {note} --></h1></div>
	{:else if headingLevel === 'h2'}<h2>${inner}</h2>{/if}
	<p>{heading}</p>
</section>`,
    {
      headingLevel: level('Heading level', 'h1'),
      heading: words('Heading', 'Where we can help'),
      note: words('Note', 'Since 1998'),
      settings: {
        type: 'object',
        label: 'Settings',
        fields: { title: words('Title', '') },
        default: { title: 'Harbour stories' }
      } as PropSchema
    },
    props
  );

/** The Journal kit's own list of posts, as a section's property. */
const feed = () => {
  const s = createStarterState('journal', 'Harbour Lane Studio', false);
  const home = s.pages[s.site.homePageId];
  for (const id of home.rootIds) {
    const n = home.nodes[id];
    const def = n.kind === 'instance' ? s.components[n.definitionId] : undefined;
    if (n.kind === 'instance' && def && Object.values(def.properties).some((p) => p.type === 'list' && p.feed))
      return { def, props: n.props };
  }
  throw new Error('The Journal kit lists no posts on its home page.');
};

/** The home page's posts, in the order its list shows them: newest first. */
export const listedPosts = (s: ProjectState) =>
  Object.values(s.collections)
    .flatMap((c) =>
      Object.values(c.entries).map((e) => ({ collectionId: c.settings.id, entryId: e.id, title: e.title, date: e.publishedAt }))
    )
    .sort((a, b) => b.date.localeCompare(a.date));

/** A story whose post's title is the page's, under a small label of the section's own. `also`: another list of posts it declares first. */
export const featuredPost = (also = false) => {
  const { def, props } = feed();
  return ledBy(
    'journal',
    `<section>
	<svelte:element this={headingLevel} data-so-text={so_text?.('heading')}>{heading}</svelte:element>
	{#each items as item (item.id)}<svelte:element this={titleLevel}><SoLink link={item.pageLink}>{item.title}</SoLink></svelte:element>{/each}
</section>`,
    {
      ...(also ? { recent: def.properties[Object.keys(def.properties).find((k) => def.properties[k].type === 'list')!] } : {}),
      ...def.properties,
      title: words('Title', 'A line of its own'),
      titleLevel: level('Title level', 'h1')
    },
    { ...props, heading: 'Crossings', headingLevel: 'h2' }
  );
};

/** A list of posts whose titles take the section's level while its own heading is empty. */
export const postsLead = (heading = '') => {
  const { def, props } = feed();
  return ledBy(
    'journal',
    `<script>
	const itemHeading = $derived(\`h\${Math.min(Number(/^h([1-6])$/.exec(headingLevel)?.[1] ?? 2) + (has(heading) ? 1 : 0), 6)}\`);
</script>
<section>
	{#if has(heading)}<svelte:element this={headingLevel} data-so-text={so_text?.('heading')}>{heading}</svelte:element>{/if}
	{#each items as item (item.id)}<svelte:element this={itemHeading}>{item.title}</svelte:element>{/each}
</section>`,
    def.properties,
    { ...props, heading, headingLevel: 'h1' }
  );
};
