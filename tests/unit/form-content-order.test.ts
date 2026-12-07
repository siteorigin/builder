import { describe, expect, it } from 'vitest';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { placementOrder } from '../../src/renderer/src/lib/component-contract';

describe("a form's Content", () => {
  it.each(['contact.form', 'block.signup'])('%s asks for its Fields before how it sends them', (componentId) => {
    const start = createStarterState('business', 'Forms', false);
    const { state } = applyOperations(start, [{ type: 'node.insert', owner: { kind: 'page', id: start.site.homePageId }, componentId }]);
    const def = Object.values(state.components).find((c) => c.componentId === componentId)!;
    // The Inspector lists a placement's properties in this order (heading levels last).
    const order = placementOrder(def);
    expect(order.slice(0, order.indexOf('provider'))).toEqual(['eyebrow', 'heading', 'lead', 'fields']);
    // In no group of its own, so no Sending heading is drawn above it.
    expect(def.properties.fields.group).toBeUndefined();
  });
});
