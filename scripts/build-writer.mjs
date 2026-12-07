/**
 * Builds the contributor writer's script: relay/writer/main.ts and everything it imports (the editorial protocol in
 * src/shared/editorial/ and zod) bundled into one module, relay/viewer/writer.js, which the relay serves on its
 * mailbox origin (relay/src/index.ts, WRITER_FILES). Wrangler runs it before `wrangler dev`, `wrangler deploy` and the
 * relay tests' simulator start (relay/wrangler.toml, [build]), so the page always runs the code beside it. The output
 * is not committed.
 *
 * Several test files may start a relay at once, each running this build, so the file is written whole under a name of
 * its own in .tmp/ (the same disk, outside the assets) and then renamed over the last one: a relay never serves half a
 * script, nor lists a half-written one among its assets.
 */
import { build } from 'esbuild';
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const entry = resolve(root, 'relay/writer/main.ts');
const out = resolve(root, 'relay/viewer/writer.js');

/** The notices of the packages the bundle carries, which keep their licences' terms. */
function notices(packages) {
  return packages
    .map((name) => {
      const text = readFileSync(resolve(root, 'node_modules', name, 'LICENSE'), 'utf8').trim();
      return `/*! ${name}\n${text.replaceAll('*/', '* /')}\n*/`;
    })
    .join('\n');
}

/**
 * Zod re-exports every locale it has (`z.locales`), and a re-exported namespace is never shaken out of a bundle: some
 * 250 KB of translations a writer's phone would download for nothing. The writer uses Zod's English messages only, which
 * its schemas load directly (`v4/classic/schemas.js` imports `locales/en.js`), so the index of locales is English alone.
 */
const englishOnly = {
  name: 'zod-english-only',
  setup(b) {
    b.onResolve({ filter: /^\.\.\/locales\/index\.js$/ }, (args) =>
      /[\\/]node_modules[\\/]zod[\\/]/.test(args.importer)
        ? { path: resolve(dirname(args.importer), '../locales/index.js'), namespace: 'zod-locales' }
        : undefined
    );
    b.onLoad({ filter: /.*/, namespace: 'zod-locales' }, (args) => ({
      contents: 'export { default as en } from "./en.js";',
      resolveDir: dirname(args.path),
      loader: 'js'
    }));
  }
};

const result = await build({
  entryPoints: [entry],
  absWorkingDir: root,
  bundle: true,
  write: false,
  format: 'esm',
  platform: 'browser',
  // What the page needs anyway: X25519 and Ed25519 in Web Crypto, which every browser that has them runs this on.
  target: 'es2022',
  minify: true,
  legalComments: 'none',
  metafile: true,
  logLevel: 'warning',
  plugins: [englishOnly]
});

const packages = [
  ...new Set(
    Object.keys(result.metafile.inputs)
      .map((p) => /(?:^|[\\/])node_modules[\\/]((?:@[^\\/]+[\\/])?[^\\/]+)/.exec(p)?.[1].replaceAll('\\', '/'))
      .filter(Boolean)
  )
].sort();

const text = `${notices(packages)}\n${result.outputFiles[0].text}`;
const scratch = resolve(root, '.tmp/build-writer');
mkdirSync(scratch, { recursive: true });
const temp = resolve(scratch, `writer.${process.pid}.${Date.now()}.js`);
try {
  writeFileSync(temp, text);
  renameSync(temp, out);
} finally {
  rmSync(temp, { force: true });
}
