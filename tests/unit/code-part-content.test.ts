/**
 * The content a theme section's parts show is reached by clicking it (#3761): a click inside a code placement goes
 * past the parts that only lay out others (the hero's Container and its row of Actions) to the button or picture
 * under the pointer, as it does in a component with a design of its own.
 */
import { describe, expect, it } from 'vitest';
import type { ComponentDefinition, ElementRef, InstanceNode, ProjectState } from '@shared/types';
import { createStarterState } from '@catalogue/starters';
import { getTheme } from '@catalogue/index';
import { applyOperations } from '@pipeline/apply';
import { codePartImageProps, codePartIsLink, codePartLinkProps } from '@generator/checks';
import { descOf, selectionFromChain } from '@shared/model';

const themeDef = (s: ProjectState, name: string) => getTheme(s.site.themeId).components.find((d) => d.name === name)!;

/** A Foundation section placed on the Business starter's Home: the one already there, or one added at the top. */
function placed(name = 'Split hero') {
  let s: ProjectState = createStarterState('business', 'Hero Content', false);
  const owner = { kind: 'page' as const, id: s.site.homePageId };
  let node = Object.values(s.pages[owner.id].nodes).find(
    (n): n is InstanceNode => n.kind === 'instance' && s.components[n.definitionId]?.name === name
  );
  if (!node) {
    const made = applyOperations(s, [{ type: 'node.insert', owner, parentId: null, index: 0, componentId: themeDef(s, name).componentId }]);
    s = made.state;
    node = s.pages[owner.id].nodes[made.results[0].nodeId as string] as InstanceNode;
  }
  const placement: ElementRef = { owner, instancePath: [], nodeId: node.id };
  const part = (partId: string, itemId?: string): ElementRef => ({
    owner,
    instancePath: [node.id],
    nodeId: partId,
    partId,
    ...(itemId ? { itemPath: [itemId] } : {})
  });
  // What the bridge reports for a click: the parts under the pointer, innermost first (each with the item it is shown
  // for, if any), then their placement.
  const chain = (...parts: [string, string, string?][]) => [
    ...parts.map(([p, tag, item]) => ({ ...descOf(s, part(p, item)), tag })),
    { ...descOf(s, placement), tag: 'section', code: true }
  ];
  return { s, node, placement, part, chain };
}
const hero = () => placed();

describe('a click inside a theme section reaches the content under the pointer', () => {
  it('goes from the hero straight to its button, past the Container and the row of Actions', () => {
    const { s, placement, part, chain } = hero();
    const button = chain(['action', 'a'], ['actions', 'div'], ['container', 'div']);
    const first = selectionFromChain(s, button, null, false);
    expect(first).toEqual(placement);
    expect(selectionFromChain(s, button, first, false)).toEqual(part('action'));
    // From one part to another of the same hero, the click stays at the parts.
    expect(selectionFromChain(s, chain(['media', 'img'], ['container', 'div']), part('action'), false)).toEqual(part('media'));
  });

  it('goes from the hero straight to its picture', () => {
    const { s, placement, part, chain } = hero();
    expect(selectionFromChain(s, chain(['media', 'img'], ['container', 'div']), placement, false)).toEqual(part('media'));
  });

  it('still selects a layout part clicked on its own space', () => {
    const { s, placement, part, chain } = hero();
    expect(selectionFromChain(s, chain(['container', 'div']), placement, false)).toEqual(part('container'));
    expect(selectionFromChain(s, chain(['actions', 'div'], ['container', 'div']), placement, false)).toEqual(part('actions'));
    // And from the Container, selected in Layers or its Parts menu, a click on the button inside it selects the button.
    expect(selectionFromChain(s, chain(['action', 'a'], ['actions', 'div'], ['container', 'div']), part('container'), false)).toEqual(
      part('action')
    );
  });
});

describe('a click inside a list of a theme section still steps through each item', () => {
  it('goes from the section to the card clicked, then to its title', () => {
    const { s, node, placement, part, chain } = placed('Services grid');
    const item = (node.props.items as { id: string }[])[1].id;
    const title = chain(['cardTitle', 'h3', item], ['card', 'li', item], ['grid', 'ul']);
    expect(selectionFromChain(s, title, placement, false)).toEqual(part('card', item));
    expect(selectionFromChain(s, title, part('card', item), false)).toEqual(part('cardTitle', item));
  });

  it('keeps a part that is a link of its own as a step: a slide around its picture', () => {
    const at = placed('Carousel');
    const item = 'i_slide1';
    const s = applyOperations(at.s, [
      {
        type: 'instance.setProp',
        owner: at.placement.owner,
        nodeId: at.node.id,
        prop: 'slides',
        value: [{ id: item, image: { assetId: null, alt: '' }, caption: 'Kitchen', link: { type: 'none', target: '' } }]
      }
    ]).state;
    const { placement, part } = at;
    const picture = [
      { ...descOf(s, part('image', item)), tag: 'img' },
      { ...descOf(s, part('slide')), tag: 'div' },
      { ...descOf(s, placement), tag: 'section', code: true }
    ];
    expect(selectionFromChain(s, picture, placement, false)).toEqual(part('slide'));
    expect(selectionFromChain(s, picture, part('slide'), false)).toEqual(part('image', item));
  });
});

describe('the content a code part passes whole to a component', () => {
  const def = (source: string, parts: string[]): ComponentDefinition =>
    ({
      id: 'c',
      kind: 'code',
      name: 'C',
      source,
      properties: {},
      parts: Object.fromEntries(parts.map((p) => [p, { nodeId: p, label: p }]))
    }) as unknown as ComponentDefinition;

  it('reads the Split hero’s button links and its picture', () => {
    const s = createStarterState('business', 'Hero Content', false);
    const split = themeDef(s, 'Split hero');
    expect(codePartLinkProps(split, 'action')).toEqual(['primaryLink']);
    expect(codePartLinkProps(split, 'secondaryAction')).toEqual(['secondaryLink']);
    expect(codePartImageProps(split, 'media')).toEqual(['image']);
    for (const p of ['actions', 'container', 'heading', 'root'])
      expect([codePartLinkProps(split, p), codePartIsLink(split, p)]).toEqual([[], false]);
    expect(codePartIsLink(split, 'action')).toBe(true);
    expect(codePartIsLink(themeDef(s, 'Carousel'), 'slide')).toBe(true);
  });

  it('takes the attribute itself, by class or written marker, once', () => {
    const d = def(
      `<SoLink note={' link={secondaryLink}'} link={primaryLink} class={so_o?.cta}>a</SoLink>
<SoLink {link} data-so-part="more" class={so_o?.cta}>b</SoLink>
<SoLink link={twice} class={so_o?.again}>c</SoLink><SoLink link={twice} class={so_o?.again}>d</SoLink>
<!-- <SoImage image={photo} /> -->
<SoLink link={$link} class={so_o?.dollar}>e</SoLink>
<SoImage {image} class={so_o?.pic} />`,
      ['cta', 'more', 'again', 'dollar', 'pic']
    );
    // A comment elsewhere (one an image check can't read past) takes nothing away.
    expect(codePartLinkProps(d, 'cta')).toEqual(['primaryLink']);
    expect(codePartLinkProps(d, 'more')).toEqual(['link']);
    expect(codePartLinkProps(d, 'again')).toEqual(['twice']);
    expect(codePartLinkProps(d, 'dollar')).toEqual(['$link']);
    expect(codePartImageProps(d, 'pic')).toEqual(['image']);
  });

  it('offers nothing it can’t be sure the part shows as held', () => {
    const d = def(
      `<a link={plainLink} class={so_o?.plain}>x</a>
<SoLink link={primaryLink} {...rest} class={so_o?.spread}>x</SoLink>
<SoLink link={card.link} class={so_o?.field}>x</SoLink>
<SoLink link="{quoted}" class={so_o?.quoted}>x</SoLink>
<!-- <SoLink link={oldLink} class={so_o?.old}>old</SoLink> -->
{#each items as {title}, eachLink}<SoLink link={eachLink} class={so_o?.each}>x</SoLink>{/each}
{#if on}{@const { constLink } = pick(items)}<SoLink link={constLink} class={so_o?.konst}>x</SoLink>{/if}
{#snippet row({ snipLink })}<SoLink link={snipLink} class={so_o?.snip}>x</SoLink>{/snippet}
{#each items as { destination: as }}<SoLink link={as} class={so_o?.renamed}>x</SoLink>{/each}
{#if on}{@const { a = 1, defaulted } = pick(items)}<SoLink link={defaulted} class={so_o?.defaulted}>x</SoLink>{/if}
<SoLink {...ctaProps} class={so_o?.spreadOnly}>x</SoLink>
<SoImage image={{ ...photo, alt: 'Fixed' }} class={so_o?.copy} />
<SoImage image={thumbnail(photo)} class={so_o?.thumb} />`,
      ['plain', 'spread', 'field', 'quoted', 'old', 'each', 'konst', 'snip', 'renamed', 'defaulted', 'spreadOnly', 'copy', 'thumb']
    );
    for (const p of ['plain', 'spread', 'field', 'quoted', 'old', 'each', 'konst', 'snip', 'renamed', 'defaulted', 'spreadOnly'])
      expect(codePartLinkProps(d, p)).toEqual([]);
    for (const p of ['copy', 'thumb']) expect(codePartImageProps(d, p)).toEqual([]);
    // A spread may pass a link, so the part is still a link of its own.
    expect(codePartIsLink(d, 'spread')).toBe(true);
    expect(codePartIsLink(d, 'spreadOnly')).toBe(true);
    expect(codePartIsLink(d, 'plain')).toBe(false);
  });
});
