// The code intelligence worker's language service (#4627), run on the checkout's own TypeScript against a project
// folder on disk: what it answers, what it reads the project's options from, and when it builds the graph again.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import ts from 'typescript';
import { createCodeIntelService, RESCAN_MS } from '../../src/main/code-intel/service';
import { MAX_COMPLETIONS, type CodeIntelQuery } from '@shared/code-intel';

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

  it('gives a completion’s signature and documentation when asked for it by name, from the editor’s text (#4628)', () => {
    write('tsconfig.json', TSCONFIG);
    write('src/lib/box.ts', '');
    const svc = createCodeIntelService(ts);
    const text = 'class Box {\n  value = 1;\n  /** Reads it. */\n  read() { return 2; }\n  other() {\n    re';
    const ask = (q: Partial<CodeIntelQuery>) =>
      svc.answer({ dir }, { file: 'src/lib/box.ts', text, offset: text.length, ...q } as CodeIntelQuery);
    const listed = ask({ kind: 'completions' });
    const read = listed.kind === 'completions' ? listed.completions?.entries.find((e) => e.name === 'read') : undefined;
    // A member reached through `this.`: TypeScript names where it found it, and needs that back for the details.
    expect(read).toMatchObject({ kind: 'method', insertText: 'this.read', source: expect.any(String) });
    expect(ask({ kind: 'completionDetails', entry: { name: 'read', source: read!.source } })).toEqual({
      kind: 'completionDetails',
      details: { display: '(method) Box.read(): number', documentation: 'Reads it.' }
    });
    // Unsaved text: the file on disk is empty.
    expect(ask({ kind: 'completionDetails', entry: { name: 'nothingLikeThis' } })).toEqual({ kind: 'completionDetails', details: null });
    // An entry from a list the text has moved on from, whose source TypeScript takes to be about the place asked
    // (it throws there): nothing to show, and the next question is answered as ever.
    expect(ask({ kind: 'completionDetails', offset: 0, entry: { name: 'read', source: 'SwitchCases/' } })).toEqual({
      kind: 'completionDetails',
      details: null
    });
    expect(ask({ kind: 'completionDetails', entry: { name: 'read', source: read!.source } })).toMatchObject({
      details: { documentation: 'Reads it.' }
    });
  });

  it('offers a property where TypeScript would also add the comma before it (#4628)', () => {
    write('tsconfig.json', TSCONFIG);
    write('src/lib/o.ts', '');
    const svc = createCodeIntelService(ts);
    const text = 'interface O { alpha: number; beta: number }\nconst o: O = {\n  alpha: 1\n  b';
    const answer = svc.answer({ dir }, { kind: 'completions', file: 'src/lib/o.ts', text, offset: text.length });
    const beta = answer.kind === 'completions' ? answer.completions?.entries.find((e) => e.name === 'beta') : undefined;
    // Only the name goes in: the comma is left to be typed, and TypeScript's check points at it.
    expect(beta).toMatchObject({ name: 'beta', kind: 'property', source: 'ObjectLiteralMemberWithComma/' });
    expect(beta?.insertText).toBeUndefined();
    // Its details as for any other entry.
    const entry = { name: 'beta', source: beta!.source };
    expect(svc.answer({ dir }, { kind: 'completionDetails', file: 'src/lib/o.ts', text, offset: text.length, entry })).toMatchObject({
      details: { display: expect.stringContaining('beta: number') }
    });
  });

  it('says where each parameter is in a signature’s line, past brackets in the types before it (#4628)', () => {
    write('tsconfig.json', TSCONFIG);
    write('src/lib/pick.ts', '');
    const svc = createCodeIntelService(ts);
    const decl = 'declare function pick<T extends (a: string) => void>(fn: T, ...rest: number[]): T;\n';
    const nested = 'function g(a: { b: string }, b: string) {}\ng(1, ';
    for (const text of [`${decl}pick(`, `${decl}pick((a: string) => {}, 1, 2`, 'function f(a: number, b: string) {}\nf(1, ', nested]) {
      const answer = svc.answer({ dir }, { kind: 'signature', file: 'src/lib/pick.ts', text, offset: text.length });
      const items = answer.kind === 'signature' ? answer.signature?.items : undefined;
      expect(items?.length).toBeGreaterThan(0);
      for (const item of items!) {
        expect(item.parameters.length).toBeGreaterThan(0);
        for (const p of item.parameters) expect(item.label.slice(p.labelSpan.start, p.labelSpan.start + p.labelSpan.length)).toBe(p.label);
      }
    }
    const rest = svc.answer({ dir }, { kind: 'signature', file: 'src/lib/pick.ts', text: `${decl}pick(`, offset: decl.length + 5 });
    expect(rest.kind === 'signature' && rest.signature?.items[0]).toMatchObject({
      isVariadic: true,
      parameters: [{ label: 'fn: (a: string) => void' }, { label: '...rest: number[]' }]
    });
    // A parameter written as part of an earlier one's type is found where it is, not where its words first appear.
    const g = svc.answer({ dir }, { kind: 'signature', file: 'src/lib/pick.ts', text: nested, offset: nested.length });
    const item = g.kind === 'signature' ? g.signature?.items[0] : undefined;
    expect(item?.isVariadic).toBe(false);
    expect(item?.parameters[1].label).toBe('b: string');
    expect(item?.parameters[1].labelSpan.start).toBe(item!.label.lastIndexOf('b: string'));
    expect(item!.label.indexOf('b: string')).toBeLessThan(item!.label.lastIndexOf('b: string'));
  });

  it('keeps the entries that start with what is typed when there are too many to send (#4628)', () => {
    write('tsconfig.json', TSCONFIG);
    write('src/lib/many.ts', '');
    const svc = createCodeIntelService(ts);
    // More names than an answer holds, and the one wanted sorts after all of them.
    const text = `${Array.from({ length: MAX_COMPLETIONS + 100 }, (_, i) => `const a${i} = ${i};`).join('\n')}\nconst zzTarget = 1;\nzzT`;
    const answer = svc.answer({ dir }, { kind: 'completions', file: 'src/lib/many.ts', text, offset: text.length });
    const completions = answer.kind === 'completions' ? answer.completions : null;
    expect(completions?.truncated).toBe(true);
    expect(completions?.entries).toHaveLength(MAX_COMPLETIONS);
    expect(completions?.entries[0].name).toBe('zzTarget');
    // The same from the file as saved, with no text sent.
    write('src/lib/many.ts', text);
    const saved = svc.answer({ dir }, { kind: 'completions', file: 'src/lib/many.ts', offset: text.length });
    expect(saved.kind === 'completions' && saved.completions?.entries[0].name).toBe('zzTarget');
    // A list that fits (an object's own members, not every global) is whole, and says nothing of a cut.
    const few = 'const o = { zzTarget: 1 };\no.zzT';
    const whole = svc.answer({ dir }, { kind: 'completions', file: 'src/lib/many.ts', text: few, offset: few.length });
    expect(whole.kind === 'completions' && whole.completions?.entries.map((e) => e.name)).toEqual(['zzTarget']);
    expect(whole.kind === 'completions' && whole.completions).not.toHaveProperty('truncated');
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
    let notices = 0;
    write('tsconfig.json', TSCONFIG);
    write('src/lib/main.ts', 'export {};\n');
    const svc = createCodeIntelService(ts, { now: () => clock, onBuild: () => notices++ });
    const text = 'helperFromLater();\n';
    const first = svc.answer({ dir }, { kind: 'diagnostics', file: 'src/lib/main.ts', text });
    expect(first.kind === 'diagnostics' && first.diagnostics.map((d) => d.code)).toContain(2304);
    write('src/lib/later.d.ts', 'declare function helperFromLater(): void;\n');
    // Within the rescan time the list stands, and nothing is said.
    clock += RESCAN_MS - 1;
    svc.answer({ dir }, { kind: 'diagnostics', file: 'src/lib/main.ts', text });
    expect(notices).toBe(1);
    clock += 1;
    const second = svc.answer({ dir }, { kind: 'diagnostics', file: 'src/lib/main.ts', text });
    expect(second.kind === 'diagnostics' && second.diagnostics).toEqual([]);
    // Listing a large project's files again takes a while too: whoever waits is told.
    expect(notices).toBe(2);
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

  it('builds the graph again once a config further down the extends chain is written', () => {
    write('tsconfig.json', JSON.stringify({ extends: './base.json', compilerOptions: { strict: false }, include: ['src/**/*'] }));
    write('base.json', JSON.stringify({ extends: './later' }));
    write('src/lib/x.ts', 'export function f(a) { return a; }\n');
    const svc = createCodeIntelService(ts);
    const codes = () => {
      const d = svc.answer({ dir }, { kind: 'diagnostics', file: 'src/lib/x.ts' });
      return d.kind === 'diagnostics' ? d.diagnostics.map((x) => x.code) : [];
    };
    expect(codes()).not.toContain(7006);
    write('later.json', JSON.stringify({ compilerOptions: { noImplicitAny: true } }));
    expect(codes()).toContain(7006);
  });

  it('builds the graph again when the app has changed the packages, and says so before it does', () => {
    write('tsconfig.json', TSCONFIG);
    write('src/lib/y.ts', "import { thing } from 'linked';\nexport const y: number = thing;\n");
    let builds = 0;
    const svc = createCodeIntelService(ts, { onBuild: () => builds++ });
    const codes = (tools: number) => {
      const d = svc.answer({ dir, tools }, { kind: 'diagnostics', file: 'src/lib/y.ts' });
      return d.kind === 'diagnostics' ? d.diagnostics.map((x) => x.code) : [];
    };
    expect(codes(1)).toEqual([2307]);
    expect(builds).toBe(1);
    // A package linked into place by the app, with no lockfile of npm's changing: the same tools see nothing new.
    write('node_modules/linked/package.json', JSON.stringify({ name: 'linked', version: '1.0.0', types: 'index.d.ts' }));
    write('node_modules/linked/index.d.ts', 'export declare const thing: string;\n');
    expect(codes(1)).toEqual([2307]);
    expect(builds).toBe(1);
    // The app's change moved them on.
    expect(codes(2)).toEqual([2322]);
    expect(builds).toBe(2);
  });

  it('lists nothing a link inside the project leads outside to', () => {
    const outside = mkdtempSync(join(tmpdir(), 'so-code-intel-linked-'));
    try {
      writeFileSync(join(outside, 'globals.d.ts'), 'declare function fromOutside(): void;\n');
      write('tsconfig.json', TSCONFIG);
      mkdirSync(join(dir, 'src'), { recursive: true });
      symlinkSync(outside, join(dir, 'src', 'linked'), 'junction');
      write('src/lib/main.ts', 'fromOutside();\n');
      const svc = createCodeIntelService(ts);
      const d = svc.answer({ dir }, { kind: 'diagnostics', file: 'src/lib/main.ts' });
      expect(d.kind === 'diagnostics' && d.diagnostics.map((x) => x.code)).toEqual([2304]);
      // Nor is the folder offered as a place to import from.
      const text = "import {} from './../';\n";
      const c = svc.answer({ dir }, { kind: 'completions', file: 'src/lib/main.ts', text, offset: text.indexOf("'") + 6 });
      expect(c.kind === 'completions' && c.completions?.entries.map((e) => e.name)).not.toContain('linked');
    } finally {
      rmSync(outside, { recursive: true, force: true });
    }
  });

  it.skipIf(process.platform === 'win32')('takes a backslash in a name as part of the name, not a folder', () => {
    // A folder beside the project whose name is the project's and a backslash: on this system it is a sibling, outside,
    // and a link inside the project to a file there reads as missing.
    const sibling = `${dir}\\evil`;
    mkdirSync(sibling);
    try {
      writeFileSync(join(sibling, 'globals.d.ts'), 'declare function fromSibling(): void;\n');
      write('tsconfig.json', TSCONFIG);
      mkdirSync(join(dir, 'src'), { recursive: true });
      symlinkSync(join(sibling, 'globals.d.ts'), join(dir, 'src', 'globals.d.ts'));
      write('src/lib/main.ts', 'fromSibling();\n');
      const svc = createCodeIntelService(ts);
      const d = svc.answer({ dir }, { kind: 'diagnostics', file: 'src/lib/main.ts' });
      expect(d.kind === 'diagnostics' && d.diagnostics.map((x) => x.code)).toEqual([2304]);
    } finally {
      rmSync(sibling, { recursive: true, force: true });
    }
  });

  it('never asks the disk about a path outside its folders, not even to look', () => {
    // Looking can be enough to reach a place: a network share, an automounted folder. A config, a reference and an
    // import naming one are answered from the names alone.
    const elsewhere = join(tmpdir(), `so-code-intel-elsewhere-${process.pid}`);
    write('tsconfig.json', JSON.stringify({ extends: `${elsewhere}/base.json`, include: ['src/**/*'] }));
    write('src/lib/main.ts', `/// <reference path="${elsewhere}/types.d.ts" />\nimport '${elsewhere}/mod';\nexport {};\n`);
    const looked: string[] = [];
    const native = realpathSync.native;
    const spy = vi.spyOn(realpathSync, 'native').mockImplementation(((p: string) => {
      looked.push(String(p));
      return native(p);
    }) as typeof native);
    try {
      const svc = createCodeIntelService(ts);
      const d = svc.answer({ dir }, { kind: 'diagnostics', file: 'src/lib/main.ts' });
      expect(d.kind).toBe('diagnostics');
      expect(looked.length).toBeGreaterThan(0);
      expect(looked.filter((p) => p.includes('so-code-intel-elsewhere'))).toEqual([]);
    } finally {
      spy.mockRestore();
    }
  });

  it('names a config extended with backslashes as TypeScript does, and builds again once it is written', () => {
    write('tsconfig.json', JSON.stringify({ extends: '.\\later', compilerOptions: { strict: false }, include: ['src/**/*'] }));
    write('src/lib/x.ts', 'export function f(a) { return a; }\n');
    const svc = createCodeIntelService(ts);
    const codes = () => {
      const d = svc.answer({ dir }, { kind: 'diagnostics', file: 'src/lib/x.ts' });
      return d.kind === 'diagnostics' ? d.diagnostics.map((x) => x.code) : [];
    };
    expect(codes()).not.toContain(7006);
    write('later.json', JSON.stringify({ compilerOptions: { noImplicitAny: true } }));
    expect(codes()).toContain(7006);
  });

  it('reads packages kept outside the project through the project’s link to them', () => {
    const store = mkdtempSync(join(tmpdir(), 'so-code-intel-store-'));
    try {
      const modules = join(store, 'node_modules');
      mkdirSync(join(modules, 'kept'), { recursive: true });
      writeFileSync(join(modules, 'kept', 'package.json'), JSON.stringify({ name: 'kept', version: '1.0.0', types: 'index.d.ts' }));
      writeFileSync(join(modules, 'kept', 'index.d.ts'), 'export declare const kept: string;\n');
      write('tsconfig.json', TSCONFIG);
      symlinkSync(modules, join(dir, 'node_modules'), 'junction');
      write('src/lib/main.ts', "import { kept } from 'kept';\nexport const n: number = kept;\n");
      const svc = createCodeIntelService(ts);
      const codes = (project: { dir: string; modules?: string }) => {
        const d = svc.answer(project, { kind: 'diagnostics', file: 'src/lib/main.ts' });
        return d.kind === 'diagnostics' ? d.diagnostics.map((x) => x.code) : [];
      };
      // Found and checked: a string is not a number.
      expect(codes({ dir, modules })).toEqual([2322]);
      // Not named as the project's packages, the folder is outside, and the link to it leads nowhere.
      expect(codes({ dir })).toEqual([2307]);
    } finally {
      rmSync(store, { recursive: true, force: true });
    }
  });

  it('never follows a link in the project that leads outside it, not even to look', () => {
    const elsewhere = join(tmpdir(), `so-code-intel-beyond-${process.pid}`);
    mkdirSync(elsewhere, { recursive: true });
    try {
      writeFileSync(join(elsewhere, 'globals.d.ts'), 'declare function fromBeyond(): void;\n');
      write('tsconfig.json', TSCONFIG);
      mkdirSync(join(dir, 'src', 'lib'), { recursive: true });
      symlinkSync(join(elsewhere, 'globals.d.ts'), join(dir, 'src', 'beyond.d.ts'));
      symlinkSync(elsewhere, join(dir, 'src', 'beyond'), 'junction');
      write('src/lib/main.ts', '/// <reference path="../beyond/globals.d.ts" />\nfromBeyond();\nexport {};\n');
      const looked: string[] = [];
      const native = realpathSync.native;
      const spy = vi.spyOn(realpathSync, 'native').mockImplementation(((p: string) => {
        looked.push(String(p));
        return native(p);
      }) as typeof native);
      try {
        const svc = createCodeIntelService(ts);
        const d = svc.answer({ dir }, { kind: 'diagnostics', file: 'src/lib/main.ts' });
        expect(d.kind === 'diagnostics' && d.diagnostics.map((x) => x.code)).toEqual([6053, 2304]);
        // Neither link is resolved by the disk: where each leads was read from the link itself, and refused by name.
        expect(looked.filter((p) => /\/src\/beyond/.test(p) || p.includes('so-code-intel-beyond'))).toEqual([]);
      } finally {
        spy.mockRestore();
      }
    } finally {
      rmSync(elsewhere, { recursive: true, force: true });
    }
  });

  it('never looks again at a config named outside that the project extends', () => {
    const elsewhere = mkdtempSync(join(tmpdir(), 'so-code-intel-base-'));
    try {
      writeFileSync(join(elsewhere, 'base.json'), JSON.stringify({ compilerOptions: { noImplicitAny: true } }));
      write(
        'tsconfig.json',
        JSON.stringify({ extends: join(elsewhere, 'base.json'), compilerOptions: { strict: false }, include: ['src/**/*'] })
      );
      write('src/lib/x.ts', 'export function f(a) { return a; }\n');
      let builds = 0;
      const svc = createCodeIntelService(ts, { onBuild: () => builds++ });
      const codes = () => {
        const d = svc.answer({ dir }, { kind: 'diagnostics', file: 'src/lib/x.ts' });
        return d.kind === 'diagnostics' ? d.diagnostics.map((x) => x.code) : [];
      };
      expect(codes()).not.toContain(7006);
      // Changed, it is still not looked at: the graph stands.
      writeFileSync(join(elsewhere, 'base.json'), JSON.stringify({ compilerOptions: { noImplicitAny: true, target: 'ES5' } }));
      codes();
      expect(builds).toBe(1);
    } finally {
      rmSync(elsewhere, { recursive: true, force: true });
    }
  });

  it('follows a link to where it leads now, once it is pointed at another file', () => {
    write('tsconfig.json', TSCONFIG);
    write('kept/a.ts', 'export const n: number = 1;\n');
    write('kept/b.ts', "export const n: number = 'x';\n");
    mkdirSync(join(dir, 'src', 'lib'), { recursive: true });
    symlinkSync('../../kept/a.ts', join(dir, 'src', 'lib', 'linked.ts'));
    const svc = createCodeIntelService(ts);
    const codes = () => {
      const d = svc.answer({ dir }, { kind: 'diagnostics', file: 'src/lib/linked.ts' });
      return d.kind === 'diagnostics' ? d.diagnostics.map((x) => x.code) : [];
    };
    expect(codes()).toEqual([]);
    unlinkSync(join(dir, 'src', 'lib', 'linked.ts'));
    symlinkSync('../../kept/b.ts', join(dir, 'src', 'lib', 'linked.ts'));
    expect(codes()).toEqual([2322]);
  });

  it('climbs out of a linked folder as the disk does, not by the link’s name', () => {
    // inner is a link to one/two, so inner/.. is one, not the project's own folder.
    write('tsconfig.json', TSCONFIG);
    write('one/two/.keep', '');
    write('one/f.d.ts', 'declare function fromOne(): void;\n');
    write('f.d.ts', 'declare function fromTop(): void;\n');
    symlinkSync('one/two', join(dir, 'inner'), 'junction');
    symlinkSync('inner/../f.d.ts', join(dir, 'ref.d.ts'));
    write('src/lib/main.ts', '/// <reference path="../../ref.d.ts" />\nfromOne();\nexport {};\n');
    const svc = createCodeIntelService(ts);
    const d = svc.answer({ dir }, { kind: 'diagnostics', file: 'src/lib/main.ts' });
    expect(d.kind === 'diagnostics' && d.diagnostics.map((x) => x.code)).toEqual([]);
  });

  it('follows a link that climbs out of a project opened through a link, back into it, as the disk does', () => {
    const aliases = mkdtempSync(join(tmpdir(), 'so-code-intel-alias-'));
    try {
      const alias = join(aliases, 'site');
      symlinkSync(dir, alias, 'junction');
      write('tsconfig.json', TSCONFIG);
      write('types/a.d.ts', 'declare function fromLinked(): void;\n');
      // From the project's real folder, ../<its own name>/types/a.d.ts is inside it; from the alias it would not be.
      symlinkSync(`../${basename(dir)}/types/a.d.ts`, join(dir, 'linked.d.ts'));
      write('src/lib/main.ts', '/// <reference path="../../linked.d.ts" />\nfromLinked();\nexport {};\n');
      const svc = createCodeIntelService(ts);
      const d = svc.answer({ dir: alias }, { kind: 'diagnostics', file: 'src/lib/main.ts' });
      expect(d.kind === 'diagnostics' && d.diagnostics.map((x) => x.code)).toEqual([]);
    } finally {
      rmSync(aliases, { recursive: true, force: true });
    }
  });

  it('reads as missing a path past a missing folder that climbs back out, and a link that ends at a parent', () => {
    const elsewhere = mkdtempSync(join(tmpdir(), 'so-code-intel-past-'));
    try {
      writeFileSync(join(elsewhere, 'types.d.ts'), 'declare function fromPast(): void;\n');
      write('tsconfig.json', TSCONFIG);
      // On the disk, missing/.. leads nowhere; by name it would be escape.d.ts, a link to a file outside.
      symlinkSync(join(elsewhere, 'types.d.ts'), join(dir, 'escape.d.ts'));
      symlinkSync('missing/../escape.d.ts', join(dir, 'ref.d.ts'));
      symlinkSync('..', join(dir, 'up.d.ts'));
      write(
        'src/lib/main.ts',
        '/// <reference path="../../ref.d.ts" />\n/// <reference path="../../up.d.ts" />\nfromPast();\nexport {};\n'
      );
      const looked: string[] = [];
      const native = realpathSync.native;
      const spy = vi.spyOn(realpathSync, 'native').mockImplementation(((p: string) => {
        looked.push(String(p));
        return native(p);
      }) as typeof native);
      try {
        const svc = createCodeIntelService(ts);
        const d = svc.answer({ dir }, { kind: 'diagnostics', file: 'src/lib/main.ts' });
        expect(d.kind === 'diagnostics' && d.diagnostics.map((x) => x.code)).toEqual([6053, 6053, 2304]);
        expect(looked.filter((p) => /escape\.d\.ts|so-code-intel-past/.test(p))).toEqual([]);
      } finally {
        spy.mockRestore();
      }
    } finally {
      rmSync(elsewhere, { recursive: true, force: true });
    }
  });

  it('reads a file whose name folding lengthens, in a folder named in other capitals', () => {
    write('tsconfig.json', TSCONFIG);
    write('src/lib/\u0130.ts', "export const n: number = 'x';\n");
    const svc = createCodeIntelService(ts);
    const d = svc.answer({ dir }, { kind: 'diagnostics', file: 'src/lib/\u0130.ts' });
    expect(d.kind === 'diagnostics' && d.diagnostics.map((x) => x.code)).toEqual([2322]);
  });
});
