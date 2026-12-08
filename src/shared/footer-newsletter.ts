/**
 * The shared footer's newsletter sign-up (#4131): a Signup form held in the footer's own Newsletter sign-up slot, so
 * one form, set up once, shows on every page that shows the footer. It is a real Signup placement in the footer's
 * tree, so its form service, Turnstile key, messages and redirect are set, checked and exported as any Signup form's
 * are. The footer's Inspector turns it on and off; these say whether a placement offers that and what it changes.
 */
import type { EditOperation } from '@shared/ops';
import type { ComponentDefinition, InstanceNode, OwnerRef, ProjectState } from '@shared/types';
import { slotChildren } from '@shared/types';
import { newId } from '@shared/ids';

/** The slot a footer declares for it, and the form it takes there. */
export const FOOTER_NEWSLETTER_SLOT = 'newsletter';
export const NEWSLETTER_FORM = 'block.signup';

/** The heading level the sign-up starts at: beside the footer's column headings, which are second-level headings. */
export const FOOTER_NEWSLETTER_HEADING = 'h2';

export interface FooterNewsletter {
  /** The Signup form the slot holds now, or null while the sign-up is off. */
  childId: string | null;
}

const own = <T>(rec: Record<string, T> | undefined, key: string): T | undefined => (rec && Object.hasOwn(rec, key) ? rec[key] : undefined);

/** Whether a component declares the footer's newsletter slot: one that takes the Signup form. */
export function declaresFooterNewsletter(def: Pick<ComponentDefinition, 'slots'> | undefined): boolean {
  const decl = own(def?.slots, FOOTER_NEWSLETTER_SLOT);
  return !!decl && Array.isArray(decl.componentIds) && decl.componentIds.includes(NEWSLETTER_FORM) && decl.max !== 0;
}

/**
 * The newsletter sign-up of a placement in the shared footer whose component declares the slot, or null for any other
 * placement (a page's, the header's, or a footer that declares no such slot).
 */
export function footerNewsletter(state: ProjectState, owner: OwnerRef, node: InstanceNode): FooterNewsletter | null {
  if (owner.kind !== 'shell' || owner.id !== 'footer') return null;
  const tree = state.site.shell.footer;
  if (!own(tree.nodes, node.id)) return null;
  if (!declaresFooterNewsletter(own(state.components, node.definitionId))) return null;
  const held = slotChildren(node, FOOTER_NEWSLETTER_SLOT).filter((id) => !!own(tree.nodes, id));
  return { childId: held[0] ?? null };
}

/**
 * The change that turns the sign-up on (a new Signup form in the slot, its heading level beside the footer's own
 * headings) or off (what the slot holds, removed). Nothing when it is already so.
 */
export function footerNewsletterOps(state: ProjectState, owner: OwnerRef, node: InstanceNode, on: boolean): EditOperation[] {
  const now = footerNewsletter(state, owner, node);
  if (!now) return [];
  if (!on) {
    const tree = state.site.shell.footer;
    return slotChildren(node, FOOTER_NEWSLETTER_SLOT)
      .filter((id) => !!own(tree.nodes, id))
      .map((nodeId) => ({ type: 'node.remove', owner, nodeId }));
  }
  if (now.childId) return [];
  const id = newId('n');
  return [
    { type: 'node.insert', newNodeId: id, owner, parentId: node.id, slot: FOOTER_NEWSLETTER_SLOT, componentId: NEWSLETTER_FORM },
    { type: 'instance.setProp', owner, nodeId: id, prop: 'headingLevel', value: FOOTER_NEWSLETTER_HEADING }
  ];
}
