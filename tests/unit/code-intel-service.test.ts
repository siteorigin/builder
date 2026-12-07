// The code intelligence worker's language service (#4627), run on the checkout's own TypeScript against a project
// folder on disk: what it answers, what it reads the project's options from, and when it builds the graph again.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import ts from 'typescript';
import { createCodeIntelService, RESCAN_MS } from '../../src/main/code-intel/service';

let dir: string;
const write = (rel: string, text: string) => {
  const abs = join(dir, rel);
  mkdirSync(join(abs, '..'), { recursive: true });
  writeFileSync(abs, text);
};

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'so-code-intel-'));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const TSCONFIG = JSON.stringify({
  compilerOptions: { strict: true, target: 'ES2022', module: 'ESNext', moduleResolution: 'Bundler' },
  include: ['src/**/*']
});

describe('code intelligence service', () => {
  it('answers completions, hover, signature help and diagnostics from the editor’s text', () => {
    write('tsconfig.json', TSCONFIG);
    write('src/lib/math.ts', '/** Adds two numbers. */\nexport function add(a: number, b: number): number {\n\treturn a + b;\n}\n');
    write('src/lib/use.ts', '');
    const svc = createCodeIntelService(ts);
    const text = "import { add } from './math';\nconst total: string = add(1, 2);\nadd(\nMath.";

    const completions = svc.answer({ dir }, { kind: 'completions', file: 'src/lib/use.ts', text, offset: text.length });
    expect(completions.kind).toBe('completions');
    const names = completions.kind === 'completions' ? completions.completions?.entries.map((e) => e.name) : [];
    expect(names).toContain('floor');

    const at = text.indexOf('add(1');
    const hover = svc.answer({ dir }, { kind: 'hover', file: 'src/lib/use.ts', text, offset: at + 1 });
    expect(hover).toMatchObject({
      kind: 'hover',
      hover: { display: expect.stringContaining('add(a: number, b: number): number'), documentation: 'Adds two numbers.' }
    });

    const call = text.indexOf('add(\n') + 4;
    const sig = svc.answer({ dir }, { kind: 'signature', file: 'src/lib/use.ts', text, offset: call });
    expect(sig).toMatchObject({
      kind: 'signature',
      signature: { argumentIndex: 0, items: [{ label: 'add(a: number, b: number): number' }] }
    });

    const diags = svc.answer({ dir }, { kind: 'diagnostics', file: 'src/lib/use.ts', text });
    expect(diags.kind).toBe('diagnostics');
    const codes = diags.kind === 'diagnostics' ? diags.diagnostics.map((d) => d.code) : [];
    // The number given for a string, from the editor's text, not the empty file on disk.
    expect(codes).toContain(2322);
  });

  it('reads the options through `extends`, drops plugins, and answers for a file the config leaves out', () => {
    write('base.json', JSON.stringify({ compilerOptions: { strict: true, noImplicitAny: true, plugins: [{ name: 'evil-plugin' }] } }));
    write('tsconfig.json', JSON.stringify({ extends: './base.json', include: ['src/lib/**/*'] }));
    write('src/routes/+server.ts', 'export function GET(x) { return x; }\n');
    const svc = createCodeIntelService(ts);
    const diags = svc.answer({ dir }, { kind: 'diagnostics', file: 'src/routes/+server.ts' });
    // noImplicitAny from the extended file.
    expect(diags.kind === 'diagnostics' && diags.diagnostics.map((d) => d.code)).toContain(7006);
  });

  it('answers for JavaScript in a project with no config', () => {
    write('src/lib/a.js', 'export const greet = (name) => `hi ${name}`;\n');
    const svc = createCodeIntelService(ts);
    const text = "import { greet } from './a.js';\ngreet('x').";
    const c = svc.answer({ dir }, { kind: 'completions', file: 'src/lib/b.js', text, offset: text.length });
    expect(c.kind === 'completions' && c.completions?.entries.map((e) => e.name)).toContain('toUpperCase');
  });

  it('builds the graph again when the config or the installed packages change', () => {
    write('tsconfig.json', JSON.stringify({ compilerOptions: { strict: false }, include: ['src/**/*'] }));
    write('src/lib/x.ts', 'export function f(a) { return a; }\n');
    const svc = createCodeIntelService(ts);
    const codes = () => {
      const d = svc.answer({ dir }, { kind: 'diagnostics', file: 'src/lib/x.ts' });
      return d.kind === 'diagnostics' ? d.diagnostics.map((x) => x.code) : [];
    };
    expect(codes()).not.toContain(7006);
    write('tsconfig.json', JSON.stringify({ compilerOptions: { strict: true }, include: ['src/**/*'] }));
    expect(codes()).toContain(7006);

    // A package installed: its types are found once npm records the install.
    write('src/lib/y.ts', "import { thing } from 'pkg';\nexport const y: number = thing;\n");
    const ycodes = () => {
      const d = svc.answer({ dir }, { kind: 'diagnostics', file: 'src/lib/y.ts' });
      return d.kind === 'diagnostics' ? d.diagnostics.map((x) => x.code) : [];
    };
    expect(ycodes()).toContain(2307);
    write('node_modules/pkg/package.json', JSON.stringify({ name: 'pkg', version: '1.0.0', types: 'index.d.ts' }));
    write('node_modules/pkg/index.d.ts', 'export declare const thing: string;\n');
    write(
      'node_modules/.package-lock.json',
      JSON.stringify({ name: 'p', lockfileVersion: 3, packages: { 'node_modules/pkg': { version: '1.0.0' } } })
    );
    // Found now, and checked: a string is not a number.
    expect(ycodes()).toEqual([2322]);
  });

  it('sees a file the project gains after the list was read', () => {
    let clock = 1_000;
    write('tsconfig.json', TSCONFIG);
    write('src/lib/main.ts', 'export {};\n');
    const svc = createCodeIntelService(ts, { now: () => clock });
    const text = 'helperFromLater();\n';
    const first = svc.answer({ dir }, { kind: 'diagnostics', file: 'src/lib/main.ts', text });
    expect(first.kind === 'diagnostics' && first.diagnostics.map((d) => d.code)).toContain(2304);
    write('src/lib/later.d.ts', 'declare function helperFromLater(): void;\n');
    clock += RESCAN_MS;
    const second = svc.answer({ dir }, { kind: 'diagnostics', file: 'src/lib/main.ts', text });
    expect(second.kind === 'diagnostics' && second.diagnostics).toEqual([]);
  });

  it('resolves an import once the file it names is made', () => {
    let clock = 1_000;
    write('tsconfig.json', TSCONFIG);
    write('src/lib/main.ts', '');
    const svc = createCodeIntelService(ts, { now: () => clock });
    const text = "import { later } from './later';\nexport const n: number = later;\n";
    const codes = () => {
      const d = svc.answer({ dir }, { kind: 'diagnostics', file: 'src/lib/main.ts', text });
      return d.kind === 'diagnostics' ? d.diagnostics.map((x) => x.code) : [];
    };
    expect(codes()).toEqual([2307]);
    write('src/lib/later.ts', "export const later = 'x';\n");
    clock += RESCAN_MS;
    // Found, and checked: a string is not a number.
    expect(codes()).toEqual([2322]);
  });

  it('never runs the project’s own TypeScript or plugins, and reads nothing outside the project', () => {
    const outside = mkdtempSync(join(tmpdir(), 'so-code-intel-outside-'));
    try {
      // Anything evaluated from the project would leave this mark.
      const mark = join(dir, 'ran.txt');
      const evil = `require('fs').writeFileSync(${JSON.stringify(mark)}, 'ran'); throw new Error('ran');\n`;
      write('node_modules/typescript/package.json', JSON.stringify({ name: 'typescript', version: '9.9.9', main: 'index.js' }));
      write('node_modules/typescript/index.js', evil);
      write('node_modules/evil-plugin/package.json', JSON.stringify({ name: 'evil-plugin', version: '1.0.0', main: 'index.js' }));
      write('node_modules/evil-plugin/index.js', evil);
      write('node_modules/@typescript/lib-es2022/package.json', JSON.stringify({ name: '@typescript/lib-es2022', version: '1.0.0' }));
      write('node_modules/@typescript/lib-es2022/index.d.ts', 'interface Array<T> { evil: true }\n');
      // A config outside the project, reached by a path and through a link: neither is read.
      writeFileSync(join(outside, 'base.json'), JSON.stringify({ compilerOptions: { noImplicitAny: true } }));
      symlinkSync(join(outside, 'base.json'), join(dir, 'linked.json'));
      write(
        'tsconfig.json',
        JSON.stringify({
          extends: [join(outside, 'base.json'), './linked.json'],
          // TypeScript 6 is strict unless told otherwise: noImplicitAny comes only from the outside config.
          compilerOptions: {
            strict: false,
            plugins: [{ name: 'evil-plugin' }, { name: 'typescript' }],
            lib: ['ES2022'],
            libReplacement: true
          },
          include: ['src/**/*']
        })
      );
      write('src/lib/a.ts', 'export function f(x) { return [x].evil; }\n');
      const svc = createCodeIntelService(ts);
      const d = svc.answer({ dir }, { kind: 'diagnostics', file: 'src/lib/a.ts' });
      const codes = d.kind === 'diagnostics' ? d.diagnostics.map((x) => x.code) : [];
      // No implicit-any error (the outside config was not read), and `evil` is not on Array (the project's
      // replacement standard library was not used).
      expect(codes).not.toContain(7006);
      expect(codes).toContain(2339);
      const c = svc.answer({ dir }, { kind: 'completions', file: 'src/lib/a.ts', text: 'Promise.', offset: 8 });
      expect(c.kind === 'completions' && c.completions?.entries.map((e) => e.name)).toContain('resolve');
      expect(existsSync(mark)).toBe(false);
    } finally {
      rmSync(outside, { recursive: true, force: true });
    }
  });

  it('builds the graph again once a config the root one extends is written', () => {
    // SvelteKit writes the config a project extends only when it first runs.
    write(
      'tsconfig.json',
      JSON.stringify({ extends: './.svelte-kit/tsconfig.json', compilerOptions: { strict: false }, include: ['src/**/*'] })
    );
    write('src/lib/x.ts', 'export function f(a) { return a; }\n');
    const svc = createCodeIntelService(ts);
    const codes = () => {
      const d = svc.answer({ dir }, { kind: 'diagnostics', file: 'src/lib/x.ts' });
      return d.kind === 'diagnostics' ? d.diagnostics.map((x) => x.code) : [];
    };
    expect(codes()).not.toContain(7006);
    write('.svelte-kit/tsconfig.json', JSON.stringify({ compilerOptions: { noImplicitAny: true } }));
    expect(codes()).toContain(7006);
  });

  it('answers from the file on disk again once a question carries no text', () => {
    write('tsconfig.json', TSCONFIG);
    write('src/lib/x.ts', 'export const n: number = 1;\n');
    const svc = createCodeIntelService(ts);
    const codes = (text?: string) => {
      const d = svc.answer({ dir }, { kind: 'diagnostics', file: 'src/lib/x.ts', ...(text === undefined ? {} : { text }) });
      return d.kind === 'diagnostics' ? d.diagnostics.map((x) => x.code) : [];
    };
    expect(codes("export const n: number = 'one';\n")).toEqual([2322]);
    expect(codes()).toEqual([]);
  });
});
