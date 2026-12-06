// Runs after electron-builder lays out the app for each platform/arch.
// 1. Copies the complete npm package (including its bundled node_modules, which packaging filters drop).
// 2. Installs the website starter's tools for the target platform and processor as a tree in the app
//    (build/starter-toolchain.cjs), whose native bindings electron-builder signs with the app's identity on macOS.
//    The app sets the shared store's entry for the starter's lock up from it, with no npm (#3828).
// 3. Writes THIRD_PARTY_NOTICES.txt beside LICENSE.txt: everything the bundles compile in, the node_modules in the
//    archive, npm, the starter's tools and the theme packs' fonts (build/notices.cjs).
// 4. Makes the copies of the shipped themes' sample photos (scripts/build-samples.ts), when the app is for this
//    machine's platform and architecture, so a first project copies them and encodes nothing (#3833).
// 5. macOS: adds the app icon's asset catalog (build/Assets.car), which macOS 26 draws with Liquid Glass. It is
//    compiled by scripts/app-icon/build.mjs, so the build machines need no Xcode 26; electron-builder.yml names it.
// 6. Flips the Electron fuses (build/fuses.cjs) and reads them back, before any signature: electron-builder's own
//    `electronFuses` would flip them after this hook, breaking the ad-hoc signature below on a build with no identity.
const { cpSync, rmSync, existsSync, writeFileSync } = require('node:fs');
const { execFileSync } = require('node:child_process');
const { basename, dirname, join } = require('node:path');
const { listPackage, extractFile } = require('@electron/asar');
const notices = require('./notices.cjs');
const { fuseConfig, packagedProblems } = require('./fuses.cjs');
const { copyNpm } = require('./copy-npm.cjs');
const { TOOLCHAIN_DIR, installToolchain } = require('./starter-toolchain.cjs');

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
  const starter = writeToolchain(root, resources, context.electronPlatformName, arch, context.appOutDir);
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
    platform === 'darwin'
      ? `${context.packager.appInfo.productFilename}.app`
      : platform === 'win32'
        ? `${context.packager.appInfo.productFilename}.exe`
        : context.packager.executableName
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
 * The starter's tools installed in `resources/starter-toolchain` for the app's platform and processor, read for the
 * notices. They replace the npm cache of their tarballs the app used to carry (#3827). A universal Mac app is packed
 * as an Intel and an Apple silicon app first, each in a `<dir>-<arch>-temp` folder and each through this hook, then
 * merged, which fails on files the two hold differently: those get no tree, and the merged app gets one for both.
 */
function writeToolchain(root, resources, platform, arch, appOutDir) {
  const dest = join(resources, TOOLCHAIN_DIR);
  if (platform === 'darwin' && /-(x64|arm64)-temp$/.test(basename(appOutDir))) {
    rmSync(dest, { recursive: true, force: true });
    return [];
  }
  const { packages, size } = installToolchain({
    npmCli: join(root, 'node_modules', 'npm', 'bin', 'npm-cli.js'),
    starter: join(root, 'templates', 'sveltekit-brochure', 'files'),
    dest,
    platform,
    arch
  });
  console.log(
    `Starter toolchain for ${platform}-${arch}: ${packages.length} packages, ${size.files} files, ${(size.bytes / 1048576).toFixed(1)} MB.`
  );
  return packages.map((dir) => notices.readPackage(dir));
}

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
  execFileSync(
    process.execPath,
    [require.resolve('tsx/cli'), '--tsconfig', join(root, 'tsconfig.node.json'), join(root, 'scripts', 'build-samples.ts'), out],
    { cwd: root, stdio: 'inherit', env }
  );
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
