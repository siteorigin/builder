/**
 * Which of a code component's parts sit inside which (shared/code-part-nesting.ts), as its markup nests them.
 */
import { describe, expect, it } from 'vitest';
import { codePartAncestors, withEnclosingParts } from '@shared/code-part-nesting';
import type { ComponentDefinition } from '@shared/types';

const def = (source: string, parts: string[]) =>
  ({
    kind: 'code',
    source,
    parts: Object.fromEntries(parts.map((p) => [p, { nodeId: p, label: p }]))
  }) as unknown as ComponentDefinition;

describe('code part nesting', () => {
  it('reads each part’s hook, through expressions, void and self-closed elements, items and closed tags', () => {
    const d = def(
      `<script>const a = "<div class={so_o?.wrong}>";</script>
<section class={so_o?.root}>
  <div class={['x', so_o?.container]} onclick={() => n > 1 && go()}>
    <img src="a.png" class={so_o["picture"]}>
    <br/>
    <h2 class={so_o?.heading}>{n > 2 ? 'a' : 'b'}</h2>
    {#each plans as plan (plan.id)}<article class={[so_o?.card, so_oi?.[plan.id]?.card]}><p class={so_o?.title}>x</p></article>{/each}
  </div>
  <!-- <div class={so_o?.ghost}> -->
  <footer class={so_o?.note} />
  <p class={so_o?.after}>y</p>
</section>
<style>.x { content: "<div>"; }</style>`,
      ['root', 'container', 'picture', 'heading', 'card', 'title', 'note', 'after', 'wrong', 'ghost']
    );
    const n = codePartAncestors(d);
    expect(n.get('picture')).toEqual(['root', 'container']);
    expect(n.get('heading')).toEqual(['root', 'container']);
    expect(n.get('title')).toEqual(['root', 'container', 'card']);
    expect(n.get('note')).toEqual(['root']);
    expect(n.get('after')).toEqual(['root']);
    expect(n.has('wrong')).toBe(false);
    expect(n.has('ghost')).toBe(false);
    expect(withEnclosingParts(d, ['card', 'title'])).toEqual(['root', 'container', 'card', 'title']);
    expect(withEnclosingParts(def('', ['x']), ['x'])).toEqual(['x']);
  });

  it('errs towards showing: no part around one where the markup does not surely put it there', () => {
    const d = def(
      `<section class={so_o?.root}>
  {'<div class={so_o?.wrapper}>'}
  {#if count<limit}<span>a</span>{/if}
  <h2 class={so_o?.heading} title="so_o?.wrapper">x</h2>
  <p title={so_o?.intro}><em class={so_o?.lead}>y</em></p>
  {#if wide}<div class={so_o?.intro}><h3 class={so_o?.title}>t</h3></div>{:else}<h3 class={so_o?.title}>t</h3>{/if}
  <Frame class={so_o?.panel}><span class="z {so_o?.caption}">c</span></Frame>
</section>`,
      ['root', 'wrapper', 'heading', 'intro', 'lead', 'title', 'panel', 'caption']
    );
    const n = codePartAncestors(d);
    // A string that looks like markup, and a comparison in a block's condition, open nothing.
    expect(n.get('heading')).toEqual(['root']);
    expect(n.has('wrapper')).toBe(false);
    // Only a class attribute names a part.
    expect(n.get('lead')).toEqual(['root']);
    // Inside the intro in one branch and not in the other: not inside it.
    expect(n.get('title')).toEqual(['root']);
    // A component is given the class; where it puts it is its own.
    expect(n.get('panel')).toEqual(['root']);
    expect(n.get('caption')).toEqual(['root']);
  });
});
