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
import { getTheme } from '@catalogue/index';
import { applyOperations } from '@pipeline/apply';
import {
  completionSpot,
  declaredVariables,
  fileVariables,
  documentClasses,
  outsidePath,
  pathOptions,
  projectVariables,
  relativePath,
  resolveValue,
  staysInProject,
  stylesheetClasses,
  type CompletionSpot,
  type ProjectIndex,
  type VariableHint
} from '../../src/renderer/src/lib/project-completions';

const LANGS = { svelte: svelte(), css: css(), ts: javascript({ typescript: true }) };

/** The editor state of `text` with `|` marking the caret, parsed in full. */
function at(lang: keyof typeof LANGS, text: string) {
  const pos = text.indexOf('|');
  const doc = text.slice(0, pos) + text.slice(pos + 1);
  const made = EditorState.create({ doc, extensions: [LANGS[lang]] });
  ensureSyntaxTree(made, doc.length, 5000);
  // A state shows what was parsed for it only from its next update on (as parseCode has it): on a slow machine the
  // first parse can run past its share of state creation, leaving the tree read before then unfinished.
  return { state: made.update({}).state, pos };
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
    // Another function whose name ends in var.
    expect(spot('css', '.a { color: foo-var(--|) }')).toBeNull();
    // Not an ordinary property, nor a value.
    expect(spot('css', '.a { col| }')).toBeNull();
    expect(spot('css', '.a { color: re| }')).toBeNull();
    // A call or a declaration split over lines.
    expect(spot('css', '.a {\n\tcolor: var(\n\t\t--so|\n\t);\n}')).toMatchObject({ kind: 'variable', declaring: false });
    expect(spot('css', '.a { color: red;\n\t--|')).toMatchObject({ kind: 'variable', declaring: true });
    // A value carried on to the next line is no declaration's name, and what a string holds is text.
    expect(spot('css', '.a { box-shadow: 0 0 1px\n\t--|')).toBeNull();
    expect(spot('css', '.a { content: "var(--so|)" }')).toBeNull();
  });

  it('finds a class in a selector, never a number or anything in a value', () => {
    expect(spot('svelte', '<style>.a { color: red; } .b|</style>')).toMatchObject({ kind: 'class', where: 'selector' });
    expect(spot('css', '.a:hover .b|')).toMatchObject({ kind: 'class', where: 'selector', from: 10, to: 11 });
    expect(spot('css', '.a { & .b| }')).toMatchObject({ kind: 'class' });
    // Compound selectors: a class after a class, a tag, or a tag with a digit.
    expect(spot('css', '.card.act|')).toMatchObject({ kind: 'class', from: 6, to: 9 });
    expect(spot('css', 'button.act|')).toMatchObject({ kind: 'class', from: 7 });
    expect(spot('css', 'h1.ti|')).toMatchObject({ kind: 'class', from: 3 });
    // Not a custom property's value, nor an at-rule's condition.
    expect(spot('css', '.a { --example: .b| }')).toBeNull();
    expect(spot('css', '@supports (foo: .b|) {}')).toBeNull();
    // An at-rule's block holds selectors again.
    expect(spot('css', '@media (width > 600px) { .ca|rd {} }')).toMatchObject({ kind: 'class', from: 26 });
    expect(spot('css', '@supports (display: grid) { .ca| }')).toMatchObject({ kind: 'class' });
    // @scope's condition names selectors, and an at-rule in a comment is none.
    expect(spot('css', '@scope (.ca|rd) { .x {} }')).toMatchObject({ kind: 'class' });
    expect(spot('css', '@SCOPE (.ca|rd) { .x {} }')).toMatchObject({ kind: 'class' });
    expect(spot('css', '/* @media */ .ca|rd {}')).toMatchObject({ kind: 'class' });
    // One long line costs no more than a short one.
    const long = `.a { --message: "${'a'.repeat(50000)}|" }`;
    const started = performance.now();
    expect(spot('css', long)).toBeNull();
    expect(performance.now() - started).toBeLessThan(200);
    expect(spot('css', '.a { margin: 0.|5 }')).toBeNull();
    expect(spot('css', '.a { background: url(a.|png) }')).not.toMatchObject({ kind: 'class' });
  });

  it('finds a class in markup: one word of class="…", and a class: directive, but not inside an expression', () => {
    expect(spot('svelte', '<div class="card |"></div>')).toEqual({ kind: 'class', from: 17, to: 17, where: 'markup' });
    expect(spot('svelte', '<div class="ca|rd big"></div>')).toEqual({ kind: 'class', from: 12, to: 16, where: 'markup' });
    expect(spot('svelte', '<div class="|"></div>')).toMatchObject({ kind: 'class', from: 12 });
    expect(spot('svelte', '<div class:ac|></div>')).toMatchObject({ kind: 'class', where: 'markup', from: 11, to: 13 });
    expect(spot('svelte', "<div class=\"a {on ? 'b|' : ''}\"></div>")).toEqual({ kind: 'none' });
    // Braces of its own inside the expression do not end it.
    expect(spot('svelte', '<div class="a { ({ x: 1 }).x ? ac| : b }"></div>')).toEqual({ kind: 'none' });
    // Nor do braces in the expression's strings.
    expect(spot('svelte', `<div class="a {ok ? '}' : ac|}"></div>`)).toEqual({ kind: 'none' });
    expect(spot('svelte', `<div class="a {ok ? '{' : ''} ca|rd"></div>`)).toMatchObject({ kind: 'class', where: 'markup' });
    // Nor do quotes in its comments.
    expect(spot('svelte', `<div class="a {ok /* don't */ ? 'b' : ''} ca|rd"></div>`)).toMatchObject({ kind: 'class', where: 'markup' });
    // The word is the one the caret is in, however long the one before it.
    expect(spot('svelte', `<div class="${'a'.repeat(1000)} ca|rd"></div>`)).toMatchObject({
      kind: 'class',
      from: 1013,
      to: 1017,
      where: 'markup'
    });
    // An attribute's own `>` does not end the tag.
    expect(spot('svelte', '<div title="1 > 0" class:|></div>')).toMatchObject({ kind: 'class', where: 'markup' });
    // `class:` with no name yet, on a line of its own in a tag over several lines.
    expect(spot('svelte', '<div\n\tid="x"\n\tclass:|\n></div>')).toMatchObject({ kind: 'class', where: 'markup' });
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
    // A bare @import is no import, and a caret before a quote is not inside its string.
    expect(spot('css', '@import |')).toBeNull();
    expect(spot('css', '@import |"https://example.com/a.css";')).toBeNull();
    expect(spot('css', '@import url(|  "https://cdn.example.com/x.css");')).toEqual({ kind: 'none' });
    expect(spot('css', '.a { background: url(|"https://example.com/a.png") }')).toEqual({ kind: 'none' });
    // A template naming a file, but not one with an expression on a later line.
    expect(spot('ts', 'import(`./|a.js`);')).toMatchObject({ kind: 'path', full: './a.js' });
    expect(spot('ts', 'import(`./a|\n${name}`);')).toEqual({ kind: 'none' });
    // Any other string is TypeScript's.
    expect(spot('ts', 'const s = "./|";')).toBeNull();
    // import() of a computed path is no import of a file this knows: TypeScript's.
    expect(spot('ts', 'import("./|" + name);')).toBeNull();
  });

  it('says nothing in a comment', () => {
    expect(spot('css', '/* var(--| */')).toBeNull();
    expect(spot('ts', '// import x from "./|"')).toBeNull();
    expect(spot('ts', '/* import x from "./|" */')).toBeNull();
  });
});

describe('the site’s variables', () => {
  it('reads every custom property a stylesheet declares, comments aside', () => {
    expect(declaredVariables(':root { --a: 1px; --brand-accent: var(--a) } /* --c: 2 */ .x{--d:red}')).toEqual([
      ['--a', '1px'],
      ['--brand-accent', 'var(--a)'],
      ['--d', 'red']
    ]);
    // A string's own semicolons and names are its text.
    // An unfinished url() costs one pass, however many there are.
    const started = performance.now();
    expect(declaredVariables(`:root { --a: 1; } .x { background: ${'url('.repeat(30000)} }`)).toEqual([['--a', '1']]);
    expect(performance.now() - started).toBeLessThan(300);
    expect(declaredVariables(':root { --icon: url(icons\\);v=1.svg); --b: 1 }')).toEqual([
      ['--icon', 'url(icons\\);v=1.svg)'],
      ['--b', '1']
    ]);
    expect(declaredVariables(':root { --i: url(data:image/png;base64,AA); --b: 1 }')).toEqual([
      ['--i', 'url(data:image/png;base64,AA)'],
      ['--b', '1']
    ]);
    expect(declaredVariables(':root { --a: "x; --fake: red"; --b: 1 }')).toEqual([
      ['--a', '"x; --fake: red"'],
      ['--b', '1']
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
    // A loop entered from outside comes to nothing; its reader's fallback is used, as a browser does.
    expect(resolveValue('var(--loop)', vars)).toBe('var(--loop)');
    expect(resolveValue('var(--loop, blue)', vars)).toBe('blue');
    const chained = new Map([
      ['--brand', 'var(--missing)'],
      ['--accent', 'var(--brand, red)']
    ]);
    expect(resolveValue('var(--accent)', chained)).toBe('red');
    // A variable in a loop is invalid, its own fallback too: the reader's fallback is used.
    const cyclic = new Map([
      ['--a', 'var(--a, red)'],
      ['--b', 'var(--a, blue)']
    ]);
    expect(resolveValue('var(--b)', cyclic)).toBe('blue');
    // Its own declaration is invalid, so it is shown as written; and a fallback that is never used still makes a loop.
    expect(resolveValue('var(--a, red)', cyclic, new Set(['--a']))).toBe('var(--a, red)');
    const unused = new Map([
      ['--c', 'red'],
      ['--a', 'var(--c, var(--a))'],
      ['--b', 'var(--a, blue)']
    ]);
    expect(resolveValue('var(--b)', unused)).toBe('blue');
    // Another function's name ending in `var(` reads nothing.
    const named = new Map([
      ['--ok', 'red'],
      ['--accent', 'var(--ok, foo-var(--accent))'],
      ['--brand', 'var(--accent, blue)']
    ]);
    expect(resolveValue('var(--brand)', named)).toBe('red');
    expect(resolveValue('foo-var(--ok) évar(--ok)', named)).toBe('foo-var(--ok) évar(--ok)');
    // A bracket in a fallback's string does not end it.
    expect(resolveValue('var(--missing, "a)b")', vars)).toBe('"a)b"');
  });

  it('follows variables that each read the last twice without blowing up', () => {
    const vars = new Map([['--v0', 'red']]);
    for (let i = 1; i <= 30; i++) vars.set(`--v${i}`, `var(--v${i - 1}) var(--v${i - 1})`);
    const started = performance.now();
    const memo = new Map<string, string | null>();
    expect(resolveValue('var(--v3)', vars, new Set(), memo)).toBe('red red red red red red red red');
    // Too long to show: as written.
    expect(resolveValue('var(--v30)', vars, new Set(), memo)).toBe('var(--v30)');
    // A chain that comes to nothing is followed once too.
    const missing = new Map([['--v0', 'var(--missing)']]);
    for (let i = 1; i <= 30; i++) missing.set(`--v${i}`, `var(--v${i - 1}) var(--v${i - 1})`);
    expect(resolveValue('var(--v30)', missing)).toBe('var(--v30)');
    // A thousand variables in one loop, each shown in a list: found to be a loop once, not once for each.
    const ring = new Map<string, string>();
    for (let i = 0; i < 1000; i++) ring.set(`--r${i}`, `var(--r${(i + 1) % 1000}, red)`);
    const shared = new Map<string, string | null>();
    for (const [name, value] of ring) expect(resolveValue(value, ring, new Set([name]), shared)).toBe(value);
    expect(resolveValue('var(--r5, blue)', ring)).toBe('blue');
    // A chain a thousand long, followed once.
    const chain = new Map<string, string>([['--c0', 'red']]);
    for (let i = 1; i < 1000; i++) chain.set(`--c${i}`, `var(--c${i - 1})`);
    const kept = new Map<string, string | null>();
    for (const [name, value] of chain) resolveValue(value, chain, new Set([name]), kept);
    expect(resolveValue('var(--c999)', chain, new Set(), kept)).toBe('red');
    // Fallbacks nested deep in every declaration of a long chain: shown as written, never a stack overflow.
    const nested = new Map<string, string>([['--n0', 'red']]);
    for (let i = 1; i <= 120; i++) nested.set(`--n${i}`, `${'var(--x, '.repeat(50)}var(--n${i - 1})${')'.repeat(50)}`);
    const deep = new Map<string, string | null>();
    for (const [name, value] of nested) expect(() => resolveValue(value, nested, new Set([name]), deep)).not.toThrow();
    expect(resolveValue('var(--n120)', nested)).toBe('var(--n120)');
    expect(performance.now() - started).toBeLessThan(1500);
  });

  it('lists the theme’s tokens and the project’s own with their values, then the theme stylesheet’s and Custom CSS’s', () => {
    const base = createStarterState('business', 'Hints', false);
    const state: ProjectState = applyOperations(base, [
      { type: 'token.create', group: 'color', label: 'Sky', value: '#00aaff' }
    ] as never).state;
    const sky = tokenVar(state.tokens.custom[0].id);
    const withCss: ProjectState = {
      ...state,
      site: { ...state.site, globalCss: `:root { --brand-edge: var(${sky}); --late: red; } :root { --late: blue; }` }
    };
    const vars = projectVariables(withCss);
    const byName = new Map(vars.map((v) => [v.name, v]));
    expect(byName.get(sky)).toMatchObject({ value: '#00aaff', resolved: '#00aaff', source: 'Project token' });
    expect(byName.get('--brand-edge')).toMatchObject({ resolved: '#00aaff', source: 'Custom CSS' });
    // The later declaration wins, as it does on the page.
    expect(byName.get('--late')).toMatchObject({ value: 'blue' });
    // The theme stylesheet's own variables are there, under its name, unless a token of the same name came first.
    const sheet = declaredVariables(getTheme(state.site.themeId).baseCss).filter(([n]) => byName.get(n)?.source !== 'Theme token');
    expect(sheet.length).toBeGreaterThan(0);
    for (const [name] of sheet) expect(byName.get(name)?.source).toBe('Theme stylesheet');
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
    expect(
      stylesheetClasses('.a, .b:hover > .c { background: url(x.png); margin: 0.5em } @media (min-width: 1px) { .d {} } .a {}')
    ).toEqual(['a', 'b', 'c', 'd']);
  });

  it('reads the component’s own classes from its markup, directives and styles, apart from the one being typed', () => {
    const { state, pos } = at(
      'svelte',
      '<div class="ca|rd big {x}" id="decoy" class:open><span class="tag"></span></div>\n<style>.title {} .tag {}</style>'
    );
    const here = completionSpot(state, pos);
    expect(here).toMatchObject({ kind: 'class', from: 12, to: 16 });
    expect(documentClasses(state, here as { from: number; to: number }).sort()).toEqual(['big', 'open', 'tag', 'title']);
    // A long class list is read once, not once for each of its words.
    const long = at('svelte', `<div class="${'a '.repeat(39500)}"></div><style>.|</style>`);
    const started = performance.now();
    expect(documentClasses(long.state, { from: long.pos, to: long.pos })).toEqual(['a']);
    expect(performance.now() - started).toBeLessThan(300);
  });
});

describe('paths', () => {
  const index: ProjectIndex = {
    ready: true,
    variables: [],
    classes: [],
    files: [
      'src/lib/format.ts',
      'src/lib/util/dates.js',
      'src/lib/util/dates.d.ts',
      'src/lib/util/model.d.ts',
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
    // Nor a declaration file alone: a component's save check finds only code by its name.
    expect(got.some((l) => /model|\.d\.ts$/.test(l))).toBe(false);
    expect(got).toEqual(expect.arrayContaining(['zod', '@scope/pkg']));
    // Beside it only, until a `.` asks for more.
    expect(got).not.toContain('../../format.js');
  });

  it('offers every file by its relative path once `.` is typed, and none past the project’s root', () => {
    const got = labels('../', 'src/lib/siteorigin/custom/Card.svelte');
    expect(got).toContain('../../format.js');
    // A component's imports stay in src/lib, as its save check holds them; any other file's reach the whole project.
    expect(got).not.toContain('../../../routes/+page.js');
    expect(labels('../', 'src/lib/util/helpers.ts')).toContain('../../routes/+page.js');
    expect(labels('../../../', 'src/lib/siteorigin/custom/Card.svelte')).not.toHaveLength(0);
    // src/lib/siteorigin/custom is four folders down: a fifth climb leaves the project.
    expect(labels('../../../../../', 'src/lib/siteorigin/custom/Card.svelte')).toEqual([]);
    expect(labels('../../../../../src/', 'src/lib/siteorigin/custom/Card.svelte')).toEqual([]);
    expect(labels('../', 'src/routes/+page.svelte')).toContain('../lib/format.js');
    expect(labels('../../../', 'src/routes/+page.svelte')).toEqual([]);
    // A climb typed last counts, and so does one hidden behind `./`.
    expect(labels('../..', 'src/routes/+page.svelte')).not.toHaveLength(0);
    expect(labels('../../..', 'src/routes/+page.svelte')).toEqual([]);
    expect(labels('./../../../', 'src/routes/+page.svelte')).toEqual([]);
    // A route's own folder holds no #lib file.
    expect(labels('', 'src/routes/+page.svelte').filter((l) => l.startsWith('./'))).toEqual(['./+page.js']);
  });

  it('offers #lib files alone once # is typed, and nothing for a fragment, an outside address or an alias', () => {
    const hashed = labels('#', 'src/routes/+page.svelte');
    expect(hashed).toContain('#lib/format.js');
    expect(hashed.every((l) => l.startsWith('#lib/'))).toBe(true);
    // Only files in src/lib have a #lib name.
    expect(hashed.some((l) => l.includes('routes'))).toBe(false);
    expect(labels('#lib/u', 'src/routes/+page.svelte')).toContain('#lib/util/dates.js');
    expect(labels('#top', 'src/routes/+page.svelte')).toEqual([]);
    expect(labels('https://cdn.example.com/x.js', 'src/routes/+page.svelte')).toEqual([]);
    expect(labels('//cdn.example.com/x.js', 'src/routes/+page.svelte')).toEqual([]);
    expect(labels('', 'src/routes/+page.svelte', 'script', 'https://x')).toEqual([]);
    expect(labels('$app/', 'src/routes/+page.svelte')).toEqual([]);
  });

  it('offers a stylesheet’s @import stylesheets and packages, and a url() no code, no #lib and no packages', () => {
    // A package's @import would load its script: only scripts are offered packages.
    expect(labels('', 'src/lib/app.css', 'import')).toEqual(['./theme.css', '#lib/theme.css']);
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
    expect(staysInProject('src', './child/../../file')).toBe(true);
    expect(staysInProject('src', '../..')).toBe(false);
    expect(outsidePath('#lib', 'script')).toBe(false);
    expect(outsidePath('#l', 'script')).toBe(false);
    expect(outsidePath('#libx', 'script')).toBe(true);
    expect(outsidePath('node:fs', 'script')).toBe(true);
  });
});

describe("a file's own variables", () => {
  const own = (text: string, typed: string, importer = 'src/lib/app.css', site: VariableHint[] = []) => {
    const { state } = at(importer.toLowerCase().endsWith('.svelte') ? 'svelte' : 'css', `${text}|`);
    return fileVariables(state, importer, typed, site);
  };

  it('lists those that match what is typed best, past thousands of others, and by an abbreviation of a name', () => {
    const many = Array.from({ length: 2100 }, (_, i) => `--alpha-quartz-${i}: ${i}px;`).join(' ');
    const sheet = `:root { ${many} --quartz: red; --brand-primary: blue; }`;
    const capped = own(sheet, '--');
    expect(capped.capped).toBe(true);
    expect(capped.own).toHaveLength(2000);
    // Those it starts come before those that only hold its characters.
    const quar = own(sheet, '--quar');
    expect(quar.own[0].name).toBe('--quartz');
    expect(quar.capped).toBe(true);
    expect(own(':root { --brand-primary: blue; }', '--bp').own.map((v) => v.name)).toEqual(['--brand-primary']);
    expect(own(':root { --brand-primary: blue; }', '--b').capped).toBe(false);
    // Not the one being typed; one the site has too is listed as the file sets it.
    expect(own(':root { --a: 1 }', '--a').own).toEqual([]);
    const site: VariableHint[] = [{ name: '--b', value: '9', resolved: '9', source: 'Custom CSS' }];
    expect(own(':root { --a: 1; --b: 2 }', '--', 'src/lib/app.css', site).own.map((v) => [v.name, v.resolved])).toEqual([
      ['--a', '1'],
      ['--b', '2']
    ]);
  });

  it('follows each to what it comes to, through the file and the site, and reads a component’s styles only', () => {
    const site: VariableHint[] = [{ name: '--site', value: '#00aaff', resolved: '#00aaff', source: 'Project token' }];
    const got = own(':root { --base: red; --brand: var(--base); --edge: var(--site) }', '--', 'src/lib/app.css', site);
    expect(Object.fromEntries(got.own.map((v) => [v.name, v.resolved]))).toEqual({
      '--base': 'red',
      '--brand': 'red',
      '--edge': '#00aaff'
    });
    // A name the site sets too is read as the file sets it, by its row and by the file's others alike.
    const over = own('.card { --site: red; --brand: var(--site) }', '--', 'src/lib/app.css', site);
    expect(Object.fromEntries(over.own.map((v) => [v.name, v.resolved]))).toEqual({ '--site': 'red', '--brand': 'red' });
    // A script's text that looks like a declaration, or a <style> in a string, is not the component's.
    const component = `<script>const rx = /[/*]/; const s = '<style>'; const fake = "--ghost: red;";</script>\n<p>--markup: 1;</p>\n<style>.a { --mine: red; }</style>`;
    expect(own(component, '--', 'src/lib/siteorigin/custom/Card.svelte').own.map((v) => v.name)).toEqual(['--mine']);
    expect(own(component, '--', 'src/lib/siteorigin/custom/Card.SVELTE').own.map((v) => v.name)).toEqual(['--mine']);
  });
});
