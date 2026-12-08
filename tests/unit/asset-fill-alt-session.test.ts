/**
 * Alt text written in Assets for many images (#4266) is the author's to accept in its review: an AI run's edit can't
 * apply it, while the editor's does, as one step in History.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { EditOperation } from '@shared/ops';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { ProjectSession } from '../../src/main/project/session';

const dirs: string[] = [];
const open: ProjectSession[] = [];
afterEach(async () => {
  for (const s of open.splice(0)) await s.close().catch(() => undefined);
  dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true }));
});

async function make() {
  const dir = mkdtempSync(join(tmpdir(), 'so-fill-alt-'));
  dirs.push(dir);
  const state = applyOperations(createStarterState('blank', 'Studio', false), [
    {
      type: 'asset.add',
      asset: {
        id: 'a_door',
        name: 'Door',
        file: 'static/assets/door-1a2b3c4d.jpg',
        mime: 'image/jpeg',
        bytes: 10,
        hash: 'hash-door',
        kind: 'image',
        createdAt: '2026-01-01T00:00:00.000Z'
      }
    }
  ]).state;
  const s = await ProjectSession.create(dir, state);
  open.push(s);
  return s;
}

const FILL: EditOperation = { type: 'asset.fillAlt', assetId: 'a_door', alt: 'A red door', hash: 'hash-door' };

describe('applying alt text written in Assets (#4266)', () => {
  it('refuses it from an AI run, and applies it from the editor as one undoable step', async () => {
    const s = await make();
    const refused = await s.apply({ operations: [FILL] }, { label: 'Describe', source: 'ai' });
    expect(refused).toMatchObject({ ok: false, error: { code: 'SCOPE_MISMATCH', message: expect.stringMatching(/^Only the editor/) } });
    expect(s.state.assets.assets.a_door.altSuggestion).toBeUndefined();
    const r = await s.apply({ operations: [FILL] }, { label: 'Write alt text with AI' });
    expect(r.ok).toBe(true);
    expect(s.state.assets.assets.a_door.altSuggestion).toBe('A red door');
    expect((await s.undo()).ok).toBe(true);
    expect(s.state.assets.assets.a_door.altSuggestion).toBeUndefined();
  });
});

describe('alt text written automatically (#4269)', () => {
  it('is the main process’s own: neither the editor nor an AI run can write it', async () => {
    const s = await make();
    const auto: EditOperation = { ...FILL, pending: true };
    for (const source of ['user', 'ai', undefined] as const) {
      const r = await s.apply({ operations: [auto] }, { label: 'Describe', ...(source ? { source } : {}) });
      expect(r).toMatchObject({
        ok: false,
        error: { code: 'SCOPE_MISMATCH', message: 'Only SiteOrigin Builder writes alt text automatically.' }
      });
    }
    expect(s.state.assets.assets.a_door.altSuggestion).toBeUndefined();
  });
});
