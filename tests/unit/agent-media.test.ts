/** Library files, images from the web and motion, driven through the scripted agent harness (helpers/agent-harness.ts). */
import { describe, expect, it } from 'vitest';
import { type AiEvent } from '@shared/api';
import { type AgentImages, type RunDelegation } from '@agent/orchestrator';
import type { CanonicalModelRequest } from '@agent/types';
import { ProjectSession } from '../../src/main/project/session';
import { addressesIn, asksToImportImages } from '@agent/editor-nav';
import { type EditOperation } from '@shared/ops';
import type { AssetRecord, InstanceNode, ProjectState } from '@shared/types';
import { importsMotion, usesMotion } from '@generator/motion';
import type { MotionAt, MotionCheckResult } from '@shared/motion-check';
import { generateProject } from '@generator/index';
import { defFile } from '@shared/component-paths';
import { setup, FakeAdapter, call, calls, finish, useTempDirs } from './helpers/agent-harness';

useTempDirs();

describe('deleting a library file the site uses (#2838)', () => {
  const photo = (id: string, name: string) => ({
    id,
    name,
    file: `static/assets/${name}-${id.slice(2)}.png`,
    mime: 'image/png',
    bytes: 1000,
    width: 1200,
    height: 800,
    hash: id,
    kind: 'image' as const,
    createdAt: '2026-01-01T00:00:00Z'
  });
  const archive = photo('a_archive01', 'p01-archive');
  const other = photo('a_other0001', 'p02-courtyard');
  const KEEP = 'Keep the image and its uses';
  const REPLACE = 'Replace it with another image, then delete it';
  const REMOVE = 'Delete it and remove its uses';
  type Env = Awaited<ReturnType<typeof setup>>;
  const hero = (s: ProjectState) => {
    const home = s.pages[s.site.homePageId];
    return {
      owner: { kind: 'page' as const, id: home.id },
      nodeId: home.rootIds[0],
      image: (home.nodes[home.rootIds[0]] as { props: Record<string, unknown> }).props.image as { assetId: string | null } | undefined
    };
  };
  /** Both photos in the library, the archive one shown in the home page's hero, as the author left them. */
  const withPlacedPhoto = async (env: Env, placed = true) => {
    const h = hero(env.session.state);
    const ops = [
      ...[archive, other].map((asset) => ({ type: 'asset.add' as const, asset })),
      ...(placed
        ? [
            {
              type: 'instance.setProp' as const,
              owner: h.owner,
              nodeId: h.nodeId,
              prop: 'image',
              value: { assetId: archive.id, alt: 'The archive' }
            }
          ]
        : [])
    ];
    expect((await env.session.apply({ operations: ops }, { label: 'Import', source: 'user' })).ok).toBe(true);
  };
  const remove = (id: string, env: Env, extra: unknown[] = []) => [
    call(id, 'apply_operations', {
      expectedRevision: env.session.revision,
      scope: { kind: 'site', targetIds: [] },
      operations: [...extra, { type: 'asset.remove', assetId: archive.id }]
    })
  ];
  const unplace = (env: Env) => {
    const h = hero(env.session.state);
    return { type: 'instance.setProp', owner: h.owner, nodeId: h.nodeId, prop: 'image', value: { assetId: null, alt: '' } };
  };
  const question = async (env: Env) => {
    const q = () =>
      [...env.events]
        .reverse()
        .find((e) => e.message?.questions?.length && e.message.questions.at(-1)!.answered === undefined)
        ?.message?.questions?.at(-1);
    for (let i = 0; i < 300 && !q(); i++) await new Promise((res) => setTimeout(res, 10));
    expect(q(), 'the author is asked').toBeDefined();
    return q()!;
  };
  const runIdOf = (env: Env) => env.events.find((e) => e.runId)!.runId!;
  const toolResult = (req: CanonicalModelRequest, id: string) => {
    const item = req.items.find((i) => i.kind === 'tool_result' && i.callId === id) as { content: string } | undefined;
    return item ? JSON.parse(item.content) : undefined;
  };
  /** The request is sent from another page, with the whole site already the run's to change. */
  const from = (env: Env) => {
    const about = env.session.state.site.pageOrder.find((id) => id !== env.session.state.site.homePageId)!;
    return { pageId: about, pageTitle: env.session.state.pages[about].title };
  };

  it('names every place it is used and asks first; keeping it changes nothing, and it cannot be deleted later in the request', async () => {
    const env = await setup([
      () => remove('d1', env),
      // Told the author kept it, a model that removes the use and deletes the file anyway is refused, whole.
      () => remove('d2', env, [unplace(env)]),
      () => finish('Kept it.')
    ]);
    await withPlacedPhoto(env);
    const before = { revision: env.session.revision, state: structuredClone(env.session.state) };
    const pending = env.run('Delete p01-archive.png from the whole project.', from(env));
    const q = await question(env);
    expect(q.text).toBe('Delete “p01-archive”? It is used in one place, listed below.');
    expect(q.choices).toEqual([KEEP, REPLACE, REMOVE]);
    expect(q.detail).toContain(`the "${before.state.pages[before.state.site.homePageId].title}" page (/)`);
    // Nothing changed while the author decides.
    expect(env.session.revision).toBe(before.revision);
    expect(env.orch.answer(runIdOf(env), q.id!, KEEP)).toBe(true);
    const { result } = await pending;
    expect(result?.status).toBe('no-changes');
    expect(toolResult(env.adapter.requests[1], 'd1')).toMatchObject({
      ok: false,
      error: { recoverable: false, message: expect.stringContaining('chose to keep “p01-archive”') }
    });
    expect(toolResult(env.adapter.requests[2], 'd2')).toMatchObject({ ok: false, error: { recoverable: false } });
    // Asked once: the answer stands for the rest of the request.
    expect(
      env.events
        .flatMap((e) => e.message?.questions ?? [])
        .filter((x) => x.text.startsWith('Delete'))
        .map((x) => x.id)
    ).toSatisfy((ids: unknown[]) => new Set(ids).size === 1);
    expect(env.session.revision).toBe(before.revision);
    expect(env.session.state.assets.assets[archive.id]).toBeDefined();
    expect(hero(env.session.state).image?.assetId).toBe(archive.id);
  });

  it('puts back the uses the request already removed when the author keeps the file', async () => {
    const env = await setup([
      // Removes the use first, then deletes the file: the use was there when the request started.
      () => [
        call('u1', 'apply_operations', {
          expectedRevision: env.session.revision,
          scope: { kind: 'site', targetIds: [] },
          operations: [unplace(env)]
        })
      ],
      () => remove('d1', env),
      () => finish('Should not get here.')
    ]);
    await withPlacedPhoto(env);
    const pending = env.run('Delete p01-archive.png from the whole project.', from(env));
    const q = await question(env);
    expect(hero(env.session.state).image?.assetId).toBeNull();
    expect(q.detail).toContain('already removed some of these uses');
    expect(env.orch.answer(runIdOf(env), q.id!, KEEP)).toBe(true);
    const { result } = await pending;
    expect(result?.status).toBe('no-changes');
    expect(result?.summary).toBe('Did not delete “p01-archive”, as you chose. The project was restored to how it was before this request.');
    // Its uses already gone, the author keeps them all or lets them all go: no replacement is offered.
    expect(q.choices).toEqual([KEEP, REMOVE]);
    // The run ended there, rolled back: the hero shows the photo again and the photo is still in the library.
    expect(env.adapter.requests).toHaveLength(2);
    expect(hero(env.session.state).image?.assetId).toBe(archive.id);
    expect(env.session.state.assets.assets[archive.id]).toBeDefined();
  });

  it('removes the uses and the file once the author chooses to', async () => {
    const env = await setup([() => remove('d1', env), () => remove('d2', env, [unplace(env)]), () => finish('Deleted it.')]);
    await withPlacedPhoto(env);
    const pending = env.run('Delete p01-archive.png from the whole project.', from(env));
    const q = await question(env);
    expect(env.orch.answer(runIdOf(env), q.id!, REMOVE)).toBe(true);
    const { result } = await pending;
    // Allowed, the first batch still meets the engine's own refusal: the use is there until a batch removes it.
    expect(toolResult(env.adapter.requests[1], 'd1')).toMatchObject({
      ok: false,
      error: { message: expect.stringContaining('Replace or remove those uses first') }
    });
    expect(toolResult(env.adapter.requests[2], 'd2')).toMatchObject({ ok: true });
    expect(result?.status).toBe('completed');
    expect(env.session.state.assets.assets[archive.id]).toBeUndefined();
    expect(hero(env.session.state).image?.assetId).toBeNull();
  });

  it('deletes a file the author chose to replace only with that replacement', async () => {
    const env = await setup([
      () => remove('d1', env),
      // Removing the use instead of replacing it is not what they chose.
      () => remove('d2', env, [unplace(env)]),
      // Nor taking the use away in the batch that replaces it, which would leave nothing to replace.
      () => remove('d2b', env, [unplace(env), { type: 'asset.replace', assetId: archive.id, withAssetId: other.id }]),
      () => remove('d3', env, [{ type: 'asset.replace', assetId: archive.id, withAssetId: other.id }]),
      () => finish('Replaced and deleted it.')
    ]);
    await withPlacedPhoto(env);
    const pending = env.run('Delete p01-archive.png from the whole project.', from(env));
    const q = await question(env);
    expect(env.orch.answer(runIdOf(env), q.id!, REPLACE)).toBe(true);
    await pending;
    expect(toolResult(env.adapter.requests[1], 'd1')).toMatchObject({
      ok: false,
      error: { recoverable: true, message: expect.stringContaining('asset.replace') }
    });
    expect(toolResult(env.adapter.requests[2], 'd2')).toMatchObject({
      ok: false,
      error: { message: expect.stringContaining('Never remove its uses another way') }
    });
    expect(toolResult(env.adapter.requests[3], 'd2b')).toMatchObject({
      ok: false,
      error: { message: expect.stringContaining('Never remove its uses another way') }
    });
    expect(toolResult(env.adapter.requests[4], 'd3')).toMatchObject({ ok: true });
    expect(env.session.state.assets.assets[archive.id]).toBeUndefined();
    expect(hero(env.session.state).image?.assetId).toBe(other.id);
  });

  it('deletes an unused file without asking', async () => {
    const env = await setup([() => remove('d1', env), () => finish('Deleted it.')]);
    await withPlacedPhoto(env, false);
    const { result } = await env.run('Delete p01-archive.png from the whole project.', from(env));
    expect(toolResult(env.adapter.requests[1], 'd1')).toMatchObject({ ok: true });
    expect(result?.status).toBe('completed');
    expect(env.events.some((e) => e.status === 'awaiting-input')).toBe(false);
    expect(env.session.state.assets.assets[archive.id]).toBeUndefined();
  });

  it('refuses any later change that takes away a use of a file the author kept', async () => {
    const env = await setup([
      () => remove('d1', env),
      // Only the use, in a batch of its own: no deletion for the gate to see, refused as it is saved.
      () => [
        call('u1', 'apply_operations', {
          expectedRevision: env.session.revision,
          scope: { kind: 'site', targetIds: [] },
          operations: [unplace(env)]
        })
      ],
      () => finish('Kept it.')
    ]);
    await withPlacedPhoto(env);
    const revision = env.session.revision;
    const pending = env.run('Delete p01-archive.png from the whole project.', from(env));
    const q = await question(env);
    expect(env.orch.answer(runIdOf(env), q.id!, KEEP)).toBe(true);
    await pending;
    expect(toolResult(env.adapter.requests[2], 'u1')).toMatchObject({
      ok: false,
      error: { code: 'SCOPE_MISMATCH', message: expect.stringContaining('the author chose to keep “p01-archive”') }
    });
    expect(env.session.revision).toBe(revision);
    expect(hero(env.session.state).image?.assetId).toBe(archive.id);
  });

  it('refuses moving a kept file out of a place it is used, though as many uses are left', async () => {
    const env = await setup([
      () => remove('d1', env),
      // The hero's use goes, and the About page's sharing image takes it: the same count, but the hero lost it.
      () => [
        call('m1', 'apply_operations', {
          expectedRevision: env.session.revision,
          scope: { kind: 'site', targetIds: [] },
          operations: [unplace(env), { type: 'page.update', pageId: from(env).pageId, socialImage: archive.id }]
        })
      ],
      () => finish('Kept it.')
    ]);
    await withPlacedPhoto(env);
    const revision = env.session.revision;
    const pending = env.run('Delete p01-archive.png from the whole project.', from(env));
    const q = await question(env);
    expect(env.orch.answer(runIdOf(env), q.id!, KEEP)).toBe(true);
    await pending;
    expect(toolResult(env.adapter.requests[2], 'm1')).toMatchObject({
      ok: false,
      error: { message: expect.stringContaining('the author chose to keep “p01-archive”') }
    });
    expect(env.session.revision).toBe(revision);
    expect(hero(env.session.state).image?.assetId).toBe(archive.id);
  });

  it('keeps the uses while the author answers in their own words', async () => {
    const env = await setup([
      () => remove('d1', env),
      // Their answer chose nothing: taking the use away is still refused.
      () => [
        call('u1', 'apply_operations', {
          expectedRevision: env.session.revision,
          scope: { kind: 'site', targetIds: [] },
          operations: [unplace(env)]
        })
      ],
      () => finish('Left it.')
    ]);
    await withPlacedPhoto(env);
    const revision = env.session.revision;
    const pending = env.run('Delete p01-archive.png from the whole project.', from(env));
    const q = await question(env);
    expect(env.orch.answer(runIdOf(env), q.id!, 'No, leave it for now')).toBe(true);
    await pending;
    expect(toolResult(env.adapter.requests[1], 'd1')).toMatchObject({
      ok: false,
      error: { recoverable: true, message: expect.stringContaining('No, leave it for now') }
    });
    expect(toolResult(env.adapter.requests[2], 'u1')).toMatchObject({
      ok: false,
      error: { message: expect.stringContaining('has not chosen to delete “p01-archive”') }
    });
    expect(env.session.revision).toBe(revision);
    expect(hero(env.session.state).image?.assetId).toBe(archive.id);
  });

  it('deletes a file once the replacement the author chose took over its uses', async () => {
    const env = await setup([
      () => remove('d1', env),
      () => [
        call('r1', 'apply_operations', {
          expectedRevision: env.session.revision,
          scope: { kind: 'site', targetIds: [] },
          operations: [{ type: 'asset.replace', assetId: archive.id, withAssetId: other.id }]
        })
      ],
      () => remove('d2', env),
      () => finish('Replaced and deleted it.')
    ]);
    await withPlacedPhoto(env);
    const pending = env.run('Delete p01-archive.png from the whole project.', from(env));
    const q = await question(env);
    expect(env.orch.answer(runIdOf(env), q.id!, REPLACE)).toBe(true);
    await pending;
    expect(toolResult(env.adapter.requests[2], 'r1')).toMatchObject({ ok: true });
    expect(toolResult(env.adapter.requests[3], 'd2')).toMatchObject({ ok: true });
    expect(env.session.state.assets.assets[archive.id]).toBeUndefined();
    expect(hero(env.session.state).image?.assetId).toBe(other.id);
  });

  describe('several files in one batch (#3098)', () => {
    const fresh = photo('a_fresh0001', 'p03-new-photo');
    const KEEP_ALL = 'Keep these files and their uses';
    const REMOVE_ALL = 'Delete them all and remove their uses';
    /** The archive photo in the home page's hero and the courtyard as the About page's sharing image, a new photo beside them. */
    const withTwoPlaced = async (env: Env) => {
      await withPlacedPhoto(env);
      expect(
        (
          await env.session.apply(
            {
              operations: [
                { type: 'asset.add', asset: fresh },
                { type: 'page.update', pageId: from(env).pageId, socialImage: other.id }
              ]
            },
            { label: 'Import', source: 'user' }
          )
        ).ok
      ).toBe(true);
    };
    /** The new photo takes both places, as a request that replaces the starter photos does. */
    const swap = (id: string, env: Env) => {
      const h = hero(env.session.state);
      return [
        call(id, 'apply_operations', {
          expectedRevision: env.session.revision,
          scope: { kind: 'site', targetIds: [] },
          operations: [
            { type: 'instance.setProp', owner: h.owner, nodeId: h.nodeId, prop: 'image', value: { assetId: fresh.id, alt: 'New' } },
            { type: 'page.update', pageId: from(env).pageId, socialImage: fresh.id }
          ]
        })
      ];
    };
    const removeBoth = (id: string, env: Env) => [
      call(id, 'apply_operations', {
        expectedRevision: env.session.revision,
        scope: { kind: 'site', targetIds: [] },
        operations: [
          { type: 'asset.remove', assetId: archive.id },
          { type: 'asset.remove', assetId: other.id }
        ]
      })
    ];
    const deleteQuestions = (env: Env) =>
      new Set(
        env.events
          .flatMap((e) => e.message?.questions ?? [])
          .filter((x) => x.text.startsWith('Delete'))
          .map((x) => x.id)
      );
    const socialOf = (env: Env) => env.session.state.pages[from(env).pageId].seo.socialImage;
    /** The question asked after the one already answered. */
    const nextQuestion = async (env: Env, answered: string) => {
      const q = () => env.events.flatMap((e) => e.message?.questions ?? []).find((x) => x.id !== answered && x.answered === undefined);
      for (let i = 0; i < 300 && !q(); i++) await new Promise((res) => setTimeout(res, 10));
      expect(q(), 'the author is asked again').toBeDefined();
      return q()!;
    };

    it('asks once about every file the batch deletes, naming each with its places, and deletes them all when the author chooses to', async () => {
      const env = await setup([
        () => swap('s1', env),
        () => removeBoth('d1', env),
        () => finish('Replaced the photos and deleted the old ones.')
      ]);
      await withTwoPlaced(env);
      const pending = env.run('Replace the photos with p03-new-photo and delete the old ones.', from(env));
      const q = await question(env);
      expect(q.text).toBe('Delete 2 files? Each is used on the site, or was before this request: where is listed below.');
      expect(q.choices).toEqual([KEEP_ALL, REMOVE_ALL]);
      expect(q.detail).toContain('“p01-archive” (this request has already removed some of its uses)');
      expect(q.detail).toContain('“p02-courtyard” (this request has already removed some of its uses)');
      expect(q.detail).toContain(`the "${env.session.state.pages[env.session.state.site.homePageId].title}" page (/)`);
      expect(q.detail).toContain('its sharing image');
      expect(q.detail).toMatch(
        /^This request has already removed some of these uses\. Keeping the files puts back everything this request changed\./
      );
      expect(env.orch.answer(runIdOf(env), q.id!, REMOVE_ALL)).toBe(true);
      const { result } = await pending;
      expect(deleteQuestions(env).size).toBe(1);
      expect(toolResult(env.adapter.requests[2], 'd1')).toMatchObject({ ok: true });
      expect(result?.status).toBe('completed');
      expect(env.session.state.assets.assets[archive.id]).toBeUndefined();
      expect(env.session.state.assets.assets[other.id]).toBeUndefined();
      expect(hero(env.session.state).image?.assetId).toBe(fresh.id);
    });

    it('puts back everything the request changed when the author keeps the files, asked once', async () => {
      const env = await setup([() => swap('s1', env), () => removeBoth('d1', env), () => finish('Should not get here.')]);
      await withTwoPlaced(env);
      const pending = env.run('Replace the photos with p03-new-photo and delete the old ones.', from(env));
      const q = await question(env);
      expect(env.orch.answer(runIdOf(env), q.id!, KEEP_ALL)).toBe(true);
      const { result } = await pending;
      expect(deleteQuestions(env).size).toBe(1);
      expect(result?.status).toBe('no-changes');
      expect(result?.summary).toBe(
        'Did not delete “p01-archive”, “p02-courtyard”, as you chose. The project was restored to how it was before this request.'
      );
      expect(env.adapter.requests).toHaveLength(2);
      expect(hero(env.session.state).image?.assetId).toBe(archive.id);
      expect(socialOf(env)).toBe(other.id);
      expect(env.session.state.assets.assets[archive.id]).toBeDefined();
      expect(env.session.state.assets.assets[other.id]).toBeDefined();
    });

    it('keeps every file and its uses while the author answers in their own words, and asks again', async () => {
      const env = await setup([() => removeBoth('d1', env), () => removeBoth('d2', env), () => finish('Left them.')]);
      await withTwoPlaced(env);
      const revision = env.session.revision;
      const pending = env.run('Delete p01-archive and p02-courtyard.', from(env));
      const first = await question(env);
      // Their uses are all there: Replace is a single file's answer, asked for in their own words.
      expect(first.choices).toEqual([KEEP_ALL, REMOVE_ALL]);
      expect(first.detail).not.toContain('already removed');
      expect(env.orch.answer(runIdOf(env), first.id!, 'Only the archive one')).toBe(true);
      const second = await nextQuestion(env, first.id!);
      expect(second.text).toBe(first.text);
      expect(env.orch.answer(runIdOf(env), second.id!, KEEP_ALL)).toBe(true);
      await pending;
      expect(deleteQuestions(env).size).toBe(2);
      expect(toolResult(env.adapter.requests[1], 'd1')).toMatchObject({
        ok: false,
        error: { recoverable: true, message: expect.stringContaining('Only the archive one') }
      });
      // Kept: both files and every use stay as they were.
      expect(env.session.revision).toBe(revision);
      expect(env.session.state.assets.assets[archive.id]).toBeDefined();
      expect(env.session.state.assets.assets[other.id]).toBeDefined();
      expect(hero(env.session.state).image?.assetId).toBe(archive.id);
      expect(socialOf(env)).toBe(other.id);
    });

    it('asks nothing when an earlier answer already refuses the batch, and leaves out a file the author already let go', async () => {
      const env = await setup([
        () => remove('d1', env),
        // The archive photo is kept: a batch that deletes it with another file is refused before anything is asked.
        () => removeBoth('d2', env),
        () => finish('Kept it.')
      ]);
      await withTwoPlaced(env);
      const pending = env.run('Delete p01-archive and p02-courtyard.', from(env));
      const q = await question(env);
      expect(env.orch.answer(runIdOf(env), q.id!, KEEP)).toBe(true);
      await pending;
      expect(toolResult(env.adapter.requests[2], 'd2')).toMatchObject({
        ok: false,
        error: { recoverable: false, message: expect.stringContaining('chose to keep “p01-archive”') }
      });
      expect(deleteQuestions(env).size).toBe(1);
      expect(env.session.state.assets.assets[other.id]).toBeDefined();
    });

    it('weighs every file before asking: a file kept earlier refuses the batch wherever it comes in it', async () => {
      const env = await setup([
        () => remove('d1', env),
        // The undecided courtyard comes first: it is not asked about, since the kept archive refuses the batch anyway.
        () => [
          call('d2', 'apply_operations', {
            expectedRevision: env.session.revision,
            scope: { kind: 'site', targetIds: [] },
            operations: [
              { type: 'asset.remove', assetId: other.id },
              { type: 'asset.remove', assetId: archive.id }
            ]
          })
        ],
        () => finish('Kept them.')
      ]);
      await withTwoPlaced(env);
      const pending = env.run('Delete p01-archive and p02-courtyard.', from(env));
      const q = await question(env);
      expect(env.orch.answer(runIdOf(env), q.id!, KEEP)).toBe(true);
      await pending;
      expect(toolResult(env.adapter.requests[2], 'd2')).toMatchObject({
        ok: false,
        error: { recoverable: false, message: expect.stringContaining('chose to keep “p01-archive”') }
      });
      expect(deleteQuestions(env).size).toBe(1);
      expect(env.session.state.assets.assets[archive.id]).toBeDefined();
      expect(env.session.state.assets.assets[other.id]).toBeDefined();
      expect(socialOf(env)).toBe(other.id);
    });

    it('leaves out a file unused all along and asks once about a file named twice', async () => {
      const env = await setup([
        () => [
          call('d1', 'apply_operations', {
            expectedRevision: env.session.revision,
            scope: { kind: 'site', targetIds: [] },
            operations: [
              unplace(env),
              { type: 'asset.remove', assetId: fresh.id },
              { type: 'asset.remove', assetId: archive.id },
              { type: 'asset.remove', assetId: archive.id }
            ]
          })
        ],
        () => finish('Deleted them.')
      ]);
      await withTwoPlaced(env);
      const pending = env.run('Delete p01-archive and p03-new-photo.', from(env));
      const q = await question(env);
      // The new photo was never used: only the archive photo is asked about, in its own question.
      expect(q.text).toBe('Delete “p01-archive”? It is used in one place, listed below.');
      expect(q.detail).not.toContain('p03-new-photo');
      expect(env.orch.answer(runIdOf(env), q.id!, REMOVE)).toBe(true);
      await pending;
      expect(deleteQuestions(env).size).toBe(1);
    });

    it('asks about only the file whose deletion is still undecided', async () => {
      const env = await setup([() => remove('d1', env), () => removeBoth('d2', env), () => finish('Done.')]);
      await withTwoPlaced(env);
      const pending = env.run('Delete p01-archive and p02-courtyard.', from(env));
      const first = await question(env);
      expect(env.orch.answer(runIdOf(env), first.id!, REMOVE)).toBe(true);
      const second = await nextQuestion(env, first.id!);
      // The archive photo is already the author's to let go, places and all: only the courtyard is asked about, alone.
      expect(second.text).toBe('Delete “p02-courtyard”? It is used in one place, listed below.');
      expect(second.choices).toEqual([KEEP, REPLACE, REMOVE]);
      expect(env.orch.answer(runIdOf(env), second.id!, KEEP)).toBe(true);
      await pending;
      expect(toolResult(env.adapter.requests[2], 'd2')).toMatchObject({
        ok: false,
        error: { message: expect.stringContaining('chose to keep “p02-courtyard”') }
      });
      expect(env.session.state.assets.assets[other.id]).toBeDefined();
    });
  });

  it('asks nothing for a deletion the app would refuse anyway', async () => {
    const env = await setup([
      // Planned against an older revision, then limited to one page, which a deletion always reaches beyond.
      () => [
        call('d1', 'apply_operations', {
          expectedRevision: env.session.revision - 1,
          scope: { kind: 'site', targetIds: [] },
          operations: [{ type: 'asset.remove', assetId: archive.id }]
        })
      ],
      () => [
        call('d2', 'apply_operations', {
          expectedRevision: env.session.revision,
          scope: { kind: 'page', targetIds: [env.session.state.site.homePageId] },
          operations: [{ type: 'asset.remove', assetId: archive.id }]
        })
      ],
      () => finish('Could not.')
    ]);
    await withPlacedPhoto(env);
    await env.run('Delete p01-archive.png from the whole project.', from(env));
    expect(toolResult(env.adapter.requests[1], 'd1')).toMatchObject({ ok: false, error: { code: 'STALE_REVISION' } });
    expect(toolResult(env.adapter.requests[2], 'd2')).toMatchObject({ ok: false, error: { code: 'SCOPE_MISMATCH' } });
    expect(env.events.some((e) => e.status === 'awaiting-input')).toBe(false);
    expect(env.session.state.assets.assets[archive.id]).toBeDefined();
  });
});

describe('importing images from the web (#3272)', () => {
  const LOGO = 'https://kiln.example/img/logo.png';
  const offered = (adapter: FakeAdapter, i = 0) => adapter.requests[i].tools.map((t) => t.name);
  const resultOf = (adapter: FakeAdapter, callId: string) =>
    JSON.parse(
      (adapter.requests.flatMap((r) => r.items).find((i) => i.kind === 'tool_result' && i.callId === callId) as { content: string }).content
    );
  const questions = (events: AiEvent[]) => [...new Map(events.flatMap((e) => e.message?.questions ?? []).map((q) => [q.id, q])).values()];
  /** A library whose every address is a picture of its own, landing as the controller lands one. */
  const web =
    (fetched: string[], after?: (url: string) => void) =>
    (session: ProjectSession): AgentImages => ({
      problem: (url) =>
        /^https?:\/\/(?!localhost)/.test(url) ? null : 'its address leads to this computer or the local network, which is never read',
      add: async (runId, image) => {
        fetched.push(image.url);
        const hash = Buffer.from(image.url).toString('hex');
        const there = Object.values(session.state.assets.assets).find((a) => a.hash === hash);
        if (there) return { ok: true, asset: there, existing: true, ops: [] };
        const n = fetched.length;
        const asset: AssetRecord = {
          id: `a_web${n}`,
          name: `Picture ${n}`,
          file: `static/assets/picture-${n}.png`,
          mime: 'image/png',
          bytes: 10,
          width: 640,
          height: 480,
          hash,
          kind: 'image',
          createdAt: '2026-12-01T00:00:00.000Z',
          ...(image.alt ? { altSuggestion: image.alt } : {})
        };
        const ops: EditOperation[] = [{ type: 'asset.add', asset }];
        const r = await session.apply({ operations: ops }, { label: 'Import image', source: 'ai', runId, history: false });
        after?.(image.url);
        return r.ok ? { ok: true, asset, existing: false, ops } : { ok: false, message: r.error!.message };
      }
    });

  it('imports an address the author wrote without asking, places it, and is undone in the run’s one step', async () => {
    const fetched: string[] = [];
    const env = await setup(
      [
        () => [call('i', 'import_remote_image', { url: LOGO, alt: 'The kiln logo' })],
        () => [
          call('b', 'apply_operations', {
            expectedRevision: env.session.revision,
            operations: [{ type: 'page.update', pageId: env.session.state.site.homePageId, socialImage: 'a_web1' }]
          })
        ],
        // The same picture again is the one the library has, as it was.
        () => [call('i2', 'import_remote_image', { url: LOGO, alt: 'Something else' })],
        () => finish('The logo is in.')
      ],
      { images: web(fetched) }
    );
    const entries = env.session.historyInfo().entries.length;
    await env.run(`Use ${LOGO}, for the home page’s sharing image.`);
    expect(offered(env.adapter)).toContain('import_remote_image');
    expect(questions(env.events)).toEqual([]);
    expect(resultOf(env.adapter, 'i')).toMatchObject({
      ok: true,
      assetId: 'a_web1',
      file: 'static/assets/picture-1.png',
      mime: 'image/png',
      width: 640,
      height: 480,
      altSuggestion: 'The kiln logo'
    });
    expect(resultOf(env.adapter, 'i2')).toMatchObject({ ok: true, assetId: 'a_web1', existing: true, altSuggestion: 'The kiln logo' });
    expect(env.events.flatMap((e) => e.message?.activities ?? []).map((a) => a.label)).toContain('Importing an image from kiln.example');
    expect(Object.keys(env.session.state.assets.assets)).toEqual(['a_web1']);
    const sharing = () => env.session.state.pages[env.session.state.site.homePageId].seo.socialImage;
    expect(sharing()).toBe('a_web1');
    expect(env.session.historyInfo().entries).toHaveLength(entries + 1);
    expect((await env.session.undo()).ok).toBe(true);
    expect(env.session.state.assets.assets).toEqual({});
    expect(sharing()).not.toBe('a_web1');
  });

  it('downloads once for a call delivered again, and records its change once', async () => {
    const fetched: string[] = [];
    const env = await setup(
      [
        () => [call('i', 'import_remote_image', { url: LOGO })],
        () => [call('i', 'import_remote_image', { url: LOGO })],
        () => [call('i', 'import_remote_image', { url: `${LOGO}?other` })],
        () => finish('Done.')
      ],
      { images: web(fetched) }
    );
    await env.run(`Import ${LOGO}`);
    const answers = env.adapter.requests
      .at(-1)!
      .items.flatMap((i) => (i.kind === 'tool_result' && i.callId === 'i' ? [JSON.parse(i.content)] : []));
    expect(fetched).toEqual([LOGO]);
    expect(answers[0]).not.toHaveProperty('existing');
    expect(answers[1]).toMatchObject({ ok: true, assetId: 'a_web1', existing: true });
    expect(answers[2]).toMatchObject({ ok: false, error: { code: 'INVALID_ARGUMENT' } });
    const gone = await setup(
      [
        () => [call('i', 'import_remote_image', { url: LOGO })],
        () => [
          call('d', 'apply_operations', {
            expectedRevision: gone.session.revision,
            operations: [{ type: 'asset.remove', assetId: 'a_web1' }]
          })
        ],
        () => [call('i', 'import_remote_image', { url: LOGO })],
        () => finish('Done.')
      ],
      { images: web([]) }
    );
    await gone.run(`Import ${LOGO}, then take it out`);
    expect(JSON.parse((gone.adapter.requests.at(-1)!.items.at(-1) as { content: string }).content)).toMatchObject({
      ok: false,
      error: { code: 'CONFLICT' }
    });
  });

  it('is never a collaborator’s: it is not offered, and a call made all the same downloads nothing', async () => {
    const fetched: string[] = [];
    const env = await setup([() => [call('i', 'import_remote_image', { url: LOGO })], () => finish('No.')], { images: web(fetched) });
    const delegation: RunDelegation = { guestName: 'Sam', grantId: 'g_1', accept: () => null, check: () => null };
    expect(
      await env.orch.send(
        `Import ${LOGO}`,
        {
          pageId: env.session.state.site.homePageId,
          pageTitle: 'Home',
          selection: null,
          selectionLabel: null,
          viewport: 1280,
          mode: 'edit',
          scope: 'site'
        },
        undefined,
        undefined,
        delegation
      )
    ).toMatchObject({ ok: true });
    await env.idle();
    expect(env.adapter.requests.length).toBeGreaterThan(0);
    expect(offered(env.adapter)).not.toContain('import_remote_image');
    const menu = env.adapter.requests[0].tools.find((t) => t.name === 'request_tools');
    expect(JSON.stringify(menu ?? '')).not.toContain('import_images');
    expect(fetched).toEqual([]);
  });

  it('shows the author an address they did not write before anything is asked of it', async () => {
    const fetched: string[] = [];
    const sent = [
      `${LOGO}?note=secret`,
      'https://kiln.example/img/oven.png',
      'https://cdn.example/a.png',
      'https://cdn.example/b.png',
      'http://localhost/a.png'
    ];
    const env = await setup(
      [() => [calls(...sent.map((url, i): [string, string, unknown] => [`i${i}`, 'import_remote_image', { url }]))], () => finish('Done.')],
      { images: web(fetched) }
    );
    const r = await env.orch.send(`Rebuild https://kiln.example with ${LOGO}`, {
      pageId: env.session.state.site.homePageId,
      pageTitle: 'Home',
      selection: null,
      selectionLabel: null,
      viewport: 1280
    });
    const answers = ['Download this image', 'Download this image', 'Cancel'];
    for (const [n, answer] of answers.entries()) {
      for (let i = 0; i < 300 && questions(env.events).length <= n; i++) await new Promise((res) => setTimeout(res, 10));
      if (n === 0) expect(fetched).toEqual([]);
      expect(env.orch.answer(r.runId!, questions(env.events)[n].id!, answer)).toBe(true);
    }
    await env.idle();
    const asked = questions(env.events);
    // Each address by itself, one at a site already allowed too; a site refused is not asked about again.
    expect(asked.map((q) => [q.text, q.detail])).toEqual([
      ['Download an image from kiln.example into Assets?', sent[0]],
      ['Download an image from kiln.example into Assets?', sent[1]],
      ['Download an image from cdn.example into Assets?', sent[2]]
    ]);
    expect(asked[0].choices).toEqual(['Download this image', 'Cancel']);
    expect(fetched).toEqual(sent.slice(0, 2));
    for (const id of ['i2', 'i3'])
      expect(resultOf(env.adapter, id)).toMatchObject({
        ok: false,
        error: { message: expect.stringMatching(/did not allow images from cdn\.example/) }
      });
    expect(resultOf(env.adapter, 'i4')).toMatchObject({
      ok: false,
      error: { message: expect.stringMatching(/this computer or the local network/) }
    });
  });

  it('is for a request that may change the whole site: a smaller one is told to ask, a question never has it', async () => {
    const fetched: string[] = [];
    const page = await setup([() => [call('i', 'import_remote_image', { url: LOGO })], () => finish('May I?')], { images: web(fetched) });
    await page.run(`Put ${LOGO} on this page`, { scope: 'page' });
    expect(resultOf(page.adapter, 'i')).toMatchObject({
      ok: false,
      error: { code: 'SCOPE_MISMATCH', message: expect.stringMatching(/widenScope: true/) }
    });
    const question = await setup([() => finish('It is a logo.')], { images: web(fetched) });
    await question.run(`What image is ${LOGO}?`, { mode: 'ask' });
    expect(offered(question.adapter)).not.toContain('import_remote_image');
    expect(fetched).toEqual([]);
  });

  it('is reached through request_tools, and one that lands as the run is stopped is rolled back with it', async () => {
    const fetched: string[] = [];
    const env = await setup(
      [
        () => [call('t', 'request_tools', { groups: ['import_images'] })],
        () => [call('i', 'import_remote_image', { url: LOGO })],
        () => finish('Done.')
      ],
      { images: web(fetched, () => env.orch.stop()) }
    );
    const revision = JSON.stringify(env.session.state.assets);
    // Named in the conversation's words, never as an image the app reads: the menu offers it.
    const r = await env.orch.send('Utilise l’enseigne de https://kiln.example', {
      pageId: env.session.state.site.homePageId,
      pageTitle: 'Home',
      selection: null,
      selectionLabel: null,
      viewport: 1280
    });
    for (let i = 0; i < 300 && !questions(env.events).length; i++) await new Promise((res) => setTimeout(res, 10));
    expect(env.orch.answer(r.runId!, questions(env.events)[0].id!, 'Download this image')).toBe(true);
    await env.idle();
    expect(offered(env.adapter)).not.toContain('import_remote_image');
    expect(offered(env.adapter, 1)).toContain('import_remote_image');
    expect(fetched).toEqual([LOGO]);
    expect(JSON.stringify(env.session.state.assets)).toBe(revision);
  });

  it('reads a request’s words and addresses as its author wrote them', () => {
    for (const yes of [
      'Use https://kiln.example/a.webp?v=2 here',
      'Rebuild https://kiln.example for me',
      'Take the logo from www.kiln.example'
    ])
      expect(asksToImportImages(yes), yes).toBe(true);
    for (const no of ['Add a hero image', 'Link the button to https://kiln.example', 'Copy the pricing section'])
      expect(asksToImportImages(no), no).toBe(false);
    expect(addressesIn('See (https://kiln.example/a.png), or https://Kiln.example/b_(1).png#top.')).toEqual([
      'https://kiln.example/a.png',
      'https://kiln.example/b_(1).png'
    ]);
    expect(addressesIn('<https://kiln.example/a.png?q=hi!> "https://kiln.example/b.png?x=1." https://kiln.example/c.png!')).toEqual([
      'https://kiln.example/a.png?q=hi!',
      'https://kiln.example/b.png?x=1.',
      'https://kiln.example/c.png'
    ]);
    expect(addressesIn(`https://kiln.example/${')'.repeat(100_000)}`)).toEqual([]);
    expect(addressesIn('https://kiln.example/a.png?signature=abc_ and https://kiln.example/wiki/Oven_(wood).')).toEqual([
      'https://kiln.example/a.png?signature=abc_',
      'https://kiln.example/wiki/Oven_(wood)'
    ]);
  });
});

describe("the site motion style and each section's entrance (#3499)", () => {
  const editorContext = (req: { items: unknown[] }) =>
    JSON.parse(
      /<editor_context>\n([\s\S]*)\n<\/editor_context>/.exec(
        (req.items.find((i) => (i as { kind?: string }).kind === 'user') as { text: string }).text
      )![1]
    );
  const lastResult = (req: { items: unknown[] }) => JSON.parse((req.items.at(-1) as { content: string }).content);
  const homeOf = (s: ProjectState) => s.pages[s.site.homePageId];
  const gallery = (s: ProjectState) =>
    homeOf(s).rootIds.find((id) => s.components[(homeOf(s).nodes[id] as InstanceNode).definitionId]?.componentId === 'media.gallery')!;
  const pagesJson = (s: ProjectState) => JSON.stringify(s.pages);

  it('adds subtle animation to the whole site as one change to its motion style, which undo takes back', async () => {
    let pagesBefore = '';
    let offered: Record<string, unknown> = {};
    let system = '';
    let reply: Record<string, unknown> = {};
    const env = await setup([
      (req) => {
        pagesBefore = pagesJson(env.session.state);
        offered = (req.tools.find((t) => t.name === 'update_site_brand')!.parameters as { properties: Record<string, unknown> }).properties;
        system = req.system ?? '';
        return [call('m1', 'update_site_brand', { motionEntrance: 'fade', motionSpeed: 'leisurely' })];
      },
      (req) => {
        reply = lastResult(req);
        return finish('Sections now fade in, at a leisurely pace.');
      }
    ]);
    const history = env.session.historyInfo().entries.length;
    const { runId, result } = await env.run('Add subtle animations to my portfolio');
    expect(result?.status).toBe('completed');
    expect(offered.motionEntrance).toMatchObject({ enum: ['', 'none', 'fade', 'lift', 'scale-subtle'] });
    expect(offered.motionSpeed).toMatchObject({ enum: ['brisk', 'standard', 'leisurely'] });
    // The rulebook maps the request onto the vocabulary.
    expect(system).toMatch(/Subtle or calmer: fade, or leisurely speed\. Livelier: lift, brisk speed\./);
    expect(system).toMatch(/Never animate the header, footer, navigation or long-form text/);
    expect(reply).toMatchObject({ ok: true, changed: 1 });
    // One edit of the site's style: no section was touched.
    expect(env.session.state.tokens.motion).toEqual({ entrance: 'fade', speed: 'leisurely' });
    expect(pagesJson(env.session.state)).toBe(pagesBefore);
    expect(result?.changes.map((c) => c.label)).toEqual(["Set the site's default section entrance to fade-in, at a leisurely speed"]);
    expect(env.session.historyInfo().entries.length).toBe(history + 1);
    expect((await env.session.undoGroup(runId)).ok).toBe(true);
    expect(env.session.state.tokens.motion).toBeUndefined();
  });

  it('turns off the animation on the gallery alone, keeping the site style, and reads back where each entrance comes from', async () => {
    let before: Record<string, unknown> = {};
    let after: Record<string, unknown> = {};
    let site: Record<string, unknown> = {};
    let pageRead: Array<Record<string, unknown>> = [];
    let inspected: Record<string, unknown> = {};
    const owner = (s: ProjectState) => ({ kind: 'page' as const, id: s.site.homePageId });
    const env = await setup(
      [
        (req) => {
          site = editorContext(req).project.site;
          return [call('g1', 'read_page', { pageId: env.session.state.site.homePageId, nodeId: gallery(env.session.state) })];
        },
        (req) => {
          before = lastResult(req).node;
          return [
            call('g2', 'apply_operations', {
              expectedRevision: 0,
              scope: { kind: 'site', targetIds: [] },
              operations: [
                {
                  type: 'node.setContent',
                  owner: owner(env.session.state),
                  nodeId: gallery(env.session.state),
                  field: 'appear',
                  value: 'none'
                }
              ]
            })
          ];
        },
        () => [call('g3', 'read_page', { pageId: env.session.state.site.homePageId })],
        (req) => {
          pageRead = lastResult(req).sections;
          after = pageRead.find((s) => s.id === gallery(env.session.state))!;
          return [call('g4', 'inspect_element', { owner: owner(env.session.state), nodeId: homeOf(env.session.state).rootIds[0] })];
        },
        (req) => {
          inspected = lastResult(req);
          return finish('The gallery no longer animates; the rest of the site still lifts in.');
        }
      ],
      { prepare: (s) => void (s.tokens.motion = { entrance: 'lift', speed: 'standard' }) }
    );
    const sibling = () => homeOf(env.session.state).nodes[homeOf(env.session.state).rootIds[0]];
    const { runId, result } = await env.run('Turn off the animation on the gallery');
    expect(result?.status).toBe('completed');
    // The site's style is told once, and the gallery's entrance with its source.
    expect(site.motion).toEqual({ entrance: 'lift', speed: 'standard', source: 'site' });
    expect(before).toMatchObject({ entrance: { preset: 'lift', source: 'site' } });
    expect(before.appear).toBeUndefined();
    expect(after).toMatchObject({ appear: 'none', entrance: { preset: 'none', source: 'own' } });
    // The other sections keep the site's entrance, and inspect_element reads it as read_page does.
    expect(pageRead.find((s) => s.id === sibling().id)).toMatchObject({ entrance: { preset: 'lift', source: 'site' } });
    expect(inspected).toMatchObject({ entrance: { preset: 'lift', source: 'site' } });
    expect(env.session.state.tokens.motion).toEqual({ entrance: 'lift', speed: 'standard' });
    expect((sibling() as InstanceNode).appear).toBeUndefined();
    expect((homeOf(env.session.state).nodes[gallery(env.session.state)] as InstanceNode).appear).toBe('none');
    expect((await env.session.undoGroup(runId)).ok).toBe(true);
    expect((homeOf(env.session.state).nodes[gallery(env.session.state)] as InstanceNode).appear).toBeUndefined();
    expect(env.session.state.tokens.motion).toEqual({ entrance: 'lift', speed: 'standard' });
  });

  it('changes only what the brand call sends: a speed keeps the entrance, "" removes the style, and the same style is no change', async () => {
    const replies: Array<Record<string, unknown>> = [];
    const states: unknown[] = [];
    let env: Awaited<ReturnType<typeof setup>>;
    const next = (id: string, args: Record<string, unknown>) => (req: { items: unknown[] }) => {
      replies.push(lastResult(req));
      states.push(env.session.state.tokens.motion);
      return [call(id, 'update_site_brand', args)];
    };
    env = await setup(
      [
        () => [call('s1', 'update_site_brand', { motionSpeed: 'brisk' })],
        next('s2', { motionEntrance: 'lift', motionSpeed: 'brisk' }),
        next('s3', { motionEntrance: '', motionSpeed: 'brisk', siteName: 'Kept out' }),
        next('s4', { motionEntrance: 'lift', motionSpeed: 'brisk' }),
        next('s5', { motionEntrance: '' }),
        (req) => (replies.push(lastResult(req)), states.push(env.session.state.tokens.motion), finish('Removed the motion style.'))
      ],
      { prepare: (s) => void (s.tokens.motion = { entrance: 'fade', speed: 'leisurely' }) }
    );
    const { result } = await env.run('Make the animation livelier, then remove it');
    expect(result?.status).toBe('completed');
    // A speed alone keeps the entrance the site had.
    expect(replies[0]).toMatchObject({ ok: true, changed: 1 });
    expect(states[0]).toEqual({ entrance: 'fade', speed: 'brisk' });
    expect(replies[1]).toMatchObject({ ok: true, changed: 1 });
    expect(states[1]).toEqual({ entrance: 'lift', speed: 'brisk' });
    // Removing the style while giving it a speed is refused whole: nothing in the call lands.
    expect(replies[2]).toMatchObject({ ok: false });
    expect(JSON.stringify(replies[2])).toMatch(/motionSpeed/);
    expect(states[2]).toEqual({ entrance: 'lift', speed: 'brisk' });
    expect(env.session.state.site.name).not.toBe('Kept out');
    // The style the site already has is no change.
    expect(replies[3]).toMatchObject({ ok: true, note: 'The brand already matches.' });
    expect(replies[4]).toMatchObject({ ok: true, changed: 1 });
    expect(states[4]).toBeUndefined();
    expect(result?.changes.map((c) => c.label)).toEqual([
      "Set the site's default section entrance to fade-in, at a brisk speed",
      "Set the site's default section entrance to lift-in, at a brisk speed",
      "Put the site's motion style back to its theme's default"
    ]);
  });

  it('starts from the theme’s default on a site without a style of its own, and makes a style the site asks for its own (#3510)', async () => {
    const replies: Array<Record<string, unknown>> = [];
    const states: unknown[] = [];
    let told: unknown;
    let env: Awaited<ReturnType<typeof setup>>;
    const next = (id: string, args: Record<string, unknown>) => (req: { items: unknown[] }) => {
      replies.push(lastResult(req));
      states.push(env.session.state.tokens.motion);
      return [call(id, 'update_site_brand', args)];
    };
    env = await setup([
      (req) => ((told = editorContext(req).project.site.motion), [call('t1', 'update_site_brand', { motionSpeed: 'brisk' })]),
      next('t2', { motionEntrance: '' }),
      next('t3', { motionEntrance: 'lift', motionSpeed: 'standard' }),
      next('t4', { motionEntrance: 'none' }),
      (req) => (replies.push(lastResult(req)), states.push(env.session.state.tokens.motion), finish('Done.'))
    ]);
    expect(env.session.state.tokens.motion).toBeUndefined();
    const { result } = await env.run('Make the animation brisker, then put it back');
    expect(result?.status).toBe('completed');
    // Foundation's Lift at the standard speed, told as the theme's.
    expect(told).toEqual({ entrance: 'lift', speed: 'standard', source: 'theme' });
    // A speed alone keeps the theme's entrance, as the site's own style.
    expect(replies[0]).toMatchObject({ ok: true, changed: 1 });
    expect(states[0]).toEqual({ entrance: 'lift', speed: 'brisk' });
    expect(states[1]).toBeUndefined();
    // The theme's own style, asked for by name, becomes the site's: a later theme switch keeps it.
    expect(replies[2]).toMatchObject({ ok: true, changed: 1 });
    expect(states[2]).toEqual({ entrance: 'lift', speed: 'standard' });
    // Turned off, at the speed it had.
    expect(states[3]).toEqual({ entrance: 'none', speed: 'standard' });
    expect(result?.changes.map((c) => c.label)).toEqual([
      "Set the site's default section entrance to lift-in, at a brisk speed",
      "Put the site's motion style back to its theme's default",
      "Set the site's default section entrance to lift-in, at a standard speed",
      "Set the site's default section entrance to none, at a standard speed"
    ]);
  });

  it('cross-fades the pages through update_site_brand, kept by a speed alone and taken out with the style (#3511)', async () => {
    const replies: Array<Record<string, unknown>> = [];
    const states: unknown[] = [];
    let offered: Record<string, unknown> = {};
    let env: Awaited<ReturnType<typeof setup>>;
    const next = (id: string, args: Record<string, unknown>) => (req: { items: unknown[] }) => {
      replies.push(lastResult(req));
      states.push(env.session.state.tokens.motion);
      return [call(id, 'update_site_brand', args)];
    };
    env = await setup([
      (req) => {
        offered = (req.tools.find((t) => t.name === 'update_site_brand')!.parameters as { properties: Record<string, unknown> }).properties;
        // None on a site following its theme's style, which has no page transition, is what it has already.
        return [call('p0', 'update_site_brand', { pageTransition: 'none' })];
      },
      next('p1', { pageTransition: 'cross-fade' }),
      next('p1b', { pageTransition: 'cross-fade' }),
      next('p2', { motionSpeed: 'brisk' }),
      next('p3', { motionEntrance: '', pageTransition: 'none' }),
      next('p4', { pageTransition: 'none' }),
      (req) => (replies.push(lastResult(req)), states.push(env.session.state.tokens.motion), finish('Pages change at once again.'))
    ]);
    const { result } = await env.run('Make the pages cross-fade, livelier, then stop the fade');
    expect(result?.status).toBe('completed');
    expect(offered.pageTransition).toMatchObject({ enum: ['none', 'cross-fade'] });
    expect(replies[0]).toMatchObject({ ok: true, note: 'The brand already matches.' });
    expect(states[0]).toBeUndefined();
    // A transition alone gives the site a style of its own, keeping Foundation's entrance and speed (#3510); the same
    // again is no change.
    expect(replies[1]).toMatchObject({ ok: true, changed: 1 });
    expect(states[1]).toEqual({ entrance: 'lift', speed: 'standard', pageTransition: 'cross-fade' });
    expect(replies[2]).toMatchObject({ ok: true, note: 'The brand already matches.' });
    // A speed alone keeps it.
    expect(states[3]).toEqual({ entrance: 'lift', speed: 'brisk', pageTransition: 'cross-fade' });
    // Removing the whole style while setting its transition is refused whole.
    expect(replies[4]).toMatchObject({ ok: false });
    expect(JSON.stringify(replies[4])).toMatch(/pageTransition/);
    expect(states[4]).toEqual({ entrance: 'lift', speed: 'brisk', pageTransition: 'cross-fade' });
    // None takes the transition out and keeps the rest.
    expect(states[5]).toEqual({ entrance: 'lift', speed: 'brisk' });
    expect(result?.changes.map((c) => c.label)).toEqual([
      "Made the site's pages cross-fade into one another",
      "Set the site's default section entrance to lift-in, at a brisk speed, with pages that cross-fade",
      "Made the site's pages change at once"
    ]);
  });

  it('sends a raw token.setMotion to update_site_brand', async () => {
    let refused = '';
    const env = await setup([
      () => [
        call('r1', 'apply_operations', {
          expectedRevision: 0,
          scope: { kind: 'site', targetIds: [] },
          operations: [{ type: 'token.setMotion', motion: { entrance: 'lift', speed: 'brisk' } }]
        })
      ],
      (req) => ((refused = JSON.stringify(req.items.at(-1))), finish('Use the brand tool.'))
    ]);
    await env.run('Make the animation livelier');
    expect(refused).toMatch(/update_site_brand motionEntrance and motionSpeed/);
    expect(env.session.state.tokens.motion).toBeUndefined();
  });

  it('refuses a raw token.setElementDefault, leaving the site’s element defaults to Site styles (#5386)', async () => {
    let refused = '';
    let offered = '';
    const env = await setup([
      (req) => {
        offered = JSON.stringify(req.tools.find((t) => t.name === 'apply_operations')?.parameters ?? {});
        return [
          call('r1', 'apply_operations', {
            expectedRevision: 0,
            scope: { kind: 'site', targetIds: [] },
            operations: [{ type: 'token.setElementDefault', tag: 'h2', patch: { color: { token: 'color.brand' } } }]
          })
        ];
      },
      (req) => ((refused = JSON.stringify(req.items.at(-1))), finish('Set it in Site styles.'))
    ]);
    await env.run('Make every heading 2 brand coloured');
    expect(offered).not.toContain('token.setElementDefault');
    expect(refused).toMatch(/Site styles, under Elements/);
    expect(env.session.state.tokens.elementDefaults).toBeUndefined();
  });

  it('never offers saved styles from the personal library, and refuses a raw token.applyPreset (#5312)', async () => {
    let refused = '';
    let offered = '';
    const env = await setup([
      (req) => {
        offered = JSON.stringify(req.tools.find((t) => t.name === 'apply_operations')?.parameters ?? {});
        return [
          call('r1', 'apply_operations', {
            expectedRevision: 0,
            scope: { kind: 'site', targetIds: [] },
            operations: [{ type: 'token.applyPreset', styles: { overrides: { 'color.brand': '#123456' }, themeTokens: {}, custom: [] } }]
          })
        ];
      },
      (req) => ((refused = JSON.stringify(req.items.at(-1))), finish('Use token.set.'))
    ]);
    const brand = env.session.state.tokens.overrides['color.brand'];
    await env.run('Use my saved Coast styles');
    expect(offered).not.toContain('token.applyPreset');
    expect(refused).toMatch(/token.applyPreset is not available here/);
    expect(env.session.state.tokens.overrides['color.brand']).toEqual(brand);
  });
});

describe('bespoke motion written in code components (#3512)', () => {
  const lastResult = (req: CanonicalModelRequest) => JSON.parse((req.items.at(-1) as { content: string }).content);
  const offeredOps = (req: CanonicalModelRequest) => JSON.stringify(req.tools.find((t) => t.name === 'apply_operations')?.parameters ?? {});
  const text = (label: string, value: string) => ({ type: 'string', label, default: value });
  /** A hero whose heading comes in word by word, then its text and its button, with the motion helpers. */
  const HERO = `<script>
\timport { reveal, revealWords } from '../runtime/motion.js';
\tlet { heading = 'Quiet rooms by the sea', intro = 'Six cabins, one long shore.', cta = 'Get in touch' } = $props();
</script>

<section class="hero">
\t<h1 use:revealWords>{heading}</h1>
\t<p use:reveal={{ effect: 'fade', delay: 1 }}>{intro}</p>
\t<a href="/contact/" use:reveal={{ delay: 2 }}>{cta}</a>
</section>
`;
  const HERO_PROPS = {
    heading: text('Heading', 'Quiet rooms by the sea'),
    intro: text('Intro', 'Six cabins, one long shore.'),
    cta: text('Button', 'Get in touch')
  };
  const insert = (s: ProjectState, definitionId: string) => ({
    type: 'node.insert',
    owner: { kind: 'page', id: s.site.homePageId },
    parentId: null,
    index: 0,
    definitionId
  });

  it('builds a hero sequenced with the motion helpers, places it, and checks its content shows with motion and with reduced motion', async () => {
    let system = '';
    let made: Record<string, unknown> & { results?: Array<{ definitionId?: string }> } = {};
    const checked: MotionAt[] = [];
    const env = await setup(
      [
        (req) => {
          system = req.system;
          return [
            call('h1', 'apply_operations', {
              expectedRevision: 0,
              operations: [{ type: 'component.createCode', name: 'Sequenced hero', source: HERO, properties: HERO_PROPS }]
            })
          ];
        },
        (req) => {
          made = lastResult(req);
          return [
            call('h2', 'apply_operations', {
              expectedRevision: made.revision,
              operations: [insert(env.session.state, made.results![0].definitionId!)]
            })
          ];
        },
        () =>
          finish(
            'Built a hero whose heading comes in word by word, then its text and its button. The timing of the motion was not checked.'
          )
      ],
      { codeEnabled: true, checkMotion: async (at) => (checked.push(at), { status: 'shown', count: 3 }) }
    );
    const { result } = await env.run('Build a hero whose heading, text and button come in one after another, as a code component');
    expect(result?.status).toBe('completed');
    // The guidance reaches for the helpers first, with the rulebook, and says what the check leaves out.
    expect(system).toContain("import { reveal, revealWords, scrollProgress, marquee } from '../runtime/motion.js'");
    expect(system).toMatch(/Never write your own IntersectionObserver, hide content until a script shows it/);
    expect(system).toMatch(/leave the header, footer, navigation and long-form text still/);
    expect(system).toMatch(/when you write motion, say that its timing was not checked/);
    // A first screen comes in on load with CSS the helpers leave alone, at the epic's ease.
    expect(system).toMatch(/leave what is on screen when the page loads as it is/);
    expect(system).toContain('@media screen and (prefers-reduced-motion: no-preference)');
    expect(system).toContain('cubic-bezier(0.22, 1, 0.36, 1)');
    // Written with the helpers: saved with nothing to warn of, and the site's runtime takes the module.
    expect(made).toMatchObject({ ok: true });
    expect(made).not.toHaveProperty('codeWarnings');
    const def = Object.values(env.session.state.components).find((d) => d.name === 'Sequenced hero')!;
    expect(importsMotion(def)).toBe(true);
    expect(usesMotion(env.session.state)).toBe(true);
    // Checked once, where it is placed, and the card says the timing was not.
    const home = env.session.state.site.homePageId;
    expect(checked).toEqual([{ pageId: home, targets: [{ ctx: `page:${home}`, node: env.session.state.pages[home].rootIds[0] }] }]);
    expect(result?.checks).toContainEqual({
      status: 'pass',
      text: '“Sequenced hero” shows its content on Home once its motion settles, and with reduced motion. The timing of its motion was not checked.'
    });
  });

  it('tells the model what the code check warned of, and sends content the preview check found hidden back to it', async () => {
    const BAD = `<script>\n\timport { onMount } from 'svelte';\n\timport { fly } from 'svelte/transition';\n\tlet { heading = 'Welcome' } = $props();\n\tlet shown = $state(false);\n\tonMount(() => {\n\t\tshown = true;\n\t});\n</script>\n\n{#if shown}\n\t<h1 in:fly={{ y: 12 }}>{heading}</h1>\n{/if}\n`;
    const GOOD = `<script>\n\timport { revealWords } from '../runtime/motion.js';\n\tlet { heading = 'Welcome' } = $props();\n</script>\n\n<h1 use:revealWords>{heading}</h1>\n`;
    const replies: Array<Record<string, unknown>> = [];
    const answers: MotionCheckResult[] = [
      { status: 'hidden', moving: [], reduced: ['“Welcome”'] },
      { status: 'shown', count: 1 }
    ];
    let repair = '';
    let id = '';
    const env = await setup(
      [
        () => [
          call('w1', 'apply_operations', {
            expectedRevision: 0,
            operations: [
              { type: 'component.createCode', name: 'Welcome', source: BAD, properties: { heading: text('Heading', 'Welcome') } }
            ]
          })
        ],
        (req) => {
          const r = lastResult(req);
          replies.push(r);
          id = r.results[0].definitionId;
          return [call('w2', 'apply_operations', { expectedRevision: r.revision, operations: [insert(env.session.state, id)] })];
        },
        () => finish('Added a welcome heading that flies in.'),
        (req) => {
          repair = (req.items.at(-1) as { text: string }).text;
          return [call('w3', 'read_source', { definitionId: id })];
        },
        (req) => {
          const r = lastResult(req);
          // First with a CSS animation of its own beside the helper: the patch's result warns of it too.
          return [
            call('w4', 'apply_source_patch', {
              definitionId: id,
              scope: { kind: 'site' },
              expectedRevision: r.revision,
              expectedHash: r.hash,
              source: `${GOOD}<style>\n\th1 { animation: rise 0.4s both; }\n\t@keyframes rise { from { transform: translateY(12px); } }\n</style>\n`
            })
          ];
        },
        (req) => {
          const r = lastResult(req);
          replies.push(r);
          return [
            call('w5', 'apply_source_patch', {
              definitionId: id,
              scope: { kind: 'site' },
              expectedRevision: r.revision,
              expectedHash: r.hash,
              source: GOOD
            })
          ];
        },
        (req) => {
          replies.push(lastResult(req));
          return finish('The heading now comes in word by word with the motion helpers. Its timing was not checked.');
        }
      ],
      { codeEnabled: true, checkMotion: async () => answers.shift()! }
    );
    const { result } = await env.run('Add a welcome heading that flies in, as code');
    expect(result?.status).toBe('completed');
    // The code was saved, with what the check warned of named at its lines.
    expect(replies[0]).toMatchObject({
      ok: true,
      codeWarnings: [
        { definitionId: id, code: 'MOTION_UNGUARDED', line: 12, message: expect.stringContaining("'../runtime/motion.js'") },
        { definitionId: id, code: 'MOTION_HIDDEN', line: 11, message: expect.stringContaining('use:reveal') }
      ]
    });
    expect(Object.values(env.session.state.components).find((d) => d.id === id)?.kind).toBe('code');
    // What the preview check found went back to the model, which rewrote it with the helpers: a patch's result warns
    // too, and the last has nothing to warn of.
    expect(repair).toContain('On Home, “Welcome” hides “Welcome” from a visitor who asks for reduced motion.');
    expect(replies[1], JSON.stringify(replies[1])).toMatchObject({
      ok: true,
      codeWarnings: [{ definitionId: id, code: 'MOTION_UNGUARDED', line: 8 }]
    });
    expect(replies[2], JSON.stringify(replies[2])).toMatchObject({ ok: true });
    expect(replies[2]).not.toHaveProperty('codeWarnings');
    expect(answers).toEqual([]);
    expect(result?.checks).toContainEqual({
      status: 'pass',
      text: '“Welcome” shows its content on Home once its motion settles, and with reduced motion. The timing of its motion was not checked.'
    });
  });

  it('with Developer mode off, says bespoke code needs it and builds the motion from the entrance fields', async () => {
    let system = '';
    let ops = '';
    let applied: Record<string, unknown> = {};
    const checked: MotionAt[] = [];
    const homeOf = (s: ProjectState) => s.pages[s.site.homePageId];
    const gallery = (s: ProjectState) =>
      homeOf(s).rootIds.find((n) => s.components[(homeOf(s).nodes[n] as InstanceNode).definitionId]?.componentId === 'media.gallery')!;
    const env = await setup(
      [
        (req) => {
          system = req.system;
          ops = offeredOps(req);
          const s = env.session.state;
          return [
            call('d1', 'apply_operations', {
              expectedRevision: 0,
              scope: { kind: 'site', targetIds: [] },
              operations: [
                {
                  type: 'node.setContent',
                  owner: { kind: 'page', id: s.site.homePageId },
                  nodeId: gallery(s),
                  field: 'appear',
                  value: 'lift'
                }
              ]
            })
          ];
        },
        (req) => {
          applied = lastResult(req);
          return finish(
            'Writing that reveal as code needs Developer mode, which is off, so the gallery now lifts in as it scrolls into view instead.'
          );
        }
      ],
      { codeEnabled: false, checkMotion: async (at) => (checked.push(at), { status: 'shown', count: 1 }) }
    );
    const { result } = await env.run('Reveal the gallery images in a custom sequence as they scroll in');
    // Code is not offered, and the run is told what to say and what to use instead.
    expect(ops).not.toContain('"component.createCode"');
    expect(system).not.toContain('Motion in code');
    expect(system).toMatch(
      /writing it as code needs a code component, which needs Developer mode, and that is off\. Say so, and build it with the entrance fields instead: appear \(fade, lift, scale-subtle\), appearFrom \("above" for a lift that comes down\), appearDelay 1 to 3 \(steps\)/
    );
    for (const field of [
      'a heading\'s appear "words" or "lines"',
      'an image\'s appear ("settle", or "reveal"',
      "appearStagger: true on a design's repeat whose item has an entrance",
      'a gallery\'s imageEntrance "settle"',
      'upsert_managed_component'
    ])
      expect(system).toContain(field);
    expect(applied).toMatchObject({ ok: true });
    expect((homeOf(env.session.state).nodes[gallery(env.session.state)] as InstanceNode).appear).toBe('lift');
    // The entrance landed; the bespoke part waits on the setting, which the result offers. No code, so no motion check.
    expect(result).toMatchObject({ status: 'partial', needs: 'developer-mode' });
    expect(checked).toEqual([]);
    // Content mode leaves code out too, but Developer mode is on: nothing says it is off.
    const content = await setup([() => finish('Done.')], { codeEnabled: true, prepare: (s) => void (s.manifest.editingMode = 'content') });
    await content.run('Reveal the gallery images in a custom sequence as they scroll in');
    expect(content.adapter.requests[0].system).not.toContain('needs Developer mode, and that is off');
  });

  it('checks a component on no page in its own preview, and lists what stays hidden after one repair without undoing it', async () => {
    const FADE = `<script>\n\timport { reveal } from '../runtime/motion.js';\n\tlet { heading = 'Welcome' } = $props();\n</script>\n\n<h1 use:reveal={{ effect: 'fade' }}>{heading}</h1>\n`;
    const checked: MotionAt[] = [];
    let nudge = '';
    const env = await setup(
      [
        () => [
          call('n1', 'apply_operations', {
            expectedRevision: 0,
            operations: [
              { type: 'component.createCode', name: 'Welcome', source: FADE, properties: { heading: text('Heading', 'Welcome') } }
            ]
          })
        ],
        () => finish('Made a welcome heading that fades in.'),
        (req) => {
          nudge = (req.items.at(-1) as { text: string }).text;
          return finish('It shows as written.');
        }
      ],
      { codeEnabled: true, checkMotion: async (at) => (checked.push(at), { status: 'hidden', moving: ['“Welcome”'], reduced: [] }) }
    );
    const { result } = await env.run('Make a welcome heading component that fades in, as code');
    const def = Object.values(env.session.state.components).find((d) => d.name === 'Welcome')!;
    // Alone in its isolated preview, once for the revision: the second finish changed nothing.
    expect(checked).toEqual([{ definitionId: def.id }]);
    expect(nudge).toContain('In its preview, “Welcome” still hides “Welcome” once its motion has settled.');
    // Sent back once; what is left is listed, and the component kept.
    expect(result?.checks).toContainEqual({
      status: 'issue',
      text: 'In its preview, “Welcome” still hides “Welcome” once its motion has settled. The timing of its motion was not checked.'
    });
    expect(result?.canUndo).toBe(true);
    expect(def.kind).toBe('code');
  });
});

describe('the AI sequencing a hero’s entrances (#3509)', () => {
  const lastResult = (req: { items: unknown[] }) => JSON.parse((req.items.at(-1) as { content: string }).content);
  /** A hero whose heading reveals its words, then its text fades in a step later, then its button comes down from above two steps later. */
  const HERO_ARGS = {
    name: 'Sequenced hero',
    description: 'A heading, a line of text and a button that come in one after another.',
    category: 'hero',
    properties: [
      { type: 'string', name: 'heading', label: 'Heading', default: 'Homes built around the way you live' },
      { type: 'string', name: 'lead', label: 'Text', default: 'A calm studio for homes and workplaces.' },
      { type: 'string', name: 'buttonLabel', label: 'Button text', default: 'Get in touch' },
      { type: 'link', name: 'buttonLink', label: 'Button link', default: '' }
    ],
    nodes: [
      { kind: 'element', id: 'root', tag: 'section', children: ['heading', 'copy', 'actions'] },
      { kind: 'text', id: 'heading', tag: 'h1', text: { $prop: 'heading' }, appear: 'words' },
      { kind: 'element', id: 'copy', children: ['lead'], appear: 'fade', appearDelay: 1 },
      { kind: 'text', id: 'lead', tag: 'p', text: { $prop: 'lead' } },
      { kind: 'element', id: 'actions', children: ['button'], appear: 'lift', appearFrom: 'above', appearDelay: 2 },
      { kind: 'link', id: 'button', link: { $prop: 'buttonLink' }, label: { $prop: 'buttonLabel' }, appearance: 'primary' }
    ]
  };

  it('builds a hero whose parts come in one after another, places it, and reads the sequence back', async () => {
    let offered = '';
    let built: Record<string, unknown> = {};
    let placed = '';
    let read: Record<string, unknown> = {};
    const env = await setup([
      (req) => {
        offered = JSON.stringify(req.tools.find((t) => t.name === 'upsert_managed_component')!.parameters);
        return [call('h1', 'upsert_managed_component', { ...HERO_ARGS, placeOnPage: { pageId: env.session.state.site.homePageId } })];
      },
      (req) => {
        built = lastResult(req);
        placed = (built.placed as { nodeId?: string } | undefined)?.nodeId ?? '';
        return [call('h2', 'read_component', { definitionId: built.definitionId, structure: true })];
      },
      (req) => {
        read = lastResult(req);
        return finish('The hero’s heading comes in first, then its text, then its button from above.');
      }
    ]);
    const { result } = await env.run(
      'Build a hero whose heading, text and button come in one after another, the button dropping in from above'
    );
    expect(result?.status).toBe('completed');
    // The full model is offered both.
    expect(offered).toContain('"appearFrom"');
    expect(offered).toContain('"appearDelay"');
    expect(built).toMatchObject({ ok: true });
    const s = env.session.state;
    const def = s.components[built.definitionId as string];
    expect(def.tree!.nodes.heading).toMatchObject({ appear: 'words' });
    expect(def.tree!.nodes.copy).toMatchObject({ appear: 'fade', appearDelay: 1 });
    expect(def.tree!.nodes.actions).toMatchObject({ appear: 'lift', appearFrom: 'above', appearDelay: 2 });
    expect(
      placed || Object.values(s.pages[s.site.homePageId].nodes).some((n) => n.kind === 'instance' && n.definitionId === def.id)
    ).toBeTruthy();
    // Read back as written.
    expect(JSON.stringify(read)).toMatch(/"appearFrom":"above"/);
    expect(JSON.stringify(read)).toMatch(/"appearDelay":2/);
    // And the site brings each part in after its own wait.
    const file = generateProject(s).get(defFile(def))!;
    expect(file).toMatch(/data-appear="fade" data-appear-delay="1"/);
    expect(file).toMatch(/data-appear="lift" data-appear-from="above" data-appear-delay="2"/);
  });

  it('refuses a delay out of range by its path, and applies nothing', async () => {
    let reply: Record<string, unknown> = {};
    const env = await setup([
      () => [
        call('h1', 'upsert_managed_component', {
          ...HERO_ARGS,
          nodes: HERO_ARGS.nodes.map((n) => (n.id === 'copy' ? { ...n, appearDelay: 5 } : n))
        })
      ],
      (req) => {
        reply = lastResult(req);
        return finish('That delay is too long.');
      }
    ]);
    const before = Object.keys(env.session.state.components).length;
    await env.run('Build a hero whose text waits a long time');
    expect(reply).toMatchObject({ ok: false });
    expect(JSON.stringify(reply)).toMatch(/nodes\[2\]\.appearDelay/);
    expect(Object.keys(env.session.state.components)).toHaveLength(before);
  });
});

describe('scroll motion on a selected container (#5055)', () => {
  const MOTION = { preset: 'rise', distance: 32, start: 10, end: 70 };
  const BOX = 'el_box';
  const refFor = (env: Awaited<ReturnType<typeof setup>>, nodeId: string) => {
    const pageId = env.session.state.site.homePageId;
    return {
      pageId,
      pageTitle: 'Home',
      selection: { owner: { kind: 'page' as const, id: pageId }, instancePath: [], nodeId },
      selectionLabel: 'Box',
      viewport: 1280
    };
  };
  const withBox = (s: ProjectState, extra: Record<string, unknown> = {}) => {
    const home = s.pages[s.site.homePageId];
    home.nodes[BOX] = { id: BOX, kind: 'element', tag: 'div', children: ['tx_in'], ...extra } as never;
    home.nodes.tx_in = { id: 'tx_in', kind: 'text', tag: 'p', text: 'Hi' } as never;
    home.rootIds.push(BOX);
  };
  const motionOf = (env: Awaited<ReturnType<typeof setup>>) =>
    (env.session.state.pages[env.session.state.site.homePageId].nodes[BOX] as { scrollMotion?: unknown }).scrollMotion;
  const op = (env: Awaited<ReturnType<typeof setup>>, nodeId: string, motion: unknown) => ({
    type: 'node.setScrollMotion',
    owner: { kind: 'page', id: env.session.state.site.homePageId },
    nodeId,
    motion
  });
  const offersIt = (req: { tools: Array<{ name: string; parameters: unknown }> }) =>
    JSON.stringify(req.tools.find((t) => t.name === 'apply_operations')?.parameters).includes('node.setScrollMotion');
  const batch = (env: Awaited<ReturnType<typeof setup>>, o: unknown) => ({ expectedRevision: env.session.revision, operations: [o] });
  const lastResult = (env: Awaited<ReturnType<typeof setup>>) => JSON.stringify(env.adapter.requests.at(-1)!.items.at(-1));

  it('offers the operation and the container’s motion only while an eligible container is selected, and sets then clears it', async () => {
    const env = await setup(
      [
        () => [call('m1', 'apply_operations', batch(env, op(env, BOX, MOTION)))],
        () => [call('m2', 'apply_operations', batch(env, op(env, BOX, null)))],
        () => finish('Done.')
      ],
      { prepare: (s) => withBox(s) }
    );
    await env.run('Make this box rise as it scrolls into view, then take it off again', refFor(env, BOX));
    const first = env.adapter.requests[0];
    expect(offersIt(first)).toBe(true);
    // Its readback says how it is set, and the clear that follows leaves it as it was.
    expect(JSON.stringify(first.items)).toContain('node.setScrollMotion');
    expect(motionOf(env)).toBeUndefined();
    expect(env.adapter.requests).toHaveLength(3);
    expect(lastResult(env)).toMatch(/ok\W+true/);
  });

  it('writes the motion it is sent, and reads it back on the selection', async () => {
    const env = await setup([() => [call('m1', 'apply_operations', batch(env, op(env, BOX, MOTION)))], () => finish('Done.')], {
      prepare: (s) => withBox(s)
    });
    await env.run('Make this box rise as it scrolls into view', refFor(env, BOX));
    expect(motionOf(env)).toEqual(MOTION);
    const again = await setup([() => finish('Nothing.')], { prepare: (s) => withBox(s, { scrollMotion: MOTION }) });
    await again.run('What does this box do on scroll?', refFor(again, BOX));
    expect(JSON.stringify(again.adapter.requests[0].items).replace(/\\n|\\"|\s/g, '')).toContain(
      'current:{preset:rise,distance:32,start:10,end:70}'
    );
  });

  it('sets each other preset, a fade without a distance and a slide with one, and refuses a fade sent a distance (#5203)', async () => {
    for (const motion of [
      { preset: 'fade', start: 0, end: 60 },
      { preset: 'scale', start: 5, end: 50 },
      { preset: 'slide-left', distance: 20, start: 0, end: 80 },
      { preset: 'slide-right', distance: 64, start: 0, end: 100 }
    ]) {
      const env = await setup([() => [call('m1', 'apply_operations', batch(env, op(env, BOX, motion)))], () => finish('Done.')], {
        prepare: (s) => withBox(s)
      });
      await env.run('Make this box move as it scrolls into view', refFor(env, BOX));
      expect(motionOf(env)).toEqual(motion);
    }
    // The tool's schema names every preset, and a distance only for those that travel.
    const env = await setup(
      [
        () => [call('m1', 'apply_operations', batch(env, op(env, BOX, { preset: 'fade', distance: 24, start: 0, end: 60 })))],
        () => finish('Done.')
      ],
      { prepare: (s) => withBox(s) }
    );
    await env.run('Make this box fade in', refFor(env, BOX));
    const schema = JSON.stringify(env.adapter.requests[0].tools.find((t) => t.name === 'apply_operations')?.parameters);
    for (const preset of ['rise', 'fade', 'scale', 'slide-left', 'slide-right']) expect(schema).toContain(`"${preset}"`);
    expect(motionOf(env)).toBeUndefined();
    expect(lastResult(env)).not.toMatch(/ok\W+true/);
  });

  it('takes the shared schema’s validation errors without changing the page', async () => {
    const env = await setup(
      [() => [call('m1', 'apply_operations', batch(env, op(env, BOX, { ...MOTION, start: 80, end: 20 })))], () => finish('Done.')],
      { prepare: (s) => withBox(s) }
    );
    await env.run('Make this box rise', refFor(env, BOX));
    expect(motionOf(env)).toBeUndefined();
    expect(lastResult(env)).toMatch(/start must be less than end/);
  });

  it('refuses a locked container, and leaves it as it is', async () => {
    const env = await setup([() => [call('m1', 'apply_operations', batch(env, op(env, BOX, MOTION)))], () => finish('Done.')], {
      prepare: (s) => withBox(s, { locked: true })
    });
    await env.run('Make this box rise', refFor(env, BOX));
    // Not offered for it, and a send is refused all the same.
    expect(offersIt(env.adapter.requests[0])).toBe(false);
    expect(motionOf(env)).toBeUndefined();
    expect(lastResult(env)).toMatch(/SCOPE_MISMATCH.*cannot move/);
  });

  it('refuses a selection that is not a page container, and one that is not the container sent', async () => {
    const env = await setup(
      [
        () => [call('m1', 'apply_operations', batch(env, op(env, BOX, MOTION)))],
        () => [
          call('m2', 'apply_operations', batch(env, op(env, env.session.state.pages[env.session.state.site.homePageId].rootIds[0], MOTION)))
        ],
        () => finish('Done.')
      ],
      { prepare: (s) => withBox(s) }
    );
    const home = env.session.state.pages[env.session.state.site.homePageId];
    // A section placement selected: not a container.
    await env.run('Make this rise', refFor(env, home.rootIds[0]));
    const [asked, second] = env.adapter.requests;
    expect(offersIt(asked)).toBe(false);
    expect(motionOf(env)).toBeUndefined();
    expect(JSON.stringify(second.items.at(-1))).toContain('SCOPE_MISMATCH');
    // The selected section itself is no container: refused, not sent to the engine.
    expect(JSON.stringify(env.adapter.requests[2].items.at(-1))).toMatch(/SCOPE_MISMATCH.*cannot move/);
  });

  it('takes scroll motion on its own: a batch that also copies into the container is refused whole', async () => {
    const env = await setup(
      [
        () => [
          call('m1', 'apply_operations', {
            expectedRevision: env.session.revision,
            operations: [
              op(env, BOX, MOTION),
              {
                type: 'node.copy',
                owner: { kind: 'page', id: env.session.state.site.homePageId },
                nodeId: BOX,
                toOwner: { kind: 'page', id: env.session.state.site.homePageId },
                parentId: BOX
              },
              op(env, BOX, null)
            ]
          })
        ],
        () => finish('Done.')
      ],
      { prepare: (s) => withBox(s) }
    );
    await env.run('Make this box rise', refFor(env, BOX));
    expect(motionOf(env)).toBeUndefined();
    expect(env.session.state.pages[env.session.state.site.homePageId].nodes[BOX]).toMatchObject({ children: ['tx_in'] });
    expect(lastResult(env)).toMatch(/SCOPE_MISMATCH.*on its own/);
  });

  it('is not offered or sent with nothing selected', async () => {
    const env = await setup([() => [call('m1', 'apply_operations', batch(env, op(env, BOX, MOTION)))], () => finish('Done.')], {
      prepare: (s) => withBox(s)
    });
    await env.run('Make the box rise');
    expect(offersIt(env.adapter.requests[0])).toBe(false);
    expect(motionOf(env)).toBeUndefined();
    expect(lastResult(env)).toContain('SCOPE_MISMATCH');
  });
});
