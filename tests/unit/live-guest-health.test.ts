/**
 * Project health for a live session's guests (#1797): the host sends what it finds wrong with the documents it shares,
 * since some of it reads code guests are never sent, and nothing it found on its own disk.
 */
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { partOf } from './controller-parts';

const env = vi.hoisted(() => ({ userData: '' }));
vi.mock('electron', () => ({
  app: { isPackaged: false, getPath: () => env.userData, getVersion: () => '0.0.0', getAppPath: () => process.cwd() },
  BrowserWindow: class {},
  shell: { showItemInFolder: () => undefined },
  nativeImage: { createFromPath: () => ({ isEmpty: () => true }) },
  dialog: {},
  utilityProcess: {}
}));

const { Controller } = await import('../../src/main/controller');
const { ProjectSession } = await import('../../src/main/project/session');
const { createStarterState } = await import('@catalogue/starters');
const { keptSampleKey, isSampleFinding } = await import('@pipeline/sample-content');

type Attaching = { attach(s: unknown, workspace: object, runtime: object): Promise<void> };

const dirs: string[] = [];
const controllers: InstanceType<typeof Controller>[] = [];
const temp = (name: string) => {
  const d = realpathSync(mkdtempSync(join(tmpdir(), `so-guest-health-${name}-`)));
  dirs.push(d);
  return d;
};
beforeEach(() => {
  env.userData = temp('userdata');
});
afterEach(async () => {
  for (const c of controllers.splice(0)) await c.close();
  dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true }));
});

/** A controller with the Component showcase starter open for editing, with no preview. */
async function opened() {
  const c = new Controller(() => null);
  controllers.push(c);
  const dir = join(temp('project'), 'site');
  await (await ProjectSession.create(dir, createStarterState('showcase', 'Harbour', false))).close();
  const session = await ProjectSession.open(dir, 'this-window');
  await partOf<Attaching>(c, 'lifecycle').attach(session, {}, { state: 'error', message: 'No preview in this test.' });
  return { c, session, opening: c.snapshot()!.workspaceKey };
}

const key = (d: { code: string; owner?: { kind: string; id: string }; nodeId?: string; site?: string }) =>
  `${d.code}|${d.owner?.kind}:${d.owner?.id}|${d.nodeId ?? ''}|${d.site ?? ''}`;

describe('Project health as a live session’s guests are sent it', () => {
  it('is what the host finds wrong with the documents, including what only their code shows', async () => {
    const { c, session, opening } = await opened();
    const shared = c.guestSnapshot(opening)!;
    const host = c.snapshot()!.diagnostics;
    // Found by reading the theme components' code, which guests never get: an unfilled picture, a form going nowhere.
    for (const code of ['IMAGE_UNFILLED', 'FORM_UNCONNECTED', 'HEADING_MISSING_H1'])
      expect(
        shared.diagnostics?.some((d) => d.code === code),
        code
      ).toBe(true);
    expect(shared.diagnostics!.map(key)).toEqual(session.documentDiagnostics(session.state).map(key));
    // Each of them is one the host's own Project health shows.
    const own = new Set(host.map(key));
    expect(shared.diagnostics!.every((d) => own.has(key(d)))).toBe(true);
    // Worked out once for the same documents: the same snapshot again.
    expect(c.guestSnapshot(opening)).toBe(shared);
  });

  it('leaves out sample content the host keeps as it is, as soon as it is kept', async () => {
    const { c, session, opening } = await opened();
    const before = c.guestSnapshot(opening)!;
    const sample = before.diagnostics!.find((d) => isSampleFinding(d) && d.site);
    expect(sample, 'a sample finding to keep').toBeDefined();
    // Guests are sent it at once, at the same revision.
    const sends = vi.spyOn(c.live, 'editorChanged');
    c.saveLocalState({ keptSampleContent: [keptSampleKey(sample!)] }, opening);
    expect(sends).toHaveBeenCalledTimes(1);
    const after = c.guestSnapshot(opening)!;
    expect(after).not.toBe(before);
    expect(after.revision).toBe(session.revision);
    expect(after.diagnostics!.some((d) => key(d) === key(sample!))).toBe(false);
    expect(after.diagnostics!.length).toBe(
      before.diagnostics!.length - before.diagnostics!.filter((d) => keptSampleKey(d) === keptSampleKey(sample!)).length
    );
  });

  it('is worked out again when the themes are reloaded at the same revision (#3781)', async () => {
    const { c, session, opening } = await opened();
    const before = c.guestSnapshot(opening)!;
    const { getTheme, listThemes, registerPacks } = await import('@catalogue/index');
    const shipped = getTheme('foundation');
    expect(Object.keys(before.shipped ?? {}).length).toBeGreaterThan(0);
    try {
      // Foundation rebuilt in a development folder is no longer the release the app ships: guests are told so.
      registerPacks(
        listThemes().map((t) =>
          t.id === 'foundation' ? { ...shipped, source: 'dev' as const, firstParty: undefined, digest: 'rebuilt' } : t
        )
      );
      const after = c.guestSnapshot(opening)!;
      expect(after).not.toBe(before);
      expect(after.revision).toBe(session.revision);
      expect(after.shipped).toEqual({});
    } finally {
      registerPacks(listThemes().map((t) => (t.id === 'foundation' ? shipped : t)));
    }
  });
});

describe('a page’s title as a guest’s AI request names it (#4296)', () => {
  it('is the title guests are sent, read from the documents without making the project over for guests', async () => {
    const { c, session, opening } = await opened();
    const home = session.state.site.homePageId;
    const feed = partOf<{ guestPageTitle(opening: string, pageId: string): string; guestSnapshot(opening: string): unknown }>(
      c,
      'snapshots'
    );
    const renamed = await c.apply({ operations: [{ type: 'page.update', pageId: home, title: `Notes in ${session.dir}` }] });
    expect(renamed.ok, renamed.error?.message).toBe(true);
    const made = vi.spyOn(feed, 'guestSnapshot');
    const title = feed.guestPageTitle(opening, home);
    expect(made).not.toHaveBeenCalled();
    made.mockRestore();
    // The very title guests are sent, with this computer's paths taken out of it, and the one the live session reads.
    expect(title).toBe(c.guestSnapshot(opening)!.state.pages[home].title);
    expect(title).not.toContain(session.dir);
    const live = (c.live as unknown as { ctx: { guestPageTitle?(opening: string, pageId: string): string } }).ctx;
    expect(live.guestPageTitle?.(opening, home)).toBe(title);
    // Another opening, a page that is not there, or a name every object has: no title.
    expect(feed.guestPageTitle(`${opening}-other`, home)).toBe('');
    expect(feed.guestPageTitle(opening, 'pg_missing')).toBe('');
    expect(feed.guestPageTitle(opening, 'constructor')).toBe('');
  });
});
