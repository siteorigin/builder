/**
 * The parts a code component's source shows inside one of its parts (#4934): a Split hero's Actions holds its Primary
 * and Secondary button, which the Inspector offers from it.
 */
import { describe, expect, it } from 'vitest';
import { getTheme } from '@catalogue/index';
import { codePartTags, codePartsInside } from '@shared/code-text';

const PARTS = ['root', 'content', 'actions', 'action', 'secondaryAction', 'media', 'note'];

describe('the parts a code part holds', () => {
  it('reads a Split hero’s Actions as holding its two buttons, and the buttons as holding nothing', () => {
    const def = getTheme('foundation').components.find((d) => d.name === 'Split hero')!;
    const parts = Object.keys(def.parts);
    expect(codePartsInside(def.source!, 'actions', parts)).toEqual(['action', 'secondaryAction']);
    expect(codePartsInside(def.source!, 'action', parts)).toEqual([]);
    expect(codePartsInside(def.source!, 'container', parts)).toEqual(expect.arrayContaining(['heading', 'actions', 'action', 'media']));
  });

  it('closes the part where its own element closes, past the same element opened inside it', () => {
    const source = `<div class={so_o?.content}>
  <div class="inner">
    <div class={so_o?.actions}>{#if a}<a class={so_o?.action}>A</a>{/if}</div>
  </div>
</div>
<div class={so_o?.media}><span class={so_o?.note}>N</span></div>`;
    expect(codePartsInside(source, 'content', PARTS)).toEqual(['actions', 'action']);
    expect(codePartsInside(source, 'actions', PARTS)).toEqual(['action']);
    expect(codePartsInside(source, 'media', PARTS)).toEqual(['note']);
  });

  it('reads components, svelte:element and written markers, and nothing inside a self-closing or void part', () => {
    const source = `<svelte:element this={tag} class={so_o?.content}><SoLink class={so_o?.action} link={l}>x</SoLink></svelte:element>
<SoImage class={so_o?.media} />
<img class={so_o?.note} />
<div data-so-part="actions"><span data-so-part="secondaryAction"></span></div>`;
    expect(codePartsInside(source, 'content', PARTS)).toEqual(['action']);
    expect(codePartsInside(source, 'media', PARTS)).toEqual([]);
    expect(codePartsInside(source, 'note', PARTS)).toEqual([]);
    expect(codePartsInside(source, 'actions', PARTS)).toEqual(['secondaryAction']);
  });

  it('never reads a part out of the script, the styles or a comment', () => {
    const source = `<script>
  const html = '<div class={so_o?.actions}><a class={so_o?.action}></a></div>';
</script>
<div class={so_o?.actions}><!-- <a class={so_o?.secondaryAction}></a> --></div>
<style>.x::before { content: '<a class={so_o?.note}>'; }</style>`;
    expect(codePartsInside(source, 'actions', PARTS)).toEqual([]);
  });

  it('reads past escaped quotes, expressions between tags and a component named like a void element', () => {
    const quoted = `<div class={so_o?.actions}><a class={so_o?.action} aria-label={'It\\'s ready'}>A</a><a class={so_o?.secondaryAction}>B</a></div>`;
    expect(codePartsInside(quoted, 'actions', PARTS)).toEqual(['action', 'secondaryAction']);
    const expressions = `<div class={so_o?.actions}><a class={so_o?.action}>A</a>{count<limit}{'</div>'}<a class={so_o?.secondaryAction}>B</a></div>`;
    expect(codePartsInside(expressions, 'actions', PARTS)).toEqual(['action', 'secondaryAction']);
    const link = `<Link class={so_o?.actions}><span class={so_o?.action}>A</span></Link>`;
    expect(codePartsInside(link, 'actions', PARTS)).toEqual(['action']);
  });

  it('leaves the tags a part is read from as they were', () => {
    const source = `<div class={so_o?.actions}><a data-so-part="action" class={so_o?.secondaryAction}>A</a></div>`;
    expect(codePartTags(source, 'actions')).toEqual(['<div class={so_o?.actions}>']);
    expect(codePartTags(source, 'action')).toEqual(['<a data-so-part="action" class={so_o?.secondaryAction}>']);
    expect(codePartTags(source, 'secondaryAction')).toEqual([]);
  });
});
