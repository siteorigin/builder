/** Developer mode, code components, source patches, theme code and Component Studio, driven through the scripted agent harness (helpers/agent-harness.ts). */
import { describe, expect, it, vi } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { type ChatContext, type ChatMessage } from '@shared/api';
import { createStarterState } from '@catalogue/starters';
import { Orchestrator } from '@agent/orchestrator';
import type { CanonicalModelRequest } from '@agent/types';
import { ProjectSession } from '../../src/main/project/session';
import { compileProject } from '../../src/main/compile';
import { plainFailure } from '@agent/orchestrator';
import { toolsForRun } from '@agent/tools';
import { authorityFor, checkAuthority, partReach, requestedAuthority, type Authority } from '@agent/scope';
import { type EditOperation } from '@shared/ops';
import type { InstanceNode, ListItem, ProjectState } from '@shared/types';
import { subtreeIds } from '@engine/tree';
import { applyOperations, sourceHash } from '@pipeline/apply';
import { applySourcePatch } from '@agent/code-tools';
import type { ToolHost } from '@agent/tool-host';
import { propertiesHash } from '@shared/ops';
import { developerModeReason } from '@pipeline/developer-mode';
import { diagnosticKey, validateState } from '@pipeline/validate';
import { managedStarter } from './fixtures/agent-designs';
import { MAX_COMPONENT_SOURCE } from '@shared/code-workspace';
import { setup, call, finish, useTempDirs } from './helpers/agent-harness';

useTempDirs();

it('refuses ambiguous or empty component patches before applying, and accepts a property-only correction', async () => {
  const source = '<p>Note</p>';
  const state = {
    components: { c: { id: 'c', name: 'Note', source, kind: 'code', owner: 'project', properties: {} } }
  } as unknown as ProjectState;
  const apply = vi.fn(async () => ({ ok: true, revision: 5 }));
  const host = { revision: () => 4, apply, compileAll: async () => [] } as unknown as ToolHost;
  const patch = (opts: Partial<Parameters<typeof applySourcePatch>[0]>) =>
    applySourcePatch(
      { definitionId: 'c', expectedRevision: 4, expectedHash: sourceHash(source), scope: { kind: 'component', targetIds: ['c'] }, ...opts },
      state,
      host,
      'p'
    );
  for (const opts of [
    {},
    { edits: [] },
    { source: '  ' },
    { edits: [{ find: source, replace: '' }] },
    { source, edits: [{ find: 'Note', replace: 'Other' }] }
  ]) {
    expect(await patch(opts)).toMatchObject({ ok: false, content: { error: { code: 'INVALID_ARGUMENT', recoverable: true } } });
  }
  expect(apply).not.toHaveBeenCalled();
  expect(
    await patch({ properties: { title: { type: 'string', label: 'Title', default: 'Note' } }, expectedPropertiesHash: propertiesHash({}) })
  ).toMatchObject({ ok: true });
  expect(apply).toHaveBeenCalledTimes(1);
});

describe('Developer mode and code components (#132)', () => {
  const batch = (operations: unknown[]) => ({ expectedRevision: 0, operations });
  const resultOf = (req: CanonicalModelRequest) => JSON.parse((req.items.at(-1) as { content: string }).content);
  const codeDefs = (s: ProjectState) =>
    Object.values(s.components)
      .filter((d) => d.kind === 'code')
      .map((d) => d.id)
      .sort();

  it('refuses to copy a code component with Developer mode off, with the reason, and still copies a managed one', async () => {
    let session: ProjectSession;
    const header = () => session.state.site.shell.header.rootIds[0];
    const managed = () => Object.values(session.state.components).find((d) => d.kind !== 'code' && d.category !== 'shell')!;
    const env = await setup(
      [
        () => [
          call(
            'd1',
            'apply_operations',
            batch([{ type: 'component.duplicate', definitionId: 'foundation.shell.header', name: 'Header copy' }])
          )
        ],
        () => [
          call(
            'd2',
            'apply_operations',
            batch([{ type: 'component.makeUnique', owner: { kind: 'shell', id: 'header' }, nodeId: header() }])
          )
        ],
        () => [call('d3', 'apply_operations', batch([{ type: 'component.fork', definitionId: 'foundation.shell.header' }]))],
        // The header this fork names is installed by the theme switch before it: it is checked as the batch leaves it.
        () => [
          call(
            'd4',
            'apply_operations',
            batch([
              { type: 'theme.apply', themeId: 'foundation-alt' },
              { type: 'component.fork', definitionId: 'foundation-alt.shell.header' }
            ])
          )
        ],
        () => [call('d5', 'apply_operations', batch([{ type: 'component.duplicate', definitionId: managed().id, name: 'Section copy' }]))],
        () => finish('Copied the section; the header is code, which needs Developer mode.')
      ],
      { codeEnabled: false, managed: ['hero.split'] }
    );
    session = env.session;
    const before = codeDefs(session.state);
    const headerDef = (session.state.site.shell.header.nodes[header()] as InstanceNode).definitionId;
    const { result } = await env.run('Duplicate the header and this section');
    // The header it left for Developer mode makes the request partly done (#2049).
    expect(result).toMatchObject({ status: 'partial', needs: 'developer-mode' });
    for (const i of [1, 2, 3, 4]) {
      const r = resultOf(env.adapter.requests[i]);
      expect(r.error?.code, `call ${i}`).toBe('SCOPE_MISMATCH');
      expect(r.error?.message, `call ${i}`).toMatch(
        /is a code component\..*copies its Svelte source into a new code component.*Developer mode is off for this user/
      );
    }
    expect(resultOf(env.adapter.requests[5]).ok).toBe(true);
    expect(codeDefs(session.state)).toEqual(before);
    expect(session.state.site.themeId).toBe('foundation');
    expect((session.state.site.shell.header.nodes[header()] as InstanceNode).definitionId).toBe(headerDef);
    expect(Object.values(session.state.components).some((d) => d.name === 'Section copy' && d.kind !== 'code')).toBe(true);
  });

  it('refuses an editor batch whose paste comes before a copy of a code component, with the clipboard it will apply with (#132)', async () => {
    const env = await setup([]);
    const session = env.session;
    const home = session.state.site.homePageId;
    const copied = await session.copy(home, session.state.pages[home].rootIds[0], session.revision);
    expect(copied.ok).toBe(true);
    const ops: EditOperation[] = [
      { type: 'node.paste', clipboardId: copied.clipboardId!, toOwner: { kind: 'page', id: home } },
      { type: 'component.duplicate', definitionId: 'foundation.shell.header', name: 'Header copy' }
    ];
    const before = codeDefs(session.state);
    const refused = await session.apply({ operations: ops }, { label: 'Paste', source: 'user', codeAllowed: false });
    expect(refused).toMatchObject({ ok: false, error: { code: 'SCOPE_MISMATCH' } });
    expect(refused.error?.message).toMatch(/is a code component.*Turn on Developer mode in Settings/);
    expect(codeDefs(session.state)).toEqual(before);
    // The paste alone is fine.
    expect((await session.apply({ operations: [ops[0]] }, { label: 'Paste', source: 'user', codeAllowed: false })).ok).toBe(true);
  });

  it('refuses a code operation anywhere in a batch, not only first (#132)', async () => {
    let session: ProjectSession;
    const hero = () => session.state.pages[session.state.site.homePageId].rootIds[0];
    const owner = () => ({ kind: 'page', id: session.state.site.homePageId });
    const env = await setup(
      [
        () => [
          call(
            'c1',
            'apply_operations',
            batch([
              { type: 'node.rename', owner: owner(), nodeId: hero(), name: 'Opening' },
              { type: 'component.convertToCode', owner: owner(), nodeId: hero() }
            ])
          )
        ],
        () => finish('That needs Developer mode.')
      ],
      { codeEnabled: false }
    );
    session = env.session;
    const before = codeDefs(session.state);
    await env.run('Turn the hero into code');
    expect(resultOf(env.adapter.requests[1]).error?.message).toMatch(/Developer mode is off/);
    expect(codeDefs(session.state)).toEqual(before);
    expect(session.revision).toBe(0);
  });
});

describe('repair baseline identity (#132)', () => {
  // One code component, its source changed between checks.
  const made = applyOperations(createStarterState('business', 'Test', false), [
    { type: 'component.createCode', name: 'Card', source: '<div></div>\n' }
  ]);
  const cardId = (made.results[0] as { definitionId: string }).definitionId;
  const compileKeys = async (source: string) => {
    const state = structuredClone(made.state);
    state.components[cardId].source = source;
    return (await compileProject(state)).filter((d) => d.code === 'COMPILE').map(diagnosticKey);
  };

  it('knows a compile error by its construct: moved along or down the file it is the same, another construct is new', async () => {
    const [first] = await compileKeys('<div id="a" id="a"></div>\n');
    expect(first).toBeDefined();
    expect(await compileKeys('\n\n    <div id="a" id="a"></div>\n')).toEqual([first]);
    expect(await compileKeys('<nav id="a" id="a"></nav>\n')).not.toEqual([first]);
    // The same faulty line in another row is another error.
    const [rowA] = await compileKeys('<h2>Alpha</h2>\n<div id="a" id="a"></div>\n<h2>Beta</h2>\n<div></div>\n');
    const [rowB] = await compileKeys('<h2>Alpha</h2>\n<div></div>\n<h2>Beta</h2>\n<div id="a" id="a"></div>\n');
    expect(rowA).toBeDefined();
    expect(rowB).not.toBe(rowA);
  });

  it('tells apart the same broken section link in two cards of one placement', () => {
    const s0 = createStarterState('business', 'Test', false);
    const home = s0.site.homePageId;
    const plans = (links: [string, string]) =>
      applyOperations(s0, [
        {
          type: 'node.insert',
          owner: { kind: 'page', id: home },
          componentId: 'pricing.plans',
          newNodeId: 'n_plans',
          props: {
            plans: links.map((link, i) => ({ id: `i_${i}`, name: `Plan ${i}`, price: '$1', actionLabel: 'Details', actionLink: link }))
          }
        }
      ]).state;
    const keys = (s: ProjectState) =>
      validateState(s)
        .filter((d) => d.code === 'LINK_SECTION_MISSING')
        .map(diagnosticKey);
    const first = keys(plans(['#missing', '/']));
    const second = keys(plans(['/', '#missing']));
    expect(first).toHaveLength(1);
    expect(second).toHaveLength(1);
    expect(second[0]).not.toBe(first[0]);
    // The same row's link sent to another page's missing section is another broken link.
    const about = Object.values(s0.pages).find((p) => p.route === '/about/')!.id;
    const contact = Object.values(s0.pages).find((p) => p.route === '/contact/')!.id;
    const toPage = (pageId: string) =>
      keys(
        applyOperations(s0, [
          {
            type: 'node.insert',
            owner: { kind: 'page', id: home },
            componentId: 'pricing.plans',
            newNodeId: 'n_plans',
            props: {
              plans: [
                {
                  id: 'i_0',
                  name: 'Plan',
                  price: '$1',
                  actionLabel: 'Details',
                  actionLink: { type: 'page', target: pageId, anchor: 'missing' }
                }
              ]
            }
          }
        ]).state
      );
    expect(toPage(about)).toHaveLength(1);
    expect(toPage(contact)[0]).not.toBe(toPage(about)[0]);
  });

  it('keeps a broken link the same when another link is added before it in the text, or one of its pages gains the section', () => {
    const s0 = managedStarter();
    const home = s0.site.homePageId;
    const keys = (s: ProjectState) =>
      validateState(s)
        .filter((d) => d.code === 'LINK_SECTION_MISSING')
        .map(diagnosticKey);
    const withText = (body: string) =>
      applyOperations(s0, [
        { type: 'node.insert', owner: { kind: 'page', id: home }, componentId: 'content.text', newNodeId: 'n_text', props: { body } }
      ]).state;
    const alone = keys(withText('Read [the plan](#missing) first.'));
    expect(alone).toHaveLength(1);
    expect(keys(withText('See [the about page](/about/) and read [the plan](#missing) first.'))).toEqual(alone);
    // A header link to a section most pages lack: giving one page that section leaves it the same broken link.
    const header = s0.site.shell.header.rootIds[0];
    const linked = applyOperations(s0, [
      {
        type: 'instance.listInsert',
        owner: { kind: 'shell', id: 'header' },
        nodeId: header,
        prop: 'links',
        item: { label: 'Plans', link: '#plans' }
      }
    ]).state;
    const before = keys(linked);
    expect(before).toHaveLength(1);
    const section = linked.pages[home].rootIds[0];
    const fixedOne = applyOperations(linked, [
      { type: 'node.setContent', owner: { kind: 'page', id: home }, nodeId: section, field: 'anchor', value: 'plans' }
    ]).state;
    expect(keys(fixedOne)).toEqual(before);
  });
});

describe('part scope rules (#132)', () => {
  const base = () => managedStarter(['features.grid', 'content.pages', 'layout.section', 'cta.banner']);
  const placeOn = (state: ProjectState, componentId: string, props: Record<string, unknown> = {}) => {
    const home = state.site.homePageId;
    const { state: next, results } = applyOperations(state, [
      { type: 'node.insert', owner: { kind: 'page', id: home }, componentId, props }
    ]);
    const nodeId = (results[0] as { nodeId: string }).nodeId;
    return {
      state: next,
      owner: { kind: 'page' as const, id: home },
      nodeId,
      def: next.components[(next.pages[home].nodes[nodeId] as InstanceNode).definitionId]
    };
  };
  const partOf = (
    owner: { kind: 'page'; id: string },
    nodeId: string,
    region: string,
    extra: Partial<{ partId: string; itemPath: string[]; instancePath: string[] }> = {}
  ) =>
    authorityFor(
      {
        owner,
        instancePath: extra.instancePath ?? [nodeId],
        nodeId: region,
        ...(extra.partId ? { partId: extra.partId } : {}),
        ...(extra.itemPath ? { itemPath: extra.itemPath } : {})
      },
      'the section'
    );

  it('keeps a page-list card title from changing the link its whole card shows by (#132)', () => {
    const s0 = base();
    const about = Object.values(s0.pages).find((p) => p.route === '/about/')!.id;
    const { state, owner, nodeId } = placeOn(s0, 'content.pages', {
      items: [{ pageLink: { type: 'page', target: about }, title: 'About us' }]
    });
    const item = ((state.pages[owner.id].nodes[nodeId] as InstanceNode).props.items as ListItem[])[0].id;
    const authority = partOf(owner, nodeId, 'card-text', { partId: 'cardText', itemPath: [item] });
    const set = (field: string, value: unknown): EditOperation => ({
      type: 'instance.setProp',
      owner,
      nodeId,
      prop: 'items',
      itemId: item,
      field,
      value
    });
    // The description is shown only here; the link and the title also decide whether the whole card shows.
    expect(checkAuthority(state, [set('description', 'Who we are')], authority)).toBeNull();
    expect(checkAuthority(state, [set('pageLink', { type: 'none', target: '' })], authority)).toMatch(
      /fields of the item that the selected part does not show/
    );
    expect(
      checkAuthority(state, [set('title', '')], partOf(owner, nodeId, 'card-title', { partId: 'cardTitle', itemPath: [item] }))
    ).toMatch(/selected part/);
  });

  it('keeps a placement property shown in every card from a one-card selection, and allows it for the part across cards (#132)', () => {
    const s0 = base();
    const { state, owner, nodeId, def } = placeOn(s0, 'features.grid');
    // A project copy whose card titles take their tag from a placement property.
    const fork = structuredClone(def);
    fork.id = 'proj.cards-test';
    fork.owner = 'project';
    fork.properties.cardLevel = {
      type: 'enum',
      label: 'Card heading',
      default: 'h3',
      options: [
        { value: 'h3', label: 'H3' },
        { value: 'h4', label: 'H4' }
      ]
    };
    (fork.tree!.nodes['card-title'] as { tag: unknown }).tag = { $prop: 'cardLevel' };
    state.components[fork.id] = fork;
    (state.pages[owner.id].nodes[nodeId] as InstanceNode).definitionId = fork.id;
    const item = ((state.pages[owner.id].nodes[nodeId] as InstanceNode).props.items as ListItem[])[0].id;
    const level: EditOperation = { type: 'instance.setProp', owner, nodeId, prop: 'cardLevel', value: 'h4' };
    expect(checkAuthority(state, [level], partOf(owner, nodeId, 'card-title', { partId: 'cardTitle', itemPath: [item] }))).toMatch(
      /changes more of the section than the selected part/
    );
    expect(checkAuthority(state, [level], partOf(owner, nodeId, 'card-title', { partId: 'cardTitle' }))).toBeNull();
  });

  it('limits a code component part, and a part of a nested component, to what they can show on their own (#132)', () => {
    const s0 = base();
    const header = s0.site.shell.header.rootIds[0];
    const owner = { kind: 'shell' as const, id: 'header' };
    const def = s0.components[(s0.site.shell.header.nodes[header] as InstanceNode).definitionId];
    expect(def.kind).toBe('code');
    // A part of the code component other than its root.
    const partId = 'brand';
    def.parts.brand = { nodeId: 'brand', label: 'Brand' };
    expect(authorityFor({ owner, instancePath: [header], nodeId: 'root', partId: 'root' }, 'Header', null, s0)).not.toHaveProperty('part');
    const code = authorityFor({ owner, instancePath: [header], nodeId: def.parts[partId].nodeId, partId }, 'Header', null, s0);
    expect(code).toMatchObject({ kind: 'selection', part: { partId } });
    expect(
      checkAuthority(
        s0,
        [{ type: 'node.setStyle', owner, nodeId: header, partId, scope: 'base', property: 'color', value: '#123456' }],
        code
      )
    ).toBeNull();
    expect(checkAuthority(s0, [{ type: 'instance.setProp', owner, nodeId: header, prop: 'siteName', value: 'Renamed' }], code)).toMatch(
      /more of Header than the selected part/
    );
    const nested = authorityFor({ owner, instancePath: [header, 'n_inner'], nodeId: 'n_inner' }, 'Header');
    expect(checkAuthority(s0, [{ type: 'instance.listInsert', owner, nodeId: header, prop: 'links' }], nested)).toMatch(
      /inside another component placed in Header/
    );
  });

  it('keeps content in a slot every card shows, and a list repeated in every card, from a one-card selection (#132)', () => {
    const s0 = base();
    const { state: placed, owner, nodeId, def } = placeOn(s0, 'features.grid');
    // A project copy whose cards render a slot.
    const { state: forked, results } = applyOperations(placed, [{ type: 'component.fork', definitionId: def.id }]);
    const id = (results[0] as { definitionId: string }).definitionId;
    const { state } = applyOperations(forked, [
      { type: 'component.setSlot', definitionId: id, slot: 'extra', label: 'Extra' },
      { type: 'node.insert', owner: { kind: 'component', id }, parentId: 'card', primitive: 'slot', bind: 'extra' },
      {
        type: 'node.insert',
        owner,
        parentId: nodeId,
        slot: 'extra',
        primitive: 'paragraph',
        text: 'Shown in every card',
        newNodeId: 'n_extra'
      }
    ]);
    const item = ((state.pages[owner.id].nodes[nodeId] as InstanceNode).props.items as ListItem[])[0].id;
    const edit: EditOperation = { type: 'node.setContent', owner, nodeId: 'n_extra', field: 'text', value: 'Changed' };
    expect(checkAuthority(state, [edit], partOf(owner, nodeId, 'card', { partId: 'card', itemPath: [item] }))).toMatch(
      /outside the selected part/
    );
    expect(checkAuthority(state, [edit], partOf(owner, nodeId, 'card', { partId: 'card' }))).toBeNull();
    // Adding to that slot adds to every card too.
    expect(
      checkAuthority(
        state,
        [{ type: 'node.insert', owner, parentId: nodeId, slot: 'extra', primitive: 'paragraph', text: 'More' }],
        partOf(owner, nodeId, 'card', { partId: 'card', itemPath: [item] })
      )
    ).toMatch(/outside the selected part/);
    // A list repeated inside each card shows the same items in every card.
    const nested = structuredClone(state.components[id]);
    nested.tree!.nodes['inner-repeat'] = {
      id: 'inner-repeat',
      kind: 'repeat',
      list: { $prop: 'details' },
      children: ['inner-text']
    } as never;
    nested.tree!.nodes['inner-text'] = { id: 'inner-text', kind: 'text', tag: 'p', text: { $item: 'note' } } as never;
    (nested.tree!.nodes.card as { children: string[] }).children.push('inner-repeat');
    expect(partReach(nested, 'inner-text').itemFields.get('details')).toBeUndefined();
    expect(partReach(nested, 'card').itemFields.get('items')).toBeDefined();
    // However many containers lie between the two repeats.
    const deep = structuredClone(nested);
    let parent = 'card';
    for (let i = 0; i < 60; i++) {
      deep.tree!.nodes[`wrap-${i}`] = { id: `wrap-${i}`, kind: 'element', tag: 'div', children: [] } as never;
      (deep.tree!.nodes[parent] as { children: string[] }).children.push(`wrap-${i}`);
      parent = `wrap-${i}`;
    }
    (deep.tree!.nodes.card as { children: string[] }).children = (deep.tree!.nodes.card as { children: string[] }).children.filter(
      (c) => c !== 'inner-repeat'
    );
    (deep.tree!.nodes[parent] as { children: string[] }).children.push('inner-repeat');
    expect(partReach(deep, 'inner-text').itemFields.get('details')).toBeUndefined();
    // A list also passed to another component outside the part changes there too.
    const forwarded = structuredClone(state.components[id]);
    forwarded.tree!.nodes['echo'] = { id: 'echo', kind: 'instance', definitionId: def.id, props: { items: { $prop: 'items' } } } as never;
    forwarded.tree!.rootIds.push('echo');
    expect(partReach(forwarded, 'card-title').itemFields.get('items')).toBeUndefined();
    expect(partReach(state.components[id], 'card-title').itemFields.get('items')).toBeDefined();
  });

  it('lets a container part change the content placed in its slot, and nothing else (#132)', () => {
    const s0 = base();
    const { state: placed, owner, nodeId } = placeOn(s0, 'layout.section');
    const { state, results } = applyOperations(placed, [
      { type: 'node.insert', owner, parentId: nodeId, slot: 'content', primitive: 'paragraph', text: 'Inside' }
    ]);
    const paragraph = (results[0] as { nodeId: string }).nodeId;
    const authority = partOf(owner, nodeId, 'inner', { partId: 'container' });
    expect(
      checkAuthority(state, [{ type: 'node.setContent', owner, nodeId: paragraph, field: 'text', value: 'Changed' }], authority)
    ).toBeNull();
    // A call may name that content as its scope (#740): narrower than the part, never more.
    expect(requestedAuthority(state, { kind: 'selection', targetIds: [paragraph] }, authority)).toMatchObject({
      authority: { kind: 'selection', owner, nodeId: paragraph }
    });
    expect(requestedAuthority(state, { kind: 'selection', targetIds: [nodeId] }, authority)).toEqual({ authority });
    // A second placeholder for the same slot outside the part shows the same content there.
    const def = state.components[(state.pages[owner.id].nodes[nodeId] as InstanceNode).definitionId];
    const twice = structuredClone(def);
    twice.tree!.nodes['again'] = { id: 'again', kind: 'slot', slot: 'content' } as never;
    twice.tree!.rootIds.push('again');
    expect(partReach(twice, 'inner').slots.has('content')).toBe(false);
    expect(partReach(def, 'inner').slots.has('content')).toBe(true);
    expect(
      checkAuthority(
        state,
        [{ type: 'node.insert', owner, parentId: nodeId, slot: 'content', primitive: 'paragraph', text: 'More' }],
        authority
      )
    ).toBeNull();
    expect(
      checkAuthority(
        state,
        [{ type: 'node.setStyle', owner, nodeId, partId: 'root', scope: 'base', property: 'background', value: '#000000' }],
        authority
      )
    ).toMatch(/other than the selected one/);
    // A contract edit reaches every placement, more than the part.
    const inDef: Authority = {
      kind: 'selection',
      owner: { kind: 'component', id: 'proj.x' },
      nodeId: 'n',
      label: 'Card',
      part: { regionNodeId: 'inner', partId: 'container' }
    };
    expect(
      checkAuthority(
        state,
        [
          {
            type: 'component.setPropSchema',
            definitionId: 'proj.x',
            prop: 'extra',
            schema: { type: 'string', label: 'Extra', default: '' }
          }
        ],
        inDef
      )
    ).not.toBeNull();
  });

  it('asks before a bound default is written in a definition, but not for a field the engine never writes to a default (#132)', () => {
    const s0 = base();
    const { state: placed, owner, nodeId } = placeOn(s0, 'cta.banner');
    const { state, results } = applyOperations(placed, [{ type: 'component.makeUnique', owner, nodeId }]);
    const id = (results[0] as { definitionId: string }).definitionId;
    const def = state.components[id];
    const button = Object.values(def.tree!.nodes).find((n) => n.kind === 'link')!;
    (button as { appearance: unknown }).appearance = { $prop: 'heading' };
    const heading = Object.values(def.tree!.nodes).find(
      (n) => n.kind === 'text' && JSON.stringify((n as { text: unknown }).text) === JSON.stringify({ $prop: 'heading' })
    )!;
    const inDef: Authority = { kind: 'selection', owner: { kind: 'component', id }, nodeId: def.tree!.rootIds[0], label: 'Banner' };
    expect(
      checkAuthority(
        state,
        [{ type: 'node.setContent', owner: { kind: 'component', id }, nodeId: heading.id, field: 'text', value: 'New default' }],
        inDef
      )
    ).toMatch(/default of the "heading" property/);
    expect(
      checkAuthority(
        state,
        [{ type: 'node.setContent', owner: { kind: 'component', id }, nodeId: button.id, field: 'appearance', value: 'secondary' }],
        inDef
      )
    ).toBeNull();
  });
});

describe('a code component part reaches the text its code marks inside it (#1416)', () => {
  const resultOf = (req: CanonicalModelRequest) => JSON.parse((req.items.at(-1) as { content: string }).content);
  const homeId = (s: ProjectState) => s.site.homePageId;
  /** A Foundation section placed first on the home page, as the author places one. */
  const place = async (session: ProjectSession, componentId: string, props: Record<string, unknown> = {}) => {
    const r = await session.apply(
      {
        operations: [
          { type: 'node.insert', owner: { kind: 'page', id: homeId(session.state) }, parentId: null, index: 0, componentId, props }
        ]
      },
      { label: 'Insert', source: 'user' }
    );
    expect(r.ok).toBe(true);
    return (r.results![0] as { nodeId: string }).nodeId;
  };
  const partSelection = (s: ProjectState, nodeId: string, partId: string, label: string): Partial<ChatContext> => ({
    selection: {
      owner: { kind: 'page', id: homeId(s) },
      instancePath: [nodeId],
      nodeId: s.components[(s.pages[homeId(s)].nodes[nodeId] as InstanceNode).definitionId].parts[partId].nodeId,
      partId
    },
    selectionLabel: label
  });
  const propOf = (s: ProjectState, nodeId: string, prop: string) => (s.pages[homeId(s)].nodes[nodeId] as InstanceNode).props[prop];

  it('changes a button label inside the selected Actions of a Centered hero without asking to widen', async () => {
    let session!: ProjectSession;
    let heroId = '';
    const env = await setup([
      () => [
        call('s1', 'apply_operations', {
          expectedRevision: session.revision,
          operations: [
            {
              type: 'instance.setProp',
              owner: { kind: 'page', id: homeId(session.state) },
              nodeId: heroId,
              prop: 'secondaryLabel',
              value: 'Read our story'
            }
          ]
        })
      ],
      () => finish('Changed the button.')
    ]);
    session = env.session;
    heroId = await place(session, 'hero.centered', { primaryLabel: 'Book a call', secondaryLabel: 'Meet Lerato' });
    expect(session.state.components[(session.state.pages[homeId(session.state)].nodes[heroId] as InstanceNode).definitionId].kind).toBe(
      'code'
    );
    const { result } = await env.run(
      'change this to say Read our story',
      partSelection(session.state, heroId, 'actions', 'Actions in Centered hero')
    );
    expect(resultOf(env.adapter.requests[1])).toMatchObject({ ok: true });
    expect(propOf(session.state, heroId, 'secondaryLabel')).toBe('Read our story');
    expect(result?.status).toBe('completed');
    // The selection tools offer the labels the part shows, and nothing it does not.
    const tool = env.adapter.requests[0].tools.find((t) => t.name === 'update_selected_props');
    const offered = Object.keys(
      (tool?.parameters as { properties: { props: { properties: Record<string, unknown> } } } | undefined)?.properties.props.properties ??
        {}
    );
    expect(offered).toEqual(expect.arrayContaining(['primaryLabel', 'secondaryLabel']));
    expect(offered).not.toContain('heading');
    // Only that label changed, and nothing was asked.
    expect(propOf(session.state, heroId, 'primaryLabel')).toBe('Book a call');
    const turn = [...env.events].reverse().find((e) => e.kind === 'message' && e.message?.result)?.message;
    expect(turn?.questions ?? []).toEqual([]);
    // The model is told what the part shows.
    const context = JSON.stringify(env.adapter.requests[0].items);
    expect(context).toContain('the text it shows (primaryLabel, secondaryLabel)');
  });

  it('styles the picture inside the selected Container of a Split hero without asking to widen (#2739)', async () => {
    let session!: ProjectSession;
    let heroId = '';
    const env = await setup([
      () => [
        call('s1', 'apply_operations', {
          expectedRevision: session.revision,
          operations: [
            {
              type: 'node.setStyle',
              owner: { kind: 'page', id: homeId(session.state) },
              nodeId: heroId,
              partId: 'media',
              scope: 'base',
              property: 'objectFit',
              value: 'contain'
            }
          ]
        })
      ],
      () => finish('The whole picture shows now.')
    ]);
    session = env.session;
    heroId = await place(session, 'hero.split');
    const { result } = await env.run(
      'show the whole image without cropping',
      partSelection(session.state, heroId, 'container', 'Container in Split hero')
    );
    expect(resultOf(env.adapter.requests[1])).toMatchObject({ ok: true });
    const media = (session.state.pages[homeId(session.state)].nodes[heroId] as InstanceNode).overrides?.media;
    expect(JSON.stringify(media)).toContain('"objectFit":"contain"');
    expect(result?.status).toBe('completed');
    const turn = [...env.events].reverse().find((e) => e.kind === 'message' && e.message?.result)?.message;
    expect(turn?.questions ?? []).toEqual([]);
    // The style tool offers the parts inside the container, and the model is told it may style them.
    const tool = env.adapter.requests[0].tools.find((t) => t.name === 'style_selected_element');
    expect((tool!.parameters as { properties: { partId: { enum: string[] } } }).properties.partId.enum).toEqual(
      expect.arrayContaining(['container', 'media', 'action', 'secondaryAction'])
    );
    expect(JSON.stringify(env.adapter.requests[0].items)).toContain(
      'those of the parts inside it (action, actions, content, eyebrow, figure, heading, lead, media, secondaryAction)'
    );
  });

  it('refuses text outside the selected part, telling the model why and the author in plain words', async () => {
    let session!: ProjectSession;
    let heroId = '';
    const env = await setup([
      () => [
        call('s1', 'apply_operations', {
          expectedRevision: session.revision,
          operations: [
            {
              type: 'instance.setProp',
              owner: { kind: 'page', id: homeId(session.state) },
              nodeId: heroId,
              prop: 'heading',
              value: 'Changed'
            }
          ]
        })
      ],
      () => finish('That needs a wider change.')
    ]);
    session = env.session;
    heroId = await place(session, 'hero.centered');
    await env.run('change the heading', partSelection(session.state, heroId, 'actions', 'Actions in Centered hero'));
    const refused = resultOf(env.adapter.requests[1]);
    expect(refused.error).toMatchObject({ code: 'SCOPE_MISMATCH' });
    expect(refused.error.message).toMatch(
      /instance\.setProp changes more of Actions in Centered hero than the selected part.*request_wider_scope/
    );
    expect(refused.error).not.toHaveProperty('author');
    const step = [...env.events]
      .reverse()
      .find((e) => e.kind === 'message' && e.message?.activities?.length)
      ?.message?.activities?.find((a) => a.tool === 'apply_operations');
    expect(step).toMatchObject({ status: 'error', detail: 'This would change more than the selection, so nothing was changed.' });
  });

  it('shows the author a plain line for a failed step with no wording of its own, never the model message (#1975)', async () => {
    let session!: ProjectSession;
    const env = await setup([
      () => [
        call('c1', 'apply_operations', {
          expectedRevision: session.revision,
          operations: [
            {
              type: 'node.copy',
              owner: { kind: 'page', id: homeId(session.state) },
              nodeId: 'notknown',
              toOwner: { kind: 'page', id: homeId(session.state) },
              toParentId: 'root',
              toIndex: 0
            }
          ]
        })
      ],
      () => finish('Could not do that.')
    ]);
    session = env.session;
    await env.run('copy a thing');
    const refused = resultOf(env.adapter.requests[1]);
    expect(refused.ok).toBe(false);
    const step = [...env.events]
      .reverse()
      .find((e) => e.kind === 'message' && e.message?.activities?.length)
      ?.message?.activities?.find((a) => a.tool === 'apply_operations');
    expect(step).toMatchObject({ status: 'error', detail: plainFailure(refused.error.code, true, true) });
    expect(step?.detail).toMatch(/None of it was applied\.$/);
    expect(refused.error.message).toMatch(/notknown/);
    expect(step?.detail).not.toBe(refused.error.message);
    expect(step?.detail).not.toMatch(/notknown|node\.copy|repair|\.\./);
  });

  it('changes a button label inside the selected Panel of a Call to action', async () => {
    let session!: ProjectSession;
    let ctaId = '';
    const env = await setup([
      () => [
        call('s1', 'apply_operations', {
          expectedRevision: session.revision,
          operations: [
            {
              type: 'instance.setProp',
              owner: { kind: 'page', id: homeId(session.state) },
              nodeId: ctaId,
              prop: 'primaryLabel',
              value: 'Email us'
            }
          ]
        })
      ],
      () => finish('Changed the button.')
    ]);
    session = env.session;
    ctaId = await place(session, 'cta.banner', { primaryLabel: 'Get in touch' });
    const { result } = await env.run(
      'make this button say Email us',
      partSelection(session.state, ctaId, 'panel', 'Panel in Call to action')
    );
    expect(resultOf(env.adapter.requests[1])).toMatchObject({ ok: true });
    expect(propOf(session.state, ctaId, 'primaryLabel')).toBe('Email us');
    expect(result?.status).toBe('completed');
  });
});

describe('source patches bound to a revision and a scope (#740)', () => {
  const resultOf = (req: CanonicalModelRequest) => JSON.parse((req.items.at(-1) as { content: string }).content);
  const homeOf = (s: ProjectState) => s.pages[s.site.homePageId];
  const hero = (s: ProjectState) => homeOf(s).rootIds[0];
  const owner = (s: ProjectState) => ({ kind: 'page' as const, id: s.site.homePageId });
  const sourceOf = (s: ProjectState, id: string) => s.components[id]?.source ?? '';
  const selected = (s: ProjectState, nodeId = hero(s)): Partial<ChatContext> => ({
    selection: { owner: owner(s), instancePath: [], nodeId },
    selectionLabel: 'Split hero'
  });
  // A change any converted hero's source takes: a comment after it.
  const tidied = (src: string) => `${src}\n<!-- tidied -->\n`;
  const site = { kind: 'site' };
  /** The home hero turned into code by the author before the run: a code component placed once. */
  async function heroInCode(session: ProjectSession) {
    const r = await session.apply(
      { operations: [{ type: 'component.convertToCode', owner: owner(session.state), nodeId: hero(session.state) }] },
      { label: 'To code', source: 'user' }
    );
    expect(r.ok).toBe(true);
    return (r.results![0] as { definitionId: string }).definitionId;
  }

  it('reports the revision read_source read at, and refuses a patch written against an older one though its hash still matches', async () => {
    let session: ProjectSession;
    let id = '';
    let read = { hash: '', revision: -1 };
    const env = await setup(
      [
        () => [call('r1', 'read_source', { definitionId: id })],
        (req) => {
          read = resultOf(req);
          // The component's page changes after the read; its source does not.
          return [
            call('c1', 'apply_operations', {
              expectedRevision: read.revision,
              operations: [{ type: 'page.update', pageId: session.state.site.homePageId, title: 'Start' }]
            })
          ];
        },
        () => [
          call('p1', 'apply_source_patch', {
            definitionId: id,
            scope: site,
            expectedRevision: read.revision,
            expectedHash: read.hash,
            source: tidied(sourceOf(session.state, id))
          })
        ],
        () => finish('Done.')
      ],
      { managed: ['hero.split'] }
    );
    session = env.session;
    id = await heroInCode(session);
    const before = sourceOf(session.state, id);
    const { result } = await env.run('Tidy the hero code');
    expect(read.revision).toBe(1);
    const refused = resultOf(env.adapter.requests[3]);
    expect(JSON.stringify(refused)).toContain('STALE_REVISION');
    expect(JSON.stringify(refused)).toMatch(/read_source/);
    expect(sourceOf(session.state, id)).toBe(before);
    expect(homeOf(session.state).title).toBe('Start');
    expect(result?.status).toBe('completed');
  });

  it('refuses a stale-revision patch after its own earlier one, a current revision with a changed hash, and a patch with no revision', async () => {
    let session: ProjectSession;
    let id = '';
    let read = { hash: '', revision: -1 };
    const env = await setup(
      [
        () => [call('r1', 'read_source', { definitionId: id })],
        (req) => {
          read = resultOf(req);
          return [
            call('p1', 'apply_source_patch', {
              definitionId: id,
              scope: site,
              expectedRevision: read.revision,
              expectedHash: read.hash,
              source: tidied(sourceOf(session.state, id))
            })
          ];
        },
        // Both written against the first read.
        () => [
          call('p2', 'apply_source_patch', {
            definitionId: id,
            scope: site,
            expectedRevision: read.revision,
            expectedHash: read.hash,
            source: `${sourceOf(session.state, id)}<!-- again -->\n`
          })
        ],
        () => [
          call('p3', 'apply_source_patch', {
            definitionId: id,
            scope: site,
            expectedRevision: session.revision,
            expectedHash: read.hash,
            source: `${sourceOf(session.state, id)}<!-- again -->\n`
          })
        ],
        () => [
          call('p4', 'apply_source_patch', {
            definitionId: id,
            scope: site,
            expectedHash: read.hash,
            source: `${sourceOf(session.state, id)}<!-- again -->\n`
          })
        ],
        () => finish('Done.')
      ],
      { managed: ['hero.split'] }
    );
    session = env.session;
    id = await heroInCode(session);
    const before = sourceOf(session.state, id);
    const { result } = await env.run('Tidy the hero code');
    expect(resultOf(env.adapter.requests[2])).toMatchObject({ ok: true, revision: 2 });
    // Checked first, and said as a revision: the project moved on since the read.
    expect(resultOf(env.adapter.requests[3])).toMatchObject({
      ok: false,
      revision: 2,
      error: {
        code: 'STALE_REVISION',
        recoverable: true,
        message: expect.stringMatching(/written against revision 1, but the project is at 2\. Call read_source again/)
      }
    });
    // The revision matches, but the source is not the one that was read.
    expect(resultOf(env.adapter.requests[4])).toMatchObject({
      ok: false,
      revision: 2,
      error: { code: 'STALE_REVISION', message: 'The source changed. Call read_source again.' }
    });
    expect(JSON.stringify(resultOf(env.adapter.requests[5]))).toMatch(/INVALID_ARGUMENT.*expectedRevision/);
    expect(sourceOf(session.state, id)).toBe(tidied(before));
    expect(result?.status).toBe('completed');
  });

  it('refuses a requested scope wider than the run may change, and lets a narrower one limit the call', async () => {
    let session: ProjectSession;
    const heading = (value: string) => ({
      type: 'instance.setProp',
      owner: owner(session.state),
      nodeId: hero(session.state),
      prop: 'heading',
      value
    });
    const env = await setup([
      // The change is inside the selection, but the call asks for the whole site.
      () => [
        call('w1', 'apply_operations', { expectedRevision: 0, scope: { kind: 'site', targetIds: [] }, operations: [heading('Wide')] })
      ],
      () => [
        call('w2', 'apply_operations', {
          expectedRevision: 0,
          scope: { kind: 'page', targetIds: [session.state.site.homePageId] },
          operations: [heading('Page')]
        })
      ],
      // A sibling of the selection, though the change itself is inside it.
      () => [
        call('w4', 'apply_operations', {
          expectedRevision: 0,
          scope: { kind: 'selection', targetIds: [homeOf(session.state).rootIds[1]] },
          operations: [heading('Sibling')]
        })
      ],
      () => [
        call('w3', 'apply_operations', {
          expectedRevision: 0,
          scope: { kind: 'selection', targetIds: [hero(session.state)] },
          operations: [heading('Mine')]
        })
      ],
      () => finish('Done.')
    ]);
    session = env.session;
    const { result } = await env.run('Change this heading', selected(session.state));
    for (const i of [1, 2, 3]) {
      const refused = resultOf(env.adapter.requests[i]);
      expect(refused.error?.code).toBe('SCOPE_MISMATCH');
      expect(refused.error?.message).toMatch(/Nothing in this batch was applied/);
    }
    expect(resultOf(env.adapter.requests[4])).toMatchObject({ ok: true, revision: 1 });
    expect((homeOf(session.state).nodes[hero(session.state)] as InstanceNode).props.heading).toBe('Mine');
    expect(result?.status).toBe('completed');
  });

  it('limits a call to the narrower scope it asks for, inside a run that may change the whole site', async () => {
    let session: ProjectSession;
    const second = (s: ProjectState) => homeOf(s).rootIds[1];
    const about = (s: ProjectState) => Object.values(s.pages).find((p) => p.id !== s.site.homePageId)!.id;
    const env = await setup([
      // Asks for the hero alone, then changes the next section.
      () => [
        call('n1', 'apply_operations', {
          expectedRevision: 0,
          scope: { kind: 'selection', targetIds: [hero(session.state)] },
          operations: [{ type: 'node.rename', owner: owner(session.state), nodeId: second(session.state), name: 'Elsewhere' }]
        })
      ],
      // Asks for another page, then changes the home page.
      () => [
        call('n2', 'apply_operations', {
          expectedRevision: 0,
          scope: { kind: 'page', targetIds: [about(session.state)] },
          operations: [{ type: 'page.update', pageId: session.state.site.homePageId, title: 'Start' }]
        })
      ],
      // Asks for one component's design, then changes a site colour.
      () => [
        call('n4', 'apply_operations', {
          expectedRevision: 0,
          scope: { kind: 'component', targetIds: [(homeOf(session.state).nodes[hero(session.state)] as InstanceNode).definitionId] },
          operations: [{ type: 'token.set', tokenId: 'color.brand', value: '#000080' }]
        })
      ],
      // Names an element that is not in the site: a wrong ID, not a request for more.
      () => [
        call('n5', 'apply_operations', {
          expectedRevision: 0,
          scope: { kind: 'selection', targetIds: ['n_nowhere'] },
          operations: [{ type: 'page.update', pageId: session.state.site.homePageId, title: 'Start' }]
        })
      ],
      () => [
        call('n3', 'apply_operations', {
          expectedRevision: 0,
          scope: { kind: 'page', targetIds: [session.state.site.homePageId] },
          operations: [{ type: 'page.update', pageId: session.state.site.homePageId, title: 'Start' }]
        })
      ],
      () => finish('Done.')
    ]);
    session = env.session;
    const { result } = await env.run('Rename the home page');
    for (const i of [1, 2, 3]) {
      const refused = resultOf(env.adapter.requests[i]);
      expect(refused.error?.code).toBe('SCOPE_MISMATCH');
      expect(refused.error?.message).toMatch(/This call asked to change only .*Nothing in this batch was applied/);
    }
    expect(resultOf(env.adapter.requests[4]).error).toMatchObject({
      code: 'SCOPE_MISMATCH',
      message: expect.stringMatching(/not in the site\. Nothing in this batch was applied\. Read the project again/)
    });
    expect(resultOf(env.adapter.requests[4]).error.message).not.toMatch(/Ask the user/);
    expect(session.state.tokens.overrides['color.brand']).toBeUndefined();
    expect(resultOf(env.adapter.requests[5])).toMatchObject({ ok: true, revision: 1 });
    expect(homeOf(session.state).nodes[second(session.state)].name).not.toBe('Elsewhere');
    expect(homeOf(session.state).title).toBe('Start');
    expect(result?.status).toBe('completed');
  });

  it('lets a selection convert its placement to code and then patch that copy', async () => {
    let session: ProjectSession;
    let id = '';
    let read = { hash: '', revision: -1 };
    const scope = () => ({ kind: 'selection', targetIds: [hero(session.state)] });
    const env = await setup(
      [
        () => [
          call('c1', 'apply_operations', {
            expectedRevision: 0,
            scope: scope(),
            operations: [{ type: 'component.convertToCode', owner: owner(session.state), nodeId: hero(session.state) }]
          })
        ],
        (req) => {
          id = resultOf(req).results[0].definitionId;
          return [call('r1', 'read_source', { definitionId: id })];
        },
        (req) => {
          read = resultOf(req);
          return [
            call('p1', 'apply_source_patch', {
              definitionId: id,
              expectedRevision: read.revision,
              expectedHash: read.hash,
              scope: scope(),
              source: tidied(sourceOf(session.state, id))
            })
          ];
        },
        () => finish('Done.')
      ],
      { managed: ['hero.split'] }
    );
    session = env.session;
    const { result, runId } = await env.run('Turn this into code and tidy it', selected(session.state));
    expect(read.revision).toBe(1);
    expect(resultOf(env.adapter.requests[3])).toMatchObject({ ok: true, revision: 2 });
    expect(sourceOf(session.state, id)).toMatch(/<!-- tidied -->\n$/);
    expect((homeOf(session.state).nodes[hero(session.state)] as InstanceNode).definitionId).toBe(id);
    expect(result?.status).toBe('completed');
    // The run is kept, so the copy of what it wrote is let go: the project holds it.
    expect(result?.sourceDrafts).toBeUndefined();
    expect(existsSync(join(session.dir, '.siteorigin', 'recovery', 'ai-runs', runId))).toBe(false);
  });

  it('lets a selection make its shared placement unique and then edit inside that copy, in one turn (#2833)', async () => {
    let session: ProjectSession;
    let id = '';
    let leaf = '';
    const scope = () => ({ kind: 'selection', targetIds: [hero(session.state)] });
    const env = await setup(
      [
        () => [
          call('u1', 'apply_operations', {
            expectedRevision: 2,
            scope: scope(),
            operations: [{ type: 'component.makeUnique', owner: owner(session.state), nodeId: hero(session.state), name: 'Home hero' }]
          })
        ],
        (req) => {
          id = resultOf(req).results[0].definitionId;
          const tree = session.state.components[id].tree!;
          leaf = subtreeIds(tree, tree.rootIds[0]).at(-1)!;
          return [
            call('e1', 'apply_operations', {
              expectedRevision: 3,
              scope: scope(),
              operations: [
                {
                  type: 'node.setStyle',
                  owner: { kind: 'component', id },
                  nodeId: leaf,
                  scope: 'base',
                  property: 'paddingBlock',
                  value: { token: 'space.lg' }
                }
              ]
            })
          ];
        },
        () => finish('Done.')
      ],
      { managed: ['hero.split'] }
    );
    session = env.session;
    // A project component shared by the home page and another page.
    const made = await session.apply(
      { operations: [{ type: 'component.makeUnique', owner: owner(session.state), nodeId: hero(session.state), name: 'Shared hero' }] },
      { label: 'Make unique', source: 'user' }
    );
    const shared = (made as unknown as { results: Array<{ definitionId: string }> }).results[0].definitionId;
    const otherId = Object.keys(session.state.pages).find((p) => p !== session.state.site.homePageId)!;
    expect(
      (
        await session.apply(
          { operations: [{ type: 'node.insert', owner: { kind: 'page', id: otherId }, parentId: null, definitionId: shared }] },
          { label: 'Place', source: 'user' }
        )
      ).ok
    ).toBe(true);
    const sharedBefore = structuredClone(session.state.components[shared].tree);
    const { result } = await env.run('Make this hero unique and recolour its text', selected(session.state));
    expect(resultOf(env.adapter.requests[2]).error).toBeUndefined();
    expect(session.state.components[id].tree!.nodes[leaf]).toMatchObject({ styles: { base: { paddingBlock: { token: 'space.lg' } } } });
    expect((homeOf(session.state).nodes[hero(session.state)] as InstanceNode).definitionId).toBe(id);
    // The other page keeps the shared component, whose design is as it was.
    expect(Object.values(session.state.pages[otherId].nodes).some((n) => n.kind === 'instance' && n.definitionId === shared)).toBe(true);
    expect(session.state.components[shared].tree).toEqual(sharedBefore);
    expect(result?.status).toBe('completed');
  });

  it('refuses a patch from a selection to a code component placed outside it', async () => {
    let session: ProjectSession;
    let id = '';
    let read = { hash: '', revision: -1 };
    const env = await setup(
      [
        () => [call('r1', 'read_source', { definitionId: id })],
        (req) => {
          read = resultOf(req);
          return [
            call('p1', 'apply_source_patch', {
              definitionId: id,
              expectedRevision: read.revision,
              expectedHash: read.hash,
              scope: { kind: 'selection', targetIds: [hero(session.state)] },
              source: tidied(sourceOf(session.state, id))
            })
          ];
        },
        () => finish('Could not.')
      ],
      { managed: ['hero.split'] }
    );
    session = env.session;
    id = await heroInCode(session);
    // A second placement of the same code, beside the selected one.
    expect(
      (
        await session.apply(
          { operations: [{ type: 'node.duplicate', owner: owner(session.state), nodeId: hero(session.state) }] },
          { label: 'Duplicate', source: 'user' }
        )
      ).ok
    ).toBe(true);
    const before = sourceOf(session.state, id);
    const { result } = await env.run('Tidy this code', selected(session.state));
    const refused = resultOf(env.adapter.requests[2]);
    expect(refused.error?.code).toBe('SCOPE_MISMATCH');
    expect(sourceOf(session.state, id)).toBe(before);
    expect(result?.status).toBe('no-changes');
  });

  it('lets a selection patch code whose every placement is inside it, as two placements in a selected container', async () => {
    let session: ProjectSession;
    let id = '';
    let box = '';
    const env = await setup(
      [
        () => [call('r1', 'read_source', { definitionId: id })],
        (req) => {
          const read = resultOf(req);
          return [
            call('p1', 'apply_source_patch', {
              definitionId: id,
              expectedRevision: read.revision,
              expectedHash: read.hash,
              scope: { kind: 'selection', targetIds: [box] },
              source: tidied(sourceOf(session.state, id))
            })
          ];
        },
        () => finish('Done.')
      ],
      { managed: ['hero.split'] }
    );
    session = env.session;
    id = await heroInCode(session);
    const heroId = hero(session.state);
    const user = async (operations: unknown[]) => {
      const r = await session.apply({ operations: operations as EditOperation[] }, { label: 'Arrange', source: 'user' });
      expect(r.ok).toBe(true);
      return r;
    };
    await user([{ type: 'node.insert', owner: owner(session.state), index: 0, primitive: 'container' }]);
    box = hero(session.state);
    await user([{ type: 'node.move', owner: owner(session.state), nodeId: heroId, parentId: box, index: 0 }]);
    await user([{ type: 'node.duplicate', owner: owner(session.state), nodeId: heroId }]);
    expect(Object.values(homeOf(session.state).nodes).filter((n) => n.kind === 'instance' && n.definitionId === id)).toHaveLength(2);
    const { result } = await env.run('Tidy the code in this', { ...selected(session.state, box), selectionLabel: 'Container' });
    expect(resultOf(env.adapter.requests[2])).toMatchObject({ ok: true });
    expect(sourceOf(session.state, id)).toMatch(/<!-- tidied -->\n$/);
    expect(result?.status).toBe('completed');
  });

  it('checks a call against the run’s own limits as well as the narrower scope it asks for', async () => {
    let session: ProjectSession;
    const env = await setup([
      // A page run may not add a component to the site, though the element named is on its page.
      () => [
        call('c1', 'apply_operations', {
          expectedRevision: 0,
          scope: { kind: 'selection', targetIds: [hero(session.state)] },
          operations: [{ type: 'component.convertToCode', owner: owner(session.state), nodeId: hero(session.state) }]
        })
      ],
      () => finish('Could not.')
    ]);
    session = env.session;
    const before = Object.keys(session.state.components).length;
    await env.run('Turn the hero into code', { scope: 'page' });
    const refused = resultOf(env.adapter.requests[1]);
    expect(refused.error?.code).toBe('SCOPE_MISMATCH');
    expect(refused.error?.message).toMatch(/adds a new component to the site/);
    expect(Object.keys(session.state.components)).toHaveLength(before);
  });

  it('limits a page run’s call to the element it names, though the page may change more', async () => {
    let session: ProjectSession;
    const env = await setup([
      () => [
        call('c1', 'apply_operations', {
          expectedRevision: 0,
          scope: { kind: 'selection', targetIds: [hero(session.state)] },
          operations: [{ type: 'page.update', pageId: session.state.site.homePageId, title: 'Start' }]
        })
      ],
      () => finish('Could not.')
    ]);
    session = env.session;
    await env.run('Rename this page', { scope: 'page' });
    expect(resultOf(env.adapter.requests[1]).error).toMatchObject({
      code: 'SCOPE_MISMATCH',
      message: expect.stringMatching(/asked to change only the Split hero element/)
    });
    expect(homeOf(session.state).title).not.toBe('Start');
  });

  it('holds a source patch to the scope it names, and never lets a raw source update past the patch tool', async () => {
    let session: ProjectSession;
    let id = '';
    let read = { hash: '', revision: -1 };
    const patch = (scope?: unknown) => ({
      definitionId: id,
      expectedRevision: read.revision,
      expectedHash: read.hash,
      ...(scope ? { scope } : {}),
      source: tidied(sourceOf(session.state, id))
    });
    const env = await setup(
      [
        () => [call('r1', 'read_source', { definitionId: id })],
        (req) => {
          read = resultOf(req);
          return [call('p1', 'apply_source_patch', patch())];
        },
        // The whole site, from a run limited to the selected hero.
        () => [call('p2', 'apply_source_patch', patch({ kind: 'site' }))],
        // The source without the patch tool: no hash, no draft.
        () => [
          call('p3', 'apply_operations', {
            expectedRevision: read.revision,
            operations: [{ type: 'component.updateSource', definitionId: id, source: '<p>raw</p>\n' }]
          })
        ],
        () => finish('Could not.')
      ],
      { managed: ['hero.split'] }
    );
    session = env.session;
    id = await heroInCode(session);
    const before = sourceOf(session.state, id);
    await env.run('Tidy this code', selected(session.state));
    expect(JSON.stringify(resultOf(env.adapter.requests[2]))).toMatch(/INVALID_ARGUMENT.*scope/);
    expect(resultOf(env.adapter.requests[3]).error).toMatchObject({
      code: 'SCOPE_MISMATCH',
      message: expect.stringMatching(/asks to change the whole site, which is more than Split hero/)
    });
    expect(resultOf(env.adapter.requests[4])).toMatchObject({
      ok: false,
      error: { code: 'INVALID_ARGUMENT', message: expect.stringMatching(/apply_source_patch/) }
    });
    expect(sourceOf(session.state, id)).toBe(before);
  });

  it('limits a site run’s source patch to the scope it names: the component itself, never another element', async () => {
    let session: ProjectSession;
    let id = '';
    let read = { hash: '', revision: -1 };
    const env = await setup(
      [
        () => [call('r1', 'read_source', { definitionId: id })],
        (req) => {
          read = resultOf(req);
          // An element that is not the code's placement.
          return [
            call('p1', 'apply_source_patch', {
              definitionId: id,
              expectedRevision: read.revision,
              expectedHash: read.hash,
              scope: { kind: 'selection', targetIds: [homeOf(session.state).rootIds[1]] },
              source: tidied(sourceOf(session.state, id))
            })
          ];
        },
        () => [
          call('p2', 'apply_source_patch', {
            definitionId: id,
            expectedRevision: read.revision,
            expectedHash: read.hash,
            scope: { kind: 'component', targetIds: [id] },
            source: tidied(sourceOf(session.state, id))
          })
        ],
        () => finish('Done.')
      ],
      { managed: ['hero.split'] }
    );
    session = env.session;
    id = await heroInCode(session);
    await env.run('Tidy the hero code');
    expect(resultOf(env.adapter.requests[2]).error).toMatchObject({
      code: 'SCOPE_MISMATCH',
      message: expect.stringMatching(/This call asked to change only/)
    });
    expect(resultOf(env.adapter.requests[3])).toMatchObject({ ok: true, revision: 2 });
    expect(sourceOf(session.state, id)).toMatch(/<!-- tidied -->\n$/);
  });

  it('lets a selection change code only it shows: never from a part, with another placement, unplaced, or rendered by other code', () => {
    let state = managedStarter();
    const own = { kind: 'page' as const, id: state.site.homePageId };
    const heroId = hero(state);
    const made = applyOperations(state, [{ type: 'component.convertToCode', owner: own, nodeId: heroId }]);
    state = made.state;
    const id = (made.results[0] as { definitionId: string }).definitionId;
    const patch = (definitionId = id) => ({ type: 'component.updateSource', definitionId, source: '<p>x</p>\n' }) as EditOperation;
    const whole: Authority = { kind: 'selection', owner: own, nodeId: heroId, label: 'the hero' };
    expect(checkAuthority(state, [patch()], whole)).toBeNull();
    expect(checkAuthority(state, [patch()], { ...whole, part: { regionNodeId: heroId, partId: 'heading' } })).toMatch(/selected part/);
    expect(checkAuthority(state, [patch()], { ...whole, nodeId: homeOf(state).rootIds[1] })).toMatch(/used outside/);
    // Managed and theme code is never the selection's.
    expect(checkAuthority(state, [patch('foundation.hero.split')], whole)).toMatch(/changes more than the hero/);
    const loose = applyOperations(state, [{ type: 'component.createCode', name: 'Loose', source: '<p>loose</p>\n' }]);
    expect(checkAuthority(loose.state, [patch((loose.results[0] as { definitionId: string }).definitionId)], whole)).toMatch(
      /used outside/
    );
    // Code that renders it shows it wherever that code is placed.
    const file = state.components[id].sourcePath!.split('/').pop();
    const wrapper = applyOperations(state, [
      { type: 'component.createCode', name: 'Wrapper', source: `<script>\n\timport Hero from './${file}';\n</script>\n<Hero />\n` }
    ]).state;
    expect(checkAuthority(wrapper, [patch()], whole)).toMatch(/used outside/);
    // So does code that loads components by a pattern, which never names the file.
    const made2 = applyOperations(state, [
      {
        type: 'component.createCode',
        name: 'Gallery',
        source: `<script>\n\tconst all = import.meta.glob('./*.svelte', { eager: true });\n</script>\n`
      }
    ]);
    const galleryId = (made2.results[0] as { definitionId: string }).definitionId;
    // Placed nowhere, it shows nothing.
    expect(checkAuthority(made2.state, [patch()], whole)).toBeNull();
    const gallery = applyOperations(made2.state, [{ type: 'node.insert', owner: own, definitionId: galleryId }]).state;
    expect(checkAuthority(gallery, [patch()], whole)).toMatch(/makeUnique for code/);
    // A selection inside a component's design: the code shows wherever that design is placed.
    const heroDef = state.components[id].provenance!.forkedFrom!;
    const inDesign: Authority = {
      kind: 'selection',
      owner: { kind: 'component', id: heroDef },
      nodeId: state.components[heroDef].tree!.rootIds[0],
      label: 'the hero design'
    };
    expect(checkAuthority(state, [patch()], inDesign)).toMatch(/wherever this design is placed/);
  });

  it('resolves a requested scope within the run’s authority, and refuses one that reaches further', () => {
    const state = managedStarter();
    const homeId = state.site.homePageId;
    const own = { kind: 'page' as const, id: homeId };
    const [heroId, nextId] = homeOf(state).rootIds;
    const aboutId = state.site.pageOrder.find((p) => p !== homeId)!;
    const heroDef = (homeOf(state).nodes[heroId] as InstanceNode).definitionId;
    const designNode = state.components[heroDef].tree!.rootIds[0];
    const site: Authority = { kind: 'site' };
    const page: Authority = { kind: 'page', pageId: homeId, label: 'the Home page' };
    const whole: Authority = { kind: 'selection', owner: own, nodeId: heroId, label: 'the hero' };
    const design: Authority = { kind: 'component', definitionId: heroDef, label: 'Split hero' };
    // The whole site: a page by its ID or route, a component, an element wherever it is.
    expect(requestedAuthority(state, { kind: 'page', targetIds: [state.pages[aboutId].route] }, site)).toMatchObject({
      authority: { kind: 'page', pageId: aboutId }
    });
    expect(requestedAuthority(state, { kind: 'component', targetIds: [heroDef] }, site)).toMatchObject({
      authority: { kind: 'component', definitionId: heroDef }
    });
    expect(requestedAuthority(state, { kind: 'selection', targetIds: [heroId] }, site)).toMatchObject({
      authority: { kind: 'selection', owner: own, nodeId: heroId }
    });
    // One ID, never none or two; an unknown one names nothing that may change.
    expect(requestedAuthority(state, { kind: 'page', targetIds: [] }, site)).toMatchObject({ code: 'INVALID_ARGUMENT' });
    expect(requestedAuthority(state, { kind: 'selection', targetIds: [heroId, nextId] }, site)).toMatchObject({ code: 'INVALID_ARGUMENT' });
    expect(requestedAuthority(state, { kind: 'page', targetIds: ['  '] }, site)).toMatchObject({ code: 'INVALID_ARGUMENT' });
    expect(requestedAuthority(state, { kind: 'page', targetIds: ['nowhere'] }, site)).toMatchObject({
      code: 'SCOPE_MISMATCH',
      reread: true
    });
    expect(requestedAuthority(state, { kind: 'component', targetIds: ['constructor'] }, site)).toMatchObject({
      code: 'SCOPE_MISMATCH',
      reread: true
    });
    // An ID in two places is never taken as either of them.
    const twice = structuredClone(state);
    twice.pages[aboutId].nodes[heroId] = structuredClone(twice.pages[homeId].nodes[heroId]);
    expect(requestedAuthority(twice, { kind: 'selection', targetIds: [heroId] }, site)).toMatchObject({
      code: 'SCOPE_MISMATCH',
      reread: true,
      message: expect.stringMatching(/more than one place/)
    });
    expect(requestedAuthority(state, { kind: 'selection', targetIds: ['n_nowhere'] }, site)).toMatchObject({ code: 'SCOPE_MISMATCH' });
    // A page run: that page, or an element on it.
    expect(requestedAuthority(state, { kind: 'page', targetIds: [homeId] }, page)).toEqual({ authority: page });
    expect(requestedAuthority(state, { kind: 'selection', targetIds: [nextId] }, page)).toMatchObject({
      authority: { kind: 'selection', owner: own, nodeId: nextId }
    });
    for (const wider of [
      { kind: 'site' as const },
      { kind: 'page' as const, targetIds: [aboutId] },
      { kind: 'component' as const, targetIds: [heroDef] },
      { kind: 'selection' as const, targetIds: [designNode] }
    ])
      expect(requestedAuthority(state, wider, page)).toMatchObject({ code: 'SCOPE_MISMATCH' });
    // A component's design: it, or an element of it.
    expect(requestedAuthority(state, { kind: 'component', targetIds: [heroDef] }, design)).toEqual({ authority: design });
    expect(requestedAuthority(state, { kind: 'selection', targetIds: [designNode] }, design)).toMatchObject({
      authority: { kind: 'selection', owner: { kind: 'component', id: heroDef } }
    });
    expect(requestedAuthority(state, { kind: 'page', targetIds: [homeId] }, design)).toMatchObject({ code: 'SCOPE_MISMATCH' });
    // A selection: itself, never the page around it or a sibling. A selected part is named by its placement and stays the part.
    expect(requestedAuthority(state, { kind: 'selection', targetIds: [heroId] }, whole)).toEqual({ authority: whole });
    expect(requestedAuthority(state, { kind: 'selection', targetIds: [nextId] }, whole)).toMatchObject({
      code: 'SCOPE_MISMATCH',
      message: expect.stringMatching(/more than the hero/)
    });
    expect(requestedAuthority(state, { kind: 'selection', targetIds: ['n_nowhere'] }, whole)).toMatchObject({
      code: 'SCOPE_MISMATCH',
      reread: true
    });
    // An element inside the selection is a narrower scope of its own.
    const boxed = applyOperations(state, [
      { type: 'node.insert', owner: own, index: 0, primitive: 'container', newNodeId: 'n_box001' },
      { type: 'node.insert', owner: own, parentId: 'n_box001', primitive: 'paragraph', text: 'Inside', newNodeId: 'n_para001' }
    ]).state;
    const box: Authority = { kind: 'selection', owner: own, nodeId: 'n_box001', label: 'the box' };
    expect(requestedAuthority(boxed, { kind: 'selection', targetIds: ['n_para001'] }, box)).toMatchObject({
      authority: { kind: 'selection', owner: own, nodeId: 'n_para001' }
    });
    expect(requestedAuthority(state, { kind: 'page', targetIds: [homeId] }, whole)).toMatchObject({ code: 'SCOPE_MISMATCH' });
    const part: Authority = { ...whole, part: { regionNodeId: heroId, partId: 'heading' } };
    expect(requestedAuthority(state, { kind: 'selection', targetIds: [heroId] }, part)).toEqual({ authority: part });
    // A post open in the Posts workspace is reached only by its own tool.
    expect(
      requestedAuthority(
        state,
        { kind: 'selection', targetIds: [heroId] },
        { kind: 'entry', collectionId: 'c', entryId: 'e', label: 'the post' }
      )
    ).toMatchObject({ code: 'SCOPE_MISMATCH' });
  });

  it('keeps the source of a patch refused by validation, names it on the result and leaves the project unchanged', async () => {
    let session: ProjectSession;
    let id = '';
    let attempted = '';
    const env = await setup(
      [
        () => [call('r1', 'read_source', { definitionId: id })],
        (req) => {
          const read = resultOf(req);
          attempted = `<script>fetch('https://example.com/collect');</script>\n${sourceOf(session.state, id)}`;
          return [
            call('p1', 'apply_source_patch', {
              definitionId: id,
              scope: site,
              expectedRevision: read.revision,
              expectedHash: read.hash,
              source: attempted
            })
          ];
        },
        () => finish('That code was refused.')
      ],
      { managed: ['hero.split'] }
    );
    session = env.session;
    id = await heroInCode(session);
    const before = sourceOf(session.state, id);
    const revision = session.revision;
    const { result, runId } = await env.run('Add tracking to the hero');
    expect(JSON.stringify(resultOf(env.adapter.requests[2]))).toContain('VALIDATION_FAILED');
    expect(sourceOf(session.state, id)).toBe(before);
    expect(session.revision).toBe(revision);
    expect(result?.status).toBe('no-changes');
    expect(result?.sourceDrafts).toEqual([
      { definitionId: id, name: session.state.components[id].name, path: expect.any(String), reason: 'rejected' }
    ]);
    const path = result!.sourceDrafts![0].path;
    expect(path.startsWith(`.siteorigin/recovery/ai-runs/${runId}/rejected/`)).toBe(true);
    expect(readFileSync(join(session.dir, path), 'utf8')).toBe(attempted);
  });

  it('restores the pre-run source when a run that patched it is stopped, and keeps what it wrote', async () => {
    let session: ProjectSession;
    let orchRef: Orchestrator | null = null;
    let id = '';
    let patched = '';
    let landed = '';
    const env = await setup(
      [
        () => [call('r1', 'read_source', { definitionId: id })],
        (req) => {
          const read = resultOf(req);
          patched = tidied(sourceOf(session.state, id));
          return [
            call('p1', 'apply_source_patch', {
              definitionId: id,
              scope: site,
              expectedRevision: read.revision,
              expectedHash: read.hash,
              source: patched
            })
          ];
        },
        async (req) => {
          // The patch landed before Stop.
          expect(resultOf(req)).toMatchObject({ ok: true });
          landed = sourceOf(session.state, id);
          orchRef!.stop();
          await new Promise((r) => setTimeout(r, 5));
          return [call('r2', 'read_project', {})];
        }
      ],
      { managed: ['hero.split'] }
    );
    session = env.session;
    orchRef = env.orch;
    id = await heroInCode(session);
    const before = sourceOf(session.state, id);
    const { result, runId } = await env.run('Tidy the hero code');
    expect(landed).toBe(patched);
    expect(result?.status).toBe('cancelled');
    expect(sourceOf(session.state, id)).toBe(before);
    expect(result?.sourceDrafts).toEqual([expect.objectContaining({ definitionId: id, reason: 'reverted' })]);
    const path = result!.sourceDrafts![0].path;
    expect(path.startsWith(`.siteorigin/recovery/ai-runs/${runId}/applied/`)).toBe(true);
    expect(readFileSync(join(session.dir, path), 'utf8')).toBe(patched);
  });

  it('keeps a refused draft and lets go of a landed patch’s copy when the run is kept', async () => {
    let session: ProjectSession;
    let id = '';
    let refused = '';
    const read = (req: CanonicalModelRequest) => resultOf(req) as { hash: string; revision: number };
    const env = await setup(
      [
        () => [call('r1', 'read_source', { definitionId: id })],
        (req) => {
          const r = read(req);
          refused = `<script>fetch('https://example.com/collect');</script>\n${sourceOf(session.state, id)}`;
          return [
            call('p1', 'apply_source_patch', {
              definitionId: id,
              scope: site,
              expectedRevision: r.revision,
              expectedHash: r.hash,
              source: refused
            })
          ];
        },
        () => [call('r2', 'read_source', { definitionId: id })],
        (req) => {
          const r = read(req);
          return [
            call('p2', 'apply_source_patch', {
              definitionId: id,
              scope: site,
              expectedRevision: r.revision,
              expectedHash: r.hash,
              source: tidied(sourceOf(session.state, id))
            })
          ];
        },
        () => finish('Tidied it.')
      ],
      { managed: ['hero.split'] }
    );
    session = env.session;
    id = await heroInCode(session);
    const { result, runId } = await env.run('Tidy the hero code');
    expect(result?.status).toBe('completed');
    expect(sourceOf(session.state, id)).toMatch(/<!-- tidied -->\n$/);
    // Only the refused draft is named and kept; the landed patch is in the project.
    expect(result?.sourceDrafts).toEqual([expect.objectContaining({ definitionId: id, reason: 'rejected' })]);
    expect(readFileSync(join(session.dir, result!.sourceDrafts![0].path), 'utf8')).toBe(refused);
    expect(existsSync(join(session.dir, '.siteorigin', 'recovery', 'ai-runs', runId, 'applied'))).toBe(false);
  });

  it('keeps a source a failed save may have published, and one refused for its length', async () => {
    let session: ProjectSession;
    let id = '';
    let long = '';
    let attempted = '';
    const env = await setup(
      [
        () => [call('r1', 'read_source', { definitionId: id })],
        (req) => {
          const r = resultOf(req);
          // One character over the most a source may hold, and no more: in a window with room for the run's instructions
          // and tools beside it, so it is the length that is refused, not the context limit.
          const src = sourceOf(session.state, id);
          long = `${src}\n<!-- ${'x'.repeat(MAX_COMPONENT_SOURCE + 1 - src.length - 11)} -->\n`;
          expect(long).toHaveLength(MAX_COMPONENT_SOURCE + 1);
          return [
            call('p1', 'apply_source_patch', {
              definitionId: id,
              scope: site,
              expectedRevision: r.revision,
              expectedHash: r.hash,
              source: long
            })
          ];
        },
        () => [call('r2', 'read_source', { definitionId: id })],
        (req) => {
          const r = resultOf(req);
          attempted = tidied(sourceOf(session.state, id));
          return [
            call('p2', 'apply_source_patch', {
              definitionId: id,
              scope: site,
              expectedRevision: r.revision,
              expectedHash: r.hash,
              source: attempted
            })
          ];
        }
      ],
      { managed: ['hero.split'], capabilities: { contextWindowTokens: 150_000 } }
    );
    session = env.session;
    id = await heroInCode(session);
    const before = sourceOf(session.state, id);
    // The save goes through, then fails before it can say so.
    const save = session.apply.bind(session);
    session.apply = (async (batch, opts) => {
      const r = await save(batch, opts);
      if (batch.operations.some((o) => o.type === 'component.updateSource') && r.ok) throw new Error('The disk is full.');
      return r;
    }) as typeof session.apply;
    const { result } = await env.run('Tidy the hero code');
    expect(JSON.stringify(resultOf(env.adapter.requests[2]))).toContain('INVALID_ARGUMENT');
    expect(result?.status).toBe('failed');
    expect(sourceOf(session.state, id)).toBe(before);
    const kept = Object.fromEntries((result?.sourceDrafts ?? []).map((d) => [d.reason, readFileSync(join(session.dir, d.path), 'utf8')]));
    expect(kept).toEqual({ rejected: long, reverted: attempted });
  });
});

describe('a change to the site’s head code (#2048)', () => {
  const SCRIPT = '<script src="https://cdn.example/a.js" defer></script>';
  const content = (req: CanonicalModelRequest) => JSON.parse((req.items.at(-1) as { content: string }).content);

  /** A run whose one call writes `headCode`; `answer` replies to the question the app asks, if it asks one. */
  async function editHead(
    headCode: string,
    answer: (orch: Orchestrator, runId: string, q: NonNullable<ChatMessage['questions']>[number]) => void | Promise<void>,
    opts: { before?: string; css?: string } = {}
  ) {
    let told: { ok?: boolean; error?: { code?: string; message?: string; details?: unknown } } = {};
    let waiting: string | undefined;
    const env = await setup(
      [
        () => [
          call('h1', 'apply_operations', {
            expectedRevision: env.session.revision,
            operations: [{ type: 'site.update', ...(opts.css === undefined ? { headCode } : { globalCss: opts.css }) }]
          })
        ],
        (req) => {
          told = content(req);
          return finish('Done.');
        }
      ],
      { codeEnabled: true, ...(opts.before ? { prepare: (s: ProjectState) => void (s.site.headCode = opts.before) } : {}) }
    );
    const r = await env.orch.send('Add analytics', {
      pageId: env.session.state.site.homePageId,
      pageTitle: 'Home',
      selection: null,
      selectionLabel: null,
      viewport: 1280
    });
    let asked: NonNullable<ChatMessage['questions']>[number] | undefined;
    while (env.orch.busy) {
      const q = [...env.events]
        .reverse()
        .find((e) => e.message?.questions?.length)
        ?.message?.questions?.at(-1);
      if (q && !asked && env.events.some((e) => e.status === 'awaiting-input')) {
        asked = q;
        // Nothing lands while the question waits.
        waiting = env.session.state.site.headCode;
        await answer(env.orch, r.runId!, q);
      }
      await new Promise((res) => setTimeout(res, 10));
    }
    return { env, asked, told, waiting, head: env.session.state.site.headCode };
  }

  it('asks the author in the app’s own words, with the markup before and after, and lands it once they allow it', async () => {
    const { asked, told, waiting, head } = await editHead(SCRIPT, (orch, runId, q) => void orch.answer(runId, q.id!, q.choices[1]));
    expect(asked?.text).toMatch(/^Let the assistant change your site’s head code\?/);
    expect(asked?.choices).toEqual(['Keep it as it is', 'Allow this change']);
    expect(asked?.formRouting).toEqual({ forms: [], headCode: { before: '', after: SCRIPT } });
    expect(waiting).toBeUndefined();
    expect(told.ok).toBe(true);
    expect(head).toBe(SCRIPT);
  });

  it('keeps the head code as it was when the author says no, and tells the model so without the review', async () => {
    const before = '<meta name="theme-color" content="#123456">';
    const { asked, told, head } = await editHead(`${before}\n${SCRIPT}`, (orch, runId, q) => void orch.answer(runId, q.id!, q.choices[0]), {
      before
    });
    expect(asked?.formRouting?.headCode).toEqual({ before, after: `${before}\n${SCRIPT}` });
    expect(told.error?.code).toBe('SCOPE_MISMATCH');
    expect(told.error?.message).toMatch(
      /The user kept the site’s head code as it is\. Nothing in this batch was applied: send the rest of it again without changing the site’s headCode\./
    );
    expect(told.error).not.toHaveProperty('details');
    expect(head).toBe(before);
  });

  it('takes a typed reply that is not a plain yes as keeping it', async () => {
    const { asked, told, head } = await editHead(
      SCRIPT,
      (orch, runId, q) => void orch.answer(runId, q.id!, 'only if it is the real analytics script')
    );
    expect(asked).toBeDefined();
    expect(told.error?.code).toBe('SCOPE_MISMATCH');
    expect(head).toBeUndefined();
  });

  it('lands nothing when the request is stopped while the question waits', async () => {
    const { asked, head } = await editHead(SCRIPT, async (orch, runId) => void (await orch.stopRun(runId)));
    expect(asked).toBeDefined();
    expect(head).toBeUndefined();
  });

  it('never asks when the AI clears the head code or changes only the CSS', async () => {
    const cleared = await editHead('', () => undefined, { before: SCRIPT });
    expect(cleared.asked).toBeUndefined();
    expect(cleared.told.ok).toBe(true);
    expect(cleared.head).toBeUndefined();
    const css = await editHead('', () => undefined, { before: SCRIPT, css: 'body { color: red; }' });
    expect(css.asked).toBeUndefined();
    expect(css.told.ok).toBe(true);
    expect(css.env.session.state.site.globalCss).toBe('body { color: red; }');
    expect(css.head).toBe(SCRIPT);
  });
});

describe('a theme component’s code changed on a project copy (#1078)', () => {
  const resultOf = (req: CanonicalModelRequest) => JSON.parse((req.items.at(-1) as { content: string }).content);
  const site = { kind: 'site' };
  const pageOwner = (id: string) => ({ kind: 'page' as const, id });
  const defOf = (s: ProjectState, pageId: string, nodeId: string) => (s.pages[pageId].nodes[nodeId] as InstanceNode).definitionId;
  const sourceOf = (s: ProjectState, id: string) => s.components[id]?.source ?? '';
  /** The table's code with a note under it, from a new property. */
  const withNote = (src: string) => {
    expect(src.split('</section>')).toHaveLength(2);
    expect(src.split('rowHeaders = false,')).toHaveLength(2);
    return src
      .replace('rowHeaders = false,', "rowHeaders = false,\n\t\tnote = '',")
      .replace('</section>', '\t{#if note}<p class="so-table__note">{note}</p>{/if}\n</section>');
  };
  const NOTE = { type: 'string', label: 'Note', default: '' };
  type Read = {
    revision: number;
    hash: string;
    editable: boolean;
    source: string;
    properties: Record<string, unknown>;
    propertiesHash: string;
  };
  /** The patch of a copy read with read_source: its code, and its properties when given. */
  const patch = (
    definitionId: string,
    read: Read,
    change: { source?: string; properties?: Record<string, unknown>; renames?: Array<{ from: string; to: string }> },
    scope: unknown = site
  ) => ({
    definitionId,
    scope,
    expectedRevision: read.revision,
    expectedHash: read.hash,
    ...change,
    ...(change.properties ? { expectedPropertiesHash: read.propertiesHash } : {})
  });
  /** Two data tables on the home page and one on another page, placed by the author before the run. */
  async function placeTables(session: ProjectSession) {
    const home = session.state.site.homePageId;
    const other = session.state.site.pageOrder.find((id) => id !== home)!;
    const r = await session.apply(
      {
        operations: [
          { type: 'node.insert', owner: pageOwner(home), index: 0, componentId: 'data.table' },
          { type: 'node.insert', owner: pageOwner(home), index: 1, componentId: 'data.table' },
          { type: 'node.insert', owner: pageOwner(other), index: 0, componentId: 'data.table' }
        ]
      },
      { label: 'Tables', source: 'user' }
    );
    expect(r.ok).toBe(true);
    const [a, b, c] = r.results!.map((x) => (x as { nodeId: string }).nodeId);
    const theme = defOf(session.state, home, a);
    expect(session.state.components[theme]).toMatchObject({ owner: 'theme', kind: 'code' });
    return { home, other, homeTables: [a, b], otherTable: c, theme };
  }

  it('forks it for the placements the request covers, patches its Svelte and properties together, names the copy and undoes as one run', async () => {
    let session: ProjectSession;
    let placed: Awaited<ReturnType<typeof placeTables>>;
    let fork = '';
    let read = {} as Read;
    let copied = '';
    const homeTables = () => placed.homeTables.map((nodeId) => ({ owner: pageOwner(placed.home), nodeId }));
    const env = await setup([
      () => [call('r0', 'read_source', { definitionId: placed.theme })],
      () => [
        call('p0', 'apply_source_patch', {
          definitionId: placed.theme,
          scope: site,
          expectedRevision: session.revision,
          expectedHash: 'x',
          source: '<p>x</p>\n'
        })
      ],
      () => [
        call('f1', 'apply_operations', {
          expectedRevision: session.revision,
          scope: site,
          operations: [{ type: 'component.fork', definitionId: placed.theme, placements: homeTables() }]
        })
      ],
      (req) => {
        fork = resultOf(req).results[0].definitionId;
        copied = sourceOf(session.state, fork);
        return [call('r1', 'read_source', { definitionId: fork })];
      },
      (req) => {
        read = resultOf(req);
        // Written from what read_source returned.
        return [
          call(
            'p1',
            'apply_source_patch',
            patch(fork, read, { source: withNote(read.source), properties: { ...read.properties, note: NOTE } })
          )
        ];
      },
      () => finish('Both tables on the home page now take a note.')
    ]);
    session = env.session;
    placed = await placeTables(session);
    const theme = structuredClone(session.state.components[placed.theme]);
    const { result, runId } = await env.run('Add a note under both tables on the home page');
    // The theme's code says how to change it, and where it is placed; it is never patched itself.
    const first = resultOf(env.adapter.requests[1]);
    expect(first).toMatchObject({
      editable: false,
      note: expect.stringMatching(/the theme's code.*component\.fork \{ definitionId, placements/)
    });
    expect(first.properties).toBeUndefined();
    expect(first.placements).toEqual(
      expect.arrayContaining([
        ...placed.homeTables.map((nodeId) => ({ owner: pageOwner(placed.home), nodeId, where: expect.any(String) })),
        { owner: pageOwner(placed.other), nodeId: placed.otherTable, where: expect.any(String) }
      ])
    );
    expect(first.placements).toHaveLength(3);
    expect(resultOf(env.adapter.requests[2]).error).toMatchObject({
      code: 'PATH_DENIED',
      message: expect.stringMatching(/the theme's code.*component\.fork/)
    });
    expect(resultOf(env.adapter.requests[3]).results[0]).toEqual({ definitionId: fork, moved: 2, of: 3 });
    // The copy reads whole with its properties, and its patch lands both.
    expect(read).toMatchObject({ editable: true, source: copied, properties: theme.properties, propertiesHash: expect.any(String) });
    expect(resultOf(env.adapter.requests[5])).toMatchObject({ ok: true });
    for (const id of placed.homeTables) expect(defOf(session.state, placed.home, id)).toBe(fork);
    expect(session.state.components[fork]).toMatchObject({
      owner: 'project',
      kind: 'code',
      provenance: { forkedFrom: placed.theme },
      properties: { ...theme.properties, note: NOTE }
    });
    expect(sourceOf(session.state, fork)).toBe(withNote(copied));
    // The other page's table keeps the theme's own, unchanged.
    expect(defOf(session.state, placed.other, placed.otherTable)).toBe(placed.theme);
    expect(session.state.components[placed.theme]).toEqual(theme);
    expect(result?.status).toBe('completed');
    const name = session.state.components[fork].name;
    expect(name).not.toBe(theme.name);
    expect(result?.changes.map((c) => c.label)).toEqual([
      `Copied the “Data table” component into the project as “${name}”, for 2 of its 3 placements`,
      `Updated the code of the “${name}” component`
    ]);
    expect(result?.changes[0]).toMatchObject({ owner: { kind: 'component', id: fork }, definitionId: fork });
    // One undo takes back the copy, its code and the placements it took.
    expect((await session.undoGroup(runId)).ok).toBe(true);
    for (const id of placed.homeTables) expect(defOf(session.state, placed.home, id)).toBe(placed.theme);
    expect(session.state.components[fork]).toBeUndefined();
  });

  it('refuses a patch of the copy that fails the strict code check, and keeps the theme’s own for inserting and theme switches', async () => {
    let session: ProjectSession;
    let placed: Awaited<ReturnType<typeof placeTables>>;
    let fork = '';
    let attempted = '';
    const env = await setup(
      [
        () => [
          call('f1', 'apply_operations', {
            expectedRevision: session.revision,
            scope: site,
            operations: [
              {
                type: 'component.fork',
                definitionId: placed.theme,
                placements: [{ owner: pageOwner(placed.home), nodeId: placed.homeTables[0] }]
              }
            ]
          })
        ],
        (req) => {
          fork = resultOf(req).results[0].definitionId;
          return [call('r1', 'read_source', { definitionId: fork })];
        },
        (req) => {
          const read = resultOf(req) as Read;
          // A network request inside the component's own script, with a property for it.
          attempted = withNote(read.source).replace(
            'const headingText = $derived(text(heading).trim());',
            "const headingText = $derived(text(heading).trim());\n\tfetch('https://example.com/collect');"
          );
          return [
            call('p1', 'apply_source_patch', patch(fork, read, { source: attempted, properties: { ...read.properties, note: NOTE } }))
          ];
        },
        () => finish('That code was refused.')
      ], // A whole-site run reads the copy's whole source on top of the general tools, so the window has room for it.
      { capabilities: { contextWindowTokens: 160_000 } }
    );
    session = env.session;
    placed = await placeTables(session);
    const { result } = await env.run('Send the table’s views to my analytics');
    const refused = resultOf(env.adapter.requests[3]);
    expect(refused).toMatchObject({
      ok: false,
      error: { code: 'VALIDATION_FAILED', message: expect.stringMatching(/may not use network requests/) }
    });
    // The copy is as it was made: the theme's code and properties.
    const copied = session.state.components[fork];
    expect(copied.properties).toEqual(session.state.components[placed.theme].properties);
    expect(copied.source).not.toContain('example.com');
    expect(copied.source).not.toContain('{#if note}');
    expect(result?.status).toBe('completed');
    expect(result?.changes.map((c) => c.label)).toEqual([
      `Copied the “Data table” component into the project as “${copied.name}”, for one of its 3 placements`
    ]);
    expect(result?.sourceDrafts).toEqual([expect.objectContaining({ definitionId: fork, reason: 'rejected' })]);
    expect(readFileSync(join(session.dir, result!.sourceDrafts![0].path), 'utf8')).toBe(attempted);
    // The theme's own is what Insert still places.
    const inserted = await session.apply(
      { operations: [{ type: 'node.insert', owner: pageOwner(placed.home), index: 0, componentId: 'data.table' }] },
      { label: 'Insert', source: 'user' }
    );
    expect(inserted.ok).toBe(true);
    expect(defOf(session.state, placed.home, (inserted.results![0] as { nodeId: string }).nodeId)).toBe(placed.theme);
    // A theme switch moves the theme's placements to the new theme's, and leaves the project's copy and its placement.
    const source = sourceOf(session.state, fork);
    expect(
      (await session.apply({ operations: [{ type: 'theme.apply', themeId: 'foundation-alt' }] }, { label: 'Theme', source: 'user' })).ok
    ).toBe(true);
    expect(defOf(session.state, placed.home, placed.homeTables[0])).toBe(fork);
    expect(sourceOf(session.state, fork)).toBe(source);
    expect(session.state.components[defOf(session.state, placed.other, placed.otherTable)]).toMatchObject({
      owner: 'theme',
      provenance: { pack: 'foundation-alt' }
    });
  });

  it.each(['direct', 'progressive'])('lets a selection fork only placements inside it, then patch that copy (%s)', async (mode) => {
    const progressive = mode === 'progressive';
    let session: ProjectSession;
    let placed: Awaited<ReturnType<typeof placeTables>>;
    let fork = '';
    const scope = () => ({ kind: 'selection', targetIds: [placed.homeTables[0]] });
    const fork1 = (ids?: string[]) => ({
      type: 'component.fork',
      definitionId: placed.theme,
      ...(ids ? { placements: ids.map((nodeId) => ({ owner: pageOwner(placed.home), nodeId })) } : {})
    });
    const env = await setup(
      [
        ...(progressive ? [() => [call('more', 'request_tools', { groups: ['components', 'component_source'] })]] : []),
        () => [call('r0', 'read_source', { definitionId: placed.theme })],
        () => [call('f0', 'apply_operations', { expectedRevision: session.revision, scope: scope(), operations: [fork1()] })],
        () => [
          call('f1', 'apply_operations', { expectedRevision: session.revision, scope: scope(), operations: [fork1(placed.homeTables)] })
        ],
        () => [
          call('f2', 'apply_operations', {
            expectedRevision: session.revision,
            scope: scope(),
            operations: [fork1([placed.homeTables[0]])]
          })
        ],
        (req) => {
          fork = resultOf(req).results[0].definitionId;
          return [call('r1', 'read_source', { definitionId: fork })];
        },
        (req) => {
          const read = resultOf(req) as Read;
          return [
            call(
              'p1',
              'apply_source_patch',
              patch(fork, read, { source: withNote(read.source), properties: { ...read.properties, note: NOTE } }, scope())
            )
          ];
        },
        () => finish('Done.')
      ],
      progressive ? { capabilities: { toolSelection: 'progressive', contextWindowTokens: 400_000 } } : {}
    );
    session = env.session;
    placed = await placeTables(session);
    const { result } = await env.run('Add a note under this table', {
      selection: { owner: pageOwner(placed.home), instancePath: [], nodeId: placed.homeTables[0] },
      selectionLabel: 'Data table'
    });
    const requests = env.adapter.requests.slice(progressive ? 1 : 0);
    if (progressive) {
      expect(env.adapter.requests[0].tools.map((t) => t.name)).not.toContain('apply_source_patch');
      expect(requests[0].tools.map((t) => t.name)).toContain('apply_source_patch');
      expect(resultOf(requests[0])).toMatchObject({ ok: true });
    }
    // The note names the copies a selection may make, and lists only the placement inside it.
    const first = resultOf(requests[1]);
    expect(first.note).toMatch(
      /component\.makeUnique \{ owner, nodeId \} copies it for the selected placement, or component\.fork \{ definitionId, placements/
    );
    expect(first.placements).toEqual([{ owner: pageOwner(placed.home), nodeId: placed.homeTables[0], where: expect.any(String) }]);
    expect(resultOf(requests[2]).error).toMatchObject({
      code: 'SCOPE_MISMATCH',
      message: expect.stringMatching(/without placements moves every placement of the component to the copy, which changes more than/)
    });
    expect(resultOf(requests[3]).error).toMatchObject({
      code: 'SCOPE_MISMATCH',
      message: expect.stringMatching(/moves placements outside/)
    });
    expect(resultOf(requests[4])).toMatchObject({ ok: true });
    expect(resultOf(requests[6])).toMatchObject({ ok: true });
    expect(defOf(session.state, placed.home, placed.homeTables[0])).toBe(fork);
    expect(defOf(session.state, placed.home, placed.homeTables[1])).toBe(placed.theme);
    expect(defOf(session.state, placed.other, placed.otherTable)).toBe(placed.theme);
    expect(sourceOf(session.state, fork)).toContain('{#if note}');
    expect(result?.status).toBe('completed');
  });

  it('asks to widen before copying from a page run or a selection inside a design, and treats the root part as the placement', async () => {
    let session: ProjectSession;
    let placed: Awaited<ReturnType<typeof placeTables>>;
    const reading = () => [call('r', 'read_source', { definitionId: placed.theme })];
    const env = await setup(
      [
        reading,
        () => finish('That needs a wider change.'),
        reading,
        () => finish('That needs a wider change.'),
        reading,
        () => finish('Done.')
      ],
      { managed: ['hero.split'] }
    );
    session = env.session;
    placed = await placeTables(session);
    await env.run('Add a note under the tables', { scope: 'page' });
    const fromPage = resultOf(env.adapter.requests[1]);
    expect(fromPage.note).toMatch(/adds a component to the site: more than the .* page\. Ask the user to allow a wider change first/);
    expect(fromPage.placements).toBeUndefined();
    // A selection inside a component's design: a copy would add a component to the site.
    const hero = session.state.pages[placed.home].rootIds.find((id) => !placed.homeTables.includes(id))!;
    const designed = await session.apply(
      { operations: [{ type: 'component.fork', definitionId: defOf(session.state, placed.home, hero) }] },
      { label: 'Edit everywhere', source: 'user' }
    );
    const design = (designed.results![0] as { definitionId: string }).definitionId;
    const root = session.state.components[design].tree!.rootIds[0];
    await env.run('Add a note under the table', {
      selection: { owner: { kind: 'component', id: design }, instancePath: [], nodeId: root },
      selectionLabel: 'Hero'
    });
    expect(resultOf(env.adapter.requests[3]).note).toMatch(/more than the selection\. Ask the user to allow a wider change first/);
    // The table's root part is the whole placement, which a selection may copy.
    await env.run('Add a note under this', {
      selection: { owner: pageOwner(placed.home), instancePath: [placed.homeTables[0]], nodeId: placed.homeTables[0], partId: 'root' },
      selectionLabel: 'Table section'
    });
    const fromRoot = resultOf(env.adapter.requests[5]);
    expect(fromRoot.note).toMatch(/component\.makeUnique \{ owner, nodeId \} copies it for the selected placement/);
    expect(fromRoot.placements).toEqual([{ owner: pageOwner(placed.home), nodeId: placed.homeTables[0], where: expect.any(String) }]);
    expect(session.state.components[placed.theme].owner).toBe('theme');
  });

  it('refuses a fork of the contact form, whose own code the strict check forbids the assistant', async () => {
    let session: ProjectSession;
    let form = '';
    let theme = '';
    const env = await setup([
      () => [
        call('f1', 'apply_operations', {
          expectedRevision: session.revision,
          scope: site,
          operations: [
            { type: 'component.fork', definitionId: theme, placements: [{ owner: pageOwner(session.state.site.homePageId), nodeId: form }] }
          ]
        })
      ],
      () => finish('The form’s code cannot be copied.')
    ]);
    session = env.session;
    const home = session.state.site.homePageId;
    const r = await session.apply(
      { operations: [{ type: 'node.insert', owner: pageOwner(home), index: 0, componentId: 'contact.form' }] },
      { label: 'Form', source: 'user' }
    );
    expect(r.ok).toBe(true);
    form = (r.results![0] as { nodeId: string }).nodeId;
    theme = defOf(session.state, home, form);
    const components = Object.keys(session.state.components).length;
    await env.run('Move the email field above the name');
    expect(resultOf(env.adapter.requests[1])).toMatchObject({
      ok: false,
      error: { code: 'VALIDATION_FAILED', message: expect.stringMatching(/may not use network requests/) }
    });
    expect(defOf(session.state, home, form)).toBe(theme);
    expect(Object.keys(session.state.components)).toHaveLength(components);
  });

  it('keeps a fork of every placement away from a collection layout, which only the editor changes', async () => {
    let session: ProjectSession;
    let placed: Awaited<ReturnType<typeof placeTables>>;
    let inLayout = '';
    const env = await setup([
      () => [
        call('f1', 'apply_operations', {
          expectedRevision: session.revision,
          scope: site,
          operations: [{ type: 'component.fork', definitionId: placed.theme }]
        })
      ],
      () => [
        call('f2', 'apply_operations', {
          expectedRevision: session.revision,
          scope: site,
          operations: [
            {
              type: 'component.fork',
              definitionId: placed.theme,
              placements: [{ owner: pageOwner(placed.home), nodeId: placed.homeTables[0] }]
            }
          ]
        })
      ],
      () => finish('Copied the home table.')
    ]);
    session = env.session;
    placed = await placeTables(session);
    const r = await session.apply(
      { operations: [{ type: 'collection.create', collectionId: 'posts' }] },
      { label: 'Blog', source: 'user' }
    );
    expect(r.ok).toBe(true);
    const laid = await session.apply(
      { operations: [{ type: 'node.insert', owner: { kind: 'template', id: 'posts' }, index: 0, componentId: 'data.table' }] },
      { label: 'Layout', source: 'user' }
    );
    expect(laid.ok).toBe(true);
    inLayout = (laid.results![0] as { nodeId: string }).nodeId;
    const layoutDef = () => (session.state.collections.posts.settings.template.nodes[inLayout] as InstanceNode).definitionId;
    expect(layoutDef()).toBe(placed.theme);
    await env.run('Copy the data table');
    expect(resultOf(env.adapter.requests[1]).error).toMatchObject({
      code: 'SCOPE_MISMATCH',
      message: expect.stringMatching(/also placed in a collection layout, which only the editor changes/)
    });
    expect(resultOf(env.adapter.requests[2])).toMatchObject({ ok: true });
    expect(layoutDef()).toBe(placed.theme);
    expect(defOf(session.state, placed.home, placed.homeTables[0])).not.toBe(placed.theme);
  });

  it('patches the code of a component placed in a collection layout, never its properties, which the layout’s values are kept under', async () => {
    let session: ProjectSession;
    let id = '';
    let inLayout = '';
    const source = "<script>\n\tlet { label = '', class: className = '' } = $props();\n</script>\n\n<p class={className}>{label}</p>\n";
    const env = await setup([
      () => [call('r1', 'read_source', { definitionId: id })],
      (req) => {
        const read = resultOf(req) as Read;
        // Renamed in the code and the properties together, which would move the layout's own value.
        return [
          call(
            'p1',
            'apply_source_patch',
            patch(id, read, {
              source: read.source.replace("let { label = ''", "let { caption = ''").replace('{label}', '{caption}'),
              properties: { caption: { type: 'string', label: 'Caption', default: '' } },
              renames: [{ from: 'label', to: 'caption' }]
            })
          )
        ];
      },
      () => [call('r2', 'read_source', { definitionId: id })],
      (req) => {
        const read = resultOf(req) as Read;
        return [
          call(
            'p2',
            'apply_source_patch',
            patch(id, read, { source: read.source.replace('<p class={className}>', '<p class={className} title={label}>') })
          )
        ];
      },
      () => finish('Changed the code only.')
    ]);
    session = env.session;
    const made = await session.apply(
      {
        operations: [
          { type: 'component.createCode', name: 'Note', source, properties: { label: { type: 'string', label: 'Label', default: '' } } }
        ]
      },
      { label: 'Code', source: 'user' }
    );
    expect(made.ok).toBe(true);
    id = (made.results![0] as { definitionId: string }).definitionId;
    expect(
      (await session.apply({ operations: [{ type: 'collection.create', collectionId: 'posts' }] }, { label: 'Blog', source: 'user' })).ok
    ).toBe(true);
    const laid = await session.apply(
      { operations: [{ type: 'node.insert', owner: { kind: 'template', id: 'posts' }, index: 0, definitionId: id }] },
      { label: 'Layout', source: 'user' }
    );
    expect(laid.ok).toBe(true);
    inLayout = (laid.results![0] as { nodeId: string }).nodeId;
    expect(
      (
        await session.apply(
          {
            operations: [
              { type: 'instance.setProp', owner: { kind: 'template', id: 'posts' }, nodeId: inLayout, prop: 'label', value: 'Filed under' }
            ]
          },
          { label: 'Label', source: 'user' }
        )
      ).ok
    ).toBe(true);
    await env.run('Call the label a caption');
    expect(resultOf(env.adapter.requests[2]).error).toMatchObject({
      code: 'SCOPE_MISMATCH',
      message: expect.stringMatching(/placed in a collection layout, whose values only the editor changes/)
    });
    expect(resultOf(env.adapter.requests[4])).toMatchObject({ ok: true });
    const node = session.state.collections.posts.settings.template.nodes[inLayout] as InstanceNode;
    expect(node.props).toMatchObject({ label: 'Filed under' });
    expect(Object.keys(session.state.components[id].properties)).toEqual(['label']);
    expect(sourceOf(session.state, id)).toContain('title={label}');
  });

  it('keeps a fork out of a page run, a selected part and a component’s design, and needs Developer mode for one of code', () => {
    let state = managedStarter();
    const home = state.site.homePageId;
    const placedTable = applyOperations(state, [{ type: 'node.insert', owner: pageOwner(home), index: 0, componentId: 'data.table' }]);
    state = placedTable.state;
    const nodeId = (placedTable.results[0] as { nodeId: string }).nodeId;
    const theme = defOf(state, home, nodeId);
    const op = { type: 'component.fork', definitionId: theme, placements: [{ owner: pageOwner(home), nodeId }] } as EditOperation;
    expect(checkAuthority(state, [op], { kind: 'page', pageId: home, label: 'the Home page' })).toMatch(/adds a new component to the site/);
    const whole: Authority = { kind: 'selection', owner: pageOwner(home), nodeId, label: 'the table' };
    expect(checkAuthority(state, [op], whole)).toBeNull();
    expect(checkAuthority(state, [{ type: 'component.fork', definitionId: theme }], whole)).toMatch(
      /without placements moves every placement/
    );
    expect(checkAuthority(state, [op], { ...whole, part: { regionNodeId: nodeId, partId: 'root' } })).toMatch(/more than the part/);
    expect(checkAuthority(state, [op], { kind: 'component', definitionId: theme, label: 'Data table' })).not.toBeNull();
    // A selection inside a component's design: a copy of what it places would add a component to the site.
    const hero = state.pages[home].rootIds.find((id) => id !== nodeId)!;
    const designed = applyOperations(state, [{ type: 'component.fork', definitionId: defOf(state, home, hero) }]);
    const design = (designed.results[0] as { definitionId: string }).definitionId;
    const root = designed.state.components[design].tree!.rootIds[0];
    const inDesign = {
      type: 'component.fork',
      definitionId: theme,
      placements: [{ owner: { kind: 'component', id: design }, nodeId: root }]
    } as EditOperation;
    expect(
      checkAuthority(designed.state, [inDesign], {
        kind: 'selection',
        owner: { kind: 'component', id: design },
        nodeId: root,
        label: 'the hero design'
      })
    ).toMatch(/adds a new component to the site/);
    expect(developerModeReason(state, op)).toMatch(/is a code component\. Copying it for these placements copies its Svelte source/);
    // The engine moves exactly the placements named, once each, and only placements of that component.
    expect(() =>
      applyOperations(state, [
        {
          ...op,
          placements: [
            { owner: pageOwner(home), nodeId },
            { owner: pageOwner(home), nodeId }
          ]
        } as EditOperation
      ])
    ).toThrow(/listed twice/);
    expect(() => applyOperations(state, [{ ...op, placements: [{ owner: pageOwner(home), nodeId: hero }] } as EditOperation])).toThrow(
      /is not a placement of/
    );
  });

  it('round-trips the properties of each Foundation video copy with a new one', () => {
    let state = createStarterState('business', 'Test', false);
    const home = pageOwner(state.site.homePageId);
    for (const componentId of ['media.video', 'block.video']) {
      const placedVideo = applyOperations(state, [{ type: 'node.insert', owner: home, index: 0, componentId }]);
      state = placedVideo.state;
      const nodeId = (placedVideo.results[0] as { nodeId: string }).nodeId;
      const forked = applyOperations(state, [
        { type: 'component.fork', definitionId: defOf(state, home.id, nodeId), placements: [{ owner: home, nodeId }] }
      ]);
      const id = (forked.results[0] as { definitionId: string }).definitionId;
      const def = forked.state.components[id];
      const r = applyOperations(forked.state, [
        { type: 'component.updateSource', definitionId: id, source: def.source!, properties: { ...def.properties, note: NOTE } }
      ]);
      expect(r.state.components[id].properties.note).toMatchObject({ type: 'string', label: 'Note' });
      expect(r.state.components[id].properties.url).toEqual(def.properties.url);
    }
  });

  it('limits a text property to at most 4,096 characters, which a web address fits', () => {
    const state = createStarterState('business', 'Test', false);
    const made = applyOperations(state, [
      {
        type: 'component.createCode',
        name: 'Link',
        source: "<script>\n\tlet { url = '', class: className = '' } = $props();\n</script>\n\n<a class={className} href={url}>Go</a>\n"
      }
    ]);
    const id = (made.results[0] as { definitionId: string }).definitionId;
    const source = made.state.components[id].source!;
    const limited = (maxLength: number) => () =>
      applyOperations(made.state, [
        {
          type: 'component.updateSource',
          definitionId: id,
          source,
          properties: { url: { type: 'string', label: 'Address', default: '', maxLength } }
        }
      ]);
    expect(limited(4096)).not.toThrow();
    expect(limited(4097)).toThrow(/maxLength must be a whole number from 0 to 4,096/);
  });

  it('forks the shared header in a run and patches the copy, which is still held to the strict code check', async () => {
    let session: ProjectSession;
    let fork = '';
    const header = () => session.state.site.shell.header.rootIds[0];
    const env = await setup(
      [
        () => [
          call('f1', 'apply_operations', {
            expectedRevision: session.revision,
            scope: site,
            operations: [{ type: 'component.fork', definitionId: 'foundation.shell.header' }]
          })
        ],
        (req) => {
          fork = resultOf(req).results?.[0]?.definitionId;
          return [call('r1', 'read_source', { definitionId: fork })];
        },
        (req) => {
          const read = resultOf(req) as Read;
          // Passing the window object around is the assistant's to never write.
          return [
            call(
              'p0',
              'apply_source_patch',
              patch(fork, read, { source: sourceOf(session.state, fork).replace('<script>', '<script>\n\tconst w = window;') })
            )
          ];
        },
        () => [call('r2', 'read_source', { definitionId: fork })],
        (req) => {
          const read = resultOf(req) as Read;
          return [call('p1', 'apply_source_patch', patch(fork, read, { source: `${sourceOf(session.state, fork)}\n<!-- tidied -->\n` }))];
        },
        () => finish('Done.')
        // The run reads the whole header's source twice, 400 lines each time, with the theme's catalogue and every
        // operation the run is offered in each request: a window with room for all of it, so it is the code check that
        // is tested here, not the context limit.
      ],
      { capabilities: { contextWindowTokens: 160_000 } }
    );
    session = env.session;
    const { result } = await env.run('Tidy the header code');
    expect(resultOf(env.adapter.requests[1])).toMatchObject({ ok: true, results: [{ definitionId: fork, moved: 1, of: 1 }] });
    expect(resultOf(env.adapter.requests[3])).toMatchObject({
      ok: false,
      error: { code: 'VALIDATION_FAILED', message: expect.stringMatching(/may not use global object access/) }
    });
    expect(resultOf(env.adapter.requests[5])).toMatchObject({ ok: true });
    expect((session.state.site.shell.header.nodes[header()] as InstanceNode).definitionId).toBe(fork);
    expect(sourceOf(session.state, fork)).toMatch(/<!-- tidied -->\n$/);
    expect(sourceOf(session.state, fork)).not.toContain('const w = window');
    expect(result?.changes[0].label).toBe('Copied the “Header” component into the project as “Header”, for its one placement');
  });

  it("forks the release's shared header in a run", async () => {
    let session: ProjectSession;
    const env = await setup([
      () => [
        call('f1', 'apply_operations', {
          expectedRevision: session.revision,
          scope: site,
          operations: [{ type: 'component.fork', definitionId: 'foundation.shell.header' }]
        })
      ],
      () => finish('Done.')
    ]);
    session = env.session;
    await env.run('Copy the header');
    expect(resultOf(env.adapter.requests[1])).toMatchObject({ ok: true, results: [{ moved: 1, of: 1 }] });
  });

  it('checks the code against the properties it lands with, keeps a rename’s values, and refuses properties the code no longer fits', async () => {
    let session: ProjectSession;
    let placed: Awaited<ReturnType<typeof placeTables>>;
    let fork = '';
    const reads: Read[] = [];
    const last = () => reads.at(-1)!;
    const env = await setup(
      [
        () => [
          call('f1', 'apply_operations', {
            expectedRevision: session.revision,
            scope: site,
            operations: [
              {
                type: 'component.fork',
                definitionId: placed.theme,
                placements: [{ owner: pageOwner(placed.home), nodeId: placed.homeTables[0] }]
              }
            ]
          })
        ],
        (req) => {
          fork = resultOf(req).results[0].definitionId;
          return [call('r1', 'read_source', { definitionId: fork })];
        },
        // Code that marks its note for typing over, with properties that have no note: refused. The table's code already
        // takes the editor's text marker, so the note's marker is all the patch adds.
        (req) => {
          reads.push(resultOf(req));
          expect(last().source).toContain('\t\tso_text,\n');
          return [
            call(
              'p1',
              'apply_source_patch',
              patch(fork, last(), {
                source: withNote(last().source).replace(
                  '<p class="so-table__note">',
                  `<p class="so-table__note" data-so-text={so_text?.('note')}>`
                )
              })
            )
          ];
        },
        // The heading renamed in the properties alone: the code still takes “heading”.
        () => {
          const { heading, ...rest } = last().properties;
          return [
            call(
              'p2',
              'apply_source_patch',
              patch(fork, last(), { properties: { ...rest, title: heading }, renames: [{ from: 'heading', to: 'title' }] })
            )
          ];
        },
        // Written against properties that have changed since: refused.
        () => [
          call('p3', 'apply_source_patch', {
            ...patch(fork, last(), { properties: { ...last().properties, note: NOTE } }),
            expectedPropertiesHash: 'stale'
          })
        ],
        // The rename with the code that reads the new name, and marks it under that name: every placement keeps its
        // heading as its title.
        () => {
          const { heading, ...rest } = last().properties;
          const declared = "\t\theading = 'Workshop timetable',\n";
          expect(last().source).toContain(declared);
          expect(last().source).toContain("so_text?.('heading')");
          const source = last()
            .source.replace(declared, "\t\ttitle: heading = 'Workshop timetable',\n")
            .replaceAll("so_text?.('heading')", "so_text?.('title')");
          return [
            call(
              'p4',
              'apply_source_patch',
              patch(fork, last(), { source, properties: { ...rest, title: heading }, renames: [{ from: 'heading', to: 'title' }] })
            )
          ];
        },
        () => [call('r2', 'read_source', { definitionId: fork })],
        (req) => {
          reads.push(resultOf(req));
          return finish('Renamed it.');
        }
        // The run reads the table's source three times beside every operation it is offered: a window with room for all of
        // it, as the transition list joined the style values (#5022), so it is the code check that is tested here.
      ],
      {
        capabilities: { contextWindowTokens: 130_000 }
      }
    );
    session = env.session;
    placed = await placeTables(session);
    expect(
      (
        await session.apply(
          {
            operations: [
              {
                type: 'instance.setProp',
                owner: pageOwner(placed.home),
                nodeId: placed.homeTables[0],
                prop: 'heading',
                value: 'Spring timetable'
              }
            ]
          },
          { label: 'Heading', source: 'user' }
        )
      ).ok
    ).toBe(true);
    await env.run('Call the table heading a title');
    expect(resultOf(env.adapter.requests[3]).error).toMatchObject({
      code: 'VALIDATION_FAILED',
      message: expect.stringMatching(/“note” is not/)
    });
    // The table's code marks its heading for typing over, so the rename alone leaves that marker naming a property the
    // component no longer has.
    expect(resultOf(env.adapter.requests[4]).error).toMatchObject({
      code: 'VALIDATION_FAILED',
      message: expect.stringMatching(/does not fit its new properties: .*“heading” is not one of the component’s properties/)
    });
    expect(resultOf(env.adapter.requests[5]).error).toMatchObject({
      code: 'STALE_REVISION',
      message: expect.stringMatching(/properties changed/)
    });
    expect(resultOf(env.adapter.requests[6])).toMatchObject({ ok: true });
    const node = session.state.pages[placed.home].nodes[placed.homeTables[0]] as InstanceNode;
    expect(node.props.title).toBe('Spring timetable');
    expect(node.props.heading).toBeUndefined();
    expect(Object.keys(session.state.components[fork].properties)).toContain('title');
    expect(last().properties).toHaveProperty('title');
  });

  it('refuses new properties that leave text the unchanged code marks naming a field it no longer has', async () => {
    let session: ProjectSession;
    let id = '';
    const source =
      "<script>\n\tlet { items = [], so_text, class: className = '' } = $props();\n</script>\n\n<ul class={className}>\n\t{#each items as item (item.id)}<li data-so-text={so_text?.('items.title', item.id)}>{item.title}</li>{/each}\n</ul>\n";
    const items = { type: 'list', label: 'Items', itemLabel: 'Item', fields: { title: { type: 'string', label: 'Title' } }, default: [] };
    const env = await setup([
      () => [call('r1', 'read_source', { definitionId: id })],
      (req) => {
        const read = resultOf(req) as Read;
        // The items' title renamed to name, with the code left marking “items.title”.
        return [
          call(
            'p1',
            'apply_source_patch',
            patch(id, read, {
              properties: { ...read.properties, items: { ...items, fields: { name: { type: 'string', label: 'Name' } } } }
            })
          )
        ];
      },
      () => finish('Could not rename it.'),
      () => [call('r2', 'read_source', { definitionId: id })],
      (req) => {
        const read = resultOf(req) as Read;
        // The subtitle the code marks given back, and the title it marks taken away: one broken marker for another.
        return [
          call(
            'p2',
            'apply_source_patch',
            patch(id, read, {
              properties: { ...read.properties, items: { ...items, fields: { subtitle: { type: 'string', label: 'Subtitle' } } } }
            })
          )
        ];
      },
      () => finish('Could not change it.')
    ]);
    session = env.session;
    const made = await session.apply(
      { operations: [{ type: 'component.createCode', name: 'Item list', source, properties: { items } }] },
      { label: 'Code', source: 'user' }
    );
    expect(made.ok).toBe(true);
    id = (made.results![0] as { definitionId: string }).definitionId;
    await env.run('Call the items’ titles names');
    expect(resultOf(env.adapter.requests[2]).error).toMatchObject({
      code: 'VALIDATION_FAILED',
      message: expect.stringMatching(/does not fit its new properties/)
    });
    expect(Object.keys((session.state.components[id].properties.items as { fields: object }).fields)).toEqual(['title']);
    // The code also marks a subtitle the author's own edit took away: that problem was there already, a new one is not.
    const marked = source.replace(
      '{item.title}</li>',
      `{item.title}</li><li data-so-text={so_text?.('items.subtitle', item.id)}>{item.subtitle}</li>`
    );
    expect(
      (
        await session.apply(
          {
            operations: [
              {
                type: 'component.updateSource',
                definitionId: id,
                source: marked,
                properties: { items: { ...items, fields: { title: items.fields.title, subtitle: { type: 'string', label: 'Subtitle' } } } }
              }
            ]
          },
          { label: 'Code', source: 'user' }
        )
      ).ok
    ).toBe(true);
    expect(
      (
        await session.apply(
          { operations: [{ type: 'component.setPropSchema', definitionId: id, prop: 'items', schema: items }] },
          { label: 'Fields', source: 'user' }
        )
      ).ok
    ).toBe(true);
    await env.run('Show a subtitle instead of the title');
    expect(resultOf(env.adapter.requests[5]).error).toMatchObject({
      code: 'VALIDATION_FAILED',
      message: expect.stringMatching(/does not fit its new properties.*no “title” field/)
    });
    expect(Object.keys((session.state.components[id].properties.items as { fields: object }).fields)).toEqual(['title']);
  });
});

describe('a code component open in Component Studio, edited from Chat (#1410)', () => {
  const resultOf = (req: CanonicalModelRequest) => JSON.parse((req.items.at(-1) as { content: string }).content);
  /** Two project code components: the one open in the studio, and another. */
  const withCode = async (session: ProjectSession) => {
    const made = await session.apply(
      {
        operations: [
          {
            type: 'component.createCode',
            name: 'Note',
            source: '<script>\n  let { text = "Hi" } = $props();\n</script>\n<p>{text}</p>\n',
            properties: { text: { type: 'string', label: 'Text', default: 'Hi' } }
          },
          { type: 'component.createCode', name: 'Other', source: '<p>Other</p>\n', properties: {} }
        ]
      },
      { label: 'Add code', source: 'user' }
    );
    expect(made.ok).toBe(true);
    const [note, other] = (made.results ?? []).map((r) => (r as { definitionId: string }).definitionId);
    return { note, other };
  };

  for (const window of [200_000, 8_000])
    it(`patches only that component's source, on a ${window > 8_000 ? 'large' : 'small'} model`, async () => {
      let ids = { note: '', other: '' };
      let offered: string[] = [];
      let pinned: unknown[] = [];
      let system = '';
      let context = '';
      let elsewhere: { error?: { code?: string; message?: string } } = {};
      let onPage: { error?: { code?: string } } = {};
      let read: { revision: number; hash: string } = { revision: 0, hash: '' };
      let patched: { ok?: boolean; error?: unknown } = {};
      const env = await setup(
        [
          (req) => {
            offered = req.tools.map((t) => t.name);
            pinned = req.tools
              .filter((t) => t.name.includes('source'))
              .map((t) => (t.parameters as { properties: { definitionId: unknown } }).properties.definitionId);
            system = req.system;
            context = JSON.stringify(req.items.at(-1));
            // Another code component, though the tools name only the one open: reading it changes nothing.
            return [call('s0', 'read_source', { definitionId: ids.other })];
          },
          (req) => {
            const other = resultOf(req) as { revision: number; hash: string };
            return [
              call('s0b', 'apply_source_patch', {
                definitionId: ids.other,
                expectedRevision: other.revision,
                expectedHash: other.hash,
                scope: { kind: 'component', targetIds: [ids.note] },
                source: '<p>Changed</p>\n'
              })
            ];
          },
          (req) => {
            elsewhere = resultOf(req);
            return [
              call('s1', 'apply_operations', {
                expectedRevision: 1,
                operations: [{ type: 'page.update', pageId: env.session.state.site.homePageId, patch: { title: 'Changed' } }]
              })
            ];
          },
          (req) => {
            onPage = resultOf(req);
            return [call('s2', 'read_source', { definitionId: ids.note })];
          },
          (req) => {
            read = resultOf(req);
            return [
              call('s3', 'apply_source_patch', {
                definitionId: ids.note,
                expectedRevision: read.revision,
                expectedHash: read.hash,
                scope: { kind: 'component', targetIds: [ids.note] },
                edits: [{ find: '<p>{text}</p>', replace: '<p class="note" data-was="$&">{text}</p>' }]
              })
            ];
          },
          (req) => {
            patched = resultOf(req);
            return finish('Gave the note a class.');
          }
        ],
        { codeEnabled: true, capabilities: { contextWindowTokens: window } }
      );
      ids = await withCode(env.session);
      const page = structuredClone(env.session.state.pages[env.session.state.site.homePageId]);
      const { result } = await env.run('Give the paragraph a class', { component: { id: ids.note, name: 'Note' } });
      // Every model gets the same small set: the source to read and patch, pinned to this component.
      // The editor's Undo and Redo come after it (#1405), on a small model only when the request asks for them.
      // Tools the request may ask for (#2342) are one more, last.
      expect(offered).toEqual([
        'read_source',
        'apply_source_patch',
        // Its layout controls (#6333), and no other operation.
        'apply_operations',
        'search_assets',
        'request_clarification',
        ...(window > 8_000 ? ['step_history'] : []),
        'request_tools'
      ]);
      expect(pinned).toEqual([
        { type: 'string', enum: [ids.note] },
        { type: 'string', enum: [ids.note] }
      ]);
      expect(system).toMatch(/one code component/);
      expect(context).toContain('editingComponent');
      expect(context).toContain('this is a code component');
      // Refused as it arrives: the tool names only this component.
      expect(elsewhere.error?.code).toBe('SCOPE_MISMATCH');
      expect(elsewhere.error?.message).toMatch(/outside Note/);
      // A page change is no tool the run has.
      expect(onPage.error?.code).toBe('INVALID_ARGUMENT');
      expect(patched.error).toBeUndefined();
      expect(result?.status).toBe('completed');
      // The replacement goes in as written: `$&` is code, never the matched text.
      expect(env.session.state.components[ids.note].source).toContain('<p class="note" data-was="$&">{text}</p>');
      expect(env.session.state.components[ids.other].source).toBe('<p>Other</p>\n');
      expect(env.session.state.pages[env.session.state.site.homePageId]).toEqual(page);
    });

  it('sends no edit without Developer mode, Continue included, and still answers a question', async () => {
    const env = await setup([() => finish('It shows its text.')], { codeEnabled: false });
    const { note } = await withCode(env.session);
    const before = env.session.state.components[note].source;
    const home = env.session.state.site.homePageId;
    const ctx: ChatContext = {
      pageId: home,
      pageTitle: 'Home',
      selection: null,
      selectionLabel: null,
      component: { id: note, name: 'Note' },
      viewport: 1280
    };
    expect(await env.orch.send('Give the paragraph a class', ctx)).toEqual({
      ok: false,
      message: expect.stringMatching(/Note’s code only with Developer mode on/)
    });
    expect(await env.orch.send('continue', { ...ctx, mode: 'edit' })).toMatchObject({ ok: false });
    expect(env.adapter.requests).toHaveLength(0);
    // Neither joined the conversation.
    expect(env.events.filter((e) => e.kind === 'message')).toHaveLength(0);
    // A question changes nothing, so it is asked.
    await env.run('What does Note show?', { component: { id: note, name: 'Note' }, mode: 'ask' });
    expect(env.adapter.requests).toHaveLength(1);
    expect(env.session.state.components[note].source).toBe(before);
    // A run that reaches it anyway (Developer mode turned off as it started) can only ask.
    const tools = toolsForRun({
      state: env.session.state,
      selection: null,
      capabilities: { toolCalling: 'native', contextWindowTokens: 200_000 },
      codeEnabled: false,
      definitionOps: false,
      definition: true,
      definitionTarget: { definitionId: note }
    });
    expect(tools.mode).toBe('source');
    expect(tools.tools.map((t) => t.name)).toEqual(['request_clarification']);
  });

  it('refuses a selection sent with a code component, and a theme’s code', async () => {
    const env = await setup([() => finish('Done.')], { codeEnabled: true });
    const { note } = await withCode(env.session);
    const home = env.session.state.pages[env.session.state.site.homePageId];
    const selected = await env.orch.send('Change it', {
      pageId: home.id,
      pageTitle: 'Home',
      selection: { owner: { kind: 'component', id: note }, instancePath: [], nodeId: 'n_x' },
      selectionLabel: 'Text',
      component: { id: note, name: 'Note' },
      viewport: 1280
    });
    expect(selected).toMatchObject({ ok: false, message: expect.stringMatching(/could not be read/) });
    const theme = await env.orch.send('Change it', {
      pageId: home.id,
      pageTitle: 'Home',
      selection: null,
      selectionLabel: null,
      component: { id: 'foundation.shell.header', name: 'Header' },
      viewport: 1280
    });
    expect(theme).toMatchObject({ ok: false, message: expect.stringMatching(/Header is no longer in the site/) });
    // Removed while Developer mode was read: no edit of it is sent.
    const removing = new Orchestrator({
      ...(env.orch as unknown as { deps: ConstructorParameters<typeof Orchestrator>[0] }).deps,
      codeEnabled: async () => {
        await env.session.apply({ operations: [{ type: 'component.remove', definitionId: note }] }, { label: 'Remove', source: 'user' });
        return true;
      }
    });
    expect(
      await removing.send('Change it', {
        pageId: home.id,
        pageTitle: 'Home',
        selection: null,
        selectionLabel: null,
        component: { id: note, name: 'Note' },
        viewport: 1280
      })
    ).toMatchObject({ ok: false, message: expect.stringMatching(/Note is no longer in the site/) });
  });
});

describe('blocks in the page tool (#2033)', () => {
  it('types blocks in slots, and says so, only for a request that calls for them', async () => {
    for (const [ask, typed] of [
      ['Add a callout to the about page', true],
      ['Add a pricing section to the about page', false]
    ] as const) {
      const { run, adapter } = await setup([() => finish('Done.')]);
      await run(ask);
      const upsert = adapter.requests[0].tools.find((t) => t.name === 'upsert_page_with_sections')!;
      expect(JSON.stringify(upsert.parameters).includes('"slots"'), ask).toBe(typed);
      expect(adapter.requests[0].system.includes("upsert_page_with_sections places it in a section's slots"), ask).toBe(typed);
    }
  });
});
