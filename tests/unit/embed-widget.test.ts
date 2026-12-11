/**
 * Third-party widget snippets in Embed blocks (#5511): a booking calendar's, a review badge's or a newsletter form's
 * markup with the HTTPS scripts that mount it. Only the markup and script attributes the reader allows pass, never a
 * script of the paste's own or an attribute that runs one; the site's reader knows only the snippets the author placed;
 * the published frame waits for the visitor's consent where the site asks, and the editor never runs a widget. The
 * assistant adds one only with the author's say, and a live session's guest never does.
 */
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { compile } from 'svelte/compiler';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { EditOperation } from '@shared/ops';
import type { OwnerRef, ProjectState } from '@shared/types';

const env = vi.hoisted(() => ({ userData: '' }));
vi.mock('electron', () => ({ app: { getPath: () => env.userData, isPackaged: false } }));

const { createStarterState } = await import('@catalogue/starters');
const { applyOperations } = await import('@pipeline/apply');
const { checkEmbedUrl, embedFieldNotes, parseEmbedUrl, parseWidget } = await import('@shared/embed');
const { siteWidgets, widgetChange, GUEST_WIDGET } = await import('@engine/widgets');
const { guestEditProblem, guestStepProblem } = await import('@engine/guest-edits');
const { formRoutingPrompt, formRoutingQuestion, formRoutingRefusal, formRoutingReview } = await import('@engine/form-routing');
const { consentChange } = await import('@pipeline/consent-review');
const { consentPolicy, showsConsent, widgetHosts } = await import('@generator/privacy-consent');
const { EMBED_FRAME_FILE, EMBED_HELPER_FILE, embedFrameSvelte, embedJs } = await import('@generator/embed');
const { RUNTIME_DIR, generateProject } = await import('@generator/index');
const { ProjectSession } = await import('../../src/main/project/session');

// As an embed's address stores them: on one line (a pasted line break is a space there).
const CALENDLY =
  '<div class="calendly-inline-widget" data-url="https://calendly.com/harbour-studio" style="min-width:320px;height:700px;"></div> <script type="text/javascript" src="https://assets.calendly.com/assets/external/widget.js" async></script>';
const ELFSIGHT =
  '<script src="https://static.elfsight.com/platform/platform.js" async></script> <div class="elfsight-app-3c1f0e2a" data-elfsight-app-lazy></div>';
const TRUSTBOX =
  '<!-- TrustBox widget -->\n<div class="trustpilot-widget" data-locale="en-GB" data-template-id="56278e9abfbbba0bdcd568bc" data-businessunit-id="5f0c" data-style-height="52px" data-style-width="100%">\n  <a href="https://uk.trustpilot.com/review/harbour.example" target="_blank" rel="noopener">Trustpilot &amp;</a>\n</div>\n<script src="https://widget.trustpilot.com/bootstrap/v5/tp.widget.bootstrap.min.js" async></script>';

describe('a widget snippet', () => {
  it('is read as its markup and its scripts, with the sites they load from', () => {
    const read = parseWidget(CALENDLY);
    expect('widget' in read).toBe(true);
    if (!('widget' in read)) return;
    expect(read.widget.hosts).toEqual(['assets.calendly.com']);
    expect(read.widget.scripts).toEqual([
      {
        src: 'https://assets.calendly.com/assets/external/widget.js',
        attrs: [
          ['type', 'text/javascript'],
          ['async', '']
        ]
      }
    ]);
    expect(read.widget.nodes).toEqual([
      {
        tag: 'div',
        attrs: [
          ['class', 'calendly-inline-widget'],
          ['data-url', 'https://calendly.com/harbour-studio'],
          ['style', 'min-width: 320px; height: 700px']
        ],
        children: []
      }
    ]);
    // Text and links inside the markup are kept, read once; comments and the space between elements are not.
    const trust = parseWidget(TRUSTBOX);
    expect('widget' in trust && trust.widget.nodes).toEqual([
      expect.objectContaining({
        tag: 'div',
        children: [
          {
            tag: 'a',
            attrs: [
              ['href', 'https://uk.trustpilot.com/review/harbour.example'],
              ['target', '_blank'],
              ['rel', 'noopener']
            ],
            children: [{ text: 'Trustpilot &' }]
          }
        ]
      })
    ]);
    expect('widget' in parseWidget(ELFSIGHT)).toBe(true);
  });

  it('keeps a script address that ends in a slash, hands a link no opener, and counts its pictures’ sites', () => {
    const widget = checkEmbedUrl(
      '<div><a href="https://w.example/" target="_blank" rel="nofollow opener">W</a><img src="https://img.example/b.png" alt=""><br/></div><script src=https://w.example/widget/></script>'
    );
    expect(widget.status).toBe('ok');
    const source = widget.status === 'ok' ? widget.source : null;
    expect(source?.widget?.scripts[0].src).toBe('https://w.example/widget/');
    const div = source?.widget?.nodes[0] as { children: Array<{ tag: string; attrs: Array<[string, string]> }> };
    expect(div.children.map((c) => c.tag)).toEqual(['a', 'img', 'br']);
    expect(div.children[0].attrs).toContainEqual(['rel', 'nofollow']);
    expect(source?.widget?.hosts).toEqual(['w.example', 'img.example']);
    // A label that names an address is words, not a setting.
    expect(checkEmbedUrl('<div aria-label="http://w.example"></div><script src="https://w.example/a.js"></script>').status).toBe('ok');
    expect(source?.host).toBe('w.example');
  });

  it('is content an embed can show, and the inspector says where its scripts load from', () => {
    const check = checkEmbedUrl(CALENDLY);
    expect(check).toMatchObject({
      status: 'ok',
      source: { src: 'https://assets.calendly.com/assets/external/widget.js', host: 'assets.calendly.com' }
    });
    expect(parseEmbedUrl(ELFSIGHT)?.widget?.hosts).toEqual(['static.elfsight.com']);
    const notes = embedFieldNotes({ url: CALENDLY, title: 'Book a call' });
    expect(notes.url?.hint).toMatch(/^A widget that loads from assets\.calendly\.com\. .*only when they press Show, once visitors accept/);
    expect(embedFieldNotes({ url: CALENDLY, clickToLoad: false, title: 'Book' }).url?.hint).toMatch(/as the page opens/);
  });

  it.each([
    ['an inline script', '<div id="w"></div><script>alert(1)</script>', /script written inside it/],
    [
      'a script with a body and an address',
      '<div></div><script src="https://w.example/a.js">alert(1)</script>',
      /script written inside it/
    ],
    [
      'an event handler on the markup',
      '<div onclick="alert(1)"></div><script src="https://w.example/a.js"></script>',
      /onclick attribute, which runs script/
    ],
    [
      'an event handler in capitals',
      '<div ONMOUSEOVER="alert(1)"></div><script src="https://w.example/a.js"></script>',
      /onmouseover attribute/
    ],
    ['an event handler on the script', '<div></div><script src="https://w.example/a.js" onload="alert(1)"></script>', /onload attribute/],
    ['a javascript: link', '<a href="javascript:alert(1)">x</a><script src="https://w.example/a.js"></script>', /href .* https:\/\//],
    ['an encoded javascript: link', '<a href="&#106;avascript:alert(1)">x</a><script src="https://w.example/a.js"></script>', /href/],
    [
      'a javascript: setting',
      '<div data-url=" java\tscript:alert(1)"></div><script src="https://w.example/a.js"></script>',
      /script or data address/
    ],
    ['a data: picture', '<img src="data:image/svg+xml,<svg/>"><script src="https://w.example/a.js"></script>', /src of the <img>/],
    ['a script from http', '<div></div><script src="http://w.example/a.js"></script>', /doesn’t start with https/],
    ['a script from a protocol-relative address', '<div></div><script src="//w.example/a.js"></script>', /doesn’t start with https/],
    ['a script from javascript:', '<div></div><script src="javascript:alert(1)"></script>', /doesn’t start with https/],
    ['a script from an IP address', '<div></div><script src="https://127.0.0.1/a.js"></script>', /doesn’t start with https/],
    ['a script with no address', '<div></div><script async></script>', /no address/],
    [
      'a script that isn’t JavaScript',
      '<div></div><script type="text/template" src="https://w.example/a.js"></script>',
      /isn’t JavaScript/
    ],
    ['a frame beside a script', '<iframe src="https://w.example/"></iframe><script src="https://w.example/a.js"></script>', /<iframe>/],
    ['a form', '<form action="https://w.example/"></form><script src="https://w.example/a.js"></script>', /<form>/],
    ['a style element', '<style>body{}</style><div></div><script src="https://w.example/a.js"></script>', /<style>/],
    [
      'a style that loads something',
      '<div style="background:url(https://t.example/p.gif)"></div><script src="https://w.example/a.js"></script>',
      /only their width and height/
    ],
    ['a script inside the markup', '<div><script src="https://w.example/a.js"></script></div>', /inside another element/],
    ['scripts with nothing to show in', '<script src="https://w.example/a.js"></script>', /nothing for them to show in/],
    ['markup left open', '<div><span></div><script src="https://w.example/a.js"></script>', /closes a <div> it never opened/],
    ['text outside the markup', '<div></div> Book now <script src="https://w.example/a.js"></script>', /text outside/],
    ['a repeated attribute', '<div id="a" id="b"></div><script src="https://w.example/a.js"></script>', /id attribute twice/],
    [
      'an attribute of the builder’s own',
      '<div data-so-editor-only=""></div><script src="https://w.example/a.js"></script>',
      /keeps for itself/
    ],
    [
      'an id of the site’s own',
      '<div id="so-consent-title"></div><script src="https://w.example/a.js"></script>',
      /the id so-consent-title/
    ],
    ['an attribute widgets can’t have', '<div formaction="x"></div><script src="https://w.example/a.js"></script>', /formaction attribute/],
    ['five scripts', `<div></div>${'<script src="https://w.example/a.js"></script>'.repeat(5)}`, /more than 4 scripts/],
    ['a script that never ends', '<div></div><script src="https://w.example/a.js">', /never ends/],
    ['markup never closed', '<script src="https://w.example/a.js"></script><div><span></span>', /never closes its <div>/],
    ['an http setting', '<div data-url="http://w.example/book"></div><script src="https://w.example/a.js"></script>', /data-url .* https/],
    [
      'an http setting with a tab in it',
      '<div data-url="ht&#9;tp://w.example/book"></div><script src="https://w.example/a.js"></script>',
      /data-url .* https/
    ],
    ['a scheme-less setting', '<div data-url="//w.example/book"></div><script src="https://w.example/a.js"></script>', /data-url .* https/],
    [
      'an http setting on the script',
      '<div></div><script src="https://w.example/a.js" data-url="http://w.example/"></script>',
      /data-url .* https/
    ],
    ['attributes run together', '<div class="x"id="y"></div><script src="https://w.example/a.js"></script>', /can’t be read/],
    ['an attribute name no element takes', '<div data-x\u0000="1"></div><script src="https://w.example/a.js"></script>', /can’t be read/],
    ['the page’s own main id', '<div id="main"></div><script src="https://w.example/a.js"></script>', /the id main/]
  ])('with %s is refused, saying why', (_, paste, why) => {
    const check = checkEmbedUrl(paste);
    expect(check.status).toBe('unsupported');
    expect(check.status === 'unsupported' && check.message).toMatch(why);
    expect(parseEmbedUrl(paste)).toBeNull();
  });
});

const AI = { label: 'AI', source: 'ai' } as const;
const blank = (ops: EditOperation[] = []): ProjectState => applyOperations(createStarterState('blank', 'Widgets', false), ops).state;
const home = (s: ProjectState): OwnerRef => ({ kind: 'page', id: s.site.homePageId });
/** `s` with a Compact embed on its home page holding `url`, and the new placement's ID. */
function withEmbed(s: ProjectState, url: unknown, extra: Record<string, unknown> = {}) {
  const r = applyOperations(s, [
    { type: 'node.insert', owner: home(s), parentId: null, componentId: 'block.embed', props: { url, title: 'Book', ...extra } }
  ]);
  return { state: r.state, nodeId: r.results[0].nodeId as string };
}

describe('the widgets a site runs', () => {
  it('are the snippets its embeds hold, never a bound address', () => {
    const { state } = withEmbed(blank(), CALENDLY);
    expect([...siteWidgets(state).keys()]).toEqual([CALENDLY.trim()]);
    expect(widgetHosts(state)).toEqual(['assets.calendly.com']);
    const plain = withEmbed(blank(), 'https://cal.com/harbour').state;
    expect(siteWidgets(plain).size).toBe(0);
  });

  it('are the only ones the site’s reader knows, read as the editor reads them', async () => {
    const { state } = withEmbed(blank(), CALENDLY);
    const files = generateProject(state);
    const helper = files.get(`${RUNTIME_DIR}/${EMBED_HELPER_FILE}`)!;
    expect(helper).toBe(embedJs(siteWidgets(state), false));
    const dir = realpathSync(mkdtempSync(join(tmpdir(), 'so-widget-reader-')));
    try {
      writeFileSync(join(dir, 'package.json'), '{"type":"module"}');
      writeFileSync(join(dir, 'reader.js'), helper);
      const site = (await import(pathToFileURL(join(dir, 'reader.js')).href)) as {
        parseEmbedUrl: (u: unknown) => unknown;
        WIDGETS_ASK: boolean;
      };
      expect(site.parseEmbedUrl(CALENDLY)).toEqual(parseEmbedUrl(CALENDLY));
      expect(site.parseEmbedUrl(`  ${CALENDLY}\n`)).toEqual(parseEmbedUrl(CALENDLY));
      expect(parseEmbedUrl(CALENDLY)?.widget).toBeDefined();
      // A valid snippet the author never placed is nothing the site runs.
      expect(parseEmbedUrl(ELFSIGHT)).not.toBeNull();
      expect(site.parseEmbedUrl(ELFSIGHT)).toBeNull();
      expect(site.WIDGETS_ASK).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('wait for the visitor’s consent on a site that asks, which shows its banner for them alone', () => {
    const asking = blank([{ type: 'site.update', privacyConsent: true }]);
    expect(showsConsent(asking)).toBe(false);
    const { state } = withEmbed(asking, CALENDLY);
    expect(showsConsent(state)).toBe(true);
    expect(generateProject(state).get(`${RUNTIME_DIR}/${EMBED_HELPER_FILE}`)).toContain('export const WIDGETS_ASK = true;');
    // A widget from a new site asks again; the same sites ask nothing new.
    expect(consentPolicy('', false, ['assets.calendly.com'])).not.toBe(consentPolicy('', false, []));
    expect(consentPolicy('', false, ['assets.calendly.com'])).toBe(consentPolicy('', false, ['assets.calendly.com']));
    const layout = generateProject(state).get('src/routes/+layout.svelte') ?? '';
    expect(layout).toContain('so-consent');
  });

  it('run on the published site from what was checked, and never in the editor', () => {
    const clean = embedFrameSvelte(false);
    const editor = embedFrameSvelte(true);
    for (const source of [clean, editor]) expect(() => compile(source, { generate: 'client', filename: EMBED_FRAME_FILE })).not.toThrow();
    // The published frame builds the markup and adds each script by its address, never as HTML.
    expect(clean).toContain("document.createElement('script')");
    expect(clean).not.toMatch(/\{@html|innerHTML|insertAdjacentHTML/);
    expect(clean).toContain("document.addEventListener('so-consent-choice', heard)");
    expect(clean).toContain("document.removeEventListener('so-consent-choice', heard)");
    expect(clean).toContain('data-so-consent="open"');
    // The editor's says where the scripts load from and runs none.
    expect(editor).not.toMatch(/createElement|so-embed__widget/);
    expect(editor).toContain('The editor doesn’t run widgets.');
    const { state } = withEmbed(blank(), CALENDLY);
    expect(generateProject(state, { instrument: true }).get(`${RUNTIME_DIR}/${EMBED_FRAME_FILE}`)).toBe(editor);
  });
});

describe('a batch that adds a widget', () => {
  it('is a change to review, which removing one, or placing one the site has again, is not', () => {
    const before = blank();
    const { state: after, nodeId } = withEmbed(before, CALENDLY);
    expect(widgetChange(before, after)).toEqual({
      added: [{ hosts: ['assets.calendly.com'], scripts: ['https://assets.calendly.com/assets/external/widget.js'] }],
      key: `widgets\u0000${JSON.stringify([CALENDLY.trim()])}`
    });
    expect(widgetChange(after, before)).toBeNull();
    expect(widgetChange(after, withEmbed(after, CALENDLY).state)).toBeNull();
    // Changing a widget's settings is a new snippet, even from the same site.
    const changed = applyOperations(after, [
      { type: 'instance.setProp', owner: home(after), nodeId, prop: 'url', value: CALENDLY.replace('harbour-studio', 'elsewhere') }
    ]).state;
    expect(widgetChange(after, changed)?.added).toHaveLength(1);
    // A bound address (in a design, say) is nothing the site runs as a widget, whatever it holds now.
    const bound = structuredClone(after);
    const node = bound.pages[bound.site.homePageId].nodes[nodeId];
    if (node.kind === 'instance') node.props.url = { $prop: 'url' };
    expect(widgetChange(before, bound)).toBeNull();
  });

  it('is refused for a live session guest, who may still place a widget the host already has', () => {
    const before = blank();
    const { state: after } = withEmbed(before, CALENDLY);
    expect(guestEditProblem(before, after)).toBe(GUEST_WIDGET);
    expect(guestEditProblem(after, withEmbed(after, CALENDLY).state)).toBeNull();
    expect(guestEditProblem(after, before)).toBeNull();
    // Another widget beside one the host placed is still new.
    expect(guestEditProblem(after, withEmbed(after, ELFSIGHT).state)).toBe(GUEST_WIDGET);
  });

  it('is refused for a guest’s Undo that brings back a widget the host has since removed everywhere else', () => {
    // The host's widget on Home and About; the guest removed Home's copy, then the host removed About's.
    const start = blank();
    const aboutId = 'pg_about';
    const about = applyOperations(start, [{ type: 'page.create', pageId: aboutId, title: 'About', route: '/about/' }]);
    const both = withEmbed(about.state, CALENDLY);
    const onAbout = applyOperations(both.state, [
      {
        type: 'node.insert',
        owner: { kind: 'page', id: aboutId },
        parentId: null,
        componentId: 'block.embed',
        props: { url: CALENDLY, title: 'Book' }
      }
    ]);
    const aboutNode = onAbout.results[0].nodeId as string;
    const removeHome = { type: 'node.remove', owner: home(start), nodeId: both.nodeId } as const;
    const guestRemoved = applyOperations(onAbout.state, [removeHome]).state;
    const hostRemoved = applyOperations(guestRemoved, [
      { type: 'node.remove', owner: { kind: 'page', id: aboutId }, nodeId: aboutNode }
    ]).state;
    // The guest's Undo of its removal, over each project: `before` is the project as the Undo would leave it.
    expect(guestStepProblem('undo', { before: withEmbed(hostRemoved, CALENDLY).state, after: hostRemoved })).toBe(GUEST_WIDGET);
    // While the host's copy on About is there, bringing Home's back adds nothing new.
    expect(guestStepProblem('undo', { before: onAbout.state, after: guestRemoved })).toBeNull();
    // A Redo of the removal takes the widget away again, which a guest may.
    expect(guestStepProblem('redo', { before: onAbout.state, after: guestRemoved })).toBeNull();
    // A guest's Undo of its own copy of the host's widget takes it away, even once the host has removed theirs.
    const copied = withEmbed(start, CALENDLY).state;
    expect(guestStepProblem('undo', { before: start, after: copied })).toBeNull();
    // Its Redo puts the widget back where the site no longer has it: only the host may.
    expect(guestStepProblem('redo', { before: start, after: copied })).toBe(GUEST_WIDGET);
  });

  it('is asked about in the app’s words, naming every script', () => {
    const change = widgetChange(blank(), withEmbed(blank(), CALENDLY).state)!;
    expect(formRoutingQuestion([], { widgets: change }).text).toBe(
      'Let the assistant change which scripts your embedded widgets load? An embedded widget is added. Its script (https://assets.calendly.com/assets/external/widget.js) runs in every visitor’s browser on the published website.'
    );
    expect(formRoutingRefusal([], { widgets: change })).toBe(
      'Only the user can allow an embedded widget to be added or its code changed: its scripts, from assets.calendly.com, would run in every visitor’s browser. Nothing in this batch was applied.'
    );
    expect(formRoutingPrompt([], { widgets: change }).widgets).toEqual({ added: change.added });
    // Every script of every widget, in full, in the question a typed yes answers; several widgets are several changes.
    const two =
      '<div id="w"></div><script src="https://cdn.example/a.js?v=1"></script><script src="https://cdn.example/b.js" defer></script>';
    const both = widgetChange(blank(), withEmbed(withEmbed(blank(), CALENDLY).state, two).state)!;
    expect(both.added).toHaveLength(2);
    const asked = formRoutingQuestion([], { widgets: both });
    expect(asked.text).toContain(
      'Their scripts (https://assets.calendly.com/assets/external/widget.js, https://cdn.example/a.js?v=1, https://cdn.example/b.js) run'
    );
    expect(asked.allow).toBe('Allow these changes');
    expect(formRoutingPrompt([], { widgets: both }).widgets?.added.map((w) => w.scripts)).toEqual([
      ['https://assets.calendly.com/assets/external/widget.js'],
      ['https://cdn.example/a.js?v=1', 'https://cdn.example/b.js']
    ]);
    // A review that carries anything but strings for its scripts is no review.
    const review = { id: 'r', operations: 'o', changes: [], widgets: { added: change.added } };
    expect(formRoutingReview({ code: 'SCOPE_MISMATCH', details: { formRouting: review } })?.widgets).toEqual({ added: change.added });
    expect(
      formRoutingReview({
        code: 'SCOPE_MISMATCH',
        details: { formRouting: { ...review, widgets: { added: [{ hosts: ['x'], scripts: [1] }] } } }
      })
    ).toBeNull();
  });

  it('names the widgets that would run without asking once the site stops asking for consent', () => {
    const asking = withEmbed(blank([{ type: 'site.update', privacyConsent: true }]), CALENDLY).state;
    const off = applyOperations(asking, [{ type: 'site.update', privacyConsent: false }]).state;
    expect(consentChange(asking, off)?.loads).toEqual(['the scripts of embedded widgets from assets.calendly.com']);
  });
});

describe('an AI batch that adds a widget', () => {
  const dirs: string[] = [];
  const temp = (name: string) => {
    const d = realpathSync(mkdtempSync(join(tmpdir(), `so-ai-widget-${name}-`)));
    dirs.push(d);
    return d;
  };
  beforeEach(() => {
    env.userData = temp('userdata');
  });
  afterEach(() => dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })));

  it('lands only once the author allows exactly that widget', async () => {
    const start = blank();
    const s = await ProjectSession.create(temp('session'), start);
    const ops: EditOperation[] = [
      { type: 'node.insert', owner: home(start), parentId: null, componentId: 'block.embed', props: { url: CALENDLY, title: 'Book' } }
    ];
    const r = await s.apply({ operations: ops }, AI);
    expect(r.ok).toBe(false);
    expect(r.error?.code).toBe('SCOPE_MISMATCH');
    expect(r.error?.message).toMatch(/^Only the user can allow an embedded widget to be added/);
    const review = formRoutingReview(r.error)!;
    expect(review.widgets).toEqual({
      added: [{ hosts: ['assets.calendly.com'], scripts: ['https://assets.calendly.com/assets/external/widget.js'] }]
    });
    expect(s.revision).toBe(0);
    expect(siteWidgets(s.state).size).toBe(0);
    // A grant for this widget allows no other, and is used up by trying.
    const grant = s.grantFormRouting(review.id)!;
    const other: EditOperation[] = [
      { type: 'node.insert', owner: home(start), parentId: null, componentId: 'block.embed', props: { url: ELFSIGHT, title: 'Reviews' } }
    ];
    expect((await s.apply({ operations: other }, { ...AI, formRouting: grant })).error?.code).toBe('SCOPE_MISMATCH');
    expect(siteWidgets(s.state).size).toBe(0);
    const again = formRoutingReview((await s.apply({ operations: ops }, AI)).error)!;
    const allowed = await s.apply({ operations: ops }, { ...AI, formRouting: s.grantFormRouting(again.id)! });
    expect(allowed.error).toBeUndefined();
    expect([...siteWidgets(s.state).keys()]).toEqual([CALENDLY.trim()]);
    await s.close();
  });

  it('is never asked about when the author adds it', async () => {
    const start = blank();
    const s = await ProjectSession.create(temp('author'), start);
    const r = await s.apply(
      {
        operations: [
          { type: 'node.insert', owner: home(start), parentId: null, componentId: 'block.embed', props: { url: CALENDLY, title: 'Book' } }
        ]
      },
      { label: 'Insert', source: 'user' }
    );
    expect(r.error).toBeUndefined();
    expect(siteWidgets(s.state).size).toBe(1);
    await s.close();
  });
});

// The site's frame and reader are files of their own; the generated reader holds the widgets it knows.
describe('the generated reader', () => {
  let dir: string;
  beforeAll(() => {
    dir = realpathSync(mkdtempSync(join(tmpdir(), 'so-widget-js-')));
  });
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  it('carries no editor code and imports nothing, whatever widgets it knows', () => {
    const js = embedJs(siteWidgets(withEmbed(blank(), CALENDLY).state), true);
    expect(js).not.toMatch(/\bimport\b|\brequire\(|data-so-|__so|siteorigin-bridge|window\.|document\./);
    writeFileSync(join(dir, 'x.txt'), js);
  });
});
