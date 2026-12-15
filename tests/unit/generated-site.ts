/**
 * A generated site in a real browser, for the tests that drive one (ui-state-browser, overlay-browser): the exported
 * Home page rendered on the server as the static site ships it, and the site and the editor's variant of it bundled
 * for the browser, each mounted by `window.startSite(variant)` (and taken down by `window.stopSite()`).
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, posix, resolve } from 'node:path';
import { compile, compileModule } from 'svelte/compiler';
import { render } from 'svelte/server';
import type { Component } from 'svelte';
import { build, type Rolldown } from 'vite';
import { IDLE_STATE } from './helpers/app-state';

const GEN = '\0gen:';
const roots: string[] = [];
/** Removes what the server renders wrote under .tmp; call it once the tests are done. */
export function removeRendered() {
  roots.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true }));
}

/**
 * The exported Home page (or another route's page) rendered on the server, hydration markers and all, as the static site
 * ships it. With `styles`, the components' own (scoped) styles come with it, in `<style>` elements before the markup.
 * `props` go to the route's component: a layout's `children`, say.
 */
export async function serverHtml(
  files: Map<string, string>,
  prefix = 'generated-site-',
  route = 'src/routes/+page.svelte',
  styles = false,
  props: Record<string, unknown> = {}
): Promise<string> {
  mkdirSync(resolve('.tmp'), { recursive: true });
  const dir = mkdtempSync(join(resolve('.tmp'), prefix));
  roots.push(dir);
  const paths = join(dir, 'app-paths.js');
  writeFileSync(paths, 'export const resolve = (p) => p; export const asset = (p) => "/" + p; export const base = "";\n');
  const navigation = join(dir, 'app-navigation.js');
  writeFileSync(navigation, `${NO_NAVIGATION}\n`);
  const state = join(dir, 'app-state.js');
  writeFileSync(state, `${PAGE_STATE}\n`);
  const env = join(dir, 'app-env.js');
  writeFileSync(env, 'export const dev = false; export const building = false;\n');
  for (const [path, source] of files) {
    if (!path.startsWith('src/') || !/\.(svelte|js|ts)$/.test(path)) continue;
    const out = join(dir, path.endsWith('.svelte') ? `${path}.js` : path);
    mkdirSync(dirname(out), { recursive: true });
    const code = path.endsWith('.svelte')
      ? compile(source, { filename: path, generate: 'server', runes: true, css: styles ? 'injected' : 'external' }).js.code
      : path.endsWith('.svelte.js')
        ? compileModule(source, { filename: path, generate: 'server' }).js.code
        : source;
    writeFileSync(
      out,
      code
        .replace(/(["'])([^"'\n]+?\.svelte)\1/g, '$1$2.js$1')
        .replace(/(["'])\$app\/paths\1/g, JSON.stringify(paths))
        .replace(/(["'])\$app\/navigation\1/g, JSON.stringify(navigation))
        .replace(/(["'])\$app\/state\1/g, JSON.stringify(state))
        .replace(/(["'])\$app\/env\1/g, JSON.stringify(env))
        // A layout's stylesheets, which the server render has no use for.
        .replace(/^import (["'])[^"'\n]+\.css\1;?$/gm, '')
    );
  }
  const Page = (await import(/* @vite-ignore */ join(dir, `${route}.js`))).default as Component<Record<string, unknown>>;
  const out = render(Page, { props });
  return styles ? out.head + out.body : out.body;
}

/**
 * `$app/state`: the page the router is on, the site's home unless a test names another page with
 * `globalThis.soTestPagePath` (set in the page, for a browser bundle).
 */
const PAGE_STATE =
  "export const page = { get url() { return new URL(globalThis.soTestPagePath ?? '/', 'https://site.test/'); }, get route() { return { id: '/' }; } }; " +
  IDLE_STATE;

/** SvelteKit's navigation hooks and snapshots in a page that never navigates: they are never called. */
const NO_NAVIGATION =
  'export const beforeNavigate = () => {}; export const afterNavigate = () => {}; export const onNavigate = () => {}; export const snapshot = () => {}; export const replaceState = () => {};';

/**
 * The site's page and the editor's variant of it, compiled for the browser into one script. `navigation` is the
 * module standing in for `$app/navigation`.
 */
export async function bundle(clean: Map<string, string>, dev: Map<string, string>, navigation = NO_NAVIGATION): Promise<string> {
  const files = new Map<string, string>([
    ...[...clean].map(([p, src]) => [`clean/${p}`, src] as [string, string]),
    ...[...dev].map(([p, src]) => [`dev/${p}`, src] as [string, string]),
    ['app/paths.js', 'export const resolve = (p) => p; export const asset = (p) => "/" + p; export const base = "";'],
    ['app/navigation.js', navigation],
    ['app/state.js', PAGE_STATE]
  ]);
  const entry = [
    "import { hydrate, mount, unmount } from 'svelte';",
    `import Clean from ${JSON.stringify(GEN + 'clean/src/routes/+page.svelte')};`,
    `import Dev from ${JSON.stringify(GEN + 'dev/src/routes/+page.svelte')};`,
    'let site;',
    "window.startSite = (variant) => (site = variant === 'dev' ? mount(Dev, { target: document.getElementById('app'), props: {} }) : hydrate(Clean, { target: document.getElementById('app'), props: {} }));",
    // Taken down and started again, the site renders every element afresh, as a hot update renders a changed file.
    'window.stopSite = () => unmount(site);'
  ].join('\n');
  const out = (await build({
    configFile: false,
    logLevel: 'silent',
    plugins: [
      {
        name: 'generated-site',
        enforce: 'pre',
        resolveId(id, importer) {
          if (id === '\0entry' || id.startsWith(GEN)) return id;
          if (id === '$app/paths' || id === '$app/navigation' || id === '$app/state') return GEN + id.slice(1) + '.js';
          if (importer?.startsWith(GEN) && id.startsWith('.')) {
            const path = posix.join(posix.dirname(importer.slice(GEN.length)), id);
            if (files.has(path)) return GEN + path;
            if (files.has(`${path}.ts`)) return GEN + `${path}.ts`;
          }
          return null;
        },
        load(id) {
          if (id === '\0entry') return entry;
          if (!id.startsWith(GEN)) return null;
          const path = id.slice(GEN.length);
          const source = files.get(path);
          if (source === undefined) throw new Error(`Not generated: ${path}`);
          // Compiled under the file's own name, as the server render is, so Svelte's scoped class names match the
          // markup the page hydrates; with the component's styles injected, as the exported site's stylesheets carry them.
          const filename = path.replace(/^(clean|dev)\//, '');
          if (path.endsWith('.svelte'))
            return { code: compile(source, { filename, generate: 'client', runes: true, css: 'injected' }).js.code, moduleType: 'js' };
          if (path.endsWith('.svelte.js'))
            return { code: compileModule(source, { filename, generate: 'client' }).js.code, moduleType: 'js' };
          return { code: source, moduleType: path.endsWith('.ts') ? 'ts' : 'js' };
        }
      }
    ],
    build: { write: false, minify: false, rolldownOptions: { input: '\0entry', output: { format: 'esm', codeSplitting: false } } }
  })) as Rolldown.RolldownOutput | Rolldown.RolldownOutput[];
  const chunk = (Array.isArray(out) ? out[0] : out).output.find((o) => o.type === 'chunk');
  if (!chunk || chunk.type !== 'chunk') throw new Error('The site did not bundle');
  return chunk.code;
}
