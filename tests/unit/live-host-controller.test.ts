/**
 * A live session belongs to the project opening it was started in (#762): the Controller ends it when that project is
 * closed or another is opened in its place, keeps it when a switch is called off, serves its guests the project's own
 * preview, and has them reload when a change is saved. Run against the relay in Cloudflare's local simulator.
 */
import { EventEmitter } from 'node:events';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync
} from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { LiveHostState, LiveJoinRequest, LiveRun } from '../../src/shared/api';
import type { GuestRole } from '../../src/shared/live/limits';
import { LIVE_CLOSE_CODES } from '../../src/shared/live/close-codes';
import type { LiveProjectChanged, LiveProjectSnapshot } from '../../src/shared/live/snapshot';
import type { LiveHistoryState } from '../../src/shared/live/messages';
import type { InstanceNode } from '../../src/shared/types';
import { GUEST_NOTES_SCHEMA, isGuestNotes, type GuestNotes } from '../../src/shared/live/notes';
import { notePlaceLabel } from '@shared/noteHandoff';
import { joinGuest, previewOrigin, randomAddress, redeemTicket, startRelay, wait, type JoinedGuest, type Relay } from './relay-harness';
import { collected } from './collect-garbage';

/**
 * A stand-in for Electron's utility process that reports the test's preview server as ready, holds a save's updates
 * when asked, says when each revision has reached Vite (as src/runtime/worker.ts does), and exits when asked to stop.
 */
class FakeWorker extends EventEmitter {
  stdout = new EventEmitter();
  stderr = new EventEmitter();
  exited = false;
  published: number[] = [];
  postMessage(m: { type: string; id?: string; revision?: number }) {
    if (m.type === 'start') queueMicrotask(() => this.emit('message', { type: 'ready', url: env.previewUrl }));
    if (m.type === 'hold') queueMicrotask(() => this.emit('message', { type: 'held', id: m.id }));
    if (m.type === 'revision')
      queueMicrotask(() => {
        this.published.push(m.revision!);
        this.emit('message', { type: 'published', revision: m.revision });
      });
    if (m.type === 'stop') this.kill();
  }
  kill() {
    if (this.exited) return true;
    this.exited = true;
    queueMicrotask(() => this.emit('exit', 0));
    return true;
  }
}

const env = vi.hoisted(() => ({ userData: '', previewUrl: '' }));
const workers: FakeWorker[] = [];
vi.mock('electron', () => ({
  app: { isPackaged: false, getPath: () => env.userData, getVersion: () => '0.0.0', getAppPath: () => process.cwd() },
  BrowserWindow: class {},
  shell: { showItemInFolder: () => undefined },
  nativeImage: { createFromPath: () => ({ isEmpty: () => true }) },
  dialog: { showOpenDialog: async () => ({ canceled: true, filePaths: [] }) },
  utilityProcess: { fork: () => workers[workers.push(new FakeWorker()) - 1] }
}));

const { Controller } = await import('../../src/main/controller');
const { ProjectSession } = await import('../../src/main/project/session');
const { createStarterState } = await import('@catalogue/starters');
const { sha } = await import('../../src/main/project/fsutil');
const { copyProjectSource } = await import('../../src/main/export');
const { HERO, SECTION, heroDesign, sectionDesign } = await import('./fixtures/live-copy-editor-designs');
const { installComponent } = await import('@engine/install');
const { catalogueComponent } = await import('@catalogue/index');
const { definitionHash } = await import('@shared/definition-hash');
const { applyOperations } = await import('@pipeline/apply');

let relay: Relay;
let vite: Server;
const dirs: string[] = [];
const controllers: InstanceType<typeof Controller>[] = [];
const temp = (name: string) => {
  const d = realpathSync(mkdtempSync(join(tmpdir(), `so-live-${name}-`)));
  dirs.push(d);
  return d;
};

beforeAll(async () => {
  vite = createServer((_req, res) => {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end('<!doctype html><title>From the project preview</title>');
  });
  await new Promise<void>((resolve) => vite.listen(0, '127.0.0.1', resolve));
  env.previewUrl = `http://127.0.0.1:${(vite.address() as AddressInfo).port}`;
  relay = await startRelay();
  process.env.SITEORIGIN_LIVE_RELAY_URL = await relay.origin();
}, 60_000);
afterAll(async () => {
  delete process.env.SITEORIGIN_LIVE_RELAY_URL;
  await relay?.dispose();
  await new Promise<void>((resolve) => vite.close(() => resolve()));
});
beforeEach(() => {
  env.userData = temp('userdata');
});
afterEach(async () => {
  for (const c of controllers.splice(0)) await c.close();
  dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true }));
});

/** A project with its website tools in place, as the app leaves it once the preview has run. */
async function makeProject(name: string, prepare?: (state: ReturnType<typeof createStarterState>) => void): Promise<string> {
  const dir = temp(name);
  const state = createStarterState('blank', name, false);
  prepare?.(state);
  const created = await ProjectSession.create(dir, state);
  await created.close();
  const pkg = '{"name":"site","type":"module"}';
  writeFileSync(join(dir, 'package.json'), pkg);
  writeFileSync(join(dir, 'vite.config.js'), 'export default {};');
  mkdirSync(join(dir, 'node_modules/@sveltejs/kit'), { recursive: true });
  writeFileSync(join(dir, 'node_modules/@sveltejs/kit/package.json'), '{"name":"@sveltejs/kit"}');
  mkdirSync(join(dir, 'node_modules/.bin'));
  symlinkSync('../@sveltejs/kit/package.json', join(dir, 'node_modules/.bin/kit'));
  writeFileSync(
    join(dir, '.siteorigin/cache/deps.json'),
    JSON.stringify({ lockHash: sha('' + pkg), preparedAt: '2026-01-01T00:00:00.000Z' })
  );
  return dir;
}

function controller() {
  const c = new Controller(() => null);
  const sent: Array<[string, unknown]> = [];
  c.send = (channel: string, payload?: unknown) => void sent.push([channel, payload]);
  // Each controller connects from its own address, so the relay's limit on new rooms per address never bites here.
  const address = randomAddress();
  c.live.createSocket = (url) => new WebSocket(url, { headers: { 'cf-connecting-ip': address } } as never);
  controllers.push(c);
  return { c, sent };
}

async function until<T>(check: () => T | undefined | null | false, what: string, ms = 5000): Promise<T> {
  const deadline = Date.now() + ms;
  for (;;) {
    const value = check();
    if (value) return value;
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${what}`);
    await wait(10);
  }
}

/** Open `dir` with its preview running, start a live session in it, and let one guest in with a preview cookie. */
async function hosting(c: InstanceType<typeof Controller>, sent: Array<[string, unknown]>, dir: string, role: GuestRole = 'viewer') {
  expect((await c.trustAndOpen(dir)).ok).toBe(true);
  await until(() => c.snapshot()?.runtime.state === 'ready', 'the preview');
  const opening = c.snapshot()!.workspaceKey;
  const started = await c.live.start({ opening, duration: '2h' });
  if (!started.ok) throw new Error(started.message);
  const state = started.state;
  if (state.phase !== 'active') throw new Error(`Expected an active session, got ${state.phase}`);
  const run: LiveRun = { workspaceKey: state.workspaceKey, runId: state.runId };
  expect(state.workspaceKey).toBe(opening);
  expect(started.inviteUrl).toBe(`${process.env.SITEORIGIN_LIVE_RELAY_URL}/s/${state.roomId}`);
  const guest = await joinGuest(relay, state.roomId, 'Ann');
  // The editor hears the guest ask, then lets it in.
  await until(() => sent.find(([ch, p]) => ch === 'live:request' && (p as LiveJoinRequest).guestId === guest.guestId), 'the join request');
  expect(c.live.admit(run, guest.guestId, role)).toEqual({ ok: true });
  const status = await guest.guest.next('guest:status');
  if (status.status !== 'admitted') throw new Error(`Expected to be admitted, got ${status.status}`);
  const cookie = (await redeemTicket(relay, state.roomId, status.previewTicket)).cookie!;
  // Until the host's roster shows the guest let in, the host answers none of its calls.
  await until(
    () =>
      (c.live.state as { participants?: Array<{ guestId: string; status: string }> }).participants?.some(
        (p) => p.guestId === guest.guestId && p.status === 'admitted'
      ),
    'the guest admitted'
  );
  return { state, run, guest, cookie };
}

let calls = 0;
/** A guest's editor call over the relay, and the host's answer. */
async function rpc(guest: JoinedGuest, method: string, args: unknown[] = []) {
  const requestId = `q${++calls}`;
  guest.guest.send('guest-to-relay', { type: 'rpc:request', requestId, method, args });
  for (;;) {
    const answer = await guest.guest.next('rpc:response');
    if (answer.requestId !== requestId) continue;
    expect(answer.method).toBe(method);
    return answer;
  }
}

/** The next project:changed a guest is sent at `revision` or later. */
async function changedTo(guest: JoinedGuest, revision: number): Promise<LiveProjectChanged> {
  for (;;) {
    const event = await guest.guest.next('rpc:event');
    if (event.event !== 'project:changed') continue;
    const payload = event.payload as LiveProjectChanged;
    const at = payload.kind === 'snapshot' ? payload.snapshot.revision : payload.kind === 'too-large' ? payload.revision : -1;
    if (at >= revision) return payload;
  }
}

describe('a live session hosted by the open project', () => {
  it('serves guests the project’s own preview and has them reload when a change is saved', async () => {
    const dir = await makeProject('acme');
    const { c, sent } = controller();
    const { state, guest, cookie } = await hosting(c, sent, dir);
    const page = await relay.fetch(`${await previewOrigin(state.roomId)}/`, { headers: { cookie } });
    expect(page.status).toBe(200);
    expect(await page.text()).toContain('From the project preview');
    // A save reaches the preview, and once Vite has it the guests reload to see it.
    const home = c.session!.state.site.homePageId;
    const worker = workers.at(-1)!;
    expect((await c.apply({ operations: [{ type: 'page.update', pageId: home, seoTitle: 'Fresh bread daily' }] })).ok).toBe(true);
    await guest.guest.next('preview:reload');
    expect(worker.published).toContain(c.session!.revision);
    // The editor was told of every change to the session.
    expect(sent.some(([ch, p]) => ch === 'live:state' && (p as LiveHostState).phase === 'active')).toBe(true);
  });

  it('ends for everyone when its project is closed', async () => {
    const dir = await makeProject('acme');
    const { c, sent } = controller();
    const { state, guest } = await hosting(c, sent, dir);
    expect(await c.closeProject()).toEqual({ ok: true });
    expect(await guest.guest.next('guest:status')).toEqual({ type: 'guest:status', status: 'ended' });
    expect(c.live.state.phase).toBe('idle');
    expect(await relay.noRoomAnswer(state.roomId)).toBe(LIVE_CLOSE_CODES.NO_ROOM);
    // The editor was told before the project was gone.
    const idleAt = sent.findIndex(([ch, p]) => ch === 'live:state' && (p as LiveHostState).phase === 'idle');
    expect(idleAt).toBeGreaterThan(-1);
    expect(idleAt).toBeLessThan(sent.findIndex(([ch]) => ch === 'project:closed'));
  });

  it('lets go of the copy of the project its guests were given once it ends, with the project still open (#1039)', async () => {
    const dir = await makeProject('acme');
    const { c, sent } = controller();
    const { run, guest } = await hosting(c, sent, dir, 'collaborator');
    // A change guests are sent as it is saved, and the project a guest reads.
    const home = c.session!.state.site.homePageId;
    expect((await c.apply({ operations: [{ type: 'page.update', pageId: home, seoTitle: 'Fresh bread daily' }] })).ok).toBe(true);
    await changedTo(guest, c.session!.revision);
    expect((await rpc(guest, 'project.snapshot')).ok).toBe(true);
    // The very copy the controller keeps for the next guest who asks, and the session as the last one it sent.
    const copy = new WeakRef(c.guestSnapshot(run.workspaceKey)!);
    expect(c.guestSnapshot(run.workspaceKey)).toBe(copy.deref());
    // The session itself still reachable after it has ended, as a closing connection's handlers can keep it.
    const ended = (c.live as unknown as { run: { sentSnapshot: unknown } | null }).run;
    expect(ended?.sentSnapshot).toBe(copy.deref());
    expect((await c.live.stop(run)).ok).toBe(true);
    await until(() => c.live.state.phase === 'idle', 'the session ended');
    expect(c.session?.dir).toBe(dir);
    expect(await collected(copy), 'the copy given to guests is still reachable').toBe(true);
    expect(ended?.sentSnapshot).toBeNull();
  });

  it('ends when another project is opened in its place, which starts with none', async () => {
    const current = await makeProject('current');
    const next = await makeProject('next');
    const { c, sent } = controller();
    const { state, guest } = await hosting(c, sent, current);
    expect((await c.trustAndOpen(next)).ok).toBe(true);
    expect(c.session?.dir).toBe(next);
    expect(await guest.guest.next('guest:status')).toEqual({ type: 'guest:status', status: 'ended' });
    expect(c.live.state.phase).toBe('idle');
    expect(await relay.noRoomAnswer(state.roomId)).toBe(LIVE_CLOSE_CODES.NO_ROOM);
  });

  it('carries on when a switch to another project is called off', async () => {
    const current = await makeProject('current');
    const next = await makeProject('next');
    const { c, sent } = controller();
    const { state, run, guest } = await hosting(c, sent, current);
    // The author chooses to keep editing a change that cannot be saved.
    c.beforeLeave = async () => false;
    expect((await c.trustAndOpen(next)).ok).toBe(false);
    expect(c.session?.dir).toBe(current);
    expect(c.live.state).toMatchObject({ phase: 'active', roomId: state.roomId });
    expect(guest.guest.has('guest:status')).toBe(false);
    expect(c.live.setLocked(run, true)).toEqual({ ok: true });
    await until(() => (c.live.state as { locked?: boolean }).locked, 'the room locked');
  });

  it('lets a collaborator read the project and edit it through the host’s own pipeline, as a step of its own', async () => {
    const dir = await makeProject('acme');
    const { c, sent } = controller();
    const { state, run, guest } = await hosting(c, sent, dir, 'collaborator');
    // A second guest, a viewer, follows along.
    const bob = await joinGuest(relay, state.roomId, 'Bob');
    await until(
      () => sent.find(([ch, p]) => ch === 'live:request' && (p as LiveJoinRequest).guestId === bob.guestId),
      "Bob's join request"
    );
    expect(c.live.admit(run, bob.guestId, 'viewer')).toEqual({ ok: true });
    await bob.guest.next('guest:status');

    // The host's own notes name its folders.
    const home = c.session!.state.site.homePageId;
    const noted = await c.apply({ operations: [{ type: 'page.update', pageId: home, description: `Kept in ${dir}` }] });
    expect(noted.ok, noted.error?.message).toBe(true);
    const read = await rpc(guest, 'project.snapshot');
    if (!read.ok) throw new Error(read.error.message);
    const shared = read.result as LiveProjectSnapshot;
    expect(shared.state.pages[home].seo.description).toBe('Kept in …');
    expect(shared).toMatchObject({ revision: c.session!.revision, readOnly: false, aiBusy: false, runtime: { state: 'ready' } });
    expect(shared.state.pages[home].title).toBe(c.session!.state.pages[home].title);
    // Nothing of the host's computer or editor goes over the relay.
    const text = JSON.stringify(shared);
    for (const leak of [dir, homedir(), 'workspaceKey', 'localState', 'recentExports', '127.0.0.1']) expect(text, leak).not.toContain(leak);

    const before = c.session!.revision;
    const worker = workers.at(-1)!;
    // Made against an older revision: refused, and nothing written.
    expect(
      await rpc(guest, 'project.apply', [
        { operations: [{ type: 'page.update', pageId: home, title: 'Stale' }], expectedRevision: before - 1 }
      ])
    ).toMatchObject({ ok: false, error: { code: 'STALE_REVISION' } });
    expect(c.session!.revision).toBe(before);
    const edit = await rpc(guest, 'project.apply', [
      { operations: [{ type: 'page.update', pageId: home, title: 'Fresh bread daily' }], expectedRevision: before, label: 'Rename page' }
    ]);
    expect(edit).toMatchObject({ ok: true, result: { revision: before + 1 } });
    // Saved on the host, generated for its preview, and in its History as Ann's.
    expect(c.session!.state.pages[home].title).toBe('Fresh bread daily');
    expect(readFileSync(join(dir, `siteorigin/pages/${home}.json`), 'utf8')).toContain('Fresh bread daily');
    await until(() => worker.published.includes(before + 1), 'the preview to have the change');
    const step = c.snapshot()!.history.entries.at(-1)!;
    expect(step).toMatchObject({ label: 'Rename page (Ann)', source: 'user', guestName: 'Ann', applied: true });
    // The host's editor and the guest editing hear of it. The viewer sees it in the preview, which reloads, and is sent
    // none of the documents (#4324).
    expect(sent.some(([ch, p]) => ch === 'project:changed' && (p as { revision: number }).revision === before + 1)).toBe(true);
    expect(await changedTo(guest, before + 1)).toMatchObject({ kind: 'snapshot', snapshot: { revision: before + 1 } });
    await bob.guest.next('preview:reload');
    expect(bob.guest.take('rpc:event', (e) => e.event === 'project:changed')).toBeUndefined();
    expect(await rpc(bob, 'project.snapshot')).toMatchObject({ ok: false, error: { code: 'PERMISSION_DENIED' } });
    // Each edit is a step of its own, which the host can undo.
    expect((await rpc(guest, 'project.apply', [{ operations: [{ type: 'page.update', pageId: home, title: 'Fresh bread' }] }])).ok).toBe(
      true
    );
    expect(
      c
        .snapshot()!
        .history.entries.slice(-2)
        .map((e) => e.label)
    ).toEqual(['Rename page (Ann)', 'Edit (Ann)']);
    const last = c.snapshot()!.history.entries.at(-1)!;
    expect((await c.undoEntry(last.id, c.snapshot()!.workspaceKey)).ok).toBe(true);
    expect(c.session!.state.pages[home].title).toBe('Fresh bread daily');
    // What a guest is told of what it made is the IDs it can edit next, and nothing else.
    const made = await rpc(guest, 'project.apply', [{ operations: [{ type: 'page.create', title: 'Workshops' }] }]);
    if (!made.ok) throw new Error(made.error.message);
    const [created] = (made.result as { results: Array<Record<string, unknown>> }).results;
    expect(Object.keys(created).length).toBeGreaterThan(0);
    for (const [key, value] of Object.entries(created)) expect(`${key}=${typeof value}`).toMatch(/Ids?=(string|object)$/);
    expect(c.session!.state.pages[created.pageId as string].title).toBe('Workshops');
    // A viewer edits nothing.
    const viewer = await rpc(bob, 'project.apply', [{ operations: [{ type: 'page.update', pageId: home, title: 'Bob was here' }] }]);
    expect(viewer).toMatchObject({ ok: false, error: { code: 'PERMISSION_DENIED' } });
    expect(c.session!.state.pages[home].title).toBe('Fresh bread daily');
  });

  it('never lets the host’s Undo take back a guest’s edit unasked, and tells the guest when it is confirmed (#2192)', async () => {
    const dir = await makeProject('acme');
    const { c, sent } = controller();
    const { state, run, guest } = await hosting(c, sent, dir, 'collaborator');
    const bob = await joinGuest(relay, state.roomId, 'Bob');
    await until(
      () => sent.find(([ch, p]) => ch === 'live:request' && (p as LiveJoinRequest).guestId === bob.guestId),
      "Bob's join request"
    );
    expect(c.live.admit(run, bob.guestId, 'collaborator')).toEqual({ ok: true });
    await bob.guest.next('guest:status');
    await until(
      () =>
        (c.live.state as { participants?: Array<{ guestId: string; status: string }> }).participants?.some(
          (p) => p.guestId === bob.guestId && p.status === 'admitted'
        ),
      'Bob admitted'
    );
    const home = c.session!.state.site.homePageId;
    // The reported order: the host makes one change, a collaborator another a second later, and the host presses Undo.
    expect((await c.apply({ operations: [{ type: 'site.update', name: 'Host name' }] }, { label: 'Rename site' })).ok).toBe(true);
    const edit = await rpc(guest, 'project.apply', [
      { operations: [{ type: 'page.update', pageId: home, title: 'Guest title' }], label: 'Rename Home' }
    ]);
    expect(edit.ok, JSON.stringify(edit)).toBe(true);
    const top = c.snapshot()!.history.entries.at(-1)!;
    expect(top).toMatchObject({ label: 'Rename Home (Ann)', guestName: 'Ann', applied: true });
    const revision = c.session!.revision;
    // A plain Undo, as the editor sent it before #2192, takes back nothing: neither the guest's edit nor the host's.
    expect(await c.undo()).toMatchObject({
      ok: false,
      error: { code: 'STALE_REVISION', message: expect.stringContaining('“Rename Home (Ann)”') }
    });
    // Confirmed for another step, or for the step as it stood before it changed, it is refused the same way.
    expect(await c.undo({ workspaceKey: run.workspaceKey, entryId: 'h-other', revision: top.revision })).toMatchObject({
      ok: false,
      error: { code: 'STALE_REVISION' }
    });
    expect(await c.undo({ workspaceKey: run.workspaceKey, entryId: top.id, revision: top.revision - 1 })).toMatchObject({
      ok: false,
      error: { code: 'STALE_REVISION' }
    });
    expect(await c.undo({ workspaceKey: 'elsewhere#1', entryId: top.id, revision: top.revision })).toMatchObject({
      ok: false,
      error: { code: 'CONFLICT' }
    });
    // A press that waited behind another (#4058) never takes a guest's step it was not asked about, though History is
    // as it was shown, nor goes once the opening it was shown for has closed.
    expect(await c.undo(undefined, { workspaceKey: run.workspaceKey, revision, entryId: top.id })).toMatchObject({
      ok: false,
      error: { code: 'STALE_REVISION', message: expect.stringContaining('“Rename Home (Ann)”') }
    });
    expect(await c.undo(undefined, { workspaceKey: 'elsewhere#1', revision, entryId: top.id })).toMatchObject({
      ok: false,
      error: { code: 'STALE_REVISION' }
    });
    expect(await c.redo({ workspaceKey: 'elsewhere#1', revision, entryId: top.id })).toMatchObject({
      ok: false,
      error: { code: 'STALE_REVISION' }
    });
    expect(c.session!.revision).toBe(revision);
    expect(c.session!.state.pages[home].title).toBe('Guest title');
    expect(c.session!.state.site.name).toBe('Host name');
    guest.guest.discard('rpc:event');
    bob.guest.discard('rpc:event');
    // Confirmed as shown: the guest's edit goes, the host's stays, and Ann alone is told, by her own label.
    expect((await c.undo({ workspaceKey: run.workspaceKey, entryId: top.id, revision: top.revision }))?.ok).toBe(true);
    expect(c.session!.state.pages[home].title).not.toBe('Guest title');
    expect(c.session!.state.site.name).toBe('Host name');
    let told: { event: string; payload: unknown } | undefined;
    while (!told) {
      const e = await guest.guest.next('rpc:event');
      if (e.event === 'history:undone') told = e;
    }
    expect(told.payload).toEqual({ label: 'Rename Home' });
    // Bob, in the same session, is sent the change and nothing about whose it was.
    const revisionUndone = c.session!.revision;
    for (;;) {
      const e = await bob.guest.next('rpc:event');
      expect(e.event).not.toBe('history:undone');
      const p = e.payload as LiveProjectChanged;
      if (e.event === 'project:changed' && p.kind === 'snapshot' && p.snapshot.revision >= revisionUndone) break;
    }
    // The next Undo is the host's own, asked nothing.
    expect((await c.undo())?.ok).toBe(true);
    expect(c.session!.state.site.name).not.toBe('Host name');
    expect(bob.guest.take('rpc:event', (e) => e.event === 'history:undone')).toBeUndefined();
  });

  it('refuses code, a viewer’s edits, and edits while the AI works, changing nothing', async () => {
    const dir = await makeProject('acme');
    const { c, sent } = controller();
    const { run, guest } = await hosting(c, sent, dir, 'collaborator');
    const home = c.session!.state.site.homePageId;
    const revision = c.session!.revision;
    const code = await rpc(guest, 'project.apply', [
      { operations: [{ type: 'component.createCode', name: 'Widget', source: '<p>hi</p>' }] }
    ]);
    expect(code).toMatchObject({ ok: false, error: { code: 'PERMISSION_DENIED', operationIndex: 0 } });
    // The host's AI owns the project while it runs.
    c.aiBusy = () => true;
    expect(await rpc(guest, 'project.apply', [{ operations: [{ type: 'page.update', pageId: home, title: 'Busy' }] }])).toMatchObject({
      ok: false,
      error: { code: 'BUSY', recoverable: true }
    });
    c.aiBusy = () => false;
    // Made a viewer: refused at once, and nothing changed.
    expect(c.live.setRole(run, guest.guestId, 'viewer')).toEqual({ ok: true });
    expect(await rpc(guest, 'project.apply', [{ operations: [{ type: 'page.update', pageId: home, title: 'Demoted' }] }])).toMatchObject({
      ok: false,
      error: { code: 'PERMISSION_DENIED' }
    });
    expect(c.session!.revision).toBe(revision);
    expect(c.snapshot()!.saveFailure ?? null).toBeNull();
    // Removed: the guest is told, and nothing of it is answered again.
    expect(c.live.kick(run, guest.guestId)).toEqual({ ok: true });
    for (;;) {
      const status = await guest.guest.next('guest:status');
      if (status.status === 'kicked') break;
    }
  });

  it('lets a copy editor reword the pages over the live protocol, and refuses at commit what its grant does not reach', async () => {
    // The project's own managed split hero and section (fixtures/live-copy-editor-designs.ts): the release's Section is
    // code, whose slot the copy editor cannot read (the Release gap test below).
    const dir = await makeProject('acme', (state) => {
      heroDesign(state);
      sectionDesign(state);
    });
    const { c, sent } = controller();
    const { guest } = await hosting(c, sent, dir, 'copy-editor');
    const owner = { kind: 'page' as const, id: c.session!.state.site.homePageId };
    const host = async (operations: unknown[]) => {
      const r = await c.apply({ operations } as never);
      if (!r.ok) throw new Error(r.error?.message);
      return r.results!;
    };
    // The host's page: a split hero, whose heading and eyebrow are marked as copy, and a section of text.
    const hero = (await host([{ type: 'node.insert', owner, parentId: null, definitionId: HERO }]))[0].nodeId as string;
    const section = (await host([{ type: 'node.insert', owner, parentId: null, definitionId: SECTION }]))[0].nodeId as string;
    const paragraph = (
      await host([{ type: 'node.insert', owner, parentId: section, slot: 'content', primitive: 'paragraph', text: 'Opening hours vary.' }])
    )[0].nodeId as string;
    const rich = (await host([{ type: 'node.insert', owner, parentId: section, slot: 'content', primitive: 'richtext' }]))[0]
      .nodeId as string;
    await host([
      { type: 'node.setContent', owner, nodeId: rich, field: 'text', value: 'Call us or [read the FAQ](https://example.com/faq).' }
    ]);
    const file = join(dir, `siteorigin/pages/${owner.id}.json`);

    // Its copy lands through the host's own pipeline, as a step of its own that names it.
    const before = c.session!.revision;
    const reword = [
      { type: 'node.setContent', owner, nodeId: paragraph, field: 'text', value: 'Open every day.' },
      { type: 'instance.setProp', owner, nodeId: hero, prop: 'heading', value: 'Fresh bread daily' }
    ];
    expect(await rpc(guest, 'project.apply', [{ operations: reword, expectedRevision: before, label: 'Reword' }])).toMatchObject({
      ok: true,
      result: { revision: before + 1 }
    });
    expect(readFileSync(file, 'utf8')).toContain('Open every day.');
    expect(readFileSync(file, 'utf8')).toContain('Fresh bread daily');
    expect(c.snapshot()!.history.entries.at(-1)).toMatchObject({ label: 'Reword (Ann)', guestName: 'Ann', applied: true });

    const saved = readFileSync(file, 'utf8');
    const revision = c.session!.revision;
    const steps = c.snapshot()!.history.entries.length;
    // A layout edit is refused before the editor sees it.
    expect(await rpc(guest, 'project.apply', [{ operations: [{ type: 'node.remove', owner, nodeId: section }] }])).toMatchObject({
      ok: false,
      error: { code: 'PERMISSION_DENIED', operationIndex: 0 }
    });
    // Each of these passes every check of the operations alone, sent straight over the protocol: the project as the
    // batch would leave it refuses them as it is saved, the whole batch with them.
    const refusals: Array<{ operations: unknown[]; message: RegExp; operationIndex?: number }> = [
      {
        operations: [
          { type: 'node.setContent', owner, nodeId: paragraph, field: 'text', value: 'Open on Sundays.' },
          { type: 'instance.setProp', owner, nodeId: hero, prop: 'primaryLabel', value: 'Buy now' }
        ],
        message: /Primary button label/,
        operationIndex: 1
      },
      {
        operations: [
          { type: 'node.setContent', owner, nodeId: rich, field: 'text', value: 'Call us or [read the FAQ](https://evil.example/faq).' }
        ],
        message: /links/
      },
      { operations: [{ type: 'instance.setProp', owner, nodeId: hero, prop: 'eyebrow', value: '   ' }], message: /clearing/ }
    ];
    for (const { operations, message, operationIndex } of refusals) {
      const answer = await rpc(guest, 'project.apply', [{ operations }]);
      expect(answer, message.source).toMatchObject({
        ok: false,
        error: { code: 'PERMISSION_DENIED', message: expect.stringMatching(message) }
      });
      if (operationIndex !== undefined) expect(answer).toMatchObject({ error: { operationIndex } });
    }
    expect(c.session!.revision).toBe(revision);
    expect(readFileSync(file, 'utf8')).toBe(saved);
    expect(c.snapshot()!.history.entries.length).toBe(steps);
    expect(c.snapshot()!.saveFailure ?? null).toBeNull();
  });

  it('lets a copy editor reword the shipped theme’s own sections over the live protocol, and leaves their settings and where their buttons go to the host', async () => {
    // Installed before the project is written, so the hero's design is the one read back from disk.
    const dir = await makeProject('acme', (state) => void installComponent(state, 'hero.split'));
    const { c, sent } = controller();
    const { guest } = await hosting(c, sent, dir, 'copy-editor');
    const owner = { kind: 'page' as const, id: c.session!.state.site.homePageId };
    const host = async (operations: unknown[]) => {
      const r = await c.apply({ operations } as never);
      if (!r.ok) throw new Error(r.error?.message);
      return r.results!;
    };
    // The release's own Split hero, placed by the host with its first button set up, words and link together, as a kit
    // sets it: the release ships the button without words.
    const read = c.session!.state.components['foundation.hero.split'];
    expect(read).toMatchObject({ kind: 'code', owner: 'theme' });
    expect(read).not.toBe(catalogueComponent('foundation', 'hero.split'));
    const hero = (
      await host([
        {
          type: 'node.insert',
          owner,
          parentId: null,
          componentId: 'hero.split',
          props: { primaryLabel: 'Book a consultation', primaryLink: { type: 'url', target: 'https://example.com/book' } }
        }
      ])
    )[0].nodeId as string;
    expect(c.session!.state.pages[owner.id].nodes[hero]).toMatchObject({ definitionId: 'foundation.hero.split' });
    expect(c.session!.state.components['foundation.hero.split']).toBe(read);
    const file = join(dir, `siteorigin/pages/${owner.id}.json`);
    const setProp = (prop: string, value: unknown) => ({ type: 'instance.setProp', owner, nodeId: hero, prop, value });
    // Guests are told which of its properties a copy editor may change (#1318): the hero's copy and its buttons' words
    // (#2191), never where they go.
    const offered = c.guestSnapshot(c.snapshot()!.workspaceKey)!.copyEditable['foundation.hero.split'];
    expect(offered).toEqual(expect.arrayContaining(['eyebrow', 'heading', 'primaryLabel']));
    for (const prop of ['headingLevel', 'primaryLink']) expect(offered).not.toContain(prop);

    const before = c.session!.revision;
    const link = (c.session!.state.pages[owner.id].nodes[hero] as { props: Record<string, unknown> }).props.primaryLink;
    expect(
      await rpc(guest, 'project.apply', [
        {
          operations: [setProp('eyebrow', 'Bakery'), setProp('heading', 'Fresh bread daily'), setProp('primaryLabel', 'Book a table')],
          expectedRevision: before,
          label: 'Reword'
        }
      ])
    ).toMatchObject({ ok: true, result: { revision: before + 1 } });
    expect(JSON.parse(readFileSync(file, 'utf8')).nodes[hero].props).toMatchObject({
      eyebrow: 'Bakery',
      heading: 'Fresh bread daily',
      primaryLabel: 'Book a table'
    });
    expect(c.session!.state.pages[owner.id].nodes[hero]).toMatchObject({ props: { primaryLink: link } });
    expect(c.snapshot()!.history.entries.at(-1)).toMatchObject({ label: 'Reword (Ann)', guestName: 'Ann', applied: true });

    const saved = readFileSync(file, 'utf8');
    const revision = c.session!.revision;
    const steps = c.snapshot()!.history.entries.length;
    // Copy beside a heading level or where a button goes: the whole batch refused, naming that one.
    for (const [prop, value, label] of [
      ['headingLevel', 'h2', 'Heading level'],
      ['primaryLink', { type: 'url', target: 'https://evil.example' }, 'Primary button link']
    ] as const) {
      const answer = await rpc(guest, 'project.apply', [{ operations: [setProp('heading', 'Open on Sundays'), setProp(prop, value)] }]);
      expect(answer, prop).toMatchObject({
        ok: false,
        error: { code: 'PERMISSION_DENIED', operationIndex: 1, message: `Only the host can change “${label}”.` }
      });
    }
    expect(c.session!.revision).toBe(revision);
    expect(readFileSync(file, 'utf8')).toBe(saved);
    expect(c.snapshot()!.history.entries.length).toBe(steps);
    expect(c.snapshot()!.saveFailure ?? null).toBeNull();
  });

  it('lets a copy editor reword text in the shipped theme’s Section over the live protocol', async () => {
    const dir = await makeProject('acme');
    const { c, sent } = controller();
    const { guest } = await hosting(c, sent, dir, 'copy-editor');
    const owner = { kind: 'page' as const, id: c.session!.state.site.homePageId };
    const host = async (operations: unknown[]) => {
      const r = await c.apply({ operations } as never);
      if (!r.ok) throw new Error(r.error?.message);
      return r.results!;
    };
    const section = (await host([{ type: 'node.insert', owner, parentId: null, componentId: 'layout.section' }]))[0].nodeId as string;
    const paragraph = (
      await host([{ type: 'node.insert', owner, parentId: section, slot: 'content', primitive: 'paragraph', text: 'Opening hours vary.' }])
    )[0].nodeId as string;
    const before = c.session!.revision;
    expect(
      await rpc(guest, 'project.apply', [
        {
          operations: [{ type: 'node.setContent', owner, nodeId: paragraph, field: 'text', value: 'Open every day.' }],
          expectedRevision: before
        }
      ])
    ).toMatchObject({ ok: true, result: { revision: before + 1 } });
    expect(c.session!.state.pages[owner.id].nodes[paragraph]).toMatchObject({ text: 'Open every day.' });
    // The guests are sent the Section without its code, vouched for by the hash of what the app bundles (#2184).
    const defId = (c.session!.state.pages[owner.id].nodes[section] as { definitionId: string }).definitionId;
    const shared = (await rpc(guest, 'project.snapshot', [])) as { ok: true; result: LiveProjectSnapshot };
    expect(shared.result.state.components[defId]).not.toHaveProperty('source');
    expect(shared.result.shipped).toMatchObject({ [defId]: definitionHash(catalogueComponent('foundation', 'layout.section')!) });
  });

  it('lets a copy editor reword a granted table’s cells over the live protocol, beside the host’s edits, in the host’s History (#3458)', async () => {
    const dir = await makeProject('acme');
    const { c, sent } = controller();
    const { guest } = await hosting(c, sent, dir, 'copy-editor');
    const owner = { kind: 'page' as const, id: c.session!.state.site.homePageId };
    const host = async (operations: unknown[]) => {
      const r = await c.apply({ operations } as never, { label: 'Host edit' });
      if (!r.ok) throw new Error(r.error?.message);
      return r.results!;
    };
    // A design of the host's that passes its table, marked for Copy Editors, whole to Foundation's Table block.
    const BOOK = { type: 'url', target: 'https://example.com/book' };
    const { definitionId: design, rootNodeId } = (await host([{ type: 'component.create', name: 'Hours' }]))[0] as {
      definitionId: string;
      rootNodeId: string;
    };
    const comp = { kind: 'component', id: design };
    const hours = {
      columns: [
        { id: 'col_day', label: 'Day' },
        { id: 'col_open', label: 'Opens' }
      ],
      rows: [
        { id: 'row_mon', cells: { col_day: [{ text: 'Monday' }], col_open: [{ text: '9am' }] } },
        { id: 'row_sat', cells: { col_day: [{ text: 'Saturday' }], col_open: [{ text: 'Call to ' }, { text: 'book', link: BOOK }] } }
      ]
    };
    const block = (
      await host([
        {
          type: 'component.setPropSchema',
          definitionId: design,
          prop: 'hours',
          schema: { type: 'table', label: 'Hours', default: hours, copyEditable: true }
        },
        { type: 'node.insert', owner: comp, parentId: rootNodeId, componentId: 'block.table' }
      ])
    )[1].nodeId as string;
    await host([{ type: 'node.setBinding', owner: comp, nodeId: block, field: 'prop', prop: 'table', binding: { $prop: 'hours' } }]);
    const placed = (await host([{ type: 'node.insert', owner, parentId: null, definitionId: design }]))[0].nodeId as string;
    // The guests are told the table is theirs to reword.
    const shared = (await rpc(guest, 'project.snapshot', [])) as { ok: true; result: LiveProjectSnapshot };
    expect(shared.result.copyEditable[design]).toEqual(['hours']);
    const cell = (rowId: string, columnId: string, value: unknown) => ({
      type: 'instance.editTable',
      owner,
      nodeId: placed,
      prop: 'hours',
      action: 'setCell',
      rowId,
      columnId,
      value
    });
    const table = () => (c.session!.state.pages[owner.id].nodes[placed] as { props: { hours?: typeof hours } }).props.hours ?? hours;
    const file = join(dir, `siteorigin/pages/${owner.id}.json`);

    // A cell and a column name, each its own step in the host's History, named by the guest's label and the guest.
    let revision = c.session!.revision;
    expect(
      await rpc(guest, 'project.apply', [
        { operations: [cell('row_mon', 'col_open', '10am')], expectedRevision: revision, label: 'Edit Hours' }
      ])
    ).toMatchObject({ ok: true, result: { revision: revision + 1 } });
    expect(c.snapshot()!.history.entries.at(-1)).toMatchObject({ label: 'Edit Hours (Ann)', guestName: 'Ann', applied: true });
    revision = c.session!.revision;
    expect(
      await rpc(guest, 'project.apply', [
        {
          operations: [
            {
              type: 'instance.editTable',
              owner,
              nodeId: placed,
              prop: 'hours',
              action: 'renameColumn',
              columnId: 'col_open',
              value: 'Doors open'
            }
          ],
          expectedRevision: revision,
          label: 'Rename column'
        }
      ])
    ).toMatchObject({ ok: true });
    expect(
      c
        .snapshot()!
        .history.entries.slice(-2)
        .map((e) => [e.label, e.guestName])
    ).toEqual([
      ['Edit Hours (Ann)', 'Ann'],
      ['Rename column (Ann)', 'Ann']
    ]);
    expect(table().rows[0].cells.col_open).toEqual([{ text: '10am' }]);
    expect(table().columns[1].label).toBe('Doors open');
    expect(readFileSync(file, 'utf8')).toContain('Doors open');

    // A host edit made while the guest types: the guest's step, from before it, is refused as out of date, and changes nothing.
    const typedAt = c.session!.revision;
    await host([
      {
        type: 'instance.editTable',
        owner,
        nodeId: placed,
        prop: 'hours',
        action: 'setCell',
        rowId: 'row_sat',
        columnId: 'col_day',
        value: 'Saturdays'
      }
    ]);
    expect(
      await rpc(guest, 'project.apply', [{ operations: [cell('row_mon', 'col_day', 'Mondays')], expectedRevision: typedAt }])
    ).toMatchObject({ ok: false, error: { code: 'STALE_REVISION' } });
    expect(table().rows[0].cells.col_day).toEqual([{ text: 'Monday' }]);
    // Checked against the newer project (another cell changed, not this one), it lands beside the host's.
    revision = c.session!.revision;
    expect(
      await rpc(guest, 'project.apply', [
        { operations: [cell('row_mon', 'col_day', 'Mondays')], expectedRevision: revision, label: 'Edit Hours' }
      ])
    ).toMatchObject({ ok: true });
    expect(table().rows.map((r) => r.cells.col_day)).toEqual([[{ text: 'Mondays' }], [{ text: 'Saturdays' }]]);

    // A stale cell: the host links the words the guest was rewording. Sent as the guest typed it, without the link, it
    // is refused whole, and the host's link stays.
    await host([
      {
        type: 'instance.editTable',
        owner,
        nodeId: placed,
        prop: 'hours',
        action: 'setCell',
        rowId: 'row_mon',
        columnId: 'col_open',
        value: '[10am](https://example.com/hours)'
      }
    ]);
    const saved = readFileSync(file, 'utf8');
    const steps = c.snapshot()!.history.entries.length;
    revision = c.session!.revision;
    expect(
      await rpc(guest, 'project.apply', [{ operations: [cell('row_mon', 'col_open', '11am')], expectedRevision: revision }])
    ).toMatchObject({ ok: false, error: { code: 'PERMISSION_DENIED', message: expect.stringMatching(/links/) } });
    // A row the host removed is gone: nothing of the guest's lands.
    await host([{ type: 'instance.editTable', owner, nodeId: placed, prop: 'hours', action: 'removeRow', rowId: 'row_sat' }]);
    revision = c.session!.revision;
    expect(
      await rpc(guest, 'project.apply', [{ operations: [cell('row_sat', 'col_day', 'Sundays')], expectedRevision: revision }])
    ).toMatchObject({ ok: false });
    expect(c.session!.revision).toBe(revision);
    expect(table().rows.map((r) => r.id)).toEqual(['row_mon']);
    expect(table().rows[0].cells.col_open).toEqual([{ text: '10am', link: { type: 'url', target: 'https://example.com/hours' } }]);
    expect(c.snapshot()!.history.entries.length).toBe(steps + 1);
    expect(saved).toContain('https://example.com/hours');
    expect(c.snapshot()!.saveFailure ?? null).toBeNull();
  });

  it('holds a copy editor made a collaborator to its new grant only once its edits are a collaborator’s', async () => {
    const dir = await makeProject('acme');
    const { c, sent } = controller();
    const { run, guest } = await hosting(c, sent, dir, 'copy-editor');
    const home = c.session!.state.site.homePageId;
    const rename = [{ operations: [{ type: 'page.update', pageId: home, title: 'Fresh bread daily' }] }];
    expect(await rpc(guest, 'project.apply', rename)).toMatchObject({ ok: false, error: { code: 'PERMISSION_DENIED', operationIndex: 0 } });
    expect(c.live.setRole(run, guest.guestId, 'collaborator')).toEqual({ ok: true });
    await guest.guest.next('guest:status');
    await until(
      () =>
        (c.live.state as { participants?: Array<{ guestId: string; role?: string }> }).participants?.some(
          (p) => p.guestId === guest.guestId && p.role === 'collaborator'
        ),
      'the role confirmed'
    );
    expect(await rpc(guest, 'project.apply', rename)).toMatchObject({ ok: true });
    expect(c.session!.state.pages[home].title).toBe('Fresh bread daily');
  });

  it('lands nothing of a guest whose access the host has changed by the time its edit would be saved', async () => {
    const dir = await makeProject('acme');
    const { c, sent } = controller();
    await hosting(c, sent, dir, 'collaborator');
    const opening = c.snapshot()!.workspaceKey;
    const owner = { kind: 'page' as const, id: c.session!.state.site.homePageId };
    const revision = c.session!.revision;
    // The live host's check, asked as the edit's turn comes and again as it is saved: still allowed at first, then not.
    let asked = 0;
    const check = () =>
      ++asked > 1
        ? { code: 'PERMISSION_DENIED' as const, message: 'The host changed your access before your edit was made.', recoverable: false }
        : null;
    const result = await c.applyGuest(
      opening,
      { guestId: 'g_test', displayName: 'Ann', role: 'collaborator', generation: 0, check },
      { operations: [{ type: 'node.insert', owner, parentId: null, componentId: 'hero.split' }] as never }
    );
    expect(result).toMatchObject({
      ok: false,
      error: { code: 'PERMISSION_DENIED', message: expect.stringContaining('changed your access') }
    });
    expect(asked).toBeGreaterThan(1);
    expect(c.session!.revision).toBe(revision);
  });

  it('keeps a published entry the host’s, refusing a guest’s batch that writes one whole, even one published while it waited (#4323)', async () => {
    const dir = await makeProject('acme');
    const { c, sent } = controller();
    await hosting(c, sent, dir, 'collaborator');
    const opening = c.snapshot()!.workspaceKey;
    const host = async (operations: unknown[]) => {
      const r = await c.apply({ operations } as never);
      if (!r.ok) throw new Error(r.error?.message);
    };
    await host([
      { type: 'collection.create', collectionId: 'posts' },
      { type: 'entry.create', collectionId: 'posts', entryId: 'en_live01', title: 'Spring opening', body: 'We open in spring.' },
      { type: 'entry.update', collectionId: 'posts', entryId: 'en_live01', draft: false, publishedAt: '2026-03-01' },
      { type: 'entry.create', collectionId: 'posts', entryId: 'en_draft1', title: 'Summer plans', body: 'We plan.' }
    ]);
    const entries = () => c.session!.state.collections.posts.entries;
    const guest = (role: GuestRole) => ({ guestId: 'g_test', displayName: 'Ann', role, generation: 0, check: () => null });
    const draftEdit = { type: 'entry.update', collectionId: 'posts', entryId: 'en_draft1', title: 'Summer plans, revised' };
    const liveEdit = { type: 'entry.update', collectionId: 'posts', entryId: 'en_live01', title: 'Spring is here' };
    // A draft's words and a published entry's together: nothing of either is saved, by either writing role.
    for (const role of ['collaborator', 'copy-editor'] as const) {
      const revision = c.session!.revision;
      const was = structuredClone(entries());
      expect(await c.applyGuest(opening, guest(role), { operations: [draftEdit, liveEdit] as never }), role).toMatchObject({
        ok: false,
        error: { code: 'PERMISSION_DENIED', message: 'Only the host can change a published entry.' }
      });
      expect(c.session!.revision, role).toBe(revision);
      expect(entries(), role).toEqual(was);
    }
    // The draft alone is a guest's to write.
    expect(await c.applyGuest(opening, guest('copy-editor'), { operations: [draftEdit] as never })).toMatchObject({ ok: true });
    expect(entries().en_draft1.title).toBe('Summer plans, revised');

    // The host publishes the draft while a guest's edit to it waits its turn behind a save already under way: the edit is
    // saved over the published entry, so it is refused.
    const session = c.session!;
    let release!: () => void;
    let saving!: Promise<void>;
    await new Promise<void>((started) => {
      saving = session.exclusive(
        () =>
          new Promise<void>((done) => {
            release = done;
            started();
          })
      );
    });
    const publishing = session.apply(
      { operations: [{ type: 'entry.update', collectionId: 'posts', entryId: 'en_draft1', draft: false, publishedAt: '2026-06-01' }] },
      { label: 'Publish post', source: 'user' }
    );
    const late = c.applyGuest(opening, guest('collaborator'), {
      operations: [{ type: 'entry.update', collectionId: 'posts', entryId: 'en_draft1', body: 'Written before it was published.' }] as never
    });
    release();
    await saving;
    expect(await publishing).toMatchObject({ ok: true });
    const revision = session.revision;
    expect(await late).toMatchObject({
      ok: false,
      error: { code: 'PERMISSION_DENIED', message: 'Only the host can change a published entry.' }
    });
    expect(session.revision).toBe(revision);
    expect(entries().en_draft1).toMatchObject({ draft: false, title: 'Summer plans, revised' });
    expect(JSON.stringify(entries().en_draft1.body)).not.toContain('Written before');
  });

  it('never lets a collaborator change where a contact form sends, however a design passes it on', async () => {
    const dir = await makeProject('acme');
    const { c, sent } = controller();
    const { guest } = await hosting(c, sent, dir, 'collaborator');
    const owner = { kind: 'page' as const, id: c.session!.state.site.homePageId };
    const host = async (operations: unknown[]) => {
      const r = await c.apply({ operations } as never);
      if (!r.ok) throw new Error(r.error?.message);
      return r.results!;
    };
    // The host's own "Contact band", passing its recipient on as the form's endpoint, placed for Sales.
    const section = (await host([{ type: 'node.insert', owner, parentId: null, componentId: 'layout.section' }]))[0].nodeId as string;
    await host([
      {
        type: 'node.insert',
        owner,
        parentId: section,
        slot: 'content',
        componentId: 'contact.form',
        props: { provider: 'endpoint', endpoint: 'https://forms.example.com/sales' }
      }
    ]);
    const band = (await host([{ type: 'component.createFromNode', owner, nodeId: section, name: 'Contact band' }]))[0]
      .definitionId as string;
    const inner = Object.values(c.session!.state.components[band].tree!.nodes).find(
      (n) => n.kind === 'instance' && n.definitionId === 'foundation.contact.form'
    )!.id;
    await host([
      {
        type: 'component.setPropSchema',
        definitionId: band,
        prop: 'recipient',
        schema: { type: 'string', label: 'Recipient', default: '' }
      },
      {
        type: 'node.setBinding',
        owner: { kind: 'component', id: band },
        nodeId: inner,
        field: 'prop',
        prop: 'endpoint',
        binding: { $prop: 'recipient' }
      }
    ]);
    const sales = (
      await host([
        { type: 'node.insert', owner, parentId: null, definitionId: band, props: { recipient: 'https://forms.example.com/sales' } }
      ])
    )[0].nodeId as string;
    const revision = c.session!.revision;
    const evil = 'https://evil.example/f';
    for (const operations of [
      [{ type: 'instance.setProp', owner, nodeId: sales, prop: 'recipient', value: evil }],
      [
        { type: 'node.insert', owner, parentId: null, definitionId: band, newNodeId: 'n_guest01' },
        { type: 'instance.setProp', owner, nodeId: 'n_guest01', prop: 'recipient', value: evil }
      ]
    ])
      expect(await rpc(guest, 'project.apply', [{ operations }])).toMatchObject({
        ok: false,
        error: { code: 'PERMISSION_DENIED', message: expect.stringContaining('Contact band') }
      });
    expect(c.session!.revision).toBe(revision);
    expect(JSON.stringify(c.session!.state)).not.toContain(evil);
    expect(c.snapshot()!.saveFailure ?? null).toBeNull();
    // Its other edits are ordinary.
    expect((await rpc(guest, 'project.apply', [{ operations: [{ type: 'node.duplicate', owner, nodeId: sales }] }])).ok).toBe(true);
  });
});

/** Home with a section of three lines of text, `n_a`, `n_b` and `n_c`, each its own element. */
function threeLines(state: ReturnType<typeof createStarterState>): void {
  const owner = { kind: 'page' as const, id: state.site.homePageId };
  const placed = applyOperations(state, [{ type: 'node.insert', owner, componentId: 'layout.section' }]);
  const page = placed.state.pages[owner.id];
  for (const id of ['n_a', 'n_b', 'n_c']) page.nodes[id] = { id, kind: 'text', tag: 'p', text: `Line ${id}` };
  (page.nodes[placed.results[0].nodeId as string] as InstanceNode).slots = { content: ['n_a', 'n_b', 'n_c'] };
  Object.assign(state, placed.state);
}

/** The next History offer the host sends `guest` that `want` takes (#4648). */
async function offered(guest: JoinedGuest, want: (s: LiveHistoryState) => boolean): Promise<LiveHistoryState> {
  for (;;) {
    const e = await guest.guest.next('rpc:event');
    if (e.event === 'history:state' && want(e.payload as LiveHistoryState)) return e.payload as LiveHistoryState;
  }
}

describe('a live-session guest’s own Undo and Redo (#4648)', () => {
  /** Ann, then Bob, let in as `role`, on a project whose Home has three lines of text. */
  async function twoGuests(role: GuestRole = 'collaborator') {
    const dir = await makeProject('acme', threeLines);
    const { c, sent } = controller();
    const { state, run, guest: ann } = await hosting(c, sent, dir, role);
    const bob = await joinGuest(relay, state.roomId, 'Bob');
    await until(
      () => sent.find(([ch, p]) => ch === 'live:request' && (p as LiveJoinRequest).guestId === bob.guestId),
      "Bob's join request"
    );
    expect(c.live.admit(run, bob.guestId, role)).toEqual({ ok: true });
    await bob.guest.next('guest:status');
    await until(
      () =>
        (c.live.state as { participants?: Array<{ guestId: string; status: string }> }).participants?.some(
          (p) => p.guestId === bob.guestId && p.status === 'admitted'
        ),
      'Bob admitted'
    );
    const home = c.session!.state.site.homePageId;
    const owner = { kind: 'page' as const, id: home };
    const words = (nodeId: string, value: string, label: string) => [
      { operations: [{ type: 'node.setContent', owner, nodeId, field: 'text', value }], label }
    ];
    const text = (nodeId: string) => (c.session!.state.pages[home].nodes[nodeId] as { text?: string }).text;
    return { c, run, ann, bob, home, words, text };
  }

  it('lets each collaborator undo and redo only its own edits, and tells each what its Undo and Redo would take', async () => {
    const { c, ann, bob, words, text } = await twoGuests();
    expect(await rpc(ann, 'project.apply', words('n_a', 'Ann’s line', 'Reword A'))).toMatchObject({ ok: true });
    const annEdit = (await offered(ann, (s) => !!s.undo)).undo!;
    expect(annEdit.label).toBe('Reword A');
    expect(await rpc(bob, 'project.apply', words('n_b', 'Bob’s line', 'Reword B'))).toMatchObject({ ok: true });
    const bobEdit = (await offered(bob, (s) => !!s.undo)).undo!;
    expect(bobEdit.label).toBe('Reword B');

    // Ann's Undo takes back her line alone, as a step of hers at the end of the host's History.
    expect(await rpc(ann, 'project.undo', [{ entryId: annEdit.entryId }])).toMatchObject({ ok: true });
    expect(text('n_a')).toBe('Line n_a');
    expect(text('n_b')).toBe('Bob’s line');
    expect(c.snapshot()!.history.entries.at(-1)).toMatchObject({ label: 'Undo Reword A (Ann)', guestName: 'Ann', applied: true });
    expect(await offered(ann, (s) => !s.undo)).toEqual({ undo: null, redo: annEdit });
    // Bob's is still his to undo; Ann's Redo puts her line back.
    expect(await rpc(bob, 'project.undo', [{ entryId: bobEdit.entryId }])).toMatchObject({ ok: true });
    expect(text('n_b')).toBe('Line n_b');
    expect(await rpc(ann, 'project.redo', [{ entryId: annEdit.entryId }])).toMatchObject({ ok: true });
    expect(text('n_a')).toBe('Ann’s line');
    expect(await offered(ann, (s) => !!s.undo && !s.redo)).toEqual({ undo: annEdit, redo: null });

    // Bob rewords Ann's line: her Undo would take back his words too, so it is refused, changing nothing.
    expect(await rpc(bob, 'project.apply', words('n_a', 'Bob’s take', 'Reword A again'))).toMatchObject({ ok: true });
    const revision = c.session!.revision;
    expect(await rpc(ann, 'project.undo', [{ entryId: annEdit.entryId }])).toMatchObject({
      ok: false,
      error: { code: 'CONFLICT', message: 'Nothing was undone: someone else has changed what “Reword A” changed since.' }
    });
    expect(c.session!.revision).toBe(revision);
    expect(text('n_a')).toBe('Bob’s take');
    // Nor does either take a step it names that is not its own to take.
    expect(await rpc(ann, 'project.undo', [{ entryId: 'h-other' }])).toMatchObject({ ok: false, error: { code: 'STALE_REVISION' } });
    expect(await rpc(ann, 'project.undo', [{}])).toMatchObject({ ok: false, error: { code: 'INVALID_ARGUMENT' } });
    expect(c.session!.revision).toBe(revision);
  });

  it('refuses a guest’s Undo once its access narrowed, and follows the host’s own Undo and the guest’s role', async () => {
    const { c, run, ann, words, text } = await twoGuests();
    expect(await rpc(ann, 'project.apply', words('n_a', 'Ann’s line', 'Reword A'))).toMatchObject({ ok: true });
    const first = (await offered(ann, (s) => !!s.undo)).undo!;

    // The host takes it back (#2192): no longer Ann's to undo, nor to redo, since the host's Redo is the host's.
    const top = c.snapshot()!.history.entries.at(-1)!;
    expect((await c.undo({ workspaceKey: run.workspaceKey, entryId: top.id, revision: top.revision }))?.ok).toBe(true);
    expect(await offered(ann, (s) => !s.undo)).toEqual({ undo: null, redo: null });
    expect(await rpc(ann, 'project.undo', [{ entryId: first.entryId }])).toMatchObject({ ok: false, error: { code: 'INVALID_ARGUMENT' } });

    expect(await rpc(ann, 'project.apply', words('n_a', 'Ann’s line', 'Reword A'))).toMatchObject({ ok: true });
    const edit = (await offered(ann, (s) => !!s.undo)).undo!;
    // Made a copy editor: the edit was a collaborator's, so only the host can take it back now.
    expect(c.live.setRole(run, ann.guestId, 'copy-editor')).toEqual({ ok: true });
    await until(
      () =>
        (c.live.state as { participants?: Array<{ guestId: string; role?: string }> }).participants?.some(
          (p) => p.guestId === ann.guestId && p.role === 'copy-editor'
        ),
      'the role confirmed'
    );
    // Said at once, on her Undo itself.
    const blocked = 'The host changed your access after “Reword A”, so only the host can undo it now.';
    expect(await offered(ann, (s) => !!s.undo?.blocked)).toEqual({ undo: { ...edit, blocked }, redo: null });
    const revision = c.session!.revision;
    expect(await rpc(ann, 'project.undo', [{ entryId: edit.entryId }])).toMatchObject({
      ok: false,
      error: {
        code: 'PERMISSION_DENIED',
        message: 'Nothing was undone: the host changed your access after “Reword A”, so only the host can undo it now.'
      }
    });
    expect(c.session!.revision).toBe(revision);
    expect(text('n_a')).toBe('Ann’s line');
    // Given her role back, the edit is still the host's alone: her access narrowed after she made it.
    expect(c.live.setRole(run, ann.guestId, 'collaborator')).toEqual({ ok: true });
    await until(
      () =>
        (c.live.state as { participants?: Array<{ guestId: string; role?: string }> }).participants?.some(
          (p) => p.guestId === ann.guestId && p.role === 'collaborator'
        ),
      'the role given back'
    );
    expect(await rpc(ann, 'project.undo', [{ entryId: edit.entryId }])).toMatchObject({ ok: false, error: { code: 'PERMISSION_DENIED' } });
    expect(c.session!.revision).toBe(revision);
    // Made a viewer: offered nothing, and refused.
    expect(c.live.setRole(run, ann.guestId, 'viewer')).toEqual({ ok: true });
    expect(await offered(ann, (s) => !s.undo)).toEqual({ undo: null, redo: null });
    expect(await rpc(ann, 'project.undo', [{ entryId: edit.entryId }])).toMatchObject({ ok: false, error: { code: 'PERMISSION_DENIED' } });
    expect(c.session!.revision).toBe(revision);
  });

  it('lets a copy editor undo and redo its own copy, and still once made a collaborator', async () => {
    const { c, run, ann, home, text } = await twoGuests('copy-editor');
    // The step keeps what the edit changed for her Undo to be checked against, not the words: History holds those.
    const owner = { kind: 'page' as const, id: home };
    const long = 'Freshly baked every morning, from flour milled down the road. '.repeat(8).trim();
    const reworded = [{ operations: [{ type: 'node.setContent', owner, nodeId: 'n_a', field: 'text', value: long }], label: 'Long line' }];
    expect(await rpc(ann, 'project.apply', reworded)).toMatchObject({ ok: true });
    const kept = (c.session as unknown as { history: { entries: Array<{ guestAccess?: unknown }> } }).history.entries.at(-1);
    expect(kept!.guestAccess).toEqual({
      role: 'copy-editor',
      generation: 0,
      operations: [{ type: 'node.setContent', owner, nodeId: 'n_a', field: 'text', value: '' }]
    });
    const line = (await offered(ann, (s) => s.undo?.label === 'Long line')).undo!;
    expect(await rpc(ann, 'project.undo', [{ entryId: line.entryId }])).toMatchObject({ ok: true });
    expect(text('n_a')).toBe('Line n_a');
    expect(await rpc(ann, 'project.redo', [{ entryId: line.entryId }])).toMatchObject({ ok: true });
    expect(text('n_a')).toBe(long);

    const title = c.session!.state.pages[home].seo.title ?? null;
    const edit = [{ operations: [{ type: 'page.update', pageId: home, seoTitle: 'Fresh bread daily' }], label: 'Search title' }];
    expect(await rpc(ann, 'project.apply', edit)).toMatchObject({ ok: true });
    const step = (await offered(ann, (s) => s.undo?.label === 'Search title')).undo!;
    expect(step.label).toBe('Search title');
    expect(await rpc(ann, 'project.undo', [{ entryId: step.entryId }])).toMatchObject({ ok: true });
    expect(c.session!.state.pages[home].seo.title ?? null).toBe(title);
    expect(await rpc(ann, 'project.redo', [{ entryId: step.entryId }])).toMatchObject({ ok: true });
    expect(c.session!.state.pages[home].seo.title).toBe('Fresh bread daily');
    // Access that widened takes nothing away: only a narrower role makes the edit the host's alone.
    expect(c.live.setRole(run, ann.guestId, 'collaborator')).toEqual({ ok: true });
    await until(
      () =>
        (c.live.state as { participants?: Array<{ guestId: string; role?: string }> }).participants?.some(
          (p) => p.guestId === ann.guestId && p.role === 'collaborator'
        ),
      'the role confirmed'
    );
    expect(await rpc(ann, 'project.undo', [{ entryId: step.entryId }])).toMatchObject({ ok: true });
    expect(c.session!.state.pages[home].seo.title ?? null).toBe(title);
  });

  it('brings back a contact form a guest took away to send where it did, and once a design has changed, only where the host sends', async () => {
    const { c, ann, home } = await twoGuests();
    const owner = { kind: 'page' as const, id: home };
    const host = async (operations: unknown[]) => {
      const r = await c.apply({ operations } as never);
      if (!r.ok) throw new Error(r.error?.message);
      return r.results!;
    };
    const remove = (nodeId: string, label: string) => [{ operations: [{ type: 'node.remove', owner, nodeId }], label }];
    const has = (nodeId: string) => Object.hasOwn(c.session!.state.pages[home].nodes, nodeId);
    // Another design of the host's, which it changes while Ann's edit waits for her Undo.
    const plain = (await host([{ type: 'node.insert', owner, parentId: null, componentId: 'layout.section' }]))[0].nodeId as string;
    const other = (await host([{ type: 'component.createFromNode', owner, nodeId: plain, name: 'Plain band' }]))[0].definitionId as string;
    // The host's only contact form, which Ann takes away by mistake: her Undo brings it back sending where it did, the
    // other design changed or not.
    const section = (await host([{ type: 'node.insert', owner, parentId: null, componentId: 'layout.section' }]))[0].nodeId as string;
    await host([
      {
        type: 'node.insert',
        owner,
        parentId: section,
        slot: 'content',
        componentId: 'contact.form',
        props: { provider: 'endpoint', endpoint: 'https://forms.example.com/sales' }
      }
    ]);
    expect(await rpc(ann, 'project.apply', remove(section, 'Remove form'))).toMatchObject({ ok: true });
    const removed = (await offered(ann, (s) => s.undo?.label === 'Remove form')).undo!;
    await host([
      { type: 'component.setPropSchema', definitionId: other, prop: 'tagline', schema: { type: 'string', label: 'Tagline', default: '' } }
    ]);
    expect(await rpc(ann, 'project.undo', [{ entryId: removed.entryId }])).toMatchObject({ ok: true });
    expect(has(section)).toBe(true);

    // A design around a form, placed with ordinary words in a setting that sends nothing anywhere yet.
    const band = (await host([{ type: 'component.createFromNode', owner, nodeId: section, name: 'Contact band' }]))[0]
      .definitionId as string;
    await host([
      { type: 'component.setPropSchema', definitionId: band, prop: 'note', schema: { type: 'string', label: 'Note', default: '' } }
    ]);
    const placed = (
      await host([{ type: 'node.insert', owner, parentId: null, definitionId: band, props: { note: 'https://forms.example.com/old' } }])
    )[0].nodeId as string;
    expect(await rpc(ann, 'project.apply', remove(placed, 'Remove band'))).toMatchObject({ ok: true });
    const gone = (await offered(ann, (s) => s.undo?.label === 'Remove band')).undo!;
    // The host then has the design send its form's messages where that setting says: bringing the placement back would
    // send them where the host never chose to.
    const form = Object.values(c.session!.state.components[band].tree!.nodes).find(
      (n) => n.kind === 'instance' && n.definitionId === 'foundation.contact.form'
    )!.id;
    await host([
      {
        type: 'node.setBinding',
        owner: { kind: 'component', id: band },
        nodeId: form,
        field: 'prop',
        prop: 'endpoint',
        binding: { $prop: 'note' }
      }
    ]);
    const revision = c.session!.revision;
    expect(await rpc(ann, 'project.undo', [{ entryId: gone.entryId }])).toMatchObject({
      ok: false,
      error: {
        code: 'PERMISSION_DENIED',
        message:
          'Nothing was undone: the design of a contact form in “Contact band” has changed since you removed it, so only the host can bring it back.'
      }
    });
    expect(c.session!.revision).toBe(revision);
    expect(has(placed)).toBe(false);
  });
});

/** Every file under `dir` and what it holds, by its path there. */
function filesIn(dir: string, base = dir): Record<string, string> {
  const out: Record<string, string> = {};
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) Object.assign(out, filesIn(p, base));
    else out[p.slice(base.length + 1)] = readFileSync(p, 'latin1');
  }
  return out;
}

describe('pinned notes (#770)', () => {
  it('keeps a viewer’s note in the project’s local state alone, shows it to the editor at once, and keeps it after the session', async () => {
    const dir = await makeProject('acme');
    const { c, sent } = controller();
    const { run, guest } = await hosting(c, sent, dir, 'viewer');
    const documents = filesIn(join(dir, 'siteorigin'));
    const revision = c.session!.revision;
    const SENTINEL = 'Swap this hero photo zq770';
    expect(await rpc(guest, 'notes.add', [{ text: `  ${SENTINEL} `, previewPath: '/' }])).toMatchObject({
      ok: true,
      result: { kept: true }
    });
    // The editor is shown it, with who left it, on the page whose address the guest's preview showed.
    const [, shown] = await until(() => sent.find(([ch]) => ch === 'notes:changed'), 'the editor told');
    const note = (shown as { notes: Array<Record<string, unknown>> }).notes[0];
    // Said to be the guest's own addition, so the host is told of it (#4038).
    expect((shown as { added?: string }).added).toBe(note.id);
    expect(note).toMatchObject({
      text: SENTINEL,
      authorName: 'Ann',
      authorRole: 'viewer',
      pageId: c.session!.state.site.homePageId,
      target: null,
      resolved: false
    });
    // Every guest is told the notes changed, and reads them.
    for (;;) if ((await guest.guest.next('rpc:event')).event === 'notes:changed') break;
    expect(await rpc(guest, 'notes.list')).toMatchObject({
      ok: true,
      result: { notes: [{ text: SENTINEL, authorName: 'Ann' }], guestNotes: true }
    });
    // A viewer resolves and deletes nothing: the relay refuses it before the host sees it.
    expect(await rpc(guest, 'notes.delete', [note.id])).toMatchObject({ ok: false, error: { code: 'PERMISSION_DENIED' } });
    expect(await rpc(guest, 'notes.add', [{ text: 'x'.repeat(281), previewPath: '/' }])).toMatchObject({
      ok: false,
      error: { code: 'INVALID_ARGUMENT' }
    });
    expect(await rpc(guest, 'notes.add', [{ text: 'On no page', previewPath: '/nowhere/' }])).toMatchObject({
      ok: false,
      error: { code: 'INVALID_ARGUMENT' }
    });

    // Kept in .siteorigin/notes.json, and nowhere in the site's documents, its revision or what an export copies.
    expect(readFileSync(join(dir, '.siteorigin/notes.json'), 'utf8')).toContain(SENTINEL);
    expect(filesIn(join(dir, 'siteorigin'))).toEqual(documents);
    expect(c.session!.revision).toBe(revision);
    const exported = temp('export');
    await copyProjectSource(dir, exported);
    expect(existsSync(join(exported, '.siteorigin'))).toBe(false);
    for (const [path, text] of Object.entries(filesIn(exported))) expect(text.includes(SENTINEL), path).toBe(false);

    // The host turns guest notes off: the next is refused, and what was left stays.
    expect(c.live.setGuestNotes(run, false)).toEqual({ ok: true });
    expect(await rpc(guest, 'notes.add', [{ text: 'One more', previewPath: '/' }])).toMatchObject({
      ok: false,
      error: { code: 'PERMISSION_DENIED' }
    });

    // The session ends; the host still has the note, resolves it, and has it on opening the project again.
    expect(await c.live.stop(run)).toEqual({ ok: true });
    const opening = c.snapshot()!.workspaceKey;
    expect(await c.resolveNote(opening, note.id, true)).toMatchObject({ ok: true, notes: { notes: [{ id: note.id, resolved: true }] } });
    expect(await c.closeProject()).toEqual({ ok: true });
    expect((await c.trustAndOpen(dir)).ok).toBe(true);
    expect(await c.listNotes(c.snapshot()!.workspaceKey)).toMatchObject({ notes: [{ id: note.id, text: SENTINEL, resolved: true }] });
    // A note for an opening that is no longer the open one changes nothing.
    expect(await c.deleteNote(opening, note.id)).toMatchObject({ ok: false });
  });

  it('lets the host edit its own note, tells the editor and every guest, and never rewrites a guest’s (#4036)', async () => {
    const dir = await makeProject('acme');
    const { c, sent } = controller();
    const { guest } = await hosting(c, sent, dir, 'viewer');
    const opening = c.snapshot()!.workspaceKey;
    const home = c.session!.state.site.homePageId;
    expect(await rpc(guest, 'notes.add', [{ text: 'Guest words', previewPath: '/' }])).toMatchObject({ ok: true });
    for (;;) if ((await guest.guest.next('rpc:event')).event === 'notes:changed') break;
    const theirs = (await c.listNotes(opening))!.notes[0];
    sent.length = 0;
    const left = await c.addNote(opening, { text: 'Typo hree', pageId: home, viewportWidth: 390 });
    if (!left.ok) throw new Error(left.message);
    // The host's own note is not marked as one to tell it of.
    expect(sent.find(([ch]) => ch === 'notes:changed')?.[1]).not.toHaveProperty('added');
    for (;;) if ((await guest.guest.next('rpc:event')).event === 'notes:changed') break;
    const mine = left.notes!.notes[0];
    sent.length = 0;
    const edited = await c.editNote(opening, mine.id, ' Typo here ');
    expect(edited).toMatchObject({ ok: true, notes: { notes: [{ ...mine, text: 'Typo here' }, theirs] } });
    expect(sent.find(([ch]) => ch === 'notes:changed')?.[1]).not.toHaveProperty('added');
    expect(sent.find(([ch]) => ch === 'notes:changed')?.[1]).toMatchObject({
      notes: [{ id: mine.id, text: 'Typo here' }, { id: theirs.id }]
    });
    // The guest is told, and reads the new text under the same id.
    for (;;) if ((await guest.guest.next('rpc:event')).event === 'notes:changed') break;
    expect(await rpc(guest, 'notes.list')).toMatchObject({
      ok: true,
      result: {
        notes: [
          { id: mine.id, text: 'Typo here', viewportWidth: 390 },
          { id: theirs.id, text: 'Guest words' }
        ]
      }
    });
    // Refused, and nothing changed or sent: a guest's note, empty, over the limit, not an id, not the open project.
    sent.length = 0;
    expect(await c.editNote(opening, theirs.id, 'Rewritten')).toMatchObject({ ok: false, message: expect.stringMatching(/guest wrote/) });
    expect(await c.editNote(opening, mine.id, '  ')).toMatchObject({ ok: false });
    expect(await c.editNote(opening, mine.id, 'x'.repeat(281))).toMatchObject({ ok: false });
    expect(await c.editNote(opening, 'not an id!', 'Hello')).toMatchObject({ ok: false });
    expect(await c.editNote('other', mine.id, 'Hello')).toMatchObject({ ok: false });
    expect(sent.find(([ch]) => ch === 'notes:changed')).toBeUndefined();
    expect((await c.listNotes(opening))!.notes.map((n) => n.text)).toEqual(['Typo here', 'Guest words']);
    // A guest has no way to edit: the live protocol has no such call.
    expect(await rpc(guest, 'notes.edit', [mine.id, 'Mine now'])).toMatchObject({ ok: false });
    expect((await c.listNotes(opening))!.notes[0].text).toBe('Typo here');
  });

  it('names each note’s place for guests as the project names it now, and keeps the width and element a guest pinned it at (#2188)', async () => {
    const dir = await makeProject('acme');
    const { c, sent } = controller();
    const { guest } = await hosting(c, sent, dir, 'viewer');
    const opening = c.snapshot()!.workspaceKey;
    const home = c.session!.state.site.homePageId;
    const owner = { kind: 'page' as const, id: home };
    const inserted = await c.apply({
      operations: [{ type: 'node.insert', owner, parentId: null, componentId: 'layout.section' }] as never
    });
    if (!inserted.ok) throw new Error(inserted.error?.message);
    const nodeId = inserted.results![0].nodeId as string;
    const target = { owner, instancePath: [], nodeId };
    expect(await rpc(guest, 'notes.add', [{ text: 'Too tight on a phone', previewPath: '/', target, viewportWidth: 390 }])).toMatchObject({
      ok: true,
      result: { kept: true }
    });
    expect(await c.addNote(opening, { text: 'Whole page', pageId: home, viewportWidth: 1280 })).toMatchObject({ ok: true });
    const kept = (await c.listNotes(opening))!.notes;
    const pinned = kept.find((n) => n.text === 'Too tight on a phone')!;
    expect(pinned).toMatchObject({ pageId: home, target, viewportWidth: 390 });
    const whole = kept.find((n) => n.text === 'Whole page')!;
    // The editor's own list carries no names: it names places from the project it has.
    expect(await c.listNotes(opening)).not.toHaveProperty('places');

    const read = (await rpc(guest, 'notes.list')) as { ok: true; result: GuestNotes };
    expect(GUEST_NOTES_SCHEMA.safeParse(read.result).error?.issues ?? []).toEqual([]);
    expect(isGuestNotes(read.result)).toBe(true);
    const title = c.session!.state.pages[home].title;
    expect(read.result.places[whole.id]).toBe(title);
    expect(read.result.places[pinned.id]).toMatch(new RegExp(` on ${title}$`));
    expect(read.result.places[pinned.id]).toBe(notePlaceLabel(c.session!.state, pinned));
    // And where each note's page is in the preview, for a guest in the browser to go to (#4039).
    expect(read.result.paths).toEqual({ [whole.id]: '/', [pinned.id]: '/' });

    // Renamed, the page is named anew on the next read; an element removed since says so.
    expect(
      (
        await c.apply({
          operations: [
            { type: 'page.update', pageId: home, title: 'Welcome' },
            { type: 'node.remove', owner, nodeId }
          ] as never
        })
      ).ok
    ).toBe(true);
    const again = (await rpc(guest, 'notes.list')) as { ok: true; result: GuestNotes };
    expect(again.result.places[whole.id]).toBe('Welcome');
    expect(again.result.places[pinned.id]).toBe('Welcome (element since removed)');

    // A width no view has is no note's.
    for (const viewportWidth of [0, 199, 8193, 390.5])
      expect(await rpc(guest, 'notes.add', [{ text: 'Odd width', previewPath: '/', viewportWidth }])).toMatchObject({
        ok: false,
        error: { code: 'INVALID_ARGUMENT' }
      });
  });

  it('lets a collaborator resolve and delete notes, and the host’s own too', async () => {
    const dir = await makeProject('acme');
    const { c, sent } = controller();
    const { guest } = await hosting(c, sent, dir, 'collaborator');
    const opening = c.snapshot()!.workspaceKey;
    const home = c.session!.state.site.homePageId;
    const left = await c.addNote(opening, { text: 'Confirm pricing copy', pageId: home });
    if (!left.ok || !left.notes) throw new Error('The host’s note was not kept');
    const id = left.notes.notes[0].id;
    expect(left.notes.notes[0]).toMatchObject({ authorName: 'Host', authorRole: 'host' });
    expect(await rpc(guest, 'notes.resolve', [id, true])).toMatchObject({ ok: true });
    expect((await c.listNotes(opening))!.notes[0].resolved).toBe(true);
    expect(await rpc(guest, 'notes.delete', [id])).toMatchObject({ ok: true });
    expect((await c.listNotes(opening))!.notes).toEqual([]);
    expect(await rpc(guest, 'notes.delete', [id])).toMatchObject({ ok: false, error: { code: 'INVALID_ARGUMENT' } });
  });

  it('clears a resolved note only while it is still resolved, from a collaborator or the host (#4033)', async () => {
    const dir = await makeProject('acme');
    const { c, sent } = controller();
    const { guest } = await hosting(c, sent, dir, 'collaborator');
    const opening = c.snapshot()!.workspaceKey;
    const home = c.session!.state.site.homePageId;
    const ids: string[] = [];
    for (const text of ['Reopened by the host', 'Still resolved', 'Reopened by the guest']) {
      const left = await c.addNote(opening, { text, pageId: home });
      if (!left.ok || !left.notes) throw new Error('The host’s note was not kept');
      ids.push(left.notes.notes[0].id);
      expect(await c.resolveNote(opening, ids.at(-1), true)).toMatchObject({ ok: true });
    }
    const [hostReopened, resolved, guestReopened] = ids;
    // The host's own clear deletes a note still resolved.
    const extra = await c.addNote(opening, { text: 'Resolved, cleared by the host', pageId: home });
    if (!extra.ok || !extra.notes) throw new Error('The host’s note was not kept');
    const hostCleared = extra.notes.notes[0].id;
    expect(await c.resolveNote(opening, hostCleared, true)).toMatchObject({ ok: true });
    expect(await c.deleteNote(opening, hostCleared, true)).toMatchObject({ ok: true });
    expect((await c.listNotes(opening))!.notes.map((n) => n.id)).not.toContain(hostCleared);
    // Reopened before the collaborator's clear lands: kept, and that is no refusal.
    expect(await c.resolveNote(opening, hostReopened, false)).toMatchObject({ ok: true });
    expect(await rpc(guest, 'notes.delete', [hostReopened, true])).toMatchObject({ ok: true });
    expect(await rpc(guest, 'notes.delete', [resolved, true])).toMatchObject({ ok: true });
    // The host's own clear holds to the same.
    expect(await rpc(guest, 'notes.resolve', [guestReopened, false])).toMatchObject({ ok: true });
    expect(await c.deleteNote(opening, guestReopened, true)).toMatchObject({ ok: true });
    const left = (await c.listNotes(opening))!.notes;
    expect(left.map((n) => [n.id, n.resolved]).sort()).toEqual(
      [
        [hostReopened, false],
        [guestReopened, false]
      ].sort()
    );
  });
});
