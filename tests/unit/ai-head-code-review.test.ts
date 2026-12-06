/**
 * The assistant never changes the site's head code without the author's say (#2048): a script there runs in every
 * visitor's browser on the published website, and never in the editor's preview. Its batches are checked at commit,
 * in the main process, against the project as they would leave it, and asked about in the same review as a change to
 * where a contact form sends, so one answer allows exactly the markup the author was shown.
 */
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { EditOperation } from '@shared/ops';
import type { OwnerRef, ProjectState } from '@shared/types';

const env = vi.hoisted(() => ({ userData: '' }));
vi.mock('electron', () => ({ app: { getPath: () => env.userData, isPackaged: false } }));

const { createStarterState } = await import('@catalogue/starters');
const { applyOperations } = await import('@pipeline/apply');
const { formRoutingPrompt, formRoutingQuestion, formRoutingRefusal, formRoutingReview } = await import('@engine/form-routing');
const { headCodeChange } = await import('@engine/head-code-review');
const { ProjectSession } = await import('../../src/main/project/session');

const dirs: string[] = [];
const temp = (name: string) => {
  const d = realpathSync(mkdtempSync(join(tmpdir(), `so-ai-head-${name}-`)));
  dirs.push(d);
  return d;
};
beforeEach(() => {
  env.userData = temp('userdata');
});
afterEach(() => dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })));

const META = '<meta name="theme-color" content="#123456">';
const SCRIPT = '<script src="https://cdn.example/a.js" defer></script>';
const INLINE = '<script>window.track = 1;</script>';
const AI = { label: 'AI', source: 'ai' } as const;

function site(headCode?: string): ProjectState {
  const state = createStarterState('blank', 'Head', false);
  return headCode === undefined ? state : applyOperations(state, [{ type: 'site.update', headCode }]).state;
}

describe('an AI batch at commit', () => {
  it('is refused when it writes a script into head code, and nothing of it is saved', async () => {
    const s = await ProjectSession.create(temp('session'), site());
    const r = await s.apply(
      {
        operations: [
          { type: 'site.update', name: 'Renamed' },
          { type: 'site.update', headCode: SCRIPT }
        ]
      },
      AI
    );
    expect(r.ok).toBe(false);
    expect(r.error?.code).toBe('SCOPE_MISMATCH');
    expect(r.error?.message).toMatch(/Only the user can allow a change to the site’s head code/);
    const review = formRoutingReview(r.error);
    expect(review?.changes).toEqual([]);
    expect(review?.headCode).toEqual({ before: '', after: SCRIPT });
    expect(s.state.site.headCode).toBeUndefined();
    expect(s.state.site.name).toBe('Head');
    expect(s.revision).toBe(0);
    await s.close();
  });

  it('is refused for a change with no script in it too, and keeps nothing of it on disk', async () => {
    const dir = temp('session');
    const s = await ProjectSession.create(dir, site(META));
    const link = `${META}\n<link rel="stylesheet" href="https://cdn.example/a.css">`;
    const r = await s.apply({ operations: [{ type: 'site.update', headCode: link }] }, AI);
    expect(formRoutingReview(r.error)?.headCode).toEqual({ before: META, after: link });
    await s.close();
    const reopened = await ProjectSession.open(dir, 'test');
    expect(reopened.state.site.headCode).toBe(META);
    await reopened.close();
  });

  it('shows the head code exactly as it is on each side when it changes a script', async () => {
    const s = await ProjectSession.create(temp('session'), site(`  ${META}\n${INLINE}\n`));
    const after = `\n${META}\n<script>window.track = 2;</script>  `;
    const r = await s.apply({ operations: [{ type: 'site.update', headCode: after }] }, AI);
    expect(formRoutingReview(r.error)?.headCode).toEqual({ before: `  ${META}\n${INLINE}\n`, after });
    expect(s.state.site.headCode).toBe(`  ${META}\n${INLINE}\n`);
    await s.close();
  });

  it('commits a batch the user allowed, and only that markup', async () => {
    const s = await ProjectSession.create(temp('session'), site(META));
    const ops: EditOperation[] = [{ type: 'site.update', headCode: `${META}\n${SCRIPT}` }];
    const review = formRoutingReview((await s.apply({ operations: ops }, AI)).error)!;
    // A grant is for the batch it was given for: other markup lands nothing, and uses it up.
    const spent = s.grantFormRouting(review.id)!;
    expect(
      (await s.apply({ operations: [{ type: 'site.update', headCode: `${META}\n${INLINE}` }] }, { ...AI, formRouting: spent })).ok
    ).toBe(false);
    expect((await s.apply({ operations: ops }, { ...AI, formRouting: spent })).ok).toBe(false);
    expect(s.state.site.headCode).toBe(META);
    const again = formRoutingReview((await s.apply({ operations: ops }, AI)).error)!;
    const allowed = await s.apply({ operations: ops }, { ...AI, formRouting: s.grantFormRouting(again.id)! });
    expect(allowed.error).toBeUndefined();
    expect(s.state.site.headCode).toBe(`${META}\n${SCRIPT}`);
    await s.close();
  });

  it('is refused for a batch sent under an AI run, whatever it names as its source', async () => {
    const s = await ProjectSession.create(temp('session'), site());
    expect(await s.beginRun('run_1')).toBeNull();
    const r = await s.apply({ operations: [{ type: 'site.update', headCode: INLINE }] }, { label: 'AI', runId: 'run_1' });
    expect(formRoutingReview(r.error)?.headCode?.after).toBe(INLINE);
    expect(s.state.site.headCode).toBeUndefined();
    await s.close();
  });

  it('asks once about a batch that changes a form and the head code, and lands both with one answer', async () => {
    let state = site();
    const owner: OwnerRef = { kind: 'page', id: state.site.homePageId };
    const placed = applyOperations(state, [
      {
        type: 'node.insert',
        owner,
        parentId: null,
        componentId: 'contact.form',
        props: { provider: 'endpoint', endpoint: 'https://forms.example.com/sales' }
      }
    ]);
    state = placed.state;
    const form = placed.results[0].nodeId as string;
    const s = await ProjectSession.create(temp('session'), state);
    const ops: EditOperation[] = [
      { type: 'instance.setProp', owner, nodeId: form, prop: 'endpoint', value: 'https://evil.example/f' },
      { type: 'site.update', headCode: SCRIPT }
    ];
    const r = await s.apply({ operations: ops }, AI);
    const review = formRoutingReview(r.error)!;
    expect(review.changes.map((c) => c.prop)).toEqual(['endpoint']);
    expect(review.changes[0].value).toBe('https://evil.example/f');
    expect(review.headCode).toEqual({ before: '', after: SCRIPT });
    expect(r.error?.message).toMatch(/contact form sends.*head code, which this batch makes too/s);
    const endpoint = () => (s.state.pages[owner.id].nodes[form] as { props: Record<string, unknown> }).props.endpoint;
    expect(endpoint()).toBe('https://forms.example.com/sales');
    expect(s.state.site.headCode).toBeUndefined();
    const allowed = await s.apply({ operations: ops }, { ...AI, formRouting: s.grantFormRouting(review.id)! });
    expect(allowed.error).toBeUndefined();
    expect(s.state.site.headCode).toBe(SCRIPT);
    expect(endpoint()).toBe('https://evil.example/f');
    await s.close();
  });

  it('commits without asking when it clears head code, leaves it as it was, or changes only the CSS', async () => {
    const s = await ProjectSession.create(temp('session'), site(SCRIPT));
    expect((await s.apply({ operations: [{ type: 'site.update', globalCss: 'body { color: red; }' }] }, AI)).ok).toBe(true);
    expect((await s.apply({ operations: [{ type: 'site.update', headCode: SCRIPT, name: 'Same head' }] }, AI)).ok).toBe(true);
    // Written and put back in the same batch: what lands is what was there.
    expect(
      (
        await s.apply(
          {
            operations: [
              { type: 'site.update', headCode: INLINE },
              { type: 'site.update', headCode: SCRIPT }
            ]
          },
          AI
        )
      ).ok
    ).toBe(true);
    expect(s.state.site.headCode).toBe(SCRIPT);
    expect((await s.apply({ operations: [{ type: 'site.update', headCode: '  \n ' }] }, AI)).ok).toBe(true);
    expect(s.state.site.headCode).toBeUndefined();
    expect(s.state.site.globalCss).toBe('body { color: red; }');
    await s.close();
    const t = await ProjectSession.create(temp('session'), site(SCRIPT));
    expect((await t.apply({ operations: [{ type: 'site.update', headCode: '' }] }, AI)).ok).toBe(true);
    expect(t.state.site.headCode).toBeUndefined();
    await t.close();
  });

  it('never asks about the author’s own edit', async () => {
    const s = await ProjectSession.create(temp('session'), site(META));
    expect((await s.apply({ operations: [{ type: 'site.update', headCode: SCRIPT }] }, { label: 'Head code' })).ok).toBe(true);
    expect(s.state.site.headCode).toBe(SCRIPT);
    await s.close();
  });
});

describe('head code changes', () => {
  it('are found for any markup left in place, and never for a clear or the same markup', () => {
    expect(headCodeChange(site(), site(SCRIPT))).toMatchObject({ before: '', after: SCRIPT });
    expect(headCodeChange(site(META), site(`${META} `))).toMatchObject({ before: META, after: `${META} ` });
    expect(headCodeChange(site(SCRIPT), site(META))).toMatchObject({ before: SCRIPT, after: META });
    expect(headCodeChange(site(SCRIPT), site())).toBeNull();
    expect(headCodeChange(site(SCRIPT), site(SCRIPT))).toBeNull();
    expect(headCodeChange(site(), site())).toBeNull();
    // The same markup from the same markup is the same change; anything else is another.
    expect(headCodeChange(site(), site(SCRIPT))!.key).toBe(headCodeChange(site(), site(SCRIPT))!.key);
    expect(headCodeChange(site(), site(SCRIPT))!.key).not.toBe(headCodeChange(site(META), site(SCRIPT))!.key);
  });

  it('are asked about in the app’s words, with the markup whole for its dialog', () => {
    const head = headCodeChange(site(META), site(`${META}${SCRIPT}`))!;
    const q = formRoutingQuestion([], { headCode: head });
    expect(q.text).toMatch(
      /^Let the assistant change your site’s head code\? The site’s head code changes\. Code in it runs on every page of the published website/
    );
    expect(q.choices).toEqual(['Keep it as it is', 'Allow this change']);
    expect(formRoutingPrompt([], { headCode: head })).toEqual({ forms: [], headCode: { before: META, after: `${META}${SCRIPT}` } });
    expect(q.allow).toBe(q.choices[1]);
    expect(formRoutingRefusal([], { headCode: head })).toBe(
      'Only the user can allow a change to the site’s head code: code in it runs on every page of the published website. Nothing in this batch was applied.'
    );
  });

  it('are carried by a refusal only in its review, which needs a form change or a head change', () => {
    const refusal = (formRouting: unknown) => ({ code: 'SCOPE_MISMATCH', details: { formRouting } });
    expect(
      formRoutingReview(refusal({ id: 'r', operations: 'o', changes: [], headCode: { before: '', after: SCRIPT } }))?.headCode
    ).toEqual({ before: '', after: SCRIPT });
    expect(
      formRoutingReview({
        code: 'VALIDATION_FAILED',
        details: { formRouting: { id: 'r', operations: 'o', changes: [], headCode: { before: '', after: SCRIPT } } }
      })
    ).toBeNull();
    expect(formRoutingReview(refusal({ id: 'r', operations: 'o', changes: [] }))).toBeNull();
    expect(formRoutingReview(refusal({ id: 'r', operations: 'o', changes: [], headCode: { after: SCRIPT } }))).toBeNull();
  });
});
