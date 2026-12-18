/** A refused step a later one made good, and a provider retry that went through, read as recovered (#6941). */
import { describe, expect, it } from 'vitest';
import type { AiEvent, ChatActivity } from '@shared/api';
import { TOOL_ERROR_CODES } from '@shared/ops';
import type { ModelEvent } from '@agent/types';
import { plainFailure } from '@agent/orchestrator';
import { RetryRecovery, type RetryCall } from '@agent/retry-recovery';
import { setup, call, finish, useTempDirs } from './helpers/agent-harness';

useTempDirs();

const steps = (events: AiEvent[], tool: string): ChatActivity[] =>
  (events.findLast((e) => e.kind === 'message' && e.message?.activities?.length)?.message?.activities ?? []).filter((a) => a.tool === tool);

describe('which later call makes a refused one good', () => {
  const asked = (name: string, args: object, at: Partial<RetryCall> = {}): RetryCall => ({
    name,
    args: JSON.stringify(args),
    ...at
  });
  /** The refused step after `later` land in order. */
  const after = (refused: RetryCall, ...later: RetryCall[]) => {
    const step: ChatActivity = { id: 'a', label: 'Adjusting styles', status: 'error', detail: 'Refused.' };
    const retries = new RetryRecovery();
    retries.refused(step, refused);
    for (const l of later) retries.landed(l);
    return step.status === 'done';
  };
  const owner = { kind: 'page', id: 'pg_home' };
  const style = (property: string, value: unknown, more: object = {}) => ({
    type: 'node.setStyle',
    owner,
    nodeId: 'n_a',
    scope: 'base',
    property,
    value,
    ...more
  });
  const ops = (operations: object[], expectedRevision = 1) => asked('apply_operations', { expectedRevision, operations });

  it('is one that gives the same target another value, whatever revision it expected', () => {
    expect(after(ops([style('color', 'nope')], 0), ops([style('color', { token: 'color.text' })]))).toBe(true);
    expect(
      after(
        asked('style_selected_element', { scope: 'base', styles: [{ property: 'gap', value: 'x' }] }),
        asked('style_selected_element', { scope: 'base', styles: [{ property: 'gap', value: '1rem' }] })
      )
    ).toBe(true);
  });

  it('is not one that changes another element, property, size, state or page', () => {
    const refused = ops([style('color', 'nope')]);
    for (const other of [
      style('background', 'red'),
      style('color', 'red', { nodeId: 'n_b' }),
      style('color', 'red', { scope: 'phone' }),
      style('color', 'red', { state: 'hover' }),
      style('color', 'red', { owner: { kind: 'page', id: 'pg_b' } })
    ])
      expect(after(refused, ops([other]))).toBe(false);
    const seo = (canonical: string, page: string) => asked('update_page_seo', { pageId: '/', canonical }, { page });
    expect(after(seo('/x/', 'pg_a'), seo('https://example.com/', 'pg_b'))).toBe(false);
    expect(after(seo('/x/', 'pg_a'), seo('https://example.com/', 'pg_a'))).toBe(true);
  });

  it('is one call that sets every refused target, no fewer, no more and no other parts of them', () => {
    const refused = ops([style('color', 'nope'), style('background', 'red')]);
    expect(after(refused, ops([style('color', 'red'), style('background', 'red')]))).toBe(true);
    expect(after(refused, ops([style('background', 'red')]), ops([style('color', 'red')]))).toBe(false);
    expect(after(refused, ops([style('color', 'red'), style('gap', '1rem'), style('background', 'red')]))).toBe(false);
  });

  it('takes a change that adds, moves or resets something only as the same whole call', () => {
    const insert = (heading: string) => ops([{ type: 'node.insert', owner, componentId: 'features.grid', props: { heading } }]);
    expect(after(insert('A'), insert('A'))).toBe(true);
    expect(after(insert('A'), insert('B'))).toBe(false);
    const reset = (value: number) =>
      asked('style_selected_element', { itemId: 'i_1', resetItem: true, scope: 'base', styles: [{ property: 'opacity', value }] });
    const styled = asked('style_selected_element', { itemId: 'i_1', scope: 'base', styles: [{ property: 'opacity', value: 0.5 }] });
    expect(after(reset(2), reset(0.5))).toBe(true);
    expect(after(reset(2), styled)).toBe(false);
    const move = (index: number) => ops([{ type: 'node.move', owner, nodeId: 'n_a', index }]);
    expect(after(move(0), move(1))).toBe(false);
  });

  it('is the next change to land: after another one, a name may mean something else', () => {
    const link = (target: string) => asked('edit_definition_node', { nodeId: 'n_a', content: { link: { type: 'page', target } } });
    const bind = asked('bind_definition_field', { nodeId: 'n_a', field: 'link', binding: { $prop: 'secondaryLink' } });
    expect(after(link('/missing/'), link('/about/'))).toBe(true);
    expect(after(link('/missing/'), bind, link('/about/'))).toBe(false);
    const noindex = ops([{ type: 'site.update', noindex: false }]);
    expect(after(noindex, noindex)).toBe(true);
    expect(after(noindex, ops([{ type: 'site.update', visibility: 'coming-soon' }]), noindex)).toBe(false);
  });

  it('is a repair of the draft a refused page left, through the repairs refused on the way and nothing else', () => {
    const step = (id: string): ChatActivity => ({ id, label: 'Building', status: 'error' });
    const page = (args: object, before: object[], after: object[]) =>
      asked('upsert_page_with_sections', args, { drafts: { before, after } });
    const whole = { slug: '/about/', sections: [{ componentId: 'hero.split' }, { componentId: 'features.grid' }] };
    const repair = { slug: 'about', repair: true, sections: [{ index: 1, componentId: 'features.grid' }] };
    const held = () => ({ pageId: null, sections: [{ componentId: 'hero.split' }, { componentId: 'features.grid' }] });
    const [d1, d2, d3] = [held(), held(), held()];
    const [first, metadata, second, third] = ['a', 'b', 'c', 'd'].map(step);
    const retries = new RetryRecovery();
    retries.refused(first, page(whole, [], [d1]));
    retries.refused(second, page({ ...whole, title: 'Us' }, [d1], [d2]));
    // One that left the draft as it was is no part of it.
    retries.refused(metadata, page({ slug: '/about/', socialImage: 'nope' }, [d2], [d2]));
    retries.refused(third, page(repair, [d2], [d3]));
    retries.landed(page(repair, [d3], []));
    expect([first, metadata, second, third].map((s) => s.status)).toEqual(['error', 'error', 'done', 'done']);
  });

  it('is no repair of a draft replaced since, nor of one refused before the sections moved', () => {
    const step = (): ChatActivity => ({ id: 'a', label: 'Building', status: 'error' });
    const page = (args: object, before: object[], after: object[]) =>
      asked('upsert_page_with_sections', args, { drafts: { before, after } });
    const whole = { slug: '/about/', sections: [{ componentId: 'features.grid' }] };
    const repair = { slug: '/about/', repair: true, sections: [{ index: 0, componentId: 'features.grid' }] };
    const held = () => ({ pageId: null, sections: [{ componentId: 'features.grid' }] });
    const [d1, d2, d3] = [held(), held(), held()];
    const [first, repaired, second] = [step(), step(), step()];
    const replaced = new RetryRecovery();
    replaced.refused(first, page(whole, [], [d1]));
    replaced.refused(repaired, page(repair, [d1], [d2]));
    replaced.refused(second, page({ ...whole, title: 'Us' }, [d2], [d3]));
    replaced.landed(page(repair, [d3], []));
    expect([first, repaired, second].map((s) => s.status)).toEqual(['error', 'error', 'done']);
    const moved = new RetryRecovery();
    const before = step();
    moved.refused(before, page(whole, [], [d1]));
    moved.landed(ops([{ type: 'node.move', owner, nodeId: 'n_b', index: 0 }]));
    moved.landed(page(repair, [d1], []));
    expect(before.status).toBe('error');
  });

  it('is no repair that changes more of its draft than values it gave', () => {
    const repaired = (draft: object, args: object, name = 'upsert_page_with_sections') => {
      const step: ChatActivity = { id: 'a', label: 'Building', status: 'error' };
      const retries = new RetryRecovery();
      retries.refused(step, asked(name, {}, { drafts: { before: [], after: [draft] } }));
      retries.landed(asked(name, { ...args, repair: true }, { drafts: { before: [draft], after: [] } }));
      return step.status === 'done';
    };
    const grid = { componentId: 'features.grid', variant: 'inverse' };
    const page = {
      pageId: null,
      slug: 'a-propos',
      title: 'About',
      translationOf: '/about/',
      sections: [
        { ...grid },
        { ...grid, props: { heading: 'New', items: [{ icon: 'nope', title: 'Care' }] }, placement: { anchor: 'care' } }
      ]
    };
    const items = [{ icon: 'leaf', title: 'Care' }];
    const fix = (section: object, meta: object = {}) =>
      repaired(page, { slug: '/a-propos/', ...meta, sections: [{ index: 1, ...section }] });
    const good = { ...grid, props: { heading: 'New', items } };
    expect(fix(good)).toBe(true);
    expect(fix(good, { title: 'About', translationOf: '/about/' })).toBe(true);
    expect(fix(good, { translationOf: '/contact/' })).toBe(false);
    expect(fix(good, { removeOtherSections: false })).toBe(false);
    expect(fix({ ...good, packId: 'foundation-alt' })).toBe(false);
    expect(fix({ ...good, variant: 'two-columns' })).toBe(false);
    expect(fix({ ...good, componentId: 'features.list' })).toBe(false);
    expect(fix({ ...good, index: 4 })).toBe(false);
    for (const props of [{ items }, { heading: 'New', items: [] }, { heading: 'New', items: [{ title: 'Care' }] }])
      expect(fix({ ...grid, props })).toBe(false);
    expect(fix({ ...good, placement: { anchor: 'care' } })).toBe(true);
    expect(fix({ ...good, placement: { anchor: 'services' } })).toBe(false);
    for (const extra of [{ appear: 'fade' }, { anchor: 'care', appear: 'fade' }]) expect(fix({ ...good, placement: extra })).toBe(false);
    // On a page that exists, what a section changes depends on what is stored there.
    expect(repaired({ ...page, pageId: 'pg_a' }, { slug: '/a-propos/', sections: [{ index: 1, ...good }] })).toBe(false);
    // A component's repair merges its parts in ways its arguments don't show.
    const offer = { args: { name: 'Offer', nodes: [{ id: 'a', text: 'A' }] } };
    expect(repaired(offer, { name: 'Offer', nodes: [{ id: 'a', text: 'B' }] }, 'upsert_managed_component')).toBe(false);
  });

  it('is not one whose target the arguments name by place or by choice, once that may differ', () => {
    const chosen = (variant: string, heading: unknown) => asked('update_selected_props', { variant, props: { heading } });
    expect(after(chosen('inverse', true), chosen('two-columns', 'New'))).toBe(false);
    expect(after(chosen('inverse', true), chosen('inverse', 'New'))).toBe(true);
    const link = (to: string) => ops([{ type: 'page.update', pageId: 'pg_fr', linkTranslationTo: to }]);
    expect(after(link('pg_a'), link('pg_b'))).toBe(false);
    // The order of a batch decides what its later operations find.
    const hide = { type: 'site.update', noindex: false };
    const soon = { type: 'site.update', visibility: 'coming-soon' };
    expect(after(ops([hide, soon]), ops([soon, hide]))).toBe(false);
    expect(after(ops([hide, soon]), ops([{ ...hide, ...soon }]))).toBe(false);
    expect(after(ops([soon, hide]), ops([{ ...soon, visibility: 'public' }, hide]))).toBe(false);
    expect(after(ops([soon, hide]), ops([soon, hide]))).toBe(true);
    const bare = asked('update_selected_props', { props: { heading: 'New' } });
    expect(after(asked('update_selected_props', { variant: null, props: { heading: 'New' } }), bare)).toBe(false);
    const entry = (fields: object) => ops([{ type: 'entry.update', collectionId: 'c', entryId: 'e', ...fields }]);
    const picture = entry({ bodyPicture: { block: 1, caption: 'The hall' } });
    expect(after(picture, picture)).toBe(true);
    expect(after(picture, entry({ body: 'New' }), picture)).toBe(false);
  });

  it('takes an object or an empty value for a retry only when the whole call is the same, since some of it may set nothing', () => {
    const set = (type: string, value: unknown) => ops([{ type, owner, nodeId: 'n_a', name: 'x', value }]);
    for (const type of ['instance.setProp', 'token.set']) {
      expect(after(set(type, 4), set(type, 'New'))).toBe(true);
      expect(after(set(type, { size: '??', body: 'A' }), set(type, { size: '3rem', body: 'A' }))).toBe(false);
      expect(after(set(type, { size: '3rem' }), set(type, { size: '3rem' }))).toBe(true);
      expect(after(set(type, { size: 'x' }), set(type, { weight: '600' }))).toBe(false);
    }
    const props = (props: object, more: object = {}) => asked('update_selected_props', { props, ...more });
    expect(after(props({ heading: 'New', items: [{ title: 'A' }] }), props({ heading: 'New', items: [] }))).toBe(false);
    expect(after(props({}, { anchor: 'top', webmcpToolName: 'b' }), props({}, { anchor: 'top', webmcpToolName: '' }))).toBe(false);
    expect(after(props({}, { anchor: 'to p' }), props({}, { anchor: 'top' }))).toBe(true);
    expect(after(props({}, { anchor: 'to p' }), props({}, { anchor: ' ' }))).toBe(false);
    // A component's own property may have a placement field's name.
    expect(after(props({ anchor: 'plans' }, { anchor: 'pricing' }), props({ anchor: 'plans' }, { anchor: '' }))).toBe(false);
  });

  it('never takes a tool that can land with part of what was asked left out, a History step, or a call it cannot read', () => {
    for (const [name, args] of [
      ['sync_external_source', { sourceId: 'people' }],
      ['replace_site_text', { find: 'Old', replace: 'New' }],
      ['update_site_brand', { siteName: 'New' }],
      ['install_shopify_endpoints', {}]
    ] as const)
      expect(after(asked(name, args), asked(name, args))).toBe(false);
    expect(after(asked('step_history', { direction: 'undo' }), asked('step_history', { direction: 'undo' }))).toBe(false);
    const broken = { name: 'apply_operations', args: '{"operations":' };
    expect(after(broken, broken)).toBe(false);
    const deep = asked('update_page_seo', { pageId: '/' });
    deep.args = `{"pageId":"/","x":${'['.repeat(20_000)}${']'.repeat(20_000)}}`;
    expect(() => after(deep, deep)).not.toThrow();
  });
});

describe('a refused change in a run', () => {
  const homeTitle = (value: object, expectedRevision: number) => ({
    expectedRevision,
    operations: [{ type: 'page.update', ...value }]
  });

  it('reads as recovered once the same change lands', async () => {
    let home = '';
    const env = await setup([
      () => [call('c1', 'apply_operations', homeTitle({ pageId: home, title: 'Welcome' }, 99))],
      () => [call('c2', 'apply_operations', homeTitle({ pageId: home, title: 'Welcome' }, 0))],
      () => finish('Renamed the page.')
    ]);
    home = env.session.state.site.homePageId;
    const { result } = await env.run('Rename the home page to Welcome');
    expect(result?.status).toBe('completed');
    expect(env.session.state.pages[home].title).toBe('Welcome');
    const [first, second] = steps(env.events, 'apply_operations');
    expect(first).toMatchObject({
      status: 'done',
      detail: 'This try was refused, so the same change was tried again, and it worked.'
    });
    expect(second.status).toBe('done');
    expect(second.detail).toBeUndefined();
  });

  it('keeps its marking, with what went wrong, when a step of the same name changed something else', async () => {
    let home = '';
    const env = await setup([
      () => [call('c1', 'apply_operations', homeTitle({ pageId: home, title: 'Welcome' }, 99))],
      () => [call('c2', 'apply_operations', homeTitle({ pageId: home, navLabel: 'Start' }, 0))],
      () => finish('Changed the menu label.')
    ]);
    home = env.session.state.site.homePageId;
    await env.run('Rename the home page to Welcome');
    expect(env.session.state.pages[home].navLabel).toBe('Start');
    expect(steps(env.events, 'apply_operations')[1].status).toBe('done');
    expect(steps(env.events, 'apply_operations')[0]).toMatchObject({
      status: 'error',
      detail: 'The site changed in the meantime. Nothing from this step was applied.'
    });
  });

  it('keeps its marking when the later call left everything as it was', async () => {
    let home = '';
    let title = '';
    const env = await setup([
      () => [call('c1', 'apply_operations', homeTitle({ pageId: home, title: 'Welcome' }, 99))],
      () => [call('c2', 'apply_operations', homeTitle({ pageId: home, title }, 0))],
      () => finish('Done.')
    ]);
    home = env.session.state.site.homePageId;
    title = env.session.state.pages[home].title;
    await env.run('Rename the home page to Welcome');
    expect(env.session.state.pages[home].title).toBe(title);
    expect(steps(env.events, 'apply_operations').map((a) => a.status)).toEqual(['error', 'done']);
  });

  it('is a failure again when the run fails and its changes go back', async () => {
    let home = '';
    const bad = { expectedRevision: 1, operations: [{ type: 'page.update', pageId: 'nope', title: 'X' }] };
    const env = await setup([
      () => [call('c1', 'apply_operations', homeTitle({ pageId: home, title: 'Welcome' }, 99))],
      () => [call('c2', 'apply_operations', homeTitle({ pageId: home, title: 'Welcome' }, 0))],
      () => [call('c3', 'apply_operations', bad)],
      () => [call('c4', 'apply_operations', bad)]
    ]);
    home = env.session.state.site.homePageId;
    const { result } = await env.run('Rename the home page to Welcome');
    expect(result?.status).toBe('failed');
    expect(env.session.state.pages[home].title).not.toBe('Welcome');
    const first = env.events.flatMap((e) => e.message?.activities?.[0] ?? []);
    expect(first.some((a) => a.status === 'done')).toBe(true);
    expect(steps(env.events, 'apply_operations')[0]).toMatchObject({ status: 'error', detail: plainFailure('STALE_REVISION', true) });
  });

  it('is no retry once the author has said something new in between', async () => {
    let home = '';
    const env = await setup([
      () => [call('c1', 'apply_operations', homeTitle({ pageId: home, title: 'Welcome' }, 99))],
      () => {
        expect(env.orch.steer(env.orch.runId!, 'Call it Start instead')).toMatchObject({ ok: true });
        return [call('r1', 'read_project', {})];
      },
      () => [call('c2', 'apply_operations', homeTitle({ pageId: home, title: 'Start' }, 0))],
      () => finish('Renamed the page.')
    ]);
    home = env.session.state.site.homePageId;
    await env.run('Rename the home page to Welcome');
    expect(env.session.state.pages[home].title).toBe('Start');
    expect(steps(env.events, 'apply_operations').map((a) => a.status)).toEqual(['error', 'done']);
  });

  it.each([
    ['', false, 'done'],
    [', unless its menu link was left out', true, 'error']
  ])('repairs a refused page, whose step then reads as recovered%s', async (_, locked, first) => {
    const env = await setup([
      () => [
        call('c1', 'upsert_page_with_sections', {
          slug: 'our-story',
          title: 'Our story',
          addToHeaderNav: true,
          sections: [{ componentId: 'features.grid' }, { componentId: 'features.grid', props: { heading: true } }]
        })
      ],
      () => [
        call('c2', 'upsert_page_with_sections', {
          slug: '/our-story/',
          repair: true,
          sections: [{ index: 1, componentId: 'features.grid', props: { heading: 'Care' } }]
        })
      ],
      () => finish('Built the page.')
    ]);
    const nodeId = env.session.state.site.shell.header.rootIds[0];
    if (locked)
      expect(
        (
          await env.session.apply(
            { operations: [{ type: 'node.setLocked', owner: { kind: 'shell', id: 'header' }, nodeId, locked }] },
            { label: 'Lock' }
          )
        ).ok
      ).toBe(true);
    await env.run('Build a page for our story with two feature sections');
    expect(Object.values(env.session.state.pages).some((p) => p.title === 'Our story')).toBe(true);
    expect(steps(env.events, 'upsert_page_with_sections').map((a) => a.status)).toEqual([first, 'done']);
  });

  it('keeps its marking when the batch tried again made its page without the menu link asked for', async () => {
    const page = (expectedRevision: number) => ({
      expectedRevision,
      operations: [{ type: 'page.create', title: 'Prices', addToNavigation: true }]
    });
    const env = await setup([
      () => [call('c1', 'apply_operations', page(99))],
      () => [call('c2', 'apply_operations', page(env.session.revision))],
      () => finish('Made the page.')
    ]);
    const nodeId = env.session.state.site.shell.header.rootIds[0];
    const lock = { type: 'node.setLocked' as const, owner: { kind: 'shell' as const, id: 'header' as const }, nodeId, locked: true };
    expect((await env.session.apply({ operations: [lock] }, { label: 'Lock' })).ok).toBe(true);
    await env.run('Add a Prices page to the menu');
    expect(steps(env.events, 'apply_operations').map((a) => a.status)).toEqual(['error', 'done']);
  });

  it('in a question, says a question only reads the site', async () => {
    const env = await setup([() => [call('c1', 'update_site_brand', { siteName: 'X' })], () => finish('It is a home page.')]);
    await env.run('What is this?', { mode: 'ask' });
    expect(steps(env.events, 'update_site_brand')[0].detail).toBe('A question only reads the site, so this change was not made.');
  });

  it('says what kind of problem it was for every code, each in its own words', () => {
    const said = TOOL_ERROR_CODES.map((code) => plainFailure(code));
    expect(new Set(said).size).toBe(TOOL_ERROR_CODES.length);
    for (const text of said) expect(text).not.toMatch(/did not work|[A-Z]{2,}_|·/);
    expect(plainFailure('CONFLICT', true)).toBe(`${plainFailure('CONFLICT')} Nothing from this step was applied.`);
  });
});

describe('a provider retry', () => {
  const fails = (code: 'network' | 'overloaded'): ModelEvent[] => [
    {
      type: 'error',
      code,
      message: code === 'network' ? 'Could not reach the provider.' : 'The provider is overloaded.',
      retryAfterMs: 1
    }
  ];

  it('says the connection came back once the provider answers, and never shows a check beside the error', async () => {
    const env = await setup([
      () => fails('network'),
      () => fails('overloaded'),
      () => fails('network'),
      () => finish('Nothing to change.')
    ]);
    await env.run('Look around');
    expect(steps(env.events, 'provider')).toEqual([
      expect.objectContaining({ status: 'done', label: 'The connection to the provider came back.' })
    ]);
    const shown = env.events.flatMap((e) => e.message?.activities ?? []).filter((a) => a.tool === 'provider');
    expect(shown.some((a) => a.status === 'running' && a.label === 'Could not reach the provider. Retrying…')).toBe(true);
    expect(shown.some((a) => a.status === 'done' && /Could not reach|Retrying/.test(a.label))).toBe(false);
  });

  it('is not back until a whole reply has come', async () => {
    const env = await setup([
      () => fails('network'),
      () => [{ type: 'text', delta: 'I will' }, ...fails('network')],
      () => fails('network'),
      () => fails('network')
    ]);
    await env.run('Look around');
    const shown = env.events.flatMap((e) => e.message?.activities ?? []).filter((a) => a.tool === 'provider');
    expect(shown.some((a) => a.status === 'done')).toBe(false);
    expect(steps(env.events, 'provider')[0].status).toBe('error');
  });

  it('says an overloaded provider answered, not that a connection came back', async () => {
    const env = await setup([() => fails('network'), () => fails('overloaded'), () => finish('Nothing to change.')]);
    await env.run('Look around');
    expect(steps(env.events, 'provider')[0].label).toBe('The provider answered when it was asked again.');
  });

  it('is a failed step that no longer says it is retrying when the provider never answers', async () => {
    const env = await setup(Array.from({ length: 6 }, () => () => fails('network')));
    const { result } = await env.run('Look around');
    expect(result?.status).toBe('failed');
    expect(steps(env.events, 'provider')).toEqual([expect.objectContaining({ status: 'error', label: 'Could not reach the provider.' })]);
    expect(env.adapter.requests).toHaveLength(4);
  });
});
