/**
 * The example address the form's setup words give is nobody's form (#6861): the website is written without it, wherever
 * it would have decided where messages go.
 */
import { describe, expect, it } from 'vitest';
import type { InstanceNode, ProjectState } from '@shared/types';
import type { EditOperation } from '@shared/ops';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { generateProject } from '@generator/index';

const EXAMPLE = 'https://formspree.io/f/abc123';
const REAL = 'https://forms.example.com/f/enquiries';

function withForm(componentId: 'contact.form' | 'block.signup') {
  let s: ProjectState = createStarterState('business', 'Test Studio', false);
  const owner = { kind: 'page' as const, id: s.site.homePageId };
  const step = (ops: EditOperation[]) => {
    const r = applyOperations(s, ops);
    s = r.state;
    return r.results;
  };
  const nodeId = step([{ type: 'node.insert', owner, parentId: null, componentId }])[0].nodeId as string;
  return { owner, nodeId, step, state: () => s, written: () => [...generateProject(s).values()].join('\n') };
}

/** A design with a contact form in it, made from a section of the home page. */
function bandWithForm(
  owner: ReturnType<typeof withForm>['owner'],
  step: ReturnType<typeof withForm>['step'],
  state: ReturnType<typeof withForm>['state']
) {
  const section = step([{ type: 'node.insert', owner, parentId: null, componentId: 'layout.section' }])[0].nodeId as string;
  step([{ type: 'node.insert', owner, parentId: section, slot: 'content', componentId: 'contact.form' }]);
  const band = step([{ type: 'component.createFromNode', owner, nodeId: section, name: 'Contact band' }])[0].definitionId as string;
  const form = Object.values(state().components[band].tree!.nodes).find(
    (n) => n.kind === 'instance' && state().components[n.definitionId].componentId === 'contact.form'
  )!.id;
  return { band, form };
}

describe('the example form address in the website', () => {
  it.each(['contact.form', 'block.signup'] as const)('is not written for a %s, while a real one is', (componentId) => {
    const { owner, nodeId, step, written } = withForm(componentId);
    const set = (value: string) => step([{ type: 'instance.setProp', owner, nodeId, prop: 'endpoint', value }]);
    set(EXAMPLE);
    expect(written()).not.toContain(EXAMPLE);
    set(REAL);
    expect(written()).toContain(REAL);
  });

  it('is not written for a form made unique, whose code is its own', () => {
    const { owner, nodeId, step, written } = withForm('contact.form');
    step([{ type: 'component.makeUnique', owner, nodeId }]);
    const set = (value: string) => step([{ type: 'instance.setProp', owner, nodeId, prop: 'endpoint', value }]);
    set(EXAMPLE);
    expect(written()).not.toContain(EXAMPLE);
    set(REAL);
    expect(written()).toContain(REAL);
  });

  it('is not written from an example default behind an empty stored value', () => {
    const { nodeId, state, written } = withForm('contact.form');
    const s = state();
    const node = s.pages[s.site.homePageId].nodes[nodeId] as InstanceNode;
    s.components[node.definitionId].properties.endpoint = { type: 'string', label: 'Endpoint', default: EXAMPLE };
    node.props.endpoint = null;
    expect(written()).not.toContain(EXAMPLE);
  });

  it('is not written from a field of a design’s grouped setting', () => {
    const { owner, step, state, written } = withForm('contact.form');
    const { band, form } = bandWithForm(owner, step, state);
    step([
      {
        type: 'component.setPropSchema',
        definitionId: band,
        prop: 'office',
        schema: { type: 'object', label: 'Office', fields: { inbox: { type: 'string', label: 'Inbox', default: '' } }, default: {} }
      },
      {
        type: 'node.setBinding',
        owner: { kind: 'component', id: band },
        nodeId: form,
        field: 'prop',
        prop: 'endpoint',
        binding: { $prop: 'office', field: 'inbox' }
      }
    ]);
    const placed = step([{ type: 'node.insert', owner, parentId: null, definitionId: band }])[0].nodeId as string;
    const set = (inbox: string) => step([{ type: 'instance.setProp', owner, nodeId: placed, prop: 'office', value: { inbox } }]);
    set(EXAMPLE);
    expect(written()).not.toContain(EXAMPLE);
    set(REAL);
    expect(written()).toContain(REAL);
  });

  it('is not written when a design passes it on to its form', () => {
    const { owner, step, state, written } = withForm('contact.form');
    const { band, form } = bandWithForm(owner, step, state);
    step([
      {
        type: 'component.setPropSchema',
        definitionId: band,
        prop: 'recipient',
        schema: { type: 'string', label: 'Recipient', default: '' }
      },
      {
        type: 'node.setBinding',
        owner: { kind: 'component', id: band },
        nodeId: form,
        field: 'prop',
        prop: 'endpoint',
        binding: { $prop: 'recipient' }
      }
    ]);
    const placed = step([{ type: 'node.insert', owner, parentId: null, definitionId: band }])[0].nodeId as string;
    const set = (value: string) => step([{ type: 'instance.setProp', owner, nodeId: placed, prop: 'recipient', value }]);
    set(EXAMPLE);
    expect(written()).not.toContain(EXAMPLE);
    set(REAL);
    expect(written()).toContain(REAL);
  });
});
