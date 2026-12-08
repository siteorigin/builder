/**
 * The parts a code component's source shows inside one of its parts (#4934): a Split hero's Actions holds its Primary
 * and Secondary button, which the Inspector offers from it.
 */
import { describe, expect, it } from 'vitest';
import { getTheme } from '@catalogue/index';
import { codePartTags, codePartsInside as readInside } from '@shared/code-text';

/** The parts read inside, by ID. */
const codePartsInside = (source: string, partId: string, parts: readonly string[]) => readInside(source, partId, parts).map((x) => x.part);

const PARTS = ['root', 'content', 'actions', 'action', 'secondaryAction', 'media', 'note'];

describe('the parts a code part holds', () => {
  it('reads a Split hero’s Actions as holding its two buttons, and the buttons as holding nothing', () => {
    const def = getTheme('foundation').components.find((d) => d.name === 'Split hero')!;
    const parts = Object.keys(def.parts);
    expect(readInside(def.source!, 'actions', parts)).toEqual([
      { part: 'action', only: true },
      { part: 'secondaryAction', only: true }
    ]);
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

  it('reads a part shown twice inside once, and a child after the wrapper’s own inner element closes', () => {
    const source = `<div class={so_o?.actions}><div><a class={so_o?.action}>A</a></div><a class={so_o?.action}>B</a><span class={so_o?.note}>N</span></div><img class={so_o?.media}><span class={so_o?.secondaryAction}></span>`;
    expect(codePartsInside(source, 'actions', PARTS)).toEqual(['action', 'note']);
    // A void element holds nothing, even written without a closing slash.
    expect(codePartsInside(source, 'media', PARTS)).toEqual([]);
  });

  it('says which parts are shown only inside, and offers none a tag may be another part’s (#4934)', () => {
    const source = `<a class={so_o?.action}>outside</a>
<div class={so_o?.actions}>
  <a class={so_o?.action}>A</a>
  <a class={so_o?.secondaryAction}>B</a>
  <p class={featured ? so_o?.note : so_o?.media}>Q</p>
</div>`;
    expect(readInside(source, 'actions', PARTS)).toEqual([
      { part: 'action', only: false },
      { part: 'secondaryAction', only: true }
    ]);
    const def = getTheme('foundation').components.find((d) => d.name === 'Testimonials')!;
    const card = readInside(def.source!, 'card', Object.keys(def.parts)).map((x) => x.part);
    expect(card).not.toContain('quote');
    expect(card).not.toContain('featuredQuote');
  });

  it('offers each part a component is passed in its own attribute, and none named beside the wrapper or the root', () => {
    const def = getTheme('foundation').components.find((d) => d.name === 'Product grid')!;
    expect(codePartsInside(def.source!, 'grid', Object.keys(def.parts))).toEqual(expect.arrayContaining(['card', 'cardTitle']));
    const source = `<div class={so_o?.actions}><a class={flag ? so_o?.action : so_o?.actions}>A</a><b class={x ? so_o?.note : so_o?.root}>B</b></div>`;
    expect(codePartsInside(source, 'actions', PARTS)).toEqual([]);
  });

  it('reads on past a regular expression that holds two slashes', () => {
    const source = `<div class={so_o?.actions}>{/^https?:\\/\\//.test(url)}<a class={so_o?.action}>A</a></div>`;
    expect(codePartsInside(source, 'actions', PARTS)).toEqual(['action']);
    const set = `<div class={so_o?.actions}>{/[//]/.test(url)}<a class={so_o?.action}>A</a></div>`;
    expect(codePartsInside(set, 'actions', PARTS)).toEqual(['action']);
    const comment = `<div class={so_o?.actions}>{(ok // the author's note\n && ready)}<a class={so_o?.action}>A</a></div>`;
    expect(codePartsInside(comment, 'actions', PARTS)).toEqual(['action']);
  });

  it('skips an expression between tags that holds a closing tag, an escaped quote or a comment', () => {
    const source = `<div class={so_o?.actions}>{'It\\'s </div>'}{/* ' */ text}<a class={so_o?.action}>A</a></div>`;
    expect(codePartsInside(source, 'actions', PARTS)).toEqual(['action']);
  });

  it('leaves the tags a part is read from as they were', () => {
    const source = `<div class={so_o?.actions}><a data-so-part="action" class={so_o?.secondaryAction}>A</a></div>`;
    expect(codePartTags(source, 'actions')).toEqual(['<div class={so_o?.actions}>']);
    expect(codePartTags(source, 'action')).toEqual(['<a data-so-part="action" class={so_o?.secondaryAction}>']);
    expect(codePartTags(source, 'secondaryAction')).toEqual([]);
  });

  it('reads a part’s tag past an escaped quote, and past text that looks like a closing tag', () => {
    const source = `<div>{'</div'}<SoLink class={so_o?.action} aria-label={'It\\'s'} link={primaryLink}>A</SoLink></div>`;
    expect(codePartTags(source, 'action')).toEqual([`<SoLink class={so_o?.action} aria-label={'It\\'s'} link={primaryLink}>`]);
  });
});
