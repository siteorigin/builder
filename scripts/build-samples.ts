/**
 * The sample photos of the themes the app ships, imported at packaging (#3833): `tsx scripts/build-samples.ts <dir>`
 * writes one entry for each photo of every theme under resources/packs into `<dir>` (src/main/project/starter-samples.ts,
 * seedSamples), named by the build bundledSampleBuild gives for this version and commit. The packaged app reads them
 * (controller.ts, sampleCache), so a first creation copies its photos and encodes nothing. build/after-pack.cjs runs it
 * for each app it packages for this machine's platform and architecture, the copies being this image library's bytes.
 */
import { execFileSync } from 'node:child_process';
import { readFileSync, rmSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const shim = pathToFileURL(join(root, 'scripts', 'samples', 'electron-shim.ts')).href;
// Electron is not there in plain Node: the import's worker runs in this process instead (samples/electron-shim.ts).
registerHooks({ resolve: (specifier, context, next) => (specifier === 'electron' ? { url: shim, shortCircuit: true } : next(specifier, context)) });

const out = process.argv[2];
if (!out) throw new Error('Usage: tsx scripts/build-samples.ts <output folder>');

const { readBuildStamp } = await import('../src/main/build-info');
const { loadPacks } = await import('../src/main/packs/loader');
const { sampleAssetId } = await import('../src/engine/theme-content');
const { bundledSampleBuild, seedSamples } = await import('../src/main/project/starter-samples');
const { stopMediaWorker } = await import('../src/main/project/assets');

const { version } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as { version: string };
const { commit } = readBuildStamp((args) => execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }));
rmSync(out, { recursive: true, force: true });
if (!commit) {
  // The app names its build by the commit (controller.ts): without one it looks for no entries, and none are made.
  console.log('No commit to name this build by: the sample photos are left to the first project.');
} else {
  const build = bundledSampleBuild(version, commit);
  // Only the releases the app ships: the development fixtures (resources/packs-dev) never do.
  const { packs, refused } = await loadPacks([{ dir: join(root, 'resources', 'packs'), source: 'bundled' }]);
  if (refused.length) throw new Error(`A theme the app ships did not load: ${refused.map((r) => `${r.dir}: ${r.reason}`).join('; ')}`);
  let made = 0;
  try {
    for (const { pack, files } of packs) {
      const samples = (pack.media ?? []).flatMap((m) => {
        const file = files.get(m.file);
        return file ? [{ asset: { id: sampleAssetId(pack.id, m.id), name: m.name, alt: m.alt }, path: file.abs }] : [];
      });
      made += await seedSamples(out, build, samples);
    }
  } finally {
    stopMediaWorker();
  }
  console.log(`Sample photos made for ${build}: ${made}.`);
}
