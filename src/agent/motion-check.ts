/**
 * The preview check of the motion in the code a run wrote (#3512): which changed code components it looks at, where
 * on the site it finds each, and what the result card and the model are told of what it found. The check itself loads
 * a page with motion welcome and with reduced motion (main/motion-check); screenshots show motion at rest, so neither
 * it nor anything else here checks the motion's timing, and the card says so.
 */
import type { ChatCheck } from '@shared/api';
import type { EditOperation } from '@shared/ops';
import type { ComponentDefinition, ProjectState } from '@shared/types';
import type { MotionCheckResult, MotionTarget } from '@shared/motion-check';
import { pagesShowing, type ShellPart } from '@shared/page-shell';
import { codeImports } from '@engine/code-imports';
import { importsMotion } from '@generator/motion';

/** The most code components one run's check loads pages for; the card names those it left. */
export const MAX_MOTION_CHECKS = 2;

/**
 * Whether code may move or hide something: the motion helpers (however it names them), a Svelte transition or
 * animation, an element's own animation, a tween, an observer, an entrance's attribute, a style directive on opacity or
 * a transform, or, in its stylesheet or style attributes, an animation, a transition or content made transparent or
 * invisible. Code with none of these shows as it renders, and is not loaded for the check.
 */
const SCRIPT_MOVES =
  /\s(?:transition|in|out|animate):[\w$]|svelte\/(?:transition|animate|motion)|\.animate\(|IntersectionObserver|\bdata-appear\b|\bstyle:(?:opacity|transform|translate|scale|rotate|visibility)\b|\sstyle=\{/;
const CSS_MOVES =
  /@keyframes|\banimation(?:-name)?\s*:|\btransition(?:-property)?\s*:|\bopacity\s*:\s*0(?![.\d]*[1-9])|visibility\s*:\s*hidden/;
/** A stylesheet's text, and every style attribute's. */
const styles = (source: string) =>
  [...source.matchAll(/<style[^>]*>([\s\S]*?)<\/style>|\sstyle\s*=\s*(?:"([^"]*)"|'([^']*)'|\{([^}]*)\})/g)]
    .map((m) => m[1] ?? m[2] ?? m[3] ?? m[4] ?? '')
    .join('\n');

export const animates = (def: ComponentDefinition): boolean =>
  def.kind === 'code' && !!def.source && (importsMotion(def) || SCRIPT_MOVES.test(def.source) || CSS_MOVES.test(styles(def.source)));

/** The code components a run's operations wrote or changed the source of, in the order it first did, that still move something. */
export function changedMotionCode(ops: readonly EditOperation[], results: readonly unknown[], state: ProjectState): string[] {
  const ids: string[] = [];
  ops.forEach((op, i) => {
    const made = (results[i] as { definitionId?: unknown } | undefined)?.definitionId;
    const id =
      op.type === 'component.updateSource'
        ? op.definitionId
        : op.type === 'component.createCode' || op.type === 'component.convertToCode'
          ? typeof made === 'string'
            ? made
            : undefined
          : undefined;
    if (id && !ids.includes(id)) ids.push(id);
  });
  return ids.filter((id) => Object.hasOwn(state.components, id) && animates(state.components[id]));
}

/**
 * A page that shows the component, with where on it to look: each placement of it, as the preview marks it, on the page
 * or in a design placed there (`page:<id>|<placement>`, however deep), or the placement of code that imports it, and the
 * shared header's or footer's on a page in the language that shows them. Pages in `prefer` (those the run changed) come
 * first, then the site's order. Null when no page shows it (on none yet, or only in a collection's layout).
 */
export function motionPlacement(
  state: ProjectState,
  definitionId: string,
  prefer: readonly string[] = []
): { pageId: string; targets: MotionTarget[] } | null {
  type Nodes = Record<string, { kind: string; definitionId?: string }>;
  // The components that show it, however deep: designs that place one (each placement marked inside them) and code that
  // imports one (drawing it inside its own markup, where its own placement is where to look).
  const holds = new Set([definitionId]);
  for (let grew = true; grew;) {
    grew = false;
    for (const d of Object.values(state.components)) {
      if (holds.has(d.id)) continue;
      const places =
        d.kind === 'managed' &&
        !!d.tree &&
        Object.values(d.tree.nodes as Nodes).some((n) => n.kind === 'instance' && !!n.definitionId && holds.has(n.definitionId));
      if (places || [...holds].some((id) => codeImports(state, d, id))) {
        holds.add(d.id);
        grew = true;
      }
    }
  }
  /** Its placements in a tree marked `ctx`, and inside each design placed there that shows it, each read once per path. */
  const find = (nodes: Nodes, ctx: string, path: ReadonlySet<string>): MotionTarget[] =>
    Object.entries(nodes).flatMap(([node, n]) => {
      if (n.kind !== 'instance' || !n.definitionId || !holds.has(n.definitionId)) return [];
      const d = Object.hasOwn(state.components, n.definitionId) ? state.components[n.definitionId] : undefined;
      if (n.definitionId === definitionId || d?.kind !== 'managed') return [{ ctx, node }];
      if (!d.tree || path.has(d.id)) return [];
      return find(d.tree.nodes as Nodes, `${ctx}|${node}`, new Set([...path, d.id]));
    });
  /** The shell's own node a nested target sits under: `shell:header|<node>|…`. */
  const topOf = (part: ShellPart, ctx: string) => ctx.slice(`shell:${part}|`.length).split('|')[0];
  /** Its placements in the shared part, each with the pages that show it (those in the language whose version holds it). */
  const shell = (part: ShellPart) =>
    find(state.site.shell[part].nodes as Nodes, `shell:${part}`, new Set()).map((t) => ({
      t,
      pages: new Set(pagesShowing(state, part, t.ctx === `shell:${part}` ? t.node : topOf(part, t.ctx)).map((p) => p.id))
    }));
  const parts = [...shell('header'), ...shell('footer')];
  for (const id of [...prefer, ...state.site.pageOrder]) {
    const page = Object.hasOwn(state.pages, id) ? state.pages[id] : undefined;
    if (!page) continue;
    const targets = [...find(page.nodes as Nodes, `page:${id}`, new Set()), ...parts.filter((p) => p.pages.has(id)).map((p) => p.t)];
    if (targets.length) return { pageId: id, targets };
  }
  return null;
}

/** Names, quoted and joined: “Welcome”, “Book a stay” and a picture. */
const listed = (labels: string[]) => (labels.length < 2 ? labels.join('') : `${labels.slice(0, -1).join(', ')} and ${labels.at(-1)}`);

export const TIMING_NOT_CHECKED = 'The timing of its motion was not checked.';

/**
 * What the card says of one component's check, and what the model is asked to fix: content hidden once the motion
 * settles, or with reduced motion.
 */
export function motionFindings(name: string, pageTitle: string | null, result: MotionCheckResult): { row: ChatCheck; problems: string[] } {
  // On a page, or alone in its isolated preview with its starting content.
  const where = pageTitle === null ? 'in its preview, with its starting content,' : `on ${pageTitle}`;
  const At = pageTitle === null ? 'In its preview' : `On ${pageTitle}`;
  if (result.status === 'unchecked')
    return { row: { status: 'unverified', text: `The motion of “${name}” was not checked: ${result.why}` }, problems: [] };
  if (result.status === 'shown')
    return {
      row: {
        status: 'pass',
        text: `“${name}” shows its content ${where} once its motion settles, and with reduced motion. ${TIMING_NOT_CHECKED}`
      },
      problems: []
    };
  const problems = [
    ...(result.moving.length ? [`${At}, “${name}” still hides ${listed(result.moving)} once its motion has settled.`] : []),
    ...(result.reduced.length ? [`${At}, “${name}” hides ${listed(result.reduced)} from a visitor who asks for reduced motion.`] : [])
  ];
  return { row: { status: 'issue', text: `${problems.join(' ')} ${TIMING_NOT_CHECKED}` }, problems };
}
