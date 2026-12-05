/**
 * The preview check of the motion in the code a run wrote (#3512): which changed code components it looks at, where
 * on the site it finds each, and what the result card and the model are told of what it found. The check itself loads
 * a page with motion welcome and with reduced motion (main/motion-check); screenshots show motion at rest, so neither
 * it nor anything else here checks the motion's timing, and the card says so.
 */
import type { ChatCheck } from '@shared/api';
import type { EditOperation } from '@shared/ops';
import type { ProjectState } from '@shared/types';
import type { MotionCheckResult, MotionTarget } from '@shared/motion-check';
import { showsPart } from '@shared/page-shell';
import { codeImports } from '@engine/code-imports';

/** The most code components one run's check loads pages for; the card names those it left. */
export const MAX_MOTION_CHECKS = 2;

/**
 * Whether code may move or hide something: the motion helpers, a Svelte transition or animation, a CSS animation or
 * transition, an element's own animation, an observer, or content made transparent. Code with none of these shows as
 * it renders, and is not loaded for the check.
 */
const MOVES = /use:(?:reveal|revealWords|scrollProgress|marquee)\b|\b(?:transition|in|out|animate):[\w$]|svelte\/(?:transition|animate|motion)|@keyframes|\banimation(?:-name)?\s*:|\btransition(?:-property)?\s*:|\.animate\(|IntersectionObserver|\bopacity\s*:\s*0(?![.\d]*[1-9])|visibility\s*:\s*hidden/;

export const animates = (source: string | undefined): boolean => !!source && MOVES.test(source);

/** The code components a run's operations wrote or changed the source of, in the order it first did, that still move something. */
export function changedMotionCode(ops: readonly EditOperation[], results: readonly unknown[], state: ProjectState): string[] {
  const ids: string[] = [];
  ops.forEach((op, i) => {
    const made = (results[i] as { definitionId?: unknown } | undefined)?.definitionId;
    const id = op.type === 'component.updateSource' ? op.definitionId : op.type === 'component.createCode' || op.type === 'component.convertToCode' ? (typeof made === 'string' ? made : undefined) : undefined;
    if (id && !ids.includes(id)) ids.push(id);
  });
  return ids.filter((id) => Object.hasOwn(state.components, id) && state.components[id].kind === 'code' && animates(state.components[id].source));
}

/**
 * A page that shows the component, with where on it to look: its placements on the page, in a design placed there, or in
 * code that imports it, and the shared header's or footer's when the page shows them. Pages in `prefer` (those the run
 * changed) come first, then the site's order. Null when no page shows it.
 */
export function motionPlacement(state: ProjectState, definitionId: string, prefer: readonly string[] = []): { pageId: string; targets: MotionTarget[] } | null {
  // The components that show it: itself, a design that places one, and code that imports one, however deep.
  const shows = new Set([definitionId]);
  for (let grew = true; grew; ) {
    grew = false;
    for (const d of Object.values(state.components)) {
      if (shows.has(d.id)) continue;
      const places = d.kind === 'managed' && !!d.tree && Object.values(d.tree.nodes).some((n) => n.kind === 'instance' && shows.has(n.definitionId));
      if (places || [...shows].some((id) => codeImports(state, d, id))) {
        shows.add(d.id);
        grew = true;
      }
    }
  }
  const placed = (nodes: Record<string, { kind: string; definitionId?: string }>, ctx: string): MotionTarget[] =>
    Object.entries(nodes).flatMap(([node, n]) => (n.kind === 'instance' && n.definitionId && shows.has(n.definitionId) ? [{ ctx, node }] : []));
  const header = placed(state.site.shell.header.nodes, 'shell:header');
  const footer = placed(state.site.shell.footer.nodes, 'shell:footer');
  for (const id of [...prefer, ...state.site.pageOrder]) {
    const page = Object.hasOwn(state.pages, id) ? state.pages[id] : undefined;
    if (!page) continue;
    const targets = [...placed(page.nodes, `page:${id}`), ...(showsPart(page, 'header') ? header : []), ...(showsPart(page, 'footer') ? footer : [])];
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
export function motionFindings(name: string, pageTitle: string, result: MotionCheckResult): { row: ChatCheck; problems: string[] } {
  if (result.status === 'unchecked') return { row: { status: 'unverified', text: `The motion of “${name}” was not checked: ${result.why}` }, problems: [] };
  if (result.status === 'shown') return { row: { status: 'pass', text: `“${name}” shows its content on ${pageTitle} once its motion settles, and with reduced motion. ${TIMING_NOT_CHECKED}` }, problems: [] };
  const problems = [
    ...(result.moving.length ? [`On ${pageTitle}, “${name}” still hides ${listed(result.moving)} once its motion has settled.`] : []),
    ...(result.reduced.length ? [`On ${pageTitle}, “${name}” hides ${listed(result.reduced)} from a visitor who asks for reduced motion.`] : [])
  ];
  return { row: { status: 'issue', text: problems.join(' ') }, problems };
}
