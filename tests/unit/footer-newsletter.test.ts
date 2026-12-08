/**
 * The shared footer's newsletter sign-up (#4131): one Signup form in Foundation's footer, turned on from the footer's
 * Inspector, set up and checked as any Signup form is, and shown on every page that shows the footer.
 */
import { describe, expect, it } from 'vitest';
import type { InstanceNode, OwnerRef, ProjectState, SlotDef } from '@shared/types';
import type { Diagnostic } from '@shared/api';
import type { EditOperation } from '@shared/ops';
import { slotChildren } from '@shared/types';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { validateState, websiteFormNotes, websiteFormProblems } from '@pipeline/validate';
import { generateProject } from '@generator/index';
import { staticHtmlVerdict } from '@generator/static-pages';
import { shippedOnceSlots } from '@engine/shipped-copy';
import { FORM_SERVICES } from '@shared/form-contract';
import { FOOTER_NEWSLETTER_SLOT, declaresFooterNewsletter, footerNewsletter, footerNewsletterOps } from '@shared/footer-newsletter';

const FOOTER: OwnerRef = { kind: 'shell', id: 'footer' };
const fresh = () => createStarterState('business', 'Test Studio', false);
const apply = (s: ProjectState, ops: EditOperation[]) => {
  const r = applyOperations(s, ops);
  return r.state;
};
const footerNode = (s: ProjectState) => s.site.shell.footer.nodes[s.site.shell.footer.rootIds[0]] as InstanceNode;
const on = (s: ProjectState) => apply(s, footerNewsletterOps(s, FOOTER, footerNode(s), true));
const signupOf = (s: ProjectState) => {
  const id = footerNewsletter(s, FOOTER, footerNode(s))?.childId;
  return id ? (s.site.shell.footer.nodes[id] as InstanceNode) : null;
};
const layout = (s: ProjectState, instrument = false) => String(generateProject(s, { instrument }).get('src/routes/+layout.svelte'));
const at = (d: Pick<Diagnostic, 'owner' | 'nodeId'>) => `${d.owner?.kind}:${d.owner?.id}:${d.nodeId}`;
/** The state with the footer's newsletter slot declared as `decl` (undefined: not at all). */
function withSlot(s: ProjectState, decl: SlotDef | undefined): ProjectState {
  const def = s.components[footerNode(s).definitionId];
  const slots = { ...def.slots };
  if (decl) slots[FOOTER_NEWSLETTER_SLOT] = decl;
  else delete slots[FOOTER_NEWSLETTER_SLOT];
  return { ...s, components: { ...s.components, [def.id]: { ...def, slots } } };
}

describe('the shared footer’s newsletter sign-up (#4131)', () => {
  it('is offered on Foundation’s footer, off to start with, and nowhere else', () => {
    const s = fresh();
    const node = footerNode(s);
    expect(declaresFooterNewsletter(s.components[node.definitionId])).toBe(true);
    expect(footerNewsletter(s, FOOTER, node)).toEqual({ childId: null });
    // The same placement read as a page's, or the header, offers nothing.
    expect(footerNewsletter(s, { kind: 'page', id: s.site.homePageId }, node)).toBeNull();
    const header = s.site.shell.header.nodes[s.site.shell.header.rootIds[0]] as InstanceNode;
    expect(footerNewsletter(s, { kind: 'shell', id: 'header' }, header)).toBeNull();
    expect(footerNewsletterOps(s, { kind: 'shell', id: 'header' }, header, true)).toEqual([]);
    // A footer that declares no such slot offers none.
    const none = withSlot(s, undefined);
    expect(footerNewsletter(none, FOOTER, footerNode(none))).toBeNull();
  });

  it('is left to Slots where the slot takes more than one Signup form, so turning it off never removes anything else', () => {
    const decl = (more: Partial<SlotDef>): SlotDef => ({ label: 'Newsletter sign-up', componentIds: ['block.signup'], max: 1, ...more });
    for (const more of [
      { max: 2 },
      { componentIds: ['block.signup', 'contact.form'] },
      { primitives: ['text' as const] },
      { categories: ['conversion' as const] }
    ]) {
      const s = withSlot(fresh(), decl(more));
      expect(declaresFooterNewsletter(s.components[footerNode(s).definitionId]), JSON.stringify(more)).toBe(false);
      expect(footerNewsletter(s, FOOTER, footerNode(s))).toBeNull();
    }
    // Anything but a Signup form held there by hand: not the sign-up, and not the switch's to remove.
    const s = on(fresh());
    const signupId = signupOf(s)!.id;
    const swapped = structuredClone(s);
    const form = swapped.site.shell.footer.nodes[signupId] as InstanceNode;
    const contact = Object.values(swapped.components).find((d) => d.componentId === 'contact.form');
    if (contact) form.definitionId = contact.id;
    else swapped.site.shell.footer.nodes[signupId] = { id: signupId, kind: 'element', tag: 'p', children: [] } as never;
    expect(footerNewsletter(swapped, FOOTER, footerNode(swapped))).toBeNull();
    expect(footerNewsletterOps(swapped, FOOTER, footerNode(swapped), false)).toEqual([]);
  });

  it('turns on as one Signup form in the slot, its heading beside the footer’s own, and off again', () => {
    const s = on(fresh());
    const signup = signupOf(s)!;
    expect(signup).not.toBeNull();
    expect(s.components[signup.definitionId].componentId).toBe('block.signup');
    expect(slotChildren(footerNode(s), FOOTER_NEWSLETTER_SLOT)).toEqual([signup.id]);
    // A second-level heading, as the footer's column headings are.
    expect(signup.props.headingLevel).toBe('h2');
    // Already on: nothing more to do.
    expect(footerNewsletterOps(s, FOOTER, footerNode(s), true)).toEqual([]);
    expect(footerNewsletterOps(s, FOOTER, footerNode(s), false)).toEqual([{ type: 'node.remove', owner: FOOTER, nodeId: signup.id }]);
    const off = apply(s, footerNewsletterOps(s, FOOTER, footerNode(s), false));
    expect(footerNewsletter(off, FOOTER, footerNode(off))).toEqual({ childId: null });
    expect(off.site.shell.footer.nodes[signup.id]).toBeUndefined();
    expect(footerNewsletterOps(off, FOOTER, footerNode(off), false)).toEqual([]);
  });

  it('holds one Signup form and nothing else', () => {
    const s = on(fresh());
    const insert = (state: ProjectState, componentId: string) => () =>
      applyOperations(state, [
        { type: 'node.insert', owner: FOOTER, parentId: footerNode(state).id, slot: FOOTER_NEWSLETTER_SLOT, componentId }
      ]);
    expect(insert(s, 'block.signup')).toThrow(/holds at most one/);
    expect(insert(fresh(), 'contact.form')).toThrow();
    expect(insert(fresh(), 'block.signup')).not.toThrow();
  });

  it('is reported unconnected by Project health and the publish checks, leading to the form in the footer', () => {
    const s = on(fresh());
    const signup = signupOf(s)!;
    const health = validateState(s).filter((d) => d.code === 'FORM_UNCONNECTED');
    expect(health.map(at)).toEqual([`shell:footer:${signup.id}`]);
    expect(health[0].message).toBe(
      `Footer: the signup form is not connected to a form service, so visitors cannot send it. ${FORM_SERVICES.endpoint.missing}`
    );
    expect(websiteFormProblems(s)).toEqual(health);
    // Counted once, however many pages show the footer.
    expect(websiteFormNotes(s)).toEqual([
      { message: health[0].message, destination: { kind: 'form', owner: FOOTER, nodeId: signup.id, setting: 'connection' } }
    ]);
    const connected = apply(s, [
      { type: 'instance.setProp', owner: FOOTER, nodeId: signup.id, prop: 'endpoint', value: 'https://formspree.io/f/abcd1234' }
    ]);
    expect(websiteFormProblems(connected)).toEqual([]);
    // Shown on no published page, it is nobody's to send.
    const hidden = structuredClone(s);
    for (const id of hidden.site.pageOrder) hidden.pages[id].showFooter = false;
    expect(websiteFormProblems(hidden)).toEqual([]);
  });

  it('is exported in the site’s layout as the Signup form, inside the footer, and left out while off', () => {
    const before = layout(fresh());
    expect(before).not.toContain('slot_newsletter');
    const s = on(fresh());
    const file = layout(s);
    const footer = file.search(/<C_\w*shell_footer\w*/);
    expect(footer).toBeGreaterThanOrEqual(0);
    const snippet = file.indexOf('{#snippet slot_newsletter()}');
    expect(snippet).toBeGreaterThan(footer);
    expect(file.slice(snippet)).toMatch(/^\{#snippet slot_newsletter\(\)\}\s*<C_\w*block_signup\w*/);
    expect(file).toContain('headingLevel={"h2"}');
  });

  it('leaves no placeholder in the editor’s footer while it is off', () => {
    const editing = layout(fresh(), true);
    expect(editing).not.toContain(`data-so-slot-empty={${JSON.stringify(FOOTER_NEWSLETTER_SLOT)}}`);
    expect(layout(on(fresh()), true)).toContain('{#snippet slot_newsletter()}');
  });

  it('shows once in the footer, so a copy editor may change its words', () => {
    const s = fresh();
    expect(shippedOnceSlots(s.components[footerNode(s).definitionId])).toEqual([FOOTER_NEWSLETTER_SLOT]);
  });

  it('keeps a page that asks for plain HTML from being served as plain HTML while the footer it shows has the form', () => {
    let s = fresh();
    s = apply(s, [
      { type: 'page.create', pageId: 'pg_landing', title: 'Landing', route: '/landing/' },
      { type: 'node.insert', owner: { kind: 'page', id: 'pg_landing' }, componentId: 'hero.centered', index: 0 },
      { type: 'page.update', pageId: 'pg_landing', showHeader: false, preferStaticHtml: true }
    ]);
    expect(staticHtmlVerdict(s, 'pg_landing').static).toBe(true);
    expect(staticHtmlVerdict(on(s), 'pg_landing')).toMatchObject({ static: false, blocker: 'form' });
  });
});
