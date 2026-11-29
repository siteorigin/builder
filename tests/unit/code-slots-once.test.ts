import { describe, expect, it } from 'vitest';
import type { ComponentDefinition, InstanceNode, OwnerRef, ProjectState } from '@shared/types';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@engine/apply';
import { shownOnceSlots } from '@engine/slots';

/** A code component with `slots` declared and `source` as its code, alone in a project. */
const coded = (source: string, slots: string[] = ['content']) => {
  const def = { id: 'coded', kind: 'code', source, slots: Object.fromEntries(slots.map((s) => [s, { label: s }])) } as unknown as ComponentDefinition;
  return shownOnceSlots({ components: { coded: def } } as unknown as ProjectState, 'coded');
};
const props = (names = ['slot_content']) => `<script>\n\tlet { ${names.map((n) => `${n} = undefined`).join(', ')}, class: className = '' } = $props();\n</script>\n`;

describe('the slots a code component’s code shows once (#1781)', () => {
  it('counts the shipped Section’s Content and the Two-column layout’s columns', () => {
    let s = createStarterState('blank', 'Once', false);
    const owner: OwnerRef = { kind: 'page', id: s.site.homePageId };
    const placed: Record<string, ComponentDefinition> = {};
    for (const componentId of ['layout.section', 'layout.split']) {
      const r = applyOperations(s, [{ type: 'node.insert', owner, parentId: null, componentId }]);
      s = r.state;
      placed[componentId] = s.components[(s.pages[owner.id].nodes[r.results[0].nodeId as string] as InstanceNode).definitionId];
    }
    const byContract = (id: string) => placed[id];
    expect(byContract('layout.section').kind).toBe('code');
    expect(shownOnceSlots(s, byContract('layout.section').id)).toEqual(['content']);
    expect(shownOnceSlots(s, byContract('layout.split').id)).toEqual(Object.keys(byContract('layout.split').slots!));
  });

  it('counts a slot rendered once, plainly or through ?.(), inside elements and an if', () => {
    expect(coded(`${props()}<section><div>{@render slot_content?.()}</div></section>`)).toEqual(['content']);
    expect(coded(`${props()}{#if className}<div>{@render slot_content()}</div>{/if}<style>.a { content: 'slot_x'; }</style>`)).toEqual(['content']);
    // A snippet of its own, rendered as often as it likes, does not reach the slot.
    expect(coded(`${props()}{#snippet dot()}<i></i>{/snippet}{@render dot()}{@render dot()}<p>{@render slot_content?.()}</p>`)).toEqual(['content']);
  });

  it('counts none it cannot vouch for', () => {
    const cases = [
      // Rendered twice, in a loop, in a snippet, or in an await block.
      `${props()}{@render slot_content?.()}{@render slot_content?.()}`,
      `${props()}{#each [1, 2] as n}{@render slot_content?.()}{/each}`,
      `${props()}{#snippet twice()}{@render slot_content?.()}{/snippet}{@render twice()}{@render twice()}`,
      `${props()}{#await Promise.resolve()}{@render slot_content?.()}{/await}`,
      // Handed to a component, which may show its children any number of times.
      `${props()}<Repeat>{@render slot_content?.()}</Repeat>`,
      `${props()}<svelte:self>{@render slot_content?.()}</svelte:self>`,
      `${props()}<ui.Box>{@render slot_content?.()}</ui.Box>`,
      // Renamed, aliased, or not taken from $props() by name at all.
      `<script>let { slot_content: body } = $props();</script>{@render body?.()}`,
      `${props()}<script>const again = slot_content;</script>{@render slot_content?.()}{@render again?.()}`,
      `<script>let all = $props();</script>{@render all.slot_content?.()}`,
      `<script>const slot_content = $props().slot_content;</script>{@render slot_content?.()}`,
      // Reached by a name made up at run time, or through a render of something that is not a slot or a snippet of its own.
      `<script>let { slot_content, ...rest } = $props(); const pick = (n) => rest['slot_' + n];</script>{@render slot_content?.()}`,
      `${props()}<script>let { ...rest } = $props();</script>{@render slot_content?.()}{#each Object.values(rest) as s}{@render s?.()}{/each}`,
      // Shown with arguments, or not shown, only mentioned.
      `${props()}{@render slot_content?.(1)}`,
      `${props()}<p>{slot_content ? 'yes' : 'no'}</p>`,
      // Blocks that close out of order.
      `${props()}{#each [1] as n}{/if}{@render slot_content?.()}{/each}`
    ];
    for (const source of cases) expect(coded(source), source).toEqual([]);
  });

  it('counts none for code it does not hold, or a slot name the code cannot take', () => {
    const def = { id: 'coded', kind: 'code', sourcePath: 'src/lib/components/Coded.svelte', slots: { content: { label: 'Content' } } } as unknown as ComponentDefinition;
    expect(shownOnceSlots({ components: { coded: def } } as unknown as ProjectState, 'coded')).toEqual([]);
    // The older form, a slot arriving by its bare name, shows it as its code likes.
    expect(coded('<script>let { content } = $props();</script>{@render content?.()}')).toEqual([]);
  });

  it('counts each slot on its own, in the order declared', () => {
    const two = `${props(['slot_first', 'slot_second'])}<div>{@render slot_first?.()}</div>{#each [1] as n}{@render slot_second?.()}{/each}`;
    expect(coded(two, ['first', 'second'])).toEqual(['first']);
    expect(coded(`${props(['slot_first', 'slot_second'])}{@render slot_second?.()}{@render slot_first?.()}`, ['first', 'second'])).toEqual(['first', 'second']);
  });
});
