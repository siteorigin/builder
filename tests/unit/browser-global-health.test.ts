/**
 * A code component that touches window, document or localStorage while its page renders on the server saves with a
 * warning, and then stays in Project health until its code no longer does (#2823): the site cannot be prerendered
 * while it does.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createStarterState } from '@catalogue/starters';
import { ProjectSession, browserGlobalDiagnostics } from '../../src/main/project/session';
import { BROWSER_GLOBAL_MESSAGE, browserGlobalLine, checkSvelteSource } from '../../src/main/codecheck';

const dirs: string[] = [];
const sessions: ProjectSession[] = [];
afterEach(async () => {
  for (const s of sessions.splice(0)) await s.close().catch(() => undefined);
  dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true }));
});

async function make() {
  const dir = mkdtempSync(join(tmpdir(), 'so-browser-global-'));
  dirs.push(dir);
  const s = await ProjectSession.create(dir, createStarterState('business', 'Persist', false));
  sessions.push(s);
  return { dir, s };
}

const script = (body: string, markup = '<p>Viewport width: {width}</p>') => `<script>\n${body}\n</script>\n${markup}\n`;
const TOP_LEVEL = script('\tlet width = window.innerWidth;');
const flagged = (s: ProjectSession, id: string) =>
  s.diagnostics().filter((d) => d.code === 'CODE_BROWSER_GLOBAL' && d.owner?.kind === 'component' && d.owner.id === id);

describe('browser-only objects in a saved code component', () => {
  it('stays in Project health after the save, named with the component, and survives reopening', async () => {
    const { dir, s } = await make();
    const made = await s.apply(
      { operations: [{ type: 'component.createCode', name: 'ViewportWidth', source: TOP_LEVEL }] },
      { label: 'x' }
    );
    expect(made.ok).toBe(true);
    const id = made.results![0].definitionId as string;
    const [d] = flagged(s, id);
    expect(d).toMatchObject({ severity: 'warning', owner: { kind: 'component', id } });
    // Project health lists it under the component, which it opens with its name.
    expect(d.message).toMatch(/^ViewportWidth: .*line 2.*cannot be prerendered/);
    await s.close();
    sessions.splice(sessions.indexOf(s), 1);
    const again = await ProjectSession.open(dir, 'test');
    sessions.push(again);
    expect(flagged(again, id)).toEqual([d]);
  });

  it.each([
    ['document', script('\tconst title = document.title;', '<p>{title}</p>')],
    ['localStorage', script("\tconst saved = localStorage.getItem('x');", '<p>{saved}</p>')],
    ['the markup', '<p>{window.innerWidth}</p>\n'],
    ['a function called where it is written', script('\tconst width = (() => window.innerWidth)();')],
    ['$derived.by', script('\tconst width = $derived.by(() => window.innerWidth);')],
    [
      'a test that does not keep it to the browser',
      script("\tlet width = 0;\n\tif (typeof window !== 'object') width = window.innerWidth;")
    ],
    ['a binding the server reads', script('\tlet x = 1;', '<input bind:value={window.name} />')],
    [
      'a compound test the server can fail',
      script("\tlet enabled = false;\n\tconst width = (typeof window === 'undefined' && enabled) || window.innerWidth;")
    ],
    ['a test of its own browser', script('\tconst browser = true;\n\tconst width = !browser ? 0 : window.innerWidth;')],
    ['a typeof navigator test, which Node.js passes', script("\tconst width = typeof navigator === 'undefined' ? 0 : window.innerWidth;")],
    [
      'code beside a function that names its parameter window',
      script(
        '\tfunction measure(window) {\n\t\treturn window.innerWidth;\n\t}\n\tconst width = window.innerWidth + measure({ innerWidth: 1 });'
      )
    ]
  ])('is found in %s', async (_, source) => {
    const { s } = await make();
    const made = await s.apply({ operations: [{ type: 'component.createCode', name: 'Probe', source }] }, { label: 'x' });
    expect(made.ok).toBe(true);
    expect(flagged(s, made.results![0].definitionId as string)).toHaveLength(1);
  });

  it.each([
    [
      'onMount',
      script("\timport { onMount } from 'svelte';\n\tlet width = $state(0);\n\tonMount(() => {\n\t\twidth = window.innerWidth;\n\t});")
    ],
    ['$effect', script('\tlet width = $state(0);\n\t$effect(() => {\n\t\twidth = window.innerWidth;\n\t});')],
    ['a typeof window guard', script("\tlet width = typeof window !== 'undefined' ? window.innerWidth : 0;")],
    ['an if guard', script("\tlet width = 0;\n\tif (typeof window !== 'undefined') width = window.innerWidth;")],
    ['an event handler', script('\tlet width = $state(0);', '<button onclick={() => (width = window.innerWidth)}>{width}</button>')],
    ['the server arm of a typeof window test', script("\tlet width = typeof window === 'undefined' ? 0 : window.innerWidth;")],
    ['a typeof window && guard', script("\tlet width = typeof window !== 'undefined' && window.innerWidth;")],
    ["SvelteKit's browser", script("\timport { browser } from '$app/env';\n\tconst width = browser ? window.innerWidth : 0;")]
  ])('clears once the code uses it inside %s', async (_, source) => {
    const { s } = await make();
    const made = await s.apply(
      { operations: [{ type: 'component.createCode', name: 'ViewportWidth', source: TOP_LEVEL }] },
      { label: 'x' }
    );
    const id = made.results![0].definitionId as string;
    expect(flagged(s, id)).toHaveLength(1);
    const fixed = await s.apply({ operations: [{ type: 'component.updateSource', definitionId: id, source }] }, { label: 'x' });
    expect(fixed.ok).toBe(true);
    expect(flagged(s, id)).toEqual([]);
    // And comes back when the code touches it again.
    expect(
      (await s.apply({ operations: [{ type: 'component.updateSource', definitionId: id, source: TOP_LEVEL }] }, { label: 'x' })).ok
    ).toBe(true);
    expect(flagged(s, id)).toHaveLength(1);
  });

  it('stays out of the save gate: the component saves, and further edits save', async () => {
    const { s } = await make();
    const made = await s.apply(
      { operations: [{ type: 'component.createCode', name: 'ViewportWidth', source: TOP_LEVEL }] },
      { label: 'x' }
    );
    const id = made.results![0].definitionId as string;
    const owner = { kind: 'page' as const, id: s.state.site.homePageId };
    expect(
      (await s.apply({ operations: [{ type: 'node.insert', owner, parentId: null, index: 0, definitionId: id }] }, { label: 'x' })).ok
    ).toBe(true);
    expect((await s.apply({ operations: [{ type: 'page.create', title: 'Later' }] }, { label: 'x' })).ok).toBe(true);
    expect(flagged(s, id)).toHaveLength(1);
  });
});

describe('browserGlobalLine', () => {
  it('agrees with the code check the editor shows on save', async () => {
    for (const source of [
      TOP_LEVEL,
      script('\tlet width = $state(0);\n\t$effect(() => {\n\t\twidth = window.innerWidth;\n\t});'),
      script('\tconst width = (() => window.innerWidth)();')
    ]) {
      const warned = (await checkSvelteSource(source)).some((p) => p.message === BROWSER_GLOBAL_MESSAGE);
      expect(browserGlobalLine(source) !== null).toBe(warned);
    }
  });

  it('ignores property names and labels that share the name, and source that does not parse', () => {
    expect(browserGlobalLine(script('\tconst o = { window: 1 };\n\tconst w = o.window;', '<p>{w}</p>'))).toBeNull();
    expect(browserGlobalLine(script('\twindow: for (;;) {\n\t\tbreak window;\n\t}'))).toBeNull();
    expect(browserGlobalLine(script('\tconst o = {};\n\tconst w = o[window];', '<p>{w}</p>'))).toBe(3);
    expect(browserGlobalLine('<p>{oops</p>')).toBeNull();
  });

  it('ignores names the code declares itself, and TypeScript types', () => {
    expect(browserGlobalLine(script("\tlet { document = 'safe' } = $props();", '<p>{document}</p>'))).toBeNull();
    expect(browserGlobalLine(script('\tconst window = { innerWidth: 640 };\n\tconst width = window.innerWidth;'))).toBeNull();
    expect(
      browserGlobalLine(
        '<script lang="ts">\n\ttype Doc = typeof document;\n\tlet d: Doc | null = null;\n\tlet width = (window as Window).innerWidth;\n</script>\n<p>{width}{d}</p>\n'
      )
    ).toBe(4);
  });

  it('takes only SvelteKit’s browser for a browser test', () => {
    expect(
      browserGlobalLine(script('\tlet width = 0;\n\t{\n\t\tconst browser = true;\n\t\twidth = !browser ? 0 : window.innerWidth;\n\t}'))
    ).toBe(5);
    expect(
      browserGlobalLine(
        script("\timport { building as browser } from '$app/environment';\n\tconst width = browser ? window.innerWidth : 0;")
      )
    ).toBe(3);
    expect(
      browserGlobalLine(
        script("\timport { browser as inBrowser } from '$app/environment';\n\tconst width = inBrowser ? window.innerWidth : 0;")
      )
    ).toBeNull();
  });

  it('keeps the instance script’s names out of the module script', () => {
    expect(
      browserGlobalLine(
        '<script module>\n\texport const width = window.innerWidth;\n</script>\n<script>\n\tconst window = { innerWidth: 640 };\n</script>\n<p>{width}</p>\n'
      )
    ).toBe(2);
  });

  it('finds the line it is on', () => {
    expect(browserGlobalLine(script("\tlet a = 1;\n\tlet b = 2;\n\tconst saved = localStorage.getItem('x');"))).toBe(4);
    expect(browserGlobalLine(script("\tlet width = 0;\n\tif (typeof window !== 'object') width = window.innerWidth;"))).toBe(3);
  });

  it('does not take declarations erased with the types for the code’s own', () => {
    expect(
      browserGlobalLine(
        '<script lang="ts">\n\tdeclare const window: Window;\n\tconst width = window.innerWidth;\n</script>\n<p>{width}</p>\n'
      )
    ).toBe(3);
  });

  it('finds what a component prop or an option passes, which the server reads', () => {
    expect(browserGlobalLine(script("\timport Child from './Child.svelte';", '<Child onReady={window.alert} />'))).toBe(4);
    expect(browserGlobalLine(script('\tlet x = 1;', '<select><option onclick={window.alert}>a</option></select>'))).toBe(4);
    // Only a lower-case on… attribute is an event handler.
    expect(browserGlobalLine(script('\tlet x = 1;', '<button ONCLICK={window.alert}>Hi</button>'))).toBe(4);
  });

  it('ignores markup only the browser runs, but not a test that runs on both', () => {
    for (const markup of [
      '<svelte:window onresize={window.alert} />',
      '<button onclick={window.alert}>x</button>',
      '<div use:action={window.innerWidth}></div>',
      '<div bind:this={window.example}></div>',
      '<div {@attach window.example}></div>',
      '<p on:click={window.alert}>x</p>',
      '<p transition:fade={window.example}>x</p>'
    ])
      expect(browserGlobalLine(script('\tconst action = () => {};', markup))).toBeNull();
    expect(browserGlobalLine(script('\tlet width = 0;\n\tif (true) width = window.innerWidth;'))).toBe(3);
  });
});

describe('browserGlobalDiagnostics', () => {
  it("reports the project's own code components, not the theme's", () => {
    const state = createStarterState('business', 'Persist', false);
    const theme = Object.values(state.components).find((d) => d.kind === 'code' && d.owner === 'theme')!;
    expect(theme).toBeDefined();
    const withSource = (owner: 'theme' | 'project') => ({
      ...state,
      components: { ...state.components, [theme.id]: { ...theme, owner, source: TOP_LEVEL } }
    });
    expect(browserGlobalDiagnostics(withSource('theme'))).toEqual([]);
    expect(browserGlobalDiagnostics(withSource('project'))).toEqual([
      expect.objectContaining({ code: 'CODE_BROWSER_GLOBAL', owner: { kind: 'component', id: theme.id } })
    ]);
  });
});
