/**
 * A site whose call to action has a design of the author's own rebuilt from it, as Make it my own records one
 * (#3478), for switching its placements (#3479).
 */
import type { InstanceNode, OwnerRef, ProjectState } from '@shared/types';
import type { EditOperation } from '@shared/ops';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';

export const byComponent = (s: ProjectState, componentId: string) => Object.values(s.components).find((d) => d.componentId === componentId)!.id;
export const pageOwner = (s: ProjectState, title: string): OwnerRef => ({ kind: 'page', id: Object.values(s.pages).find((p) => p.title === title)!.id });

/** The placement of `definitionId` on the page or in the design `owner`. */
export function placed(s: ProjectState, owner: OwnerRef, definitionId: string): InstanceNode {
  const tree = owner.kind === 'page' ? s.pages[owner.id] : s.components[owner.id].tree!;
  return Object.values(tree.nodes).find((n): n is InstanceNode => n.kind === 'instance' && n.definitionId === definitionId)!;
}

/**
 * The business starter, whose call to action is placed on Home and About, with a design rebuilt from it: it has the
 * heading, lead and first button's words, and no eyebrow or second button. Home's has an eyebrow to lose; About holds
 * only what the rebuilt design has a place for.
 */
export function rebuiltProject() {
  const s = createStarterState('business', 'Acme', false);
  const cta = byComponent(s, 'cta.banner');
  const r = applyOperations(s, [
    {
      type: 'component.upsert',
      name: 'My call to action',
      insertAs: 'section',
      rebuiltFrom: cta,
      properties: {
        heading: { type: 'string', label: 'Heading', default: 'Hello' },
        lead: { type: 'string', label: 'Lead', default: '' },
        primaryLabel: { type: 'string', label: 'Button', default: 'Go' }
      },
      nodes: [
        { kind: 'element', id: 'root', tag: 'section', children: ['heading', 'lead', 'button'] },
        { kind: 'text', id: 'heading', tag: 'h2', text: { $prop: 'heading' } },
        { kind: 'text', id: 'lead', tag: 'p', text: { $prop: 'lead' } },
        { kind: 'text', id: 'button', tag: 'p', text: { $prop: 'primaryLabel' } }
      ]
    } as unknown as EditOperation
  ]);
  const mine = r.results[0].definitionId as string;
  const state = r.state;
  placed(state, pageOwner(state, 'Home'), cta).props.eyebrow = 'Ready?';
  const about = placed(state, pageOwner(state, 'About'), cta).props;
  for (const prop of ['eyebrow', 'primaryLink', 'secondaryLabel', 'secondaryLink']) about[prop] = '';
  return { state, cta, mine };
}
