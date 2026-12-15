/**
 * The client review's calls (#1134) reach the main process on their own channels: each method the preload offers
 * invokes the channel the IPC contract names for it, and the main process handles that channel. The Export dialog's
 * tests stand in for the bridge, so a method wired to another channel would pass them all.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { IPC } from '@shared/ipc-contract';
import { mainSource } from './helpers/main-source';

const preload = readFileSync('src/preload/index.ts', 'utf8');
const main = mainSource();

describe('the client review’s IPC', () => {
  it.each([
    ['reviewEditions', 'controller.reviewEditions()'],
    ['captureReviewEdition', 'controller.captureReviewEdition('],
    ['stopReviewCapture', 'controller.stopReviewCapture(id)'],
    ['exportReviewSheet', 'controller.exportReviewSheet('],
    ['deleteReviewEdition', 'unlessReadOnly({}, () => controller.deleteReviewEdition(editionId, opening))']
  ])('project.%s invokes project:%s, which the main process hands to the controller', (method, call) => {
    expect(IPC[`project:${method}` as keyof typeof IPC]?.api).toBe(`project.${method}`);
    const at = main.indexOf(`handle('project:${method}'`);
    expect(at).toBeGreaterThan(-1);
    expect(main.indexOf(`handle('project:${method}'`, at + 1)).toBe(-1);
    // The handler's own body calls the controller method of the same name.
    const body = main.slice(at, main.indexOf('handle(', at + 1));
    expect(body).toContain(call);
  });

  it('lets the editor hear how far a capture has got, and asks for each capture by its ID (#1413)', () => {
    expect(preload).toMatch(/ALLOWED_EVENTS = new Set\(\[[^\]]*'review:progress'/);
    const at = main.indexOf(`handle('project:captureReviewEdition'`);
    expect(main.slice(at, main.indexOf('handle(', at + 1))).toContain('{ id: r.id }');
  });

  it('hands the controller the round and note a capture is given (#2138)', () => {
    const at = main.indexOf(`handle('project:captureReviewEdition'`);
    const body = main.slice(at, main.indexOf('handle(', at + 1));
    expect(body).toContain('{ round: r.round }');
    expect(body).toContain('{ note: r.note }');
  });

  it('hands the controller the draft pages and draft entries a capture shows (#1848, #2327)', () => {
    const at = main.indexOf(`handle('project:captureReviewEdition'`);
    const body = main.slice(at, main.indexOf('handle(', at + 1));
    expect(body).toContain('{ drafts: r.drafts }');
    expect(body).toContain('{ draftEntries: r.draftEntries }');
  });
});
