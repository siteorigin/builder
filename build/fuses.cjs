// The Electron fuses every packaged build flips (#3871). build/after-pack.cjs flips them in the copied Electron binary
// before the app is signed and reads them back; scripts/release/verify-fuses.mjs (the release workflows) and
// tests/e2e/packaged.mjs check the packaged output. A fuse is a byte in the binary itself, so no command line,
// environment variable or file beside the app turns it back.
const { createHash } = require('node:crypto');
const { execFileSync } = require('node:child_process');
const { existsSync, readFileSync } = require('node:fs');
const { join } = require('node:path');
const { FuseV1Options, FuseVersion, getCurrentFuseWire } = require('@electron/fuses');
const { getRawHeader } = require('@electron/asar');

/** Each fuse the build sets, by its name in @electron/fuses' FuseV1Options, and the state it ships in. */
const FUSES = {
  // Stays on: the app runs its bundled npm and a project's own tests with its own executable as Node
  // (ELECTRON_RUN_AS_NODE in src/main/runtime/manager.ts and src/main/runtime/project-tests.ts), and ships no other
  // Node. Turning it off needs a Node runtime shipped and signed beside the app.
  RunAsNode: true,
  // Every process the executable runs ignores NODE_OPTIONS and NODE_EXTRA_CA_CERTS (Electron unsets both before any
  // of the app's code runs), so the environment cannot load code into the app. npm trusts the system's certificate
  // authorities instead (src/main/runtime/npm-run.ts), as the Git worker does.
  EnableNodeOptionsEnvironmentVariable: false,
  // No --inspect, --inspect-brk or SIGUSR1 debugger in the app's own processes. The executable run as Node still takes
  // them, as it takes any script it is given while RunAsNode is on. tests/e2e/packaged.mjs drives a copy with this
  // one fuse on.
  EnableNodeCliInspectArguments: false,
  // app.asar must match the hash electron-builder embeds before the afterPack hook: Info.plist's ElectronAsarIntegrity
  // on macOS, the INTEGRITY/ELECTRONASAR resource on Windows. Linux has none, and Electron checks its V8 snapshot there.
  EnableEmbeddedAsarIntegrityValidation: true,
  // The app starts from app.asar alone, never from an app folder or default_app.asar beside it.
  OnlyLoadAppFromAsar: true
};

/** The FuseConfig @electron/fuses' flipFuses takes for `fuses`. */
function fuseConfig(fuses = FUSES) {
  const config = { version: FuseVersion.V1 };
  for (const [name, on] of Object.entries(fuses)) {
    if (!(name in FuseV1Options)) throw new Error(`Unknown Electron fuse: ${name}`);
    config[FuseV1Options[name]] = on;
  }
  return config;
}

// A fuse's byte in the wire: '0' off, '1' on, 'r' removed from this Electron.
const STATE = { 48: 'off', 49: 'on', 114: 'removed' };

/** Where a fuse wire (getCurrentFuseWire's result) differs from `fuses`, as messages: empty when it matches. */
function fuseMismatches(wire, fuses = FUSES) {
  if (wire.version !== FuseVersion.V1) return [`the fuse wire is version ${wire.version}, not ${FuseVersion.V1}`];
  const wrong = [];
  for (const [name, on] of Object.entries(fuses)) {
    const byte = wire[FuseV1Options[name]];
    const state = byte === undefined ? 'missing' : (STATE[byte] ?? `unknown (${byte})`);
    if (state !== (on ? 'on' : 'off')) wrong.push(`${name} is ${state}, expected ${on ? 'on' : 'off'}`);
  }
  return wrong;
}

/** The SHA-256 of an asar archive's header, which is what Electron checks and electron-builder embeds. */
function asarHeaderHash(archive) {
  return createHash('sha256').update(getRawHeader(archive).headerString).digest('hex');
}

/** The macOS app's embedded hashes, by archive path relative to Contents (Info.plist's ElectronAsarIntegrity). */
function macIntegrity(app) {
  const plist = JSON.parse(
    execFileSync('/usr/bin/plutil', ['-convert', 'json', '-o', '-', '--', join(app, 'Contents', 'Info.plist')], { encoding: 'utf8' })
  );
  return Object.fromEntries(
    Object.entries(plist.ElectronAsarIntegrity ?? {}).map(([file, { algorithm, hash }]) => [file, { algorithm, hash }])
  );
}

/** The Windows executable's embedded hashes, by archive path relative to it (its INTEGRITY/ELECTRONASAR resource). */
function winIntegrity(exe) {
  const { NtExecutable, NtExecutableResource } = require('resedit');
  // ignoreCert: an Authenticode-signed executable parses too, its signature left as it is.
  const resource = NtExecutableResource.from(NtExecutable.from(readFileSync(exe), { ignoreCert: true }));
  const entry = resource.entries.find((e) => e.type === 'INTEGRITY' && e.id === 'ELECTRONASAR');
  if (!entry) return {};
  const list = JSON.parse(Buffer.from(entry.bin).toString('utf8'));
  return Object.fromEntries(list.map(({ file, alg, value }) => [file.split('\\').join('/'), { algorithm: alg, hash: value }]));
}

/**
 * Everything wrong with a packaged app's hardening, as messages: empty when its fuses are as `fuses` says and, on
 * macOS and Windows, the app.asar hash it embeds matches the archive. `binary` is the macOS .app, the Windows .exe or
 * the Linux executable; `platform` is the one it was built for. `integrity: false` skips the hash, which only a Mac
 * can read from a macOS app.
 */
async function packagedProblems(binary, platform, { fuses = FUSES, integrity = true } = {}) {
  if (!existsSync(binary)) return [`${binary} does not exist`];
  const problems = fuseMismatches(await getCurrentFuseWire(binary), fuses).map((m) => `${binary}: ${m}`);
  if (integrity && fuses.EnableEmbeddedAsarIntegrityValidation && (platform === 'darwin' || platform === 'win32')) {
    const [embedded, base] =
      platform === 'darwin' ? [macIntegrity(binary), join(binary, 'Contents')] : [winIntegrity(binary), join(binary, '..')];
    const key = platform === 'darwin' ? 'Resources/app.asar' : 'resources/app.asar';
    const want = embedded[key];
    if (!want) problems.push(`${binary}: no embedded integrity hash for ${key}`);
    else if (want.algorithm !== 'SHA256' || want.hash !== asarHeaderHash(join(base, key)))
      problems.push(`${binary}: the embedded ${key} hash does not match the archive`);
  }
  return problems;
}

module.exports = { FUSES, fuseConfig, fuseMismatches, asarHeaderHash, packagedProblems };
