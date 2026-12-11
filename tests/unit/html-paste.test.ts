/**
 * A raw HTML snippet pasted onto the canvas or through Insert's Paste HTML (#5512): its semantic elements become
 * editable Builder elements, its nesting and inline styles kept, in one change that one Undo takes back. Scripts,
 * frames, objects, embeds and event handlers never reach the project, and what was removed is said.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ElementNode, GraphNode, ImageNode, LinkNode, OwnerRef, ProjectState, RichText, TextNode } from '@shared/types';
import { richTextToPlain } from '@shared/richtext';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { blocksSaving, introducedDiagnostics, validateState } from '@pipeline/validate';
import { generateProject } from '@generator/index';
import type { InsertAt } from '@shared/insert-at';
import { HTML_TOO_LARGE, htmlImagesText, htmlSkippedText, libraryImages, looksLikeHtml, readHtmlSnippet } from '@engine/html-paste';
import { webflowOps, WEBFLOW_LIMITS } from '@engine/webflow-paste';
import { makeInstance } from '@engine/install';
import { FOUNDATION_AUTHOR } from './fixtures/packs';
import { ProjectSession } from '../../src/main/project/session';

const dirs: string[] = [];
afterEach(() => dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })));

function homePage(): { state: ProjectState; owner: OwnerRef; at: InsertAt } {
  const state = createStarterState('blank', 'Paste', false);
  const owner: OwnerRef = { kind: 'page', id: state.site.homePageId };
  return { state, owner, at: { owner, parentId: null } };
}

/** `id`'s subtree as a readable outline: tag and text, buttons by their label, with children indented. */
function outline(nodes: Record<string, GraphNode>, id: string): unknown {
  const n = nodes[id];
  if (n.kind === 'text') return `${n.rich ? 'rich' : n.tag}: ${typeof n.text === 'string' ? n.text : richTextToPlain(n.text as RichText)}`;
  if (n.kind === 'element') return { [n.tag as string]: n.children.map((c) => outline(nodes, c)) };
  if (n.kind === 'link') return `button: ${n.label as string}`;
  if (n.kind === 'image') return `img: ${(n.image as { alt: string }).alt}`;
  return n.kind;
}

/** `html`'s blocks, read. */
function readOk(html: string) {
  const r = readHtmlSnippet(html);
  if (!r.ok) throw new Error(r.error);
  return r.blocks;
}

/** Paste `html` on the starter's home page: the state after, and the id of what it added. */
function paste(html: string) {
  const { state, owner, at } = homePage();
  const r = readHtmlSnippet(html);
  if (!r.ok) throw new Error(r.error);
  const ops = webflowOps(state, at, r.blocks, 'n_htmlroot');
  const out = applyOperations(state, ops);
  expect(introducedDiagnostics(validateState(state), validateState(out.state)).filter(blocksSaving)).toEqual([]);
  return { r, ops, state: out.state, tree: out.state.pages[owner.id] };
}

const SNIPPET = `
<section class="hero">
  <header><nav><ul><li><a href="/">Home</a></li><li><a href="https://example.com/about">About</a></li></ul></nav></header>
  <div>
    <h1>Gardens that grow</h1>
    <h3>All year round</h3>
    <p>We design, plant and <strong>care</strong> for city gardens.</p>
    <ol><li>Free first visit</li><li>Seasonal plans</li></ol>
    <blockquote><p>They changed our yard.</p></blockquote>
    <figure><img src="https://example.com/a.jpg" alt="A garden"><figcaption>Our work</figcaption></figure>
    <hr>
    <a class="btn btn-primary" href="https://example.com/start">Get started</a>
    <button type="button">Call us</button>
  </div>
  <footer><p>Small print</p></footer>
</section>`;

describe('reading an HTML snippet', () => {
  it('recognises markup by how it starts, and leaves ordinary text and Webflow copies alone', () => {
    expect(looksLikeHtml('<section><h1>Hi</h1></section>')).toBe(true);
    expect(looksLikeHtml('  \n<!-- hero -->\n<div class="x">Hi</div>')).toBe(true);
    expect(looksLikeHtml('<!DOCTYPE html><html><body><p>Hi</p></body></html>')).toBe(true);
    expect(looksLikeHtml('Gardens <b>that</b> grow')).toBe(false);
    expect(looksLikeHtml('<3 our customers')).toBe(false);
    expect(looksLikeHtml('<custom-thing></custom-thing>')).toBe(false);
    expect(looksLikeHtml('<div is a generic container')).toBe(false);
    expect(looksLikeHtml('<div> is a generic container')).toBe(false);
    expect(looksLikeHtml('<hr>')).toBe(true);
    expect(looksLikeHtml('<a href="/x">Home</a>')).toBe(true);
    expect(looksLikeHtml('{"type":"@webflow/XscpData","payload":{}}')).toBe(false);
  });

  it('turns the semantic elements into Builder elements, as one container, keeping sections, lists and levels', () => {
    const { tree } = paste(SNIPPET);
    expect(outline(tree.nodes, 'n_htmlroot')).toEqual({
      section: [
        { header: [{ nav: [{ ul: [{ li: ['button: Home'] }, { li: ['button: About'] }] }] }] },
        {
          div: [
            'h1: Gardens that grow',
            'h3: All year round',
            'p: We design, plant and care for city gardens.',
            { ol: [{ li: ['p: Free first visit'] }, { li: ['p: Seasonal plans'] }] },
            { blockquote: ['p: They changed our yard.'] },
            { figure: ['img: A garden', 'figcaption: Our work'] },
            'divider',
            'button: Get started',
            'button: Call us'
          ]
        },
        { footer: ['p: Small print'] }
      ]
    });
  });

  it('sends a link to where its address goes, a page of the site by its own, and a button nowhere', () => {
    const { tree, state } = paste(SNIPPET);
    const buttons = Object.values(tree.nodes).filter((n): n is LinkNode => n.kind === 'link');
    const by = (label: string) => buttons.find((b) => b.label === label)!;
    expect(by('Home').link).toEqual({ type: 'page', target: state.site.homePageId });
    expect(by('About').link).toEqual({ type: 'url', target: 'https://example.com/about' });
    expect(by('Call us').link).toEqual({ type: 'none', target: '' });
    // A menu's links look like links; a button, or a link marked as one, like a button.
    expect(by('Home').appearance).toBe('link');
    expect(by('About').appearance).toBe('link');
    expect(by('Get started').appearance).toBe('primary');
    expect(by('Call us').appearance).toBe('primary');
  });

  it('keeps every heading level, a decorative image as decorative, and a project picture by its own address', () => {
    const { state, owner, at } = homePage();
    const assetId = 'as_logo1234';
    state.assets.assets[assetId] = {
      id: assetId,
      name: 'Logo',
      file: 'static/assets/logo-a1b2c3d4.png',
      mime: 'image/png',
      bytes: 10,
      width: 10,
      height: 10,
      hash: 'h',
      kind: 'image',
      createdAt: 'now'
    } as unknown as ProjectState['assets']['assets'][string];
    const r = readHtmlSnippet(
      '<div><h4>Four</h4><h5>Five</h5><h6>Six</h6><img src="https://x.example/a.png" alt=""><img src="/assets/logo-a1b2c3d4.png?v=2" alt="Logo"></div>'
    );
    if (!r.ok) throw new Error(r.error);
    const own = libraryImages(r.blocks, state);
    expect(own.empty).toBe(1);
    const out = applyOperations(state, webflowOps(state, at, own.blocks, 'n_htmlroot'));
    const tree = out.state.pages[owner.id];
    expect(outline(tree.nodes, 'n_htmlroot')).toEqual({ div: ['h4: Four', 'h5: Five', 'h6: Six', 'img: ', 'img: Logo'] });
    const imgs = Object.values(tree.nodes).filter((n): n is ImageNode => n.kind === 'image');
    expect(imgs.map((i) => i.image)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ assetId: null, decorative: true }),
        expect.objectContaining({ assetId, alt: 'Logo' })
      ])
    );
  });

  it('keeps the words of a link it can’t take, and pastes the rest, rather than refusing the paste', () => {
    const { tree } = paste(`<div>
      <p>Keep me</p>
      <a href="document:missing">Download</a>
      <a href="entry:missing">Read</a>
      <p>Read <a href="entry:missing">more</a> or <a href="/">go home</a>.</p>
      <p>Type [guide](/missing/) or <a href="/">home</a>.</p>
    </div>`);
    expect(outline(tree.nodes, 'n_htmlroot')).toEqual({
      div: ['p: Keep me', 'button: Download', 'button: Read', 'rich: Read more or go home.', 'rich: Type [guide](/missing/) or home.']
    });
    const buttons = Object.values(tree.nodes).filter((n): n is LinkNode => n.kind === 'link');
    expect(buttons.map((b) => b.link)).toEqual([
      { type: 'none', target: '' },
      { type: 'none', target: '' }
    ]);
  });

  it('drops a footer’s tag only in a component slot that renders inside a header', () => {
    for (const [tag, kept] of [
      ['header', false],
      ['div', true]
    ] as const) {
      const { state, owner } = homePage();
      const def = {
        ...FOUNDATION_AUTHOR.managed({
          componentId: `test.around-${tag}`,
          name: 'Around',
          category: 'content',
          tags: [],
          icon: 'sparkles',
          description: '',
          properties: {},
          parts: {},
          slots: { body: { label: 'Body' } },
          build: (b) => b.el('root', tag, {}, [b.slot('body-slot', 'body')])
        }),
        owner: 'project' as const
      };
      state.components[def.id] = def;
      const placed = makeInstance(def, {});
      state.pages[owner.id].nodes[placed.id] = placed;
      state.pages[owner.id].rootIds.push(placed.id);
      const at: InsertAt = { owner, parentId: placed.id, slot: 'body' };
      const out = applyOperations(state, webflowOps(state, at, readOk('<footer><p>Small print</p></footer>'), 'n_slot'));
      expect(introducedDiagnostics(validateState(state), validateState(out.state)).filter(blocksSaving), tag).toEqual([]);
      expect(outline(out.state.pages[owner.id].nodes, 'n_slot'), tag).toEqual({ [kept ? 'footer' : 'div']: ['p: Small print'] });
    }
  });

  it('drops a header’s or footer’s tag where it would sit inside another one', () => {
    const { state, owner } = homePage();
    const made = applyOperations(state, webflowOps(state, { owner, parentId: null }, readOk('<header><p>Top</p></header>'), 'n_top'));
    const at: InsertAt = { owner, parentId: 'n_top' };
    const ops = webflowOps(made.state, at, readOk('<header><nav><a href="/">Home</a></nav><footer><p>x</p></footer></header>'), 'n_in');
    const out = applyOperations(made.state, ops);
    expect(introducedDiagnostics(validateState(made.state), validateState(out.state)).filter(blocksSaving)).toEqual([]);
    expect(outline(out.state.pages[owner.id].nodes, 'n_in')).toEqual({ div: [{ nav: ['button: Home'] }, { div: ['p: x'] }] });
  });

  it('brings an image in empty with its description, and says its picture is the author’s to pick', () => {
    const { r, tree } = paste(SNIPPET);
    const img = Object.values(tree.nodes).find((n): n is ImageNode => n.kind === 'image')!;
    expect(img.image).toMatchObject({ assetId: null, alt: 'A garden' });
    if (!r.ok) throw new Error();
    expect(r.images).toBe(1);
    expect(htmlImagesText(r.images)).toMatch(/came in empty/);
  });

  it('keeps nesting and a flex row’s line, and the inline styles Builder has controls for', () => {
    const { tree } = paste(
      `<div style="padding: 24px; background-color: #112233; onclick: x">
        <div style="display: flex; gap: 16px; align-items: center">
          <div><h2 style="color: #ff0000; font-size: 40px">One</h2></div>
          <div><p style="text-align: center; float: left">Two</p></div>
        </div>
      </div>`
    );
    expect(outline(tree.nodes, 'n_htmlroot')).toEqual({ div: [{ div: [{ div: ['h2: One'] }, { div: ['p: Two'] }] }] });
    const root = tree.nodes.n_htmlroot as ElementNode;
    expect(root.styles?.base).toMatchObject({ background: '#112233', paddingBlockStart: '24px', paddingInlineEnd: '24px' });
    const row = tree.nodes[root.children[0]] as ElementNode;
    expect(row.styles?.base).toMatchObject({ layout: 'row', gap: '16px', align: 'center' });
    const h2 = Object.values(tree.nodes).find((n): n is TextNode => n.kind === 'text' && n.tag === 'h2')!;
    expect(h2.styles?.base).toMatchObject({ color: '#ff0000', fontSize: '40px' });
    const p = Object.values(tree.nodes).find((n): n is TextNode => n.kind === 'text' && n.text === 'Two')!;
    expect(p.styles?.base).toMatchObject({ textAlign: 'center' });
    expect(p.styles?.base).not.toHaveProperty('float');
  });

  it('strips scripts, frames, objects, embeds and event handlers before anything is inserted, and says what it removed', () => {
    const html = `<div onclick="steal()" onmouseover="x()">
      <script>alert(1)</script>
      <h2 onload="bad()">Safe <script>document.cookie</script>heading</h2>
      <iframe src="https://evil.example/"></iframe>
      <object data="x.swf"><p>fallback</p></object>
      <embed src="x.swf">
      <p>Kept <a href="javascript:alert(1)" onclick="y()">words</a></p>
      <a href="javascript:alert(1)">Click</a>
    </div>`;
    const r = readHtmlSnippet(html);
    if (!r.ok) throw new Error(r.error);
    expect(r.skipped).toEqual({ script: 2, handler: 4, frame: 1, embed: 2 });
    expect(htmlSkippedText(r.skipped)).toBe('Removed 2 scripts, 4 event handlers, 1 frame and 2 embeds.');
    const { tree, state } = paste(html);
    // A link that goes nowhere the project can take keeps its words.
    expect(outline(tree.nodes, 'n_htmlroot')).toEqual({ div: ['h2: Safe heading', 'p: Kept words', 'button: Click'] });
    const json = JSON.stringify(state.pages);
    for (const bad of ['alert', 'steal', 'cookie', 'evil.example', 'x.swf', 'onclick', 'javascript', 'fallback'])
      expect(json).not.toContain(bad);
    const click = Object.values(tree.nodes).find((n): n is LinkNode => n.kind === 'link')!;
    expect(click.link).toEqual({ type: 'none', target: '' });
    // The exported page carries none of it either.
    const exported = (st: ProjectState) =>
      [...generateProject(st, { instrument: false }).values()]
        .map((f) => (typeof f === 'string' ? f : Buffer.from(f).toString('utf8')))
        .join('\n');
    const all = exported(state);
    const before = exported(homePage().state);
    expect(all).toContain('Safe heading');
    // Nothing of the snippet's active markup: the site's own code says these words as often as it did before.
    const times = (text: string, word: string) => text.split(word).length;
    for (const bad of ['alert(', 'steal', 'evil.example', 'onclick', 'x.swf', 'javascript:'])
      expect(times(all, bad)).toBe(times(before, bad));
  });

  it('never lets a script’s text out of an element it drops, whatever end tag the script spells out', () => {
    for (const raw of ['script', 'style', 'textarea']) {
      const r = readHtmlSnippet(`<object><${raw}>const s = "</object><p>Leaked</p>";</${raw}></object><p>Keep</p>`);
      if (!r.ok) throw new Error(r.error);
      expect(JSON.stringify(r.blocks), raw).not.toContain('Leaked');
      expect(r.blocks, raw).toEqual([{ kind: 'paragraph', text: 'Keep' }]);
    }
  });

  it('keeps what follows an SVG whose title closes itself, and reads markup that leaves its end tags out', () => {
    expect(readHtmlSnippet('<div><svg><title/><path d="M0"/></svg><p>After</p></div>')).toMatchObject({
      ok: true,
      blocks: [{ kind: 'container', children: [{ kind: 'paragraph', text: 'After' }] }]
    });
    // Words about tags aren't markup: without an end tag, ⌘V leaves it to Insert's Paste HTML.
    expect(looksLikeHtml('<p> is for paragraphs and <div> is a generic container.')).toBe(false);
    expect(looksLikeHtml('<p> is for paragraphs and </span> closes a span.')).toBe(false);
    expect(looksLikeHtml('<p title="</p>"> is for paragraphs')).toBe(false);
    expect(looksLikeHtml('<p title="<br>"> is for paragraphs')).toBe(false);
    expect(looksLikeHtml('<p> is for paragraphs. </div> closes a div and <div> opens one.')).toBe(false);
    expect(looksLikeHtml('<p> ends a line with <br')).toBe(false);
    expect(looksLikeHtml('<details><summary>Details</summary><p>More</details>')).toBe(true);
    expect(looksLikeHtml('<code title="Use <p>"> is the opening tag, and </code> closes it.')).toBe(false);
    expect(looksLikeHtml('<p> is for paragraphs. Write </p when the paragraph ends >.')).toBe(false);
    expect(looksLikeHtml('<p> is for paragraphs. The invalid end tag </span title="<br>"> has an attribute.')).toBe(false);
    expect(looksLikeHtml('<code><span title="<p>">Example</span></code>')).toBe(false);
    expect(looksLikeHtml('<p>One</p/>')).toBe(false);
    expect(looksLikeHtml('<div><p>Paragraph</p>')).toBe(true);
    expect(looksLikeHtml('<div>First</div> then continue')).toBe(true);
    expect(looksLikeHtml('<p>One<br>Two')).toBe(true);
    expect(looksLikeHtml('<p>One<p>Two')).toBe(false);
    expect(looksLikeHtml('<p>One<p>Two', true)).toBe(true);
    expect(readHtmlSnippet('<p>One<p>Two')).toMatchObject({ ok: true, blocks: [{ text: 'One' }, { text: 'Two' }] });
  });

  it('refuses links whose addresses would be written past what a paste carries, and reads a long style quickly', () => {
    const href = `https://example.com/${'p'.repeat(2000)}`;
    expect(readHtmlSnippet(`<p><a href="${href}">${'<b>x</b>y'.repeat(200)}</a></p>`)).toEqual({ ok: false, error: HTML_TOO_LARGE });
    // An address longer than a link keeps is dropped, its words kept.
    const long = readHtmlSnippet(`<p>See <a href="https://example.com/${'p'.repeat(3000)}">this</a></p>`);
    expect(long).toMatchObject({ ok: true, blocks: [{ kind: 'paragraph', text: 'See this' }] });
    expect(long.ok && long.blocks[0].kind === 'paragraph' && long.blocks[0].rich).toBeFalsy();
    const started = Date.now();
    expect(readHtmlSnippet(`<div style="${'background:x '.repeat(60_000)}"><p>A</p></div>`).ok).toBe(true);
    expect(Date.now() - started).toBeLessThan(2000);
  });

  it('refuses a snippet with nothing to add, saying what it removed, and one too large or deep to paste', () => {
    expect(readHtmlSnippet('<script>alert(1)</script><iframe src="x"></iframe>')).toEqual({
      ok: false,
      error: 'Nothing in the copied HTML can be added. Removed 1 script and 1 frame.'
    });
    expect(readHtmlSnippet(`<div>${'x'.repeat(WEBFLOW_LIMITS.chars)}</div>`)).toMatchObject({ ok: false, error: /too large/ });
    const deep = `${'<div>'.repeat(WEBFLOW_LIMITS.depth + 5)}<p>Deep</p>${'</div>'.repeat(WEBFLOW_LIMITS.depth + 5)}`;
    expect(readHtmlSnippet(deep)).toMatchObject({ ok: false, error: /levels deep/ });
    const many = `<div>${'<p>Line</p>'.repeat(WEBFLOW_LIMITS.operations)}</div>`;
    expect(readHtmlSnippet(many)).toMatchObject({ ok: false, error: /too many elements to paste at once/ });
  });

  it('keeps a paragraph’s links as rich text, and lifts a picture out of its words in reading order', () => {
    const { tree, state } = paste(`<figure style="padding: 16px">
      <p>See <a href="/" target="_blank">our <em>team</em></a> <img src="/team.png" alt="Team portrait"> today.</p>
      <figcaption>At the studio</figcaption>
    </figure>`);
    expect(outline(tree.nodes, 'n_htmlroot')).toEqual({
      figure: ['rich: See our team', 'img: Team portrait', 'p: today.', 'figcaption: At the studio']
    });
    const rich = Object.values(tree.nodes).find((n): n is TextNode => n.kind === 'text' && !!n.rich)!;
    const spans = (rich.text as RichText).flatMap((b) => ('spans' in b ? b.spans : []));
    expect(spans.find((sp) => sp.text === 'team')).toMatchObject({
      em: true,
      link: { type: 'page', target: state.site.homePageId, newTab: true }
    });
    expect((tree.nodes.n_htmlroot as ElementNode).styles?.base).toMatchObject({ paddingBlockStart: '16px' });
  });

  it('lays a flex row out as CSS does, on one line and stretched, unless its style says otherwise', () => {
    const { tree } = paste(
      '<div style="display:flex"><p>A</p><p>B</p></div><div style="display:flex;flex-wrap:wrap;align-items:center"><p>C</p></div>'
    );
    const [a, b] = (tree.nodes.n_htmlroot as ElementNode).children.map((id) => tree.nodes[id] as ElementNode);
    expect(a.styles?.base).toMatchObject({ layout: 'row', wrap: false, align: 'stretch' });
    expect(b.styles?.base).toMatchObject({ layout: 'row', wrap: true, align: 'center' });
  });

  it('reads a whole page’s body, closing what the markup left open', () => {
    const { tree } = paste(
      '<!doctype html><html><head><title>T</title><style>p{}</style></head><body><h2>Title</h2><p>One<p>Two</body></html>'
    );
    expect(outline(tree.nodes, 'n_htmlroot')).toEqual({ div: ['h2: Title', 'p: One', 'p: Two'] });
  });

  it('is one History entry, which one Undo takes back whole', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'so-html-'));
    dirs.push(dir);
    const s = await ProjectSession.create(dir, createStarterState('blank', 'Paste', false));
    const owner: OwnerRef = { kind: 'page', id: s.state.site.homePageId };
    const before = structuredClone(s.state.pages[owner.id]);
    const r = readHtmlSnippet(SNIPPET);
    if (!r.ok) throw new Error(r.error);
    const done = await s.apply({ operations: webflowOps(s.state, { owner, parentId: null }, r.blocks) }, { label: 'Paste HTML' });
    expect(done.ok).toBe(true);
    expect(Object.keys(s.state.pages[owner.id].nodes).length).toBeGreaterThan(Object.keys(before.nodes).length + 20);
    expect(s.historyInfo()).toMatchObject({ canUndo: true, undoLabel: 'Paste HTML' });
    const pasted = structuredClone(s.state.pages[owner.id]);
    expect((await s.undo()).ok).toBe(true);
    expect(s.state.pages[owner.id]).toEqual(before);
    expect((await s.redo()).ok).toBe(true);
    expect(s.state.pages[owner.id]).toEqual(pasted);
    expect(s.historyInfo().entries.filter((e) => e.applied)).toHaveLength(1);
    await s.close();
  });
});
