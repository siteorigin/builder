// What a person reads in the app, in an export and in sample content is spelled the American way (issue #826).
// Read from the source: string literals, template text and JSX text, the strings a stylesheet draws, and the
// shipped text files. Comments are not read, including those inside code a template writes out.
import { readFileSync, readdirSync } from 'node:fs';
import { join, posix } from 'node:path';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';

const ROOT = join(__dirname, '..', '..');

/** The British forms that tend to come back, each as a whole word with its endings. */
const BRITISH = new RegExp(
  `\\b(?:${[
    '(?:dis|re|multi|water)?colour(?:s|ed|ing|ful|less|ation)?',
    '(?:behaviour|flavour|harbour|honour|humour|labour|neighbour|rumour)(?:s|ed|ing|al|ly|hoods?|able|ably)?',
    'favour(?:s|ed|ing|able|ably|ite|ites)?',
    'licence[ds]?',
    '(?:defence|offence|pretence)s?',
    '(?:apologi|authori|capitali|categori|centrali|customi|finali|initiali|maximi|minimi|normali|optimi|organi|prioriti|recogni|seriali|speciali|summari|synchroni|utili|visuali)(?:se|ses|sed|sing|ser|sers|sable|sation|sations)',
    'analys(?:e|ed|ing)',
    '(?:centre|metre|litre|fibre|theatre)s?',
    'centrepieces?',
    'cent(?:red|ring)',
    '(?:cancel|label|model|travel|signal)l(?:ed|ing|er|ers)',
    'enquir(?:e|es|ed|ing|y|ies)',
    'practis(?:e|es|ed|ing)',
    'catalogu(?:e|es|ed|ing)',
    'greys?(?:cale)?',
    '(?:artefact|programme|storey|tyre|kerb)s?',
    'judgement(?:s|al)?',
    '(?:whilst|amongst|learnt|spelt|aluminium)'
  ].join('|')})\\b`,
  'gi'
);

/**
 * Spellings that are not text to read: names a contract fixes, and text compared word for word with what is already
 * on disk. Each is taken out of the one file it is allowed in (every file, for `*`) before that file is judged.
 */
const EXEMPT: { file: string; text: RegExp; why: string }[] = [
  { file: '*', text: /^(?:cancelled|CANCELLED)$/, why: 'a run status, outcome or error code' },
  {
    file: '*',
    text: /^app[:.]catalogue$|\["catalogue"\]|^@catalogue\//,
    why: 'the catalogue’s name in the tool, channel and module contracts'
  },
  { file: 'src/agent/', text: /^catalogue$/, why: 'a section name the assistant’s tools take' },
  { file: 'src/main/help/semantic.ts', text: /^catalogue$/, why: 'a part name in the Help manifest' },
  { file: 'src/shared/help-docs/package.ts', text: /^catalogue(?:\.json)?$/, why: 'the same Help part and its filename' },
  {
    file: 'src/renderer/src/lib/theme-release-notice.ts',
    text: /^catalogue$/,
    why: 'the kind of offer a theme release notice carries, named by the catalogue it comes from'
  },
  {
    file: 'src/renderer/src/components/ThemeReleaseNotice.tsx',
    text: /^catalogue$/,
    why: 'the kind of offer a theme release notice carries, named by the catalogue it comes from'
  },
  {
    file: 'src/renderer/src/panels/health/HealthModal.tsx',
    text: /^catalogue-release$/,
    why: 'an item id the notice and the health list share'
  },
  { file: 'src/main/project/image-variants.ts', text: /^centre$/, why: 'a position name sharp defines' },
  {
    file: 'src/main/app/ipc/app.ts',
    text: /^catalogue\.images$/,
    why: 'a perf counter name the perf scenarios and their reader share'
  },
  { file: 'src/main/project-cli/mcp.ts', text: /^notifications\/cancelled$/, why: 'a method name the Model Context Protocol defines' },
  { file: 'src/renderer/src/panels/ExportModal.tsx', text: /^export-cancelled$/, why: 'a class name and test id' },
  {
    file: 'src/renderer/src/panels/CommandMenu.tsx',
    text: /\b(?:colors colours|catalogue catalog)\b/,
    why: 'search words, so either spelling finds the command'
  },
  {
    file: 'src/renderer/src/panels/PropEditors.tsx',
    text: /\b(?:favourite favorite|colour color)\b/,
    why: 'search words, so either spelling finds the icon'
  },
  {
    file: 'src/renderer/src/lib/edit-label.ts',
    text: /^colours?$/,
    why: 'words matched in a style’s name, so either spelling says the style is a color'
  },
  {
    file: 'src/renderer/src/lib/icon-search.ts',
    text: /\b(?:defense defence|license licence|center centre)\b/,
    why: 'search words, so either spelling finds the icon'
  },
  {
    file: 'src/main/posts-import/wordpress-fields.ts',
    text: /^licence key$/,
    why: 'a credential’s words, matched in the custom field keys a WordPress site stored'
  },
  { file: 'src/shared/chatSuggestions.ts', text: /^(?:enquiry|enquiries)$/, why: 'words matched in what the author wrote' },
  { file: 'src/renderer/src/lib/gallery-picks.ts', text: /^Studio, Harbour Lane$/, why: 'an earlier sample caption, matched exactly' },
  {
    file: 'templates/sveltekit-brochure/host-tools/package-lock.json',
    text: /@img\/colour\b|\/colour-[\d.]+\.tgz/,
    why: 'an npm package’s name (sharp’s, under Wrangler’s Miniflare)'
  },
  {
    file: 'src/shared/visitor-text-translations.ts',
    text: /\butiliser\b|l’utilisation du site\b|\b[Aa]nalyse-|^Analyse$/,
    why: 'French, German and Dutch words in the consent banner’s translations'
  },
  {
    file: 'src/main/export.ts',
    text: /^The Foundation theme is licensed under GPL-3\.0-or-later\. Icons come from Lucide \(ISC licence\)\. Fonts are licensed under the SIL Open Font License 1\.1 and are installed from npm \(@fontsource-variable\)\. Sample images from the Business starter, where still used, are described in NOTICE\.md\.$/,
    why: 'an earlier README notice, matched exactly'
  },
  {
    file: 'src/main/export.ts',
    text: /## Notices\n\nThe Foundation theme is licensed under GPL-3\.0-or-later\. Icons come from Lucide \(ISC licence\)\. Inter and Fraunces fonts are licensed under the SIL Open Font License 1\.1 and are installed from npm \(@fontsource-variable\)\.\n/,
    why: 'the earliest README, matched exactly'
  }
];

/**
 * Text without the comments of the code it may be: CSS, JavaScript and markup. Only text of several lines is code that
 * can hold a `//` comment: on a single line it is read as words. A `//` inside a URL has no space before it.
 */
const uncommented = (text: string) => {
  const blocks = text.replace(/\/\*[^]*?\*\/|<!--[^]*?-->/g, ' ');
  return blocks.includes('\n') ? blocks.replace(/(^|\s)\/\/(?=\s).*$/gm, '$1') : blocks;
};

/** The words a stylesheet draws on screen: every quoted part of each `content` declaration. */
export function drawnStrings(css: string): string[] {
  const declarations = uncommented(css).matchAll(/(?<![\w-])content\s*:((?:"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|[^;}"'])*)/g);
  return [...declarations].flatMap((d) => [...d[1].matchAll(/(["'])((?:\\.|(?!\1)[^\\])*)\1/g)].map((m) => m[2]));
}

/** The British words in a piece of text read from `file`. */
export function britishWords(file: string, text: string): string[] {
  const rest = EXEMPT.reduce(
    (t, e) =>
      e.file === '*' || file === e.file || (e.file.endsWith('/') && file.startsWith(e.file))
        ? t.replace(new RegExp(e.text.source, `${e.text.flags}g`), ' ')
        : t,
    uncommented(text)
  );
  return rest.match(BRITISH) ?? [];
}

/** Every piece of text in a script that is not a comment, a type or a module's name. */
export function scriptStrings(file: string, source: string): { line: number; text: string }[] {
  const sf = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, file.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const found: { line: number; text: string }[] = [];
  const add = (node: ts.Node, text: string) => found.push({ line: sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1, text });
  const named = (node: ts.Node) => {
    const p = node.parent;
    if (ts.isImportDeclaration(p) || ts.isExportDeclaration(p) || ts.isExternalModuleReference(p) || ts.isLiteralTypeNode(p)) return true;
    if (ts.isCallExpression(p) && (p.expression.kind === ts.SyntaxKind.ImportKeyword || p.expression.getText(sf) === 'require'))
      return true;
    return (ts.isPropertyAssignment(p) || ts.isPropertySignature(p)) && p.name === node;
  };
  const walk = (node: ts.Node) => {
    if (ts.isTemplateExpression(node)) {
      // The text around the substitutions is read as one, so a comment that spans them is still a comment.
      add(node, [node.head.text, ...node.templateSpans.map((s) => s.literal.text)].join(' … '));
      for (const span of node.templateSpans) walk(span.expression);
      return;
    }
    if ((ts.isStringLiteralLike(node) && !named(node)) || ts.isJsxText(node)) add(node, node.text);
    ts.forEachChild(node, walk);
  };
  walk(sf);
  return found;
}

/** Every file below `dir`, named from the root with forward slashes on every platform, as EXEMPT names them. */
const files = (dir: string): string[] =>
  readdirSync(join(ROOT, dir), { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? files(posix.join(dir, e.name)) : [posix.join(dir, e.name)]
  );

function strings(file: string): { line: number; text: string }[] {
  const source = readFileSync(join(ROOT, file), 'utf8');
  if (/\.(?:[cm]?tsx?|[cm]?jsx?)$/.test(file)) return scriptStrings(file, source);
  // A stylesheet's own words are CSS; what it draws on screen is what `content` holds.
  if (file.endsWith('.css')) return drawnStrings(source).map((text) => ({ line: 0, text }));
  if (/\.(?:html|md|txt|json|svg|svelte)$/.test(file)) return source.split('\n').map((text, i) => ({ line: i + 1, text }));
  return [];
}

describe('American spelling', () => {
  it('finds the British forms and leaves American words and fixed names alone', () => {
    expect(britishWords('a.ts', 'Its colours honour the ISC licence, organised and centred; Cancelled.')).toEqual([
      'colours',
      'honour',
      'licence',
      'organised',
      'centred',
      'Cancelled'
    ]);
    expect(
      britishWords('a.ts', 'A color specialist licensed a realistic cancellation, labelledby four hours of promised revisions.')
    ).toEqual([]);
    expect(britishWords('a.ts', '.a { /* the colour */ }\n<!-- grey -->\n  // neighbouring\nhttp://harbor.example')).toEqual([]);
    expect(britishWords('a.ts', 'See https://example.com // choose a colour')).toEqual(['colour']);
    expect(britishWords('a.ts', 'Recolouring, discoloured neighbourhoods, organisers, a centrepiece and a dialogue.')).toEqual([
      'Recolouring',
      'discoloured',
      'neighbourhoods',
      'organisers',
      'centrepiece'
    ]);
    expect(britishWords('src/panels/a.tsx', 'catalogue')).toEqual(['catalogue']);
    expect(britishWords('src/shared/help-docs/package.ts', 'catalogue.json')).toEqual([]);
    expect(britishWords('src/shared/help-docs/package.ts', 'The catalogue is missing.')).toEqual(['catalogue']);
    expect(britishWords('src/shared/visitor-text-translations.ts', 'Analyse site utilisation')).toEqual(['Analyse', 'utilisation']);
    const notice = 'The Foundation theme is licensed under GPL-3.0-or-later. Icons come from Lucide (ISC licence). Choose your favourite.';
    expect(britishWords('src/main/export.ts', notice)).toEqual(['licence', 'favourite']);
    expect(britishWords('a.ts', 'cancelled')).toEqual([]);
  });

  it('reads strings, templates and JSX text, and not comments, types or module names', () => {
    const source =
      "import x from './colour';\n// colour\ntype T = 'grey';\nconst a = `one ${'two'} /* ${x} colour */ three`;\nconst b = <p title=\"four\">five</p>;";
    expect(scriptStrings('a.tsx', source).map((s) => s.text)).toEqual(['one  …  /*  …  colour */ three', 'two', 'four', 'five']);
  });

  it('reads every quoted part of what a stylesheet draws, and nothing else', () => {
    const css = `.a::after { content: "Pick " 'a colour'; color: "grey" }\n.b { justify-content: center; /* content: "honour" */ content: attr(title) "; done" }`;
    expect(drawnStrings(css)).toEqual(['Pick ', 'a colour', '; done']);
  });

  it('is what the app, its exports and its sample content use', () => {
    const found = ['src', 'relay/src', 'templates']
      .flatMap(files)
      .flatMap((file) => strings(file).flatMap((s) => britishWords(file, s.text).map((word) => `${file}:${s.line} ${word}`)));
    expect(found).toEqual([]);
  });
});
