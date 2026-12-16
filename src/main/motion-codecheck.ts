/**
 * The code check's two warnings about motion in the assistant's code (#3512), read from the compiler's syntax tree:
 * - motion with no reduced-motion path: a Svelte transition or animation, an element's own `.animate()`, or a tween or
 *   spring from svelte/motion, when the script never asks whether the visitor wants reduced motion (matchMedia, or
 *   svelte/motion's prefersReducedMotion); or a CSS animation or transform transition that no `prefers-reduced-motion`
 *   media query stops, nor the markup switches on prefersReducedMotion;
 * - content hidden until a script shows it: a block shown only once the component has mounted that brings its content
 *   in with a transition, or a stylesheet that hides content (opacity 0, visibility hidden) until an observer or a
 *   mount adds the class that shows it.
 * The motion helpers (runtime/motion.js) do neither, so each warning names them as the way out. Both are heuristics
 * of the component's own text, never its imports: a pointer, not a refusal.
 */

import type { ApplyResult } from '@shared/ops';

type Node = { type: string; start?: number; end?: number; [k: string]: unknown };

export type MotionWarningCode = Extract<NonNullable<ApplyResult['codeWarnings']>[number]['code'], `MOTION_${string}`>;

export interface MotionWarning {
  code: MotionWarningCode;
  message: string;
  /** Where in the source it is. */
  start?: number;
}

const IMPORT = "import { reveal, revealWords } from '../runtime/motion.js'";
export const UNGUARDED_MESSAGE = `This animates with no reduced-motion path. Use the motion helpers (${IMPORT}), which hold still for a visitor who asks for reduced motion, or stop the motion under @media (prefers-reduced-motion: reduce) or with prefersReducedMotion from svelte/motion.`;
export const HIDDEN_MESSAGE = `This hides content until a script shows it, so a visitor without JavaScript, or one the script never reaches, sees nothing there. Leave the content visible as written and bring it in with use:reveal (${IMPORT}), which hides nothing it cannot show again.`;

const SKIP = new Set(['type', 'loc', 'metadata', 'parent', 'start', 'end']);

/** Every node under `root`, each with its ancestors (nearest last). */
function walk(root: unknown, visit: (n: Node, ancestors: Node[]) => void, ancestors: Node[] = []) {
  if (!root || typeof root !== 'object') return;
  if (Array.isArray(root)) {
    for (const r of root) walk(r, visit, ancestors);
    return;
  }
  const n = root as Node;
  if (typeof n.type === 'string') visit(n, ancestors);
  const next = typeof n.type === 'string' ? [...ancestors, n] : ancestors;
  for (const k of Object.keys(n)) if (!SKIP.has(k)) walk(n[k], visit, next);
}

const REDUCED = /prefers-reduced-motion/;
/** A media query that holds only for a visitor who has not asked for reduced motion (each of its alternatives does). */
const NO_PREFERENCE = /prefers-reduced-motion\s*:\s*no-preference/;
const onlyNoPreference = (media: string) => media.split(',').every((alt) => NO_PREFERENCE.test(alt));
/** A media query for a visitor who asked for reduced motion (`(prefers-reduced-motion)` alone means the same). */
const REDUCE = /prefers-reduced-motion\s*(?::\s*reduce\s*)?\)/;
/** Selectors whose rule shows or hides on the visitor's own action (a hover preview, an open menu), not a script's. */
const INTERACTION = /:(?:hover|focus|focus-within|focus-visible|active|checked|target|has)\b|\[(?:open|aria-[\w-]+)/;
/** The properties whose transition moves something; a colour fading on hover moves nothing. */
const MOVES = /\b(?:transform|translate|rotate|scale)\b/;

const nameOf = (n: unknown): string | null =>
  n && typeof n === 'object' && (n as Node).type === 'Identifier' ? String((n as Node).name) : null;

/** Whether a directive's options say it takes no time: `{ duration: 0 }`. */
function instant(expression: unknown): boolean {
  const e = expression as Node | null;
  if (!e || e.type !== 'ObjectExpression') return false;
  return (e.properties as Node[]).some(
    (p) => p.type === 'Property' && nameOf(p.key) === 'duration' && (p.value as Node).type === 'Literal' && (p.value as Node).value === 0
  );
}

/** A stylesheet's rules, each with the media queries around it. */
interface CssRule {
  selector: string;
  selectors: string[];
  declarations: Array<{ property: string; value: string; start?: number }>;
  media: string[];
  start?: number;
}

function cssRules(css: Node | null | undefined, source: string): CssRule[] {
  const out: CssRule[] = [];
  const visit = (children: unknown, media: string[]) => {
    for (const c of (children as Node[] | undefined) ?? []) {
      if (c.type === 'Atrule') {
        const block = c.block as Node | null;
        if (block) visit(block.children, String(c.name).toLowerCase() === 'media' ? [...media, String(c.prelude)] : media);
      } else if (c.type === 'Rule') {
        const prelude = c.prelude as Node;
        const selector = source.slice(prelude.start ?? 0, prelude.end ?? 0).trim();
        const block = c.block as Node;
        const decls = ((block.children as Node[]) ?? [])
          .filter((d) => d.type === 'Declaration')
          .map((d) => ({ property: String(d.property).toLowerCase(), value: String(d.value).trim().toLowerCase(), start: d.start }));
        out.push({
          selector,
          selectors: selector.split(',').map((s) => s.replace(/\s+/g, ' ').trim()),
          declarations: decls,
          media,
          start: c.start
        });
        visit(
          (block.children as Node[]).filter((d) => d.type !== 'Declaration'),
          media
        );
      }
    }
  };
  visit(css?.children, []);
  return out;
}

const hides = (d: { property: string; value: string }) =>
  (d.property === 'opacity' && /^0*(?:\.0+)?%?(?:\s*!important)?$/.test(d.value)) ||
  (d.property === 'visibility' && /^hidden\b/.test(d.value));
const shows = (d: { property: string; value: string }) =>
  (d.property === 'opacity' && !hides(d)) || (d.property === 'visibility' && /^visible\b/.test(d.value));

/** The class names and attributes a selector names (`.in`, `[data-shown]`), to tie a shown rule to a script. */
const marks = (selector: string): string[] => [...selector.matchAll(/\.(-?[_a-zA-Z][\w-]*)|\[\s*([\w-]+)/g)].map((m) => m[1] ?? m[2]);
const NOT = /:not\([^)]*\)/g;
/** The element a selector styles, without what it must not be or its states: `.card` of `.list > .card:not(.in)`. */
const subject = (selector: string) =>
  (
    selector
      .replace(NOT, '')
      .split(/[\s>+~]+/)
      .filter(Boolean)
      .at(-1) ?? ''
  ).replace(/::?[\w-]+(?:\([^)]*\))?/g, '');
/** Declarations that stop an animation (turned off, cut short or paused), or a transition (off, or nothing left to move). */
const STOPS_ANIMATION = /^animation(?:-name|-duration|-play-state)?$/;
const STOPS_TRANSITION = /^(?:transition(?:-property|-duration)?|transform|translate|rotate|scale)$/;
/** A value that stops it: none, paused, or no time at all (0s, 0.01ms). */
const STOP_VALUE = /\b(?:none|paused)\b|(?:^|[\s,])0*\.?0+\d*m?s\b|^0$/;
const LATE = ['onMount', '$effect', '$effect.pre', 'IntersectionObserver', 'requestAnimationFrame', 'setTimeout'];
const calleeName = (callee: Node) =>
  nameOf(callee) ?? (callee.type === 'MemberExpression' ? `${nameOf(callee.object)}.${nameOf(callee.property)}` : '');

export function motionWarnings(ast: Node, source: string): MotionWarning[] {
  const scripts = [ast.instance, ast.module].filter(Boolean) as Node[];
  const out: MotionWarning[] = [];

  // What the script imports from svelte/motion, by local name.
  const motionImports = new Map<string, string>();
  for (const s of scripts)
    walk(s, (n) => {
      if (n.type !== 'ImportDeclaration' || (n.source as Node).value !== 'svelte/motion') return;
      for (const sp of n.specifiers as Node[])
        if (sp.type === 'ImportSpecifier')
          motionImports.set(String((sp.local as Node).name), String(nameOf(sp.imported) ?? (sp.imported as Node).value));
    });

  // A reduced-motion path in the script: svelte/motion's prefersReducedMotion read, or a reduced-motion media query asked.
  let scriptGuard = false;
  // The markup switches a class, a style or a block on prefersReducedMotion (or a variable made from it): its
  // stylesheet's motion can follow it.
  let markupGuard = false;
  const reducedVars = new Set<string>();
  // Functions a mount, an effect or an observer is handed by name: `onMount(show)`.
  const lateNames = new Set<string>();
  for (const s of scripts)
    walk(s, (n) => {
      if ((n.type === 'CallExpression' || n.type === 'NewExpression') && LATE.includes(calleeName(n.callee as Node)))
        for (const a of n.arguments as Node[]) if (nameOf(a)) lateNames.add(nameOf(a)!);
    });
  const observers: Node[] = [];
  // The $state(false) flags a mount, an effect or an observer's callback sets: shown only once a script has run.
  const flags = new Set<string>();
  const declared = new Set<string>();
  const scriptMotion: Node[] = [];
  /** Whether `ancestors` hold a function a mount, an effect or an observer calls, handed to it there or by name. */
  const lateScript = (ancestors: Node[]) =>
    ancestors.some((a, i) => {
      if (a.type === 'FunctionDeclaration') return lateNames.has(nameOf(a.id) ?? '');
      if (a.type !== 'ArrowFunctionExpression' && a.type !== 'FunctionExpression') return false;
      const call = ancestors[i - 1];
      if (call?.type === 'VariableDeclarator') return lateNames.has(nameOf(call.id) ?? '');
      if (!call || (call.type !== 'CallExpression' && call.type !== 'NewExpression') || !(call.arguments as Node[]).includes(a))
        return false;
      return LATE.includes(calleeName(call.callee as Node));
    });
  const readsReduced = (n: Node, ancestors: Node[]) =>
    n.type === 'Identifier' && motionImports.get(String(n.name)) === 'prefersReducedMotion' && ancestors.at(-1)?.type !== 'ImportSpecifier';
  for (const s of scripts)
    walk(s, (n, ancestors) => {
      if (!readsReduced(n, ancestors) && !(n.type === 'Literal' && REDUCED.test(String(n.value)))) return;
      const made = ancestors.findLast((a) => a.type === 'VariableDeclarator' || a.type === 'AssignmentExpression');
      if (made && nameOf(made.id ?? made.left)) reducedVars.add(nameOf(made.id ?? made.left)!);
    });
  /** Whether a read in the markup decides a class, a style or a block. */
  const switches = (n: Node, ancestors: Node[]) =>
    ancestors.some(
      (a, i) =>
        a.type === 'ClassDirective' ||
        a.type === 'StyleDirective' ||
        (a.type === 'Attribute' && ['class', 'style'].includes(String(a.name))) ||
        ((a.type === 'IfBlock' || a.type === 'KeyBlock') && (ancestors[i + 1] ?? n) === (a.test ?? a.expression))
    );
  walk(ast.fragment, (n, ancestors) => {
    const read = readsReduced(n, ancestors) || (n.type === 'Identifier' && reducedVars.has(String(n.name)));
    if (read) scriptGuard = true;
    if ((read && switches(n, ancestors)) || (n.type === 'ClassDirective' && n.expression === null && reducedVars.has(String(n.name))))
      markupGuard = true;
  });
  for (const s of scripts)
    walk(s, (n, ancestors) => {
      if (readsReduced(n, ancestors)) scriptGuard = true;
      if (n.type === 'Literal' && typeof n.value === 'string' && REDUCED.test(n.value)) scriptGuard = true;
      if (n.type === 'TemplateElement' && REDUCED.test(String((n.value as { raw?: string })?.raw ?? ''))) scriptGuard = true;
      if (n.type === 'NewExpression' && nameOf(n.callee) === 'IntersectionObserver') observers.push(n);
      if (n.type === 'VariableDeclarator' && nameOf(n.id) && (n.init as Node | null)?.type === 'CallExpression') {
        const init = n.init as Node;
        const arg = (init.arguments as Node[])[0];
        if (nameOf(init.callee) === '$state' && (!arg || (arg.type === 'Literal' && (arg.value === false || arg.value === null))))
          declared.add(nameOf(n.id)!);
      }
      // Set to show (true, or what an observer reports), never to hide again.
      const set = n.right as Node | undefined;
      const hiding = set?.type === 'Literal' && (set.value === false || set.value === null || set.value === 0);
      if (n.type === 'AssignmentExpression' && nameOf(n.left) && !hiding && lateScript(ancestors)) flags.add(nameOf(n.left)!);
      // Motion the script starts: an element's own animation, or a tween or spring.
      if ((n.type === 'CallExpression' || n.type === 'NewExpression') && (n.arguments as Node[]).length) {
        const callee = n.callee as Node;
        if (n.type === 'CallExpression' && callee.type === 'MemberExpression' && nameOf(callee.property) === 'animate' && !callee.computed)
          scriptMotion.push(n);
        const local = nameOf(callee) ?? (callee.type === 'MemberExpression' ? nameOf(callee.object) : null);
        const imported = local ? motionImports.get(local) : undefined;
        if (imported && ['Tween', 'Spring', 'tweened', 'spring'].includes(imported)) scriptMotion.push(n);
      }
    });
  for (const f of [...flags]) if (!declared.has(f)) flags.delete(f);

  // Svelte's own transitions and animations, and the mount-gated blocks they bring in.
  const directives: Node[] = [];
  let mountGated: Node | null = null;
  const classDirectives: Array<{ name: string; flag: string | null; node: Node }> = [];
  walk(ast.fragment, (n, ancestors) => {
    if ((n.type === 'TransitionDirective' || n.type === 'AnimateDirective') && !instant(n.expression)) {
      directives.push(n);
      // Brought in by a block that shows only once a script has run: nothing shows before it, or without one.
      const intro = n.type === 'TransitionDirective' && n.intro !== false;
      if (intro && !mountGated)
        mountGated =
          ancestors.find((a, i) => {
            if (a.type !== 'IfBlock') return false;
            const test = a.test as Node;
            const flag = nameOf(test) ?? (test.type === 'LogicalExpression' && test.operator === '&&' ? nameOf(test.left) : null);
            // Inside its consequent, not its {:else}.
            return !!flag && flags.has(flag) && ancestors[i + 1] === a.consequent;
          }) ?? null;
    }
    if (n.type === 'ClassDirective') {
      const flag = nameOf(n.expression) ?? (n.expression === null ? String(n.name) : null);
      classDirectives.push({ name: String(n.name), flag: flag && flags.has(flag) ? flag : null, node: n });
    }
  });

  // The stylesheet's motion, and its reduced-motion paths.
  const rules = cssRules(ast.css as Node | null, source);
  // A rule for reduced motion stops the kind of motion it names (or everything, with `*`); one that only recolours it,
  // or undoes a transform an animation does not use, stops nothing. Motion declared for reduced motion has no path.
  const reduceRules = rules.filter((r) => r.media.some((m) => REDUCE.test(m) && !/\bprint\b/.test(m)));
  const covered = (r: CssRule, property: string) => {
    const stop = /^animation/.test(property) ? STOPS_ANIMATION : STOPS_TRANSITION;
    return (
      r.media.some(onlyNoPreference) ||
      reduceRules.some(
        (g) =>
          g !== r &&
          g.declarations.some((d) => stop.test(d.property) && d.value.split(',').every((v) => STOP_VALUE.test(v.trim()))) &&
          g.selectors.some((s) => s.includes('*') || r.selectors.includes(s))
      )
    );
  };
  // `transition: all` moves something only where a rule moves it.
  const moved = rules.some((r) => r.declarations.some((d) => ['transform', 'translate', 'rotate', 'scale'].includes(d.property)));
  const transitions = (v: string) => MOVES.test(v) || (moved && /\ball\b/.test(v));
  const cssMotion = rules.flatMap((r) =>
    r.declarations
      .filter(
        (d) =>
          ((d.property === 'animation' || d.property === 'animation-name') && !/^none\b/.test(d.value)) ||
          ((d.property === 'transition' || d.property === 'transition-property') && transitions(d.value))
      )
      .map((d) => ({ rule: r, decl: d }))
  );
  // The script's own guard covers the script's motion; the stylesheet's needs its own, or markup that follows the guard.
  const unguardedCss = markupGuard ? undefined : cssMotion.find((m) => !covered(m.rule, m.decl.property));
  const unguardedScript = scriptGuard ? undefined : [...directives, ...scriptMotion].sort((a, b) => (a.start ?? 0) - (b.start ?? 0))[0];
  const first = [unguardedScript?.start, unguardedCss?.decl.start]
    .filter((s): s is number => typeof s === 'number')
    .sort((a, b) => a - b)[0];
  if (unguardedScript || unguardedCss) out.push({ code: 'MOTION_UNGUARDED', message: UNGUARDED_MESSAGE, start: first });

  // Hidden until a script runs: a mount-gated block with an entrance, or a hidden rule a script's class undoes.
  let hidden: number | undefined = mountGated ? (mountGated as Node).start : undefined;
  if (hidden === undefined) {
    // Hidden for a visitor who welcomes motion counts too: without JavaScript, they see nothing there either.
    const hiddenRules = rules.filter((r) => !INTERACTION.test(r.selector) && r.declarations.some(hides));
    const shownRules = rules.filter((r) => !INTERACTION.test(r.selector) && r.declarations.some(shows));
    // The classes a script adds once it runs: those a mount's flag sets, and any class or attribute when an observer runs.
    const toggled = new Set(classDirectives.filter((c) => c.flag).map((c) => c.name));
    if (observers.length) {
      for (const c of classDirectives) toggled.add(c.name);
      for (const s of scripts)
        walk(s, (n) => {
          if (n.type !== 'CallExpression') return;
          const callee = n.callee as Node;
          const method = callee.type === 'MemberExpression' ? nameOf(callee.property) : null;
          if (!method || !['add', 'toggle', 'replace', 'setAttribute'].includes(method)) return;
          for (const a of n.arguments as Node[]) if (a.type === 'Literal' && typeof a.value === 'string') toggled.add(a.value);
        });
    }
    // The element a rule styles, by its tag and its classes; a bare state class (`.in`) may be put on any.
    const parts = (sel: string) => ({ tag: /^[a-z][\w-]*/i.exec(subject(sel))?.[0].toLowerCase() ?? '', marks: marks(subject(sel)) });
    const same = (hide: CssRule, show: CssRule) =>
      hide.selectors.some((h) => {
        const a = parts(h);
        return show.selectors.some((sel) => {
          const b = parts(sel);
          return (
            (!!a.tag && a.tag === b.tag) ||
            a.marks.some((m) => b.marks.includes(m)) ||
            (!b.tag && b.marks.length > 0 && b.marks.every((m) => toggled.has(m)))
          );
        });
      });
    // Shown again by a rule for the same element that a script's class holds, or hidden only while it lacks one.
    const undone = (r: CssRule) =>
      shownRules.some((s) => s !== r && same(r, s) && marks(s.selector).some((m) => toggled.has(m))) ||
      r.selectors.some((sel) => (sel.match(NOT) ?? []).some((n) => marks(n).some((m) => toggled.has(m))));
    // Hidden only once a script has added its class (`.js .card`): without JavaScript it shows.
    const afterScript = (r: CssRule) => r.selectors.every((sel) => marks(sel.replace(NOT, '')).some((m) => toggled.has(m)));
    const rule = toggled.size ? hiddenRules.find((r) => undone(r) && !afterScript(r)) : undefined;
    if (rule) hidden = rule.declarations.find(hides)?.start ?? rule.start;
  }
  if (hidden !== undefined) out.push({ code: 'MOTION_HIDDEN', message: HIDDEN_MESSAGE, start: hidden });
  return out;
}
