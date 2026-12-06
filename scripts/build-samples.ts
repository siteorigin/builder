/**
 * The sample photos of the themes the app ships, imported at packaging (#3833): `tsx scripts/build-samples.ts <dir>`
 * writes one entry for each photo of every theme under resources/packs into `<dir>` (src/main/project/starter-samples.ts,
 * seedSamples), named by the build bundledSampleBuild gives for this version and the commit the compiled main process
 * was stamped with (out/main/build-stamp.json, electron.vite.config.ts), so they are named as the app being packaged names them. The packaged app reads them
 * (controller.ts, sampleCache), so a first creation copies its photos and encodes nothing. build/after-pack.cjs runs it
 * for each app it packages for this machine's platform and architecture, the copies being this image library's bytes.
 */
import { existsSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const shim = pathToFileURL(join(root, 'scripts', 'samples', 'electron-shim.ts')).href;
// Electron is not there in plain Node: the import's worker runs in this process instead (samples/electron-shim.ts).
registerHooks({ resolve: (specifier, context, next) => (specifier === 'electron' ? { url: shim, shortCircuit: true } : next(specifier, context)) });

const out = process.argv[2];
if (!out) throw new Error('Usage: tsx scripts/build-samples.ts <output folder>');

const { loadPacks } = await import('../src/main/packs/loader');
const { sampleAssetId } = await import('../src/engine/theme-content');
const { bundledSampleBuild, seedSamples } = await import('../src/main/project/starter-samples');
const { stopMediaWorker } = await import('../src/main/project/assets');

const { version } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as { version: string };
const stampFile = join(root, 'out', 'main', 'build-stamp.json');
if (!existsSync(stampFile)) throw new Error(`${stampFile} is missing: build the app (electron-vite build) before packaging it.`);
const { commit } = JSON.parse(readFileSync(stampFile, 'utf8')) as { commit: string | null };
// Only a folder of entries is replaced: anything else named by mistake is left alone.
if (existsSync(out) && readdirSync(out).some((n) => !/^[0-9a-f]{64}\.bin$/.test(n))) throw new Error(`${out} holds files other than sample photo entries: name an empty or new folder.`);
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
  let wanted = 0;
  try {
    for (const { pack, files } of packs) {
      const samples = (pack.media ?? []).flatMap((m) => {
        const file = files.get(m.file);
        return file ? [{ asset: { id: sampleAssetId(pack.id, m.id), name: m.name, alt: m.alt }, path: file.abs }] : [];
      });
      const result = await seedSamples(out, build, samples);
      made += result.made;
      wanted += samples.length;
      for (const path of result.skipped) console.log(`Not every copy of ${path} was made: a first project given it imports its photos.`);
    }
  } finally {
    stopMediaWorker();
  }
  // Not one photo kept is an image library that makes no copies here: the app it would ship makes none either.
  if (wanted && !made) throw new Error('No sample photo was given its copies: the image library is not working on this machine.');
  console.log(`Sample photos made for ${build}: ${made} of ${wanted}.`);
}
