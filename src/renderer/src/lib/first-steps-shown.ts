import type { ProjectState } from '@shared/types';
import type { EditOperation } from '@shared/ops';
import { FIRST_STEPS, headingTarget, type FirstStepId } from '@shared/first-steps';
import { lockedAt } from '@engine/locks';
import { contentModeChecker } from '@pipeline/content-mode';

/**
 * The steps Get started shows. Content mode protects the site's design (#4957), so there it leaves out what the author
 * cannot do: choosing the brand color, adding a page, and the heading step when the home page has no heading whose
 * words can be rewritten, since no section can be added.
 */
export function shownFirstSteps(state: ProjectState, contentMode: boolean): FirstStepId[] {
  if (!contentMode) return FIRST_STEPS;
  return FIRST_STEPS.filter((id) => id !== 'style' && id !== 'page' && (id !== 'heading' || rewritable(state)));
}

/**
 * Whether new words for the heading step's target would be saved in Content mode: it is under no lock, which Content
 * mode cannot take off, it is a field for words, and Content mode takes the edit (not a value filled from elsewhere, nor
 * part of the design).
 */
function rewritable(state: ProjectState): boolean {
  const target = headingTarget(state);
  if (!target) return false;
  const { pageId, nodeId, prop } = target;
  const page = state.pages[pageId];
  if (lockedAt(page, nodeId)) return false;
  const owner = { kind: 'page', id: pageId } as const;
  const value = 'Words';
  const node = page.nodes[nodeId];
  // Content mode also takes a picture or a link, which a component may name `heading`: neither is words to write.
  if (node.kind === 'instance') {
    const type = state.components[node.definitionId]?.properties[prop]?.type;
    if (type !== 'string' && type !== 'richtext') return false;
  }
  const edit: EditOperation =
    node.kind === 'instance'
      ? { type: 'instance.setProp', owner, nodeId, prop, value }
      : { type: 'node.setContent', owner, nodeId, field: 'text', value };
  return !contentModeChecker(state)(edit);
}
