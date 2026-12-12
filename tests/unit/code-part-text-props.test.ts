/** The text properties a marked part shows, read from source so the Inspector can offer them once the part is gone (#2145). */
import { describe, expect, it } from 'vitest';
import { codePartTextProps, codePartTextPaths } from '../../src/shared/code-text';

describe('codePartTextProps', () => {
  const src = `{#if has(eyebrow)}<p data-so-text={so_text?.('eyebrow')} class={['hero__eyebrow', so_o?.eyebrow]}>{eyebrow}</p>{/if}
{#if has(heading)}
  <svelte:element data-so-text={so_text?.('heading')} this={headingLevel} class={['hero__heading', so_o?.heading]} onclick={() => a > b}>{heading}</svelte:element>
{/if}
<h2 data-so-part="plain" data-so-text={so_text?.("title")}>x</h2>
<h3 class={so_o?.card} data-so-text={so_text?.('cards.title', c.id)}>y</h3>`;
  it('finds the property a part shows, by class or written part', () => {
    expect(codePartTextProps(src, 'heading')).toEqual(['heading']);
    expect(codePartTextProps(src, 'eyebrow')).toEqual(['eyebrow']);
    expect(codePartTextProps(src, 'plain')).toEqual(['title']);
  });
  it('can read a repeated marker separately, without taking guesses from scripts, comments or objects', () => {
    expect(codePartTextPaths(src, 'card')).toEqual(['cards.title']);
    const decoy = '<p data-so-part="name" data-so-text={so_text?.("prop")}>Name</p>';
    const sample = `<script>const words='${decoy}'</script><!--${decoy}--><p data-so-part="name" data-so-text={so_text?.("group.name")}>Name</p>`;
    expect(codePartTextPaths(sample, 'name')).toEqual([]);
  });
  it('reads past a `>` inside an expression, and takes only a written data-so-part as a marker', () => {
    const more = `<h4 onclick={() => a > b} data-so-text={so_text?.('late')} class={so_o?.late}>z</h4>
<p data-copy-data-so-part="other" class={so_o?.kept} data-so-text={so_text?.('kept')}>k</p>`;
    expect(codePartTextProps(more, 'late')).toEqual(['late']);
    expect(codePartTextProps(more, 'kept')).toEqual(['kept']);
    expect(codePartTextProps(more, 'other')).toEqual([]);
  });
  it('ignores list fields and unmarked parts', () => {
    expect(codePartTextProps(src, 'card')).toEqual([]);
    expect(codePartTextProps(src, 'nothing')).toEqual([]);
  });
});
