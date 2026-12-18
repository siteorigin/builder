import { describe, expect, it, vi } from 'vitest';
import type { EditOperation } from '@shared/ops';
import { call, finish, pageAtRoute, setup, useTempDirs } from './helpers/agent-harness';

useTempDirs();

type Env = Awaited<ReturnType<typeof setup>>;

const removal = (env: Env, id: string, ops?: EditOperation[]) => {
  const { state, revision } = env.session;
  return [
    call(id, 'apply_operations', {
      expectedRevision: revision,
      scope: { kind: 'site', targetIds: [] },
      operations: ops ?? [
        { type: 'page.remove', pageId: pageAtRoute(state, '/about/')!.id, replacementPageId: pageAtRoute(state, '/contact/')!.id }
      ]
    })
  ];
};

async function review(env: Env, opts: { multiple?: boolean; saved?: string } = {}) {
  const q = () =>
    env.events
      .findLast((e) => e.message?.questions?.at(-1)?.answered === undefined && e.message?.questions?.length)
      ?.message?.questions?.at(-1);
  await vi.waitFor(() => expect(q()).toBeDefined(), { timeout: 3000, interval: 10 });
  const question = q()!;
  expect(question.own).toBe(true);
  expect(question.text).toContain(opts.multiple ? '2 pages' : 'About');
  if (opts.multiple) expect(question.detail).toContain('Home');
  if (opts.saved) expect(question.detail).toContain(opts.saved);
  expect(question.detail).toContain('/about/');
  expect(question.detail).toContain('/contact/');
  const object = opts.multiple ? 'the pages' : 'the page';
  expect(question.choices).toEqual([`Keep ${object}`, opts.saved ? `Delete ${object}` : 'Save a version and delete']);
  return (index: number) =>
    expect(env.orch.answer(env.events.find((e) => e.runId)!.runId!, question.id!, question.choices![index])).toBe(true);
}

describe('an assistant cleaning up pages before launch', () => {
  it('asks before deleting, redirects links, and supports Undo, Redo and restoring the named version', async () => {
    const env = await setup([() => removal(env, 'd'), () => finish('Removed the page.')]);
    const { session } = env;
    const before = structuredClone(session.state);
    const pending = env.run('Remove the About page and use Contact for its links.', { scope: 'site' });
    const decide = await review(env);
    expect(session.state).toEqual(before);
    expect(session.versionsInfo().list).toHaveLength(0);
    decide(1);
    expect((await pending).result?.status).toBe('completed');
    expect(pageAtRoute(session.state, '/about/')).toBeUndefined();
    const [version] = session.versionsInfo().list;
    expect(version.name).toContain('Before deleting');
    expect((await session.undo()).ok).toBe(true);
    expect(session.state.pages).toEqual(before.pages);
    expect(session.state.site).toEqual(before.site);
    expect((await session.redo()).ok).toBe(true);
    expect(pageAtRoute(session.state, '/about/')).toBeUndefined();
    const { review: saved } = await session.reviewVersion(version.id);
    expect((await session.restoreVersion(version.id, saved!.revision)).ok).toBe(true);
    expect(session.state.pages).toEqual(before.pages);
    expect(session.state.site).toEqual(before.site);
  });
  it('keeps declined pages, including if another tool call tries again', async () => {
    const env = await setup([() => removal(env, 'd'), () => removal(env, 'e'), () => finish('Kept it.')]);
    const before = structuredClone(env.session.state);
    const pending = env.run('Review the sample pages.', { scope: 'site' });
    const decide = await review(env);
    decide(0);
    await pending;
    expect(env.session.state).toEqual(before);
    expect(env.session.versionsInfo().list).toHaveLength(0);
    expect(env.session.historyInfo().entries).toHaveLength(0);
  });
  it('requires a deliberate Home replacement even through raw operations', async () => {
    const env = await setup([
      () => removal(env, 'd', [{ type: 'page.remove', pageId: env.session.state.site.homePageId }]),
      () => finish('Which page?')
    ]);
    const before = structuredClone(env.session.state);
    await env.run('Remove the sample Home page.', { scope: 'site' });
    expect(env.session.state).toEqual(before);
    expect(JSON.stringify(env.adapter.requests[1].items)).toContain('replacementPageId');
    expect(env.session.versionsInfo().list).toHaveLength(0);
  });
  it('describes a whole batch including the new Home and can reverse both removals in a single Undo', async () => {
    const env = await setup([
      () => {
        const { state } = env.session;
        const contact = pageAtRoute(state, '/contact/')!.id;
        return removal(env, 'delete', [
          { type: 'page.remove', pageId: pageAtRoute(state, '/about/')!.id, replacementPageId: contact },
          { type: 'page.remove', pageId: state.site.homePageId, replacementPageId: contact }
        ]);
      },
      () => finish('Removed both.')
    ]);
    const { session } = env;
    const before = structuredClone(session.state);
    const pending = env.run('Remove About and Home, use Contact instead.', { scope: 'site' });
    const decide = await review(env, { multiple: true });
    decide(1);
    await pending;
    expect(session.state.site.homePageId).toBe(pageAtRoute(before, '/contact/')!.id);
    expect(Object.keys(session.state.pages)).toHaveLength(Object.keys(before.pages).length - 2);
    expect(session.versionsInfo().list).toHaveLength(1);
    expect((await session.undo()).ok).toBe(true);
    expect(session.state).toEqual(before);
  });
  it('still requires consent after an immediate named save and reuses that complete version', async () => {
    const env = await setup([
      () => [call('v', 'save_version', { name: 'Before launch', when: 'now' })],
      () => removal(env, 'delete'),
      () => finish('Removed About.')
    ]);
    const save = vi.spyOn(env.session, 'saveVersionForRun');
    const pending = env.run('Save a version named Before launch and remove About, using Contact instead.', { scope: 'site' });
    const decide = await review(env, { saved: 'Before launch' });
    expect(pageAtRoute(env.session.state, '/about/')).toBeDefined();
    decide(1);
    await pending;
    expect(pageAtRoute(env.session.state, '/about/')).toBeUndefined();
    expect(save).toHaveBeenCalledOnce();
    expect(env.session.versionsInfo().list).toHaveLength(1);
  });
  it('leaves the pages and versions alone when the request was stopped while waiting', async () => {
    const env = await setup([() => removal(env, 'd')]);
    const before = structuredClone(env.session.state);
    const pending = env.run('Remove About, send its links to Contact.', { scope: 'site' });
    await review(env);
    env.orch.stop();
    await pending;
    expect(env.session.state).toEqual(before);
    expect(env.session.versionsInfo().list).toHaveLength(0);
  });
  it.each(['failure', 'missing files'] as const)('leaves the page intact on version %s', async (cause) => {
    const env = await setup([() => removal(env, 'd'), () => finish('Kept it.')]);
    const before = structuredClone(env.session.state);
    const save = vi
      .spyOn(env.session, 'saveVersionForRun')
      .mockResolvedValue(
        cause === 'failure' ? { ok: false, message: 'No space' } : { ok: true, id: 'ver', name: 'Safety', missing: ['absent.jpg'] }
      );
    const pending = env.run('Remove About and send its links to Contact.', { scope: 'site' });
    const decide = await review(env);
    decide(1);
    await pending;
    expect(save).toHaveBeenCalledOnce();
    expect(env.session.state).toEqual(before);
  });
});
