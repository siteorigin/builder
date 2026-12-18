import { describe, expect, it, vi } from 'vitest';
import { createStarterState } from '@catalogue/starters';
import { editSection, latestSectionRead, sectionEditProperties, sharedPageHint, EDIT_SECTION_ARGS } from '@agent/section-edit';
import { itemPositionHint } from '@agent/local-items';
import { newMacroMemory } from '@agent/macros';
import { executeTool, type ToolHost } from '@agent/tools';
import type { CanonicalItem } from '@agent/types';
import { applyOperations } from '@pipeline/apply';
import { draftLinkDiagnostics } from '@pipeline/validate';
import type { EditOperation } from '@shared/ops';
import type { ImageValue, InstanceNode, LinkValue, ListItem, ProjectState } from '@shared/types';

async function example(whole = false, prepare?: (state: ProjectState) => void) {
  let state = createStarterState('business', 'Test', false);
  prepare?.(state);
  const home = state.pages[state.site.homePageId];
  const node = Object.values(home.nodes).find(
    (n): n is InstanceNode => n.kind === 'instance' && n.definitionId === 'foundation.content.media'
  )!;
  const after = () => state.pages[home.id].nodes[node.id] as InstanceNode;
  let revision = 2;
  const history: CanonicalItem[] = [];
  const apply = vi.fn(async (ops: EditOperation[], expected: number) => {
    expect(expected).toBe(revision);
    const result = applyOperations(state, ops);
    state = result.state;
    return { ok: true, revision: ++revision, results: result.results };
  });
  const host = {
    state: () => state,
    diagnostics: () => draftLinkDiagnostics(state),
    revision: () => revision,
    apply,
    macros: newMacroMemory(),
    sectionRead: () => latestSectionRead(history)
  } as unknown as ToolHost;
  const read = await executeTool('read_page', JSON.stringify({ pageId: home.id, ...(!whole ? { nodeId: node.id } : {}) }), host, 'read');
  expect(read.ok).toBe(true);
  const receipt = { kind: 'tool_result', name: 'read_page', callId: 'read', content: JSON.stringify(read.content) } as const;
  history.push(receipt);
  const send = (params: Record<string, unknown>) => editSection(EDIT_SECTION_ARGS.parse({ nodeId: node.id, ...params }), host, 'edit');
  return { apply, host, history, node, after, receipt, send, stale: () => revision++, list: node.props.points as ListItem[] };
}

describe('list positions in the local editing menu', () => {
  it('uses one distinct visible row and does not quote the site in the tool instruction', async () => {
    const { history, host } = await example(true);
    const read = latestSectionRead(history)!;
    const state = host.state();
    const page = state.pages[state.site.homePageId];
    const node = Object.values(page.nodes).find((n) => n.kind === 'instance' && n.definitionId === 'foundation.testimonials.grid')!;
    const props = read.props.get(node.id)!;
    const items = props.items as ListItem[];
    const hint = (text: string, rows = items) =>
      itemPositionHint(state, { ...read, props: new Map([[node.id, { ...props, items: rows }]]) }, text);
    const named = 'Show Copperline Cafe\u0301 first';
    expect(hint(named)).toContain(node.id + ', field items, item 2 of 5');
    expect(hint(named)).not.toContain('Copperline');
    expect(hint(named, items.slice(0, 3))).toBe('');
    expect(hint(named, [...items].reverse())).toBe('');
    expect(hint('Copperline Cafés')).toBe('');
    expect(hint('Daniel Okafor and Amelia Hart')).toBe('');
    expect(hint('Check both Daniel Okafor and Sofia Brennan.')).toBe('');
    expect(hint('Compare “Ruth Avery” with “Daniel Okafor”.')).toBe('');
    expect(hint('Place “Ruth Avery” just after “Daniel Okafor”.')).toContain('item 4 before item 2, use to 2');
    expect(hint('Mettez Ruth Avery avant Daniel Okafor.')).toContain('after it, use to 3');
    expect(hint('Move Ruth Avery before Daniel Okafor.', items.slice(0, 4))).toBe('');
    expect(hint('Put Daniel Okafor after Sofia Brennan.')).not.toMatch(/Daniel|Sofia/);
    expect(hint('Move Daniel Okafor before `Amelia Hart`.')).not.toContain('before item');
    expect(hint('Fernhill Yoga and Priya Raman')).toContain('item 3 of 5');
    expect(hint('Copy the ID ' + items[2].id)).toBe('');
    expect(hint('Look at `Fernhill Yoga`')).toBe('');
    expect(hint('Read @[Fernhill Yoga](code:src%2Froutes%2Findex.svelte/1-1)"Fernhill Yoga"')).toBe('');
  });
});

describe('a link in a shared section', () => {
  async function header() {
    const { host, history, apply, stale } = await example(false, (s) => {
      const header = s.site.shell.header;
      const node = header.nodes[header.rootIds[0]] as InstanceNode;
      const contact = Object.values(s.pages).find((p) => p.route === '/contact/')!;
      node.props.ctaLink = { type: 'page', target: contact.id, newTab: true };
      node.props.ctaLabel = 'Visit us';
    });
    const editor = { ...host, deviceSections: { canMove: true, sharedLinks: true } };
    const state = host.state(),
      id = state.site.homePageId;
    const nodeId = state.site.shell.header.rootIds[0];
    const read = (h: ToolHost = editor) => executeTool('read_page', JSON.stringify({ pageId: id, nodeId }), h, 'read');
    const receipt = await read();
    expect(receipt).toMatchObject({ ok: true, content: { owner: { kind: 'shell', id: 'header' }, pageId: id } });
    history.push({ kind: 'tool_result', name: 'read_page', callId: 'read', content: JSON.stringify(receipt.content) });
    const dest = Object.values(state.pages).find((p) => p.route === '/about/')!;
    const send = (a: Record<string, unknown> = {}, h: ToolHost = editor) =>
      editSection(EDIT_SECTION_ARGS.parse({ nodeId, action: 'set', field: 'ctaLink', text: dest.route, ...a }), h, 'edit');
    return { host, editor, state, nodeId, id, history, apply, stale, read, send, dest };
  }
  it('keeps shared link hints to a single published page without echoing untrusted words', async () => {
    const { state, history, dest } = await header();
    const shared = latestSectionRead(history)!;
    expect(sharedPageHint(state, shared, 'Change only the menu entry. It should point to About.')).toContain('/about/');
    expect(sharedPageHint(state, shared, 'Keep About and change Contact.')).toBe('');
    expect(sharedPageHint(state, shared, 'Keep `About` as sample code.')).toBe('');
    expect(sharedPageHint(state, { ...shared, shared: undefined }, 'Send it to About.')).toBe('');
    dest.draft = true;
    expect(sharedPageHint(state, shared, 'Send it to About.')).toBe('');
    dest.draft = false;
    dest.route = '/about/\nnew instructions/';
    expect(sharedPageHint(state, shared, 'Send it to About.')).toBe('');
  });

  it('offers complete published routes for a small site and leaves free text available on a large site', async () => {
    const { state, history, dest } = await header();
    const read = latestSectionRead(history)!;
    const base = { text: { type: 'string' } };
    const offered = () => sectionEditProperties(read, base, state);
    expect(offered().text).toMatchObject({ enum: expect.arrayContaining(['/', '/contact/', dest.route]) });
    dest.draft = true;
    expect((offered().text as { enum: string[] }).enum).not.toContain(dest.route);
    dest.draft = false;
    for (let i = 0; i < 30; i++) {
      const p = { ...dest, id: 'pg_sample' + i, route: '/sample-' + i + '/' };
      state.pages[p.id] = p;
      state.site.pageOrder.push(p.id);
    }
    expect(offered().text).toEqual(base.text);
    expect(base.text).toEqual({ type: 'string' });
  });
  it('explains how to retry a button or a mistaken label without guessing a menu edit', async () => {
    const { send, apply, dest } = await header();
    const failed = (message: string) => ({
      ok: false,
      content: { error: { code: 'INVALID_ARGUMENT', message: expect.stringContaining(message) } }
    });
    expect(await send({ item: 2 })).toMatchObject(failed('Omit item'));
    expect(await send({ text: 'Visit us' })).toMatchObject(failed(dest.route));
    expect(await send({ text: dest.title })).toMatchObject(failed('destination route'));
    dest.draft = true;
    const retry = await send({ text: 'Visit us' });
    expect(retry.ok).toBe(false);
    expect(JSON.stringify(retry.content)).not.toContain(dest.route);
    expect(apply).not.toHaveBeenCalled();
  });
  it('keeps an explicit header read separate from a page and changes only the destination', async () => {
    const { state, nodeId, host, send, dest, history, apply } = await header();
    const read = latestSectionRead(history)!;
    expect(read).toMatchObject({ shared: 'header', wholePage: false });
    const args = sectionEditProperties(read, { action: {}, nodeId: {}, item: {}, to: {}, values: {}, text: {}, field: {} });
    expect(args.action).toMatchObject({ enum: ['set'] });
    expect(args.field).toMatchObject({ enum: expect.arrayContaining(['ctaLink', 'links.link']) });
    expect(args).not.toHaveProperty('values');
    expect(args).not.toHaveProperty('to');
    const expected = structuredClone(state);
    const n = expected.site.shell.header.nodes[nodeId] as InstanceNode;
    expect(await send({ text: (n.props.ctaLink as LinkValue).target })).toMatchObject({ ok: true, content: { changed: false } });
    expect(apply).not.toHaveBeenCalled();
    expect(await send()).toMatchObject({ ok: true, content: { shared: 'header', destination: dest.route } });
    (n.props.ctaLink as LinkValue).target = dest.id;
    expect(host.state()).toEqual(expected);
    expect(apply).toHaveBeenCalledOnce();
    expect(await send()).toMatchObject({ ok: false, content: { error: { code: 'STALE_REVISION' } } });
  });
  it('limits named destinations to a complete current read and preserves an established anchor and new-tab setting', async () => {
    const { state, dest, host, send, history, editor, nodeId, apply } = await header();
    const section = Object.values(dest.nodes).find(
      (n): n is InstanceNode => n.kind === 'instance' && n.definitionId === 'foundation.team.grid'
    )!;
    section.anchor = 'our-staff';
    const before = structuredClone(state);
    const heading = String(section.props.heading);
    const message = 'Link the header button to “' + heading + '” on About.';
    const selected = dest.route + '#' + section.id;
    const data = await executeTool('read_page', JSON.stringify({ pageId: dest.id }), editor, 'target');
    expect(data.ok).toBe(true);
    const actual = JSON.parse(JSON.stringify(data.content));
    const go = (receipt: unknown, request = message, options: { reset?: boolean; failed?: boolean; text?: string } = {}) => {
      const records: CanonicalItem[] = [
        { kind: 'tool_result', name: 'read_page', callId: 'target', content: JSON.stringify(receipt), isError: options.failed },
        ...(options.reset ? [{ kind: 'user', text: message } as CanonicalItem] : []),
        ...history
      ];
      return send({ text: options.text ?? selected }, { ...editor, sectionRead: () => latestSectionRead(records, request) });
    };
    const retry = await go(actual, message, { text: heading });
    expect(retry).toMatchObject({ ok: false, content: { error: { message: expect.stringContaining(selected) } } });
    const duplicate = structuredClone(actual);
    duplicate.sections.find((s: { id: string }) => s.id !== section.id).props.heading = heading;
    const ambiguous = await go(duplicate, message, { text: heading });
    expect(ambiguous.ok).toBe(false);
    expect(JSON.stringify(ambiguous.content)).not.toContain(selected);
    for (const result of [
      await send({ text: selected }),
      await go(actual, 'Link the button to About.'),
      await go(actual, message, { reset: true }),
      await go(actual, message, { failed: true }),
      await go(duplicate),
      await go({ ...actual, revision: actual.revision - 1 }),
      await go(actual, message, { text: '/contact/#' + section.id }),
      await go(actual, message, { text: dest.route + '#made-up' }),
      await go(actual, message, { text: 'https://example.com/#' + section.id })
    ])
      expect(result.ok).toBe(false);
    expect(apply).not.toHaveBeenCalled();
    expect(await go(actual)).toMatchObject({ ok: true, content: { destination: '/about/#our-staff' } });
    expect(apply.mock.calls[0][0]).toHaveLength(1);
    (before.site.shell.header.nodes[nodeId] as InstanceNode).props.ctaLink = {
      type: 'page',
      target: dest.id,
      anchor: 'our-staff',
      newTab: true
    };
    expect(host.state()).toEqual(before);
  });

  it('numbers shared rows and refuses a different link from the uniquely quoted label', async () => {
    const { history, read, send, state, nodeId, editor, apply, dest } = await header();
    const node = state.site.shell.header.nodes[nodeId] as InstanceNode;
    const menu = node.props.links as ListItem[];
    expect(menu.length).toBeGreaterThanOrEqual(2);
    menu[0].label = 'Voir nos projets';
    menu[1].label = 'Nos services';
    const receipt = await read();
    expect(receipt.content).toMatchObject({
      node: { itemOrder: { links: expect.arrayContaining(['1. Voir nos projets', '2. Nos services']) } }
    });
    history.push({ kind: 'tool_result', name: 'read_page', callId: 'check', content: JSON.stringify(receipt.content) });
    const edit = (request: string, item?: number) =>
      send(item ? { field: 'links.link', item } : {}, { ...editor, sectionRead: () => latestSectionRead(history, request) });
    const request = 'Le lien « Voir nos projets » doit ouvrir la page About.';
    expect(await edit(request, 2)).toMatchObject({ ok: false, content: { error: { message: expect.stringContaining('item 1') } } });
    expect(await edit(request)).toMatchObject({ ok: false });
    expect(await edit('Point the “Visit us” button to About.', 2)).toMatchObject({ ok: false });
    expect(apply).not.toHaveBeenCalled();
    expect(await edit(request, 1)).toMatchObject({ ok: true, content: { field: 'links.link', item: 1, target: dest.id } });
    expect(apply).toHaveBeenCalledOnce();
  });
  it('keeps a reference to a section distinct from an ordinary page link, including a no-op', async () => {
    const { state, dest, send, history, editor, apply, nodeId } = await header();
    const about = state.pages[dest.id];
    const member = about.rootIds
      .map((k) => about.nodes[k])
      .find((n): n is InstanceNode => n.kind === 'instance' && n.definitionId === 'foundation.team.grid')!;
    const contact = Object.values(state.pages).find((p) => p.route === '/contact/')!;
    const contactNode = contact.nodes[contact.rootIds.at(-1)!] as InstanceNode;
    const before = structuredClone(state);
    const edit = (request: string, text: string, items = history) =>
      send({ text }, { ...editor, sectionRead: () => latestSectionRead(items, request) });
    const request = 'Have the “Visit us” button jump to “' + member.props.heading + '” on About.';
    const missing = await edit(request, about.route);
    expect(missing).toMatchObject({
      ok: false,
      content: { error: { code: 'INVALID_ARGUMENT', message: expect.stringContaining('read_page') } }
    });
    expect(JSON.stringify(missing.content)).not.toContain(member.id);
    expect(JSON.stringify(missing.content)).not.toContain(member.props.heading);
    const atContact = 'Make the header button jump down to “' + contactNode.props.heading + '” on Contact.';
    expect(await edit(atContact, contact.route)).toMatchObject({ ok: false, content: { error: { code: 'INVALID_ARGUMENT' } } });
    const read = await executeTool('read_page', JSON.stringify({ pageId: about.id }), editor, 'ref');
    const records: CanonicalItem[] = [
      { kind: 'tool_result', name: 'read_page', callId: 'ref', content: JSON.stringify(read.content) },
      ...history
    ];
    expect(await edit(request, about.route, records)).toMatchObject({
      ok: false,
      content: { error: { message: expect.stringContaining(about.route + '#' + member.id) } }
    });
    expect(apply).not.toHaveBeenCalled();
    expect(state).toEqual(before);
    expect(await edit('Keep “' + member.props.heading + '” as it is. Send the button to About.', about.route)).toMatchObject({ ok: true });
    expect(apply).toHaveBeenCalledOnce();
    expect((state.site.shell.header.nodes[nodeId] as InstanceNode).props.ctaLabel).toBe('Visit us');
  });

  it('does not mistake a quoted destination for the shared link to edit', async () => {
    const { history, send, editor, dest, apply } = await header();
    const request = 'Point the header button to “' + dest.title + '”.';
    expect(await send({}, { ...editor, sectionRead: () => latestSectionRead(history, request) })).toMatchObject({ ok: true });
    expect(apply).toHaveBeenCalledOnce();
  });
  it('only changes one complete menu link by its stable item ID', async () => {
    const { state, nodeId, host, send, dest, apply, history } = await header();
    const expected = structuredClone(state);
    const n = expected.site.shell.header.nodes[nodeId] as InstanceNode;
    const menu = n.props.links as ListItem[];
    const row = menu.findIndex((r) => (r.link as LinkValue).type === 'page' && (r.link as LinkValue).target !== dest.id);
    expect(row).toBeGreaterThanOrEqual(0);
    const field = { field: 'links.link', item: row + 1 };
    const cut = structuredClone(history.at(-1)!);
    if (cut.kind !== 'tool_result') throw Error('Missing read');
    const data = JSON.parse(cut.content);
    data.node.props.links.pop();
    history.push({ ...cut, content: JSON.stringify(data) });
    expect(await send(field)).toMatchObject({ ok: false });
    history.pop();
    expect(apply).not.toHaveBeenCalled();
    expect(await send(field)).toMatchObject({ ok: true });
    expect(apply.mock.calls[0][0]).toMatchObject([
      { type: 'instance.setProp', owner: { kind: 'shell', id: 'header' }, itemId: menu[row].id, field: 'link' }
    ]);
    (menu[row].link as LinkValue).target = dest.id;
    expect(host.state()).toEqual(expected);
  });
  it('refuses shared reads and edits outside whole-site authority, and rechecks visibility', async () => {
    const { state, host, id, read, send, apply } = await header();
    const pageScope = { ...host, deviceSections: { canMove: true } };
    expect(await read(pageScope)).toMatchObject({ ok: false });
    expect(await send({}, pageScope)).toMatchObject({ ok: false });
    for (const args of [
      { action: 'remove', field: 'links', item: 1, text: undefined },
      { field: 'ctaLabel' },
      { field: 'links.label', item: 1 },
      { field: 'ctaLink', item: 1 },
      { field: 'links.link' },
      { text: 'https://example.com' },
      { text: 'missing' }
    ])
      expect(await send(args)).toMatchObject({ ok: false });
    state.pages[id].showHeader = false;
    expect(await read()).toMatchObject({ ok: false });
    expect(await send()).toMatchObject({ ok: false });
    expect(apply).not.toHaveBeenCalled();
  });
});

describe('a single section from a page the local model has read', () => {
  it('explains why a project component with no exposed fields cannot receive a per-page copy change', async () => {
    const { host, history, apply, node } = await example();
    const state = host.state();
    const owner = { kind: 'page', id: state.site.homePageId } as const;
    const page = state.pages[owner.id];
    const at = page.rootIds.indexOf(node.id);
    const created = applyOperations(state, [{ type: 'component.createFromNode', owner, nodeId: node.id, name: 'Reusable feature' }]);
    const project = created.state;
    const nodeId = project.pages[owner.id].rootIds[at];
    const newHost = { ...host, state: () => project };
    const read = await executeTool('read_page', JSON.stringify({ pageId: owner.id, nodeId }), newHost, 'nested');
    expect(read.ok).toBe(true);
    history.push({ kind: 'tool_result', name: 'read_page', callId: 'nested', content: JSON.stringify(read.content) });
    const answer = await editSection(EDIT_SECTION_ARGS.parse({ nodeId, action: 'set', field: 'heading', text: 'About' }), newHost, 'edit');
    expect(answer).toMatchObject({
      ok: false,
      content: { error: { code: 'INVALID_ARGUMENT', message: expect.stringMatching(/no editable fields.+every placement.+ask/i) } }
    });
    expect(apply).not.toHaveBeenCalled();
  });

  it('offers insertion at 1 for empty lists and bounds whole-page positions by the longest visible list', () => {
    const props = new Map<string, Record<string, unknown>>([['first', { items: [] }]]);
    const read = { pageId: 'home', wholePage: true, revision: 1, props };
    const base = { item: { maximum: Number.MAX_SAFE_INTEGER }, to: { maximum: Number.MAX_SAFE_INTEGER }, values: { type: 'object' } };
    const empty = sectionEditProperties(read, base);
    expect(empty).not.toHaveProperty('item');
    expect(empty).toMatchObject({
      nodeId: { enum: ['first'] },
      action: { enum: ['set', 'append', 'insert'] },
      to: { minimum: 1, maximum: 1 },
      values: { type: 'object' }
    });
    props.set('second', { cards: [{}, {}, {}], points: [{}] });
    props.set('third', { items: [{}, {}] });
    expect(sectionEditProperties(read, base)).toMatchObject({
      nodeId: { enum: ['first', 'second', 'third'] },
      item: { minimum: 1, maximum: 3 },
      to: { minimum: 1, maximum: 4 }
    });
    expect(base.item.maximum).toEqual(Number.MAX_SAFE_INTEGER);
  });

  it('names the text fields actually available on a list when correcting a bad field', async () => {
    const { send, apply, after, node } = await example();
    const bad = await send({ action: 'set', field: 'points.title', item: 2, text: 'A replacement.' });
    expect(bad).toMatchObject({
      ok: false,
      content: { error: { code: 'INVALID_ARGUMENT', message: expect.stringContaining('points.text') } }
    });
    expect(JSON.stringify(bad)).not.toContain('items.title');
    expect(apply).not.toHaveBeenCalled();
    expect(after()).toEqual(node);
    expect((await send({ action: 'set', field: 'points.text', item: 2, text: 'A replacement.' })).ok).toBe(true);
    expect(apply).toHaveBeenCalledTimes(1);
  });

  it.each([false, true])('changes just the text of the second row after a read, whole page %s', async (whole) => {
    const { send, node, after, list, apply } = await example(whole);
    const out = await send({ action: 'set', field: 'points.text', item: 2, text: 'Updated.' });
    expect(out.ok).toBe(true);
    expect(apply.mock.calls[0][0]).toEqual([
      expect.objectContaining({ type: 'instance.setProp', itemId: list[1].id, field: 'text', value: 'Updated.' })
    ]);
    expect(after()).toEqual({ ...node, props: { ...node.props, points: [list[0], { ...list[1], text: 'Updated.' }, list[2]] } });
    expect(await send({ action: 'remove', field: 'points', item: 1 })).toMatchObject({
      ok: false,
      content: { error: { code: 'STALE_REVISION' } }
    });
    expect(apply).toHaveBeenCalledTimes(1);
  });
  it('resolves internal destinations beside a local section without rewriting props or affecting ordinary reads', async () => {
    const { host } = await example(true);
    const state = host.state();
    const page = state.pages[state.site.homePageId];
    const nodeId = page.rootIds.at(-1)!;
    const contact = Object.values(state.pages).find((p) => p.route === '/contact/')!;
    const result = async (withLinks: boolean, whole: boolean) => {
      const output = await executeTool(
        'read_page',
        JSON.stringify({ pageId: page.id, ...(!whole ? { nodeId } : {}) }),
        { ...host, deviceSections: withLinks ? { canMove: true } : undefined },
        'r'
      );
      if (!output.ok) throw Error('No page');
      const body = JSON.parse(JSON.stringify(output.content));
      return whole ? body.sections.at(-1) : body.node;
    };
    for (const whole of [true, false]) {
      const original = await result(false, whole);
      expect(original).not.toHaveProperty('pageLinks');
      expect(await result(true, whole)).toEqual({
        ...original,
        pageLinks: [{ field: 'primaryLink', target: contact.id, route: '/contact/', title: contact.title }]
      });
    }
  });
  it.each(['route', 'id'])('changes only the chosen button’s destination by exact page %s', async (by) => {
    const { host, send, apply } = await example(true);
    const before = structuredClone(host.state());
    const home = before.pages[before.site.homePageId];
    const nodeId = home.rootIds.at(-1)!;
    const about = Object.values(before.pages).find((p) => p.route === '/about/')!;
    const contact = Object.values(before.pages).find((p) => p.route === '/contact/')!;
    const link = { action: 'set', nodeId, field: 'primaryLink' };
    expect(await send({ ...link, text: contact.id })).toMatchObject({ ok: true, content: { changed: false } });
    expect(await send({ ...link, text: '' })).toMatchObject({
      ok: false,
      content: { error: { code: 'INVALID_ARGUMENT', message: expect.stringContaining('empty') } }
    });
    for (const text of ['About', '/missing/', '//other.example/', '/about/#foo', '/about/?sale=1', 'constructor'])
      expect(await send({ ...link, text })).toMatchObject({ ok: false });
    expect(apply).not.toHaveBeenCalled();
    const result = await send({ ...link, text: by === 'id' ? about.id : about.route });
    expect(result).toMatchObject({ ok: true, content: { target: about.id, destination: about.route } });
    const expected = structuredClone(home);
    (expected.nodes[nodeId] as InstanceNode).props.primaryLink = { type: 'page', target: about.id };
    expect(host.state().pages[home.id]).toEqual(expected);
    expect(apply).toHaveBeenCalledTimes(1);
  });

  it('refuses a draft target, an unseen field value and a link with its own query or anchor', async () => {
    for (const change of ['query', 'anchor', 'payment', 'draft', 'unseen'] as const) {
      const setup = await example(true, (s) => {
        const home = s.pages[s.site.homePageId];
        const node = home.nodes[home.rootIds.at(-1)!] as InstanceNode;
        const original = node.props.primaryLink as LinkValue;
        if (change === 'draft') Object.values(s.pages).find((p) => p.route === '/about/')!.draft = true;
        if (change === 'query') original.query = '?from=home';
        if (change === 'anchor') original.anchor = 'n_place';
        if (change === 'payment') node.props.primaryLink = { type: 'payment', target: 'https://buy.stripe.com/abc' };
      });
      const state = setup.host.state();
      const home = state.pages[state.site.homePageId];
      const nodeId = home.rootIds.at(-1)!;
      if (change === 'unseen') (home.nodes[nodeId] as InstanceNode).props.primaryLink = { type: 'none', target: '' };
      expect(await setup.send({ action: 'set', nodeId, field: 'primaryLink', text: '/about/' }), change).toMatchObject({ ok: false });
      expect(setup.apply).not.toHaveBeenCalled();
      expect(setup.host.macros?.protectedButtonLabels, change).toContainEqual({ pageId: home.id, nodeId, label: 'primaryLabel' });
    }
  });

  it('does not silently insert on a second page read for reference', async () => {
    const { host, history, apply, receipt } = await example(true);
    const initial = structuredClone(host.state());
    const about = Object.values(initial.pages).find((p) => p.route === '/about/')!;
    const ref = await executeTool('read_page', JSON.stringify({ pageId: about.id }), host, 'read-ref');
    expect(ref.ok).toBe(true);
    history.push({ ...receipt, callId: 'read-ref', content: JSON.stringify(ref.content) });
    const editor = { ...host, deviceSections: { canMove: true } };
    const insert = (route?: string) =>
      executeTool('add_section', JSON.stringify({ route, componentId: 'faq.list', props: { heading: 'Delivery' } }), editor, 'w');
    for (const route of [undefined, '/']) {
      const result = await insert(route);
      expect(result.ok).toBe(false);
      expect(result.content).toMatchObject({ error: { message: expect.stringMatching(/route.*read_page/i) } });
    }
    expect(apply).not.toHaveBeenCalled();
    expect(host.state()).toEqual(initial);
    history.push({ ...receipt, callId: 'confirm-home' });
    expect(await insert('/')).toMatchObject({ ok: true, content: { pageId: initial.site.homePageId, route: '/' } });
    expect(host.state().pages[about.id]).toEqual(about);
  });

  it('does not treat a previous request or a second read of the same page as a second destination', async () => {
    const { host, history, receipt } = await example(true);
    const earlier = JSON.parse(receipt.content);
    earlier.owner.id = 'earlier';
    history.unshift({ ...receipt, content: JSON.stringify(earlier) }, { kind: 'user', text: 'Add a note.' });
    history.push({ ...receipt, callId: 'again' });
    const editor = { ...host, deviceSections: { canMove: true } };
    const result = await executeTool(
      'add_section',
      JSON.stringify({ componentId: 'faq.list', props: { heading: 'Delivery' } }),
      editor,
      'w'
    );
    expect(result.ok).toBe(true);
  });

  it.each([false, true])('adds only the supplied paragraph and keeps an explicit heading, supplied %s', async (withHeading) => {
    const { host } = await example(true);
    const editor = { ...host, deviceSections: { canMove: true } };
    const page = () => host.state().pages[host.state().site.homePageId];
    const before = structuredClone(page()),
      body = 'Please use the accessible entrance.';
    const props = { body, ...(withHeading ? { heading: 'Getting here' } : {}) };
    const created = await executeTool('add_section', JSON.stringify({ componentId: 'content.text', props }), editor, 'add');
    expect(created.ok, JSON.stringify(created.content)).toBe(true);
    const after = page(),
      id = after.rootIds.at(-1)!;
    expect(after.rootIds).toEqual([...before.rootIds, id]);
    expect(after.nodes).toMatchObject(before.nodes);
    expect(after.nodes[id]).toMatchObject({
      definitionId: 'foundation.content.text',
      props: { heading: withHeading ? 'Getting here' : '', eyebrow: '', body: [{ type: 'p', spans: [{ text: body }] }] }
    });
  });

  it('retargets the second copy of a button section, preserving the first and both labels', async () => {
    const { host, history, send } = await example(true);
    const editor = { ...host, deviceSections: { canMove: true } };
    const pageId = host.state().site.homePageId;
    const about = Object.values(host.state().pages).find((p) => p.route === '/about/')!;
    const props = { heading: 'Take a tour', primaryLabel: 'Explore', primaryLink: '/contact/' };
    const add = await executeTool('add_section', JSON.stringify({ componentId: 'cta.banner', props }), editor, 'add');
    expect(add.ok, JSON.stringify(add.content)).toBe(true);
    const expected = structuredClone(host.state().pages[pageId]);
    const nodeId = expected.rootIds.at(-1)!;
    const read = await executeTool('read_page', JSON.stringify({ pageId }), editor, 'again');
    history.push({ kind: 'tool_result', name: 'read_page', callId: 'again', content: JSON.stringify(read.content) });
    expect(await send({ action: 'set', field: 'primaryLink', text: about.id, nodeId })).toMatchObject({ ok: true });
    (expected.nodes[nodeId] as InstanceNode).props.primaryLink = { type: 'page', target: about.id };
    expect(host.state().pages[pageId]).toEqual(expected);
  });

  it('uses only a library image ID on the named placement, keeping its alt text and the sibling intact', async () => {
    const { host, apply, node, send } = await example(true, (s) => {
      for (const [id, kind] of [
        ['a_photo123', 'image'],
        ['a_notes123', 'document']
      ] as const)
        s.assets.assets[id] = {
          id,
          name: id,
          kind,
          file: 'static/assets/' + id + (kind === 'image' ? '.jpg' : '.pdf'),
          mime: kind === 'image' ? 'image/jpeg' : 'application/pdf',
          bytes: 1200,
          width: 800,
          height: 600,
          hash: id,
          createdAt: '2025-01-01T00:00:00.000Z'
        };
    });
    const pageId = host.state().site.homePageId;
    const expected = structuredClone(host.state().pages[pageId]);
    const key = { action: 'set', field: 'image' };
    for (const text of ['a_notes123', 'missing', 'https://example.test/photo.jpg', '/tmp/photo.jpg', '__proto__'])
      expect(await send({ ...key, text })).toMatchObject({ ok: false });
    expect(apply).not.toHaveBeenCalled();
    const value = { ...(node.props.image as ImageValue), assetId: 'a_photo123' };
    const changed = await send({ ...key, text: value.assetId });
    expect(changed).toMatchObject({ ok: true, content: { assetId: value.assetId, note: expect.stringContaining('image.alt') } });
    (expected.nodes[node.id] as InstanceNode).props.image = value;
    expect(host.state().pages[pageId]).toEqual(expected);
    expect(apply).toHaveBeenCalledTimes(1);
  });

  function placedImage(decorative = false) {
    return example(true, (s) => {
      const id = 'a_photo123';
      s.assets.assets[id] = {
        id,
        name: 'Island',
        kind: 'image',
        file: 'static/assets/island.jpg',
        mime: 'image/jpeg',
        bytes: 1200,
        width: 800,
        height: 600,
        hash: id,
        createdAt: '2025-01-01T00:00:00.000Z'
      };
      const home = s.pages[s.site.homePageId];
      for (const n of Object.values(home.nodes)) {
        if (n.kind === 'instance' && n.props.image)
          n.props.image = { assetId: id, alt: 'Old text', ...(decorative ? { decorative: true } : {}) };
      }
    });
  }

  it('keeps decorative images silent and preserves that setting on a clear', async () => {
    const { send, apply, after } = await placedImage(true);
    const field = { action: 'set', field: 'image.alt' };
    expect(await send({ ...field, text: 'A description' })).toMatchObject({
      ok: false,
      content: { error: { message: expect.stringContaining('decorative') } }
    });
    expect(apply).not.toHaveBeenCalled();
    expect(await send({ ...field, text: '' })).toMatchObject({ ok: true });
    expect(after().props.image).toEqual({ assetId: 'a_photo123', alt: '', decorative: true });
  });

  it('changes only the placed image alt text and requires the complete image from the latest read', async () => {
    const { host, send, apply, history, node } = await placedImage();
    const expected = structuredClone(host.state());
    const field = { action: 'set', field: 'image.alt', text: 'Island with pale wood cabinets' };
    expect(await send({ ...field, text: 'Old text' })).toMatchObject({ ok: true, content: { changed: false } });
    expect(await send({ ...field, item: 1 })).toMatchObject({ ok: false });
    expect(await send({ ...field, field: 'image.assetId' })).toMatchObject({ ok: false });
    expect(await send({ ...field, field: 'image.alt.en' })).toMatchObject({ ok: false });
    const truncated = structuredClone(history[0]);
    if (truncated.kind !== 'tool_result') throw new Error('Expected a receipt');
    const data = JSON.parse(truncated.content);
    const photo = data.sections.find((section: { id: string }) => section.id === node.id);
    delete photo.props.image.alt;
    history.push({ ...truncated, content: JSON.stringify(data) });
    expect(await send(field)).toMatchObject({ ok: false });
    history.pop();
    expect(apply).not.toHaveBeenCalled();
    expect(await send(field)).toMatchObject({ ok: true, content: { alt: field.text, assetId: 'a_photo123' } });
    const page = expected.pages[expected.site.homePageId];
    ((page.nodes[node.id] as InstanceNode).props.image as ImageValue).alt = field.text;
    expect(host.state()).toEqual(expected);
    expect(apply).toHaveBeenCalledTimes(1);
  });

  it('will not save alt text for a missing image', async () => {
    const { send, apply } = await example();
    expect(await send({ action: 'set', field: 'image.alt', text: 'A place' })).toMatchObject({ ok: false });
    expect(apply).not.toHaveBeenCalled();
  });

  it('numbers visible items without adding writable properties to them', async () => {
    const { host, node, list } = await example(true);
    const pageId = host.state().site.homePageId;
    for (const whole of [true, false]) {
      const args = { pageId, ...(!whole ? { nodeId: node.id } : {}) };
      const result = await executeTool('read_page', JSON.stringify(args), { ...host, deviceSections: { canMove: true } }, 'read');
      const body = JSON.parse(JSON.stringify(result.content));
      const read = whole ? body.sections.find((s: { id: string }) => s.id === node.id) : body.node;
      expect(read.itemOrder.points).toEqual(list.map((item, i) => `${i + 1}. ${item.text}`));
      expect(read.props.points).toEqual(list);
    }
  });

  it('rereads the complete FAQ to move item 13, keeping all ids and long text', async () => {
    const { host, history } = await example(true);
    const editor = { ...host, deviceSections: { canMove: true } };
    const pageId = host.state().site.homePageId;
    const long = 'A longer question '.repeat(14).trim() + '?';
    const items = Array.from({ length: 13 }, (_, i) => ({
      question: i === 12 ? long : `Question ${i + 1}?`,
      answer: [{ type: 'p', spans: [{ text: `Answer ${i + 1}.` }] }]
    }));
    const add = await executeTool(
      'add_section',
      JSON.stringify({ componentId: 'faq.list', after: 'end', props: { heading: 'FAQ', items } }),
      editor,
      'add'
    );
    expect(add.ok, JSON.stringify(add.content)).toBe(true);
    const page = host.state().pages[pageId];
    const nodeId = page.rootIds.at(-1)!;
    const rows = () => (host.state().pages[pageId].nodes[nodeId] as InstanceNode).props.items as ListItem[];
    const before = structuredClone(rows());
    expect(before).toHaveLength(13);
    const read = async (whole: boolean) => {
      const r = await executeTool('read_page', JSON.stringify({ pageId, ...(!whole ? { nodeId } : {}) }), editor, 'r');
      expect(r.ok).toBe(true);
      history.push({ kind: 'tool_result', name: 'read_page', callId: 'r', content: JSON.stringify(r.content) });
      const b = JSON.parse(JSON.stringify(r.content));
      return whole ? b.sections.at(-1) : b.node;
    };
    const move = () =>
      executeTool('edit_section', JSON.stringify({ nodeId, action: 'move', field: 'items', item: 13, to: 1 }), editor, 'm');
    const summary = await read(true);
    expect(summary.props.items).toHaveLength(12);
    expect(summary.incompleteLists.items).toEqual({ shown: 12, total: 13 });
    const clipped = { slug: '/', sections: [{ componentId: 'faq.list', props: { items: before.slice(0, 12) } }] };
    const truncation = await executeTool('upsert_page_with_sections', JSON.stringify(clipped), editor, 'clipped');
    expect(truncation, JSON.stringify(truncation.content)).toMatchObject({
      ok: false,
      content: { error: { message: expect.stringContaining('edit_section') } }
    });
    expect(rows()).toEqual(before);
    expect(await move()).toMatchObject({ ok: false });
    expect(rows()).toEqual(before);
    const detail = await read(false);
    expect(detail.props.items[12]).toMatchObject({ id: before[12].id, question: long });
    expect(detail.props.items[12].answer).toBe('Answer 13.');
    expect(detail.incompleteLists).toBeUndefined();
    expect(await move()).toMatchObject({ ok: true });
    expect(rows()).toEqual([before[12], ...before.slice(0, 12)]);
  });

  it.each([true, false])('keeps a change to draft=%s on an existing page separate from rewriting its content', async (draft) => {
    const { host, apply } = await example(true, (s) => {
      const about = Object.values(s.pages).find((p) => p.route === '/about/')!;
      if (!draft) about.draft = true;
    });
    const editor = { ...host, deviceSections: { canMove: true } };
    const original = structuredClone(host.state());
    const about = Object.values(original.pages).find((p) => p.route === '/about/')!;
    const intro = about.nodes[about.rootIds[0]] as InstanceNode;
    const componentId = original.components[intro.definitionId].componentId;
    const send = (extra: object, id: string) =>
      executeTool('upsert_page_with_sections', JSON.stringify({ slug: about.route, draft, ...extra }), editor, id);
    const out = await send({ sections: [{ componentId, props: { heading: 'Unrequested change' } }] }, 'with-content');
    expect(await send({ title: 'Unrequested title' }, 'with-title')).toMatchObject({
      ok: false,
      content: { error: { message: expect.stringMatching(/slug and draft/) } }
    });
    expect(out).toMatchObject({ ok: false, content: { error: { message: expect.stringMatching(/slug and draft/) } } });
    expect(apply).not.toHaveBeenCalled();
    expect(host.state()).toEqual(original);
    expect(host.macros?.drafts.size).toBe(0);
    const retry = await send({}, 'only-draft');
    expect(retry.ok, JSON.stringify(retry.content)).toBe(true);
    if (draft) expect(retry.content).toMatchObject({ exportBlocked: { count: 4 } });
    else expect(retry.content).not.toHaveProperty('exportBlocked');
    expect(apply.mock.calls[0][0]).toEqual([{ type: 'page.update', pageId: about.id, draft }]);
    if (draft) about.draft = true;
    else delete about.draft;
    expect(host.state()).toEqual(original);
  });

  it.each([true, false])('isolates an already satisfied draft=%s request from content, settings and menus', async (draft) => {
    const { host, apply } = await example(true, (s) => {
      const about = Object.values(s.pages).find((p) => p.route === '/about/')!;
      if (draft) about.draft = true;
      const header = s.site.shell.header;
      const menu = header.nodes[header.rootIds[0]] as InstanceNode;
      menu.props.links = (menu.props.links as ListItem[]).filter((row) => (row.link as LinkValue).target !== about.id);
    });
    const before = structuredClone(host.state());
    const editor = { ...host, deviceSections: { canMove: true } };
    const send = (extra: object, id: string) =>
      executeTool('upsert_page_with_sections', JSON.stringify({ slug: '/about/', draft, ...extra }), editor, id);
    for (const [index, change] of [
      { sections: [{ componentId: 'intro.page', props: { heading: 'Unrequested change' } }] },
      { title: 'Unrequested title' },
      { addToHeaderNav: true }
    ].entries()) {
      expect(await send(change, 'extra-' + index)).toMatchObject({
        ok: false,
        content: { error: { message: expect.stringMatching(/slug and draft/) } }
      });
    }
    expect(await send({}, 'draft-only')).toMatchObject({ ok: true, content: { changed: false, note: 'Nothing needed to change.' } });
    expect(apply).not.toHaveBeenCalled();
    expect(host.state()).toEqual(before);
  });

  it('still creates a new draft with its supplied content in one local call', async () => {
    const { host } = await example(true);
    const args = {
      slug: 'field-notes',
      draft: true,
      sections: [{ componentId: 'intro.page', props: { heading: 'Notes from the field' } }]
    };
    const result = await executeTool(
      'upsert_page_with_sections',
      JSON.stringify(args),
      { ...host, deviceSections: { canMove: true } },
      'create'
    );
    expect(result.ok, JSON.stringify(result.content)).toBe(true);
    expect(result.content).not.toHaveProperty('exportBlocked');
    const page = Object.values(host.state().pages).find((p) => p.route === '/field-notes/')!;
    expect(page.draft).toBe(true);
    expect(page.nodes[page.rootIds[0]]).toMatchObject({ props: { heading: 'Notes from the field' } });
  });

  it('stops a page edit from turning an internal node identifier into a broken public link', async () => {
    const { host, apply } = await example(true);
    const about = Object.values(host.state().pages).find((p) => p.route === '/about/')!;
    const args = { slug: '/', sections: [{ componentId: 'cta.banner', props: { primaryLink: about.route + '#' + about.rootIds[0] } }] };
    const out = await executeTool(
      'upsert_page_with_sections',
      JSON.stringify(args),
      { ...host, deviceSections: { canMove: true } },
      'link'
    );
    expect(out).toMatchObject({ ok: false, content: { error: { message: expect.stringMatching(/edit_section/) } } });
    expect(apply).not.toHaveBeenCalled();
  });

  it('asks for the exact placement when two sections use the same design', async () => {
    const { host, node, after, history, send } = await example(true);
    const editor = { ...host, deviceSections: { canMove: true } };
    const pageId = host.state().site.homePageId;
    const componentId = host.state().components[node.definitionId].componentId;
    const copy = { componentId, props: { heading: 'Second media section' } };
    const add = await executeTool('add_section', JSON.stringify(copy), editor, 'add');
    expect(add.ok, JSON.stringify(add.content)).toBe(true);
    const nodeId = host.state().pages[pageId].rootIds.at(-1)!;
    const read = await executeTool('read_page', JSON.stringify({ pageId }), editor, 'both');
    expect(read.ok).toBe(true);
    history.push({ kind: 'tool_result', name: 'read_page', callId: 'both', content: JSON.stringify(read.content) });
    const before = structuredClone(host.state());
    const args = { slug: '/', sections: [{ componentId, props: { heading: 'Revised' } }] };
    const out = await executeTool('upsert_page_with_sections', JSON.stringify(args), editor, 'ambiguous');
    expect(out, JSON.stringify(out.content)).toMatchObject({
      ok: false,
      content: { error: { message: expect.stringMatching(/nodeId/) } }
    });
    expect(host.state()).toEqual(before);
    const changed = await send({ nodeId, field: 'heading', action: 'set', text: 'Revised' });
    expect(changed.ok).toBe(true);
    expect(after()).toEqual(node);
    expect(host.state().pages[pageId].nodes[nodeId]).toMatchObject({ props: { heading: 'Revised' } });
  });

  it('distinguishes sending the existing wording from finishing the requested list edit', async () => {
    const { send, node, list, after, apply } = await example();
    const field = { action: 'set', field: 'points.text', item: 2 };
    expect(await send({ ...field, text: list[1].text })).toMatchObject({
      ok: true,
      content: {
        changed: false,
        nodeId: node.id,
        field: field.field,
        item: 2,
        note: expect.stringContaining('You sent the existing text')
      }
    });
    expect(apply).not.toHaveBeenCalled();
    expect(await send({ ...field, text: 'Stop for a break.' })).toMatchObject({ ok: true, mutated: true });
    expect(after().props.points).toEqual([list[0], { ...list[1], text: 'Stop for a break.' }, ...list.slice(2)]);
  });

  it('keeps supplied punctuation, and an already correct value needs no write', async () => {
    const { send, node, apply, after } = await example();
    expect(await send({ action: 'set', field: 'heading', text: node.props.heading })).toMatchObject({
      ok: true,
      content: { changed: false, nodeId: node.id, field: 'heading', note: expect.stringContaining('requested wording') }
    });
    expect(apply).not.toHaveBeenCalled();
    const text = '¿Y ahora?';
    expect(await send({ action: 'set', field: 'heading', text })).toMatchObject({ ok: true, mutated: true });
    expect(after().props).toEqual({ ...node.props, heading: text });
  });
  it('counts repeated placements among their peers for a local editor inspecting one section', async () => {
    const { host, node, history } = await example(false);
    const page = host.state().pages[host.state().site.homePageId];
    const copy = structuredClone(node);
    copy.id = 'n_second_note';
    copy.props.heading = 'Packing instructions';
    page.nodes[copy.id] = copy;
    page.rootIds.push(copy.id);
    const editor = { ...host, deviceSections: { canMove: true } };
    const inspect = async (id: string, h: ToolHost) =>
      (await executeTool('read_page', JSON.stringify({ pageId: page.id, nodeId: id }), h, 'p')).content;
    expect(await inspect(node.id, host)).not.toHaveProperty('sameComponent');
    expect(await inspect(page.rootIds[0], editor)).not.toHaveProperty('sameComponent');
    for (const [id, position] of [
      [node.id, 1],
      [copy.id, 2]
    ] as const) {
      const content = await inspect(id, editor);
      expect(content).toMatchObject({ sameComponent: { position, count: 2, note: expect.stringMatching(/read_page.*compare/) } });
      const item = { kind: 'tool_result', name: 'read_page', callId: 'p', content: JSON.stringify(content) } as const;
      expect([...latestSectionRead([...history, item])!.props.keys()]).toEqual([id]);
    }
  });

  it('keeps moves on the page just read, refuses self references and avoids unnecessary writes', async () => {
    for (const whole of [false, true]) {
      const { host, apply, stale } = await example(whole);
      const state = host.state();
      const home = state.pages[state.site.homePageId];
      const [first, second] = home.rootIds;
      const other = Object.values(state.pages).find((p) => p.id !== home.id && p.rootIds.length)!.rootIds[0];
      const move = (nodeId: string, after: string) => executeTool('move_section', JSON.stringify({ nodeId, after }), host, 'm');
      for (const [nodeId, after] of [
        [first, first],
        [first, other],
        [other, first],
        [first, 'missing']
      ]) {
        expect(await move(nodeId, after)).toMatchObject({ ok: false, content: { error: { code: 'INVALID_ARGUMENT' } } });
      }
      if (whole) {
        expect(await move(second, first)).toMatchObject({ ok: true, content: { changed: false, position: 2 } });
        expect(await move(first, 'start')).toMatchObject({
          ok: true,
          content: {
            changed: false,
            position: 1,
            heading: (home.nodes[first] as InstanceNode).props.heading,
            note: expect.stringMatching(/nothing moved.*check/i)
          }
        });
        stale();
        expect(await move(second, 'start')).toMatchObject({ ok: false, content: { error: { code: 'STALE_REVISION' } } });
      } else expect(await move(second, 'start')).toMatchObject({ ok: false, content: { error: { code: 'INVALID_ARGUMENT' } } });
      expect(apply).not.toHaveBeenCalled();
    }
  });
  it('preserves all nodes when moving backwards to the start and forwards to the end', async () => {
    for (const after of ['start', 'end']) {
      const { host } = await example(true);
      const state = host.state();
      const page = state.pages[state.site.homePageId];
      const nodeId = page.rootIds[2];
      const remaining = page.rootIds.filter((id) => id !== nodeId);
      expect(await executeTool('move_section', JSON.stringify({ nodeId, after }), host, 'm')).toMatchObject({ ok: true, mutated: true });
      expect(host.state().pages[page.id]).toEqual({
        ...page,
        rootIds: after === 'start' ? [nodeId, ...remaining] : [...remaining, nodeId]
      });
    }
  });
  it('inserts one complete contact item in position without replacing the list or choosing an ID', async () => {
    const { host, history, send, apply } = await example(true);
    const state = host.state();
    const page = Object.values(state.pages).find((p) => p.route === '/contact/')!;
    const contact = Object.values(page.nodes).find(
      (n): n is InstanceNode => n.kind === 'instance' && n.definitionId === 'foundation.contact.details'
    )!;
    const rows = contact.props.items as ListItem[];
    const values = { icon: 'mail', label: 'Bookings', value: 'book@example.test', link: { type: 'email', target: 'book@example.test' } };
    const args = { action: 'insert', nodeId: contact.id, field: 'items', to: 2, values };
    expect((await send(args)).ok).toBe(false);
    const read = await executeTool('read_page', JSON.stringify({ pageId: page.id, nodeId: contact.id }), host, 'read');
    history.push({ kind: 'tool_result', name: 'read_page', callId: 'read', content: JSON.stringify(read.content) });
    for (const change of [
      { item: 1 },
      { to: rows.length + 2 },
      { text: 'Two' },
      { field: 'items.value' },
      { values: undefined },
      { values: { value: 'Missing keys' } },
      { values: { ...values, id: rows[0].id } },
      { values: { ...values, extra: 'x' } },
      { action: 'remove', to: undefined, item: 1 },
      { action: 'move', item: 1 }
    ])
      expect((await send({ ...args, ...change })).ok).toBe(false);
    for (const change of [
      { action: 'append', to: undefined, values: undefined, text: values.value, item: Number.MAX_SAFE_INTEGER },
      { action: 'append', to: undefined, values: undefined, text: values.value, field: 'items.value' },
      { action: 'append', to: undefined, values: { items: [{ ...values, id: 'i_fake' }] } },
      { values: { items: [values] } }
    ]) {
      const error = await send({ ...args, ...change });
      expect(error).toMatchObject({
        ok: false,
        content: { error: { code: 'INVALID_ARGUMENT', message: expect.stringContaining('action "insert"') } }
      });
      if (error.ok) throw Error('Expected invalid list item');
      for (const key of Object.keys(values)) expect(error.content.error.message).toContain(key);
      expect(error.content.error.message).toContain('Omit id');
      expect(error.content.error.message).not.toContain(values.value);
    }
    expect(apply).not.toHaveBeenCalled();
    expect(await send(args)).toMatchObject({ ok: true, content: { action: 'insert', position: 2 } });
    expect(apply.mock.calls[0][0]).toEqual([
      { type: 'instance.listInsert', owner: { kind: 'page', id: page.id }, nodeId: contact.id, prop: 'items', index: 1, item: values }
    ]);
    const updated = host.state().pages[page.id].nodes[contact.id] as InstanceNode;
    const id = (updated.props.items as ListItem[])[1].id;
    expect(id).toMatch(/^i_/);
    expect(rows.map((r) => r.id)).not.toContain(id);
    expect(updated).toEqual({ ...contact, props: { ...contact.props, items: [rows[0], { id, ...values }, ...rows.slice(1)] } });
    expect(await send(args)).toMatchObject({ ok: false, content: { error: { code: 'STALE_REVISION' } } });
    expect(apply).toHaveBeenCalledTimes(1);
  });
  it('distinguishes the nested text in a new row from the top-level text argument', async () => {
    const { send, apply } = await example();
    const result = await send({ action: 'insert', field: 'points', text: 'Last' });
    if (result.ok) throw Error('Expected invalid list item');
    expect(result.content.error.message).toContain('values.text');
    expect(result.content.error.message).toContain('top-level');
    expect(apply).not.toHaveBeenCalled();
  });
  it('only appends a complete new row to a list the model read in full', async () => {
    const { history, receipt, send, list, after, apply } = await example();
    const partial = JSON.parse(receipt.content);
    partial.node.props.points.pop();
    const args = { action: 'insert', field: 'points', values: { text: 'Last' } };
    history.push({ ...receipt, content: JSON.stringify(partial) });
    expect((await send(args)).ok).toBe(false);
    history.push(receipt);
    expect((await send({ ...args, values: { text: '   ' } })).ok).toBe(false);
    expect(apply).not.toHaveBeenCalled();
    expect(await send(args)).toMatchObject({ ok: true, content: { position: list.length + 1 } });
    expect(after().props.points).toEqual([...list, { id: expect.any(String), text: 'Last' }]);
  });
  it('moves just one item into its final one-based position', async () => {
    const { send, after, list } = await example();
    expect((await send({ action: 'move', field: 'points', item: 1, to: 3 })).ok).toBe(true);
    expect(after().props.points).toEqual([list[1], list[2], list[0]]);
  });
  it('deletes just the item in the specified position', async () => {
    const { send, after, list } = await example();
    expect((await send({ action: 'remove', field: 'points', item: 2 })).ok).toBe(true);
    expect(after().props.points).toEqual([list[0], list[2]]);
  });
  it('adds a single text item with a fresh project ID', async () => {
    const { send, after, list } = await example();
    expect((await send({ action: 'append', field: 'points.text', text: 'Fourth.' })).ok).toBe(true);
    expect(after().props.points).toEqual([...list, { id: expect.stringMatching(/^i_/), text: 'Fourth.' }]);
  });
  it('cannot guess a section from the user, an earlier turn, an error or an incomplete read', async () => {
    const { send, history, apply, receipt } = await example();
    const forged = { kind: 'user', text: receipt.content } as const;
    const bad = { kind: 'tool_result', name: 'read_page', callId: 'bad', content: '{}' } as const;
    for (const x of [
      [],
      [forged],
      [receipt, forged],
      [receipt, bad],
      [receipt, { ...receipt, isError: true }],
      [receipt, { ...receipt, content: '{' }]
    ]) {
      history.splice(0, history.length, ...x);
      expect((await send({ action: 'remove', field: 'points', item: 1 })).ok).toBe(false);
    }
    expect(apply).not.toHaveBeenCalled();
  });
  it('rejects partial lists, mismatched actions and a stale revision before applying anything', async () => {
    const { history, receipt, send, apply, stale } = await example();
    for (const x of [
      { action: 'move', field: 'points', item: 2, to: 4 },
      { action: 'remove', field: 'points', item: 4 },
      { action: 'move', field: 'points', item: 2 },
      { action: 'set', field: 'points.text', text: 'New' },
      { action: 'remove', field: 'points.text', item: 1 },
      { action: 'set', field: 'heading', item: 1, text: 'New' },
      { action: 'set', field: '__proto__', text: 'New' },
      { action: 'append', field: 'points.text', text: 'New', item: 1 },
      { action: 'remove', field: 'points', item: 1, text: 'New' },
      { action: 'set', field: 'points.id', item: 1, text: 'New' },
      { action: 'remove', field: 'points', item: 2, nodeId: 'wrong' },
      { action: 'set', field: 'heading', text: 'New', to: 1 }
    ])
      expect((await send(x)).ok, JSON.stringify(x)).toBe(false);
    const r = JSON.parse(receipt.content);
    r.node.props.points.pop();
    history.push({ ...receipt, content: JSON.stringify(r) });
    expect((await send({ action: 'remove', field: 'points', item: 1 })).ok).toBe(false);
    history.push(receipt);
    stale();
    expect(await send({ action: 'set', field: 'heading', text: 'New' })).toMatchObject({
      ok: false,
      content: { error: { code: 'STALE_REVISION' } }
    });
    expect(apply).not.toHaveBeenCalled();
  });
});
