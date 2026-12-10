import { describe, expect, it } from 'vitest';
import type { InstanceNode, OwnerRef, ProjectState, TextNode } from '@shared/types';
import type { EditOperation } from '@shared/ops';
import { createStarterState } from '@catalogue/starters';
import { applyOperations, sourceHash } from '@pipeline/apply';
import { checkAuthority, type Authority } from '@agent/scope';
import { executeTool, type ToolHost } from '@agent/tools';
import { upsertToolSchema } from '@agent/macros';
import { SELECTION_BRIEFS, selectionTools, type SelectionTarget } from '@agent/selection';
import { compactNode } from '@agent/context';

/** A project session's apply, for one authority, with a selection when there is one. */
function hostFor(start: ProjectState, authority: Authority, selection?: SelectionTarget) {
  let state = start;
  let revision = 0;
  const applied: EditOperation[][] = [];
  const host = {
    state: () => state,
    revision: () => revision,
    diagnostics: () => [],
    apply: async (ops: EditOperation[], _rev: number, _label: string, _key: string, grants?: unknown) => {
      const denied = checkAuthority(state, ops, authority, grants as never);
      if (denied) return { ok: false, revision, error: { code: 'SCOPE_MISMATCH', message: denied, recoverable: true } };
      let r: ReturnType<typeof applyOperations>;
      try {
        r = applyOperations(state, ops);
      } catch (e) {
        return { ok: false, revision, error: { code: 'INVALID_ARGUMENT', message: (e as Error).message, recoverable: true } };
      }
      state = r.state;
      applied.push(ops);
      return { ok: true, revision: ++revision, results: r.results };
    },
    compileAll: async () => [],
    inspectLayout: async () => ({}),
    ask: async () => '',
    selection: () => selection ?? null,
    selectionLimited: () => !!selection,
    pageLimit: () => (authority.kind === 'page' ? { pageId: authority.pageId, label: authority.label } : null)
  } as unknown as ToolHost;
  return { host, state: () => state, applied };
}

const home = (s: ProjectState): OwnerRef => ({ kind: 'page', id: s.site.homePageId });
const pageAt = (s: ProjectState, route: string) => Object.values(s.pages).find((p) => p.route === route);
const withForm = (s: ProjectState) => applyOperations(s, [{ type: 'node.insert', owner: home(s), componentId: 'contact.form' }]).state;
const placed = (s: ProjectState, pageId: string, nodeId: string) => s.pages[pageId].nodes[nodeId] as InstanceNode;
const fieldsOf = (out: { content: unknown }) =>
  ((out.content as { error?: { details?: { fields?: Array<{ field: string }> } } }).error?.details?.fields ?? []).map((f) => f.field);
const updater = (s: ProjectState, target: SelectionTarget) => selectionTools(s, target)!.find((t) => t.name === 'update_selected_props')!;
const params = (s: ProjectState, target: SelectionTarget) =>
  (updater(s, target).parameters as { properties: Record<string, unknown> }).properties;
const upsert = (host: ToolHost, args: unknown, id: string) => executeTool('upsert_page_with_sections', JSON.stringify(args), host, id);
/** Hero's code without the id={so_id} that places its anchor: it still takes an entrance. */
function heroWithoutAnchor(s: ProjectState): string {
  const def = s.components[(s.pages[s.site.homePageId].nodes[s.pages[s.site.homePageId].rootIds[0]] as InstanceNode).definitionId];
  def.source = def.source!.replace(/\sid=\{\s*so_id\s*\}/g, '');
  return def.id;
}

describe('anchors, entrances and form tools in the selection tool (#2052)', () => {
  it('sets a selected section’s anchor and entrance in selection scope, and clears them with ""', async () => {
    const s = createStarterState('business', 'Test', false);
    const nodeId = s.pages[s.site.homePageId].rootIds[1];
    const target = { owner: home(s), nodeId };
    // A theme section takes both, beside its props; it is not a form.
    expect(Object.keys(params(s, target))).toEqual(expect.arrayContaining(['props', 'anchor', 'appear']));
    expect(params(s, target)).not.toHaveProperty('webmcpToolName');
    // Its brief names only the fields it offers.
    expect(updater(s, target).brief).toBe(`${SELECTION_BRIEFS.update_selected_props} "" clears anchor or appear.`);
    const authority: Authority = { kind: 'selection', owner: home(s), nodeId, label: 'the section' };
    const { host, state } = hostFor(s, authority, target);
    const out = await executeTool('update_selected_props', JSON.stringify({ anchor: '#pricing', appear: 'lift' }), host, 'c1');
    expect(out.ok).toBe(true);
    expect(placed(state(), s.site.homePageId, nodeId)).toMatchObject({ anchor: 'pricing', appear: 'lift' });
    // The agent's own view of the page shows the anchor it set.
    expect(compactNode(state(), state().pages[s.site.homePageId], nodeId)).toMatchObject({ anchor: 'pricing', appear: 'lift' });
    const cleared = await executeTool('update_selected_props', JSON.stringify({ anchor: '', appear: '' }), host, 'c2');
    expect(cleared.ok).toBe(true);
    expect(placed(state(), s.site.homePageId, nodeId).anchor).toBeUndefined();
    expect(placed(state(), s.site.homePageId, nodeId).appear).toBeUndefined();
  });

  it('names a selected form’s WebMCP tool, and refuses one on a section that is not a form', async () => {
    const s = withForm(createStarterState('business', 'Test', false));
    const nodeId = s.pages[s.site.homePageId].rootIds.at(-1)!;
    const target = { owner: home(s), nodeId };
    expect(Object.keys(params(s, target))).toEqual(expect.arrayContaining(['webmcpToolName', 'webmcpToolDescription']));
    expect(updater(s, target).brief).toContain('the webmcp fields.');
    const { host, state } = hostFor(s, { kind: 'selection', owner: home(s), nodeId, label: 'the form' }, target);
    const out = await executeTool(
      'update_selected_props',
      JSON.stringify({ webmcpToolName: 'book_a_class', webmcpToolDescription: 'Book a yoga class.' }),
      host,
      'c1'
    );
    expect(out.ok).toBe(true);
    expect(placed(state(), s.site.homePageId, nodeId).webmcp).toEqual({ toolName: 'book_a_class', toolDescription: 'Book a yoga class.' });

    const other = s.pages[s.site.homePageId].rootIds[0];
    const plain = hostFor(s, { kind: 'selection', owner: home(s), nodeId: other, label: 'the hero' }, { owner: home(s), nodeId: other });
    const refused = await executeTool('update_selected_props', JSON.stringify({ webmcpToolName: 'nope', anchor: 'top' }), plain.host, 'c2');
    expect(refused.ok).toBe(false);
    expect(fieldsOf(refused)).toEqual(['webmcpToolName']);
    // Nothing applied, the anchor sent beside it included.
    expect(plain.applied).toEqual([]);
  });

  it('reports a bad entrance or a taken anchor without changing anything', async () => {
    const s = createStarterState('business', 'Test', false);
    const [first, second] = s.pages[s.site.homePageId].rootIds;
    const authority: Authority = { kind: 'selection', owner: home(s), nodeId: second, label: 'the section' };
    let { host, state } = hostFor(s, { kind: 'site' }, { owner: home(s), nodeId: first });
    expect((await executeTool('update_selected_props', JSON.stringify({ anchor: 'pricing' }), host, 'c1')).ok).toBe(true);
    ({ host, state } = hostFor(state(), authority, { owner: home(s), nodeId: second }));
    const bad = await executeTool('update_selected_props', JSON.stringify({ appear: 'fade-up' }), host, 'c2');
    expect(fieldsOf(bad)).toEqual(['appear']);
    const taken = await executeTool(
      'update_selected_props',
      JSON.stringify({ anchor: 'pricing', props: { heading: 'Plans' } }),
      host,
      'c3'
    );
    expect(taken.ok).toBe(false);
    expect(JSON.stringify(taken.content)).toContain('already uses the anchor');
    expect(placed(state(), s.site.homePageId, second).anchor).toBeUndefined();
    // The heading sent beside it was not applied either.
    expect(placed(state(), s.site.homePageId, second).props).toEqual((s.pages[s.site.homePageId].nodes[second] as InstanceNode).props);
  });

  it('offers no anchor on a section whose code places none, and refuses one sent', async () => {
    const s = createStarterState('business', 'Test', false);
    heroWithoutAnchor(s);
    const nodeId = s.pages[s.site.homePageId].rootIds[0];
    const target = { owner: home(s), nodeId };
    expect(params(s, target)).not.toHaveProperty('anchor');
    expect(params(s, target)).toHaveProperty('appear');
    const { host, applied } = hostFor(s, { kind: 'selection', owner: home(s), nodeId, label: 'the hero' }, target);
    const out = await executeTool('update_selected_props', JSON.stringify({ anchor: 'top' }), host, 'c1');
    expect(fieldsOf(out)).toEqual(['anchor']);
    expect(applied).toEqual([]);
  });

  it('offers a plain element its anchor, and a selected part of a section none of them', async () => {
    const s = createStarterState('business', 'Test', false);
    const page = s.pages[s.site.homePageId];
    const text: TextNode = { id: 'n_text1', kind: 'text', tag: 'p', text: 'Opening soon' };
    page.nodes[text.id] = text;
    page.rootIds.push(text.id);
    const target = { owner: home(s), nodeId: text.id };
    // Its anchor, and its own data attributes (#5390).
    expect(Object.keys(params(s, target))).toEqual(['props', 'anchor', 'dataAttributes']);
    const { host, state } = hostFor(s, { kind: 'selection', owner: home(s), nodeId: text.id, label: 'the text' }, target);
    expect((await executeTool('update_selected_props', JSON.stringify({ anchor: 'news' }), host, 'c1')).ok).toBe(true);
    expect(state().pages[s.site.homePageId].nodes[text.id].anchor).toBe('news');

    // The hero's heading, as the editor sends a code part: the text its code shows there.
    const sectionId = page.rootIds[0];
    const def = s.components[(page.nodes[sectionId] as InstanceNode).definitionId];
    const part = {
      owner: home(s),
      nodeId: sectionId,
      partId: 'heading',
      texts: { sourceHash: sourceHash(def.source!), paths: ['heading'] }
    };
    const tool = updater(s, part);
    const shown = Object.keys((tool.parameters as { properties: Record<string, { properties?: object }> }).properties);
    expect(shown).toEqual(['props']);
    expect(Object.keys((tool.parameters as { properties: { props: { properties: object } } }).properties.props.properties)).toEqual([
      'heading'
    ]);
    expect(tool.brief).toBe(SELECTION_BRIEFS.update_selected_props);
    const inPart = hostFor(s, { kind: 'selection', owner: home(s), nodeId: sectionId, label: 'the heading' }, part);
    const refused = await executeTool('update_selected_props', JSON.stringify({ anchor: 'top' }), inPart.host, 'c2');
    expect(fieldsOf(refused)).toEqual(['anchor']);
  });
});

describe('anchors, entrances and form tools in upsert_page_with_sections (#2052)', () => {
  it('sets them on new sections in the same batch, and on sections it updates in place', async () => {
    const s = createStarterState('business', 'Test', false);
    const { host, state, applied } = hostFor(s, { kind: 'site' });
    // Through the tool's own parser, which must keep each placement.
    const out = await upsert(
      host,
      {
        slug: 'classes',
        sections: [
          { componentId: 'intro.page', props: { heading: 'Classes' } },
          { componentId: 'features.grid' },
          { componentId: 'contact.form' }
        ],
        placements: [
          { index: 0, appear: 'fade' },
          { index: 1, anchor: 'classes', appear: 'lift' },
          { index: 2, anchor: 'book', webmcpToolName: 'book_a_class', webmcpToolDescription: 'Book a class.' }
        ]
      },
      'c1'
    );
    expect(out.ok).toBe(true);
    // One batch: the page, its sections and their fields.
    expect(applied).toHaveLength(1);
    const page = pageAt(state(), '/classes/')!;
    const [intro, grid, form] = page.rootIds.map((id) => page.nodes[id] as InstanceNode);
    expect(intro.appear).toBe('fade');
    expect(grid).toMatchObject({ anchor: 'classes', appear: 'lift' });
    expect(form).toMatchObject({ anchor: 'book', webmcp: { toolName: 'book_a_class', toolDescription: 'Book a class.' } });
    // The result names the nodes the sections landed in.
    expect((out.content as unknown as { sections: Array<{ nodeId: string }> }).sections.map((x) => x.nodeId)).toEqual(page.rootIds);

    // Updated in place: a field left out keeps its value; "" clears one.
    const again = await upsert(
      host,
      { slug: 'classes', sections: [{ componentId: 'features.grid' }], placements: [{ index: 0, appear: '' }] },
      'c2'
    );
    expect(again.ok).toBe(true);
    const kept = pageAt(state(), '/classes/')!.nodes[grid.id] as InstanceNode;
    expect(kept.anchor).toBe('classes');
    expect(kept.appear).toBeUndefined();
  });

  it('names the section and field the engine refuses, keeps the draft, and repairs only that section', async () => {
    const s = createStarterState('business', 'Test', false);
    const { host, state } = hostFor(s, { kind: 'site' });
    const out = await upsert(
      host,
      {
        slug: 'pricing',
        title: 'Pricing',
        sections: [{ componentId: 'features.grid' }, { componentId: 'cta.banner' }, { componentId: 'intro.page' }],
        placements: [
          { index: 0, anchor: 'pricing' },
          { index: 1, anchor: '#pricing' },
          { index: 2, appear: 'bounce', webmcpToolName: 'x' }
        ]
      },
      'c1'
    );
    expect(out.ok).toBe(false);
    expect(fieldsOf(out).sort()).toEqual(['placements[2].appear', 'placements[2].webmcpToolName']);
    const fixed = await upsert(
      host,
      {
        slug: 'pricing',
        repair: true,
        sections: [{ index: 2, componentId: 'intro.page' }],
        placements: [{ index: 2, appear: '', webmcpToolName: '' }]
      },
      'c2'
    );
    // The other two still share one anchor, kept in the draft: the second is named by its field there.
    expect(fixed.ok).toBe(false);
    expect(fieldsOf(fixed)).toEqual(['sections[1].placement.anchor']);
    expect(pageAt(state(), '/pricing/')).toBeUndefined();
    const done = await upsert(
      host,
      {
        slug: 'pricing',
        repair: true,
        sections: [{ index: 1, componentId: 'cta.banner' }],
        placements: [{ index: 1, anchor: 'contact-us' }]
      },
      'c3'
    );
    expect(done.ok).toBe(true);
    const page = pageAt(state(), '/pricing/')!;
    expect(page.title).toBe('Pricing');
    expect(page.rootIds.map((id) => (page.nodes[id] as InstanceNode).anchor)).toEqual(['pricing', 'contact-us', undefined]);
  });

  it('keeps a repaired section’s placement fields it does not send again, and takes back a refused one with ""', async () => {
    const s = createStarterState('business', 'Test', false);
    const { host, state } = hostFor(s, { kind: 'site' });
    // Listed out of section order: each placement goes by its index, not its position.
    const out = await upsert(
      host,
      {
        slug: 'book',
        sections: [{ componentId: 'intro.page' }, { componentId: 'features.grid' }],
        placements: [
          { index: 1, anchor: 'book', appear: 'bounce', webmcpToolName: 'x' },
          { index: 0, appear: 'fade' }
        ]
      },
      'c1'
    );
    expect(fieldsOf(out).sort()).toEqual(['placements[0].appear', 'placements[0].webmcpToolName']);
    // The repair fixes the entrance and withdraws the tool name; the anchor sent before stays.
    const done = await upsert(
      host,
      {
        slug: 'book',
        repair: true,
        sections: [{ index: 1, componentId: 'features.grid', props: { heading: 'Book' } }],
        placements: [{ index: 1, appear: 'lift', webmcpToolName: '' }]
      },
      'c2'
    );
    expect(done.ok).toBe(true);
    const page = pageAt(state(), '/book/')!;
    const [intro, grid] = page.rootIds.map((id) => page.nodes[id] as InstanceNode);
    expect(intro.appear).toBe('fade');
    expect(grid).toMatchObject({ anchor: 'book', appear: 'lift', props: { heading: 'Book' } });
    expect(grid.webmcp).toBeUndefined();
  });

  it('gives a repair that sends one index twice the placement on the entry that is kept', async () => {
    const s = createStarterState('business', 'Test', false);
    const { host, state } = hostFor(s, { kind: 'site' });
    expect(
      (
        await upsert(
          host,
          {
            slug: 'twice',
            sections: [{ componentId: 'intro.page' }, { componentId: 'features.grid' }],
            placements: [{ index: 1, appear: 'bounce' }]
          },
          'c1'
        )
      ).ok
    ).toBe(false);
    const done = await upsert(
      host,
      {
        slug: 'twice',
        repair: true,
        sections: [
          { index: 1, componentId: 'features.grid', props: { heading: 'First' } },
          { index: 1, componentId: 'features.grid', props: { heading: 'Second' } }
        ],
        placements: [{ index: 1, appear: 'lift' }]
      },
      'c2'
    );
    expect(done.ok).toBe(true);
    const page = pageAt(state(), '/twice/')!;
    expect(page.nodes[page.rootIds[1]]).toMatchObject({ appear: 'lift', props: { heading: 'Second' } });
  });

  it('lets kept sections trade anchors, and a replacement take the anchor of a section it removes', async () => {
    const s = createStarterState('business', 'Test', false);
    const { host, state } = hostFor(s, { kind: 'site' });
    const two = [{ componentId: 'features.grid' }, { componentId: 'cta.banner' }];
    expect(
      (
        await upsert(
          host,
          {
            slug: 'plans',
            sections: two,
            placements: [
              { index: 0, anchor: 'pricing' },
              { index: 1, anchor: 'contact' }
            ]
          },
          'c1'
        )
      ).ok
    ).toBe(true);
    const swapped = await upsert(
      host,
      {
        slug: 'plans',
        sections: two,
        placements: [
          { index: 0, anchor: 'contact' },
          { index: 1, anchor: 'pricing' }
        ]
      },
      'c2'
    );
    expect(swapped.ok).toBe(true);
    const page = () => pageAt(state(), '/plans/')!;
    expect(page().rootIds.map((id) => (page().nodes[id] as InstanceNode).anchor)).toEqual(['contact', 'pricing']);
    // Kept, the grid still holds its anchor, so another section cannot take it.
    const taken = await upsert(
      host,
      { slug: 'plans', sections: [{ componentId: 'intro.page' }], placements: [{ index: 0, anchor: 'contact' }] },
      'c3'
    );
    expect(fieldsOf(taken)).toEqual(['placements[0].anchor']);
    // Removed in the same call, it lets it go.
    const replaced = await upsert(
      host,
      {
        slug: 'plans',
        removeOtherSections: true,
        sections: [{ componentId: 'intro.page' }],
        placements: [{ index: 0, anchor: '#contact' }]
      },
      'c4'
    );
    expect(replaced.ok).toBe(true);
    expect(page().rootIds.map((id) => (page().nodes[id] as InstanceNode).anchor)).toEqual(['contact']);
  });

  it('refuses an anchor on a section whose code places none, by its field', async () => {
    const s = createStarterState('business', 'Test', false);
    const heroDef = heroWithoutAnchor(s);
    const { host } = hostFor(s, { kind: 'site' });
    const out = await upsert(
      host,
      { slug: 'start', sections: [{ componentId: 'hero.split' }], placements: [{ index: 0, anchor: 'top', appear: 'lift' }] },
      'c1'
    );
    expect(fieldsOf(out)).toEqual(['placements[0].anchor']);
    // A placement must name a section the call sends, once.
    const stray = await upsert(
      host,
      {
        slug: 'start',
        sections: [{ componentId: 'intro.page' }],
        placements: [
          { index: 3, appear: 'fade' },
          { index: 0, appear: 'fade' },
          { index: 0, appear: 'lift' }
        ]
      },
      'c2'
    );
    expect(fieldsOf(stray)).toEqual(['placements[0].index', 'placements[2].index']);
    expect(s.components[heroDef].componentId).toBe('hero.split');
  });

  it('offers placements once for the whole page, full and focused, never per section', () => {
    const s = withForm(createStarterState('business', 'Test', false));
    for (const focused of [false, true]) {
      const schema = upsertToolSchema(s, undefined, focused) as {
        properties: Record<string, unknown> & {
          placements: { items: { properties: Record<string, { enum?: string[] }>; required: string[]; additionalProperties: boolean } };
          sections: { items: { oneOf: Array<{ properties: Record<string, unknown> }> } };
        };
      };
      const item = schema.properties.placements.items;
      expect(Object.keys(item.properties)).toEqual([
        'index',
        'anchor',
        'appear',
        'appearFrom',
        'appearDelay',
        'webmcpToolName',
        'webmcpToolDescription'
      ]);
      expect(item.properties.appear.enum).toEqual(['', 'fade', 'lift', 'scale-subtle', 'none']);
      expect(item.properties.appearFrom.enum).toEqual(['', 'below', 'above']);
      expect(item.properties.appearDelay.enum).toEqual(['', '0', '1', '2', '3']);
      expect(item.required).toEqual(['index']);
      expect(item.additionalProperties).toBe(false);
      for (const branch of schema.properties.sections.items.oneOf) expect(Object.keys(branch.properties)).not.toContain('placement');
      // Never a list's stagger, which only a repeat in a component's design takes.
      expect(JSON.stringify(schema)).not.toContain('appearStagger');
    }
  });
});

describe('a heading’s word reveal in the selection tool (#3495)', () => {
  /** A blank site with a heading and a paragraph in a layout section on Home. */
  function withTexts() {
    let s = createStarterState('blank', 'Blank', false);
    s = applyOperations(s, [{ type: 'node.insert', owner: home(s), componentId: 'layout.section' }]).state;
    const sec = s.pages[s.site.homePageId].nodes[s.pages[s.site.homePageId].rootIds[0]] as InstanceNode;
    s = applyOperations(s, [
      { type: 'node.insert', owner: home(s), parentId: sec.id, slot: 'content', primitive: 'heading', text: 'Homes built around you' },
      { type: 'node.insert', owner: home(s), parentId: sec.id, slot: 'content', primitive: 'paragraph', text: 'A calm studio.' }
    ]).state;
    const [heading, paragraph] = (s.pages[s.site.homePageId].nodes[sec.id] as InstanceNode).slots!.content.slice(-2);
    return { s, heading, paragraph };
  }

  it('offers a selected heading words, sets and clears it, and refuses a box entrance there', async () => {
    const { s, heading } = withTexts();
    const target = { owner: home(s), nodeId: heading };
    expect(params(s, target).appear).toMatchObject({ enum: ['', 'words', 'lines'] });
    const { host, state } = hostFor(s, { kind: 'selection', owner: home(s), nodeId: heading, label: 'the heading' }, target);
    expect((await executeTool('update_selected_props', JSON.stringify({ appear: 'words' }), host, 'c1')).ok).toBe(true);
    expect((state().pages[s.site.homePageId].nodes[heading] as TextNode).appear).toBe('words');
    // The agent's own view of the page shows it.
    expect(compactNode(state(), state().pages[s.site.homePageId], heading)).toMatchObject({ kind: 'text', appear: 'words' });
    const lift = await executeTool('update_selected_props', JSON.stringify({ appear: 'lift' }), host, 'c2');
    expect(lift.ok).toBe(false);
    expect(fieldsOf(lift)).toEqual(['appear']);
    expect((await executeTool('update_selected_props', JSON.stringify({ appear: '' }), host, 'c3')).ok).toBe(true);
    expect(Object.hasOwn(state().pages[s.site.homePageId].nodes[heading], 'appear')).toBe(false);
    // Its lines (#3505), the same way.
    expect((await executeTool('update_selected_props', JSON.stringify({ appear: 'lines' }), host, 'c4')).ok).toBe(true);
    expect((state().pages[s.site.homePageId].nodes[heading] as TextNode).appear).toBe('lines');
    expect(compactNode(state(), state().pages[s.site.homePageId], heading)).toMatchObject({ kind: 'text', appear: 'lines' });
    expect((await executeTool('update_selected_props', JSON.stringify({ appear: '' }), host, 'c5')).ok).toBe(true);
    expect(Object.hasOwn(state().pages[s.site.homePageId].nodes[heading], 'appear')).toBe(false);
  });

  it('offers body text no entrance', async () => {
    const { s, paragraph } = withTexts();
    const target = { owner: home(s), nodeId: paragraph };
    expect(params(s, target)).not.toHaveProperty('appear');
    const { host } = hostFor(s, { kind: 'selection', owner: home(s), nodeId: paragraph, label: 'the paragraph' }, target);
    const out = await executeTool('update_selected_props', JSON.stringify({ appear: 'words' }), host, 'c1');
    expect(out.ok).toBe(false);
  });
});
