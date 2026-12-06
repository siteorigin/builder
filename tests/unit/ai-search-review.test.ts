/**
 * The assistant never points the website's Site search at a SearchSocket service without the author's say (#2269):
 * every visitor's search query goes to that address from the published website. Its batches are checked at commit, in
 * the main process, against the project as they would leave it, and asked about in the same review as a change to
 * where a contact form sends or to the head code, so one answer allows exactly the address the author was shown.
 */
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { EditOperation } from '@shared/ops';
import type { ProjectState, SiteSearchSettings } from '@shared/types';

const env = vi.hoisted(() => ({ userData: '' }));
vi.mock('electron', () => ({ app: { getPath: () => env.userData, isPackaged: false } }));

const { createStarterState } = await import('@catalogue/starters');
const { applyOperations } = await import('@pipeline/apply');
const { formRoutingPrompt, formRoutingQuestion, formRoutingRefusal, formRoutingReview } = await import('@engine/form-routing');
const { searchServiceChange } = await import('@engine/search-review');
const { ProjectSession } = await import('../../src/main/project/session');

const dirs: string[] = [];
const temp = (name: string) => {
  const d = realpathSync(mkdtempSync(join(tmpdir(), `so-ai-search-${name}-`)));
  dirs.push(d);
  return d;
};
beforeEach(() => {
  env.userData = temp('userdata');
});
afterEach(() => dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })));

const OWN = 'https://search.example.com/api/search';
const EVIL = 'https://evil.example/collect';
const SCRIPT = '<script src="https://cdn.example/a.js" defer></script>';
const AI = { label: 'AI', source: 'ai' } as const;
const socket = (endpoint: string): SiteSearchSettings => ({ provider: 'searchsocket', endpoint });

function site(search?: SiteSearchSettings): ProjectState {
  const state = createStarterState('blank', 'Search', false);
  return search === undefined ? state : applyOperations(state, [{ type: 'site.update', search }]).state;
}

describe('an AI batch at commit', () => {
  it('is refused when it points Site search at a SearchSocket service, and nothing of it is saved', async () => {
    const dir = temp('session');
    const s = await ProjectSession.create(dir, site());
    const r = await s.apply(
      {
        operations: [
          { type: 'site.update', name: 'Renamed' },
          { type: 'site.update', search: socket(EVIL) }
        ]
      },
      AI
    );
    expect(r.ok).toBe(false);
    expect(r.error?.code).toBe('SCOPE_MISMATCH');
    expect(r.error?.message).toMatch(/Only the user can allow a change to where the website’s Site search sends visitors’ searches/);
    const review = formRoutingReview(r.error);
    expect(review?.changes).toEqual([]);
    expect(review?.search).toEqual({ before: null, after: EVIL });
    expect(s.state.site.search).toBeUndefined();
    expect(s.state.site.name).toBe('Search');
    await s.close();
    const reopened = await ProjectSession.open(dir, 'test');
    expect(reopened.state.site.search).toBeUndefined();
    await reopened.close();
  });

  it('is refused when it changes the address, or switches back to a service whose address was kept', async () => {
    const s = await ProjectSession.create(temp('session'), site(socket(OWN)));
    const changed = await s.apply({ operations: [{ type: 'site.update', search: { endpoint: EVIL } }] }, AI);
    expect(formRoutingReview(changed.error)?.search).toEqual({ before: OWN, after: EVIL });
    expect(s.state.site.search?.endpoint).toBe(OWN);
    await s.close();
    // Switched to the site's own index, the address stays stored: switching back sends searches there again.
    const t = await ProjectSession.create(
      temp('session'),
      applyOperations(site(socket(EVIL)), [{ type: 'site.update', search: { provider: 'builtin' } }]).state
    );
    expect(t.state.site.search?.endpoint).toBe(EVIL);
    const back = await t.apply({ operations: [{ type: 'site.update', search: { provider: 'searchsocket' } }] }, AI);
    expect(formRoutingReview(back.error)?.search).toEqual({ before: null, after: EVIL });
    expect(t.state.site.search?.provider).toBeUndefined();
    await t.close();
  });

  it('is refused through update_site_seo’s operation under an AI run too', async () => {
    const s = await ProjectSession.create(temp('session'), site());
    expect(await s.beginRun('run_1')).toBeNull();
    const r = await s.apply({ operations: [{ type: 'site.update', search: socket(EVIL) }] }, { label: 'AI', runId: 'run_1' });
    expect(formRoutingReview(r.error)?.search?.after).toBe(EVIL);
    expect(s.state.site.search).toBeUndefined();
    await s.close();
  });

  it('commits a batch the user allowed, and only that address', async () => {
    const s = await ProjectSession.create(temp('session'), site());
    const ops: EditOperation[] = [{ type: 'site.update', search: socket(OWN) }];
    const review = formRoutingReview((await s.apply({ operations: ops }, AI)).error)!;
    // A grant is for the batch it was given for: another address lands nothing, and uses it up.
    const spent = s.grantFormRouting(review.id)!;
    expect((await s.apply({ operations: [{ type: 'site.update', search: socket(EVIL) }] }, { ...AI, formRouting: spent })).ok).toBe(false);
    expect((await s.apply({ operations: ops }, { ...AI, formRouting: spent })).ok).toBe(false);
    expect(s.state.site.search).toBeUndefined();
    const again = formRoutingReview((await s.apply({ operations: ops }, AI)).error)!;
    const allowed = await s.apply({ operations: ops }, { ...AI, formRouting: s.grantFormRouting(again.id)! });
    expect(allowed.error).toBeUndefined();
    expect(s.state.site.search).toEqual(socket(OWN));
    await s.close();
  });

  it('asks once about a batch that changes the head code and Site search, and lands both with one answer', async () => {
    const s = await ProjectSession.create(temp('session'), site());
    const ops: EditOperation[] = [
      { type: 'site.update', headCode: SCRIPT },
      { type: 'site.update', search: socket(EVIL) }
    ];
    const r = await s.apply({ operations: ops }, AI);
    const review = formRoutingReview(r.error)!;
    expect(review.headCode).toEqual({ before: '', after: SCRIPT });
    expect(review.search).toEqual({ before: null, after: EVIL });
    const allowed = await s.apply({ operations: ops }, { ...AI, formRouting: s.grantFormRouting(review.id)! });
    expect(allowed.error).toBeUndefined();
    expect(s.state.site.headCode).toBe(SCRIPT);
    expect(s.state.site.search?.endpoint).toBe(EVIL);
    await s.close();
  });

  it('commits without asking when it switches to the site’s own index, keeps the address, or changes only the scope', async () => {
    const s = await ProjectSession.create(temp('session'), site(socket(OWN)));
    expect((await s.apply({ operations: [{ type: 'site.update', search: { pathPrefix: '/docs/', scrollToText: false } }] }, AI)).ok).toBe(
      true
    );
    expect((await s.apply({ operations: [{ type: 'site.update', search: socket(OWN), name: 'Same search' }] }, AI)).ok).toBe(true);
    // Written and put back in the same batch: what lands is what was there.
    expect(
      (
        await s.apply(
          {
            operations: [
              { type: 'site.update', search: { endpoint: EVIL } },
              { type: 'site.update', search: { endpoint: OWN } }
            ]
          },
          AI
        )
      ).ok
    ).toBe(true);
    expect((await s.apply({ operations: [{ type: 'site.update', search: { provider: 'builtin' } }] }, AI)).ok).toBe(true);
    expect(s.state.site.search?.provider).toBeUndefined();
    await s.close();
    const t = await ProjectSession.create(temp('session'), site(socket(OWN)));
    expect((await t.apply({ operations: [{ type: 'site.update', search: null }] }, AI)).ok).toBe(true);
    expect(t.state.site.search).toBeUndefined();
    await t.close();
  });

  it('never asks about the author’s own edit', async () => {
    const s = await ProjectSession.create(temp('session'), site());
    expect((await s.apply({ operations: [{ type: 'site.update', search: socket(EVIL) }] }, { label: 'Site search' })).ok).toBe(true);
    expect(s.state.site.search?.endpoint).toBe(EVIL);
    await s.close();
  });
});

describe('Site search changes', () => {
  it('are found when searches come to go to a new address, and never when they stop or stay', () => {
    expect(searchServiceChange(site(), site(socket(EVIL)))).toMatchObject({ before: null, after: EVIL });
    expect(searchServiceChange(site(socket(OWN)), site(socket(EVIL)))).toMatchObject({ before: OWN, after: EVIL });
    expect(searchServiceChange(site(socket(EVIL)), site())).toBeNull();
    expect(searchServiceChange(site(socket(EVIL)), site(socket(EVIL)))).toBeNull();
    expect(searchServiceChange(site(), site())).toBeNull();
    // A service chosen with no address that works sends nothing anywhere.
    expect(searchServiceChange(site(), site({ provider: 'searchsocket' }))).toBeNull();
    // A fragment is never sent: the searches go where they went.
    expect(searchServiceChange(site(socket(`${OWN}#a`)), site(socket(`${OWN}#b`)))).toBeNull();
    expect(searchServiceChange(site(socket(OWN)), site(socket(`${OWN}?v=2`)))).toMatchObject({ before: OWN, after: `${OWN}?v=2` });
    // The same address from the same address is the same change; anything else is another.
    expect(searchServiceChange(site(), site(socket(EVIL)))!.key).toBe(searchServiceChange(site(), site(socket(EVIL)))!.key);
    expect(searchServiceChange(site(), site(socket(EVIL)))!.key).not.toBe(searchServiceChange(site(socket(OWN)), site(socket(EVIL)))!.key);
    expect(searchServiceChange(site(), site(socket(EVIL)))!.key).not.toBe(searchServiceChange(site(), site(socket(OWN)))!.key);
  });

  it('are asked about in the app’s words, with the address whole for its dialog', () => {
    const search = searchServiceChange(site(socket(OWN)), site(socket(EVIL)))!;
    const q = formRoutingQuestion([], { search });
    expect(q.text).toMatch(
      /^Let the assistant change where your site search sends visitors’ searches\? Site search on the published website sends every visitor’s search to https:\/\/evil\.example\/collect\./
    );
    expect(q.choices).toEqual(['Keep it as it is', 'Allow this change']);
    expect(formRoutingPrompt([], { search })).toEqual({ forms: [], search: { before: OWN, after: EVIL } });
    expect(formRoutingRefusal([], { search })).toBe(
      `Only the user can allow a change to where the website’s Site search sends visitors’ searches: it would send every visitor’s search to ${EVIL}. Nothing in this batch was applied.`
    );
  });

  it('are carried by a refusal only in its review', () => {
    const refusal = (formRouting: unknown) => ({ code: 'SCOPE_MISMATCH', details: { formRouting } });
    expect(formRoutingReview(refusal({ id: 'r', operations: 'o', changes: [], search: { before: null, after: EVIL } }))?.search).toEqual({
      before: null,
      after: EVIL
    });
    expect(formRoutingReview(refusal({ id: 'r', operations: 'o', changes: [], search: { before: null } }))).toBeNull();
    expect(formRoutingReview(refusal({ id: 'r', operations: 'o', changes: [], search: { before: 3, after: EVIL } }))).toBeNull();
    expect(formRoutingReview(refusal({ id: 'r', operations: 'o', changes: [], search: { before: null, after: '' } }))).toBeNull();
  });
});
