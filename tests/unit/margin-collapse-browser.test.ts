/**
 * The preview bridge's reading of which of the selected box's vertical margins collapse into a larger one (#4513), run
 * in Chromium against pages built for each case: a margin that meets a larger sibling's, parent's or child's is
 * marked with the winner, the winner itself is not, and boxes whose margins never collapse (flex and grid items,
 * floats, boxes taken out of the flow) are never marked.
 */
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const browserInstalled = existsSync(chromium.executablePath());
const ENTRY = `import { marginCollapse } from ${JSON.stringify(resolve('src/runtime/bridge/collapse.js'))}; window.marginCollapse = marginCollapse;`;

async function bundle(): Promise<string> {
  const out = (await build({
    configFile: false,
    logLevel: 'silent',
    plugins: [
      {
        name: 'margin-collapse',
        enforce: 'pre',
        resolveId: (id) => (id === '\0entry' ? id : null),
        load: (id) => (id === '\0entry' ? ENTRY : null)
      }
    ],
    build: { write: false, minify: false, rolldownOptions: { input: '\0entry', output: { format: 'iife', codeSplitting: false } } }
  })) as Rolldown.RolldownOutput | Rolldown.RolldownOutput[];
  const chunk = (Array.isArray(out) ? out[0] : out).output.find((o) => o.type === 'chunk');
  if (!chunk || chunk.type !== 'chunk') throw new Error('The margin collapse reading did not bundle');
  return chunk.code;
}

type Winner = { px: number; side: 'top' | 'bottom'; relation: string; ctx?: string; node?: string; items?: string } | null;

describe.skipIf(!browserInstalled)('vertical margins that collapse into a larger one (#4513)', { timeout: 60_000 }, () => {
  let browser: Browser;
  let page: Page;
  let script: string;

  beforeAll(async () => {
    [script, browser] = await Promise.all([bundle(), chromium.launch({ headless: true })]);
    page = await browser.newPage();
  }, 180_000);
  afterAll(async () => {
    await browser?.close();
  }, 60_000);

  /** The reading for `#sel` on a page whose body holds `html`. */
  const read = async (html: string): Promise<{ top: Winner; bottom: Winner } | null> => {
    await page.setContent(`<!doctype html><html><head><style>body{margin:0}</style></head><body>${html}</body></html>`);
    await page.addScriptTag({ content: script });
    return page.evaluate<{ top: Winner; bottom: Winner } | null>(`window.marginCollapse(document.getElementById('sel'))`);
  };

  it('marks a bottom margin that meets the larger top margin of the box below, naming it', async () => {
    const r = await read(`
      <main>
        <h2 id="sel" style="margin:0 0 16px">Title</h2>
        <!-- a Svelte anchor -->
        <p data-so-ctx="page:home" data-so-node="n2" style="margin:24px 0 0">Text</p>
      </main>`);
    expect(r).toEqual({ top: null, bottom: { px: 24, side: 'top', relation: 'next', ctx: 'page:home', node: 'n2', items: '' } });
  });

  it('leaves the larger margin unmarked: it is the one that shows', async () => {
    const r = await read(`
      <main>
        <h2 style="margin:0 0 16px">Title</h2>
        <p id="sel" style="margin:24px 0 0">Text</p>
      </main>`);
    expect(r).toBeNull();
  });

  it('marks a top margin that meets the larger bottom margin of the box above', async () => {
    const r = await read(`<div style="margin-bottom:40px">One</div><div id="sel" style="margin-top:10px">Two</div>`);
    expect(r?.top).toEqual({ px: 40, side: 'bottom', relation: 'previous' });
    expect(r?.bottom).toBeNull();
  });

  it("marks a first child's top margin that meets its parent's larger one", async () => {
    const r = await read(`
      <div style="height:20px"></div>
      <section style="margin-top:48px"><div id="sel" style="margin-top:12px">Inside</div></section>`);
    expect(r?.top).toEqual({ px: 48, side: 'top', relation: 'parent' });
  });

  it("marks a last child's bottom margin that meets its parent's larger one, past display: contents wrappers", async () => {
    const r = await read(`
      <section style="margin-bottom:64px">
        <p>Lead</p>
        <div style="display:contents"><div id="sel" style="margin-bottom:8px">Last</div></div>
      </section>
      <footer>After</footer>`);
    expect(r?.bottom).toEqual({ px: 64, side: 'bottom', relation: 'parent' });
  });

  it("marks a parent's margin that meets its first child's larger one", async () => {
    const r = await read(
      `<div style="height:10px"></div><section id="sel" style="margin-top:10px"><h1 style="margin-top:30px">Hi</h1></section>`
    );
    expect(r?.top).toEqual({ px: 30, side: 'top', relation: 'child' });
  });

  it("follows the margins past the parent: its previous sibling's larger bottom margin wins", async () => {
    const r = await read(`
      <div style="margin-bottom:50px">Above</div>
      <section style="margin-top:20px"><div id="sel" style="margin-top:12px">Inside</div></section>`);
    expect(r?.top).toEqual({ px: 50, side: 'bottom', relation: 'above' });
  });

  it('does not mark a margin kept apart by padding, a border, a new formatting context or a line of text', async () => {
    const parent = (style: string) =>
      read(
        `<div style="height:10px"></div><section style="margin-top:48px;${style}"><div id="sel" style="margin-top:12px">x</div></section>`
      );
    expect(await parent('padding-top:1px')).toBeNull();
    expect(await parent('border-top:1px solid')).toBeNull();
    expect(await parent('overflow:hidden')).toBeNull();
    expect(await parent('display:flow-root')).toBeNull();
    expect(await parent('contain:layout')).toBeNull();
    // Margin trimming takes the child's margin away, though its computed margin still says 12px.
    expect(
      await read(
        `<main style="display:flow-root"><section id="sel" style="margin-top:12px;margin-trim:block-start"><h2 style="margin-top:40px">x</h2></section></main>`
      )
    ).toBeNull();
    // A box replaced by an image of its own lays out none of its children.
    const svg = "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='10' height='10'/%3E";
    expect(
      await read(
        `<main style="display:flow-root;margin-top:-12px"><section id="sel" style="width:100px;height:60px;margin-top:12px;content:url(&quot;${svg}&quot;)"><div style="height:20px;margin-top:40px">Fallback</div></section><div>Below</div></main>`
      )
    ).toBeNull();
    // Nor by any other image, a cross-fade among them.
    expect(
      await read(
        `<main style="display:flow-root;margin-top:-12px"><section id="sel" style="width:100px;height:60px;margin-top:12px;content:-webkit-cross-fade(url(&quot;${svg}&quot;), url(&quot;${svg}&quot;), 50%)"><div style="height:20px;margin-top:40px">Fallback</div></section><div>Below</div></main>`
      )
    ).toBeNull();
    // A carousel's scroll marker group is a box laid out before it that the walk never sees.
    expect(
      await read(
        `<style>#sel::scroll-marker-group{display:block;height:24px;margin:0 0 -36px}#sel>div::scroll-marker{content:'';width:8px;height:8px}</style><main style="display:flow-root"><h2 style="margin:0 0 40px">H</h2><div id="sel" style="overflow:auto;height:60px;margin-top:12px;scroll-marker-group:before"><div style="height:100px">a</div></div></main>`
      )
    ).toBeNull();
    // So are its scroll buttons.
    expect(
      await read(
        `<style>#sel::scroll-button(inline-end){content:'>';display:block;height:24px;padding:0;border:0;margin:-36px 0 0}</style><main style="display:flow-root"><div id="sel" style="overflow-x:auto;white-space:nowrap;height:40px;margin-bottom:12px"><span style="display:inline-block;width:2000px">a</span></div><h2 style="margin:40px 0 0">H</h2></main>`
      )
    ).toBeNull();
    // Even where it cannot scroll at the moment.
    expect(
      await read(
        `<style>#sel::scroll-button(inline-end){content:'>';display:block;height:24px;padding:0;border:0;margin:-36px 0 0}</style><main style="display:flow-root"><div id="sel" style="overflow:clip;height:40px;margin-bottom:12px">a</div><h2 style="margin:40px 0 0">H</h2></main>`
      )
    ).toBeNull();
    // A details element lays out what follows its summary in a box of its own, which the page may style.
    expect(
      await read(
        `<style>details::details-content{overflow:hidden;margin-top:-12px}</style><details open style="display:block"><summary style="display:block;margin:0 0 40px">Q</summary><div id="sel" style="margin:12px 0 0;height:20px">A</div></details>`
      )
    ).toBeNull();
    // Laid out as its children, it still lays the answer out in that box of its own: from the answer, or from before it.
    const contents = `<style>details{display:contents}details::details-content{overflow:hidden;margin-top:-12px}summary{display:block;margin:0 0 40px}</style>`;
    expect(
      await read(
        `${contents}<main style="display:flow-root"><details open><summary>Q</summary><div id="sel" style="height:20px;margin:12px 0 0">A</div></details></main>`
      )
    ).toBeNull();
    expect(
      await read(
        `${contents}<main style="display:flow-root"><div id="sel" style="height:20px;margin:0 0 12px">Before</div><details open><summary style="margin:40px 0 0">Q</summary><div>A</div></details></main>`
      )
    ).toBeNull();
    // A fieldset's legend sits apart from the content beside it, which scrolls on its own.
    expect(
      await read(
        `<fieldset id="f" style="display:block;height:100px;overflow:auto;overflow-anchor:none;border:0;padding:0;margin:0"><legend style="display:block;margin:0 0 40px">L</legend><div id="sel" style="height:20px;margin-top:12px">x</div><div style="height:400px"></div></fieldset><script>document.getElementById('f').scrollTop = 12</script>`
      )
    ).toBeNull();
    // Nor anywhere near margin trimming: a trimmed sibling's empty child, or a trimmed parent's first child.
    expect(
      await read(
        `<main style="display:flow-root"><section style="margin-trim:block-start"><div style="margin:80px 0"></div></section><div id="sel" style="margin-top:12px"><div style="height:20px">Text</div></div></main>`
      )
    ).toBeNull();
    expect(
      await read(
        `<main style="display:flow-root"><section style="margin-top:40px;margin-trim:block-start"><h2 id="sel" style="margin-top:12px">x</h2></section></main>`
      )
    ).toBeNull();
    expect(await read(`<section style="margin-top:48px">Text first<div id="sel" style="margin-top:12px">x</div></section>`)).toBeNull();
    // A clearfix's generated box at the start of its parent.
    expect(
      await read(
        `<style>.cf::before{content:'';display:table}</style><div style="height:10px"></div><section class="cf" style="margin-top:48px"><div id="sel" style="margin-top:12px">x</div></section>`
      )
    ).toBeNull();
    expect(
      await read(`<section style="margin-bottom:48px;height:200px"><div id="sel" style="margin-bottom:12px">x</div></section><p>After</p>`)
    ).toBeNull();
    expect(
      await read(
        `<section style="margin-bottom:48px;min-height:200px"><div id="sel" style="margin-bottom:12px">x</div></section><p>After</p>`
      )
    ).toBeNull();
    // An aspect ratio gives the section a height of its own, keeping its bottom margin from its child's.
    expect(
      await read(
        `<main style="display:flow-root"><section id="sel" style="width:200px;aspect-ratio:2;margin-bottom:12px"><div style="height:100px;margin-bottom:40px">x</div></section></main><footer>F</footer>`
      )
    ).toBeNull();
  });

  it('never marks flex or grid items, floats, or boxes taken out of the flow', async () => {
    for (const container of ['display:flex;flex-direction:column', 'display:grid']) {
      expect(
        await read(`<div style="${container}"><div style="margin-bottom:40px">A</div><div id="sel" style="margin-top:10px">B</div></div>`)
      ).toBeNull();
    }
    expect(await read(`<div style="margin-bottom:40px">A</div><div id="sel" style="float:left;margin-top:10px">B</div>`)).toBeNull();
    expect(await read(`<div style="margin-bottom:40px">A</div><div id="sel" style="position:absolute;margin-top:10px">B</div>`)).toBeNull();
    expect(
      await read(`<div style="margin-bottom:40px">A</div><span id="sel" style="display:inline-block;margin-top:10px">B</span>`)
    ).toBeNull();
    // Inside a flex item, its children's margins still meet each other, but not the item's.
    expect(
      await read(`<div style="display:flex"><div style="margin-top:40px"><div id="sel" style="margin-top:10px">B</div></div></div>`)
    ).toBeNull();
  });

  it('reads sections inside a page whose body lays out a flex column, as a page with a footer does', async () => {
    const page = (sel: string) => `
      <style>body{display:flex;flex-direction:column;min-height:100vh}main{flex:1}</style>
      <div style="display:contents"><main>
        <section ${sel === 'first' ? 'id="sel"' : ''} style="margin-top:20px;margin-bottom:12px">One</section>
        <section ${sel === 'second' ? 'id="sel"' : ''} style="margin-top:32px">Two</section>
      </main></div>
      <footer>Footer</footer>`;
    expect((await read(page('first')))?.bottom).toMatchObject({ px: 32, side: 'top', relation: 'next' });
    // The first section's top margin meets main's, but main is a flex item: nothing larger there.
    expect((await read(page('first')))?.top ?? null).toBeNull();
    expect(await read(page('second'))).toBeNull();
  });

  it('does not mark equal margins, nor a zero or negative one', async () => {
    expect(await read(`<div style="margin-bottom:20px">A</div><div id="sel" style="margin-top:20px">B</div>`)).toBeNull();
    expect(await read(`<div style="margin-bottom:20px">A</div><div id="sel" style="margin-top:0">B</div>`)).toBeNull();
    expect(await read(`<div style="margin-bottom:20px">A</div><div id="sel" style="margin-top:-10px">B</div>`)).toBeNull();
  });

  it('walks through an empty box between siblings: its margins collapse with both', async () => {
    const r = await read(
      `<div id="sel" style="margin-bottom:10px">A</div><div style="margin:36px 0"></div><div style="margin-top:20px">C</div>`
    );
    expect(r?.bottom).toMatchObject({ px: 36, relation: 'next' });
    // Past it, the box below wins over an empty one's smaller margins.
    const past = await read(
      `<div id="sel" style="margin-bottom:10px">A</div><div style="margin:4px 0"></div><div style="margin-top:20px">C</div>`
    );
    expect(past?.bottom).toMatchObject({ px: 20, side: 'top', relation: 'below' });
  });

  it('names the repeated item a winner is shown for, a small margin, and a group a negative margin pulls in', async () => {
    const named = await read(
      `<div id="sel" style="margin-bottom:2px">A</div><p data-so-ctx="page:home" data-so-node="n2" data-so-items="i1" style="margin-top:24px">B</p>`
    );
    expect(named?.bottom).toEqual({ px: 24, side: 'top', relation: 'next', ctx: 'page:home', node: 'n2', items: 'i1' });
    // 40 above, 10 here and -15 on its first child collapse into 25: still the 40px margin that wins.
    const pulled = await read(
      `<div style="margin-bottom:40px">A</div><div id="sel" style="margin-top:10px"><p style="margin-top:-15px">B</p></div>`
    );
    expect(pulled?.top).toEqual({ px: 40, side: 'bottom', relation: 'previous' });
  });

  it('names the larger of two near margins, and a child past an empty first child as one further in', async () => {
    const near = await read(
      `<div id="sel" style="margin-bottom:12px">A</div><div style="margin-top:40px"></div><div style="margin-top:40.4px">C</div>`
    );
    expect(near?.bottom).toMatchObject({ px: 40.4, relation: 'below' });
    const inner = await read(
      `<div style="height:20px"></div><section id="sel" style="margin-top:12px"><div></div><div style="margin-top:40px">x</div></section>`
    );
    expect(inner?.top).toEqual({ px: 40, side: 'top', relation: 'descendant' });
  });

  it('marks nothing where something between the margins moves with them (#4513 review)', async () => {
    // A float between two blocks is placed where the first one's margin ends.
    expect(
      await read(`<main style="display:flow-root;position:relative">
        <div id="sel" style="height:20px;margin-bottom:12px">A</div>
        <div style="float:left;width:8px;height:8px"></div>
        <div style="height:20px;margin-top:40px">B</div></main>`)
    ).toBeNull();
    // So is a box positioned from its place in the flow.
    expect(
      await read(`<main style="display:flow-root;position:relative">
        <div id="sel" style="height:20px;margin-bottom:12px">A</div>
        <div style="position:absolute;left:0;width:8px;height:8px"></div>
        <div style="height:20px;margin-top:40px">B</div></main>`)
    ).toBeNull();
    // An empty last child cleared past a float keeps its margins from its parent's.
    expect(
      await read(`<main style="display:flow-root">
        <section id="sel" style="margin-bottom:12px">
          <div style="height:20px">A</div>
          <div style="float:left;width:8px;height:100px"></div>
          <div style="clear:both;margin:-28px 0 40px"></div>
        </section>
        <div style="height:20px">B</div></main>`)
    ).toBeNull();
    // A no-break space, kept line breaks, or a list item's marker makes a line between them.
    expect(
      await read(
        `<main style="display:flow-root;font:16px/0 sans-serif"><div style="height:20px;margin-bottom:40px">A</div>&nbsp;<div id="sel" style="height:20px;margin-top:12px">B</div></main>`
      )
    ).toBeNull();
    expect(
      await read(
        `<main style="display:flow-root;font:16px/0 sans-serif;white-space:pre-line"><div style="height:20px;margin-bottom:40px">A</div>

<div id="sel" style="height:20px;margin-top:12px">B</div></main>`
      )
    ).toBeNull();
    expect(
      await read(
        `<div style="height:20px"></div><ul style="padding:0;margin:0"><li style="list-style-position:inside;margin-top:48px"><div id="sel" style="margin-top:12px">x</div></li></ul>`
      )
    ).toBeNull();
  });

  it('marks nothing where the page lays boxes out on other terms than their display says', async () => {
    // A fieldset keeps its children's margins to itself.
    expect(
      await read(
        `<div style="height:20px"></div><fieldset style="padding:0;border:0;margin:48px 0 0"><div id="sel" style="margin-top:12px;height:20px"><div style="margin-top:-12px;height:10px"></div></div></fieldset>`
      )
    ).toBeNull();
    // Boxes slotted into a shadow tree's flex column are its items, wherever they sit in the page's tree.
    expect(
      await read(`<div id="host">
        <div style="height:20px;margin-bottom:40px">A</div>
        <div id="sel" style="height:20px;margin-top:12px">B</div></div>
        <script>document.getElementById('host').attachShadow({ mode: 'open' }).innerHTML = '<div style="display:flex;flex-direction:column"><slot></slot></div>';</script>`)
    ).toBeNull();
    // A box squashed to nothing by a transform still takes its room in the flow.
    expect(
      await read(`<main style="display:flow-root">
        <div id="sel" style="height:20px;margin-bottom:12px">A</div>
        <div style="height:20px;margin:4px 0 40px;transform:scaleY(0)"></div>
        <div style="height:20px">C</div></main>`)
    ).toBeNull();
    // A column break can fall between them.
    expect(
      await read(`<main style="column-count:2;column-fill:auto;height:100px">
        <div style="height:20px;margin-bottom:40px">A</div>
        <div id="sel" style="height:20px;break-before:column;margin-top:12px">B</div></main>`)
    ).toBeNull();
  });

  it('marks nothing on a box drawn away from where the flow puts it, whose edges cannot be measured', async () => {
    const offset = (style: string) => read(`<div style="margin-bottom:40px">A</div><div id="sel" style="margin-top:10px;${style}">B</div>`);
    expect((await offset(''))?.top).toMatchObject({ px: 40 });
    expect(await offset('position:relative;top:-12px')).toBeNull();
    expect(await offset('transform:translateY(5px)')).toBeNull();
    expect((await offset('position:relative'))?.top).toMatchObject({ px: 40 });
  });

  it('says nothing rather than name a winner from part of the margins that meet (#4513 review)', async () => {
    // A box positioned from its place in the flow, or a cleared box, further along: the 80px margin above may win.
    expect(
      await read(`<div style="height:20px;margin-bottom:80px">A</div><div style="position:absolute;left:0;width:4px;height:4px"></div>
        <section style="margin-top:40px"><div id="sel" style="height:20px;margin-top:12px">x</div></section>`)
    ).toBeNull();
    expect(
      await read(`<div style="height:20px;margin-bottom:80px;clear:both">A</div>
        <section style="margin-top:40px"><div id="sel" style="height:20px;margin-top:12px">x</div></section>`)
    ).toBeNull();
  });

  it('says nothing past a positioned box placed across from where the flow puts it', async () => {
    // Explicit top, but left and right auto: a float beside its line can move it sideways as the margins move.
    expect(
      await read(`<main style="display:flow-root;position:relative">
        <div id="sel" style="height:20px;margin-bottom:12px"><i style="float:left;width:24px;height:28px"></i></div>
        <span style="position:absolute;top:0">Badge</span>
        <div style="height:20px;margin-top:40px">B</div></main>`)
    ).toBeNull();
  });

  it('reads past a box placed by insets of its own, as a page’s skip link is, to the margin that wins', async () => {
    const r = await read(`<div style="height:20px;margin-bottom:80px">A</div>
      <div style="display:contents"><a href="#main" style="position:absolute;top:-100px;left:0">Skip</a></div>
      <section style="margin-top:40px"><div id="sel" style="height:20px;margin-top:12px">x</div></section>`);
    expect(r?.top).toEqual({ px: 80, side: 'bottom', relation: 'above' });
  });

  it('says nothing past an empty box that draws something, which moves with the margins before it', async () => {
    const between = (inside: string, style = '') =>
      read(`<main style="display:flow-root">
        <div id="sel" style="height:20px;margin-bottom:12px">A</div>
        <div style="${style}">${inside}</div>
        <div style="height:20px;margin-top:40px">B</div></main>`);
    // An empty wrapper holding a badge placed inside it.
    expect(await between('<i style="position:absolute;top:0;left:0;width:8px;height:8px"></i>', 'position:relative')).toBeNull();
    // An empty divider drawn by its outline or shadow.
    expect(await between('', 'outline:2px solid red')).toBeNull();
    expect(await between('', 'box-shadow:0 0 0 2px red')).toBeNull();
    // An empty custom element, which may draw from a closed shadow tree.
    expect(
      await read(`<main style="display:flow-root">
        <div id="sel" style="height:20px;margin-bottom:12px">A</div>
        <x-badge style="display:block;position:relative"></x-badge>
        <div style="height:20px;margin-top:40px">B</div></main>`)
    ).toBeNull();
    // An empty box that draws nothing passes the walk on.
    expect((await between(''))?.bottom).toMatchObject({ px: 40, relation: 'below' });
  });

  it('reads past text or a counter set as an element’s own content, which does not replace it', async () => {
    for (const content of [`'note'`, 'counter(step)', `'Use url() for images'`]) {
      const r = await read(
        `<main style="display:flow-root"><div style="height:20px"></div><section style="margin-top:40px"><div id="sel" style="margin-top:12px;content:${content}"><h2 style="margin-top:80px">x</h2></div></section></main>`
      );
      expect(r?.top).toEqual({ px: 80, side: 'top', relation: 'child' });
    }
  });

  it('reads into a list item that draws no marker, and past a cleared parent’s padding to its own children', async () => {
    const list = await read(`<div style="height:20px"></div><section style="margin-top:40px">
      <ul id="sel" style="margin:12px 0 0;padding:0"><li style="list-style:none"><p style="margin-top:80px">x</p></li></ul></section>`);
    expect(list?.top).toEqual({ px: 80, side: 'top', relation: 'descendant' });
    // Nor one whose ::marker is taken away, whatever its list style.
    const unmarked = await read(`<style>#none::marker{content:none}</style><div style="height:20px"></div><section style="margin-top:40px">
      <ul id="sel" style="margin:12px 0 0;padding:0"><li id="none" style="list-style:disc inside"><p style="margin-top:80px">x</p></li></ul></section>`);
    expect(unmarked?.top).toEqual({ px: 80, side: 'top', relation: 'descendant' });
    const cleared = await read(
      `<section style="clear:both;padding-top:1px"><div id="sel" style="margin-top:12px"><h2 style="margin-top:40px">x</h2></div></section>`
    );
    expect(cleared?.top).toEqual({ px: 40, side: 'top', relation: 'child' });
  });

  it('says nothing where a zoom, an anchor, a ::marker or a closed shadow tree changes what the boxes do', async () => {
    // A zoom of their own scales margins the walk compares unscaled: the selected 20px margin is the larger one here.
    expect(
      await read(
        `<main style="display:flow-root"><div style="zoom:.5;height:20px;margin-bottom:40px">A</div><div id="sel" style="zoom:2;height:20px;margin-top:20px">B</div></main>`
      )
    ).toBeNull();
    // An empty box something else is placed by moves with the margins.
    expect(
      await read(`<main style="display:flow-root;position:relative">
        <div id="sel" style="height:20px;margin-bottom:12px">A</div><div style="anchor-name:--pin"></div>
        <div style="height:20px;margin-top:40px">B</div>
        <div style="position:absolute;top:anchor(--pin top);left:0;width:4px;height:4px"></div></main>`)
    ).toBeNull();
    // A wrapper laid out as its children, zoomed, scales the margins inside it.
    expect(
      await read(
        `<main style="display:flow-root"><div style="height:20px"></div><div id="sel" style="margin-top:20px"><div><div style="display:contents;zoom:.25"><p style="margin-top:40px">x</p></div></div></div></main>`
      )
    ).toBeNull();
    // A list item's own ::marker makes a line, with no list style.
    expect(
      await read(`<style>li::marker{content:"x"}</style><div style="height:20px"></div>
        <ul style="margin:0;padding:0"><li style="list-style:none inside;font:16px/20px sans-serif;margin-top:48px">
          <div id="sel" style="height:20px;margin-top:12px"><div style="height:10px;margin-top:-32px"></div></div></li></ul>`)
    ).toBeNull();
    // Boxes slotted into a closed shadow tree's scaled flex column, measured as if they collapsed.
    expect(
      await read(`<div id="host">
        <div style="height:20px;margin-bottom:39px">A</div>
        <div id="sel" style="height:20px;margin-top:13px">B</div></div>
        <script>document.getElementById('host').attachShadow({ mode: 'closed' }).innerHTML = '<div style="display:flex;flex-direction:column;transform:scaleY(.75);transform-origin:0 0"><slot style="display:contents"></slot></div>';</script>`)
    ).toBeNull();
  });

  it('says nothing past its budget rather than name a nearer winner', async () => {
    const comments = '<!-- x -->'.repeat(201);
    expect(
      await read(
        `<div style="height:20px"></div><article style="margin-top:80px"><section style="margin-top:40px"><div id="sel" style="margin-top:12px">x</div></section>${comments}</article>`
      )
    ).toBeNull();
  });

  it('reads a form among the boxes whose controls shadow its methods', async () => {
    const r = await read(
      `<form style="margin-bottom:40px" data-so-ctx="page:home" data-so-node="f"><input name="contains"><input name="hasAttribute"><input name="getAttribute"><input name="namespaceURI"><input name="localName"></form><div id="sel" style="margin-top:12px">B</div>`
    );
    expect(r?.top).toEqual({ px: 40, side: 'bottom', relation: 'previous', ctx: 'page:home', node: 'f', items: '' });
  });

  it('does not mark a margin the page lays out apart, whatever the rules say: a box cleared past a float', async () => {
    const r = await read(
      `<div style="float:left;height:100px;width:10px"></div><div style="margin-bottom:40px">A</div><div id="sel" style="clear:left;margin-top:10px">B</div>`
    );
    expect(r?.top ?? null).toBeNull();
  });
});
