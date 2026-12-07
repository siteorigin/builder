/**
 * Issue #4263: a library image's suggested alt text written by AI is marked until the author checks it. New words or a
 * confirm clear the mark, AI writing them again sets it, and Project health notes every image still marked.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { adviceValidation } from '@pipeline/validate';
import { executeTool, toolDefinitions, type ToolHost } from '@agent/tools';
import { ASSET_ALT_UNCHECKED, altUnchecked, libraryAlt } from '@shared/asset-alt';
import type { EditOperation } from '@shared/ops';
import type { AssetRecord, ImageNode, OwnerRef, ProjectState } from '@shared/types';
import { ProjectSession } from '../../src/main/project/session';
import { websitePrint } from '../../src/main/later-edits';

const GUESS = 'Hannah Wells at the studio door';

const image = (id: string, extra: Partial<AssetRecord> = {}): AssetRecord => ({
  id,
  name: id === 'a_door' ? 'Door' : 'Other',
  file: `static/assets/${id}-1a2b3c4d.jpg`,
  mime: 'image/jpeg',
  bytes: 10,
  hash: `hash-${id}`,
  kind: 'image',
  createdAt: '2026-01-01T00:00:00.000Z',
  ...extra
});

const write = (words: string, ai?: boolean): EditOperation => ({
  type: 'asset.update',
  assetId: 'a_door',
  altSuggestion: words,
  ...(ai === undefined ? {} : { altSuggestionUnchecked: ai })
});
const confirm: EditOperation = { type: 'asset.update', assetId: 'a_door', altSuggestionUnchecked: false };

function library(extra: Partial<AssetRecord> = {}): ProjectState {
  const state = createStarterState('blank', 'Test', false);
  return applyOperations(state, [
    { type: 'asset.add', asset: image('a_door', extra) },
    { type: 'asset.add', asset: image('a_other', { altSuggestion: 'A sign' }) }
  ]).state;
}

const door = (s: ProjectState) => s.assets.assets.a_door;
const notes = (s: ProjectState) =>
  adviceValidation(s)
    .flat()
    .filter((d) => d.code === ASSET_ALT_UNCHECKED);
const apply = (s: ProjectState, ...ops: EditOperation[]) => applyOperations(s, ops).state;

describe('the mark on AI-written suggested alt text', () => {
  it('is set by AI’s words, kept by the same words resent, and cleared by new words or a confirm', () => {
    let s = apply(library(), write(GUESS, true));
    expect(door(s)).toMatchObject({ altSuggestion: GUESS, altSuggestionUnchecked: true });
    expect(altUnchecked(door(s))).toBe(true);
    // The same words (spaces aside) resent are no check, nor is a new name or description.
    s = apply(s, write(` ${GUESS}\n`), { type: 'asset.update', assetId: 'a_door', name: 'Front door', description: 'Shop front' });
    expect(door(s).altSuggestionUnchecked).toBe(true);
    // Confirmed as it is: the words stay exactly as they were.
    const confirmed = apply(s, confirm);
    expect(door(confirmed).altSuggestionUnchecked).toBeUndefined();
    expect(door(confirmed).altSuggestion).toBe(` ${GUESS}\n`);
    // The author's own words clear it too, and AI writing again sets it again, even the words the author confirmed.
    const edited = apply(s, write('Hannah Wells, our founder, at the door'));
    expect(door(edited).altSuggestionUnchecked).toBeUndefined();
    expect(door(apply(confirmed, write(` ${GUESS}\n`, true))).altSuggestionUnchecked).toBe(true);
    // Words taken away leave nothing to check.
    expect(door(apply(s, write('  '))).altSuggestionUnchecked).toBeUndefined();
  });

  it('is refused on no words, and a picture’s other details or a confirm with nothing to check change nothing', () => {
    const s = library({ altSuggestion: 'Shop front' });
    expect(() => applyOperations(s, [{ type: 'asset.update', assetId: 'a_door', altSuggestionUnchecked: true }])).toThrow(
      /needs its words/
    );
    expect(() => applyOperations(s, [write(' ', true)])).toThrow(/needs its words/);
    expect(() => applyOperations(library(), [{ type: 'asset.add', asset: image('a_new', { altSuggestionUnchecked: true }) }])).toThrow(
      /no suggested alt text to check/
    );
    const font: AssetRecord = { ...image('a_font', { altSuggestion: 'Inter', altSuggestionUnchecked: true }), kind: 'font' };
    expect(() => applyOperations(library(), [{ type: 'asset.add', asset: font }])).toThrow(/no suggested alt text to check/);
    const fonts = library();
    fonts.assets.assets.a_font = { ...image('a_font'), kind: 'font' };
    expect(() =>
      applyOperations(fonts, [{ type: 'asset.update', assetId: 'a_font', altSuggestion: 'Inter', altSuggestionUnchecked: true }])
    ).toThrow(/needs its words/);
    // Added already marked (a describer writing as the picture comes in), it stays marked.
    const added = apply(library(), { type: 'asset.add', asset: image('a_new', { altSuggestion: GUESS, altSuggestionUnchecked: true }) });
    expect(added.assets.assets.a_new.altSuggestionUnchecked).toBe(true);
    expect(door(apply(s, confirm))).toEqual(door(s));
  });

  it('is let go by any edit of a record that holds it without words to check, however its file was written', () => {
    const s = library();
    // Written by hand, not by any operation: a font with a mark and words that are no words.
    s.assets.assets.a_font = { ...image('a_font'), kind: 'font', altSuggestion: 42 as unknown as string, altSuggestionUnchecked: true };
    const renamed = apply(s, { type: 'asset.update', assetId: 'a_font', name: 'Inter Bold' });
    expect(renamed.assets.assets.a_font.name).toBe('Inter Bold');
    expect(renamed.assets.assets.a_font).not.toHaveProperty('altSuggestionUnchecked');
    expect(notes(s)).toEqual([]);
  });

  it('goes with the words when another picture is given the image’s file', () => {
    const s = apply(library(), write(GUESS, true), {
      type: 'asset.relink',
      assetId: 'a_door',
      file: 'static/assets/other-9f8e7d6c.png',
      mime: 'image/png',
      bytes: 20,
      hash: 'hash-new',
      width: 900,
      height: 600
    });
    expect(door(s).altSuggestion).toBeUndefined();
    expect(door(s).altSuggestionUnchecked).toBeUndefined();
  });

  it('is a note in Project health for each marked image, used or not, gone once checked', () => {
    const s = apply(library(), write(GUESS, true));
    expect(notes(s)).toEqual([
      {
        severity: 'info',
        code: ASSET_ALT_UNCHECKED,
        message: 'Door has suggested alt text written by AI that no one has checked yet. Read it in Assets, then confirm or change it.',
        owner: { kind: 'asset', id: 'a_door' }
      }
    ]);
    expect(notes(apply(s, confirm))).toEqual([]);
    expect(notes(apply(s, write('The shop’s front door')))).toEqual([]);
    expect(notes(library())).toEqual([]);
    const both = apply(s, { type: 'asset.update', assetId: 'a_other', altSuggestion: 'A misread sign', altSuggestionUnchecked: true });
    expect(notes(both).map((d) => d.owner)).toEqual([
      { kind: 'asset', id: 'a_door' },
      { kind: 'asset', id: 'a_other' }
    ]);
  });

  it('is no change to the website: checking the words leaves what was published as it was', () => {
    const s = apply(library(), write(GUESS, true));
    expect(websitePrint(apply(s, confirm))).toEqual(websitePrint(s));
    expect(websitePrint(apply(s, write('The shop’s front door')))).not.toEqual(websitePrint(s));
  });

  it('leaves a placement’s own alt text as the author’s, unmarked', () => {
    let s = library({ altSuggestion: 'Shop front' });
    const owner: OwnerRef = { kind: 'page', id: s.site.homePageId };
    let r = applyOperations(s, [{ type: 'node.insert', owner, parentId: null, index: 0, componentId: 'layout.section' }]);
    r = applyOperations(r.state, [
      { type: 'node.insert', owner, parentId: r.results[0].nodeId as string, slot: 'content', primitive: 'image' }
    ]);
    const nodeId = r.results[0].nodeId as string;
    s = apply(r.state, { type: 'node.setContent', owner, nodeId, field: 'image', value: { assetId: 'a_door', alt: 'Our door' } });
    s = apply(s, write(GUESS, true));
    const node = s.pages[owner.id].nodes[nodeId] as ImageNode;
    expect(node.image).toEqual({ assetId: 'a_door', alt: 'Our door' });
    // The library's words are what a featured image or sharing card publishes without words of its own.
    expect(libraryAlt(door(s))).toBe(GUESS);
  });
});

describe('the assistant and AI-written alt text', () => {
  const host = (state: ProjectState, applied: { yes: boolean }) =>
    ({
      state: () => state,
      revision: () => 0,
      apply: async () => ((applied.yes = true), { ok: true, revision: 1 })
    }) as unknown as ToolHost;

  it('is never offered the mark, is refused setting or clearing it, and sees which images carry it', async () => {
    const tool = toolDefinitions().find((t) => t.name === 'apply_operations');
    expect(JSON.stringify(tool)).toContain('asset.update');
    expect(JSON.stringify(tool)).not.toContain('altSuggestionUnchecked');
    const state = apply(library(), write(GUESS, true));
    for (const unchecked of [false, true]) {
      const applied = { yes: false };
      const r = await executeTool(
        'apply_operations',
        JSON.stringify({ expectedRevision: 0, operations: [{ ...write(GUESS), altSuggestionUnchecked: unchecked }] }),
        host(state, applied),
        'c1'
      );
      expect(r).toMatchObject({
        ok: false,
        content: { error: { code: 'INVALID_ARGUMENT', message: expect.stringContaining('does not take altSuggestionUnchecked') } }
      });
      expect(applied.yes).toBe(false);
    }
    const found = await executeTool('search_assets', JSON.stringify({}), host(state, { yes: false }), 'c2');
    const assets = (found.content as unknown as { assets: Array<{ assetId: string; altSuggestionUnchecked?: true }> }).assets;
    expect(assets.find((a) => a.assetId === 'a_door')?.altSuggestionUnchecked).toBe(true);
    expect(assets.find((a) => a.assetId === 'a_other')).not.toHaveProperty('altSuggestionUnchecked');
  });

  it('keeps words it rewrites marked while they are still to check, and leaves words the author checked unmarked', async () => {
    let state = apply(library(), write(GUESS, true));
    const sent: EditOperation[][] = [];
    const host = {
      state: () => state,
      revision: () => 0,
      diagnostics: () => [],
      apply: async (ops: EditOperation[]) => {
        sent.push(structuredClone(ops));
        state = applyOperations(state, ops).state;
        return { ok: true, revision: 1, results: [] };
      }
    } as unknown as ToolHost;
    const rewrite = (assetId: string, words: string) =>
      executeTool(
        'apply_operations',
        JSON.stringify({ expectedRevision: 0, operations: [{ type: 'asset.update', assetId, altSuggestion: words }] }),
        host,
        'c3'
      );
    expect((await rewrite('a_door', 'Hannah Wells, our founder')).ok).toBe(true);
    expect(sent.at(-1)).toEqual([{ ...write('Hannah Wells, our founder'), altSuggestionUnchecked: true }]);
    expect(door(state)).toMatchObject({ altSuggestion: 'Hannah Wells, our founder', altSuggestionUnchecked: true });
    expect((await rewrite('a_other', 'A painted sign')).ok).toBe(true);
    expect(sent.at(-1)).toEqual([{ type: 'asset.update', assetId: 'a_other', altSuggestion: 'A painted sign' }]);
    expect(state.assets.assets.a_other).not.toHaveProperty('altSuggestionUnchecked');
  });
});

describe('the mark in a saved project', () => {
  const dirs: string[] = [];
  afterEach(() => dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })));
  const onDisk = (dir: string) =>
    (JSON.parse(readFileSync(join(dir, 'siteorigin', 'assets.json'), 'utf8')) as { assets: Record<string, AssetRecord> }).assets.a_door;

  it('survives saving and reopening, and a confirm is one step Undo takes back and Redo makes again', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'so-alt-unchecked-'));
    dirs.push(dir);
    const first = await ProjectSession.create(dir, library());
    expect((await first.apply({ operations: [write(GUESS, true)] }, { label: 'Describe image', source: 'user' })).ok).toBe(true);
    await first.close();

    const s = await ProjectSession.open(dir, 'test');
    try {
      expect(door(s.state)).toMatchObject({ altSuggestion: GUESS, altSuggestionUnchecked: true });
      expect(onDisk(dir)).toMatchObject({ altSuggestion: GUESS, altSuggestionUnchecked: true });
      expect((await s.apply({ operations: [confirm] }, { label: 'Confirm alt suggestion', source: 'user' })).ok).toBe(true);
      expect(onDisk(dir).altSuggestion).toBe(GUESS);
      expect(onDisk(dir)).not.toHaveProperty('altSuggestionUnchecked');
      expect(notes(s.state)).toEqual([]);

      expect((await s.undo()).ok).toBe(true);
      expect(door(s.state).altSuggestionUnchecked).toBe(true);
      expect(onDisk(dir).altSuggestionUnchecked).toBe(true);
      expect(notes(s.state)).toHaveLength(1);
      expect((await s.redo()).ok).toBe(true);
      expect(door(s.state)).not.toHaveProperty('altSuggestionUnchecked');
      expect(door(s.state).altSuggestion).toBe(GUESS);
    } finally {
      await s.close();
    }
  });

  it('can be confirmed in Content mode', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'so-alt-unchecked-'));
    dirs.push(dir);
    const s = await ProjectSession.create(dir, apply(library(), write(GUESS, true)));
    try {
      expect(await s.setEditingMode('content')).toMatchObject({ ok: true });
      expect((await s.apply({ operations: [confirm] }, { label: 'Confirm alt suggestion', source: 'user' })).ok).toBe(true);
      expect(door(s.state)).not.toHaveProperty('altSuggestionUnchecked');
      expect((await s.undo()).ok).toBe(true);
      expect(door(s.state).altSuggestionUnchecked).toBe(true);
    } finally {
      await s.close();
    }
  });
});
