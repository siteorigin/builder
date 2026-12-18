/**
 * The app's tooltip (#2961), in a real browser with the editor's stylesheets and a fake clock: the hover delay and the
 * quick handoff between controls, keyboard focus and never a click or a touch, Escape closing only the tooltip, a
 * press, a menu of the control's own, a disabled control and its reason, the keys as each platform writes them, and a
 * screen reader hearing the control's name once.
 */
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://tooltip.test';
const renderer = (path: string) => JSON.stringify(resolve('src/renderer/src', path));

const ENTRY = [
  `import ${renderer('styles/index.css')};`,
  "import { createElement as h, Profiler, useState } from 'react';",
  "import { createRoot } from 'react-dom/client';",
  "import { createPortal, flushSync } from 'react-dom';",
  `import { Tooltip, TooltipProvider, TOOLTIP_DELAY, TOOLTIP_HANDOFF, pointerInFrame, untruncated } from ${renderer('components/Tooltip')};`,
  `import { Modal, useMenu } from ${renderer('components/ui')};`,
  `import { setState } from ${renderer('store')};`,
  'window.clicks = [];',
  // The preview's report of a hover on its page (canvas/useBridgeMessages).
  'window.pointerInFrame = pointerInFrame;',
  'window.TIMES = { delay: TOOLTIP_DELAY, handoff: TOOLTIP_HANDOFF };',
  'const button = (id, label, extra = {}) => h("button", { id, className: "icon-btn", "aria-label": label, onClick: () => window.clicks.push(id), ...extra }, label.slice(0, 1));',
  // A combobox keeps focus as its list opens (OptionSelect).
  'function Combo() {',
  '  const [expanded, setExpanded] = useState(false);',
  '  return h(Tooltip, { label: "Font" }, button("combo", "Font", { "aria-haspopup": "listbox", "aria-expanded": expanded, onKeyDown: (e) => { if (e.key === "ArrowDown") { e.preventDefault(); setExpanded(true); } } }));',
  '}',
  'const cut = { display: "block", width: "80px", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" };',
  // A name that is cut short only for now (the Inspector's headings).
  'function Flip() {',
  '  const [silent, setSilent] = useState(false);',
  '  window.setSilent = (on) => flushSync(() => setSilent(on));',
  '  return h(Tooltip, { label: "Flip", silent }, button("flip", "Flip"));',
  '}',
  // A seam that can be hidden under the keyboard's focus: its words go with it.
  'function Seam() {',
  '  const [shown, setShown] = useState(true);',
  '  return h(Tooltip, { state: shown ? "Drag to resize." : undefined }, h("div", { id: "seam", role: "separator", tabIndex: 0, style: { width: "6px", height: "30px", background: "gray" }, onKeyDown: (e) => { if (e.key === "Enter") setShown(false); } }));',
  '}',
  // A picker whose choice changes under keyboard focus: the long one is cut short, the next one fits.
  'function Swap() {',
  '  const [long, setLong] = useState(true);',
  '  const text = long ? "A long choice that is cut" : "Fits";',
  '  return h(Tooltip, { label: text, clipped: true }, h("span", { id: "swap", tabIndex: 0, onKeyDown: (e) => { if (e.key === "ArrowDown") { e.preventDefault(); setLong(false); } }, style: { display: "inline-block", width: "40px", flexShrink: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" } }, text));',
  '}',
  // A surface that a keyboard command puts out of sight, takes away, or opens a dialog over, under a still pointer (#6037).
  'function Surface() {',
  '  const [view, setView] = useState("shown");',
  '  const [dialog, setDialog] = useState(false);',
  '  window.setSurface = (next) => flushSync(() => setView(next));',
  '  window.setDialog = (on) => flushSync(() => setDialog(on));',
  '  return h("div", { style: { position: "fixed", right: "200px", top: "10px" } },',
  '    view !== "unmounted" && h("div", { hidden: view === "hidden", style: { visibility: view === "invisible" ? "hidden" : undefined } }, h(Tooltip, { label: "Close Content" }, view === "gone" ? h("span") : button("leave", "Close Content"))),',
  // A notice's button, outside the app's root: it stays live while a dialog is open.
  '    createPortal(h("div", { style: { position: "fixed", right: "10px", top: "10px", zIndex: 99999 } }, h(Tooltip, { label: "Dismiss" }, button("dismiss", "Dismiss"))), document.body),',
  '    dialog && h(Modal, { title: "Commands", onClose: () => setDialog(false) }, h(Tooltip, { label: "Clear search" }, button("clear", "Clear search")), button("after", "After")));',
  '}',
  // A field whose arrows highlight its options while the focus stays in it (Insert's search, #6831): the highlighted one
  // says its words at once, and the others stay silent until the pointer moves or presses again.
  'function Listbox() {',
  '  const [active, setActive] = useState(0);',
  '  const [keyed, setKeyed] = useState(false);',
  '  const [typing, setTyping] = useState(false);',
  '  const step = (e) => { if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return; e.preventDefault(); setActive((a) => Math.max(0, Math.min(2, a + (e.key === "ArrowDown" ? 1 : -1)))); setKeyed(true); };',
  '  return h("div", { style: { position: "fixed", left: "300px", top: "300px", width: "160px" } },',
  '    h("input", { id: "field", "aria-label": "Find", onFocus: () => setTyping(true), onBlur: () => setTyping(false), onKeyDown: step }),',
  '    ["One", "Two", "Three"].map((name, i) => h(Tooltip, { key: name, side: "right", state: name + " in words", show: typing && keyed && i === active, silent: typing && keyed && i !== active },',
  '      h("div", { id: "opt-" + i, role: "option", "aria-selected": i === active, style: { height: "24px" }, onMouseMove: () => { setKeyed(false); setActive(i); }, onMouseDown: (e) => { e.preventDefault(); setKeyed(false); } }, name))));',
  '}',
  'window.attachment = [];',
  'const attached = (el) => { window.attachment.push(el.id); return () => window.attachment.push("detached"); };',
  'function Fixture() {',
  '  const menu = useMenu();',
  '  return h("div", { id: "scroller", style: { height: "100vh", overflow: "auto" } },',
  '    h("div", { style: { display: "flex", gap: "6px", padding: "120px 200px", height: "200vh", alignItems: "flex-start" } },',
  '      h(Tooltip, { label: "Alpha" }, button("alpha", "Alpha", { ref: attached, "aria-describedby": "note" })),',
  '      h(Tooltip, { label: "Beta" }, button("beta", "Beta")),',
  '      h(Tooltip, { label: "Show or hide the sidebar", shortcut: "toggleSidebar" }, button("sidebar", "Show or hide the sidebar")),',
  '      h(Tooltip, { label: "Publish", state: "Nothing has changed since the last publish." }, button("publish", "Publish", { disabled: true, onKeyDown: () => window.clicks.push("publish-key"), onPointerDown: () => window.clicks.push("publish-down") })),',
  '      h(Tooltip, { label: "More" }, button("more", "More", { ...menu.triggerProps("more"), onClick: (e) => menu.openAt(e.currentTarget, [{ label: "One", onSelect: () => window.clicks.push("one") }], "More") })),',
  '      h("button", { id: "plain" }, "Plain"),',
  '      h(Combo),',
  '      h(Tooltip, { label: "Edit with AI", shortcut: "askAi" }, button("ai", "Edit with AI")),',
  '      h(Tooltip, { state: undefined }, button("quiet", "Quiet")),',
  '      h(Tooltip, { label: "Silent", silent: true }, button("silent", "Silent")),',
  '      h(Flip),',
  '      h(Surface),',
  '      h(Seam),',
  // A row that acts when pressed, with a tooltip over some of its text (History's rows).
  '      h("div", { id: "row", onClick: () => window.clicks.push("row") }, h(Tooltip, { label: "Full name of the row" }, h("span", { id: "row-text" }, "Full na…"))),',
  '      h("p", { id: "note" }, "Alpha’s own note")),',
  '    h("div", { style: { position: "absolute", top: "40px", left: "20px", display: "flex", gap: "6px", alignItems: "flex-start" } },',
  '      h(Tooltip, { label: "W".repeat(200) }, button("wide", "Wide")),',
  '      h(Tooltip, { label: "Bold", keys: "⌘B" }, button("bold", "Bold")),',
  '      h(Tooltip, { label: "Outdent", keys: "⇧Tab" }, button("outdent", "Outdent")),',
  // A control with visible words and no name of its own: what it does leads, beside its keys (the toolbar's Publish).
  '      h(Tooltip, { state: "Publish your website\\nWebsite changes not exported yet", keys: "⌘E" }, button("lead", "Publish")),',
  '      h(Tooltip, { label: "", state: "" }, button("bare", "Bare")),',
  '      h(Tooltip, { label: "A name much longer than its box, in a wrapper", skip: untruncated }, h("div", { id: "nested", style: { width: "80px" } }, h("span", { style: cut }, "A name much longer than its box, in a wrapper"))),',
  '      h(Tooltip, { label: "A name much longer than its box", skip: untruncated }, h("span", { id: "cut", style: cut }, "A name much longer than its box")),',
  '      h(Tooltip, { label: "Short", skip: untruncated }, h("span", { id: "whole", style: cut }, "Short"))),',
  // The controls of the #2970 cases, in a row of their own above the others.
  '    h("div", { style: { position: "absolute", top: "78px", left: "20px", display: "flex", gap: "6px", alignItems: "flex-start" } },',
  '      h(Swap),',
  // A disclosure that is open (a folded row) has no popup, so its tooltip stays.
  '      h(Tooltip, { label: "Hide subpages" }, button("fold", "Fold", { "aria-expanded": true })),',
  // A name the control cuts short shows whole; one that fits is not said again.
  '      h(Tooltip, { label: "A long name that is cut", clipped: true }, h("span", { id: "cutclip", tabIndex: 0, style: { display: "inline-block", width: "40px", flexShrink: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" } }, "A long name that is cut")),',
  '      h(Tooltip, { label: "Fits", clipped: true }, h("span", { id: "fits", tabIndex: 0, style: { display: "inline-block", width: "120px", flexShrink: 0, overflow: "hidden", whiteSpace: "nowrap" } }, "Fits")),',
  '      h(Tooltip, { label: "Fits too", clipped: true, state: "Switch page" }, h("span", { id: "fits-state", tabIndex: 0, style: { display: "inline-block", width: "120px", flexShrink: 0, overflow: "hidden", whiteSpace: "nowrap" } }, "Fits too")),',
  // A row that acts on a press, with a control inside it; a handle that keeps the press from Radix; a control with its own description.
  '      h("div", { id: "owner", onClick: () => window.clicks.push("owner"), style: { padding: "4px" } }, h(Tooltip, { label: "Inside a row" }, button("inrow", "Inside a row"))),',
  '      h(Tooltip, { label: "Drag", state: "Drag, or use the arrow keys" }, button("grip", "Drag", { onPointerDown: (e) => e.preventDefault() })),',
  '      h(Tooltip, { label: "Eye", state: "Hidden on tablet" }, button("eye", "Eye", { "aria-description": "Hidden on tablet. Show it." })),',
  // Rows named only by a part of their own words (the AI's conversation list): one cuts its title short, one shows it whole.
  '      h(Tooltip, { clipped: ".part" }, h("div", { id: "partcut", tabIndex: 0, style: { width: "40px" } }, h("span", { className: "part", style: { display: "block", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" } }, "A title that is cut short"))),',
  '      h(Tooltip, { clipped: ".part" }, h("div", { id: "partfits", tabIndex: 0, style: { width: "120px" } }, h("span", { className: "part", style: { display: "block", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" } }, "Fits")))),',
  // Beside the pane, out of the rows above.
  '    h("div", { style: { position: "fixed", right: "10px", bottom: "10px", display: "flex", gap: "6px" } },',
  // Nothing to say, and unavailable: it stays natively disabled, not kept focusable for a reason it has none of.
  '      h(Tooltip, { label: undefined }, button("quietoff", "Quiet off", { disabled: true }))),',
  // A pane beside the controls, scrolled on its own.
  '    h("div", { id: "side", style: { position: "fixed", left: "0", bottom: "0", width: "120px", height: "100px", overflow: "auto" } }, h("div", { style: { height: "1000px" } }, "Side")),',
  // The preview frame: the pointer's moves inside it never reach the window (#3762).
  '    h("iframe", { id: "frame", srcDoc: "<p>Page</p>", style: { position: "fixed", left: "700px", bottom: "10px", width: "200px", height: "100px", border: "0" } }),',
  '    h(Listbox),',
  '    menu.node);',
  '}',
  'const root = createRoot(document.getElementById("root"));',
  'window.mount = () => { flushSync(() => root.render(h(TooltipProvider, null, h(Fixture)))); document.activeElement?.blur?.(); };',
  'window.setAskAi = (askAi) => flushSync(() => setState({ settings: { shortcuts: { askAi } } }));',
  'window.active = () => { const el = document.activeElement; return { id: el?.id ?? "", visible: !!el?.matches(":focus-visible") }; };',
  // Resolves once the pane has said it scrolled, past every listener on the way.
  'window.scrollPane = (id) => new Promise((done) => { const el = document.getElementById(id); el.addEventListener("scroll", () => done(), { once: true }); el.scrollBy(0, 40); });',
  'window.keyLook = () => { const s = getComputedStyle(document.querySelector(".tip .tip-key")); return { border: s.borderTopStyle, font: s.fontSize }; };',
  'window.ink = (q) => getComputedStyle(document.querySelector(q)).color;',
  'window.redraw = (label, disabled = false) => {',
  '  const child = button("updated", label, { style: { position: "absolute", left: 320, top: 240 }, disabled, onClick: () => window.clicks.push(label) });',
  '  flushSync(() => root.render(h(TooltipProvider, null, h(Tooltip, { label }, child))));',
  '};',
  'window.mountOne = () => {',
  '  window.commits = 0;',
  '  const one = button("one", "One", { style: { position: "absolute", left: 320, top: 240 } });',
  '  const tree = h(Profiler, { id: "one", onRender: () => window.commits++ }, h(Tooltip, { label: "One" }, one));',
  '  flushSync(() => root.render(h(TooltipProvider, null, tree)));',
  '};',
  'window.unmount = () => flushSync(() => root.render(null));',
  // Stand-ins for the editor's Escape (deselect, leave a workspace), on the window as the editor's are, added after the
  // tooltip's module has loaded as the editor's are when it mounts.
  'window.escapes = 0;',
  'window.addEventListener("keydown", (e) => { if (e.key === "Escape") window.escapes++; }, true);',
  'window.addEventListener("keydown", (e) => { if (e.key === "Escape") window.escapes++; });'
].join('\n');

/** The preload bridge: every call answers nothing; the platform is the test's. */
const BRIDGE = `
  window.platform = 'darwin';
  const any = (path) => new Proxy(function () {}, {
    get: (_, key) => (key === 'then' || typeof key === 'symbol' ? undefined : key === 'platform' ? window.platform : any(path ? path + '.' + key : key)),
    apply: () => any('')
  });
  window.builder = any('');
`;

async function bundle(): Promise<{ script: string; styles: string }> {
  const out = (await build({
    configFile: false,
    logLevel: 'silent',
    resolve: {
      alias: Object.fromEntries(
        ['shared', 'engine', 'generator', 'pipeline', 'catalogue', 'agent', 'runtime'].map((n) => [`@${n}`, resolve('src', n)])
      )
    },
    define: { 'process.env.NODE_ENV': '"development"' },
    plugins: [
      {
        name: 'tooltip',
        enforce: 'pre',
        resolveId: (id) => (id === '\0entry' ? id : null),
        load: (id) => (id === '\0entry' ? ENTRY : null)
      }
    ],
    build: {
      write: false,
      minify: false,
      cssCodeSplit: false,
      rolldownOptions: { input: '\0entry', output: { format: 'iife', codeSplitting: false } }
    }
  })) as Rolldown.RolldownOutput | Rolldown.RolldownOutput[];
  const files = (Array.isArray(out) ? out[0] : out).output;
  const chunk = files.find((o) => o.type === 'chunk');
  if (!chunk || chunk.type !== 'chunk') throw new Error('the tooltip did not bundle');
  const styles = files.map((o) => (o.type === 'asset' && o.fileName.endsWith('.css') ? String(o.source) : '')).join('\n');
  return { script: chunk.code, styles };
}

type Win = {
  clicks: string[];
  escapes: number;
  platform: string;
  mount: () => void;
  unmount: () => void;
  setAskAi: (binding: string) => void;
  setSilent: (on: boolean) => void;
  setSurface: (view: 'shown' | 'hidden' | 'invisible' | 'gone' | 'unmounted') => void;
  setDialog: (on: boolean) => void;
  active: () => { id: string; visible: boolean };
  scrollPane: (id: string) => Promise<void>;
  keyLook: () => { border: string; font: string };
  ink: (selector: string) => string;
  TIMES: { delay: number; handoff: number };
  pointerInFrame: (at?: number) => void;
};

describe.skipIf(!browserInstalled)('the app tooltip', () => {
  let browser: Browser;
  let page: Page;
  let times: { delay: number; handoff: number };
  const errors: string[] = [];

  beforeAll(async () => {
    const [{ script, styles }] = await Promise.all([bundle(), chromium.launch().then((b) => (browser = b))]);
    const context = await browser.newContext({ viewport: { width: 1000, height: 600 }, hasTouch: true });
    page = await context.newPage();
    page.on('pageerror', (e) => errors.push(e.message));
    await page.route(`${SITE}/**`, (route) =>
      route.fulfill({
        contentType: 'text/html',
        body: `<!doctype html><html><head><style>${styles}</style></head><body><div id="root"></div></body></html>`
      })
    );
    await page.clock.install();
    await page.goto(SITE);
    await page.addScriptTag({ content: BRIDGE });
    await page.addScriptTag({ content: script });
    // Time moves only when a test moves it.
    await page.clock.pauseAt(Date.now() + 60_000);
    times = await page.evaluate(() => (globalThis as never as Win).TIMES);
  }, 120_000);

  afterAll(async () => {
    await browser?.close();
  });

  afterEach(() => {
    expect(errors).toEqual([]);
  });

  const win = <K extends keyof Win>(key: K) => page.evaluate((k) => (globalThis as never as Win)[k], key) as Promise<Win[K]>;
  const tip = () => page.locator('.tip');
  const activeId = async () => (await page.evaluate(() => (globalThis as never as Win).active())).id;
  const tipText = async () => ((await tip().count()) ? await tip().innerText() : null);
  const wait = (ms: number) => page.clock.runFor(ms);
  const centre = async (id: string) => {
    const b = (await page.locator(`#${id}`).boundingBox())!;
    return { x: b.x + b.width / 2, y: b.y + b.height / 2 };
  };
  const hover = async (id: string, steps = 4) => {
    const { x, y } = await centre(id);
    await page.mouse.move(x, y, { steps });
  };
  /** Pointer to a corner, then past the handoff, so the next tooltip waits for the full delay again. */
  const rest = async () => {
    await page.mouse.move(5, 5, { steps: 4 });
    await wait(times.handoff + 200);
  };

  beforeEach(async () => {
    await page.evaluate(() => {
      const w = globalThis as never as Win;
      w.platform = 'darwin';
      w.clicks = [];
      w.escapes = 0;
      w.unmount();
      w.setAskAi('Mod+J');
      w.mount();
    });
    await rest();
  });

  it('mounts a closed tooltip in one commit and positions it on the first keyboard focus', async () => {
    await page.evaluate('window.mountOne()');
    await wait(50);
    expect(await page.evaluate('window.commits')).toBe(1);
    await page.keyboard.press('Tab');
    await wait(80);
    expect(await activeId()).toBe('one');
    expect(await tipText()).toBe('One');
    const control = await centre('one');
    const box = (await tip().boundingBox())!;
    expect(Math.abs(box.x + box.width / 2 - control.x)).toBeLessThan(2);
    expect(box.y).toBeGreaterThan(control.y);
    await page.keyboard.press('Escape');
    await wait(40);
    expect(await tip().count()).toBe(0);
    expect(await activeId()).toBe('one');
  });

  it('uses the latest control, handler and label after a closed or open tooltip redraws', async () => {
    await page.evaluate('window.redraw("First")');
    await page.evaluate('window.redraw("Second")');
    const control = page.locator('#updated');
    expect(await control.getAttribute('aria-label')).toBe('Second');
    await page.evaluate('document.getElementById("updated").click()');
    expect(await win('clicks')).toEqual(['Second']);
    await hover('updated');
    await wait(times.delay + 100);
    expect(await tipText()).toBe('Second');
    await page.evaluate('window.redraw("Third")');
    await wait(50);
    expect(await tipText()).toBe('Third');
    await page.keyboard.press('Escape');
    await wait(50);
    await page.evaluate('window.redraw("Fourth",true)');
    expect(await control.getAttribute('aria-disabled')).toBe('true');
    await page.evaluate('document.getElementById("updated").click()');
    expect(await win('clicks')).toEqual(['Second']);
    await page.evaluate('window.redraw("Fifth")');
    await page.evaluate('document.getElementById("updated").click()');
    expect(await win('clicks')).toEqual(['Second', 'Fifth']);
  });

  it('keeps a stable control attached on redraw, and releases it once on removal', async () => {
    await page.evaluate('window.attachment.length = 0');
    await page.evaluate('window.mount()');
    await hover('alpha');
    await wait(times.delay + 50);
    expect(await tipText()).toBe('Alpha');
    await page.keyboard.press('Escape');
    await wait(40);
    expect(await tip().count()).toBe(0);
    expect(await page.evaluate('window.attachment')).toEqual([]);
    await page.evaluate('window.unmount()');
    expect(await page.evaluate('window.attachment')).toEqual(['detached']);
  });

  it('leaves a nameless unavailable button natively disabled', async () => {
    expect(await page.locator('#quietoff').getAttribute('aria-disabled')).toBeNull();
    expect(await page.locator('#quietoff').isDisabled()).toBe(true);
  });

  it('waits a short hover delay, about 350–400 ms', async () => {
    expect(times.delay).toBeGreaterThanOrEqual(350);
    expect(times.delay).toBeLessThanOrEqual(400);
    await hover('alpha');
    await wait(times.delay - 50);
    expect(await tip().count()).toBe(0);
    await wait(100);
    expect(await tipText()).toBe('Alpha');
    // Leaving before the delay is up shows nothing.
    await rest();
    expect(await tip().count()).toBe(0);
    await hover('beta');
    await wait(times.delay - 100);
    await page.mouse.move(5, 5, { steps: 4 });
    await wait(times.delay);
    expect(await tip().count()).toBe(0);
  });

  it('shows the next control’s at once, even after a single move straight across, and waits again after a pause', async () => {
    await hover('alpha');
    await wait(times.delay + 50);
    expect(await tipText()).toBe('Alpha');
    // One move from the middle of Alpha to the middle of Beta, and the pointer still.
    await hover('beta', 1);
    await wait(50);
    expect(await tipText()).toBe('Beta');
    await hover('sidebar');
    await wait(50);
    expect(await tipText()).toContain('Show or hide the sidebar');
    await rest();
    await hover('alpha');
    await wait(times.delay - 50);
    expect(await tip().count()).toBe(0);
  });

  it('can be moved onto and read, and stays while the pointer is on it or the control', async () => {
    await hover('alpha');
    await wait(times.delay + 50);
    const b = (await tip().boundingBox())!;
    await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2, { steps: 6 });
    await wait(2000);
    expect(await tipText()).toBe('Alpha');
    await hover('alpha');
    await wait(2000);
    expect(await tipText()).toBe('Alpha');
  });

  it('does not press what holds its control when the tooltip itself is clicked', async () => {
    await hover('row-text');
    await wait(times.delay + 50);
    expect(await tipText()).toBe('Full name of the row');
    await tip().click();
    expect(await win('clicks')).toEqual([]);
    // The control's own text still presses the row.
    await page.locator('#row-text').click();
    expect(await win('clicks')).toEqual(['row']);
  });

  it('shows on keyboard focus at once, and never on a click or a tap', async () => {
    await page.locator('#plain').focus();
    await page.keyboard.press('Shift+Tab');
    expect(await activeId()).toBe('more');
    expect(await tipText()).toBe('More');
    await page.keyboard.press('Shift+Tab');
    // Publish is unavailable and still reached, with its reason.
    expect(await tipText()).toBe('Publish\nNothing has changed since the last publish.');
    await page.keyboard.press('Tab');
    expect(await tipText()).toBe('More');
    // A click focuses Beta and shows nothing, however long the pointer stays.
    await rest();
    await page.locator('#beta').click();
    await wait(times.delay * 3);
    expect(await activeId()).toBe('beta');
    expect(await tip().count()).toBe(0);
    // A tap neither.
    await rest();
    await page.locator('#alpha').tap();
    await wait(times.delay * 3);
    expect(await win('clicks')).toEqual(['beta', 'alpha']);
    expect(await tip().count()).toBe(0);
  });

  it('shows no bubble for a control with nothing to say', async () => {
    await hover('quiet');
    await wait(times.delay * 3);
    expect(await tip().count()).toBe(0);
    await rest();
    await page.locator('#quiet').focus();
    await page.keyboard.press('Shift+Tab');
    await page.keyboard.press('Tab');
    expect(await activeId()).toBe('quiet');
    expect(await tip().count()).toBe(0);
  });

  it('keeps a keyboard-held tooltip when the pointer passes over a control with nothing to say', async () => {
    await page.locator('#alpha').focus();
    await page.keyboard.press('Tab');
    await page.keyboard.press('Shift+Tab');
    expect(await tipText()).toBe('Alpha');
    await hover('quiet');
    await wait(times.delay + 50);
    expect(await tipText()).toBe('Alpha');
  });

  it('closes when the control is pressed, and stays closed until the pointer comes back', async () => {
    await hover('alpha');
    await wait(times.delay + 50);
    expect(await tipText()).toBe('Alpha');
    await page.mouse.down();
    expect(await tip().count()).toBe(0);
    await page.mouse.up();
    await wait(times.delay * 3);
    expect(await tip().count()).toBe(0);
    // Pressed before the delay was up: nothing shows either.
    await rest();
    await hover('beta');
    await wait(100);
    await page.mouse.down();
    await page.mouse.up();
    await wait(times.delay * 3);
    expect(await tip().count()).toBe(0);
    // Pressed from the keyboard.
    await page.locator('#plain').focus();
    await page.keyboard.press('Shift+Tab');
    await page.keyboard.press('Shift+Tab');
    await page.keyboard.press('Shift+Tab');
    await page.keyboard.press('Shift+Tab');
    expect(await tipText()).toBe('Beta');
    await page.keyboard.press('Enter');
    expect(await tip().count()).toBe(0);
    expect(await win('clicks')).toEqual(['alpha', 'beta', 'beta']);
  });

  it('closes on Escape, which reaches nothing else, and the next Escape is the editor’s', async () => {
    await page.locator('#alpha').focus();
    await page.keyboard.press('Tab');
    await page.keyboard.press('Shift+Tab');
    expect(await tipText()).toBe('Alpha');
    await page.keyboard.press('Escape');
    expect(await tip().count()).toBe(0);
    expect(await activeId()).toBe('alpha');
    expect(await win('escapes')).toBe(0);
    await page.keyboard.press('Escape');
    expect(await win('escapes')).toBe(2);
    // Shown by hover, too, with focus elsewhere.
    await hover('beta');
    await wait(times.delay + 50);
    expect(await tipText()).toBe('Beta');
    await page.keyboard.press('Escape');
    expect(await tip().count()).toBe(0);
    expect(await win('escapes')).toBe(2);
    // Dismissed by Escape, a tooltip closes as any other does: past the handoff, the next waits the full delay.
    await rest();
    await hover('alpha');
    await wait(times.delay - 50);
    expect(await tip().count()).toBe(0);
    await wait(100);
    expect(await tipText()).toBe('Alpha');
    await page.keyboard.press('Escape');
    expect(await win('escapes')).toBe(2);
    // Dismissed, it stays so while the pointer rests on the control.
    await page.mouse.move((await centre('alpha')).x + 2, (await centre('alpha')).y, { steps: 2 });
    await wait(times.delay * 3);
    expect(await tip().count()).toBe(0);
  });

  it('shows the words of an option the arrows highlight at once, focus staying in its field, until Escape (#6831)', async () => {
    await page.locator('#field').focus();
    expect(await tip().count()).toBe(0);
    await page.keyboard.press('ArrowDown');
    expect(await tipText()).toBe('Two in words');
    expect(await activeId()).toBe('field');
    await page.keyboard.press('ArrowUp');
    expect(await tipText()).toBe('One in words');
    // Escape closes it and is the tooltip's alone; the highlight staying put brings nothing back.
    await page.keyboard.press('Escape');
    expect(await tip().count()).toBe(0);
    expect(await win('escapes')).toBe(0);
    await wait(times.delay * 2);
    expect(await tip().count()).toBe(0);
    // The next arrow shows the next option's.
    await page.keyboard.press('ArrowDown');
    expect(await tipText()).toBe('Two in words');
    // Leaving the field takes it down.
    await page.locator('#plain').focus();
    expect(await tip().count()).toBe(0);
  });

  it("keeps the highlighted option's words over a pointer resting on another, until the pointer moves again (#6831)", async () => {
    await page.locator('#field').focus();
    // The pointer's wait starts on One, then the arrows move on before it is up.
    await hover('opt-0');
    await wait(times.delay - 100);
    await page.keyboard.press('ArrowDown');
    expect(await tipText()).toBe('Two in words');
    await wait(times.delay * 3);
    expect(await tipText()).toBe('Two in words');
    // Moving again hands the list back to the pointer: Three's words show as a hover's do.
    await hover('opt-2');
    await wait(times.delay + 50);
    expect(await tipText()).toBe('Three in words');
  });

  it('closes on scroll', async () => {
    await hover('alpha');
    await wait(times.delay + 50);
    expect(await tipText()).toBe('Alpha');
    const scrolled = page.evaluate((id) => (globalThis as never as Win).scrollPane(id), 'scroller');
    await wait(20);
    await scrolled;
    expect(await tip().count()).toBe(0);
  });

  it('closes when the pointer goes straight from the control into a frame', async () => {
    await hover('alpha');
    await wait(times.delay + 50);
    expect(await tipText()).toBe('Alpha');
    // One move into the frame: the window hears nothing more from the pointer.
    await hover('frame', 1);
    await wait(times.delay * 3);
    expect(await tip().count()).toBe(0);
  });

  it('stays for a pointer that only crosses a frame on its way to the bubble', async () => {
    await hover('alpha');
    await wait(times.delay + 50);
    const b = (await tip().boundingBox())!;
    const bubble = () => page.mouse.move(b.x + b.width / 2, b.y + b.height / 2);
    await hover('frame', 1);
    await wait(60);
    await bubble();
    expect(await tipText()).toBe('Alpha');
    // Each crossing waits afresh: the first one's wait is over once the pointer is back.
    await wait(10);
    await hover('frame', 1);
    await wait(100);
    await bubble();
    await wait(times.delay * 3);
    expect(await tipText()).toBe('Alpha');
  });

  it('closes for the page’s report of a hover while the pointer is in its frame, and not once it is back', async () => {
    // Resting on the page, the pointer leaves the keyboard's tooltip where it is: the page then reports a hover.
    await hover('frame');
    await page.locator('#alpha').focus();
    await page.keyboard.press('Tab');
    expect(await tipText()).toBe('Beta');
    await wait(times.delay * 3);
    expect(await tipText()).toBe('Beta');
    await page.evaluate(() => (globalThis as never as Win).pointerInFrame());
    await wait(times.delay);
    expect(await tip().count()).toBe(0);
    // A report that comes once the pointer is back on the window's controls closes nothing, nor one made before it came back.
    await page.mouse.move(600, 500, { steps: 4 });
    await page.keyboard.press('Shift+Tab');
    await page.keyboard.press('Tab');
    expect(await tipText()).toBe('Beta');
    await page.evaluate(() => (globalThis as never as Win).pointerInFrame());
    await page.evaluate(() => (globalThis as never as Win).pointerInFrame(1));
    await wait(times.delay);
    expect(await tipText()).toBe('Beta');
    // One the page made since says the pointer is on it, though the window never heard it go in (a frame drawn under a still pointer).
    await page.evaluate(() => (globalThis as never as Win).pointerInFrame(Number.MAX_SAFE_INTEGER));
    await wait(times.delay);
    expect(await tip().count()).toBe(0);
  });

  it('closes when the window loses focus', async () => {
    // Held by the keyboard's focus, it still gives way when the window loses focus (to the frame, or another app).
    await page.locator('#alpha').focus();
    await page.keyboard.press('Tab');
    expect(await tipText()).toBe('Beta');
    await page.evaluate('window.dispatchEvent(new FocusEvent("blur"))');
    await wait(50);
    expect(await tip().count()).toBe(0);
  });

  it('closes when the control opens its menu, and stays closed when the menu hands focus back', async () => {
    await page.locator('#plain').focus();
    await page.keyboard.press('Shift+Tab');
    expect(await tipText()).toBe('More');
    await page.keyboard.press('Enter');
    await wait(20);
    expect(await page.getByRole('menu', { name: 'More' }).count()).toBe(1);
    expect(await tip().count()).toBe(0);
    await page.keyboard.press('Escape');
    await wait(50);
    expect(await page.getByRole('menu').count()).toBe(0);
    expect(await activeId()).toBe('more');
    await wait(times.delay * 3);
    expect(await tip().count()).toBe(0);
    // The person moving on and back reads it again.
    await page.keyboard.press('Tab');
    await page.keyboard.press('Shift+Tab');
    expect(await tipText()).toBe('More');
    // Opened by the pointer.
    await page.keyboard.press('Tab');
    await rest();
    await hover('more');
    await wait(times.delay + 50);
    expect(await tipText()).toBe('More');
    await page.mouse.down();
    await page.mouse.up();
    await wait(20);
    expect(await page.getByRole('menu', { name: 'More' }).count()).toBe(1);
    await wait(times.delay * 3);
    expect(await tip().count()).toBe(0);
    await page.keyboard.press('Escape');
    await wait(50);
  });

  it('closes a tooltip whose last words go while it is open, and shows none for a control with nothing to say', async () => {
    await page.keyboard.press('Tab');
    await page.locator('#seam').focus();
    await wait(times.delay + 50);
    expect(await tipText()).toBe('Drag to resize.');
    await page.keyboard.press('Enter');
    await wait(50);
    expect(await tip().count()).toBe(0);
    expect(await activeId()).toBe('seam');
    // Nothing to say: neither the pointer nor the keyboard opens an empty bubble.
    await rest();
    await hover('seam');
    await wait(times.delay + 50);
    expect(await tip().count()).toBe(0);
    await page.keyboard.press('Escape');
    expect(await win('escapes')).toBe(2);
  });

  it('keeps a disabled control reachable, its reason shown and described, and pressing it does nothing', async () => {
    const publish = page.locator('#publish');
    expect(await publish.getAttribute('disabled')).toBeNull();
    expect(await publish.getAttribute('aria-disabled')).toBe('true');
    expect(await publish.getAttribute('aria-description')).toBe('Nothing has changed since the last publish.');
    await hover('publish');
    await wait(times.delay + 50);
    expect(await tipText()).toBe('Publish\nNothing has changed since the last publish.');
    // A press held from before the delay shows nothing, as on any control.
    await rest();
    await hover('publish');
    await wait(100);
    await page.mouse.down();
    await wait(times.delay * 3);
    expect(await tip().count()).toBe(0);
    await page.mouse.up();
    await rest();
    await hover('publish');
    await wait(times.delay + 50);
    // Playwright waits for an aria-disabled control to be enabled before clicking it: the pointer presses it here.
    await page.mouse.down();
    await page.mouse.up();
    await publish.focus();
    await page.keyboard.press('Enter');
    await page.keyboard.press('Space');
    // Neither does any other press of its own.
    expect(await win('clicks')).toEqual([]);
  });

  it('gives a screen reader the control’s name once, the shortcut as aria-keyshortcuts and the state as its description', async () => {
    await page.locator('#sidebar').focus();
    await page.keyboard.press('Tab');
    await page.keyboard.press('Shift+Tab');
    expect(await tipText()).toBe('Show or hide the sidebar\n⌘\\');
    const sidebar = page.locator('#sidebar');
    // Nothing points at the bubble, which is hidden from assistive technology: it says what the control already does.
    expect(await sidebar.getAttribute('aria-describedby')).toBeNull();
    expect(await tip().getAttribute('aria-hidden')).toBe('true');
    expect(await sidebar.getAttribute('aria-keyshortcuts')).toBe('Meta+\\');
    expect(await page.getByRole('button', { name: 'Show or hide the sidebar', exact: true }).count()).toBe(1);
    expect(await page.getByRole('tooltip').count()).toBe(0);
    expect(await page.locator('#alpha').getAttribute('aria-description')).toBeNull();
    // A control's own description is kept, and nothing of the tooltip's is added to it, open or not.
    expect(await page.locator('#alpha').getAttribute('aria-describedby')).toBe('note');
    await page.locator('#alpha').focus();
    await page.keyboard.press('Tab');
    await page.keyboard.press('Shift+Tab');
    expect(await tipText()).toBe('Alpha');
    expect(await page.locator('#alpha').getAttribute('aria-describedby')).toBe('note');
    expect(await page.locator('[title]').count()).toBe(0);
  });

  it.each([
    ['darwin', '⌘\\', 'Meta+\\'],
    ['win32', 'Ctrl+\\', 'Control+\\'],
    ['linux', 'Ctrl+\\', 'Control+\\']
  ])('writes the keys as %s does, as keycaps', async (platform, cap, aria) => {
    await page.evaluate((p) => {
      const w = globalThis as never as Win;
      w.platform = p;
      w.unmount();
      w.mount();
    }, platform);
    await hover('sidebar');
    await wait(times.delay + 50);
    expect(await page.locator('.tip .tip-key').allInnerTexts()).toEqual([cap]);
    expect(await page.locator('#sidebar').getAttribute('aria-keyshortcuts')).toBe(aria);
    // The cap reads as a key: bordered, on the bubble's own face.
    const look = await page.evaluate(() => (globalThis as never as Win).keyLook());
    expect(look).toEqual({ border: 'solid', font: '11px' });
  });

  it('leads with what a nameless control does, its keys beside that line and any further line muted under it', async () => {
    await hover('lead');
    await wait(times.delay + 50);
    const main = page.locator('.tip .tip-main');
    expect(await page.locator('.tip .tip-name').count()).toBe(0);
    expect(await main.locator('.tip-lead').count()).toBe(1);
    expect(await main.locator('.tip-key').allInnerTexts()).toEqual(['⌘E']);
    expect(await page.locator('.tip .tip-state').count()).toBe(1);
    expect(await page.locator('.tip .tip-lead .tip-more').innerText()).toBe('Website changes not exported yet');
    // The keys sit on the lead's first line, after it: never on a row of their own above the words.
    const [lead, key] = await Promise.all([main.locator('.tip-lead').boundingBox(), main.locator('.tip-key').boundingBox()]);
    expect(key!.y).toBeLessThan(lead!.y + 16);
    expect(key!.x).toBeGreaterThan(lead!.x + 40);
    // The first line in the bubble's full ink, the rest muted.
    const [first, more] = await page.evaluate(() => ['.tip .tip-lead', '.tip .tip-more'].map((q) => (globalThis as never as Win).ink(q)));
    expect(first).not.toBe(more);
  });

  it('stays on screen, clear of the control', async () => {
    // Publish's long reason, by the window's right edge.
    const right = (await page.locator('#publish').boundingBox())!;
    const width = Math.ceil(right.x + right.width + 20);
    await page.setViewportSize({ width, height: 600 });
    try {
      await hover('publish');
      await wait(times.delay + 50);
      const [t, b] = await Promise.all([tip().boundingBox(), page.locator('#publish').boundingBox()]);
      expect(t!.width).toBeGreaterThan(100);
      expect(t!.x).toBeGreaterThanOrEqual(8);
      expect(t!.x + t!.width).toBeLessThanOrEqual(width - 8 + 0.5);
      // Below it by default, not over it.
      expect(t!.y).toBeGreaterThanOrEqual(b!.y + b!.height);
    } finally {
      await page.setViewportSize({ width: 1000, height: 600 });
    }
  });
  it('shows nothing while it is silent, on hover or on keyboard focus', async () => {
    await hover('silent');
    await wait(times.delay * 2);
    expect(await tip().count()).toBe(0);
    // It never started the handoff: after a pause the next control waits its full delay.
    await rest();
    await hover('alpha');
    await wait(times.delay - 50);
    expect(await tip().count()).toBe(0);
    await wait(100);
    expect(await tipText()).toBe('Alpha');
    await rest();
    await page.locator('#quiet').focus();
    await page.keyboard.press('Tab');
    expect(await activeId()).toBe('silent');
    await wait(times.delay);
    expect(await tip().count()).toBe(0);
  });

  it('closes when it goes silent while shown, and leaves Escape to the editor', async () => {
    await page.locator('#silent').focus();
    await page.keyboard.press('Tab');
    expect(await activeId()).toBe('flip');
    expect(await tipText()).toBe('Flip');
    await page.evaluate(() => (globalThis as never as Win).setSilent(true));
    expect(await tip().count()).toBe(0);
    await page.keyboard.press('Escape');
    expect(await win('escapes')).toBe(2);
    // The next hover or focus shows nothing while it stays silent; it speaks again when it is not.
    await page.evaluate(() => (globalThis as never as Win).setSilent(false));
    await rest();
    await hover('flip');
    await wait(times.delay + 50);
    expect(await tipText()).toBe('Flip');
  });

  it('shows nothing when focus comes another way than the keyboard', async () => {
    await page.locator('#plain').click();
    await page.evaluate(() =>
      (globalThis as never as { document: { getElementById: (id: string) => { focus: () => void } } }).document
        .getElementById('beta')
        .focus()
    );
    expect(await page.evaluate(() => (globalThis as never as Win).active())).toEqual({ id: 'beta', visible: false });
    await wait(times.delay * 3);
    expect(await tip().count()).toBe(0);
  });

  it('shows nothing for a press held past the delay, until the pointer leaves and comes back', async () => {
    await hover('alpha');
    await wait(100);
    await page.mouse.down();
    await wait(times.delay * 3);
    expect(await tip().count()).toBe(0);
    await page.mouse.up();
    await wait(times.delay * 3);
    expect(await tip().count()).toBe(0);
    await rest();
    await hover('alpha');
    await wait(times.delay + 50);
    expect(await tipText()).toBe('Alpha');
  });

  it('hands over even when the single move lands by the next control’s edge', async () => {
    await hover('alpha');
    await wait(times.delay + 50);
    expect(await tipText()).toBe('Alpha');
    const b = (await page.locator('#beta').boundingBox())!;
    await page.mouse.move(b.x + b.width - 4, b.y + 3, { steps: 1 });
    await wait(50);
    expect(await tipText()).toBe('Beta');
  });

  it('stays while the keyboard’s focus is on the control, whatever the pointer does, until Escape', async () => {
    await page.locator('#alpha').focus();
    await page.keyboard.press('Tab');
    await page.keyboard.press('Shift+Tab');
    expect(await tipText()).toBe('Alpha');
    await hover('alpha');
    await wait(100);
    await page.mouse.move(600, 500, { steps: 6 });
    await wait(times.delay * 3);
    expect(await tipText()).toBe('Alpha');
    await page.keyboard.press('Escape');
    expect(await tip().count()).toBe(0);
    expect(await win('escapes')).toBe(0);
  });

  it('closes when a pane beside the control scrolls, but not for the scroll that brought the control into view', async () => {
    await page.locator('#alpha').focus();
    await page.keyboard.press('Tab');
    await page.keyboard.press('Shift+Tab');
    expect(await tipText()).toBe('Alpha');
    const scrolled = page.evaluate((id) => (globalThis as never as Win).scrollPane(id), 'side');
    await wait(20);
    await scrolled;
    expect(await tipText()).toBe('Alpha');
    await wait(300);
    const again = page.evaluate((id) => (globalThis as never as Win).scrollPane(id), 'side');
    await wait(20);
    await again;
    expect(await tip().count()).toBe(0);
  });

  it('closes when the control opens a list and keeps focus, and shows nothing while it is open', async () => {
    await page.locator('#plain').focus();
    await page.keyboard.press('Tab');
    expect(await activeId()).toBe('combo');
    expect(await tipText()).toBe('Font');
    await page.keyboard.press('ArrowDown');
    await expect.poll(() => tip().count()).toBe(0);
    expect(await page.locator('#combo').getAttribute('aria-expanded')).toBe('true');
    await hover('combo');
    await wait(times.delay * 3);
    expect(await tip().count()).toBe(0);
  });

  it('names Edit with AI’s key as it is set now', async () => {
    await hover('ai');
    await wait(times.delay + 50);
    expect(await page.locator('.tip .tip-key').allInnerTexts()).toEqual(['⌘J']);
    await page.evaluate(() => (globalThis as never as Win).setAskAi('Mod+Shift+L'));
    expect(await page.locator('.tip .tip-key').allInnerTexts()).toEqual(['⇧⌘L']);
    expect(await page.locator('#ai').getAttribute('aria-keyshortcuts')).toBe('Meta+Shift+L');
  });
  it('names a key the lists do not have, as each platform writes it', async () => {
    await hover('bold');
    await wait(times.delay + 50);
    expect(await tipText()).toBe('Bold\n⌘B');
    expect(await page.locator('#bold').getAttribute('aria-keyshortcuts')).toBe('Meta+B');
    await page.evaluate(() => {
      const w = globalThis as never as Win;
      w.platform = 'win32';
      w.unmount();
      w.mount();
    });
    await rest();
    await hover('outdent');
    await wait(times.delay + 50);
    expect(await tipText()).toBe('Outdent\nShift+Tab');
    expect(await page.locator('#outdent').getAttribute('aria-keyshortcuts')).toBe('Shift+Tab');
    await rest();
    // ⌘ is Ctrl away from a Mac.
    await hover('bold');
    await wait(times.delay + 50);
    expect(await tipText()).toBe('Bold\nCtrl+B');
    expect(await page.locator('#bold').getAttribute('aria-keyshortcuts')).toBe('Control+B');
  });

  it('wraps a name with no break in it inside the bubble', async () => {
    await hover('wide');
    await wait(times.delay + 50);
    const box = await tip().evaluate((el) => {
      const e = el as unknown as { getBoundingClientRect(): { width: number }; scrollWidth: number; clientWidth: number };
      return { width: e.getBoundingClientRect().width, cut: e.scrollWidth > e.clientWidth };
    });
    expect(box.width).toBeLessThanOrEqual(280);
    expect(box.cut).toBe(false);
  });

  it('opens nothing for a control with nothing to say', async () => {
    await hover('bare');
    await wait(times.delay + 50);
    expect(await tip().count()).toBe(0);
    await page.locator('#alpha').focus();
    await page.keyboard.press('Tab');
    await page.keyboard.press('Shift+Tab');
    await page.locator('#bare').focus();
    await page.keyboard.press('Tab');
    await page.keyboard.press('Shift+Tab');
    expect(await tip().count()).toBe(0);
  });

  it('leaves its delay alone when it shows nothing, so the next control waits its own', async () => {
    await hover('whole');
    await wait(times.delay + 50);
    await rest();
    await hover('alpha');
    await wait(50);
    expect(await tip().count()).toBe(0);
    await wait(times.delay);
    expect(await tipText()).toBe('Alpha');
  });

  it('shows a cut-short name in full, and nothing for one that shows whole', async () => {
    await hover('whole');
    await wait(times.delay + 50);
    expect(await tip().count()).toBe(0);
    await rest();
    await hover('cut');
    await wait(times.delay + 50);
    expect(await tipText()).toBe('A name much longer than its box');
    // The cut-short part may be inside the control.
    await rest();
    await hover('nested');
    await wait(times.delay + 50);
    expect(await tipText()).toBe('A name much longer than its box, in a wrapper');
  });

  it('keeps its tooltip on a disclosure that is open, and shows a cut name only while it is cut', async () => {
    await hover('fold');
    await wait(times.delay + 50);
    expect(await tipText()).toBe('Hide subpages');
    await rest();
    await hover('cutclip');
    await wait(times.delay + 50);
    expect(await tipText()).toBe('A long name that is cut');
    await rest();
    // It fits: the name is not repeated.
    await hover('fits');
    await wait(times.delay * 2);
    expect(await tip().count()).toBe(0);
    // With a state line of its own, only that shows.
    await rest();
    await hover('fits-state');
    await wait(times.delay + 50);
    expect(await tipText()).toBe('Switch page');
    await rest();
    // Nothing to say, nothing shown, and the control is left alone.
    await hover('quiet');
    await wait(times.delay * 2);
    expect(await tip().count()).toBe(0);
    expect(await page.locator('#quiet').getAttribute('aria-description')).toBeNull();
  });

  it('says a part cut short whole for a control with no name of its own, from the keyboard too, and nothing when it fits', async () => {
    await page.locator('#eye').focus();
    await page.keyboard.press('Tab');
    expect(await activeId()).toBe('partcut');
    expect(await tipText()).toBe('A title that is cut short');
    await page.keyboard.press('Tab');
    expect(await activeId()).toBe('partfits');
    await wait(times.delay * 2);
    expect(await tip().count()).toBe(0);
    await rest();
    await hover('partcut');
    await wait(times.delay + 50);
    expect(await tipText()).toBe('A title that is cut short');
    await rest();
    await hover('partfits');
    await wait(times.delay * 2);
    expect(await tip().count()).toBe(0);
  });

  it('takes the bubble down when what is cut short is changed, under focus, to something that fits', async () => {
    await page.locator('#swap').focus();
    await page.keyboard.press('Shift+Tab');
    await page.keyboard.press('Tab');
    expect(await tipText()).toBe('A long choice that is cut');
    await page.keyboard.press('ArrowDown');
    await expect.poll(() => tip().count()).toBe(0);
  });

  it('is not a press on the row it stands over: clicking the bubble reaches nothing behind it', async () => {
    await hover('inrow');
    await wait(times.delay + 50);
    expect(await tipText()).toBe('Inside a row');
    const b = (await tip().boundingBox())!;
    const at = { x: b.x + b.width / 2, y: b.y + b.height / 2 };
    await page.mouse.move(at.x, at.y, { steps: 3 });
    // Still up, and under the pointer, when it is pressed.
    expect(await tip().count()).toBe(1);
    expect(await page.evaluate<boolean>(`!!document.elementFromPoint(${at.x}, ${at.y})?.closest('.tip')`)).toBe(true);
    await page.mouse.down();
    await page.mouse.up();
    expect(await page.evaluate(() => (globalThis as never as Win).clicks)).toEqual([]);
  });

  it('opens over nothing while a button is held down elsewhere, as in a drag', async () => {
    await hover('plain');
    await page.mouse.down();
    await hover('alpha');
    await wait(times.delay * 2);
    expect(await tip().count()).toBe(0);
    await page.mouse.up();
    await rest();
    await hover('alpha');
    await wait(times.delay + 50);
    expect(await tipText()).toBe('Alpha');
  });

  it('closes on a press even where the control keeps the press from Radix, so Escape then reaches the editor', async () => {
    await hover('grip');
    await wait(times.delay + 50);
    expect(await tipText()).toContain('Drag');
    await page.mouse.down();
    expect(await tip().count()).toBe(0);
    await page.mouse.up();
    await page.keyboard.press('Escape');
    // Heard by both of the editor's stand-in listeners.
    expect(await page.evaluate(() => (globalThis as never as Win).escapes)).toBe(2);
  });

  it('keeps a control’s own description rather than writing its state over it', async () => {
    await hover('eye');
    await wait(times.delay + 50);
    expect(await page.locator('.tip .tip-state').innerText()).toBe('Hidden on tablet');
    expect(await page.locator('#eye').getAttribute('aria-description')).toBe('Hidden on tablet. Show it.');
  });

  it('keeps a later keyboard-held tooltip after the control was pressed from the keyboard', async () => {
    await page.locator('#alpha').focus();
    await page.keyboard.press('Tab');
    expect(await tipText()).toBe('Beta');
    await page.keyboard.press('Enter');
    expect(await tip().count()).toBe(0);
    await page.keyboard.press('Tab');
    await page.keyboard.press('Shift+Tab');
    expect(await tipText()).toBe('Beta');
    await hover('beta');
    await wait(100);
    await page.mouse.move(600, 500, { steps: 6 });
    await wait(times.delay * 3);
    expect(await tipText()).toBe('Beta');
  });

  const setSurface = (view: 'shown' | 'hidden' | 'invisible' | 'gone' | 'unmounted') =>
    page.evaluate((v) => (globalThis as never as Win).setSurface(v), view);
  const setDialog = (on: boolean) => page.evaluate((v) => (globalThis as never as Win).setDialog(v), on);
  /** Keyboard focus on the surface's control, from the one before it. */
  const tabToLeave = async () => {
    await page.locator('#flip').focus();
    await page.keyboard.press('Tab');
    expect(await activeId()).toBe('leave');
  };

  it.each(['hover', 'keyboard'] as const)('closes when a dialog opens over its control, shown by %s', async (by) => {
    if (by === 'hover') await hover('leave');
    else await tabToLeave();
    await wait(times.delay + 50);
    expect(await tipText()).toBe('Close Content');
    await setDialog(true);
    await expect.poll(() => tip().count()).toBe(0);
    await wait(times.delay * 2);
    expect(await tip().count()).toBe(0);
    // The dialog's own controls keep theirs.
    await page.locator('#after').focus();
    await page.keyboard.press('Shift+Tab');
    expect(await activeId()).toBe('clear');
    expect(await tipText()).toBe('Clear search');
  });

  it('closes a notice’s tooltip when a dialog opens, and shows it again once the person goes back to it', async () => {
    await hover('dismiss');
    await wait(times.delay + 50);
    expect(await tipText()).toBe('Dismiss');
    await setDialog(true);
    await expect.poll(() => tip().count()).toBe(0);
    await wait(times.delay * 2);
    expect(await tip().count()).toBe(0);
    await rest();
    await hover('dismiss');
    await wait(times.delay + 50);
    expect(await tipText()).toBe('Dismiss');
  });

  it('shows nothing over a dialog that opens during the hover delay', async () => {
    await hover('leave');
    await wait(times.delay - 100);
    await setDialog(true);
    await wait(times.delay * 2);
    expect(await tip().count()).toBe(0);
    // Called off, not turned away as it opened: the next control still waits its own delay.
    await setDialog(false);
    await rest();
    await hover('alpha');
    await wait(times.delay - 50);
    expect(await tip().count()).toBe(0);
    await wait(100);
    expect(await tipText()).toBe('Alpha');
  });

  it.each([
    ['hidden', 'hover'],
    ['hidden', 'keyboard'],
    ['invisible', 'hover'],
    ['gone', 'hover'],
    ['gone', 'keyboard'],
    ['unmounted', 'hover']
  ] as const)('closes when its control is %s under a still pointer, shown by %s', async (view, by) => {
    if (by === 'hover') await hover('leave');
    else await tabToLeave();
    await wait(times.delay + 50);
    expect(await tipText()).toBe('Close Content');
    await setSurface(view);
    await expect.poll(() => tip().count()).toBe(0);
    // Back on screen, it does not bring its tooltip back by itself.
    await page.mouse.move(5, 5);
    await setSurface('shown');
    await wait(times.delay * 2);
    expect(await tip().count()).toBe(0);
    await hover('alpha');
    await wait(times.delay - 50);
    expect(await tip().count()).toBe(0);
  });
});
