import type { ProjectState } from '@shared/types';
import type { EditOperation } from '@shared/ops';
import { FIRST_STEPS, headingTarget, type FirstStepId } from '@shared/first-steps';
import { isReadOnlyCollection } from '@shared/content';
import { lockedAt } from '@engine/locks';
import { contentModeChecker } from '@pipeline/content-mode';

/**
 * The steps Get started shows. A website that shows a contact or signup form (`forms`, #5878) has making it work in
 * place of adding a page, which a site that came with its pages doesn't need: `offer` while the owner keeps the route,
 * `dismissed` once they put it away, which leaves neither. A site whose owner skipped adding a page (`skipPage`, #6819),
 * a one-page site most often, leaves that step out: not done, just not asked for, so the list can finish without it.
 * A website whose starter came with sample contact details (`contact`, #6855) has its own to add in place of a page too,
 * beside its form's step: `offer` while the owner keeps the step, `dismissed` once they skipped it, which leaves neither.
 * Content mode protects the site's design (#4957), so there it leaves out what the author cannot do: choosing the brand
 * color, the publisher's contact details, adding a page, where a form sends (part of the site's setup), and the heading
 * step when the home page has no heading whose words can be rewritten, since no section can be added.
 */
export function shownFirstSteps(
  state: ProjectState,
  contentMode: boolean,
  forms: 'offer' | 'dismissed' | null = null,
  skipPage = false,
  contact: 'offer' | 'dismissed' | null = null
): FirstStepId[] {
  if (contentMode) return FIRST_STEPS.filter((id) => id === 'preview' || id === 'publish' || (id === 'heading' && rewritable(state)));
  return FIRST_STEPS.filter((id) => {
    if (id === 'contact') return contact === 'offer';
    if (id === 'visitors') return forms === 'offer';
    return id !== 'page' || (!forms && !contact && !skipPage);
  });
}

/**
 * Whether new words for the heading step's target would be saved in Content mode: it is under no lock, which Content
 * mode cannot take off, it is a field for words, and Content mode takes the edit (not a value filled from elsewhere, nor
 * part of the design).
 */
function rewritable(state: ProjectState): boolean {
  const target = headingTarget(state);
  if (!target) return false;
  const { pageId, nodeId, prop, entry } = target;
  // A post's title is the post's own, whatever is locked on the page that lists it, unless a sync writes it.
  if (entry)
    return (
      !isReadOnlyCollection(state.collections[entry.collectionId]) &&
      !contentModeChecker(state)({ type: 'entry.update', ...entry, title: 'Words' })
    );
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
