/**
 * The code editor's completions from the project (#4629): the site's CSS variables, each with a swatch when it comes to
 * a colour, the value it comes to and where it is declared; the classes of the code being written before the site's;
 * and the files and packages an import may name. Asked for synchronously, from what the project index holds.
 */
import type { Completion, CompletionContext, CompletionResult, CompletionSection } from '@codemirror/autocomplete';
import type { EditorState } from '@codemirror/state';
import { syntaxTree } from '@codemirror/language';
import { resolveCssColor } from '../lib/color';
import {
  completionSpot,
  declaredVariables,
  documentClasses,
  pathOptions,
  type CompletionSpot,
  type ProjectIndex,
  type VariableHint
} from '../lib/project-completions';

/** What the editor completes from: the project's index, and the project path of the file it holds. */
export interface ProjectHints {
  index: ProjectIndex;
  /** Where the text is saved (or will be): relative paths are read from its folder. */
  importer: string;
  /** Told when a path found nothing because the project's files were not read yet, so it can be asked again. */
  missed?: (state: EditorState) => void;
}

/** A variable's entry, with the colour its swatch shows. */
interface VariableCompletion extends Completion {
  swatch?: string;
}

/** The variables' sections, in the order they are listed: the file's own first, then the site's tokens. */
const VARIABLE_RANK: Record<string, number> = {
  'This file': 0,
  'Project token': 1,
  'Theme token': 2,
  'Theme stylesheet': 3,
  'Custom CSS': 4
};
const sections = new Map<string, CompletionSection>();
const section = (name: string, rank: number): CompletionSection => {
  let s = sections.get(name);
  if (!s) sections.set(name, (s = { name, rank }));
  return s;
};

const colors = new Map<string, string | null>();
/** The colour a value comes to, as CSS, or null when it is not one. */
export function colorOf(value: string): string | null {
  let got = colors.get(value);
  if (got === undefined) {
    const rgba = /var\(/i.test(value) ? null : resolveCssColor(value);
    got = rgba ? `rgba(${Math.round(rgba.r)}, ${Math.round(rgba.g)}, ${Math.round(rgba.b)}, ${rgba.a})` : null;
    if (colors.size > 500) colors.clear();
    colors.set(value, got);
  }
  return got;
}

const short = (text: string) => (text.length > 40 ? `${text.slice(0, 39)}…` : text);

/** What an entry's details pane says of a variable: its declaration, where it is, and what it comes to. */
function variableInfo(v: VariableHint): HTMLElement {
  const root = document.createElement('div');
  root.className = 'cm-intel';
  const sig = document.createElement('div');
  sig.className = 'cm-intel-sig';
  sig.textContent = `${v.name}: ${v.value}`;
  const doc = document.createElement('div');
  doc.className = 'cm-intel-doc';
  doc.textContent = v.resolved !== v.value ? `${v.source}. Comes to ${v.resolved}` : v.source;
  root.append(sig, doc);
  return root;
}

/** Whether every character of `part` is in `name`, in order: what CodeMirror's matching needs at the least. */
function inOrder(part: string, name: string): boolean {
  let at = 0;
  for (const ch of part) {
    at = name.indexOf(ch, at) + 1;
    if (!at) return false;
  }
  return true;
}

/** The most custom properties one file offers of its own: a stylesheet of thousands lists its first. */
const MOST_OWN = 2000;

/** The file's stylesheet text: a component's style blocks, as its syntax tree has them, or the whole of a stylesheet. */
function styleText(state: EditorState, importer: string): string {
  if (!importer.toLowerCase().endsWith('.svelte')) return state.doc.toString();
  let out = '';
  syntaxTree(state).iterate({
    enter: (n) => {
      if (n.name !== 'StyleSheet') return;
      out += `${state.sliceDoc(n.from, n.to)}\n`;
      return false;
    }
  });
  return out;
}

function variables(
  ctx: CompletionContext,
  spot: Extract<CompletionSpot, { kind: 'variable' }>,
  index: ProjectIndex,
  importer: string
): CompletionResult {
  const typed = ctx.state.sliceDoc(spot.from, spot.to);
  const known = new Set(index.variables.map((v) => v.name));
  known.add(typed);
  const own: VariableHint[] = [];
  // The file's own custom properties, apart from the one being typed: in a component, only what its styles declare.
  // Those the list would match (what is typed, in order, as CodeMirror's own matching allows) fill the cap, so none
  // that matches is left out.
  const part = typed.replace(/^-+/, '').toLowerCase();
  let capped = false;
  for (const [name, value] of declaredVariables(styleText(ctx.state, importer))) {
    if (known.has(name) || !inOrder(part, name.toLowerCase())) continue;
    if (own.length >= MOST_OWN) {
      capped = true;
      break;
    }
    known.add(name);
    own.push({ name, value, resolved: value, source: 'This file' });
  }
  const options = [...own, ...index.variables].map((v): VariableCompletion => {
    const swatch = colorOf(v.resolved);
    return {
      label: v.name,
      detail: short(v.resolved),
      type: 'variable',
      section: section(v.source, VARIABLE_RANK[v.source] ?? 9),
      info: () => variableInfo(v),
      ...(swatch ? { swatch } : {})
    };
  });
  // Narrowed by what was typed, the list holds for more typing only; deleting back asks again. One cut at the cap is
  // asked for again at every key, so a name past the first matches is reached as it is typed.
  return capped
    ? { from: spot.from, to: spot.to, options }
    : { from: spot.from, to: spot.to, options, validFor: (text) => /^[\w-]*$/.test(text) && text.startsWith(typed) };
}

function classes(ctx: CompletionContext, spot: Extract<CompletionSpot, { kind: 'class' }>, index: ProjectIndex, importer: string) {
  const ownName = importer.endsWith('.svelte') ? 'This component' : 'This file';
  const own = documentClasses(ctx.state, spot);
  const mine = new Set(own);
  const options: Completion[] = [
    ...own.map((name) => ({ label: name, type: 'class', section: section(ownName, 0) })),
    ...index.classes
      .filter((c) => !mine.has(c.name) && c.source !== importer)
      .map((c) => ({ label: c.name, type: 'class', detail: c.source, section: section('Site stylesheets', 1) }))
  ];
  return { from: spot.from, to: spot.to, options, validFor: /^[\w-]*$/ };
}

/**
 * The completion source: an answer where the caret is somewhere the project completes (null when it has nothing to
 * offer there, such as an outside address), and undefined anywhere else, for TypeScript to answer. With `typescript`,
 * a script's import of a module by a name no declared package starts (`svelte/store`, `$app/state`, a package's own
 * path) is TypeScript's: it knows every module the project can reach by name, and their paths within.
 */
export function projectCompletions(hints: () => ProjectHints | null, { typescript = false }: { typescript?: boolean } = {}) {
  return (ctx: CompletionContext): CompletionResult | null | undefined => {
    const got = hints();
    if (!got) return undefined;
    const spot = completionSpot(ctx.state, ctx.pos);
    if (!spot) return undefined;
    if (spot.kind === 'none') return null;
    if (spot.kind === 'variable') return variables(ctx, spot, got.index, got.importer);
    if (spot.kind === 'class') {
      // A class list opens as a name is begun, at the attribute's quote, or as a `.` in a selector is typed: not at
      // every space between names.
      const quote = ctx.state.sliceDoc(spot.from - 1, spot.from);
      if (!ctx.explicit && spot.where === 'markup' && spot.from === ctx.pos && quote !== '"' && quote !== "'") return null;
      return classes(ctx, spot, got.index, got.importer);
    }
    // Asked before the project's files were read: asked again once they are, whatever this answer is.
    if (!got.index.ready) got.missed?.(ctx.state);
    const options = pathOptions(spot, got.index, got.importer).map((o): Completion => ({
      label: o.label,
      detail: o.detail,
      type: o.kind === 'package' ? 'namespace' : 'text'
    }));
    // A name no declared package starts is left to TypeScript, which knows the rest (`svelte/store`, a package's paths).
    const bare = typescript && spot.host === 'script' && spot.typed && !/^[.#]/.test(spot.typed);
    if (bare && !options.some((o) => o.label.startsWith(spot.typed))) return undefined;

    return options.length ? { from: spot.from, to: spot.to, options } : null;
  };
}

/** The swatch beside a variable whose value is a colour, before its name. */
export const swatchOption = {
  render(completion: Completion): Node | null {
    const swatch = (completion as VariableCompletion).swatch;
    if (!swatch) return null;
    const el = document.createElement('span');
    el.className = 'cm-swatch';
    el.setAttribute('aria-hidden', 'true');
    el.style.setProperty('--swatch', swatch);
    return el;
  },
  position: 45
};
