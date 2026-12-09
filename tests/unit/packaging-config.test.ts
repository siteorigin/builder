// What electron-builder.yml puts in the packaged app's metadata (#824). The built Info.plist itself is checked by
// the packaged smoke test (tests/e2e/packaged.mjs).
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { posix } from 'node:path';
import { describe, expect, it } from 'vitest';
import { PUBLISH_URL } from '../../scripts/release/feed';
import { selectArtifacts } from '../../scripts/release/generate-update-metadata';

// The YAML reader electron-builder itself loads this file with.
const { load } = createRequire(import.meta.url)('js-yaml') as { load(text: string): unknown };
type Resources = Array<{ from: string; to: string }>;
const config = load(readFileSync('electron-builder.yml', 'utf8')) as {
  files: string[];
  extraResources: Resources;
  mac: { category: string; extendInfo?: Record<string, unknown>; target: string[]; extraResources?: Resources; files?: string[] };
  linux: { category: string; target: string[]; extraResources?: Resources; files?: string[] };
  win: { target: string[]; extraResources?: Resources; files?: string[] };
  artifactName: string;
  publish: { provider: string; url: string };
  protocols?: Array<{ name: string; schemes: string[] }>;
};

describe('the packaged app’s metadata', () => {
  // Electron's stock Info.plist asks for all of these. The app denies those permissions, and electron-builder
  // drops a key that mac.extendInfo sets to null.
  it.each([
    'NSAudioCaptureUsageDescription',
    'NSBluetoothAlwaysUsageDescription',
    'NSBluetoothPeripheralUsageDescription',
    'NSCameraUsageDescription'
  ])('removes %s from the macOS bundle', (key) => {
    expect(config.mac.extendInfo).toHaveProperty(key, null);
  });

  it('says why it asks for the microphone, which on-device dictation hears and nothing sends anywhere (#4535)', () => {
    const why = config.mac.extendInfo?.NSMicrophoneUsageDescription;
    expect(why).toEqual(
      expect.stringMatching(/^SiteOrigin Builder turns what you say into text on this computer\b.*never sent anywhere\.$/)
    );
  });

  it('unpacks the dictation engine’s native module with the libraries beside it, which cannot load from inside the archive', () => {
    expect((config as unknown as { asarUnpack: string[] }).asarUnpack).toContain('**/node_modules/sherpa-onnx-*/**/*');
  });

  it('ships the app icon beside the resources on Windows and Linux, where About and a Linux window read it (window-icon.ts)', () => {
    for (const platform of [config.win, config.linux])
      expect(platform.extraResources).toContainEqual({ from: 'build/icon-flat.png', to: 'icon.png' });
  });

  it('declares the siteorigin:// scheme, so macOS and Linux hand its links to the app (#4578)', () => {
    expect(config.protocols).toEqual([expect.objectContaining({ schemes: ['siteorigin'] })]);
  });

  it('takes a folder dropped on its Dock icon, never as the default app for folders (#4563)', () => {
    expect(config.mac.extendInfo?.CFBundleDocumentTypes).toEqual([
      { CFBundleTypeName: 'Folder', CFBundleTypeRole: 'Viewer', LSHandlerRank: 'Alternate', LSItemContentTypes: ['public.folder'] }
    ]);
  });

  it('files the app under graphics on macOS and Linux, not under developer tools', () => {
    expect(config.mac.category).toBe('public.app-category.graphics-design');
    expect(config.linux.category).toBe('Graphics;Publishing');
  });
});

describe('the theme packs the installers carry', () => {
  it('carry no theme: neither the committed releases nor the development fixtures (#2336, #5017)', () => {
    const copied = [config, config.mac, config.win, config.linux]
      .flatMap((c) => c.extraResources ?? [])
      .map((r) => posix.normalize(r.from));
    expect(copied.length).toBeGreaterThan(0);
    // Neither folder of committed releases nor one that holds them.
    for (const from of copied) expect(from).not.toMatch(/^(\.\/?$|resources\/?$|resources\/(packs|packs-dev|\*)(\/|$))/);
    // Nor do the archive's files, for any platform.
    const files = [config, config.mac, config.win, config.linux].flatMap((c) => c.files ?? []);
    for (const pattern of files.filter((f) => !f.startsWith('!'))) expect(pattern).not.toMatch(/^(\.\/)?(resources|\*)/);
  });
});

// The release workflows publish what electron-builder writes, and the update feed lists it (docs/releasing.md).
describe('the installers the release feed lists', () => {
  it('builds an update zip beside the macOS DMG, which Squirrel.Mac installs updates from', () => {
    expect(config.mac.target).toEqual(expect.arrayContaining(['dmg', 'zip']));
  });

  it('bundles the download domain the release workflows publish to as the update feed', () => {
    expect(config.publish).toEqual({ provider: 'generic', url: PUBLISH_URL });
  });

  it('names each installer the way the feed generator picks them out, one per architecture', () => {
    const name = (os: string, arch: string, ext: string) =>
      config.artifactName
        .replace('${name}', 'siteorigin-builder')
        .replace('${version}', '0.1.0')
        .replace('${os}', os)
        .replace('${arch}', arch)
        .replace('${ext}', ext);
    expect(selectArtifacts('mac', [name('mac', 'arm64', 'zip'), name('mac', 'x64', 'zip'), name('mac', 'arm64', 'dmg')])).toEqual([
      'siteorigin-builder-0.1.0-mac-x64.zip',
      'siteorigin-builder-0.1.0-mac-arm64.zip'
    ]);
    expect(selectArtifacts('windows', [name('win', 'x64', 'exe')])).toEqual(['siteorigin-builder-0.1.0-win-x64.exe']);
    expect(selectArtifacts('linux', [name('linux', 'x86_64', 'AppImage')])).toEqual(['siteorigin-builder-0.1.0-linux-x86_64.AppImage']);
  });
});
