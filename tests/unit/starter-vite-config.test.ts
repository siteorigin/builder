/**
 * The starter's vite.config.js under the project's own tests (#2232): `npm test` runs Vitest, which reads this config
 * in its "test" mode, beside a preview that may be running on it in the same folder.
 */
import { describe, expect, it, vi } from 'vitest';
import type { UserConfig } from 'vite';

const kit = vi.hoisted(() => ({ options: [] as Array<Record<string, unknown>> }));
vi.mock('@sveltejs/kit/vite', () => ({ sveltekit: (options: Record<string, unknown>) => (kit.options.push(options), { name: 'sveltekit' }) }));
vi.mock('@sveltejs/adapter-node', () => ({ default: () => ({ name: 'node' }) }));
vi.mock('@sveltejs/adapter-static', () => ({ default: () => ({ name: 'static' }) }));

// The starter's own file, untyped: what a project made from it runs.
const starterConfig = new URL('../../templates/sveltekit-brochure/files/vite.config.js', import.meta.url).href;
const { default: config } = (await import(/* @vite-ignore */ starterConfig)) as { default: (env: { command: 'serve' | 'build'; mode: string; isPreview?: boolean }) => UserConfig & { test?: { exclude?: string[] } } };

/** The config as Vite resolves it for `env`, and the options it gave SvelteKit. */
const resolve = (env: { command: 'serve' | 'build'; mode: string }) => {
  kit.options.length = 0;
  const resolved = config(env);
  return { resolved, kit: kit.options[0] };
};

describe('the starter’s vite.config.js', () => {
  it('keeps the tests’ generated SvelteKit files apart from the preview’s and the build’s', () => {
    expect(resolve({ command: 'serve', mode: 'test' }).kit.outDir).toBe('.svelte-kit/vitest');
    expect(resolve({ command: 'serve', mode: 'development' }).kit).not.toHaveProperty('outDir');
    expect(resolve({ command: 'build', mode: 'production' }).kit).not.toHaveProperty('outDir');
  });

  it('looks for tests in the project’s own code, never in the site’s files, a build or the app’s folders', () => {
    const exclude = resolve({ command: 'serve', mode: 'test' }).resolved.test?.exclude ?? [];
    for (const dir of ['**/node_modules/**', '**/.git/**', '.siteorigin/**', '.svelte-kit/**', 'build/**', 'static/**']) expect(exclude).toContain(dir);
    expect(exclude.some((glob) => glob.startsWith('src') || glob.startsWith('tests'))).toBe(false);
  });
});
