/**
 * A property nothing in the design shows any more (#6508): after Same everywhere fixes the last element that showed
 * it, a placement's Content leaves its field out and keeps its value, until the design shows it again.
 */
import { describe, expect, it } from 'vitest';
import { createStarterState } from '@catalogue/starters';
import { locateField } from '@engine/locate';
import { madeRequiredBy, requiredProblems } from '@engine/required';
import { placementHiddenProps, unusedProps } from '@engine/unused-props';
import { generateProject } from '@generator/index';
import { applyOperations } from '@pipeline/apply';
import { blocksSaving, introducedDiagnostics, validateState } from '@pipeline/validate';
import type { EditOperation } from '@shared/ops';
import type { ComponentDefinition, InstanceNode, ProjectState } from '@shared/types';
import { bindExistingOp, bindNewProperty, placementsMissing, setRequiredOp, unbindOp } from '../../src/renderer/src/lib/component-contract';

const run = (s: ProjectState, ...ops: EditOperation[]) => applyOperations(s, ops).state;

/** A component made from a group of two paragraphs, placed twice on Home, each placement with words of its own. */
function pair() {
  let s = createStarterState('blank', 'Workshops', false);
  const owner = { kind: 'page' as const, id: s.site.homePageId };
  s = run(
    s,
    { type: 'node.insert', owner, parentId: null, primitive: 'stack', newNodeId: 'n_group1' },
    { type: 'node.insert', owner, parentId: 'n_group1', primitive: 'paragraph', text: 'Beginners on Saturdays.', newNodeId: 'n_para01' },
    { type: 'node.insert', owner, parentId: 'n_group1', primitive: 'paragraph', text: 'Bring an apron.', newNodeId: 'n_para02' }
  );
  const made = applyOperations(s, [{ type: 'component.createFromNode', owner, nodeId: 'n_group1', name: 'Two notes' }]);
  s = made.state;
  const defId = Object.values(s.components).find((d) => d.name === 'Two notes')!.id;
  const placed = (st: ProjectState) =>
    Object.values(st.pages[owner.id].nodes).filter((n): n is InstanceNode => n.kind === 'instance' && n.definitionId === defId);
  s = run(s, { type: 'node.duplicate', owner, nodeId: placed(s)[0].id });
  const [first, second] = placed(s).map((n) => n.id);
  const set = (nodeId: string, prop: string, value: unknown): EditOperation => ({ type: 'instance.setProp', owner, nodeId, prop, value });
  s = run(s, set(first, 'text', 'Join the waiting list.'), set(second, 'text', 'Ask at the desk.'), set(first, 'text2', 'Bring boots.'));
  const def = (st: ProjectState): ComponentDefinition => st.components[defId];
  const node = (st: ProjectState, id = first) => st.pages[owner.id].nodes[id] as InstanceNode;
  const hidden = (st: ProjectState, id = first) => placementHiddenProps(st, def(st), node(st, id).props, node(st, id).variants);
  const para = (st: ProjectState, prop: string) =>
    Object.values(def(st).tree!.nodes).find((n) => n.kind === 'text' && (n.text as { $prop?: string }).$prop === prop)!.id;
  const locate = (st: ProjectState, prop: string) => locateField(st, { owner, nodeId: first, prop });
  const page = (st: ProjectState) => [...generateProject(st, { instrument: false }).values()].join('\n');
  return { s, owner, defId, first, second, set, def, node, hidden, para, locate, page };
}

describe('a property nothing in the design shows any more', () => {
  it('leaves each placement’s Content, keeps its values, and comes back when it is shown again', () => {
    const p = pair();
    expect(p.hidden(p.s)).toEqual([]);
    const para = p.para(p.s, 'text');
    const same = run(p.s, unbindOp(p.def(p.s), para, 'text'));
    expect([p.hidden(same), p.hidden(same, p.second)]).toEqual([['text'], ['text']]);
    expect(p.locate(same, 'text')).toMatchObject({ ok: false, message: expect.stringContaining('Nothing in the design of') });
    expect(p.locate(same, 'text2')).toMatchObject({ ok: true });
    expect([p.node(same).props.text, p.node(same, p.second).props.text]).toEqual(['Join the waiting list.', 'Ask at the desk.']);

    const back = run(same, bindExistingOp(p.def(same), para, 'text', { $prop: 'text' }));
    expect(p.hidden(back)).toEqual([]);
    expect(p.locate(back, 'text')).toMatchObject({ ok: true });
    expect(p.page(back)).toContain('Join the waiting list.');
    expect(p.page(back)).toContain('Ask at the desk.');
  });

  it('stays in Content while another element still shows it', () => {
    const p = pair();
    const [one, two] = [p.para(p.s, 'text'), p.para(p.s, 'text2')];
    const both = run(p.s, bindExistingOp(p.def(p.s), two, 'text', { $prop: 'text' }));
    expect(p.hidden(both)).toEqual(['text2']);
    expect(p.hidden(run(both, unbindOp(p.def(both), one, 'text')))).toEqual(['text2']);
    // A condition alone is a use: whether it is filled in decides what shows.
    const shown = run(p.s, unbindOp(p.def(p.s), one, 'text'), {
      type: 'node.setBinding',
      owner: { kind: 'component', id: p.defId },
      nodeId: two,
      field: 'when',
      binding: { $prop: 'text' }
    });
    expect(p.hidden(shown)).toEqual([]);
  });

  it('stays while the rules of one still shown test it', () => {
    const p = pair();
    let s = run(p.s, unbindOp(p.def(p.s), p.para(p.s, 'text'), 'text'));
    const mood = { type: 'enum', label: 'Mood', options: ['on', 'off'], default: 'on' };
    const when = { prop: 'mood', equals: 'off' };
    s = run(
      s,
      { type: 'component.setPropSchema', definitionId: p.defId, prop: 'mood', schema: mood },
      {
        type: 'component.setPropSchema',
        definitionId: p.defId,
        prop: 'text2',
        schema: { ...p.def(s).properties.text2, rules: [{ effect: 'hide', when }] }
      }
    );
    expect(unusedProps(s, p.def(s))).toEqual(['text']);
    // Nor does one unused property keep another.
    const none = run(s, unbindOp(p.def(s), p.para(s, 'text2'), 'text'));
    expect(unusedProps(none, p.def(none))).toEqual(['text', 'text2', 'mood']);
  });

  it('counts one passed on to a placed component only while that component shows it', () => {
    const p = pair();
    const outer = applyOperations(p.s, [{ type: 'component.createFromNode', owner: p.owner, nodeId: p.first, name: 'Outer' }]);
    const outerDef = (st: ProjectState) => Object.values(st.components).find((d) => d.name === 'Outer')!;
    let s = outer.state;
    const inner = Object.values(outerDef(s).tree!.nodes).find((n) => n.kind === 'instance' && n.definitionId === p.defId)!.id;
    const note = { type: 'string', label: 'Note', default: 'A note' };
    s = run(
      s,
      { type: 'component.setPropSchema', definitionId: outerDef(s).id, prop: 'note', schema: note },
      {
        type: 'node.setBinding',
        owner: { kind: 'component', id: outerDef(s).id },
        nodeId: inner,
        field: 'prop',
        prop: 'text',
        binding: { $prop: 'note' }
      }
    );
    expect(unusedProps(s, outerDef(s))).not.toContain('note');
    s = run(s, unbindOp(p.def(s), p.para(s, 'text'), 'text'));
    expect(unusedProps(s, outerDef(s))).toContain('note');
  });

  it('never leaves out what the site reads without a binding', () => {
    const p = pair();
    const s = structuredClone(p.s);
    const def = p.def(s);
    Object.assign(def.properties, {
      structuredData: { type: 'boolean', label: 'FAQ data', default: true },
      category: { type: 'string', label: 'Category', default: '' },
      extra: { type: 'string', label: 'Extra', default: '' }
    });
    expect(unusedProps(s, def)).toEqual(['category', 'extra']);
    def.properties.news = { type: 'list', label: 'News', itemLabel: 'Post', feed: 'entries', fields: {}, default: [] };
    expect(unusedProps(s, def)).toEqual(['extra']);
    def.provenance = { ...def.provenance, componentId: 'shell.header' } as ComponentDefinition['provenance'];
    expect(unusedProps(s, def)).toEqual([]);
    expect(unusedProps(s, { ...def, kind: 'code', provenance: undefined })).toEqual([]);
    // The holding page shows the logo of whatever component the shared header holds.
    const logo = { type: 'image', label: 'Logo', default: { assetId: null, alt: '' } };
    const own = run(p.s, { type: 'component.setPropSchema', definitionId: p.defId, prop: 'logo', schema: logo });
    expect(unusedProps(own, p.def(own))).toEqual(['logo']);
    own.site.shell.header.nodes.n_own = { id: 'n_own', kind: 'instance', definitionId: p.defId, props: {} };
    expect(unusedProps(own, p.def(own))).toEqual([]);
  });

  it('asks for no required value while it is not shown, and reports an empty one when it is shown again', () => {
    const p = pair();
    const para = p.para(p.s, 'text');
    let s = run(p.s, p.set(p.first, 'text', ''));
    s = run(s, setRequiredOp(p.def(s), 'text', undefined, true)!);
    expect(requiredProblems(s).filter((x) => x.nodeId === p.first)).toHaveLength(1);
    expect(placementsMissing(s, p.def(s), 'text')).toBe(1);
    const same = run(s, unbindOp(p.def(s), para, 'text'));
    expect(requiredProblems(same)).toEqual([]);
    expect(placementsMissing(same, p.def(same), 'text')).toBe(0);
    const ops = [bindExistingOp(p.def(same), para, 'text', { $prop: 'text' })];
    const back = run(same, ...ops);
    const found = introducedDiagnostics(validateState(same), validateState(back)).filter((d) => d.code === 'PROP_REQUIRED_EMPTY');
    expect(found).toHaveLength(1);
    expect(madeRequiredBy(same, back, ops, found[0])).toBe(true);
    expect(validateState(same).filter(blocksSaving)).toEqual([]);

    // Emptied by the change that shows it again, it is refused, as any emptying is.
    const filled = run(p.s, setRequiredOp(p.def(p.s), 'text', undefined, true)!, unbindOp(p.def(p.s), para, 'text'));
    const emptied = structuredClone(run(filled, ...ops));
    (p.node(emptied).props as Record<string, unknown>).text = '';
    const [bad] = introducedDiagnostics(validateState(filled), validateState(emptied)).filter((d) => d.code === 'PROP_REQUIRED_EMPTY');
    expect(madeRequiredBy(filled, emptied, ops, bad)).toBe(false);
  });

  it('treats a picture made the same everywhere as it does text', () => {
    const p = pair();
    const owner = { kind: 'component' as const, id: p.defId };
    let s = run(p.s, { type: 'node.insert', owner, parentId: p.def(p.s).tree!.rootIds[0], primitive: 'image', newNodeId: 'n_img001' });
    const plan = bindNewProperty(s, p.def(s), p.def(s).tree!.nodes.n_img001, 'image', 'Photo')!;
    s = run(s, ...plan.operations);
    expect(p.hidden(s)).toEqual([]);
    expect(p.hidden(run(s, unbindOp(p.def(s), 'n_img001', 'image')))).toEqual([plan.prop]);
  });
});
