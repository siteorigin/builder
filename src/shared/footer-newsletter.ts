/**
 * The shared footer's newsletter sign-up (#4131): a Signup form held in the footer's own Newsletter sign-up slot, so
 * one form, set up once, shows on every page that shows the footer. It is a real Signup placement in the footer's
 * tree, so its form service, Turnstile key, messages and redirect are set, checked and exported as any Signup form's
 * are. The footer's Inspector turns it on and off; these say whether a placement offers that and what it changes.
 */
import type { EditOperation } from '@shared/ops';
import type { ComponentDefinition, GraphNode, InstanceNode, OwnerRef, ProjectState } from '@shared/types';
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

/**
 * Whether a component declares the footer's newsletter slot as Foundation's footer does: one Signup form and nothing
 * else. A slot made to take more (a footer made unique and changed) is filled under Slots like any other, so a switch
 * that turns the sign-up off never removes something else held there.
 */
export function declaresFooterNewsletter(def: Pick<ComponentDefinition, 'slots'> | undefined): boolean {
  const decl = own(def?.slots, FOOTER_NEWSLETTER_SLOT);
  return (
    !!decl &&
    decl.max === 1 &&
    Array.isArray(decl.componentIds) &&
    decl.componentIds.length === 1 &&
    decl.componentIds[0] === NEWSLETTER_FORM &&
    !decl.categories?.length &&
    !decl.primitives?.length
  );
}

/** Whether a node is a placement of the Signup form, or of a copy of it made unique. */
const isSignup = (state: ProjectState, node: GraphNode | undefined): boolean => {
  if (node?.kind !== 'instance') return false;
  const def = own(state.components, node.definitionId);
  return def?.componentId === NEWSLETTER_FORM || def?.provenance?.componentId === NEWSLETTER_FORM;
};

/**
 * The newsletter sign-up of a placement in the shared footer whose component declares the slot, or null for any other
 * placement (a page's, the header's, a footer that declares no such slot), and for a slot holding anything but one
 * Signup form (written by hand), which is left to Slots.
 */
export function footerNewsletter(state: ProjectState, owner: OwnerRef, node: InstanceNode): FooterNewsletter | null {
  if (owner.kind !== 'shell' || owner.id !== 'footer') return null;
  const tree = state.site.shell.footer;
  if (!own(tree.nodes, node.id)) return null;
  if (!declaresFooterNewsletter(own(state.components, node.definitionId))) return null;
  const held = slotChildren(node, FOOTER_NEWSLETTER_SLOT);
  if (held.length > 1 || (held.length === 1 && !isSignup(state, own(tree.nodes, held[0])))) return null;
  return { childId: held[0] ?? null };
}

/**
 * The change that turns the sign-up on (a new Signup form in the slot, its heading level beside the footer's own
 * headings) or off (what the slot holds, removed). Nothing when it is already so.
 */
export function footerNewsletterOps(state: ProjectState, owner: OwnerRef, node: InstanceNode, on: boolean): EditOperation[] {
  const now = footerNewsletter(state, owner, node);
  if (!now) return [];
  if (!on) return now.childId ? [{ type: 'node.remove', owner, nodeId: now.childId }] : [];
  if (now.childId) return [];
  const id = newId('n');
  return [
    { type: 'node.insert', newNodeId: id, owner, parentId: node.id, slot: FOOTER_NEWSLETTER_SLOT, componentId: NEWSLETTER_FORM },
    { type: 'instance.setProp', owner, nodeId: id, prop: 'headingLevel', value: FOOTER_NEWSLETTER_HEADING }
  ];
}
