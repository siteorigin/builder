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
import { codePartIsLink } from '@shared/component-tag';
import { codePartImageProps, codePartItemFields, codePartLinkProps } from '@generator/checks';
import { clickedListItem, descOf, selectionFromChain } from '@shared/model';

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

describe('a click inside one item of a theme section’s list names that item for the section’s list (#4045)', () => {
  it('names the card a click selecting the whole Services grid was made in', () => {
    const { s, node, placement, chain } = placed('Services grid');
    const item = (node.props.items as { id: string }[])[1].id;
    const title = chain(['cardTitle', 'h3', item], ['card', 'li', item], ['grid', 'ul']);
    const first = selectionFromChain(s, title, null, false);
    expect(first).toEqual(placement);
    expect(clickedListItem(s, title, first)).toEqual({ list: 'items', itemId: item });
    // A click on the card's own space, outside its title, is in the same item.
    expect(clickedListItem(s, chain(['card', 'li', item], ['grid', 'ul']), placement)).toEqual({ list: 'items', itemId: item });
  });

  it('names a Team member and a contact method the same way', () => {
    const team = placed('Team');
    const person = (team.node.props.people as { id: string }[])[0].id;
    expect(
      clickedListItem(team.s, team.chain(['portrait', 'img', person], ['card', 'li', person], ['grid', 'ul']), team.placement)
    ).toEqual({ list: 'people', itemId: person });
    const contact = placed('Contact details');
    const method = (contact.node.props.items as { id: string }[])[2].id;
    expect(clickedListItem(contact.s, contact.chain(['method', 'li', method], ['list', 'ul']), contact.placement)).toEqual({
      list: 'items',
      itemId: method
    });
  });

  it('names nothing outside every item, for a part selected, or for an item the list no longer has', () => {
    const { s, node, placement, part, chain } = placed('Services grid');
    const item = (node.props.items as { id: string }[])[0].id;
    expect(clickedListItem(s, chain(['heading', 'h2']), placement)).toBeNull();
    expect(clickedListItem(s, chain(['grid', 'ul']), placement)).toBeNull();
    expect(clickedListItem(s, chain(['card', 'li', item], ['grid', 'ul']), part('card', item))).toBeNull();
    expect(clickedListItem(s, chain(['card', 'li', item], ['grid', 'ul']), null)).toBeNull();
    expect(clickedListItem(s, chain(['card', 'li', 'gone'], ['grid', 'ul']), placement)).toBeNull();
    // A list the placement doesn't keep itself (passed down from further out) is not its list's to open.
    const bound = structuredClone(s);
    (bound.pages[placement.owner.id].nodes[node.id] as InstanceNode).props.items = { $prop: 'services' } as never;
    expect(clickedListItem(bound, chain(['card', 'li', item], ['grid', 'ul']), placement)).toBeNull();
  });
});

describe('the item fields a theme section’s repeated part shows (#4045)', () => {
  it('reads a Team portrait’s picture and nothing for the card around it', () => {
    const s = createStarterState('business', 'Hero Content', false);
    const team = themeDef(s, 'Team');
    expect(codePartItemFields(team, 'portrait')).toEqual(['portrait']);
    expect(codePartItemFields(team, 'card')).toEqual([]);
    expect(codePartItemFields(team, 'heading')).toEqual([]);
    expect(codePartItemFields(themeDef(s, 'Contact details'), 'method')).toEqual([]);
  });

  it('reads the fields a repeated part marks as text and links to, and only its own list’s', () => {
    const d = {
      id: 'c',
      kind: 'code',
      name: 'C',
      source: `{#each people as person (person.id)}<SoLink data-so-text={so_text?.('people.name', person.id)} link={person.link} class={so_o?.name}>{person.name}</SoLink>
<p data-so-text={so_text?.('people.role', person.id)} class={so_o?.role}>{person.role}</p>
<p data-so-text={so_text?.('others.role', person.id)} class={so_o?.other}>{person.role}</p>{/each}`,
      properties: {
        people: {
          type: 'list',
          label: 'People',
          itemLabel: 'Person',
          default: [],
          fields: { name: { type: 'string' }, role: { type: 'string' }, link: { type: 'link' } }
        }
      },
      parts: {
        name: { nodeId: 'name', label: 'Name', list: 'people' },
        role: { nodeId: 'role', label: 'Role', list: 'people' },
        other: { nodeId: 'other', label: 'Other', list: 'people' }
      }
    } as unknown as ComponentDefinition;
    expect(codePartItemFields(d, 'name')).toEqual(['name', 'link']);
    expect(codePartItemFields(d, 'role')).toEqual(['role']);
    expect(codePartItemFields(d, 'other')).toEqual([]);
  });

  it('names no field for a card that is a link around the item’s content', () => {
    const d = {
      id: 'c',
      kind: 'code',
      name: 'C',
      source: `{#each cards as card (card.id)}<SoLink link={card.link} class={so_o?.card}><h3 data-so-text={so_text?.('cards.title', card.id)}>{card.title}</h3></SoLink>{/each}`,
      properties: {
        cards: {
          type: 'list',
          label: 'Cards',
          itemLabel: 'Card',
          default: [],
          fields: { title: { type: 'string' }, link: { type: 'link' } }
        }
      },
      parts: { card: { nodeId: 'card', label: 'Card', list: 'cards' } }
    } as unknown as ComponentDefinition;
    // The Inspector then offers every field of the card.
    expect(codePartItemFields(d, 'card')).toEqual([]);
  });
});
