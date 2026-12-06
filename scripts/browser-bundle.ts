/**
 * Browser scripts the app serves as one module's text (the preview bridge, src/runtime/bridge.client.js), written as
 * several: `import script from './entry.js?bundle'` is the entry with every module it imports, bundled. The main
 * process's build (electron.vite.config.ts) and the unit tests (vitest.config.ts) both use the plugin, so the preview
 * server, the packaged app and the tests all run the same text.
 */
import { build } from 'esbuild';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { normalizePath, type Plugin } from 'vite';

const BUNDLE = /\?bundle$/;
/** The repository: the bundle names its modules from here, whoever builds it. */
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');

/** The script `entry` starts, with the modules it imports inside it, and the files it was made from. */
export async function bundleBrowserScript(entry: string): Promise<{ code: string; inputs: string[] }> {
  const out = await build({
    entryPoints: [entry],
    absWorkingDir: root,
    bundle: true,
    write: false,
    format: 'esm',
    platform: 'browser',
    // Written as it is: the page's own Vite server serves it, and the browsers that show a preview run it.
    target: 'esnext',
    // The site's SvelteKit modules are the page's to resolve, as is `import.meta.hot`, which ES output keeps.
    external: ['$app/*'],
    legalComments: 'none',
    metafile: true,
    logLevel: 'silent'
  });
  const inputs = Object.keys(out.metafile.inputs).map((p) => resolve(root, p));
  // A package bundled here would ship with none of its notices (build/notices.cjs counts only what the app imports).
  const packages = inputs.filter((p) => /[\\/]node_modules[\\/]/.test(p));
  if (packages.length)
    throw new Error(`${entry} would bundle ${packages.join(', ')}; a browser script imports only the app's own modules.`);
  return { code: out.outputFiles[0].text, inputs };
}

/** Serves `<file>?bundle` as the bundled script's text, and watches every file in it. */
export function browserBundlePlugin(): Plugin {
  return {
    name: 'siteorigin-browser-bundle',
    enforce: 'pre',
    async load(id) {
      if (!BUNDLE.test(id)) return null;
      const { code, inputs } = await bundleBrowserScript(id.replace(BUNDLE, ''));
      // A change to any of them builds it again, and a test that loads it is related to each (`vitest --changed`).
      for (const file of inputs) this.addWatchFile(normalizePath(file));
      return { code: `export default ${JSON.stringify(code)};`, map: null };
    }
  };
}
