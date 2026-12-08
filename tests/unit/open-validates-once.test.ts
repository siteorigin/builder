/**
 * Opening a project checks its documents once (#959): the open refuses an inconsistent project on the save gate's
 * checks (#4397), worked out once for the state it opened with, and Project health's advice of the whole site is left
 * for after the editor has the project.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ProjectState } from '@shared/types';

// The whole check (the one diagnostics shows) is its core and its advice, each worked out for a state.
const checked: ProjectState[] = [];
const advised: ProjectState[] = [];
vi.mock('@pipeline/validate', async (load) => {
  const real = await load<typeof import('@pipeline/validate')>();
  return {
    ...real,
    coreValidation: (state: ProjectState, ...rest: unknown[]) => {
      checked.push(state);
      return real.coreValidation(state, ...(rest as []));
    },
    adviceValidation: (state: ProjectState, ...rest: unknown[]) => {
      advised.push(state);
      return real.adviceValidation(state, ...(rest as []));
    }
  };
});

const { createStarterState } = await import('@catalogue/starters');
const { ProjectSession } = await import('../../src/main/project/session');
const { ProjectFormatError } = await import('../../src/main/project/documents');

const dirs: string[] = [];
afterEach(() => dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })));

async function project(name: string) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), `so-open-${name}-`)));
  dirs.push(dir);
  await (await ProjectSession.create(dir, createStarterState('business', 'Checks', false))).close();
  checked.length = 0;
  advised.length = 0;
  return dir;
}

describe('opening a project (#959)', () => {
  it('opens on the save gate’s checks alone, the advice worked out only once it is asked for (#4397)', async () => {
    const dir = await project('core');
    const s = await ProjectSession.open(dir, 'me');
    try {
      expect(checked.filter((st) => st === s.state)).toHaveLength(1);
      expect(advised).toHaveLength(0);
      s.diagnostics();
      expect(checked.filter((st) => st === s.state)).toHaveLength(1);
      expect(advised.filter((st) => st === s.state)).toHaveLength(1);
    } finally {
      await s.close();
    }
  });

  it('refuses an inconsistent project with its first four problems, in order, without working out the advice (#4397)', async () => {
    const dir = await project('fatal');
    const sitePath = join(dir, 'siteorigin', 'site.json');
    const site = JSON.parse(readFileSync(sitePath, 'utf8'));
    // Problems of two kinds, the Home page's first though its message sorts last.
    site.homePageId = 'pg_nohome';
    site.pageOrder = [...site.pageOrder, 'pg_gone1', 'pg_gone2', 'pg_gone3', 'pg_gone4', 'pg_gone5'];
    writeFileSync(sitePath, JSON.stringify(site, null, 2));
    checked.length = 0;
    const refused = await ProjectSession.open(dir, 'me').then(
      () => null,
      (e: unknown) => e
    );
    expect(refused).toBeInstanceOf(ProjectFormatError);
    expect((refused as Error).message).toBe(
      "This project's documents are inconsistent, so it was not opened to protect your site: " +
        'The site has no Home page. Page order references missing page pg_gone1. ' +
        'Page order references missing page pg_gone2. Page order references missing page pg_gone3.'
    );
    expect(checked).toHaveLength(1);
    expect(advised).toHaveLength(0);
  });

  it('checks its documents once for the open and the first snapshot', async () => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), 'so-open-checks-')));
    dirs.push(dir);
    await (await ProjectSession.create(dir, createStarterState('business', 'Checks', false))).close();
    checked.length = 0;
    advised.length = 0;
    const s = await ProjectSession.open(dir, 'me');
    try {
      const shown = s.diagnostics();
      expect(s.diagnostics()).toBe(shown);
      expect(checked.filter((st) => st === s.state)).toHaveLength(1);
      expect(advised.filter((st) => st === s.state)).toHaveLength(1);
    } finally {
      await s.close();
    }
  });
});
