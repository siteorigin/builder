// Runs after electron-builder lays out the app for each platform/arch.
// 1. Copies the complete npm package (including its bundled node_modules, which packaging filters drop).
// 2. Pre-downloads the website starter's exact locked dependencies for the target platform into an npm
//    cache shipped with the app, so creating a project needs no network on first use.
// 3. Writes THIRD_PARTY_NOTICES.txt beside LICENSE.txt: everything the bundles compile in, the node_modules in the
//    archive, npm, the starter's cached packages and the theme packs' fonts (build/notices.cjs).
// 4. Makes the copies of the shipped themes' sample photos (scripts/build-samples.ts), when the app is for this
//    machine's platform and architecture, so a first project copies them and encodes nothing (#3833).
// 5. macOS: adds the app icon's asset catalog (build/Assets.car), which macOS 26 draws with Liquid Glass. It is
//    compiled by scripts/app-icon/build.mjs, so the build machines need no Xcode 26; electron-builder.yml names it.
// 6. Flips the Electron fuses (build/fuses.cjs) and reads them back, before any signature: electron-builder's own
//    `electronFuses` would flip them after this hook, breaking the ad-hoc signature below on a build with no identity.
const { cpSync, mkdtempSync, rmSync, existsSync, readFileSync, writeFileSync } = require('node:fs');
const { execFileSync } = require('node:child_process');
const { dirname, join, relative, sep } = require('node:path');
const { tmpdir } = require('node:os');
const { listPackage, extractFile } = require('@electron/asar');
const notices = require('./notices.cjs');
const { fuseConfig, packagedProblems } = require('./fuses.cjs');
const { copyNpm } = require('./copy-npm.cjs');
const { findMachO, macOnlyPackages, stripMacOnly } = require('./strip-mac-cache.cjs');

const ARCH = { 0: 'ia32', 1: 'x64', 2: 'armv7l', 3: 'arm64', 4: 'universal' };

exports.default = async function afterPack(context) {
  const root = join(__dirname, '..');
  const resources =
    context.electronPlatformName === 'darwin'
      ? join(context.appOutDir, `${context.packager.appInfo.productFilename}.app`, 'Contents', 'Resources')
      : join(context.appOutDir, 'resources');
  copyNpm(join(root, 'node_modules', 'npm'), join(resources, 'npm'));

  const arch = ARCH[context.arch] ?? 'x64';
  writeSamples(root, resources, context.electronPlatformName, arch);
  const work = mkdtempSync(join(tmpdir(), 'so-deps-'));
  const cache = join(resources, 'npm-cache');
  rmSync(cache, { recursive: true, force: true });
  for (const f of ['package.json', 'package-lock.json']) cpSync(join(root, 'templates/sveltekit-brochure/files', f), join(work, f));
  const npmCli = join(root, 'node_modules', 'npm', 'bin', 'npm-cli.js');
  const cpus = arch === 'universal' ? ['x64', 'arm64'] : [arch];
  // The starter's packages are read for the notices before the next CPU's install replaces them. The Mac app leaves
  // its macOS-only ones out of the cache (below), so they are not listed as shipped.
  const starterLock = join(root, 'templates/sveltekit-brochure/files/package-lock.json');
  const notShipped = new Set(
    context.electronPlatformName === 'darwin' ? macOnlyPackages(JSON.parse(readFileSync(starterLock, 'utf8'))).map((p) => p.location) : []
  );
  const starter = [];
  for (const cpu of cpus) {
    rmSync(join(work, 'node_modules'), { recursive: true, force: true });
    execFileSync(process.execPath, [npmCli, 'ci', '--ignore-scripts', '--no-audit', '--no-fund', '--loglevel=error', `--cache=${cache}`, `--os=${context.electronPlatformName}`, `--cpu=${cpu}`], {
      cwd: work,
      stdio: 'inherit'
    });
    // Every copy is kept: the notices merge the distinct texts of one package version.
    for (const dir of notices.packagesUnder(join(work, 'node_modules'))) {
      if (!notShipped.has(relative(work, dir).split(sep).join('/'))) starter.push(notices.readPackage(dir));
    }
  }
  rmSync(work, { recursive: true, force: true });
  if (!existsSync(cache)) throw new Error('Bundled dependency cache was not created.');
  // The Mac app ships without the starter's macOS-only native packages, which Apple's notary rejects (strip-mac-cache.cjs).
  if (context.electronPlatformName === 'darwin') {
    const removed = stripMacOnly(cache, starterLock);
    console.log(`Left out of the Mac npm cache, downloaded with the first project: ${removed.join(', ')}`);
    // Anything native still in the cache (a package that ships Mac code without saying so in \`os\`) fails here
    // rather than at Apple's notary.
    const left = findMachO(cache);
    if (left.length) throw new Error(`The Mac npm cache still holds native code Apple's notary will reject: ${left.map((f) => `${f.member} (${f.file})`).join(', ')}`);
  }

  writeNotices(root, resources, starter);

  // macOS 26 takes the icon from this catalog (CFBundleIconName, electron-builder.yml) and the .icns from earlier
  // macOS. Without the catalog macOS 26 falls back to the .icns and boxes it in a grey tile at small sizes.
  if (context.electronPlatformName === 'darwin') {
    const catalog = join(root, 'build', 'Assets.car');
    if (!existsSync(catalog)) throw new Error('build/Assets.car is missing: run node scripts/app-icon/build.mjs on a Mac with Xcode 26.');
    cpSync(catalog, join(resources, 'Assets.car'));
  }

  // Both the signatures below and the one electron-builder makes with a real identity cover the flipped binary. The
  // embedded app.asar hash is checked too, but a macOS app's only on a Mac, which reads its Info.plist.
  await context.packager.addElectronFuses(context, fuseConfig());
  const platform = context.electronPlatformName;
  const binary = join(
    context.appOutDir,
    platform === 'darwin' ? `${context.packager.appInfo.productFilename}.app` : platform === 'win32' ? `${context.packager.appInfo.productFilename}.exe` : context.packager.executableName
  );
  const problems = await packagedProblems(binary, platform, { integrity: platform !== 'darwin' || process.platform === 'darwin' });
  if (problems.length) throw new Error(`The packaged app is not hardened as build/fuses.cjs says: ${problems.join('; ')}`);

  // macOS: give every build a valid (ad-hoc) signature, sealing the resources added above. When a
  // Developer ID certificate is available, electron-builder signs again afterwards with the real identity.
  if (context.electronPlatformName === 'darwin' && process.platform === 'darwin') {
    const app = join(context.appOutDir, `${context.packager.appInfo.productFilename}.app`);
    execFileSync('codesign', ['--force', '--deep', '--sign', '-', app], { stdio: 'inherit' });
  }
};

/**
 * The shipped themes' sample photos with their copies, in `resources/starter-samples`, which the packaged app reads
 * (src/main/controller.ts, sampleCache). The copies are the bytes of this machine's image library, and an entry names
 * the platform, architecture and library it was made with, so an app for any other gets none and makes them with its
 * first project, as an app without them does. The release workflows build each app on its own platform and hardware.
 */
function writeSamples(root, resources, platform, arch) {
  const out = join(resources, 'starter-samples');
  rmSync(out, { recursive: true, force: true });
  if (platform !== process.platform || arch !== process.arch) {
    console.log(`Sample photos not made for ${platform}-${arch} on ${process.platform}-${process.arch}: its first project makes them.`);
    return;
  }
  // The image library's settings as the app's media worker has them (src/main/project/assets.ts, workerEnv): none from
  // the build's environment, where a thread count, say, would change the AVIF copies' bytes.
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(VIPS|SHARP)_/i.test(k)));
  execFileSync(process.execPath, [require.resolve('tsx/cli'), '--tsconfig', join(root, 'tsconfig.node.json'), join(root, 'scripts', 'build-samples.ts'), out], { cwd: root, stdio: 'inherit', env });
}

/**
 * THIRD_PARTY_NOTICES.txt in `resources`. The archive's node_modules are listed from app.asar itself, so the file covers
 * exactly the packages this platform and architecture ship; their licence texts come from the installed copies, which
 * keep the READMEs packaging leaves out.
 */
function writeNotices(root, resources, starterPackages) {
  const installed = new Map();
  for (const dir of notices.packagesUnder(join(root, 'node_modules'))) {
    try {
      const { name, version } = require(join(dir, 'package.json'));
      if (!installed.has(`${name}@${version}`)) installed.set(`${name}@${version}`, dir);
    } catch {
      // An unreadable manifest is not a package.
    }
  }
  const archive = join(resources, 'app.asar');
  const shipped = [];
  for (const entry of listPackage(archive, { isPack: false })) {
    // Entries use the host's separator, and asar looks them up by it: match on `/`, extract by the entry itself.
    const native = entry.replace(/^[\\/]+/, '');
    const rel = native.split('\\').join('/');
    // A package's own manifest (node_modules/<name>/package.json, scoped or nested), not one of its subfolders'.
    if (!/(^|\/)node_modules\/(@[^/]+\/)?[^/@][^/]*\/package\.json$/.test(rel)) continue;
    const { name, version } = JSON.parse(extractFile(archive, native).toString('utf8'));
    // The installed copy at the archive's own path, or else any installed copy of that version.
    const same = join(root, dirname(native));
    const sameManifest = existsSync(join(same, 'package.json')) ? require(join(same, 'package.json')) : null;
    const dir = sameManifest?.name === name && sameManifest?.version === version ? same : installed.get(`${name}@${version}`);
    if (!dir) throw new Error(`Third-party notices: ${name}@${version} ships in app.asar but is not installed under node_modules.`);
    shipped.push(dir);
  }
  const npm = join(resources, 'npm');
  const { text, missing } = notices.buildNotices({
    parts: {
      ...notices.bundledPackages(join(root, '.tmp', 'notices')),
      shipped,
      npm: [npm, ...notices.packagesUnder(join(npm, 'node_modules'))],
      starter: starterPackages
    },
    packsDirs: [join(resources, 'resources', 'packs')],
    libraryDir: join(resources, 'resources', 'font-library')
  });
  writeFileSync(join(resources, notices.NOTICES_FILE), text);
  notices.warnMissing(missing);
}
