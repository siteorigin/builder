// The Electron fuses and macOS entitlements packaged builds ship with (#3871), and the checks build/after-pack.cjs,
// scripts/release/verify-fuses.mjs and tests/e2e/packaged.mjs make of a packaged app. The binaries here are made up: a
// fuse wire is found by its sentinel anywhere in the file, as @electron/fuses finds it in Electron's own.
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { FUSES, asarHeaderHash, fuseConfig, fuseMismatches, packagedProblems } from '../../build/fuses.cjs';

const require = createRequire(import.meta.url);
const { load } = require('js-yaml') as { load(text: string): unknown };
const { createPackage } = require('@electron/asar') as { createPackage(src: string, dest: string): Promise<void> };

const SENTINEL = 'dL7pKGdnNz796PbbjQWNKmHXBZaB9tsX';
const [OFF, ON, REMOVED] = [48, 49, 114];
/** Electron 45's own wire (nine fuses, the last its WebAssembly trap handlers), before the build flips anything. */
const STOCK = [ON, OFF, ON, ON, OFF, OFF, OFF, ON, ON];
/** The wire a packaged build ships. */
const SHIPPED = [ON, OFF, OFF, OFF, ON, ON, OFF, ON, ON];

/** A stand-in Electron binary carrying `wire` (version 1) between other bytes. */
const binary = (wire: number[]) =>
  Buffer.concat([Buffer.from('\0ELF stand-in\0'), Buffer.from(SENTINEL), Buffer.from([1, wire.length, ...wire]), Buffer.from('\0rest')]);
const wireOf = (bytes: number[]) => ({ version: '1', ...Object.fromEntries(bytes.map((b, i) => [i, b])) });

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'so-fuses-'));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe('the fuses a packaged build ships with', () => {
  it('turns off NODE_OPTIONS and the inspector, and loads only an app.asar whose embedded hash it checks', () => {
    expect(FUSES).toEqual({
      RunAsNode: true,
      EnableNodeOptionsEnvironmentVariable: false,
      EnableNodeCliInspectArguments: false,
      EnableEmbeddedAsarIntegrityValidation: true,
      OnlyLoadAppFromAsar: true
    });
  });

  it('leaves cookie encryption alone: it would reach for the OS keychain, which the app never does unasked', () => {
    expect(FUSES).not.toHaveProperty('EnableCookieEncryption');
  });

  it('gives @electron/fuses each fuse by its place in the wire', () => {
    expect(fuseConfig()).toEqual({ version: '1', 0: true, 2: false, 3: false, 4: true, 5: true });
    expect(() => fuseConfig({ NoSuchFuse: true } as never)).toThrow('Unknown Electron fuse: NoSuchFuse');
  });

  it('flips them in the hook, before its signature, not through electron-builder.yml, which flips them after it', () => {
    const config = load(readFileSync('electron-builder.yml', 'utf8')) as Record<string, unknown>;
    expect(config).not.toHaveProperty('electronFuses');
    expect(config.afterPack).toBe('build/after-pack.cjs');
    const hook = readFileSync('build/after-pack.cjs', 'utf8');
    const flip = hook.indexOf('addElectronFuses(context, fuseConfig())');
    expect(flip).toBeGreaterThan(-1);
    expect(hook.indexOf("execFileSync('codesign'")).toBeGreaterThan(flip);
  });
});

describe('checking a fuse wire', () => {
  it('passes the shipped wire', () => {
    expect(fuseMismatches(wireOf(SHIPPED))).toEqual([]);
  });

  it('names every fuse left as Electron ships it', () => {
    expect(fuseMismatches(wireOf(STOCK))).toEqual([
      'EnableNodeOptionsEnvironmentVariable is on, expected off',
      'EnableNodeCliInspectArguments is on, expected off',
      'EnableEmbeddedAsarIntegrityValidation is off, expected on',
      'OnlyLoadAppFromAsar is off, expected on'
    ]);
  });

  it('fails RunAsNode turned off, which would stop the app running npm and project tests', () => {
    const off = [...SHIPPED];
    off[0] = OFF;
    expect(fuseMismatches(wireOf(off))).toEqual(['RunAsNode is off, expected on']);
  });

  it('fails a fuse this Electron removed, one its wire is too short for, and a wire of another version', () => {
    const removed = [...SHIPPED];
    removed[3] = REMOVED;
    expect(fuseMismatches(wireOf(removed))).toEqual(['EnableNodeCliInspectArguments is removed, expected off']);
    expect(fuseMismatches(wireOf(SHIPPED.slice(0, 5)))).toEqual(['OnlyLoadAppFromAsar is missing, expected on']);
    expect(fuseMismatches({ ...wireOf(SHIPPED), version: '2' })).toEqual(['the fuse wire is version 2, not 1']);
  });
});

describe('checking a packaged app', () => {
  it('reads a Linux executable’s wire, which has no embedded app.asar hash to check', async () => {
    const exe = join(dir, 'siteorigin-builder');
    writeFileSync(exe, binary(SHIPPED));
    expect(await packagedProblems(exe, 'linux')).toEqual([]);
    writeFileSync(exe, binary(STOCK));
    expect(await packagedProblems(exe, 'linux')).toEqual(fuseMismatches(wireOf(STOCK)).map((m) => `${exe}: ${m}`));
    expect(await packagedProblems(join(dir, 'missing'), 'linux')).toEqual([`${join(dir, 'missing')} does not exist`]);
  });

  it('hashes an archive’s header the way electron-builder embeds it', async () => {
    mkdirSync(join(dir, 'src'));
    writeFileSync(join(dir, 'src', 'index.js'), 'console.log(1)\n');
    await createPackage(join(dir, 'src'), join(dir, 'app.asar'));
    // @electron/asar's layout: a pickled size, then a pickled string holding the header's JSON.
    const archive = readFileSync(join(dir, 'app.asar'));
    const header = archive.subarray(16, 16 + archive.readUInt32LE(12)).toString('utf8');
    expect(JSON.parse(header).files['index.js']).toBeTruthy();
    const { createHash } = await import('node:crypto');
    expect(asarHeaderHash(join(dir, 'app.asar'))).toBe(createHash('sha256').update(header).digest('hex'));
  });

  // Info.plist is read with macOS's own plutil.
  it.runIf(process.platform === 'darwin')('checks a macOS app’s fuses and the app.asar hash in its Info.plist', async () => {
    const app = join(dir, 'Builder.app');
    const framework = join(app, 'Contents', 'Frameworks', 'Electron Framework.framework');
    mkdirSync(framework, { recursive: true });
    writeFileSync(join(framework, 'Electron Framework'), binary(SHIPPED));
    mkdirSync(join(dir, 'src'));
    writeFileSync(join(dir, 'src', 'index.js'), 'console.log(1)\n');
    mkdirSync(join(app, 'Contents', 'Resources'));
    await createPackage(join(dir, 'src'), join(app, 'Contents', 'Resources', 'app.asar'));
    const plist = (hash: string) => {
      const file = join(app, 'Contents', 'Info.plist');
      writeFileSync(
        file,
        JSON.stringify({ CFBundleName: 'Builder', ElectronAsarIntegrity: { 'Resources/app.asar': { algorithm: 'SHA256', hash } } })
      );
      execFileSync('/usr/bin/plutil', ['-convert', 'xml1', file]);
    };
    plist(asarHeaderHash(join(app, 'Contents', 'Resources', 'app.asar')));
    expect(await packagedProblems(app, 'darwin')).toEqual([]);
    plist('0'.repeat(64));
    expect(await packagedProblems(app, 'darwin')).toEqual([`${app}: the embedded Resources/app.asar hash does not match the archive`]);
    // Skipped where the hash cannot be read: a macOS app built on another platform.
    expect(await packagedProblems(app, 'darwin', { integrity: false })).toEqual([]);
  });
});

describe('the macOS entitlements', () => {
  it('are the JIT, loading a project’s own native modules and the microphone, and no App Sandbox keys for an app with no sandbox', () => {
    // Every key, whatever its value: the file holds nothing but the exceptions, and dictation's audio input (#4535).
    const keys = [...readFileSync('build/entitlements.mac.plist', 'utf8').matchAll(/<key>\s*([^<]+?)\s*<\/key>/g)].map((m) => m[1]);
    expect(keys).toEqual([
      'com.apple.security.cs.allow-jit',
      'com.apple.security.cs.disable-library-validation',
      'com.apple.security.device.audio-input'
    ]);
    // Each is granted: a key set to false would quietly refuse the microphone.
    expect(readFileSync('build/entitlements.mac.plist', 'utf8')).toMatch(
      /<key>com\.apple\.security\.device\.audio-input<\/key>\s*<true\/>/
    );
    const config = load(readFileSync('electron-builder.yml', 'utf8')) as { mac: Record<string, unknown> };
    expect(config.mac).toMatchObject({
      hardenedRuntime: true,
      entitlements: 'build/entitlements.mac.plist',
      entitlementsInherit: 'build/entitlements.mac.plist'
    });
  });
});
