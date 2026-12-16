/**
 * The operation policy table (#4611): one entry for every operation the Zod union accepts, and the sets the pipeline,
 * the lock check and the AI's page and layout runs derive from it, each exactly what it was when it was a hand-kept list.
 */
import { describe, expect, it } from 'vitest';
import type { ListItem, ProjectState } from '@shared/types';
import { headerMenu } from '@engine/tree';
import { EditOperationSchema, OPERATION_SCHEMAS, type EditOperation } from '@shared/ops';
import { OPERATION_POLICY, operationPolicy, operationsWhere, ordersPages } from '@shared/operation-policy';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { FOCUSED_LAYOUT_OPERATIONS, FOCUSED_PAGE_OPERATIONS, LAYOUT_OPERATIONS, PAGE_OPERATIONS } from '@agent/tools';

const sorted = (xs: Iterable<string>) => [...xs].sort();

/** Every literal the union's discriminator accepts, one per option. */
function unionTypes(): string[] {
  return EditOperationSchema.unwrap().options.map((o) => {
    const values = [...(o.shape.type as unknown as { values: Set<string> }).values];
    expect(values).toHaveLength(1);
    return values[0];
  });
}

describe('the operation policy table (#4611)', () => {
  it('has one entry for each operation the Zod union accepts, and no other', () => {
    const types = unionTypes();
    expect(new Set(types).size).toBe(types.length);
    expect(sorted(Object.keys(OPERATION_POLICY))).toEqual(sorted(types));
    expect(sorted(Object.keys(OPERATION_SCHEMAS))).toEqual(sorted(types));
    for (const [key, schema] of Object.entries(OPERATION_SCHEMAS)) expect([...schema.shape.type.values]).toEqual([key]);
  });

  it('reads no policy for a type that is not an operation', () => {
    for (const t of ['page.nope', 'constructor', '__proto__', 'toString', '']) expect(operationPolicy(t)).toBeUndefined();
    expect(operationPolicy('page.reorder')).toBe(OPERATION_POLICY['page.reorder']);
  });

  it('offers a page run the operations it was offered as a hand-kept list', () => {
    expect(sorted(PAGE_OPERATIONS)).toEqual(
      sorted([
        'node.insert',
        'pattern.insert',
        'node.remove',
        'node.removeKeepContent',
        'node.move',
        'node.wrap',
        'node.unwrap',
        'node.duplicate',
        'node.copy',
        'node.rename',
        'node.setStyle',
        'node.resetStyles',
        'node.setStylePresets',
        'node.setHoverPreset',
        'node.setScrollMotion',
        'node.setContent',
        'node.setBinding',
        'node.setStateAction',
        'instance.setProp',
        'instance.resetProp',
        'instance.setListSource',
        'instance.setChoiceSource',
        'node.setRepeatSource',
        'instance.listInsert',
        'instance.listRemove',
        'instance.listMove',
        'instance.editTable',
        'instance.setVariant',
        'instance.swapComponent',
        'component.detachInstance',
        'page.update'
      ])
    );
    expect(sorted(FOCUSED_PAGE_OPERATIONS)).toEqual(['node.move', 'node.remove', 'node.removeKeepContent', 'page.update']);
  });

  it('offers a layout run the operations it was offered as a hand-kept list', () => {
    // A page's operations but its own settings, a copy and a detached placement, which the engine does only on a page.
    expect(sorted(LAYOUT_OPERATIONS)).toEqual(
      sorted([...PAGE_OPERATIONS].filter((t) => t !== 'page.update' && t !== 'node.copy' && t !== 'component.detachInstance'))
    );
    expect(LAYOUT_OPERATIONS.size).toBe(28);
    expect(sorted(FOCUSED_LAYOUT_OPERATIONS)).toEqual(
      sorted([
        'node.insert',
        'node.remove',
        'node.move',
        'node.setContent',
        'node.setBinding',
        'node.setStyle',
        'node.setHoverPreset',
        'instance.setProp'
      ])
    );
  });

  it('offers a small model only what a larger one on the same run is offered', () => {
    for (const t of FOCUSED_PAGE_OPERATIONS) expect(PAGE_OPERATIONS.has(t), t).toBe(true);
    for (const t of FOCUSED_LAYOUT_OPERATIONS) expect(LAYOUT_OPERATIONS.has(t), t).toBe(true);
  });

  it('lets only the changes the whole site takes reach locked nodes', () => {
    expect(sorted(operationsWhere((p) => p.locks === 'site-wide'))).toEqual(
      sorted([
        'node.setLocked',
        'token.set',
        'token.setColorScheme',
        'token.setMotion',
        'token.setFontDisplay',
        'token.setElementDefault',
        'token.resetAll',
        'token.create',
        'token.rename',
        'token.remove',
        'token.replace',
        'token.applyPreset',
        'token.applyColorScheme',
        'stylePreset.create',
        'stylePreset.setStyle',
        'stylePreset.rename',
        'stylePreset.remove',
        'theme.apply',
        'theme.applyVariation',
        'theme.refresh',
        'asset.add',
        'asset.update',
        'asset.remove',
        'asset.replace',
        'asset.relink',
        'asset.edit',
        'asset.convert',
        'storefront.customize',
        'component.create',
        'component.createCode',
        'component.upsert',
        'component.updateSource',
        'component.rename',
        'component.setInsertAs',
        'component.duplicate',
        'component.fork',
        'component.remove',
        'component.setPropSchema',
        'component.removePropSchema',
        'component.orderProperties',
        'component.setPropDefault',
        'component.setState',
        'component.removeState',
        'component.setPart',
        'component.removePart',
        'component.setPartVariable',
        'component.removePartVariable',
        'component.setVariant',
        'component.removeVariant',
        'component.setSlot',
        'component.removeSlot',
        'component.containerToSlot',
        'collection.update',
        'collection.renameTerm',
        'site.update',
        'brief.update',
        'task.add',
        'task.update',
        'task.setDone',
        'task.move',
        'task.remove',
        'task.clearCompleted'
      ])
    );
  });

  it('calls structural what changes which things there are, where they sit or their addresses, and content what they hold', () => {
    const kind = (t: keyof typeof OPERATION_POLICY) => OPERATION_POLICY[t].kind;
    for (const t of [
      'page.update',
      'node.move',
      'token.create',
      'entry.update',
      'author.update',
      'collection.renameTerm',
      'redirect.update',
      'site.update'
    ] as const)
      expect(kind(t), t).toBe('structural');
    for (const t of [
      'node.setStyle',
      'instance.setProp',
      'instance.listMove',
      'instance.editTable',
      'asset.relink',
      'token.rename',
      'theme.applyVariation',
      'page.setHeaderMenu'
    ] as const)
      expect(kind(t), t).toBe('content');
  });

  it('reorders the pages for every page operation, and for a page’s settings only when they set its address', () => {
    expect(sorted(operationsWhere((p) => p.pageOrder === 'always'))).toEqual(
      sorted(['page.create', 'page.duplicate', 'page.reorder', 'page.remove', 'page.setHeaderMenu', 'page.setHome'])
    );
    expect(sorted(operationsWhere((p) => p.pageOrder === 'route'))).toEqual(['page.update']);
    expect(ordersPages({ type: 'page.update', pageId: 'pg_x', route: '/x/' })).toBe(true);
    expect(ordersPages({ type: 'page.update', pageId: 'pg_x', title: 'X' })).toBe(false);
    expect(ordersPages({ type: 'site.update', headerMenuOrder: 'follow' })).toBe(false);
  });

  it('brings a split section back together when a page joins the header menu', () => {
    const apply = (s: ProjectState, ops: EditOperation[]) => applyOperations(s, ops).state;
    const s = apply(createStarterState('business', 'Test Studio', false), [
      { type: 'page.create', pageId: 'pg_team0001', title: 'Team', route: '/about/team/' }
    ]);
    const titles = (x: ProjectState) => x.site.pageOrder.map((id) => x.pages[id].title);
    expect(titles(s)).toEqual(['Home', 'About', 'Team', 'Contact']);
    // Team listed apart from About, after Contact (a hand edit).
    s.site.pageOrder = [...s.site.pageOrder.filter((id) => id !== 'pg_team0001'), 'pg_team0001'];
    expect(titles(s)).toEqual(['Home', 'About', 'Contact', 'Team']);
    const r = apply(s, [{ type: 'page.setHeaderMenu', pageId: 'pg_team0001', inMenu: true }]);
    expect(titles(r)).toEqual(['Home', 'About', 'Team', 'Contact']);
    const links = (headerMenu(r)!.node.props.links ?? []) as ListItem[];
    expect(links.map((l) => l.label)).toContain('Team');
  });
});
