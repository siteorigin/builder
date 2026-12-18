/**
 * The assistant never stops the website asking visitors for consent without the author's say (#3615): while it asks,
 * every integration, the head code's scripts and outside resources, and a form's Turnstile check wait for the visitor
 * to agree, and switching it off loads them for every visitor without asking. Its batches are checked at commit, in
 * the main process, against the project as they would leave it, and asked about in the same review as head code and
 * forms, naming what would load without asking.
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
const { consentChange, CONSENT_HEAD_CODE, CONSENT_HEAD_FALLBACKS, CONSENT_TURNSTILE } = await import('@pipeline/consent-review');
const { ProjectSession } = await import('../../src/main/project/session');

const dirs: string[] = [];
const temp = (name: string) => {
  const d = realpathSync(mkdtempSync(join(tmpdir(), `so-ai-consent-${name}-`)));
  dirs.push(d);
  return d;
};
beforeEach(() => {
  env.userData = temp('userdata');
});
afterEach(() => dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })));

const AI = { label: 'AI', source: 'ai' } as const;
const FATHOM = { fathom: { siteId: 'ABCDEFGH' } };
const META = '<meta name="theme-color" content="#123456">';
const SCRIPT = '<script src="https://cdn.example/a.js" defer></script>';
const OFF: EditOperation = { type: 'site.update', privacyConsent: false };
const KEY = '0x4AAAAAAADnPIDROrmt1Wwj';

function site(ops: EditOperation[] = []): ProjectState {
  return applyOperations(createStarterState('blank', 'Consent', false), ops).state;
}
const asking = (ops: EditOperation[] = []) => site([{ type: 'site.update', privacyConsent: true }, ...ops]);

/** A site that asks for consent, with a contact form on its home page that shows Turnstile's check. */
function withTurnstile(): ProjectState {
  const state = asking();
  const owner: OwnerRef = { kind: 'page', id: state.site.homePageId };
  return applyOperations(state, [
    {
      type: 'node.insert',
      owner,
      parentId: null,
      componentId: 'contact.form',
      props: { provider: 'endpoint', endpoint: 'https://formspree.io/f/mknqwzrb', turnstileSiteKey: KEY }
    }
  ]).state;
}

describe('an AI batch that stops the site asking for consent', () => {
  it('is refused while an integration waits for it, naming it, and nothing of it is saved', async () => {
    const s = await ProjectSession.create(temp('session'), asking([{ type: 'site.update', integrations: FATHOM }]));
    const r = await s.apply({ operations: [{ type: 'site.update', name: 'Renamed' }, OFF] }, AI);
    expect(r.ok).toBe(false);
    expect(r.error?.code).toBe('SCOPE_MISMATCH');
    expect(r.error?.message).toBe(
      'Only the user can allow the site to stop asking visitors for consent: Fathom Analytics would load for every visitor without asking. Nothing in this batch was applied.'
    );
    const review = formRoutingReview(r.error);
    expect(review?.changes).toEqual([]);
    expect(review?.consent).toEqual({ loads: ['Fathom Analytics'] });
    expect(review?.headCode).toBeUndefined();
    expect(s.state.site.privacyConsent).toBe(true);
    expect(s.state.site.name).toBe('Consent');
    expect(s.revision).toBe(0);
    await s.close();
  });

  it('names the head code that waited, and a form’s Turnstile check', async () => {
    const head = await ProjectSession.create(temp('session'), asking([{ type: 'site.update', headCode: `${META}\n${SCRIPT}` }]));
    expect(formRoutingReview((await head.apply({ operations: [OFF] }, AI)).error)?.consent).toEqual({ loads: [CONSENT_HEAD_CODE] });
    expect(head.state.site.privacyConsent).toBe(true);
    await head.close();
    const form = await ProjectSession.create(temp('session'), withTurnstile());
    expect(formRoutingReview((await form.apply({ operations: [OFF] }, AI)).error)?.consent).toEqual({ loads: [CONSENT_TURNSTILE] });
    expect(form.state.site.privacyConsent).toBe(true);
    await form.close();
  });

  it('is refused when it adds an integration in the same batch, though nothing waited before it', async () => {
    const s = await ProjectSession.create(temp('session'), asking());
    const r = await s.apply({ operations: [{ type: 'site.update', integrations: FATHOM }, OFF] }, AI);
    expect(formRoutingReview(r.error)?.consent).toEqual({ loads: ['Fathom Analytics'] });
    expect(s.state.site.integrations).toBeUndefined();
    await s.close();
  });

  it('lands with the user’s say, once, and only for what they were shown', async () => {
    const s = await ProjectSession.create(temp('session'), asking([{ type: 'site.update', integrations: FATHOM }]));
    const ops: EditOperation[] = [OFF];
    const review = formRoutingReview((await s.apply({ operations: ops }, AI)).error)!;
    const grant = s.grantFormRouting(review.id)!;
    // Another batch is not the one allowed, and uses the grant up.
    expect(
      (
        await s.apply(
          {
            operations: [
              { type: 'site.update', integrations: { ...FATHOM, cloudflare: { token: 'abcdef0123456789abcdef0123456789' } } },
              OFF
            ]
          },
          { ...AI, formRouting: grant }
        )
      ).ok
    ).toBe(false);
    expect((await s.apply({ operations: ops }, { ...AI, formRouting: grant })).ok).toBe(false);
    expect(s.state.site.privacyConsent).toBe(true);
    const again = formRoutingReview((await s.apply({ operations: ops }, AI)).error)!;
    const allowed = await s.apply({ operations: ops }, { ...AI, formRouting: s.grantFormRouting(again.id)! });
    expect(allowed.error).toBeUndefined();
    expect(s.state.site.privacyConsent).toBeUndefined();
    await s.close();
  });

  it('asks once with a head code change, and lands both with one answer', async () => {
    const s = await ProjectSession.create(temp('session'), asking([{ type: 'site.update', integrations: FATHOM }]));
    const ops: EditOperation[] = [{ type: 'site.update', headCode: SCRIPT, privacyConsent: false }];
    const r = await s.apply({ operations: ops }, AI);
    const review = formRoutingReview(r.error)!;
    expect(review.headCode).toEqual({ before: '', after: SCRIPT });
    expect(review.consent).toEqual({ loads: ['Fathom Analytics', CONSENT_HEAD_CODE] });
    expect(r.error?.message).toMatch(
      /head code: code in it runs.*stop asking visitors for consent, which this batch does too: Fathom Analytics and the head code’s scripts and outside resources would load/s
    );
    const allowed = await s.apply({ operations: ops }, { ...AI, formRouting: s.grantFormRouting(review.id)! });
    expect(allowed.error).toBeUndefined();
    expect(s.state.site.headCode).toBe(SCRIPT);
    expect(s.state.site.privacyConsent).toBeUndefined();
    await s.close();
  });

  it('commits without asking when nothing waits, or the batch removes everything that did', async () => {
    const bare = await ProjectSession.create(temp('session'), asking([{ type: 'site.update', headCode: META }]));
    expect((await bare.apply({ operations: [OFF] }, AI)).ok).toBe(true);
    expect(bare.state.site.privacyConsent).toBeUndefined();
    await bare.close();
    const cleared = await ProjectSession.create(temp('session'), asking([{ type: 'site.update', integrations: FATHOM, headCode: SCRIPT }]));
    expect(
      (
        await cleared.apply(
          { operations: [{ type: 'site.update', integrations: { fathom: null }, headCode: '', privacyConsent: false }] },
          AI
        )
      ).ok
    ).toBe(true);
    expect(cleared.state.site.privacyConsent).toBeUndefined();
    await cleared.close();
  });

  it('commits without asking when it leaves consent as it was', async () => {
    const on = await ProjectSession.create(temp('session'), asking([{ type: 'site.update', integrations: FATHOM }]));
    expect((await on.apply({ operations: [{ type: 'site.update', name: 'Renamed', privacyConsent: true }] }, AI)).ok).toBe(true);
    await on.close();
    const off = await ProjectSession.create(temp('session'), site([{ type: 'site.update', integrations: FATHOM }]));
    expect((await off.apply({ operations: [OFF, { type: 'site.update', name: 'Renamed' }] }, AI)).ok).toBe(true);
    await off.close();
  });

  it('never asks about the author’s own edit', async () => {
    const s = await ProjectSession.create(temp('session'), asking([{ type: 'site.update', integrations: FATHOM }]));
    expect((await s.apply({ operations: [OFF] }, { label: 'Integrations' })).ok).toBe(true);
    expect(s.state.site.privacyConsent).toBeUndefined();
    await s.close();
  });
});

describe('consent changes', () => {
  it('are found only for a switch from asking to not asking that releases something', () => {
    const fathom = asking([{ type: 'site.update', integrations: FATHOM }]);
    const off = (state: ProjectState, ops: EditOperation[] = []) => applyOperations(state, [...ops, OFF]).state;
    expect(consentChange(fathom, off(fathom))).toMatchObject({ loads: ['Fathom Analytics'] });
    expect(consentChange(fathom, fathom)).toBeNull();
    expect(consentChange(off(fathom), off(fathom))).toBeNull();
    expect(consentChange(asking(), off(asking()))).toBeNull();
    // The same release is the same change; another set of what waits is another.
    expect(consentChange(fathom, off(fathom))!.key).toBe(consentChange(fathom, off(fathom))!.key);
    expect(consentChange(fathom, off(fathom))!.key).not.toBe(
      consentChange(fathom, off(fathom, [{ type: 'site.update', headCode: SCRIPT }]))!.key
    );
    // The same names over other markup are another change: a different Fathom site gets its own answer.
    const other = asking([{ type: 'site.update', integrations: { fathom: { siteId: 'ZYXWVUTS' } } }]);
    expect(consentChange(other, off(other))!.loads).toEqual(consentChange(fathom, off(fathom))!.loads);
    expect(consentChange(other, off(other))!.key).not.toBe(consentChange(fathom, off(fathom))!.key);
  });

  it('name the head code’s <noscript> fallbacks, left out while the site asks, as what switching it off releases (#5208)', () => {
    const pixel = (id: string) => `<noscript><img src="https://px.example.net/tr?id=${id}" alt=""></noscript>`;
    const off = (state: ProjectState) => applyOperations(state, [OFF]).state;
    const alone = asking([{ type: 'site.update', headCode: pixel('1') }]);
    expect(consentChange(alone, off(alone))).toMatchObject({ loads: [CONSENT_HEAD_FALLBACKS] });
    const withFathom = asking([{ type: 'site.update', integrations: FATHOM, headCode: `${SCRIPT}\n${pixel('1')}` }]);
    expect(consentChange(withFathom, off(withFathom))).toMatchObject({
      loads: ['Fathom Analytics', CONSENT_HEAD_CODE, CONSENT_HEAD_FALLBACKS]
    });
    // What the batch leaves is what counts: one that also removes the fallback releases nothing of it.
    expect(consentChange(alone, applyOperations(alone, [{ type: 'site.update', headCode: '' }, OFF]).state)).toBeNull();
    // One that adds it releases it.
    const bare = asking();
    expect(consentChange(bare, applyOperations(bare, [{ type: 'site.update', headCode: pixel('1') }, OFF]).state)).toMatchObject({
      loads: [CONSENT_HEAD_FALLBACKS]
    });
    // Another pixel is another change.
    const other = asking([{ type: 'site.update', headCode: pixel('2') }]);
    expect(consentChange(other, off(other))!.key).not.toBe(consentChange(alone, off(alone))!.key);
    // A fallback of <meta> alone loads at once either way: nothing is released.
    const meta = asking([{ type: 'site.update', headCode: '<noscript><meta name="a" content="b"></noscript>' }]);
    expect(consentChange(meta, off(meta))).toBeNull();
  });

  it('are asked about in the app’s words, with what loads for its dialog', () => {
    const consent = { loads: ['Fathom Analytics', CONSENT_HEAD_CODE] };
    const q = formRoutingQuestion([], { consent });
    expect(q.text).toBe(
      'Let the assistant change whether your site asks visitors for consent? The site stops asking visitors for consent, so this loads for every visitor without asking: Fathom Analytics and the head code’s scripts and outside resources.'
    );
    expect(q.choices).toEqual(['Keep it as it is', 'Allow this change']);
    expect(formRoutingPrompt([], { consent })).toEqual({ forms: [], consent });
    // Beside a head code change it is one more change to allow.
    expect(formRoutingQuestion([], { headCode: { before: '', after: SCRIPT }, consent }).choices).toEqual([
      'Keep it as it is',
      'Allow these changes'
    ]);
    expect(formRoutingRefusal([], { consent })).toBe(
      'Only the user can allow the site to stop asking visitors for consent: Fathom Analytics and the head code’s scripts and outside resources would load for every visitor without asking. Nothing in this batch was applied.'
    );
  });

  it('are carried by a refusal only in its review, with something named', () => {
    const refusal = (formRouting: unknown) => ({ code: 'SCOPE_MISMATCH', details: { formRouting } });
    expect(
      formRoutingReview(refusal({ id: 'r', operations: 'o', changes: [], consent: { loads: ['Fathom Analytics'] } }))?.consent
    ).toEqual({ loads: ['Fathom Analytics'] });
    expect(formRoutingReview(refusal({ id: 'r', operations: 'o', changes: [], consent: { loads: [] } }))).toBeNull();
    expect(formRoutingReview(refusal({ id: 'r', operations: 'o', changes: [], consent: { loads: [''] } }))).toBeNull();
    expect(formRoutingReview(refusal({ id: 'r', operations: 'o', changes: [], consent: {} }))).toBeNull();
  });
});
