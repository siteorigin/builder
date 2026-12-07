// The app's third-party notices (issue #823): which package owns a bundled module, what licence text a package carries,
// and the notices file built from the bundles, the shipped packages and the theme packs' fonts.
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import type { MenuItemConstructorOptions } from 'electron';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as notices from '../../build/notices.cjs';
import { appMenuTemplate, NOTICES_FILE, noticesFile } from '../../src/main/app-menu';

let root: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'so-notices-'));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

/** Write files under the fixture root: path → contents (objects as JSON). */
function files(tree: Record<string, string | object>) {
  for (const [rel, body] of Object.entries(tree)) {
    const file = join(root, rel);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, typeof body === 'string' ? body : JSON.stringify(body));
  }
}

const pkg = (name: string, version: string, extra: object = {}) => ({ name, version, license: 'MIT', ...extra });

describe('the package that owns a bundled module', () => {
  it('keeps scoped and nested packages and drops query suffixes and virtual prefixes', () => {
    expect(notices.packageRootOf('/r/node_modules/react/cjs/react.production.js')).toBe('/r/node_modules/react');
    expect(notices.packageRootOf('/r/node_modules/@codemirror/view/dist/index.js')).toBe('/r/node_modules/@codemirror/view');
    expect(notices.packageRootOf('/r/node_modules/a/node_modules/b/index.js?commonjs-exports')).toBe('/r/node_modules/a/node_modules/b');
    expect(notices.packageRootOf('\0/r/node_modules/@radix-ui/react-menu/dist/index.mjs?v=1')).toBe('/r/node_modules/@radix-ui/react-menu');
    expect(notices.packageRootOf('C:\\r\\node_modules\\svelte\\compiler\\index.js'.split('\\').join('/'))).toBe('C:/r/node_modules/svelte');
    // A submanifest such as svelte/compiler/package.json belongs to its package, not to a package of its own.
    expect(notices.packageRootOf('/r/node_modules/svelte/compiler/package.json')).toBe('/r/node_modules/svelte');
  });

  it('owns nothing outside node_modules', () => {
    expect(notices.packageRootOf('/r/src/renderer/src/App.tsx')).toBeNull();
    expect(notices.packageRootOf('\0vite/modulepreload-polyfill.js')).toBeNull();
    expect(notices.packageRootOf('/r/node_modules/@scope')).toBeNull();
    expect(notices.packageRootOf('/r/node_modules/.vite/deps/x.js')).toBeNull();
  });

  it('records the packages of every chunk and asset of a build, sorted, for the notices to read', () => {
    files({
      'node_modules/react/package.json': pkg('react', '19.3.1'),
      'node_modules/@fontsource-variable/inter/package.json': pkg('@fontsource-variable/inter', '5.3.0', { license: 'OFL-1.1' })
    });
    const out = join(root, '.tmp/notices/renderer.json');
    files({
      'node_modules/vite/package.json': pkg('vite', '8.3.8'),
      'node_modules/rolldown/package.json': pkg('rolldown', '1.2.19'),
      'node_modules/x/node_modules/react/package.json': pkg('react', '19.3.1')
    });
    const plugin = notices.bundledPackagesPlugin('renderer', out);
    plugin.configResolved({ root: join(root, 'src/renderer') });
    plugin.buildStart();
    plugin.generateBundle(
      {},
      {
        'index.js': {
          type: 'chunk',
          moduleIds: [
            join(root, 'src/App.tsx'),
            join(root, 'node_modules/react/index.js'),
            join(root, 'node_modules/react/cjs/react.js'),
            '\0vite/preload-helper.js'
          ]
        },
        // Vite names an asset relative to the build's root.
        'inter.woff2': { type: 'asset', originalFileNames: ['../../node_modules/@fontsource-variable/inter/files/inter.woff2'] },
        // The bundler's own helpers come from virtual modules.
        'vendor.js': {
          type: 'chunk',
          moduleIds: [
            '\0rolldown/runtime.js',
            '\0vite/preload-helper.js',
            '\0@oxc-project+runtime@0.156.0/helpers/esm/taggedTemplateLiteral.js',
            '\0@oxc-project+runtime@0.156.0/helpers/esm/defineProperty.js',
            '\0commonjsHelpers.js'
          ]
        },
        // A second copy of one package version, nested elsewhere, is listed too: the notices merge their texts.
        'nested.js': { type: 'chunk', moduleIds: [join(root, 'node_modules/x/node_modules/react/index.js')] },
        // A module whose package is not installed where the id says is not listed.
        'gone.js': { type: 'chunk', modules: { [join(root, 'node_modules/gone/index.js')]: {} } }
      }
    );
    plugin.writeBundle();
    const written = JSON.parse(readFileSync(out, 'utf8'));
    expect(written.packages.map((p: { name: string; version: string; dir?: string }) => [p.name, p.version, p.dir])).toEqual([
      ['@fontsource-variable/inter', '5.3.0', join(root, 'node_modules/@fontsource-variable/inter')],
      ['@oxc-project/runtime', '0.156.0', undefined],
      ['react', '19.3.1', join(root, 'node_modules/react')],
      ['react', '19.3.1', join(root, 'node_modules/x/node_modules/react')],
      ['rolldown', '1.2.19', join(root, 'node_modules/rolldown')],
      ['vite', '8.3.8', join(root, 'node_modules/vite')]
    ]);
    // The oxc helpers are Babel's, under its MIT licence, carried with the build.
    const oxc = written.packages[1].notice;
    expect([oxc.licence, oxc.missing, oxc.texts[0].text]).toEqual([
      'MIT',
      false,
      expect.stringMatching(
        /^MIT License\n\nCopyright \(c\) 2014-present Sebastian McKenzie and other contributors\n\nPermission is hereby granted/
      )
    ]);
    // The notices read the bundle's packages back: a folder for an installed package, the notice itself for a helper.
    files({ '.tmp/notices/main.json': { target: 'main', packages: [] }, '.tmp/notices/preload.json': { target: 'preload', packages: [] } });
    mkdirSync(join(root, '.tmp/notices'), { recursive: true });
    writeFileSync(join(root, '.tmp/notices/renderer.json'), readFileSync(out));
    expect(notices.bundledPackages(join(root, '.tmp/notices')).renderer[1]).toEqual(oxc);
    expect(written.packages.length).toBe(6);
  });

  it("records a worker's packages, bundled of its own during the build, with the build's (#4277)", () => {
    files({
      'node_modules/react/package.json': pkg('react', '19.3.1'),
      'node_modules/zod/package.json': pkg('zod', '4.1.0')
    });
    const out = join(root, '.tmp/notices/renderer.json');
    const plugin = notices.bundledPackagesPlugin('renderer', out);
    plugin.configResolved({ root: join(root, 'src/renderer') });
    plugin.buildStart();
    // The worker is bundled while the build runs, and comes into it as its finished script alone.
    plugin
      .worker()
      .generateBundle({}, { 'assets/workers/w-1.js': { type: 'chunk', moduleIds: [join(root, 'node_modules/zod/index.js')] } });
    plugin.generateBundle(
      {},
      {
        'index.js': { type: 'chunk', moduleIds: [join(root, 'node_modules/react/index.js')] },
        'assets/workers/w-1.js': { type: 'asset', originalFileNames: [] }
      }
    );
    plugin.writeBundle();
    const written = JSON.parse(readFileSync(out, 'utf8'));
    expect(written.packages.map((p: { name: string }) => p.name)).toEqual(['react', 'zod']);
  });

  it('refuses to package when a bundle has not been built', () => {
    files({
      '.tmp/notices/main.json': { target: 'main', packages: [] },
      '.tmp/notices/renderer.json': { target: 'renderer', packages: [] }
    });
    expect(() => notices.bundledPackages(join(root, '.tmp/notices'))).toThrow(/preload\.json is missing: run electron-vite build/);
  });
});

describe('the licence text a package carries', () => {
  it('reads every licence file, however it is spelled, and vendored ones inside the package', () => {
    files({
      'p/package.json': pkg('openai', '7.62.0', {
        license: 'Apache-2.0',
        repository: { url: 'git+https://github.com/openai/openai-node.git' }
      }),
      'p/LICENSE': 'Apache License\r\nVersion 2.0',
      'p/NOTICE.md': 'Copyright OpenAI',
      'p/src/internal/qs/LICENSE.md': 'qs: BSD-3-Clause, Copyright Jordan Harband',
      'p/README.md': '# openai\n\n## License\n\nApache-2.0',
      // Not licences: a nested package's own (it is a package of its own), node_modules, and a file merely named like one.
      'p/node_modules/dep/LICENSE': 'nested',
      'p/vendor/inner/package.json': pkg('inner', '1.0.0'),
      'p/vendor/inner/LICENSE': 'inner package',
      'p/licensed-files.js': 'code'
    });
    expect(notices.readPackage(join(root, 'p'))).toEqual({
      name: 'openai',
      version: '7.62.0',
      licence: 'Apache-2.0',
      repository: 'https://github.com/openai/openai-node.git',
      texts: [
        { file: 'LICENSE', text: 'Apache License\nVersion 2.0' },
        { file: 'NOTICE.md', text: 'Copyright OpenAI' },
        { file: 'src/internal/qs/LICENSE.md', text: 'qs: BSD-3-Clause, Copyright Jordan Harband' }
      ],
      missing: false
    });
    for (const name of [
      'LICENCE',
      'license.txt',
      'LICENSE-MIT',
      'COPYING',
      'COPYRIGHT',
      'ThirdPartyNotices.txt',
      'third-party-notices.md',
      'THIRD-PARTY-LICENSE',
      'third_party_licenses.txt'
    ])
      expect(notices.LICENCE_FILE.test(name), name).toBe(true);
    for (const name of ['licensed.js', 'README.md', 'notices.cjs', 'package.json'])
      expect(notices.LICENCE_FILE.test(name), name).toBe(false);
  });

  it('keeps a third-party licence file beside the package’s own, and leaves out code merely named like a licence', () => {
    files({
      'r/package.json': pkg('rolldown', '1.2.19'),
      'r/LICENSE': 'MIT, VoidZero; see THIRD-PARTY-LICENSE',
      'r/THIRD-PARTY-LICENSE': 'Rollup contributors; Evan Wallace',
      'r/bin/license.js': 'module.exports = 1',
      'r/icons/copyright.mjs': 'export default 1',
      'r/types/license.d.ts': 'export {}',
      'r/a/b/c/d/LICENSE': 'four folders down',
      'r/a/b/c/d/e/LICENSE': 'too deep'
    });
    expect(notices.readPackage(join(root, 'r')).texts.map((t) => t.file)).toEqual(['LICENSE', 'THIRD-PARTY-LICENSE', 'a/b/c/d/LICENSE']);
  });

  it('with no licence file, follows SEE LICENSE IN, then the README’s Licence section, and otherwise says it is missing', () => {
    files({
      'a/package.json': pkg('a', '1.0.0', { license: 'SEE LICENSE IN terms.txt' }),
      'a/terms.txt': 'Terms of a',
      'a/README.md': '# a\n\n## License\n\nCopyright a, licensed under its README',
      'b/package.json': pkg('@img/sharp-libvips-darwin-arm64', '1.3.4', { license: 'LGPL-3.0-or-later' }),
      'b/README.md':
        '# libvips\n\nPrebuilt binaries.\n\n## Licensing\n\nCopyright the libvips authors, licensed under LGPL-3.0-or-later.\n\n### Bundled\n\nlibpng, mozjpeg\n\n## Building\n\nnot this',
      'c/package.json': pkg('is-reference', '3.0.3'),
      'c/README.md': '# is-reference\n\nNo licence heading here.',
      'e/package.json': pkg('locate-character', '3.0.0'),
      'e/README.md': '# locate-character\n\n## License\n\nMIT',
      'f/package.json': pkg('@img/sharp-libvips-linux-x64', '1.3.4', { license: 'LGPL-3.0-or-later' }),
      'f/README.md':
        '# libvips\n\n## Licensing\n\n| libimagequant | [BSD-2-Clause](https://github.com/lovell/libimagequant/blob/main/COPYRIGHT) |\n| zlib | https://zlib.net/COPYRIGHT |',
      'd/package.json': { name: 'old', version: '0.1.0', licenses: [{ type: 'MIT' }, { type: 'Apache-2.0' }] }
    });
    const a = notices.readPackage(join(root, 'a'));
    expect([a.texts, a.missing]).toEqual([[{ file: 'terms.txt', text: 'Terms of a' }], false]);
    const b = notices.readPackage(join(root, 'b'));
    expect([b.texts, b.missing]).toEqual([
      [
        {
          file: 'README.md',
          text: '## Licensing\n\nCopyright the libvips authors, licensed under LGPL-3.0-or-later.\n\n### Bundled\n\nlibpng, mozjpeg'
        }
      ],
      false
    ]);
    // A section that only names the licence is kept, but the package still counts as carrying no licence text.
    const e = notices.readPackage(join(root, 'e'));
    expect([e.texts, e.missing]).toEqual([[{ file: 'README.md', text: '## License\n\nMIT' }], true]);
    // A link to a file named COPYRIGHT is not a copyright notice.
    expect(notices.readPackage(join(root, 'f')).missing).toBe(true);
    const c = notices.readPackage(join(root, 'c'));
    expect([c.licence, c.texts, c.missing]).toEqual(['MIT', [], true]);
    expect(notices.readPackage(join(root, 'd')).licence).toBe('(MIT OR Apache-2.0)');
  });

  it('finds every installed package, scoped and nested', () => {
    files({
      'node_modules/a/package.json': pkg('a', '1.0.0'),
      'node_modules/a/node_modules/b/package.json': pkg('b', '2.0.0'),
      'node_modules/@s/c/package.json': pkg('@s/c', '3.0.0'),
      'node_modules/.bin/x': '',
      'node_modules/not-a-package/index.js': ''
    });
    expect(
      notices.packagesUnder(join(root, 'node_modules')).map((d) =>
        d
          .slice(root.length + 1)
          .split('\\')
          .join('/')
      )
    ).toEqual(['node_modules/@s/c', 'node_modules/a', 'node_modules/a/node_modules/b']);
    expect(notices.packagesUnder(join(root, 'nowhere'))).toEqual([]);
  });

  it('takes the production packages from the lockfile, never the development-only ones', () => {
    files({
      'package-lock.json': {
        packages: {
          '': {},
          'node_modules/svelte': {},
          'node_modules/react': { dev: true },
          'node_modules/@img/sharp-linux-x64': { optional: true },
          'node_modules/fsevents': { devOptional: true },
          'node_modules/@img/sharp-win32-x64': {}
        }
      },
      'node_modules/svelte/package.json': pkg('svelte', '5.59.1'),
      'node_modules/react/package.json': pkg('react', '19.3.1'),
      'node_modules/@img/sharp-linux-x64/package.json': pkg('@img/sharp-linux-x64', '0.35.5'),
      'node_modules/fsevents/package.json': pkg('fsevents', '2.3.3')
    });
    // A platform package that is not installed here is not shipped from here.
    expect(
      notices.productionPackages(root).map((d) =>
        d
          .slice(root.length + 1)
          .split('\\')
          .join('/')
      )
    ).toEqual(['node_modules/@img/sharp-linux-x64', 'node_modules/svelte']);
  });

  it('adds the Public Suffix List’s own terms to the package built from it, which its licence file leaves out', () => {
    const tldts = notices.readPackage(join(process.cwd(), 'node_modules', 'tldts'));
    expect(tldts.texts.map((t: { file: string }) => t.file)).toEqual(['LICENSE', 'Public Suffix List']);
    expect(tldts.texts[1].text).toMatch(/Mozilla Public License, v\. 2\.0.*publicsuffix\.org\/list\/public_suffix_list\.dat/);
    expect(tldts.missing).toBe(false);
  });

  it('gives a Rolldown binding with no licence text the licence of the same Rolldown version it is built from', () => {
    files({
      't/node_modules/rolldown/package.json': pkg('rolldown', '1.2.19'),
      't/node_modules/rolldown/LICENSE': 'MIT License\n\nCopyright (c) 2024-present VoidZero Inc.',
      't/node_modules/@rolldown/binding-darwin-arm64/package.json': pkg('@rolldown/binding-darwin-arm64', '1.2.19'),
      't/node_modules/@rolldown/binding-darwin-arm64/README.md': '# binding\n\nThe native part of Rolldown.',
      // A README whose Licence section only points at a file it doesn't ship: Rolldown's licence still comes with it.
      'r/node_modules/rolldown/package.json': pkg('rolldown', '1.2.19'),
      'r/node_modules/rolldown/LICENSE': 'MIT License (Rolldown)',
      'r/node_modules/@rolldown/binding-linux-x64-gnu/package.json': pkg('@rolldown/binding-linux-x64-gnu', '1.2.19'),
      'r/node_modules/@rolldown/binding-linux-x64-gnu/README.md': '# binding\n\n## License\n\nCopyright (c) see [LICENSE](./LICENSE).',
      // Another version of Rolldown gives a binding nothing, and a package that is no binding takes nothing from the
      // same version.
      'u/node_modules/rolldown/package.json': pkg('rolldown', '1.3.0'),
      'u/node_modules/rolldown/LICENSE': 'newer',
      'u/node_modules/@rolldown/binding-darwin-arm64/package.json': pkg('@rolldown/binding-darwin-arm64', '1.2.19'),
      't/node_modules/other/package.json': pkg('other', '1.2.19')
    });
    const binding = notices.readPackage(join(root, 't/node_modules/@rolldown/binding-darwin-arm64'));
    expect(binding.texts).toEqual([{ file: 'rolldown/LICENSE', text: 'MIT License\n\nCopyright (c) 2024-present VoidZero Inc.' }]);
    expect(binding.missing).toBe(false);
    const pointed = notices.readPackage(join(root, 'r/node_modules/@rolldown/binding-linux-x64-gnu'));
    expect(pointed.texts.map((t: { file: string }) => t.file)).toEqual(['README.md', 'rolldown/LICENSE']);
    expect(pointed.missing).toBe(false);
    for (const dir of ['u/node_modules/@rolldown/binding-darwin-arm64', 't/node_modules/other']) {
      const p = notices.readPackage(join(root, dir));
      expect(p.texts, dir).toEqual([]);
      expect(p.missing, dir).toBe(true);
    }
  });

  it('gives the dictation engine’s packages, which carry no licence text, sherpa-onnx’s and ONNX Runtime’s (#4535)', () => {
    const modules = join(process.cwd(), 'node_modules');
    const wrapper = notices.readPackage(join(modules, 'sherpa-onnx-node'));
    expect(wrapper.texts.map((t: { file: string }) => t.file)).toContain('sherpa-onnx.LICENSE');
    expect(wrapper.texts.find((t: { file: string }) => t.file === 'sherpa-onnx.LICENSE')?.text).toMatch(
      /^Apache License\s+Version 2\.0, January 2004/
    );
    expect(wrapper.missing).toBe(false);
    // The native build installed for this computer, whichever it is: its module and ONNX Runtime's libraries.
    const builds = readdirSync(modules).filter((n) => /^sherpa-onnx-(darwin|linux|win)-/.test(n));
    expect(builds.length).toBeGreaterThan(0);
    for (const name of builds) {
      const build = notices.readPackage(join(modules, name));
      const files = build.texts.map((t: { file: string }) => t.file);
      expect(files, name).toEqual(
        expect.arrayContaining(['sherpa-onnx.LICENSE', 'onnxruntime.LICENSE', 'onnxruntime-ThirdPartyNotices.txt'])
      );
      // What ONNX Runtime is built from, Protocol Buffers' binary-redistribution notice among it.
      const thirdParty = build.texts.find((t: { file: string }) => t.file === 'onnxruntime-ThirdPartyNotices.txt')?.text ?? '';
      expect(thirdParty).toMatch(/^THIRD PARTY SOFTWARE NOTICES AND INFORMATION/);
      expect(thirdParty).toContain('protocolbuffers/protobuf');
      expect(thirdParty.length).toBeGreaterThan(300_000);
      expect(build.texts.find((t: { file: string }) => t.file === 'onnxruntime.LICENSE')?.text).toMatch(
        /^MIT License\n\nCopyright \(c\) Microsoft Corporation/
      );
      expect(build.missing, name).toBe(false);
    }
  });

  it('carries Lucide’s ISC licence with the Feather attribution it keeps', () => {
    const lucide = notices.readPackage(join(process.cwd(), 'node_modules', 'lucide-react'));
    expect(lucide.licence).toBe('ISC');
    const text = lucide.texts.map((t) => t.text).join('\n');
    expect(text).toMatch(/ISC License[\s\S]*Permission to use, copy, modify/);
    expect(text).toMatch(/Copyright \(c\) 2013-present Cole Bemis/);
  });

  it('ships the bundled Git and every package it loads, none of them native code, with Git’s own licence text', () => {
    const repo = process.cwd();
    const lock = JSON.parse(readFileSync(join(repo, 'package-lock.json'), 'utf8')) as {
      packages: Record<string, { version?: string; dependencies?: Record<string, string> }>;
    };
    // What Node loads for isomorphic-git: each dependency from the nearest node_modules up from the package needing it.
    const closure = new Set<string>();
    const visit = (at: string) => {
      if (closure.has(at)) return;
      closure.add(at);
      for (const dep of Object.keys(lock.packages[at]?.dependencies ?? {})) {
        let from = at;
        while (!lock.packages[`${from}/node_modules/${dep}`] && from.includes('/node_modules/'))
          from = from.slice(0, from.lastIndexOf('/node_modules/'));
        visit(lock.packages[`${from}/node_modules/${dep}`] ? `${from}/node_modules/${dep}` : `node_modules/${dep}`);
      }
    };
    visit('node_modules/isomorphic-git');
    // Pinned exactly, and what is installed is what the lockfile says.
    const pinned = (JSON.parse(readFileSync(join(repo, 'package.json'), 'utf8')) as { dependencies: Record<string, string> }).dependencies[
      'isomorphic-git'
    ];
    expect(pinned).toMatch(/^\d+\.\d+\.\d+$/);
    expect((lock.packages['node_modules/isomorphic-git'] as { version?: string }).version).toBe(pinned);
    expect(
      (JSON.parse(readFileSync(join(repo, 'node_modules', 'isomorphic-git', 'package.json'), 'utf8')) as { version: string }).version
    ).toBe(pinned);
    const shipped = notices.productionPackages(repo).map((d) =>
      d
        .slice(repo.length + 1)
        .split('\\')
        .join('/')
    );
    expect(closure.size).toBeGreaterThan(10);
    expect(shipped).toEqual(expect.arrayContaining([...closure]));
    for (const dir of closure)
      expect(
        readdirSync(join(repo, dir), { recursive: true })
          .map(String)
          .filter((f) => /\.(node|dylib|dll|exe)$|\.so(\.\d+)*$/.test(f)),
        dir
      ).toEqual([]);
    const { text } = notices.buildNotices({ parts: { shipped: [...closure].map((d) => join(repo, d)) } });
    const entry = text.split(`${'='.repeat(78)}\n`).find((e) => e.startsWith('isomorphic-git '));
    expect(entry?.startsWith(`isomorphic-git ${pinned}\n`)).toBe(true);
    expect(entry).toMatch(
      /^isomorphic-git 1\.\d+\.\d+\nLicence: MIT\nSource: \S*isomorphic-git\S*\nIncluded in: shipped with the app\n\n--- LICENSE\.md ---\n\nCopyright 2017-\d+ the 'isomorphic-git' authors\n\nPermission is hereby granted/
    );
  });
});

describe('the notices file', () => {
  const fixture = () => {
    files({
      'node_modules/react/package.json': pkg('react', '19.3.1'),
      'node_modules/react/LICENSE': 'MIT License\n\nCopyright (c) Meta Platforms',
      'node_modules/svelte/package.json': pkg('svelte', '5.59.1'),
      'node_modules/svelte/LICENSE.md': 'Copyright (c) 2016 Svelte contributors',
      'node_modules/locate-character/package.json': pkg('locate-character', '3.0.0'),
      'packs/foundation/pack.json': {
        name: 'Foundation',
        fonts: [
          {
            name: 'Inter',
            family: 'Inter Variable',
            license: 'OFL-1.1',
            notice: 'Copyright 2020 The Inter Project Authors\r\nSIL OPEN FONT LICENSE Version 1.1'
          }
        ]
      },
      'packs/atlas/pack.json': {
        name: 'Atlas',
        fonts: [
          {
            name: 'Inter',
            family: 'Inter Variable',
            license: 'OFL-1.1',
            notice: 'Copyright 2020 The Inter Project Authors\nSIL OPEN FONT LICENSE Version 1.1'
          },
          { name: 'Fraunces', family: 'Fraunces Variable', license: 'OFL-1.1', notice: 'Copyright 2018 The Fraunces Project Authors' }
        ]
      },
      'packs/.staging/x/pack.json': { name: 'never', fonts: [{ name: 'Never', family: 'Never', license: 'OFL-1.1', notice: 'x' }] }
    });
    const nm = (n: string) => join(root, 'node_modules', n);
    return {
      parts: {
        renderer: [nm('react'), nm('svelte')],
        main: [nm('svelte')],
        shipped: [nm('svelte'), nm('locate-character')],
        starter: [
          {
            name: 'vite',
            version: '8.3.8',
            licence: 'MIT',
            repository: null,
            texts: [{ file: 'LICENSE.md', text: 'Copyright (c) 2019-present VoidZero Inc.' }],
            missing: false
          }
        ]
      },
      packsDirs: [join(root, 'packs'), join(root, 'nowhere')]
    };
  };

  it('lists each package version once with where it ships and its full licence text, then each font family', () => {
    const { text, missing } = notices.buildNotices(fixture());
    expect(text).toMatch(
      /^SiteOrigin Builder: third-party notices\n\nSiteOrigin Builder is licensed under the Apache License, Version 2.0: see LICENSE.txt/
    );
    expect(text).toContain('Packages: 4. Font families: 2.');
    const rule = '='.repeat(78);
    const entries = text.split(`${rule}\n`).slice(1);
    expect(entries.map((e) => e.split('\n')[0])).toEqual([
      'locate-character 3.0.0',
      'react 19.3.1',
      'svelte 5.59.1',
      'vite 8.3.8',
      'Font: Fraunces (Fraunces Variable)',
      'Font: Inter (Inter Variable)'
    ]);
    expect(entries[2]).toBe(
      'svelte 5.59.1\nLicence: MIT\nIncluded in: compiled into the app; compiled into the editor; shipped with the app\n\n--- LICENSE.md ---\n\nCopyright (c) 2016 Svelte contributors\n\n'
    );
    expect(entries[0]).toContain('The package carries no licence text; its declared licence is above.');
    expect(entries[3]).toContain("Included in: the website starter's tools, shipped with the app");
    // One family with the same notice in two packs is listed once, with both packs.
    expect(entries[5]).toBe(
      'Font: Inter (Inter Variable)\nLicence: OFL-1.1\nIncluded in theme packs: Atlas, Foundation\n\nCopyright 2020 The Inter Project Authors\nSIL OPEN FONT LICENSE Version 1.1\n'
    );
    expect(missing).toEqual(['locate-character@3.0.0 (MIT)']);
  });

  it('lists each font library family the app ships with its package and full licence (#1916)', () => {
    const { text } = notices.buildNotices({ parts: {}, libraryDir: join(process.cwd(), 'resources', 'font-library') });
    const library = JSON.parse(readFileSync(join(process.cwd(), 'resources', 'font-library', 'library.json'), 'utf8')) as Record<
      string,
      { family: string }
    >;
    expect(text).toContain(`Packages: 0. Font families: ${Object.keys(library).length}.`);
    const mono = text.split(`${'='.repeat(78)}\n`).find((e) => e.startsWith('Font: JetBrains Mono '))!;
    expect(mono).toMatch(
      /^Font: JetBrains Mono \(@fontsource-variable\/jetbrains-mono@5\.3\.0\)\nLicence: OFL-1\.1\nIncluded in: the font library\n\n.*SIL Open Font License/s
    );
  });

  it('keeps every distinct notice of two copies of one package version', () => {
    const copy = (texts: { file: string; text: string }[]) => ({
      name: 'semver',
      version: '7.8.6',
      licence: 'ISC',
      repository: null,
      texts,
      missing: !texts.length
    });
    const { text, missing } = notices.buildNotices({
      parts: {
        shipped: [copy([{ file: 'LICENSE', text: 'ISC, Isaac Z. Schlueter' }])],
        npm: [
          copy([
            { file: 'LICENSE', text: 'ISC, Isaac Z. Schlueter' },
            { file: 'NOTICE', text: 'an extra notice' }
          ]),
          copy([])
        ]
      }
    });
    expect(text.split('='.repeat(78) + '\n')[1]).toBe(
      'semver 7.8.6\nLicence: ISC\nIncluded in: npm, which sets projects up; shipped with the app\n\n--- LICENSE ---\n\nISC, Isaac Z. Schlueter\n\n--- NOTICE ---\n\nan extra notice\n'
    );
    expect(missing).toEqual(['semver@7.8.6 (ISC)']);
  });

  it('is the same file whatever order the packages and packs are read in', () => {
    const input = fixture();
    const shuffled = {
      parts: Object.fromEntries(
        Object.entries(input.parts)
          .reverse()
          .map(([k, v]) => [k, [...v].reverse()])
      ),
      packsDirs: [...input.packsDirs].reverse()
    };
    expect(notices.buildNotices(shuffled).text).toBe(notices.buildNotices(input).text);
  });

  it('warns about the packages with no licence text, and says nothing when there are none', () => {
    const said: string[] = [];
    notices.warnMissing([], (m) => said.push(m));
    notices.warnMissing(['a@1.0.0 (MIT)', 'b@2.0.0 (ISC)'], (m) => said.push(m));
    expect(said).toEqual([
      'Third-party notices: 2 package(s) carry no licence text, so only their declared licence is listed:\n  a@1.0.0 (MIT)\n  b@2.0.0 (ISC)'
    ]);
  });
});

describe('Help > Third-Party Notices', () => {
  it('is in the menu on every platform, with or without a project, and opens the notices', () => {
    for (const platform of ['darwin', 'win32', 'linux'] as const)
      for (const open of [true, false]) {
        let opened = 0;
        const menu = appMenuTemplate(
          platform,
          { projectOpen: open, developer: false },
          {
            command: () => undefined,
            openRecent: () => undefined,
            history: () => () => undefined,
            view: () => () => undefined,
            pastePlain: () => undefined,
            openLink: () => undefined,
            about: () => undefined,
            copyBuildDetails: () => undefined,
            showLog: () => undefined,
            openNotices: () => opened++
          }
        );
        const help = menu.find((m) => m.label === 'Help');
        expect(help, `${platform} ${open}`).toBeTruthy();
        const item = (help!.submenu as MenuItemConstructorOptions[]).find((i) => i.label === 'Third-Party Notices')!;
        expect([item.id, item.enabled ?? true]).toEqual(['third-party-notices', true]);
        (item.click as () => void)();
        expect(opened).toBe(1);
        // Help is the last menu of the bar.
        expect(menu.at(-1)).toBe(help);
      }
  });

  it('opens the file beside LICENSE.txt in a packaged app, and the development build’s in the repository', () => {
    expect(NOTICES_FILE).toBe(notices.NOTICES_FILE);
    expect(noticesFile(true, join('/Applications/SiteOrigin Builder.app/Contents/Resources'), '/ignored')).toBe(
      join('/Applications/SiteOrigin Builder.app/Contents/Resources', 'THIRD_PARTY_NOTICES.txt')
    );
    for (const repo of [join('/repo'), join('/elsewhere/builder')])
      expect(noticesFile(false, '/ignored', repo)).toBe(join(repo, '.tmp', 'notices', 'THIRD_PARTY_NOTICES.txt'));
  });
});
