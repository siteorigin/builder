/// <reference types="vite/client" />
/**
 * The editor follows the desktop's convention (#5750): the arrow on what operates it, the hand only on a link that
 * leaves it for the browser. One rule in primitives.css writes `cursor: pointer`, for `a[href]` and
 * `[data-external-link]`; no other stylesheet of the renderer or of the canvas bridge does, and a control written to
 * open a page says it is a link.
 * Keep the imports so a change to any of these files runs the test. Read their text from disk because the unit runner
 * can replace even a raw CSS import with an empty string.
 */
import { readFileSync } from 'node:fs';
import postcss from 'postcss';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';

const paths = (found: Record<string, unknown>) =>
  Object.keys(found)
    .map((f) => f.replace('../../', ''))
    .sort();
const sheets = paths(import.meta.glob('../../src/renderer/**/*.css', { eager: true }));
/** The canvas's chrome writes its CSS in strings; the renderer's page has its own in a <style>. */
const scripts = paths(import.meta.glob('../../src/runtime/{bridge,bridge/**/*}.{js,ts}', { query: '?raw' })).concat(
  paths(import.meta.glob('../../src/runtime/bridge.client.js', { query: '?raw' }))
);
const components = paths(import.meta.glob('../../src/renderer/src/**/*.tsx', { query: '?raw' }));
/** Every renderer module: its inline styles can give a cursor too, and it says which of its controls are links. */
const modules = paths(import.meta.glob('../../src/renderer/src/**/*.{ts,tsx}', { query: '?raw' }));

const LINK_SHEET = 'src/renderer/src/styles/primitives.css';
const LINK_RULE = ":is(a[href]:where(:read-only), [data-external-link]):where(:not(:disabled, [aria-disabled='true']))";

const read = (path: string) => readFileSync(path, 'utf8');
/** The controls that are links out of the editor, counted by the file that marks them. */
const LINKS = {
  'components/ConfirmDialog.tsx': 1,
  'components/FailureScreen.tsx': 1,
  'components/HostPlan.tsx': 2,
  'components/LinkedText.tsx': 2,
  'components/PasswordHostGuides.tsx': 1,
  'components/ui.tsx': 1,
  'lib/open-external.ts': 1,
  'panels/AssetsPanel.tsx': 2,
  'panels/CollectionSchemaDialog.tsx': 1,
  'panels/ExportModal.tsx': 2,
  'panels/FigmaImportDialog.tsx': 1,
  'panels/HostPanelParts.tsx': 1,
  'panels/HostingSettings.tsx': 1,
  'panels/PackageChecks.tsx': 2,
  'panels/PackagesDialog.tsx': 3,
  'panels/PreviewStatus.tsx': 1,
  'panels/PublishChanges.tsx': 1,
  'panels/PublishDestinations.tsx': 1,
  'panels/PublishDomains.tsx': 4,
  'panels/PublishPanel.tsx': 4,
  'panels/PublishPreview.tsx': 1,
  'panels/SettingsModal.tsx': 3,
  'panels/ShopifySettings.tsx': 1,
  'panels/SiteCode.tsx': 2,
  'panels/SiteSearchFields.tsx': 1,
  'panels/StockPhotoDialog.tsx': 3,
  'panels/VisitorRoute.tsx': 1,
  'panels/canvas/PreviewingBar.tsx': 1,
  'panels/chat/ResultCard.tsx': 1,
  'panels/media-hosts/HostedMedia.tsx': 1,
  'panels/media-hosts/HostedPreview.tsx': 1
};
const HAND = /\bpointer\b/i;

/** The rules of a stylesheet that give the hand, a fallback after a picture's included. */
export function hands(css: string, file = 'sheet.css'): string[] {
  const found: string[] = [];
  // A custom property that is the hand's name alone is on its way to a `cursor`.
  postcss.parse(css, { from: file }).walkDecls(/^(cursor|--.*)$/i, (d) => {
    if (d.prop.startsWith('--') ? d.value.trim().toLowerCase() === 'pointer' : HAND.test(d.value))
      found.push(`${file}: ${(d.parent as { selector?: string }).selector}`);
  });
  return found;
}

/** A script's string and template literals, and its assignments to a `cursor` property, that give the hand. */
export function scriptHands(source: string, file = 'script.js'): string[] {
  const found: string[] = [];
  const tree = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true);
  const text = (n: ts.Node): string | null =>
    ts.isStringLiteralLike(n) || ts.isTemplateHead(n) || ts.isTemplateMiddle(n) || ts.isTemplateTail(n) ? n.text : null;
  const visit = (n: ts.Node) => {
    const t = text(n);
    const at = () => `${file}:${tree.getLineAndCharacterOfPosition(n.getStart()).line + 1}`;
    // Within CSS, or set on an element by itself (`style.cursor = 'pointer'`, `setProperty('cursor', 'pointer')`).
    if (t !== null && (/cursor\s*:[^;}]*\bpointer\b/i.test(t) || (t === 'pointer' && /cursor/.test(n.parent.getText())))) found.push(at());
    ts.forEachChild(n, visit);
  };
  visit(tree);
  return found;
}

/**
 * The elements of a file whose handlers open a page in the browser and don't say they are links: by calling
 * `openExternal`, or a one-line launcher of the file that does (`const openKeys = () => void …openExternal(url)`). A
 * longer function that opens a page as one step of a job (a push, then the host) is that job's button, not a link.
 */
export function unmarked(source: string, file = 'view.tsx'): string[] {
  const found: string[] = [];
  if (!source.includes('openExternal(')) return found;
  const tree = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const launchers = ['openExternal'];
  const collect = (n: ts.Node) => {
    if (ts.isVariableDeclaration(n) && n.initializer && ts.isArrowFunction(n.initializer)) {
      const { body } = n.initializer;
      if (!ts.isBlock(body) && /\bopenExternal\(/.test(body.getText())) launchers.push(n.name.getText());
    }
    ts.forEachChild(n, collect);
  };
  collect(tree);
  const opens = new RegExp(`(?<![\\w$])(${launchers.join('|')})\\b`);
  const visit = (n: ts.Node) => {
    // An element of the page, not a component, which marks the element it draws; an anchor is a link already.
    if ((ts.isJsxOpeningElement(n) || ts.isJsxSelfClosingElement(n)) && /^[a-z]/.test(n.tagName.getText())) {
      const tag = n.tagName.getText();
      const attrs = n.attributes.properties;
      const launches = attrs.some(
        (a) => ts.isJsxAttribute(a) && /^on[A-Z]/.test(a.name.getText()) && !!a.initializer && opens.test(a.initializer.getText())
      );
      if (tag !== 'a' && launches && !attrs.some((a) => ts.isJsxAttribute(a) && a.name.getText() === 'data-external-link'))
        found.push(`${file}:${tree.getLineAndCharacterOfPosition(n.getStart()).line + 1} <${tag}>`);
    }
    ts.forEachChild(n, visit);
  };
  visit(tree);
  return found;
}

describe('the editor’s cursors', () => {
  it('give the hand by one rule, the link’s', () => {
    expect(sheets.length).toBeGreaterThan(50);
    expect(sheets.flatMap((file) => hands(read(file), file))).toEqual([`${LINK_SHEET}: ${LINK_RULE}`]);
    const page = read('src/renderer/index.html');
    expect([...page.matchAll(/<style>([\s\S]*?)<\/style>/g)].flatMap((m) => hands(m[1], 'index.html'))).toEqual([]);
  });

  it('never give the hand in the canvas’s chrome', () => {
    expect(scripts).toContain('src/runtime/bridge/chrome.js');
    expect(scripts).toContain('src/runtime/bridge.client.js');
    expect(scripts.flatMap((file) => scriptHands(read(file), file))).toEqual([]);
  });

  it('never give the hand from a renderer module’s own styles', () => {
    expect(modules.flatMap((file) => (read(file).includes('pointer') ? scriptHands(read(file), file) : []))).toEqual([]);
  });

  // Which controls are links is a decision about each: one gained or lost is made here too. The check below follows
  // only what is written on the element, not a launcher imported or longer than a line, a menu item or a prop.
  it('are links where this says they are', () => {
    const marks = /\bdata-external-link\b|\b(external|confirmExternal): true\b/g;
    const found = modules.map((file) => [file.replace('src/renderer/src/', ''), read(file).match(marks)?.length ?? 0] as const);
    expect(Object.fromEntries(found.filter(([, count]) => count))).toEqual(LINKS);
  });

  it('mark each control written to open a page in the browser', () => {
    expect(components.length).toBeGreaterThan(100);
    expect(components.flatMap((file) => unmarked(read(file), file))).toEqual([]);
  });

  it('would catch each way of giving the hand', () => {
    expect(hands('.a { cursor: pointer; } .b { cursor: url(x.png) 2 2, pointer; } .c { cursor: default; pointer-events: none; }')).toEqual([
      'sheet.css: .a',
      'sheet.css: .b'
    ]);
    expect(hands('.d { cursor: POINTER } .e { --c: pointer; cursor: var(--c) } .f { --events: none; }')).toEqual([
      'sheet.css: .d',
      'sheet.css: .e'
    ]);
    const script = [
      "const a = '.x { cursor: pointer; }';",
      'const b = `.y { color: ${c}; cursor: pointer; }`;',
      "el.style.cursor = 'pointer';",
      "el.style.setProperty('cursor', 'pointer');",
      "const d = 'pointer';",
      "const e = '.z { pointer-events: none; cursor: default }';"
    ].join('\n');
    expect(scriptHands(script)).toEqual(['script.js:1', 'script.js:2', 'script.js:3', 'script.js:4']);
    const view = [
      '<p>',
      '<button onClick={() => void api.app.openExternal(url)}>Docs</button>',
      '<button data-external-link onClick={() => void api.app.openExternal(url)}>Docs</button>',
      '<button onClick={() => save()}>Save</button>',
      '<Shared onOpen={() => api.app.openExternal(url)} />',
      '<button onClick={openKeys}>Get a key</button>',
      '<button onClick={() => open(url)}>Website</button>',
      '<button onClick={publish}>Push and import</button>',
      '<details open={open}>More</details>',
      '</p>;'
    ].join('\n');
    const launchers = [
      'const openKeys = () => void api.app.openExternal(keyUrl);',
      'const open = (url: string) => void api.app.openExternal(url);',
      'const publish = async () => { await push(); void api.app.openExternal(host); };'
    ].join(' ');
    expect(unmarked(`${launchers}\n${view}`)).toEqual(['view.tsx:3 <button>', 'view.tsx:7 <button>', 'view.tsx:8 <button>']);
  });
});
