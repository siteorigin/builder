/**
 * The starter's build names its version (SvelteKit's kit.version.name) after what it is built from (#2651), never the
 * time it was built: SvelteKit writes the name into every page and the client's code, so with the time in it no two
 * builds of the same site are the same files, and a publish could never find the host already serving them. The
 * template's vite.config.js is run as it is, beside stand-ins for the packages it imports.
 */
import { cpSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';

const TEMPLATE = join(process.cwd(), 'templates/sveltekit-brochure/files');
const dirs: string[] = [];
afterEach(() => dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })));

/** A package of ES modules at `node_modules/<name>`, its exports as given. */
function stub(root: string, name: string, files: Record<string, string>, exports: Record<string, string>) {
  const dir = join(root, 'node_modules', name);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ name, type: 'module', exports }));
  for (const [file, text] of Object.entries(files)) writeFileSync(join(dir, file), text);
}

/** A project made from the starter, with `files` written over it, and the packages its configuration imports stood in for. */
function project(files: Record<string, string> = {}): string {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'so-build-version-')));
  dirs.push(root);
  cpSync(TEMPLATE, root, { recursive: true });
  const base = {
    'src/routes/+page.svelte': '<h1>Home</h1>\n',
    'src/lib/siteorigin/paths.json': '{"base":""}\n',
    'static/robots.txt': 'User-agent: *\n'
  };
  for (const [path, text] of Object.entries({ ...base, ...files })) {
    mkdirSync(join(root, path, '..'), { recursive: true });
    writeFileSync(join(root, path), text);
  }
  const adapter = { 'index.js': 'export default (o) => ({ adapter: o });\n' };
  stub(root, '@sveltejs/adapter-node', adapter, { '.': './index.js' });
  stub(root, '@sveltejs/adapter-static', adapter, { '.': './index.js' });
  stub(
    root,
    '@sveltejs/kit',
    { 'vite.js': 'export const sveltekit = (options) => ({ name: "sveltekit", options });\n' },
    { './vite': './vite.js' }
  );
  stub(root, 'vite', { 'index.js': 'export const defineConfig = (config) => config;\n' }, { '.': './index.js' });
  return root;
}

/** The options the configuration gives SvelteKit for `command`, read from a copy of it (a module is loaded once per path). */
async function kitOptions(
  root: string,
  command: 'build' | 'serve' = 'build',
  adapter?: string,
  env: { isPreview?: boolean; mode?: string } = {}
): Promise<{ version?: { name: string } }> {
  const was = process.env.SITEORIGIN_ADAPTER;
  if (adapter === undefined) delete process.env.SITEORIGIN_ADAPTER;
  else process.env.SITEORIGIN_ADAPTER = adapter;
  try {
    const mod = await import(/* @vite-ignore */ `${pathToFileURL(join(root, 'vite.config.js')).href}?at=${Math.random()}`);
    const config = await mod.default({ command, mode: env.mode ?? 'production', isPreview: env.isPreview ?? false });
    return config.plugins.find((p: { name: string }) => p.name === 'sveltekit').options;
  } finally {
    if (was === undefined) delete process.env.SITEORIGIN_ADAPTER;
    else process.env.SITEORIGIN_ADAPTER = was;
  }
}

describe('the version a build of the starter is named', () => {
  it('is the same for the same files, in another folder, and changes with any page, code, file, setting or host', async () => {
    const name = async (root: string, adapter?: string) => (await kitOptions(root, 'build', adapter)).version?.name;
    const first = await name(project());
    expect(first).toMatch(/^[0-9a-f]{20}$/);
    // Built again, from a copy elsewhere: the same name.
    expect(await name(project())).toBe(first);
    // One at a time: each reads the host from the environment as it runs.
    const changed: (string | undefined)[] = [];
    changed.push(await name(project({ 'src/routes/+page.svelte': '<h1>Welcome</h1>\n' })));
    changed.push(await name(project({ 'src/lib/components/Hero.svelte': '<p>New code</p>\n' })));
    changed.push(await name(project({ 'static/robots.txt': 'User-agent: *\nDisallow: /\n' })));
    changed.push(await name(project({ 'src/lib/siteorigin/paths.json': '{"base":"/shop"}\n' })));
    changed.push(await name(project({ '.env': 'PUBLIC_SHOP=1\n' })));
    changed.push(await name(project(), 'netlify'));
    // The same size, other bytes; and a file outside src/ and static/ the site's code may read as it is built.
    changed.push(await name(project({ 'src/routes/+page.svelte': '<h1>Hume</h1>\n' })));
    changed.push(await name(project({ 'content/prices.json': '{"tea":3}\n' })));
    expect(new Set([first, ...changed]).size).toBe(changed.length + 1);
    // A file moved, its bytes the same, is another build.
    const moved = project({ 'static/seo/robots.txt': 'User-agent: *\n' });
    rmSync(join(moved, 'static/robots.txt'));
    expect(await name(moved)).not.toBe(first);
    // What a build leaves, the packages, hidden folders and the editor's own documents are not what it is built from.
    expect(
      await name(
        project({
          'build/index.html': 'old',
          '.svelte-kit/output/x.js': 'x',
          'node_modules/extra/index.js': 'x',
          '.siteorigin/cache/a.json': '{}',
          'siteorigin/site.json': '{}'
        })
      )
    ).toBe(first);
    // Nor what a build leaves where it was told to: SvelteKit's output in a folder of its own, Vite's copy of this file.
    expect(
      await name(
        project({
          'kit-output/output/client/_app/version.json': '{"version":"1"}',
          'kit-output/output/client/app.js': 'x',
          'vite.config.js.timestamp-1733000000000-abc.mjs': 'x'
        })
      )
    ).toBe(first);
  });

  it('changes with a public variable the build is given in its environment, as with one its .env sets (#3041)', async () => {
    const name = async (env: Record<string, string>) => {
      const was = { ...process.env };
      Object.assign(process.env, env);
      try {
        return (await kitOptions(project())).version?.name;
      } finally {
        for (const k of Object.keys(env)) if (was[k] === undefined) delete process.env[k];
        Object.assign(process.env, was);
      }
    };
    const none = await name({});
    const one = await name({ PUBLIC_MAP_KEY: 'pk_1' });
    // A static website built by SiteOrigin Builder has them built in from its environment, .env being on another computer.
    expect(one).not.toBe(none);
    expect(await name({ PUBLIC_MAP_KEY: 'pk_2' })).not.toBe(one);
    expect(await name({ PUBLIC_MAP_KEY: 'pk_1' })).toBe(one);
    // Any other variable is no input of the website's.
    expect(await name({ SOME_TOOL_SETTING: 'x' })).toBe(none);
  });

  it('is left to SvelteKit while the site is previewed or tested, which never publishes', async () => {
    const root = project();
    expect((await kitOptions(root, 'serve')).version).toBeUndefined();
    expect((await kitOptions(root, 'serve', undefined, { isPreview: true })).version).toBeUndefined();
    expect((await kitOptions(root, 'serve', undefined, { mode: 'test' })).version).toBeUndefined();
  });
});
