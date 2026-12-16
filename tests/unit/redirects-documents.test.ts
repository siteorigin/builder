/**
 * Redirects to a document of the library (#6465), such as a printed code's old fee sheet: kept by the document's ID, so
 * they follow its next file, and never the address of the file it has now.
 */
import { describe, expect, it } from 'vitest';
import { mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AssetRecord, ProjectState } from '@shared/types';
import type { EditOperation } from '@shared/ops';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { validateState } from '@pipeline/validate';
import { generateProject, redirectFile } from '@generator/index';
import { generateHostRedirects } from '@generator/host-redirects';
import { publishedState } from '@engine/published-state';
import { settleOldUrls } from '@engine/old-urls';
import { publishedGalleryFiles } from '@engine/published-files';
import { planRedirectImport } from '@pipeline/redirect-import';
import { parseRedirectImport } from '@shared/redirect-import';
import { liveRedirects, resolveRedirects, traceRedirect } from '@shared/redirects';
import { redirectsRead } from '@agent/context';
import { ProjectSession } from '../../src/main/project/session';

const OLD = '/assets/design-fees-dba2c51c.pdf';
const NOW = '/assets/design-fees-be568d04.pdf';
const NEXT = '/assets/design-fees-0a1b2c3d.pdf';
const fees: AssetRecord = {
  id: 'a_fees',
  name: 'Design fees',
  file: `static${NOW}`,
  mime: 'application/pdf',
  bytes: 10,
  hash: 'h1',
  kind: 'document',
  createdAt: '2026-01-01T00:00:00.000Z'
};
const photo: AssetRecord = {
  ...fees,
  id: 'a_photo',
  name: 'Studio',
  file: 'static/assets/studio-1a2b3c4d.jpg',
  mime: 'image/jpeg',
  width: 10,
  height: 10,
  hash: 'h2',
  kind: 'image'
};
const run = (s: ProjectState, ...ops: EditOperation[]) => applyOperations(s, ops).state;
const site = (baseUrl = 'https://foldandfield.example/') => {
  const s = run(
    createStarterState('business', 'Fold & Field', false),
    { type: 'asset.add', asset: fees },
    { type: 'asset.add', asset: photo }
  );
  return { ...s, site: { ...s.site, baseUrl } };
};
const add = (s: ProjectState, target: { assetId?: string; to?: string }, from = OLD) => run(s, { type: 'redirect.add', from, ...target });
const replaceFile: EditOperation = {
  type: 'asset.relink',
  assetId: 'a_fees',
  file: `static${NEXT}`,
  mime: 'application/pdf',
  bytes: 12,
  hash: 'h3'
};
const landing = (s: ProjectState, from = OLD) => {
  const r = liveRedirects(publishedState(s)).find((l) => l.from === from);
  return r && r.to + r.query + r.hash;
};

describe('a redirect to a document', () => {
  it('is kept as the document, whether it is chosen, its path is typed or its public address is pasted', () => {
    const kept = [{ from: OLD, custom: true, assetId: 'a_fees', temporary: true }];
    expect(add(site(), { assetId: 'a_fees' }).site.redirects).toEqual(kept);
    expect(add(site(), { to: NOW }).site.redirects).toEqual(kept);
    expect(add(site(), { to: `https://foldandfield.example${NOW}` }).site.redirects).toEqual(kept);
    const under = site('https://example.com/studio/');
    expect(add(under, { to: `https://example.com/studio${NOW}` }).site.redirects).toEqual(kept);
    expect(add(site(), { to: `${NOW}?v=2#page=2` }).site.redirects).toEqual([
      { from: OLD, custom: true, assetId: 'a_fees', temporary: true, suffix: '?v=2#page=2' }
    ]);
  });

  it('follows the document when its file is replaced, in the rules, the page and the files the website ships', () => {
    const s = add(site(), { to: `${NOW}#page=2` });
    expect(landing(s)).toBe(`${NOW}#page=2`);
    const after = run(s, replaceFile);
    expect(landing(after)).toBe(`${NEXT}#page=2`);
    expect(validateState(after).filter((d) => d.severity === 'error')).toEqual([]);
    expect(generateHostRedirects(publishedState(after))).toContain(`${OLD} ${NEXT}#page=2 302`);
    expect(generateHostRedirects(publishedState(after))).not.toContain(NOW);
    expect([...publishedGalleryFiles(publishedState(after))]).toContain(`static${NEXT}`);
  });

  it('ships the document when its old file is put back at the old address, drafts or none', () => {
    const s = run(add(site(), { assetId: 'a_fees' }), { ...replaceFile, file: `static${OLD}`, hash: 'h0' });
    expect(liveRedirects(s)).toEqual([]);
    expect([...publishedGalleryFiles(s)]).toContain(`static${OLD}`);
    const drafted = run(
      s,
      { type: 'page.create', pageId: 'pg_soon0001', title: 'Soon', route: '/soon/' },
      { type: 'page.update', pageId: 'pg_soon0001', draft: true }
    );
    expect([...publishedGalleryFiles(publishedState(drafted))]).toContain(`static${OLD}`);
  });

  it('does not ship another library file that takes the old address', () => {
    const s = add(site(), { assetId: 'a_fees' });
    const taken = structuredClone(s);
    taken.assets.assets.a_photo.file = `static${OLD}`;
    expect([...publishedGalleryFiles(taken)]).not.toContain(`static${OLD}`);
  });

  it('keeps its document and section in the website’s copy of a project with drafts', () => {
    const s = run(
      add(site(), { to: `${NOW}#page=2` }),
      { type: 'page.create', pageId: 'pg_soon0001', title: 'Soon', route: '/soon/' },
      { type: 'page.update', pageId: 'pg_soon0001', draft: true }
    );
    expect(publishedState(s).site.redirects).toEqual([{ from: OLD, assetId: 'a_fees', suffix: '#page=2', temporary: true }]);
  });

  it('is always temporary, so no browser keeps the address of a file that is replaced', () => {
    const s = add(site(), { assetId: 'a_fees' }, '/fees.pdf');
    const permanent = run(s, { type: 'redirect.update', from: '/fees.pdf', assetId: 'a_fees', temporary: false });
    expect(permanent.site.redirects![0].temporary).toBe(true);
    // Written by hand without it, or reached through a permanent one, it is sent as temporary all the same.
    s.site.redirects = [
      { from: '/fees.pdf', assetId: 'a_fees' },
      { from: '/fees/', assetId: 'a_fees' },
      { from: '/price-list/', to: '/fees/' }
    ];
    expect(liveRedirects(s).map((r) => r.temporary)).toEqual([true, true, true]);
    expect(traceRedirect(s, '/price-list/')!.temporary).toBe(true);
    expect(generateHostRedirects(publishedState(s))).not.toMatch(/ 301!?$/m);
    // Sent to a page instead, it can be permanent again.
    const home = run(permanent, { type: 'redirect.update', from: '/fees.pdf', pageId: s.site.homePageId, temporary: false });
    expect(home.site.redirects![0].temporary).toBeUndefined();
  });

  it('ships a restored file that another record shares', () => {
    const s = add(site(), { assetId: 'a_fees' });
    const twin = { ...fees, id: 'a_0twin', file: `static${OLD}` };
    s.assets.assets = { a_0twin: twin, ...s.assets.assets, a_fees: { ...s.assets.assets.a_fees, file: `static${OLD}` } };
    expect([...publishedGalleryFiles(s)]).toContain(`static${OLD}`);
  });

  it('keeps its own document when its address is typed again and another record shares the file', () => {
    const s = add(site(), { assetId: 'a_fees' }, '/fees.pdf');
    s.assets.assets = { a_0twin: { ...fees, id: 'a_0twin' }, ...s.assets.assets };
    const moved = run(s, { type: 'redirect.update', from: '/fees.pdf', to: `${NOW}#page=3` });
    expect(moved.site.redirects![0]).toMatchObject({ assetId: 'a_fees', suffix: '#page=3' });
  });

  it('keeps an imported one at its address when the document’s old file is put back there', () => {
    const s = add(site(), { assetId: 'a_fees' });
    s.site.redirects = [{ from: OLD, oldUrl: `https://foldandfield.example${OLD}`, custom: true, assetId: 'a_fees', temporary: true }];
    s.assets.assets.a_fees.file = `static${OLD}`;
    settleOldUrls(s, { read: true });
    expect(s.site.redirects[0].from).toBe(OLD);
    expect([...publishedGalleryFiles(s)]).toContain(`static${OLD}`);
    // Another's file there still sets it aside.
    s.assets.assets.a_fees.file = `static${NOW}`;
    s.assets.assets.a_photo.file = `static${OLD}`;
    settleOldUrls(s, { read: true });
    expect(s.site.redirects[0].from).not.toBe(OLD);
  });

  it('links the file itself from the page an old route leaves behind', () => {
    const s = add(site(), { assetId: 'a_fees' }, '/fees/');
    const page = String(generateProject(publishedState(s)).get(redirectFile('/fees/')));
    expect(page).toContain(`asset("${NOW.slice(1)}")`);
    expect(page).toContain("import { asset } from '$app/paths';");
  });

  it('is followed through another old address, and named where it ends', () => {
    const s = add(add(site(), { to: `${NOW}#page=2` }, '/fees/'), { to: '/fees/' }, '/price-list/');
    expect(landing(s, '/price-list/')).toBe(`${NOW}#page=2`);
    expect(traceRedirect(s, '/price-list/')).toMatchObject({ end: { kind: 'file', title: 'Design fees' }, landing: `${NOW}#page=2` });
  });

  it('refuses what is no document, an address nothing in Assets has, and the address of a file still there', () => {
    expect(() => add(site(), { assetId: 'a_gone' })).toThrow(/document to send visitors to does not exist/);
    expect(() => add(site(), { assetId: 'a_photo' })).toThrow(/“Studio” is not a document/);
    expect(() => add(site(), { to: '/assets/studio-1a2b3c4d.jpg' })).toThrow(/“Studio” is not a document/);
    expect(() => add(site(), { to: `${NOW}#` })).toThrow(/can’t|section|#/);
    expect(() => add(site(), { to: NEXT })).toThrow(/Nothing in Assets has the address/);
    expect(() => add(site(), { assetId: 'a_fees', to: '/' })).toThrow(/Choose where the old address sends visitors/);
    // The ordinary check against redirecting from an active file stays.
    expect(() => add(site(), { to: '/' }, NOW)).toThrow();
    expect(() => add(site(), { assetId: 'a_fees' }, NOW)).toThrow();
  });

  it('is left out, and said, once its document is gone', () => {
    const s = add(site(), { assetId: 'a_fees' });
    const without = structuredClone(s);
    delete without.assets.assets.a_fees;
    expect(resolveRedirects(without).live).toEqual([]);
    expect(
      validateState(without)
        .filter((d) => d.code === 'REDIRECT_TARGET')
        .map((d) => d.message)
    ).toEqual([`The old address ${OLD} goes to a document that is no longer in Assets.`]);
    expect(JSON.stringify(redirectsRead(without))).toContain('the document it leads to is no longer in Assets');
  });

  it('comes from a pasted list too', () => {
    const plan = planRedirectImport(site(), parseRedirectImport(`${OLD} ${NOW}\n/fees.pdf ${NOW}#page=2`));
    const s = run(site(), ...plan.ops);
    expect(s.site.redirects).toEqual([
      { from: OLD, custom: true, assetId: 'a_fees', temporary: true },
      { from: '/fees.pdf', custom: true, assetId: 'a_fees', temporary: true, suffix: '#page=2' }
    ]);
  });

  it('keeps the document from being removed while a redirect written outside the app has not been read yet', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'so-document-redirect-'));
    const session = await ProjectSession.create(dir, site());
    try {
      mkdirSync(join(dir, 'static/assets'), { recursive: true });
      writeFileSync(join(dir, fees.file), 'pdf');
      const file = join(dir, 'siteorigin/site.json');
      const doc = JSON.parse(readFileSync(file, 'utf8'));
      writeFileSync(file, JSON.stringify({ ...doc, redirects: [{ from: OLD, assetId: 'a_fees' }] }, null, 2));
      const removed = await session.apply({ operations: [{ type: 'asset.remove', assetId: 'a_fees' }] }, { label: 'Remove' });
      expect(removed.ok).toBe(false);
      expect(JSON.parse(readFileSync(join(dir, 'siteorigin/assets.json'), 'utf8')).assets).toHaveProperty('a_fees');
    } finally {
      await session.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
