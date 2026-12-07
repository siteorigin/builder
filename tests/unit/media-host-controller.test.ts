/**
 * The open project's external media hosts in the Controller (#4643): answered only for the opening the editor names,
 * and for that project's own connections; a closed chooser uploads nothing; and an upload under way is called off when
 * the project closes. Media host secrets are among those a website is searched for before it goes out.
 */
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { partOf } from './controller-parts';

const env = vi.hoisted(() => ({ userData: '' }));
vi.mock('electron', () => ({
  app: { isPackaged: false, getPath: () => env.userData, getVersion: () => '0.0.0', getAppPath: () => process.cwd() },
  BrowserWindow: class {},
  shell: { showItemInFolder: () => undefined, openPath: async () => '' },
  nativeImage: { createFromPath: () => ({ isEmpty: () => true }) },
  dialog: {},
  utilityProcess: {}
}));

const { Controller } = await import('../../src/main/controller');
const { ProjectSession } = await import('../../src/main/project/session');
const { createStarterState } = await import('@catalogue/starters');
const { createMediaHosts } = await import('../../src/main/media-hosts/service');
const { createMediaHostStore, MEDIA_HOST_CREDENTIALS_FILE } = await import('../../src/main/media-hosts/store');
const { replyOf } = await import('../../src/main/media-hosts/net');
type MediaRequest = import('../../src/main/media-hosts/net').MediaRequest;
type Coordinator = import('../../src/main/controller/media-hosts').MediaHostCoordinator;

const dirs: string[] = [];
const temp = (name: string) => {
  const d = realpathSync(mkdtempSync(join(tmpdir(), `so-media-ctl-${name}-`)));
  dirs.push(d);
  return d;
};
const controllers: Array<InstanceType<typeof Controller>> = [];
beforeEach(() => {
  env.userData = temp('userdata');
});
afterEach(async () => {
  for (const c of controllers.splice(0)) await c.close();
  dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true }));
});

/** A bucket that lists, and holds every upload until it is called off. */
function hangingBucket() {
  const puts: MediaRequest[] = [];
  const transport = async (req: MediaRequest) => {
    if (req.method === 'GET') return replyOf(200, '<ListBucketResult><IsTruncated>false</IsTruncated></ListBucketResult>');
    if (req.method === 'HEAD') return replyOf(404);
    puts.push(req);
    return new Promise<never>((_, fail) => req.signal?.addEventListener('abort', () => fail(req.signal!.reason), { once: true }));
  };
  return { puts, transport };
}

async function opened() {
  const dir = join(temp('project'), 'site');
  await (await ProjectSession.create(dir, createStarterState('blank', 'Hosted media', false))).close();
  const session = await ProjectSession.open(dir, 'this-window');
  const c = new Controller(() => null);
  c.send = (() => undefined) as typeof c.send;
  controllers.push(c);
  await partOf<{ attach(s: unknown, workspace: object, runtime: object): Promise<void> }>(c, 'lifecycle').attach(
    session,
    {},
    { state: 'error', message: 'No preview in this test.' }
  );
  const bucket = hangingBucket();
  const media = partOf<Coordinator>(c, 'media');
  media.hosts = createMediaHosts({
    store: createMediaHostStore(() => join(env.userData, MEDIA_HOST_CREDENTIALS_FILE)),
    transport: bucket.transport,
    resolve: async () => [{ address: '203.0.113.10' }],
    allowed: () => true
  });
  return { c, dir, opening: c.openingKey!, media, bucket };
}

const draft = {
  kind: 's3',
  endpoint: 'https://s3.example.com',
  region: 'us-east-1',
  bucket: 'media',
  addressing: 'path',
  accessKeyId: 'AKID',
  secretAccessKey: 'media-secret-key'
} as const;

describe('media hosts in the controller', () => {
  it('answers only the opening that asked, and never with a secret', async () => {
    const { c, opening } = await opened();
    expect(await c.mediaHostSave({ draft }, 'another-opening')).toEqual({ ok: false, message: 'No project is open.' });
    const saved = await c.mediaHostSave({ draft }, opening);
    expect(saved).toMatchObject({ ok: true, connection: { provider: 's3', bucket: 'media' } });
    expect(JSON.stringify(saved)).not.toContain('media-secret-key');
    const listed = await c.mediaHosts(opening);
    expect(listed).toMatchObject({ ok: true, connections: [{ bucket: 'media' }] });
    expect(JSON.stringify(listed)).not.toMatch(/AKID|media-secret-key/);
    expect(await c.mediaHosts('another-opening')).toMatchObject({ ok: false });
    // What a published or exported website is searched for.
    expect(await partOf<{ hostingSecretValues(): Promise<string[]> }>(c, 'hosting').hostingSecretValues()).toContain('media-secret-key');
  });

  it('uploads nothing when the chooser is closed', async () => {
    const { c, opening, media, bucket } = await opened();
    const saved = await c.mediaHostSave({ draft }, opening);
    if (!saved.ok) throw new Error(saved.message);
    media.chooseFiles = async () => null;
    expect(await c.mediaHostUpload({ id: saved.connection.id, folder: '' }, opening)).toMatchObject({ ok: false, canceled: true });
    expect(bucket.puts).toEqual([]);
  });

  it('calls off an upload under way when the project closes', async () => {
    const { c, dir, opening, bucket } = await opened();
    const saved = await c.mediaHostSave({ draft }, opening);
    if (!saved.ok) throw new Error(saved.message);
    const file = join(dir, '..', 'clip.mp4');
    writeFileSync(file, Buffer.alloc(1000, 1));
    const upload = c.mediaHostUpload({ id: saved.connection.id, folder: '', paths: [file] }, opening);
    await vi.waitFor(() => expect(bucket.puts).toHaveLength(1));
    await c.close();
    expect(await upload).toMatchObject({ ok: false, canceled: true });
    expect(bucket.puts[0].signal?.aborted).toBe(true);
  });
});
