// A site still exactly as its starter made it (#3842): the AI composer's first request reaches the whole site there.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createStarterState, isUntouchedStarterSite, markStarterPictures, startersFor } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import type { ProjectState } from '@shared/types';
import { ProjectSession } from '../../src/main/project/session';

const dirs: string[] = [];
const sessions: ProjectSession[] = [];
vi.setConfig({ testTimeout: 60_000 });
afterEach(async () => {
  for (const s of sessions.splice(0)) await s.close().catch(() => undefined);
  dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true }));
});
const tmp = () => {
  const d = mkdtempSync(join(tmpdir(), 'so-starter-site-'));
  dirs.push(d);
  return d;
};

describe('a site still as its starter made it (#3842)', () => {
  it('is known as one for every starter, blank and the showcase included, once saved and opened again', async () => {
    for (const { id, samples } of startersFor()) {
      // With the theme's sample pictures where the starter takes them, as a new project is usually made.
      const state = createStarterState(id, 'Harbour Lane', !!samples);
      expect([id, isUntouchedStarterSite(state)]).toEqual([id, true]);
      const d = tmp();
      sessions.push(await ProjectSession.starting(d, state).writeNew());
      const opened = await ProjectSession.open(d, 'test');
      sessions.push(opened);
      expect([id, isUntouchedStarterSite(opened.state)]).toEqual([id, true]);
    }
  });

  it('is not one once anything of it is changed: a page, the site’s details, its styles, a design or a picture it shows', () => {
    const s = createStarterState('business', 'Harbour Lane', false);
    const home = s.site.homePageId;
    expect(isUntouchedStarterSite(applyOperations(s, [{ type: 'page.update', pageId: home, title: 'Welcome' }]).state)).toBe(false);
    expect(isUntouchedStarterSite(applyOperations(s, [{ type: 'site.update', name: 'Renamed' }]).state)).toBe(false);
    expect(isUntouchedStarterSite(applyOperations(s, [{ type: 'token.set', tokenId: 'color.brand', value: '#c2562f' }]).state)).toBe(false);
    // Each part on its own, everything else as the starter made it: a component's design, a collection, a page other
    // than Home.
    const changed = (change: (c: ProjectState) => void) => {
      const c = structuredClone(s);
      change(c);
      return isUntouchedStarterSite(c);
    };
    expect(changed(() => undefined)).toBe(true);
    expect(changed((c) => void (Object.values(c.components)[0].name += ' (edited)'))).toBe(false);
    expect(
      changed(
        (c) => void (c.collections.extra = structuredClone(Object.values(c.collections)[0] ?? ({} as ProjectState['collections'][string])))
      )
    ).toBe(false);
    const about = s.site.pageOrder.find((id) => id !== home)!;
    expect(changed((c) => void (c.pages[about].title += ' us'))).toBe(false);
    // A picture the site shows, cropped in Assets: the same asset ID, so only its record says so.
    const pictured = createStarterState('business', 'Harbour Lane', true);
    const sample = Object.values(pictured.assets.assets).find((a) => a.kind === 'image')!;
    expect(isUntouchedStarterSite(pictured)).toBe(true);
    sample.edit = {
      rotate: 90,
      source: { file: sample.file, mime: sample.mime, bytes: sample.bytes, width: 800, height: 600, hash: sample.hash }
    } as NonNullable<typeof sample.edit>;
    expect(isUntouchedStarterSite(pictured)).toBe(false);
    const blank = createStarterState('blank', 'Harbour Lane', false);
    expect(
      isUntouchedStarterSite(applyOperations(blank, [{ type: 'page.update', pageId: blank.site.homePageId, title: 'Start' }]).state)
    ).toBe(false);
  });

  it('is not one once edited, saved and opened again: the mark stays as the starter made it', async () => {
    const d = tmp();
    const made = await ProjectSession.starting(d, createStarterState('business', 'Harbour Lane', false)).writeNew();
    sessions.push(made);
    const mark = structuredClone(made.state.manifest.starterSite);
    expect((await made.apply({ operations: [{ type: 'site.update', name: 'Harbour Light' }] }, { label: 'Rename' })).ok).toBe(true);
    await made.close();
    const opened = await ProjectSession.open(d, 'test');
    sessions.push(opened);
    expect(opened.state.manifest.starterSite).toEqual(mark);
    expect(isUntouchedStarterSite(opened.state)).toBe(false);
  });

  it('is not one once a picture it was given is replaced in place, as Locate file does', () => {
    const s = createStarterState('business', 'Harbour Lane', true);
    const sample = Object.values(s.assets.assets).find((a) => a.kind === 'image')!;
    // Filled in as the new project's sample photos are imported, then recorded.
    for (const a of Object.values(s.assets.assets)) a.hash = `hash-${a.id}`;
    markStarterPictures(s);
    expect(s.manifest.starterSite?.pictures?.[sample.id]).toBe(`hash-${sample.id}`);
    expect(isUntouchedStarterSite(s)).toBe(true);
    const relinked = applyOperations(s, [
      {
        type: 'asset.relink',
        assetId: sample.id,
        file: 'static/uploads/mine.jpg',
        mime: 'image/jpeg',
        bytes: 10,
        hash: 'hash-mine',
        width: 800,
        height: 600
      }
    ]).state;
    expect(isUntouchedStarterSite(relinked)).toBe(false);
    // A picture added to the library, used nowhere yet, is not an edit of the site.
    const added = structuredClone(s);
    added.assets.assets.mine = { ...structuredClone(sample), id: 'mine', hash: 'hash-mine' };
    expect(isUntouchedStarterSite(added)).toBe(true);
  });

  it('is never one without its mark: a project made any other way', () => {
    const s = createStarterState('business', 'Harbour Lane', false);
    delete s.manifest.starterSite;
    expect(isUntouchedStarterSite(s)).toBe(false);
  });
});
