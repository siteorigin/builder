/**
 * An element styled to let the pointer pass through (Pointer events: None, #4607), on the canvas with the real preview
 * bridge in a real browser: Edit still hovers, selects and double-clicks it, and what is inside it, while Preview lets
 * the pointer through to what is behind it, as the website does.
 */
import { existsSync } from 'node:fs';
import { chromium, type Browser, type Frame, type Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { styleToCss } from '@shared/styles';
import { validateOperation, type EditOperation } from '@shared/ops';
import type { ElementNode, ProjectState } from '@shared/types';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { generateSiteCss } from '@generator/index';
import { EDITOR_POINTER_VAR } from '@generator/style-rules';
import { inputReachesFrame } from './frame-input';
import { bridge } from './bridge-script';

const browserInstalled = existsSync(chromium.executablePath());

const HOST = 'http://host.test';
const SITE = 'http://bridge.test';

/** The canvas's stylesheet for a layer set to None and one set to None only on hover, as the generator writes it. */
function canvasCss(): string {
  let s: ProjectState = createStarterState('business', 'Test Studio', false);
  const page = s.pages[s.site.homePageId];
  for (const id of ['n_layer', 'n_hover']) {
    page.nodes[id] = { id, kind: 'element', tag: 'div', children: [] } as ElementNode;
    page.rootIds.push(id);
  }
  for (const [nodeId, state] of [
    ['n_layer', undefined],
    ['n_hover', 'hover']
  ] as const) {
    const op = validateOperation({
      type: 'node.setStyle',
      owner: { kind: 'page', id: s.site.homePageId },
      nodeId,
      scope: 'base',
      ...(state ? { state } : {}),
      property: 'pointerEvents',
      value: 'none'
    });
    if (!op.ok) throw new Error(op.message);
    s = applyOperations(s, [op.op as EditOperation]).state;
  }
  return generateSiteCss(s, true);
}
const CSS = canvasCss();
const FRAME = `<!doctype html><html><head><style>
body { margin: 0 }
section { position: relative; height: 200px; padding: 0 }
.behind { position: absolute; inset: 0; background: #def }
.layer { position: absolute; inset: 0 0 100px 0 }
.hover-layer { position: absolute; inset: 100px 0 0 0 }
</style><style>${CSS}</style></head><body>
<main data-so-node="m" data-so-ctx="page:p">
  <section data-so-node="s" data-so-ctx="page:p">
    <button class="behind" data-so-node="b" data-so-ctx="page:p">Behind</button>
    <div class="layer so-n-n_layer" data-so-node="l" data-so-ctx="page:p"><p data-so-node="t" data-so-ctx="page:p" style="margin:0;padding:20px">Over the button</p></div>
    <div class="hover-layer so-n-n_hover" data-so-node="h" data-so-ctx="page:p"></div>
  </section>
</main><script type="module" src="/bridge.js"></script></body></html>`;

interface Message {
  type: string;
  payload: { chain?: { node: string }[] };
}

let browser: Browser;
let page: Page;
let frame: Frame;

const messages = () => page.evaluate<Message[]>(`window.seen`);
async function flushed(): Promise<Message[]> {
  await frame.evaluate(`parent.postMessage({ sessionId: 'so-test', type: 'flushed' }, '*')`);
  await expect.poll(async () => (await messages()).some((m) => m.type === 'flushed')).toBe(true);
  return messages();
}
/** A point inside the element with this node id, in page coordinates: `fx` and `fy` across and down it. */
const pointIn = (node: string, fx = 0.9, fy = 0.9) =>
  frame.evaluate<{ x: number; y: number }>(`(() => {
    const r = document.querySelector('[data-so-node="${node}"]').getBoundingClientRect();
    return { x: r.left + r.width * ${fx}, y: r.top + r.height * ${fy} };
  })()`);
/** The node a pointer at that point lands on in the canvas's document. */
const hitAt = (at: { x: number; y: number }) =>
  frame.evaluate<string>(`(() => {
    const el = document.elementFromPoint(${at.x}, ${at.y});
    return el ? el.getAttribute('data-so-node') || el.tagName.toLowerCase() : '';
  })()`);
/** Hover from outside, then press at this point: the node the last hover and the press named first. */
async function press(at: { x: number; y: number }, type: 'select' | 'dblclick'): Promise<{ hover?: string; pressed?: string }> {
  // From outside the canvas, so the hover is news.
  await page.mouse.move(550, 350);
  await page.evaluate(`window.seen = []`);
  await page.mouse.move(at.x, at.y);
  if (type === 'dblclick') await page.mouse.dblclick(at.x, at.y);
  else await page.mouse.click(at.x, at.y);
  const seen = await flushed();
  return {
    hover: seen.filter((m) => m.type === 'hover').at(-1)?.payload.chain?.[0]?.node,
    pressed: seen.filter((m) => m.type === type).at(-1)?.payload.chain?.[0]?.node
  };
}
const setMode = async (mode: 'edit' | 'preview') => {
  await page.evaluate(
    `document.querySelector('iframe').contentWindow.postMessage({ protocolVersion: 1, sessionId: 'so-test', type: 'mode', payload: { mode: '${mode}' } }, '*')`
  );
  await frame.waitForSelector(mode === 'edit' ? 'html[data-so-editing]' : 'html:not([data-so-editing])', { state: 'attached' });
};

describe('the declaration the canvas writes', () => {
  it('is the one the generator writes for the canvas', () => {
    expect(styleToCss('pointerEvents', 'none')).toEqual(['pointer-events: none']);
    expect(CSS.split(`pointer-events: var(${EDITOR_POINTER_VAR}, none)`).length - 1).toBe(2);
    expect(EDITOR_POINTER_VAR).toBe('--_so-editor-pointer-events');
    // The bridge sets the same variable (runtime/bridge.client.js).
    expect(bridge).toContain(`html[data-so-editing] { ${EDITOR_POINTER_VAR}: auto; }`);
  });
});

describe.skipIf(!browserInstalled)('pointer events: none on the canvas', () => {
  beforeAll(async () => {
    browser = await chromium.launch({ headless: true, executablePath: chromium.executablePath() });
    page = await browser.newPage({ viewport: { width: 600, height: 400 } });
    await page.route('**/*', (route) => {
      const url = new URL(route.request().url());
      if (url.origin === SITE && url.pathname === '/bridge.js') return route.fulfill({ contentType: 'text/javascript', body: bridge });
      if (url.origin === SITE && url.pathname === '/frame') return route.fulfill({ contentType: 'text/html', body: FRAME });
      if (url.origin === HOST)
        return route.fulfill({
          contentType: 'text/html',
          body: `<!doctype html><title>host</title><body style="margin:0"><iframe name="so-test" src="${SITE}/frame" style="border:0;width:500px;height:300px"></iframe></body>`
        });
      return route.abort();
    });
    await page.addInitScript(
      `if (location.origin === '${HOST}') { window.seen = []; window.addEventListener('message', (e) => { if (e.data && e.data.sessionId === 'so-test') window.seen.push({ type: e.data.type, payload: e.data.payload }); }); }`
    );
    await page.goto(`${HOST}/`);
    frame = page.frames().find((f) => f.name() === 'so-test')!;
    await frame.waitForSelector('html[data-so-editing]', { state: 'attached' });
    await inputReachesFrame(page, frame);
  }, 30000);
  afterAll(async () => {
    await browser?.close();
  });

  it('hovers, selects and double-clicks the element and what is inside it in Edit', async () => {
    expect(await hitAt(await pointIn('l'))).toBe('l');
    expect(await hitAt(await pointIn('t', 0.5, 0.5))).toBe('t');
    expect(await press(await pointIn('l'), 'select')).toEqual({ hover: 'l', pressed: 'l' });
    expect(await press(await pointIn('t', 0.5, 0.5), 'select')).toEqual({ hover: 't', pressed: 't' });
    expect((await press(await pointIn('t', 0.5, 0.5), 'dblclick')).pressed).toBe('t');
  });

  it('keeps an element that lets the pointer through only on hover pickable in Edit', async () => {
    expect(await press(await pointIn('h'), 'select')).toEqual({ hover: 'h', pressed: 'h' });
  });

  it('lets the pointer through to what is behind in Preview, and takes it again in Edit', async () => {
    await setMode('preview');
    try {
      expect(await hitAt(await pointIn('l'))).toBe('b');
      expect(await hitAt(await pointIn('t', 0.5, 0.5))).toBe('b');
      // The page's own handlers get the press, as on the website.
      await frame.evaluate(
        `window.clicked = ''; document.querySelector('.behind').addEventListener('click', () => (window.clicked = 'b'), { once: true })`
      );
      const at = await pointIn('l');
      await page.mouse.click(at.x, at.y);
      await expect.poll(() => frame.evaluate<string>('window.clicked')).toBe('b');
    } finally {
      await setMode('edit');
    }
    expect(await hitAt(await pointIn('l'))).toBe('l');
  });
});
