/** A refused step a later one made good, and a provider retry that went through, read as recovered (#6941). */
import { describe, expect, it } from 'vitest';
import type { AiEvent, ChatActivity } from '@shared/api';
import { TOOL_ERROR_CODES } from '@shared/ops';
import type { ModelEvent } from '@agent/types';
import { plainFailure } from '@agent/orchestrator';
import { RECOVERED, RetryRecovery, type RetryCall } from '@agent/retry-recovery';
import { setup, call, finish, useTempDirs } from './helpers/agent-harness';

useTempDirs();

const steps = (events: AiEvent[], tool: string): ChatActivity[] =>
  (events.findLast((e) => e.kind === 'message' && e.message?.activities?.length)?.message?.activities ?? []).filter((a) => a.tool === tool);

describe('which later call makes a refused one good', () => {
  const asked = (name: string, args: object, at: Partial<RetryCall> = {}): RetryCall => ({
    name,
    args: JSON.stringify(args),
    revision: 1,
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
        asked('style_selected_element', { scope: 'all', styles: [{ property: 'gap', value: 'x' }] }),
        asked('style_selected_element', { scope: 'all', styles: [{ property: 'gap', value: '1rem' }] }, { revision: 4 })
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

  it('counts values set in parts only once every one of them has landed', () => {
    const refused = ops([style('color', 'nope'), style('background', 'red')]);
    expect(after(refused, ops([style('background', 'red')]))).toBe(false);
    expect(after(refused, ops([style('background', 'red')]), ops([style('color', 'red')]))).toBe(true);
    expect(after(refused, ops([style('color', 'red'), style('gap', '1rem'), style('background', 'red')]))).toBe(true);
    const text = (value: object) => ops([{ type: 'token.set', tokenId: 'text.heading', value }]);
    expect(after(text({ size: 'x' }), text({ weight: '600' }))).toBe(false);
    expect(after(text({ size: 'x' }), text({ size: '2rem' }))).toBe(true);
  });

  it('takes a change that adds or moves something only as the same whole call, with nothing landed in between', () => {
    const insert = (heading: string) => ({ type: 'node.insert', owner, componentId: 'features.grid', props: { heading } });
    expect(after(ops([insert('A')], 0), ops([insert('A')]))).toBe(true);
    expect(after(ops([insert('A')], 0), ops([insert('B')]))).toBe(false);
    const move = (nodeId: string) => ({ type: 'node.move', owner, nodeId, index: 0 });
    expect(after(ops([move('n_a'), move('n_b')], 0), ops([move('n_b')]), { ...ops([move('n_a')]), revision: 2 })).toBe(false);
    expect(after(ops([insert('A')], 0), { ...ops([insert('A')]), revision: 2 })).toBe(false);
    const item = (text: string, revision: number) =>
      asked('edit_section', { nodeId: 'n_a', action: 'set', field: 'items.title', item: 2, text }, { revision, page: 'pg_a' });
    expect(after(item('A', 1), item('A', 2))).toBe(false);
  });

  it('is a repair of the page it was refused for, and of the latest one sent for it', () => {
    const page = (slug: string, more: object) => asked('upsert_page_with_sections', { slug, ...more });
    const whole = page('/about/', { title: 'About', sections: [{ type: 'a' }, { type: 'b' }] });
    const repair = (slug: string) => page(slug, { repair: true, sections: [{ index: 1, type: 'c' }] });
    expect(after(whole, repair('/about/'))).toBe(true);
    expect(after(whole, repair('/contact/'))).toBe(false);
    const first: ChatActivity = { id: 'a', label: 'Building', status: 'error' };
    const second: ChatActivity = { id: 'b', label: 'Building', status: 'error' };
    const retries = new RetryRecovery();
    retries.refused(first, whole);
    retries.refused(second, page('/about/', { title: 'Us', sections: [{ type: 'd' }] }));
    retries.landed(repair('/about/'));
    expect([first.status, second.status]).toEqual(['error', 'done']);
  });

  it('never takes a History step or a call it cannot read', () => {
    expect(after(asked('step_history', { direction: 'undo' }), asked('step_history', { direction: 'undo' }))).toBe(false);
    const broken = { name: 'apply_operations', args: '{"operations":', revision: 1 };
    expect(after(broken, broken)).toBe(false);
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
    expect(first).toMatchObject({ status: 'done', detail: RECOVERED });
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
    expect(steps(env.events, 'apply_operations')[0].status).toBe('error');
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
    expect(steps(env.events, 'apply_operations')[0]).toMatchObject({ status: 'error', detail: plainFailure('STALE_REVISION', true) });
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
    { type: 'error', code, message: 'Could not reach the provider.', retryAfterMs: 1 }
  ];

  it('says the connection came back once the provider answers, and never shows a check beside the error', async () => {
    const env = await setup([() => fails('network'), () => fails('network'), () => finish('Nothing to change.')]);
    await env.run('Look around');
    expect(steps(env.events, 'provider')).toEqual([
      expect.objectContaining({ status: 'done', label: 'The connection to the provider came back.' })
    ]);
    const shown = env.events.flatMap((e) => e.message?.activities ?? []).filter((a) => a.tool === 'provider');
    expect(shown.some((a) => a.status === 'running' && a.label === 'Could not reach the provider. Retrying…')).toBe(true);
    expect(shown.some((a) => a.status === 'done' && /Could not reach|Retrying/.test(a.label))).toBe(false);
  });

  it('says an overloaded provider answered, not that a connection came back', async () => {
    const env = await setup([() => fails('overloaded'), () => finish('Nothing to change.')]);
    await env.run('Look around');
    expect(steps(env.events, 'provider')[0].label).toBe('The provider answered when it was asked again.');
  });

  it('is a failed step that no longer says it is retrying when the provider never answers', async () => {
    const env = await setup(Array.from({ length: 6 }, () => () => fails('network')));
    const { result } = await env.run('Look around');
    expect(result?.status).toBe('failed');
    expect(steps(env.events, 'provider')).toEqual([expect.objectContaining({ status: 'error', label: 'Could not reach the provider.' })]);
  });
});
