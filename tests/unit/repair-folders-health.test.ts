/**
 * What Project health lists of the folders repairs kept a project's files in (#6383): the one from before the first
 * attempt is told from those later attempts made, and each says where it is.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { createElement, type FunctionComponent } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { RepairFolder } from '@shared/api';

/** Renderer code, outside the Node type-check project: loaded by path at run time. */
const PATH = '../../src/renderer/src/panels/health/RepairFolders';
let RepairFolders: FunctionComponent<{ folders: RepairFolder[]; dir: string }>;
beforeAll(async () => {
  ({ RepairFolders } = (await import(/* @vite-ignore */ PATH)) as { RepairFolders: typeof RepairFolders });
});

const ORIGINAL = '.siteorigin/recovery/repair-2026-12-14T18-05-21Z-8e71';
const folder = (attempt: number, attempts: number): RepairFolder => ({
  folder: attempt === 1 ? ORIGINAL : `${ORIGINAL}-retry-${attempt - 1}`,
  at: Date.parse('2026-12-14T18:05:21Z') + attempt,
  version: 'Private supper 83',
  attempt,
  attempts
});
/** Each row's words, with the markup gone. */
const rows = (folders: RepairFolder[]) =>
  renderToStaticMarkup(createElement(RepairFolders, { folders, dir: '/sites/cafe' }))
    .split('<li')
    .slice(1)
    .map((row) => row.replace(/<svg.*?<\/svg>/g, '').replace(/^[^>]*>|<[^>]+>/g, ''));

describe('the folders a repair kept, in Project health', () => {
  it('say which holds the files from before the first attempt, and which a later one’s', () => {
    const [first, second, third, ...more] = rows([folder(1, 3), folder(2, 3), folder(3, 3)]);
    expect(more).toEqual([]);
    expect(first).toMatch(/^Before the first attempt\. .*Look here for your latest changes\./);
    expect(first).toContain(`${ORIGINAL}Show in folder`);
    expect(third).toMatch(/^Before attempt 3\./);
    expect(second).toMatch(/^Before attempt 2\. The files as the attempt before it left them/);
    expect(second).toContain(`${ORIGINAL}-retry-1`);
    for (const row of [first, second]) expect(row).toMatch(/Show in folder$/);
  });

  it('speak of no attempts when the first one did it, and are not there when nothing was kept', () => {
    const [only] = rows([folder(1, 1)]);
    expect(only).toMatch(/^Before the repair\. The files as they were before restoring “Private supper 83”/);
    expect(only).not.toContain('attempt');
    expect(renderToStaticMarkup(createElement(RepairFolders, { folders: [], dir: '/sites/cafe' }))).toBe('');
  });

  it('claim nothing of a folder the list of repairs lost but where it is', () => {
    const [only] = rows([{ ...folder(1, 1), version: '', attempt: 0, attempts: 0 }]);
    expect(only).toMatch(/^From an earlier attempt\. .*Show in folder$/);
    expect(only).toContain(ORIGINAL);
    expect(only).not.toMatch(/Before|“/);
  });
});
