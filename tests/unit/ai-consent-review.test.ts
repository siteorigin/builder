/**
 * The assistant never stops the website asking visitors for consent without the author's say (#3615): while it asks,
 * every integration and the head code's outside resources wait for the visitor to agree, and switching it off loads
 * them all on the first page for every visitor. Its batches are checked at commit, in the main process, against the
 * project as they would leave it, and asked about in the same review as head code and forms.
 */
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { EditOperation } from '@shared/ops';
import type { ProjectState } from '@shared/types';

const env = vi.hoisted(() => ({ userData: '' }));
vi.mock('electron', () => ({ app: { getPath: () => env.userData, isPackaged: false } }));

const { createStarterState } = await import('@catalogue/starters');
const { applyOperations } = await import('@engine/apply');
const { formRoutingReview } = await import('@engine/form-routing');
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

function site(ops: EditOperation[] = []): ProjectState {
  return applyOperations(createStarterState('blank', 'Consent', false), ops).state;
}

describe('an AI batch that stops the site asking for consent', () => {
  it('is refused while an integration waits for it, and nothing of it is saved', async () => {
    const s = await ProjectSession.create(temp('session'), site([{ type: 'site.update', integrations: FATHOM, privacyConsent: true }]));
    const r = await s.apply({ operations: [{ type: 'site.update', name: 'Renamed' }, { type: 'site.update', privacyConsent: false }] }, AI);
    expect(r.ok).toBe(false);
    expect(r.error?.code).toBe('SCOPE_MISMATCH');
    expect(formRoutingReview(r.error)).not.toBeNull();
    expect(s.state.site.privacyConsent).toBe(true);
    expect(s.state.site.name).toBe('Consent');
    expect(s.revision).toBe(0);
    await s.close();
  });
});
