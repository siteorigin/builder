/**
 * A contact detail added to the shared footer or to a Contact details section starts empty (#4236): its fields hold no
 * sample email, so the new row neither stands beside the site's real address nor reads as a sample to flag.
 */
import { describe, expect, it } from 'vitest';
import type { InstanceNode, PropSchema } from '@shared/types';
import { createStarterState } from '@catalogue/starters';
import { SAMPLE_CONTACT } from '@shared/sample-contact';

const state = createStarterState('business', 'Fern & Field', false);
const footer = state.site.shell.footer.nodes[state.site.shell.footer.rootIds[0]] as InstanceNode;
const contact = Object.values(state.pages)
  .flatMap((p) => Object.values(p.nodes))
  .find((n): n is InstanceNode => n.kind === 'instance' && state.components[n.definitionId]?.componentId === 'contact.details')!;

const listFields = (node: InstanceNode, prop: string) => {
  const schema = state.components[node.definitionId].properties[prop] as Extract<PropSchema, { type: 'list' }>;
  expect(schema.type).toBe('list');
  return schema.fields;
};

describe('a newly added contact detail', () => {
  it.each([
    ['the footer’s Contact details', footer, 'contact', 'label'],
    ['a Contact details section’s items', contact, 'items', 'value']
  ] as const)('starts empty in %s', (_name, node, prop, field) => {
    const f = listFields(node, prop)[field];
    expect(f.default).toBe('');
    expect('sampleDefault' in f && f.sampleDefault).toBeFalsy();
    expect(JSON.stringify(listFields(node, prop))).not.toContain(SAMPLE_CONTACT.email);
  });
});
