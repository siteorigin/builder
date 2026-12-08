/**
 * What the code editor completes from the project (#4629), apart from the view: where the caret is in a component, a
 * stylesheet or a script, the site's variables and the values they come to, the classes code names, and the paths an
 * import may take, none of them an outside address, a fragment, or a climb out of the project.
 */
import { describe, expect, it } from 'vitest';
import { EditorState } from '@codemirror/state';
import { ensureSyntaxTree } from '@codemirror/language';
import { svelte } from '@replit/codemirror-lang-svelte';
import { css } from '@codemirror/lang-css';
import { javascript } from '@codemirror/lang-javascript';
import type { ProjectState } from '@shared/types';
import { createStarterState } from '@catalogue/starters';
import { tokenVar } from '@shared/styles';
import { applyOperations } from '@pipeline/apply';
import {
  completionSpot,
  declaredVariables,
  documentClasses,
  outsidePath,
  pathOptions,
  projectVariables,
  relativePath,
  resolveValue,
  staysInProject,
  stylesheetClasses,
  type CompletionSpot,
  type ProjectIndex
} from '../../src/renderer/src/lib/project-completions';

const LANGS = { svelte: svelte(), css: css(), ts: javascript({ typescript: true }) };

/** The editor state of `text` with `|` marking the caret, parsed in full. */
function at(lang: keyof typeof LANGS, text: string) {
  const pos = text.indexOf('|');
  const doc = text.slice(0, pos) + text.slice(pos + 1);
  const state = EditorState.create({ doc, extensions: [LANGS[lang]] });
  ensureSyntaxTree(state, doc.length, 5000);
  return { state, pos };
}

const spot = (lang: keyof typeof LANGS, text: string) => {
  const { state, pos } = at(lang, text);
  return completionSpot(state, pos);
};

describe('where the caret is', () => {
  it('finds the variable var() reads and the custom property a declaration sets, in a component and a stylesheet', () => {
    expect(spot('svelte', '<style>.a { color: var(--so|); }</style>')).toEqual({ kind: 'variable', from: 23, to: 27, declaring: false });
    expect(spot('css', '.a { color: var(|) }')).toMatchObject({ kind: 'variable', declaring: false, from: 16, to: 16 });
    // A fallback's own var().
    expect(spot('css', '.a { color: var(--so-a, var(--|)) }')).toMatchObject({ kind: 'variable', declaring: false });
    // Mid-name: the rest of the name is replaced too.
    expect(spot('css', '.a { color: var(--so|-color) }')).toMatchObject({ from: 16, to: 26 });
    expect(spot('svelte', '<style>.a { --my|: 1; }</style>')).toMatchObject({ kind: 'variable', declaring: true });
    expect(spot('css', '.a {\n\t--|\n}')).toMatchObject({ kind: 'variable', declaring: true });
    // Not an ordinary property, nor a value.
    expect(spot('css', '.a { col| }')).toBeNull();
    expect(spot('css', '.a { color: re| }')).toBeNull();
  });

  it('finds a class in a selector, never a number or anything in a value', () => {
    expect(spot('svelte', '<style>.a { color: red; } .b|</style>')).toMatchObject({ kind: 'class', where: 'selector' });
    expect(spot('css', '.a:hover .b|')).toMatchObject({ kind: 'class', where: 'selector', from: 10, to: 11 });
    expect(spot('css', '.a { & .b| }')).toMatchObject({ kind: 'class' });
    expect(spot('css', '.a { margin: 0.|5 }')).toBeNull();
    expect(spot('css', '.a { background: url(a.|png) }')).not.toMatchObject({ kind: 'class' });
  });

  it('finds a class in markup: one word of class="…", and a class: directive, but not inside an expression', () => {
    expect(spot('svelte', '<div class="card |"></div>')).toEqual({ kind: 'class', from: 17, to: 17, where: 'markup' });
    expect(spot('svelte', '<div class="ca|rd big"></div>')).toEqual({ kind: 'class', from: 12, to: 16, where: 'markup' });
    expect(spot('svelte', '<div class="|"></div>')).toMatchObject({ kind: 'class', from: 12 });
    expect(spot('svelte', '<div class:ac|></div>')).toMatchObject({ kind: 'class', where: 'markup', from: 11, to: 13 });
    expect(spot('svelte', "<div class=\"a {on ? 'b|' : ''}\"></div>")).toEqual({ kind: 'none' });
    expect(spot('svelte', '<div id="|"></div>')).toBeNull();
    expect(spot('svelte', '<p>class="|"</p>')).toBeNull();
  });

  it('finds the path an import, export…from, import() and a stylesheet’s @import and url() name', () => {
    expect(spot('svelte', '<script>import x from "./a|";</script>')).toMatchObject({
      kind: 'path',
      host: 'script',
      typed: './a',
      full: './a'
    });
    expect(spot('ts', 'import {\n a,\n} from "#lib/|";')).toMatchObject({ kind: 'path', host: 'script', typed: '#lib/' });
    expect(spot('ts', "export * from './|x.js';")).toMatchObject({ kind: 'path', typed: './', full: './x.js' });
    expect(spot('ts', 'const m = await import("./|");')).toMatchObject({ kind: 'path', host: 'script' });
    expect(spot('ts', 'import "./|')).toMatchObject({ kind: 'path', typed: './', full: './' });
    expect(spot('css', '@import "./x|";')).toMatchObject({ kind: 'path', host: 'import', typed: './x', full: './x' });
    expect(spot('css', "@import url('./|');")).toMatchObject({ kind: 'path', host: 'import' });
    expect(spot('svelte', '<style>.a { background: url(./x|) }</style>')).toMatchObject({ kind: 'path', host: 'url', full: './x' });
    // Any other string is TypeScript's.
    expect(spot('ts', 'const s = "./|";')).toBeNull();
    // import() of a computed path is no import of a file this knows: TypeScript's.
    expect(spot('ts', 'import("./|" + name);')).toBeNull();
  });

  it('says nothing in a comment', () => {
    expect(spot('css', '/* var(--| */')).toBeNull();
    expect(spot('ts', '// import x from "./|"')).toBeNull();
  });
});

describe('the site’s variables', () => {
  it('reads every custom property a stylesheet declares, comments aside', () => {
    expect(declaredVariables(':root { --a: 1px; --b: var(--a) } /* --c: 2 */ .x{--d:red}')).toEqual([
      ['--a', '1px'],
      ['--b', 'var(--a)'],
      ['--d', 'red']
    ]);
  });

  it('follows var() through the variables it reads, to their fallbacks, and stops at a loop', () => {
    const vars = new Map([
      ['--a', '#123456'],
      ['--b', 'var(--a)'],
      ['--c', '1px solid var(--b)'],
      ['--loop', 'var(--loop2)'],
      ['--loop2', 'var(--loop)']
    ]);
    expect(resolveValue('var(--c)', vars)).toBe('1px solid #123456');
    expect(resolveValue('var(--missing, var(--a))', vars)).toBe('#123456');
    expect(resolveValue('var(--missing)', vars)).toBe('var(--missing)');
    expect(resolveValue('calc(var(--x, 2px) * 2)', vars)).toBe('calc(2px * 2)');
    expect(resolveValue('var(--loop)', vars, new Set(['--loop']))).toBe('var(--loop)');
  });

  it('lists the theme’s tokens and the project’s own with their values, then the theme stylesheet’s and Custom CSS’s', () => {
    const base = createStarterState('business', 'Hints', false);
    const state: ProjectState = applyOperations(base, [
      { type: 'token.create', group: 'color', label: 'Sky', value: '#00aaff' }
    ] as never).state;
    const sky = tokenVar(state.tokens.custom[0].id);
    const withCss: ProjectState = { ...state, site: { ...state.site, globalCss: `:root { --brand-edge: var(${sky}); }` } };
    const vars = projectVariables(withCss);
    const byName = new Map(vars.map((v) => [v.name, v]));
    expect(byName.get(sky)).toMatchObject({ value: '#00aaff', resolved: '#00aaff', source: 'Project token' });
    expect(byName.get('--brand-edge')).toMatchObject({ resolved: '#00aaff', source: 'Custom CSS' });
    const theme = vars.find((v) => v.source === 'Theme token');
    expect(theme?.name).toMatch(/^--so-/);
    // A text style is read metric by metric.
    expect(vars.some((v) => /^--so-text-[\w-]+-size$/.test(v.name))).toBe(true);
    // Each once.
    expect(new Set(vars.map((v) => v.name)).size).toBe(vars.length);
  });
});

describe('classes', () => {
  it('reads the classes a stylesheet’s selectors name, never what a value holds', () => {
    expect(stylesheetClasses('.a, .b:hover > .c { background: url(x.png); margin: 0.5em } @media (min-width: 1px) { .d {} }')).toEqual([
      'a',
      'b',
      'c',
      'd'
    ]);
  });

  it('reads the component’s own classes from its markup, directives and styles, apart from the one being typed', () => {
    const { state } = at(
      'svelte',
      '<div class="card big {x}" class:open><span class="tag"></span></div>\n<style>.title {} .tag {}</style>|'
    );
    expect(documentClasses(state, { from: 12, to: 16 }).sort()).toEqual(['big', 'open', 'tag', 'title']);
  });
});

describe('paths', () => {
  const index: ProjectIndex = {
    variables: [],
    classes: [],
    files: [
      'src/lib/format.ts',
      'src/lib/util/dates.js',
      'src/lib/util/dates.d.ts',
      'src/lib/both.ts',
      'src/lib/both.js',
      'src/lib/theme.css',
      'src/lib/data.json',
      'src/lib/siteorigin/custom/Card.svelte',
      'src/lib/siteorigin/custom/Hero.svelte',
      'src/routes/+page.ts'
    ],
    packages: ['zod', '@scope/pkg']
  };
  const path = (typed: string, host: 'script' | 'import' | 'url' = 'script', full = typed): Extract<CompletionSpot, { kind: 'path' }> => ({
    kind: 'path',
    from: 0,
    to: full.length,
    typed,
    full,
    host
  });
  const labels = (typed: string, importer: string, host?: 'script' | 'import' | 'url', full?: string) =>
    pathOptions(path(typed, host, full), index, importer).map((o) => o.label);

  it('offers a component the files beside it, #lib files and the declared packages, TypeScript named as JavaScript', () => {
    const got = labels('', 'src/lib/siteorigin/custom/Card.svelte');
    expect(got).toContain('./Hero.svelte');
    expect(got).not.toContain('./Card.svelte');
    expect(got).toContain('#lib/format.js');
    // Named as written where the JavaScript name is another file's.
    expect(got).toContain('#lib/both.ts');
    expect(got).toContain('#lib/both.js');
    expect(got).not.toContain('#lib/util/dates.d.ts');
    expect(got).toEqual(expect.arrayContaining(['zod', '@scope/pkg']));
    // Beside it only, until a `.` asks for more.
    expect(got).not.toContain('../../format.js');
  });

  it('offers every file by its relative path once `.` is typed, and none past the project’s root', () => {
    const got = labels('../', 'src/lib/siteorigin/custom/Card.svelte');
    expect(got).toContain('../../format.js');
    expect(got).toContain('../../../routes/+page.js');
    expect(labels('../../../', 'src/lib/siteorigin/custom/Card.svelte')).not.toHaveLength(0);
    // src/lib/siteorigin/custom is four folders down: a fifth climb leaves the project.
    expect(labels('../../../../../', 'src/lib/siteorigin/custom/Card.svelte')).toEqual([]);
    expect(labels('../../../../../src/', 'src/lib/siteorigin/custom/Card.svelte')).toEqual([]);
    expect(labels('../', 'src/routes/+page.svelte')).toContain('../lib/format.js');
    expect(labels('../../../', 'src/routes/+page.svelte')).toEqual([]);
  });

  it('offers #lib files alone once # is typed, and nothing for a fragment, an outside address or an alias', () => {
    expect(labels('#', 'src/routes/+page.svelte').every((l) => l.startsWith('#lib/'))).toBe(true);
    expect(labels('#lib/u', 'src/routes/+page.svelte')).toContain('#lib/util/dates.js');
    expect(labels('#top', 'src/routes/+page.svelte')).toEqual([]);
    expect(labels('https://cdn.example.com/x.js', 'src/routes/+page.svelte')).toEqual([]);
    expect(labels('//cdn.example.com/x.js', 'src/routes/+page.svelte')).toEqual([]);
    expect(labels('', 'src/routes/+page.svelte', 'script', 'https://x')).toEqual([]);
    expect(labels('$app/', 'src/routes/+page.svelte')).toEqual([]);
  });

  it('offers a stylesheet’s @import stylesheets and packages, and a url() no code, no #lib and no packages', () => {
    expect(labels('', 'src/lib/app.css', 'import')).toEqual(['./theme.css', '#lib/theme.css', 'zod', '@scope/pkg']);
    expect(labels('', 'src/lib/app.css', 'url')).toEqual(['./data.json']);
    expect(labels('#', 'src/lib/app.css', 'url')).toEqual([]);
    expect(labels('data:image/png;base64,', 'src/lib/app.css', 'url')).toEqual([]);
  });

  it('works out relative paths and climbs', () => {
    expect(relativePath('src/lib', 'src/lib/a.js')).toBe('./a.js');
    expect(relativePath('src/lib/x', 'src/lib/a.js')).toBe('../a.js');
    expect(relativePath('src/lib', 'src/lib/x/a.js')).toBe('./x/a.js');
    expect(staysInProject('src', '../')).toBe(true);
    expect(staysInProject('src', '../../')).toBe(false);
    expect(staysInProject('src/lib', './../../x/../../a')).toBe(false);
    expect(outsidePath('#lib', 'script')).toBe(false);
    expect(outsidePath('#l', 'script')).toBe(false);
    expect(outsidePath('#libx', 'script')).toBe(true);
    expect(outsidePath('node:fs', 'script')).toBe(true);
  });
});
