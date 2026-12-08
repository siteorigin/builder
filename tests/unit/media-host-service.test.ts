/**
 * External media hosts end to end in the main process (#4643), over in-memory stand-ins for an S3 bucket, R2, Bunny
 * Storage and the Cloudflare and Bunny APIs: discovery that never keeps its token, a Save that proves the credentials
 * before anything is kept and never hands a secret back, addresses checked for the web alone, and folder listing (cut
 * short past its limit), folder creation, uploads of at most 100 files, replace by the same type, rename and delete.
 */
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createMediaHosts, headIs } from '../../src/main/media-hosts/service';
import { signS3Request } from '../../src/main/media-hosts/sigv4';
import { createMediaHostStore, MEDIA_HOST_CREDENTIALS_FILE } from '../../src/main/media-hosts/store';
import { readReply, replyOf, type MediaRequest, type MediaResponse } from '../../src/main/media-hosts/net';
import { MEDIA_HOST_LIST_MAX } from '../../src/shared/media-hosts';

const ACCOUNT = 'a'.repeat(32);
const TOKEN = 'cf-token-value-123';
const TOKEN_ID = 'tok123';
const BUNNY_KEY = 'bunny-account-key';
const ZONE_PASSWORD = 'zone-password-xyz';
const S3_SECRET = 'secret-key-s3';
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0x10, 0x4a, 0x46, 0x49, 0x46, 0, 1]);
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0x0d]);

const sha = (b: Buffer | string) => createHash('sha256').update(b).digest('hex');
const xmlEscape = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

async function bodyOf(req: MediaRequest): Promise<Buffer> {
  if (!req.body) return Buffer.alloc(0);
  if (Buffer.isBuffer(req.body)) return req.body;
  const chunks: Buffer[] = [];
  for await (const c of req.body.stream) chunks.push(Buffer.from(c as Buffer));
  return Buffer.concat(chunks);
}

/** The stand-in hosts, each keeping its objects by key. */
function fakeWorld() {
  const s3 = new Map<string, Buffer>();
  const r2 = new Map<string, Buffer>();
  const bunny = new Map<string, Buffer>();
  const requests: MediaRequest[] = [];

  /** Whether a request carries the signature its own parts make with this key, secret and region, as S3 checks it. */
  function signedRight(req: MediaRequest, keyId: string, secret: string, region: string): boolean {
    const h = req.headers ?? {};
    const signed = /SignedHeaders=([^,]+)/.exec(h.authorization ?? '')?.[1]?.split(';') ?? [];
    const u = new URL(req.url);
    const date = h['x-amz-date'] ?? '';
    const again = signS3Request({
      method: req.method,
      host: u.host,
      path: u.pathname,
      query: [...u.searchParams],
      headers: Object.fromEntries(signed.filter((n) => !['host', 'x-amz-date', 'x-amz-content-sha256'].includes(n)).map((n) => [n, h[n]])),
      payloadHash: h['x-amz-content-sha256'] ?? '',
      region,
      credentials: { accessKeyId: keyId, secretAccessKey: secret },
      now: new Date(
        `${date.slice(0, 4)}-${date.slice(4, 6)}-${date.slice(6, 8)}T${date.slice(9, 11)}:${date.slice(11, 13)}:${date.slice(13, 15)}Z`
      )
    });
    return again.headers.authorization === h.authorization;
  }

  /** What the next copy answers in place of its result, when a test says. */
  const copyReply: { next: MediaResponse | null } = { next: null };

  function s3Host(objects: Map<string, Buffer>, keyId: string, secret: string, region: string) {
    return async (req: MediaRequest, path: string, query: URLSearchParams): Promise<MediaResponse> => {
      const auth = req.headers?.authorization ?? '';
      if (!auth.includes(`Credential=${keyId}/`))
        return replyOf(403, '<Error><Code>InvalidAccessKeyId</Code></Error>', { 'content-type': 'application/xml' });
      if (!signedRight(req, keyId, secret, region)) return replyOf(403, '<Error><Code>SignatureDoesNotMatch</Code></Error>');
      const key = decodeURIComponent(path);
      if (req.method === 'GET' && query.get('list-type') === '2') {
        const prefix = query.get('prefix') ?? '';
        const max = Number(query.get('max-keys'));
        const under = [...objects.keys()].filter((k) => k.startsWith(prefix)).sort();
        const folders = new Set<string>();
        const files: string[] = [];
        for (const k of under) {
          const rest = k.slice(prefix.length);
          const slash = rest.indexOf('/');
          if (slash >= 0 && slash < rest.length - 1) folders.add(prefix + rest.slice(0, slash + 1));
          else if (slash === rest.length - 1 && rest.length > 1) folders.add(k);
          else files.push(k);
        }
        const entries = [...files.map((k) => ({ k, f: false })), ...[...folders].map((k) => ({ k, f: true }))];
        const shown = entries.slice(0, max);
        const xml =
          `<?xml version="1.0"?><ListBucketResult><IsTruncated>${entries.length > max}</IsTruncated>` +
          shown
            .map((e) =>
              e.f
                ? `<CommonPrefixes><Prefix>${xmlEscape(e.k)}</Prefix></CommonPrefixes>`
                : `<Contents><Key>${xmlEscape(e.k)}</Key><Size>${objects.get(e.k)!.length}</Size><LastModified>2026-01-02T03:04:05.000Z</LastModified></Contents>`
            )
            .join('') +
          '</ListBucketResult>';
        return replyOf(200, xml, { 'content-type': 'application/xml' });
      }
      if (req.method === 'HEAD')
        return objects.has(key) ? replyOf(200, '', { 'content-length': String(objects.get(key)!.length) }) : replyOf(404);
      if (req.method === 'GET') {
        const b = objects.get(key);
        if (!b) return replyOf(404, '<Error><Code>NoSuchKey</Code></Error>');
        const r = /^bytes=(\d+)-(\d*)$/.exec(req.headers?.range ?? '');
        if (!r) return { status: 200, headers: { 'content-length': String(b.length) }, body: Readable.from([b]) };
        const end = r[2] ? Math.min(Number(r[2]), b.length - 1) : b.length - 1;
        const part = b.subarray(Number(r[1]), end + 1);
        return {
          status: 206,
          headers: { 'content-length': String(part.length), 'content-range': `bytes ${r[1]}-${end}/${b.length}` },
          body: Readable.from([part])
        };
      }
      if (req.method === 'PUT' && req.headers?.['x-amz-copy-source']) {
        const from = decodeURIComponent(req.headers['x-amz-copy-source'].split('/').slice(2).join('/'));
        if (!objects.has(from)) return replyOf(404, '<Error><Code>NoSuchKey</Code></Error>');
        if (copyReply.next) {
          const r = copyReply.next;
          copyReply.next = null;
          return r;
        }
        if (req.headers['cf-copy-destination-if-none-match'] === '*' && objects.has(key))
          return replyOf(412, '<Error><Code>PreconditionFailed</Code></Error>');
        objects.set(key, objects.get(from)!);
        return replyOf(200, '<CopyObjectResult xmlns="http://s3.amazonaws.com/doc/2006-03-01/"><ETag>"e"</ETag></CopyObjectResult>');
      }
      if (req.method === 'PUT' && req.headers?.['if-none-match'] === '*' && objects.has(key)) {
        await bodyOf(req);
        return replyOf(412, '<Error><Code>PreconditionFailed</Code></Error>');
      }
      if (req.method === 'PUT') {
        const body = await bodyOf(req);
        if (req.headers?.['x-amz-content-sha256'] !== sha(body))
          return replyOf(400, '<Error><Code>XAmzContentSHA256Mismatch</Code></Error>');
        objects.set(key, body);
        return replyOf(200);
      }
      if (req.method === 'DELETE') {
        objects.delete(key);
        return replyOf(204);
      }
      return replyOf(405);
    };
  }

  const s3Bucket = s3Host(s3, 'AKIDS3', S3_SECRET, 'us-east-1');
  const r2Bucket = s3Host(r2, TOKEN_ID, sha(TOKEN), 'auto');

  async function bunnyStorage(req: MediaRequest, path: string): Promise<MediaResponse> {
    if (req.headers?.accesskey !== ZONE_PASSWORD) return replyOf(401, '{"HttpCode":401}');
    const key = decodeURIComponent(path);
    if (req.method === 'GET' && (key === '' || key.endsWith('/'))) {
      const names = new Map<string, boolean>();
      for (const k of bunny.keys()) {
        if (!k.startsWith(key)) continue;
        const rest = k.slice(key.length);
        const slash = rest.indexOf('/');
        names.set(slash >= 0 ? rest.slice(0, slash) : rest, slash >= 0);
      }
      return replyOf(
        200,
        JSON.stringify(
          [...names].map(([name, dir]) => ({
            ObjectName: name,
            IsDirectory: dir,
            Length: dir ? 0 : bunny.get(key + name)!.length,
            LastChanged: '2026-01-02T03:04:05.000'
          }))
        )
      );
    }
    if (req.method === 'GET') {
      const b = bunny.get(key);
      return b ? { status: 200, headers: { 'content-length': String(b.length) }, body: Readable.from([b]) } : replyOf(404);
    }
    if (req.method === 'PUT') {
      bunny.set(key, await bodyOf(req));
      return replyOf(201);
    }
    if (req.method === 'DELETE') {
      bunny.delete(key);
      return replyOf(200);
    }
    return replyOf(405);
  }

  const ok = (result: unknown, extra: object = {}) => replyOf(200, JSON.stringify({ success: true, result, ...extra }));
  function cloudflare(req: MediaRequest, path: string): MediaResponse {
    if (req.headers?.authorization !== `Bearer ${TOKEN}`) return replyOf(401, '{"success":false}');
    const jurisdiction = req.headers['cf-r2-jurisdiction'];
    if (path === '/client/v4/user/tokens/verify') return ok({ id: TOKEN_ID, status: 'active' });
    if (path === '/client/v4/accounts') return ok([{ id: ACCOUNT, name: 'Acme' }]);
    if (path === `/client/v4/accounts/${ACCOUNT}/r2/buckets` && jurisdiction === 'fedramp') return replyOf(403, '{"success":false}');
    if (path === `/client/v4/accounts/${ACCOUNT}/r2/buckets` && jurisdiction === 'eu') return ok({ buckets: [{ name: 'eu-media' }] });
    if (path === `/client/v4/accounts/${ACCOUNT}/r2/buckets`) return ok({ buckets: [{ name: 'media' }, { name: 'Not_DNS' }] });
    if (path === `/client/v4/accounts/${ACCOUNT}/r2/buckets/media/domains/custom`)
      return ok({ domains: [{ domain: 'cdn.acme.com', enabled: true }] });
    if (path.endsWith('/domains/managed')) return ok({ domain: 'pub-x.r2.dev', enabled: false });
    return replyOf(404, '{"success":false}');
  }

  function bunnyApi(req: MediaRequest): MediaResponse {
    if (req.headers?.accesskey !== BUNNY_KEY) return replyOf(401);
    return replyOf(
      200,
      JSON.stringify([
        {
          Name: 'zone',
          Password: ZONE_PASSWORD,
          Region: 'NY',
          PullZones: [{ Name: 'zonecdn', Hostnames: [{ Value: 'zonecdn.b-cdn.net', IsSystemHostname: true }] }]
        },
        { Name: 'gone', Password: 'x', Region: 'DE', Deleted: true }
      ])
    );
  }

  const transport = async (req: MediaRequest): Promise<MediaResponse> => {
    requests.push(req);
    const u = new URL(req.url);
    if (u.host === 's3.example.com' && u.pathname.startsWith('/media'))
      return s3Bucket(req, u.pathname.slice('/media/'.length), u.searchParams);
    if (u.host === 'media.s3.example.com') return s3Bucket(req, u.pathname.slice(1), u.searchParams);
    if (u.host === `${ACCOUNT}.r2.cloudflarestorage.com` && u.pathname.startsWith('/media'))
      return r2Bucket(req, u.pathname.slice('/media/'.length), u.searchParams);
    if (u.host === `${ACCOUNT}.eu.r2.cloudflarestorage.com` && u.pathname.startsWith('/eu-media'))
      return r2Bucket(req, u.pathname.slice('/eu-media/'.length), u.searchParams);
    if (u.host === 'ny.storage.bunnycdn.com' && u.pathname.startsWith('/zone/'))
      return bunnyStorage(req, u.pathname.slice('/zone/'.length));
    if (u.host === 'api.cloudflare.com') return cloudflare(req, u.pathname);
    if (u.host === 'api.bunny.net') return bunnyApi(req);
    throw Object.assign(new Error('getaddrinfo ENOTFOUND'), { code: 'ENOTFOUND' });
  };
  return { s3, r2, bunny, requests, transport, copyReply };
}

let dir: string;
let world: ReturnType<typeof fakeWorld>;
let hosts: ReturnType<typeof createMediaHosts>;
const owner = { projectId: 'p1', dir: '/sites/one' };
const SCOPE = 'opening-1';
const credentialFile = () => readFileSync(join(dir, MEDIA_HOST_CREDENTIALS_FILE), 'utf8');

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'so-media-service-'));
  world = fakeWorld();
  hosts = createMediaHosts({
    store: createMediaHostStore(() => join(dir, MEDIA_HOST_CREDENTIALS_FILE)),
    transport: world.transport,
    resolve: async (host) =>
      host.startsWith('lan.')
        ? [{ address: '10.0.0.7' }]
        : host.startsWith('mixed.')
          ? [{ address: '203.0.113.10' }, { address: '10.0.0.7' }]
          : [{ address: '203.0.113.10' }],
    allowed: (a) => a === '203.0.113.10'
  });
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const s3Draft = {
  kind: 's3',
  endpoint: 'https://s3.example.com',
  region: 'us-east-1',
  bucket: 'media',
  addressing: 'path',
  accessKeyId: 'AKIDS3',
  secretAccessKey: S3_SECRET,
  publicBaseUrl: 'https://cdn.example.com/media'
};

async function connectS3(draft: object = s3Draft) {
  const saved = await hosts.save(owner, SCOPE, draft);
  if (!saved.ok) throw new Error(saved.message);
  return saved.connection;
}

describe('saving a connection', () => {
  it('keeps an S3 bucket once it lists with the keys, and never hands a key back', async () => {
    const c = await connectS3();
    expect(c).toMatchObject({
      provider: 's3',
      bucket: 'media',
      endpoint: 'https://s3.example.com',
      publicBaseUrl: 'https://cdn.example.com/media/'
    });
    expect(JSON.stringify(c)).not.toMatch(/AKIDS3|secret-key-s3/);
    expect(JSON.stringify(await hosts.connections(owner))).not.toMatch(/AKIDS3|secret-key-s3/);
    expect(await hosts.values()).toEqual([S3_SECRET]);
  });

  it('keeps nothing when the host refuses the keys', async () => {
    const saved = await hosts.save(owner, SCOPE, { ...s3Draft, accessKeyId: 'WRONG' });
    expect(saved).toEqual({ ok: false, message: expect.stringMatching(/access key ID/) });
    expect(await hosts.connections(owner)).toEqual({ ok: true, connections: [] });
  });

  it('addresses a virtual-hosted bucket by its own host name', async () => {
    const c = await connectS3({ ...s3Draft, addressing: 'virtual' });
    expect(c).toMatchObject({ addressing: 'virtual' });
    expect(world.requests.at(-1)!.url).toMatch(/^https:\/\/media\.s3\.example\.com\/\?/);
  });

  it.each([
    [{ endpoint: 'http://s3.example.com' }, /https/],
    [{ endpoint: 'https://169.254.169.254' }, /local network/],
    [{ endpoint: 'https://localhost:9000' }, /local network/],
    [{ endpoint: 'https://[::1]' }, /local network/],
    [{ endpoint: 'https://s3.example.com/path' }, /without a path/],
    [{ publicBaseUrl: 'https://lan.example.com/' }, /local network/],
    [{ publicBaseUrl: 'https://mixed.example.com/' }, /local network/],
    [{ publicBaseUrl: 'http://cdn.example.com/' }, /https/],
    [{ publicBaseUrl: 'https://cdn.example.com/?x=1' }, /query/],
    [{ addressing: 'virtual', bucket: 'my.bucket' }, /without dots/],
    [{ region: 'US East' }, /region/],
    [{ secretAccessKey: 'a\r\nb' }, /secret access key/]
  ])('refuses %o before anything is asked of a host', async (change, why) => {
    const saved = await hosts.save(owner, SCOPE, { ...s3Draft, ...change });
    expect(saved).toEqual({ ok: false, message: expect.stringMatching(why) });
    expect(world.requests).toEqual([]);
  });
});

describe('discovery', () => {
  it('finds R2 buckets with a token it never keeps, and connects one with the keys the token stands for', async () => {
    const found = await hosts.discover(SCOPE, { provider: 'r2', token: TOKEN });
    if (!found.ok) throw new Error(found.message);
    expect(found.candidates).toEqual([
      {
        candidate: expect.stringMatching(/^mc_[0-9a-f]{24}$/),
        provider: 'r2',
        label: 'media',
        accountId: ACCOUNT,
        accountName: 'Acme',
        jurisdiction: 'default',
        publicBaseUrl: 'https://cdn.acme.com/'
      },
      // A bucket in the EU jurisdiction is found too; FedRAMP, which the account is not in, is passed over.
      {
        candidate: expect.stringMatching(/^mc_[0-9a-f]{24}$/),
        provider: 'r2',
        label: 'eu-media',
        accountId: ACCOUNT,
        accountName: 'Acme',
        jurisdiction: 'eu',
        publicBaseUrl: null
      }
    ]);
    expect(JSON.stringify(found)).not.toMatch(new RegExp(`${TOKEN}|${sha(TOKEN)}|${TOKEN_ID}`));
    // Another opening of a project cannot connect what this one found.
    expect(await hosts.save(owner, 'opening-2', { kind: 'candidate', candidate: found.candidates[0].candidate })).toMatchObject({
      ok: false
    });
    const saved = await hosts.save(owner, SCOPE, { kind: 'candidate', candidate: found.candidates[0].candidate });
    expect(saved).toMatchObject({ ok: true, connection: { provider: 'r2', accountId: ACCOUNT, bucket: 'media', jurisdiction: 'default' } });
    const kept = credentialFile();
    expect(kept).not.toContain(TOKEN);
    expect(kept).toContain(sha(TOKEN));
    expect(world.requests.at(-1)!.headers!.authorization).toContain(`Credential=${TOKEN_ID}/`);
  });

  it('says why a token is refused', async () => {
    expect(await hosts.discover(SCOPE, { provider: 'r2', token: 'nope' })).toEqual({
      ok: false,
      message: expect.stringMatching(/refused the token/)
    });
    expect(await hosts.discover(SCOPE, { provider: 'r2', token: TOKEN, accountId: 'xyz' })).toEqual({
      ok: false,
      message: expect.stringMatching(/account ID/)
    });
  });

  it('finds Bunny zones with an API key it never keeps, and keeps only the zone’s password', async () => {
    const found = await hosts.discover(SCOPE, { provider: 'bunny', apiKey: BUNNY_KEY });
    if (!found.ok) throw new Error(found.message);
    expect(found.candidates).toEqual([
      {
        candidate: expect.any(String),
        provider: 'bunny',
        label: 'zone',
        storageHost: 'ny.storage.bunnycdn.com',
        publicBaseUrl: 'https://zonecdn.b-cdn.net/'
      }
    ]);
    expect(JSON.stringify(found)).not.toContain(ZONE_PASSWORD);
    const saved = await hosts.save(owner, SCOPE, { kind: 'candidate', candidate: found.candidates[0].candidate, publicBaseUrl: null });
    expect(saved).toMatchObject({ ok: true, connection: { provider: 'bunny', zone: 'zone', publicBaseUrl: null } });
    expect(credentialFile()).not.toContain(BUNNY_KEY);
    expect(credentialFile()).toContain(ZONE_PASSWORD);
  });

  it('forgets what it found when the project closes', async () => {
    const found = await hosts.discover(SCOPE, { provider: 'bunny', apiKey: BUNNY_KEY });
    if (!found.ok) throw new Error(found.message);
    hosts.dropCandidates(SCOPE);
    expect(await hosts.save(owner, SCOPE, { kind: 'candidate', candidate: found.candidates[0].candidate })).toMatchObject({
      ok: false,
      message: expect.stringMatching(/Look again/)
    });
  });
});

describe('a connected S3 bucket', () => {
  it('lists folders and files with their public addresses, and says when the list was cut short', async () => {
    const c = await connectS3();
    world.s3.set('photos/a b.jpg', JPEG);
    world.s3.set('photos/raw/', Buffer.alloc(0));
    world.s3.set('photos/', Buffer.alloc(0));
    world.s3.set('top.txt', Buffer.from('x'));
    const listed = await hosts.list(owner, c.id, 'photos/');
    expect(listed).toEqual({
      ok: true,
      folder: 'photos/',
      folders: [{ key: 'photos/raw/', name: 'raw' }],
      files: [
        {
          key: 'photos/a b.jpg',
          name: 'a b.jpg',
          size: JPEG.length,
          modified: Date.parse('2026-01-02T03:04:05Z'),
          url: 'https://cdn.example.com/media/photos/a%20b.jpg'
        }
      ],
      truncated: false
    });
    for (let i = 0; i <= MEDIA_HOST_LIST_MAX; i++) world.s3.set(`many/${String(i).padStart(5, '0')}.txt`, Buffer.from('x'));
    const many = await hosts.list(owner, c.id, 'many/');
    expect(many).toMatchObject({ ok: true, truncated: true });
    expect(many.ok && many.files).toHaveLength(MEDIA_HOST_LIST_MAX);
  });

  it('refuses a folder or key that could climb out of where it is', async () => {
    const c = await connectS3();
    expect(await hosts.list(owner, c.id, '../')).toMatchObject({ ok: false });
    expect(await hosts.list(owner, c.id, '/abs/')).toMatchObject({ ok: false });
    expect(await hosts.delete(owner, c.id, 'a/../b.jpg')).toMatchObject({ ok: false });
    expect(await hosts.rename(owner, c.id, 'a.jpg', 'x/y.jpg')).toMatchObject({ ok: false, message: expect.stringMatching(/slash/) });
  });

  it('makes a folder, uploads files into it, and leaves a name already there to Replace', async () => {
    const c = await connectS3();
    expect(await hosts.createFolder(owner, c.id, '', 'clips')).toEqual({ ok: true, folder: { key: 'clips/', name: 'clips' } });
    expect(world.s3.has('clips/')).toBe(true);
    const a = join(dir, 'a.jpg');
    const b = join(dir, 'b.mp4');
    writeFileSync(a, JPEG);
    writeFileSync(b, Buffer.alloc(200_000, 7));
    world.s3.set('clips/a.jpg', PNG);
    const up = await hosts.upload(owner, c.id, 'clips/', [a, b]);
    expect(up).toMatchObject({
      ok: true,
      results: [
        { name: 'a.jpg', ok: false, message: expect.stringMatching(/already in this folder/) },
        { name: 'b.mp4', ok: true, file: { key: 'clips/b.mp4', size: 200_000, url: 'https://cdn.example.com/media/clips/b.mp4' } }
      ]
    });
    expect(world.s3.get('clips/b.mp4')).toEqual(Buffer.alloc(200_000, 7));
    expect(world.s3.get('clips/a.jpg')).toEqual(PNG);
    expect(world.requests.find((r) => r.method === 'PUT' && r.url.endsWith('/clips/b.mp4'))!.headers!['content-type']).toBe('video/mp4');
  });

  it('refuses more than 100 files at once before opening any', async () => {
    const c = await connectS3();
    const before = world.requests.length;
    const paths = Array.from({ length: 101 }, (_, i) => join(dir, `missing-${i}.jpg`));
    expect(await hosts.upload(owner, c.id, '', paths)).toEqual({ ok: false, message: expect.stringMatching(/at most 100 files/) });
    expect(world.requests.length).toBe(before);
    const hundred = await hosts.upload(owner, c.id, '', paths.slice(0, 100));
    expect(hundred.ok && hundred.results).toHaveLength(100);
  });

  it('replaces a file only with one of the same type', async () => {
    const c = await connectS3();
    world.s3.set('hero.jpg', JPEG);
    const png = join(dir, 'new.png');
    const fakeJpeg = join(dir, 'fake.jpg');
    const jpeg = join(dir, 'new.jpeg');
    writeFileSync(png, PNG);
    writeFileSync(fakeJpeg, PNG);
    writeFileSync(jpeg, Buffer.concat([JPEG, Buffer.from('more')]));
    expect(await hosts.replace(owner, c.id, 'hero.jpg', png)).toMatchObject({
      ok: false,
      message: expect.stringMatching(/another JPG file/)
    });
    expect(await hosts.replace(owner, c.id, 'hero.jpg', fakeJpeg)).toMatchObject({
      ok: false,
      message: expect.stringMatching(/not really a JPG/)
    });
    expect(await hosts.replace(owner, c.id, 'gone.jpg', jpeg)).toMatchObject({
      ok: false,
      message: expect.stringMatching(/no longer there/)
    });
    expect(await hosts.replace(owner, c.id, 'hero.jpg', jpeg)).toMatchObject({
      ok: true,
      file: { key: 'hero.jpg', size: JPEG.length + 4 }
    });
    expect(world.s3.get('hero.jpg')).toEqual(Buffer.concat([JPEG, Buffer.from('more')]));
  });

  it('renames a file by copying it and then removing the old one, never over another file', async () => {
    const c = await connectS3();
    world.s3.set('a/one.jpg', JPEG);
    world.s3.set('a/two.jpg', PNG);
    expect(await hosts.rename(owner, c.id, 'a/one.jpg', 'two.jpg')).toMatchObject({
      ok: false,
      message: expect.stringMatching(/already in this folder/)
    });
    expect(await hosts.rename(owner, c.id, 'a/one.jpg', 'three.jpg')).toMatchObject({ ok: true, file: { key: 'a/three.jpg' } });
    expect([...world.s3.keys()].sort()).toEqual(['a/three.jpg', 'a/two.jpg']);
    expect(await hosts.delete(owner, c.id, 'a/two.jpg')).toEqual({ ok: true });
    expect([...world.s3.keys()]).toEqual(['a/three.jpg']);
  });

  it('reaches only the project’s own connections', async () => {
    const c = await connectS3();
    expect(await hosts.list({ ...owner, dir: '/sites/copy' }, c.id, '')).toEqual({
      ok: false,
      message: expect.stringMatching(/no longer connected/)
    });
    expect(await hosts.remove(owner, c.id)).toEqual({ ok: true });
    expect(await hosts.list(owner, c.id, '')).toMatchObject({ ok: false });
  });
});

describe('a connected Bunny zone', () => {
  async function connectBunny() {
    const saved = await hosts.save(owner, SCOPE, {
      kind: 'bunny',
      zone: 'zone',
      storageHost: 'ny.storage.bunnycdn.com',
      password: ZONE_PASSWORD
    });
    if (!saved.ok) throw new Error(saved.message);
    return saved.connection;
  }

  it('refuses a wrong password, and a storage host that is not Bunny’s', async () => {
    expect(
      await hosts.save(owner, SCOPE, { kind: 'bunny', zone: 'zone', storageHost: 'ny.storage.bunnycdn.com', password: 'nope' })
    ).toEqual({
      ok: false,
      message: expect.stringMatching(/refused the password/)
    });
    expect(await hosts.save(owner, SCOPE, { kind: 'bunny', zone: 'zone', storageHost: '169.254.169.254', password: 'x' })).toMatchObject({
      ok: false
    });
  });

  it('makes a folder that lists while empty, without its marker', async () => {
    const c = await connectBunny();
    await hosts.createFolder(owner, c.id, '', 'docs');
    expect(world.bunny.has('docs/.keep')).toBe(true);
    expect(await hosts.list(owner, c.id, '')).toMatchObject({ ok: true, folders: [{ key: 'docs/', name: 'docs' }], files: [] });
    expect(await hosts.list(owner, c.id, 'docs/')).toMatchObject({ ok: true, folders: [], files: [], truncated: false });
  });

  it('uploads, renames by download and upload, and deletes', async () => {
    const c = await connectBunny();
    const a = join(dir, 'clip.mp4');
    writeFileSync(a, Buffer.alloc(5000, 3));
    expect(await hosts.upload(owner, c.id, 'v/', [a])).toMatchObject({
      ok: true,
      results: [{ ok: true, file: { key: 'v/clip.mp4', size: 5000 } }]
    });
    expect(await hosts.rename(owner, c.id, 'v/clip.mp4', 'intro.mp4')).toMatchObject({ ok: true, file: { key: 'v/intro.mp4' } });
    expect([...world.bunny.keys()]).toEqual(['v/intro.mp4']);
    expect(world.bunny.get('v/intro.mp4')).toEqual(Buffer.alloc(5000, 3));
    // Two files renamed to the same new name at once: Bunny copies over a name without asking, so the second is refused
    // rather than replacing the first.
    world.bunny.set('v/a.mp4', Buffer.alloc(10, 1));
    world.bunny.set('v/b.mp4', Buffer.alloc(10, 2));
    const both = await Promise.all([hosts.rename(owner, c.id, 'v/a.mp4', 'same.mp4'), hosts.rename(owner, c.id, 'v/b.mp4', 'same.mp4')]);
    expect(both.filter((r) => r.ok)).toHaveLength(1);
    expect(both.find((r) => !r.ok)).toMatchObject({ message: expect.stringMatching(/being renamed same\.mp4/) });
    expect([...world.bunny.keys()].sort()).toEqual(['v/b.mp4', 'v/intro.mp4', 'v/same.mp4']);
    expect(world.bunny.get('v/same.mp4')).toEqual(Buffer.alloc(10, 1));
    // Once done, the name is free to be refused the ordinary way.
    expect(await hosts.rename(owner, c.id, 'v/b.mp4', 'same.mp4')).toMatchObject({
      ok: false,
      message: expect.stringMatching(/already in this folder/)
    });
    world.bunny.delete('v/same.mp4');
    world.bunny.delete('v/b.mp4');
    expect(await hosts.delete(owner, c.id, 'v/intro.mp4')).toEqual({ ok: true });
    expect(world.bunny.size).toBe(0);
  });

  it('cuts a long listing short and says so', async () => {
    const c = await connectBunny();
    for (let i = 0; i <= MEDIA_HOST_LIST_MAX; i++) world.bunny.set(`f${i}.txt`, Buffer.from('x'));
    const listed = await hosts.list(owner, c.id, '');
    expect(listed).toMatchObject({ ok: true, truncated: true });
    expect(listed.ok && listed.files.length).toBe(MEDIA_HOST_LIST_MAX);
  });
});

it('reads replies no larger than it allows', async () => {
  await expect(readReply(replyOf(200, 'x'.repeat(100)), 10)).rejects.toThrow(/too large/);
});

describe('what the review of #4643 found', () => {
  it('keeps the source when a copy answers 200 without confirming it', async () => {
    const c = await connectS3();
    world.s3.set('a.jpg', JPEG);
    for (const reply of [
      replyOf(200, ''),
      replyOf(200, '<html>gateway</html>'),
      replyOf(200, '<CopyObjectResult></CopyObjectResult>'),
      replyOf(200, '<html><!-- <CopyObjectResult><ETag>"x"</ETag></CopyObjectResult> --></html>'),
      replyOf(200, '<CopyObjectResult><![CDATA[<ETag>x</ETag>]]></CopyObjectResult>'),
      replyOf(200, '<CopyObjectResult><ETag>"x"</ETag></CopyObjectResult><CopyObjectResult></CopyObjectResult>'),
      replyOf(200, '<Error xmlns="x"><Code>InternalError</Code></Error>')
    ]) {
      world.copyReply.next = reply;
      expect(await hosts.rename(owner, c.id, 'a.jpg', 'b.jpg')).toMatchObject({ ok: false });
      expect(world.s3.has('a.jpg')).toBe(true);
    }
  });

  it('takes the copy reply S3 documents, with its declaration and line breaks, as confirmation', async () => {
    const c = await connectS3();
    world.s3.set('a.jpg', JPEG);
    world.copyReply.next = replyOf(
      200,
      '<?xml version="1.0" encoding="UTF-8"?>\n<CopyObjectResult xmlns="http://s3.amazonaws.com/doc/2006-03-01/">\n  <LastModified>2026-01-02T03:04:05.000Z</LastModified>\n  <ETag>&quot;9b2cf535f27731c974343645a3985328&quot;</ETag>\n</CopyObjectResult>\n'
    );
    expect(await hosts.rename(owner, c.id, 'a.jpg', 'b.jpg')).toMatchObject({ ok: true });
    expect(world.s3.has('a.jpg')).toBe(false);
  });

  it('asks R2 to refuse a write over a file that appeared since it was looked for', async () => {
    const found = await hosts.discover(SCOPE, { provider: 'r2', token: TOKEN });
    if (!found.ok) throw new Error(found.message);
    const saved = await hosts.save(owner, SCOPE, { kind: 'candidate', candidate: found.candidates[0].candidate });
    if (!saved.ok) throw new Error(saved.message);
    const a = join(dir, 'race.jpg');
    writeFileSync(a, JPEG);
    // Another client writes the name between the lookup and the upload.
    const original = world.transport;
    let raced = false;
    const racing = async (req: MediaRequest) => {
      if (req.method === 'PUT' && !raced && req.url.endsWith('/race.jpg')) {
        raced = true;
        world.r2.set('race.jpg', PNG);
      }
      return original(req);
    };
    const racer = createMediaHosts({
      store: createMediaHostStore(() => join(dir, MEDIA_HOST_CREDENTIALS_FILE)),
      transport: racing,
      resolve: async () => [{ address: '203.0.113.10' }],
      allowed: () => true
    });
    const up = await racer.upload(owner, saved.connection.id, '', [a]);
    expect(up).toMatchObject({ ok: true, results: [{ ok: false, message: expect.stringMatching(/appeared in the bucket meanwhile/) }] });
    expect(world.r2.get('race.jpg')).toEqual(PNG);
    expect(world.requests.some((r) => r.method === 'PUT' && r.headers?.['if-none-match'] === '*')).toBe(true);
  });

  it('finds a Bunny file past what a listing shows before writing over it', async () => {
    const saved = await hosts.save(owner, SCOPE, {
      kind: 'bunny',
      zone: 'zone',
      storageHost: 'ny.storage.bunnycdn.com',
      password: ZONE_PASSWORD
    });
    if (!saved.ok) throw new Error(saved.message);
    for (let i = 0; i < MEDIA_HOST_LIST_MAX; i++) world.bunny.set(`a${String(i).padStart(5, '0')}.txt`, Buffer.from('x'));
    world.bunny.set('zz-last.jpg', PNG);
    const a = join(dir, 'zz-last.jpg');
    writeFileSync(a, JPEG);
    expect(await hosts.upload(owner, saved.connection.id, '', [a])).toMatchObject({
      ok: true,
      results: [{ ok: false, message: expect.stringMatching(/already in this folder/) }]
    });
    expect(world.bunny.get('zz-last.jpg')).toEqual(PNG);
  });

  it('never writes the author’s file over Bunny’s folder marker, nor makes a folder over one already there', async () => {
    const saved = await hosts.save(owner, SCOPE, {
      kind: 'bunny',
      zone: 'zone',
      storageHost: 'ny.storage.bunnycdn.com',
      password: ZONE_PASSWORD
    });
    if (!saved.ok) throw new Error(saved.message);
    const keep = join(dir, '.keep');
    writeFileSync(keep, 'mine');
    expect(await hosts.upload(owner, saved.connection.id, 'docs/', [keep])).toMatchObject({
      ok: true,
      results: [{ ok: false, message: expect.stringMatching(/keeps an empty folder/) }]
    });
    world.bunny.set('docs/.keep', Buffer.from('theirs'));
    world.bunny.set('docs/report.pdf', Buffer.from('%PDF-1.7'));
    expect(await hosts.createFolder(owner, saved.connection.id, '', 'docs')).toMatchObject({
      ok: false,
      message: expect.stringMatching(/already there/)
    });
    expect(world.bunny.get('docs/.keep')).toEqual(Buffer.from('theirs'));
  });

  it('never uploads the app’s credential files, keys or .env files', async () => {
    const c = await connectS3();
    const picked = join(dir, 'picked');
    mkdirSync(picked);
    const files = ['api-keys.json', '.env', 'id_rsa', 'media-host-credentials.json'].map((n) => {
      const p = join(picked, n);
      writeFileSync(p, 'secret');
      return p;
    });
    const up = await hosts.upload(owner, c.id, '', files);
    expect(up.ok && up.results.map((r) => r.ok)).toEqual([false, false, false, false]);
    expect(world.s3.size).toBe(0);
    expect(await hosts.replace(owner, c.id, 'x.json', files[0])).toMatchObject({
      ok: false,
      message: expect.stringMatching(/credentials/)
    });
  });

  it('replaces media only with a file whose bytes are of its type', async () => {
    const c = await connectS3();
    world.s3.set('intro.mp4', Buffer.concat([Buffer.from([0, 0, 0, 0x18]), Buffer.from('ftypisom')]));
    const text = join(dir, 'fake.mp4');
    const real = join(dir, 'real.mp4');
    writeFileSync(text, 'just some text');
    writeFileSync(real, Buffer.concat([Buffer.from([0, 0, 0, 0x18]), Buffer.from('ftypmp42'), Buffer.alloc(100)]));
    expect(await hosts.replace(owner, c.id, 'intro.mp4', text)).toMatchObject({
      ok: false,
      message: expect.stringMatching(/not really a MP4/)
    });
    expect(await hosts.replace(owner, c.id, 'intro.mp4', real)).toMatchObject({ ok: true });
    expect(headIs('webm', Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 1]))).toBe(true);
    expect(headIs('pdf', Buffer.from('%PDF-1.4'))).toBe(true);
    expect(headIs('mp3', Buffer.from('nope'))).toBe(false);
    expect(headIs('csv', Buffer.from('a,b'))).toBeUndefined();
  });

  it('answers a discovery called off part way with nothing found, even when the host finished meanwhile', async () => {
    const stop = new AbortController();
    // A transport that pays no heed to the signal: the work finishes, and only the abort says it is unwanted.
    const late = createMediaHosts({
      store: createMediaHostStore(() => join(dir, MEDIA_HOST_CREDENTIALS_FILE)),
      transport: async (req) => {
        if (req.url.includes('/r2/buckets?')) stop.abort();
        return world.transport({ ...req, signal: undefined });
      },
      resolve: async () => [{ address: '203.0.113.10' }],
      allowed: () => true
    });
    expect(await late.discover(SCOPE, { provider: 'r2', token: TOKEN }, stop.signal)).toMatchObject({ ok: false });
  });

  it('refuses a secret that is not the key’s, though the key ID is right', async () => {
    expect(await hosts.save(owner, SCOPE, { ...s3Draft, secretAccessKey: 'not-the-secret' })).toMatchObject({
      ok: false,
      message: expect.stringMatching(/refused the secret/)
    });
  });

  it('asks for buckets in every R2 jurisdiction, and connects one in the EU at its own endpoint', async () => {
    const found = await hosts.discover(SCOPE, { provider: 'r2', token: TOKEN });
    if (!found.ok) throw new Error(found.message);
    const asked = world.requests
      .filter((r) => r.url.endsWith('/r2/buckets?per_page=100'))
      .map((r) => r.headers?.['cf-r2-jurisdiction'] ?? 'default');
    expect(asked).toEqual(['default', 'eu', 'fedramp']);
    const eu = found.candidates.find((c) => c.label === 'eu-media')!;
    const saved = await hosts.save(owner, SCOPE, { kind: 'candidate', candidate: eu.candidate });
    expect(saved).toMatchObject({ ok: true, connection: { provider: 'r2', jurisdiction: 'eu', bucket: 'eu-media' } });
    expect(world.requests.at(-1)?.url).toMatch(new RegExp(`^https://${ACCOUNT}\\.eu\\.r2\\.cloudflarestorage\\.com/eu-media`));
  });

  it('finds a named account’s EU buckets when its default jurisdiction is refused, and fails when every one is', async () => {
    const refusing = (which: string[]) =>
      createMediaHosts({
        store: createMediaHostStore(() => join(dir, MEDIA_HOST_CREDENTIALS_FILE)),
        transport: async (req) =>
          req.url.includes('/r2/buckets?') && which.includes(req.headers?.['cf-r2-jurisdiction'] ?? 'default')
            ? replyOf(403, '{"success":false}')
            : world.transport(req),
        resolve: async () => [{ address: '203.0.113.10' }],
        allowed: () => true
      });
    const eu = await refusing(['default']).discover(SCOPE, { provider: 'r2', token: TOKEN, accountId: ACCOUNT });
    expect(eu.ok && eu.candidates.map((c) => c.label)).toEqual(['eu-media']);
    expect(
      await refusing(['default', 'eu', 'fedramp']).discover(SCOPE, { provider: 'r2', token: TOKEN, accountId: ACCOUNT })
    ).toMatchObject({
      ok: false,
      message: expect.stringMatching(/refused the token/)
    });
  });

  it('fails a discovery whose later page of buckets is refused, rather than showing the first page alone', async () => {
    const paged = createMediaHosts({
      store: createMediaHostStore(() => join(dir, MEDIA_HOST_CREDENTIALS_FILE)),
      transport: async (req) => {
        if (req.url.includes('/r2/buckets?') && !req.headers?.['cf-r2-jurisdiction'])
          return req.url.includes('cursor=')
            ? replyOf(403, '{"success":false}')
            : replyOf(200, JSON.stringify({ success: true, result: { buckets: [{ name: 'media' }] }, result_info: { cursor: 'next' } }));
        return world.transport(req);
      },
      resolve: async () => [{ address: '203.0.113.10' }],
      allowed: () => true
    });
    expect(await paged.discover(SCOPE, { provider: 'r2', token: TOKEN })).toMatchObject({ ok: false });
  });

  it('fails a discovery Cloudflare could not finish, rather than showing part of the buckets', async () => {
    const busy = createMediaHosts({
      store: createMediaHostStore(() => join(dir, MEDIA_HOST_CREDENTIALS_FILE)),
      transport: async (req) => (req.headers?.['cf-r2-jurisdiction'] === 'eu' ? replyOf(429, '{"success":false}') : world.transport(req)),
      resolve: async () => [{ address: '203.0.113.10' }],
      allowed: () => true
    });
    expect(await busy.discover(SCOPE, { provider: 'r2', token: TOKEN })).toMatchObject({ ok: false });
  });

  it('finds a Bunny folder past what a listing shows before making it again', async () => {
    const saved = await hosts.save(owner, SCOPE, {
      kind: 'bunny',
      zone: 'zone',
      storageHost: 'ny.storage.bunnycdn.com',
      password: ZONE_PASSWORD
    });
    if (!saved.ok) throw new Error(saved.message);
    for (let i = 0; i < MEDIA_HOST_LIST_MAX; i++) world.bunny.set(`a${String(i).padStart(5, '0')}.txt`, Buffer.from('x'));
    world.bunny.set('zz-docs/.keep', Buffer.from('theirs'));
    expect(await hosts.createFolder(owner, saved.connection.id, '', 'zz-docs')).toMatchObject({
      ok: false,
      message: expect.stringMatching(/already there/)
    });
    expect(world.bunny.get('zz-docs/.keep')).toEqual(Buffer.from('theirs'));
  });

  it('never renames or replaces a Bunny folder’s marker as if it were a file', async () => {
    const saved = await hosts.save(owner, SCOPE, {
      kind: 'bunny',
      zone: 'zone',
      storageHost: 'ny.storage.bunnycdn.com',
      password: ZONE_PASSWORD
    });
    if (!saved.ok) throw new Error(saved.message);
    world.bunny.set('docs/.keep', Buffer.alloc(0));
    expect(await hosts.rename(owner, saved.connection.id, 'docs/.keep', 'note.txt')).toMatchObject({ ok: false });
    expect(world.bunny.has('docs/.keep')).toBe(true);
    expect(world.bunny.has('docs/note.txt')).toBe(false);
  });

  it('tells a video from a still image of the same family, and takes an empty ZIP', () => {
    const iso = (brand: string) => Buffer.concat([Buffer.from([0, 0, 0, 0x18]), Buffer.from(`ftyp${brand}`), Buffer.alloc(8)]);
    expect(headIs('mp4', iso('isom'))).toBe(true);
    expect(headIs('mp4', iso('avif'))).toBe(false);
    expect(headIs('mov', iso('heic'))).toBe(false);
    expect(headIs('mov', iso('qt  '))).toBe(true);
    expect(headIs('avif', iso('avif'))).toBe(true);
    expect(headIs('zip', Buffer.from('PK\x05\x06' + '\0'.repeat(18), 'latin1'))).toBe(true);
  });

  it('keeps path- and virtual-addressed connections to one endpoint apart', async () => {
    const path = await connectS3();
    const virtual = await connectS3({ ...s3Draft, addressing: 'virtual' });
    expect(virtual.id).not.toBe(path.id);
  });
});

describe('previews of a host’s files (#4644)', () => {
  it('reads an S3 file with the bucket’s keys, passing the range a player asks for', async () => {
    const c = await connectS3();
    world.s3.set('clips/intro.mp4', Buffer.from('0123456789'));
    const reader = await hosts.reader(owner, c.id, 'clips/intro.mp4');
    if ('message' in reader) throw new Error(reader.message);
    expect(reader).toMatchObject({ kind: 'video', contentType: 'video/mp4' });
    const part = await reader.read('bytes=2-5');
    expect(part.status).toBe(206);
    expect(part.headers['content-range']).toBe('bytes 2-5/10');
    expect(await readReply(part)).toBe('2345');
    expect(world.requests.at(-1)?.headers?.range).toBe('bytes=2-5');
    const whole = await reader.read(undefined);
    expect(await readReply(whole)).toBe('0123456789');
  });

  it('reads a Bunny file with the zone’s password', async () => {
    const saved = await hosts.save(owner, SCOPE, {
      kind: 'bunny',
      zone: 'zone',
      storageHost: 'ny.storage.bunnycdn.com',
      password: ZONE_PASSWORD
    });
    if (!saved.ok) throw new Error(saved.message);
    world.bunny.set('a/song.mp3', Buffer.from('ID3-song'));
    const reader = await hosts.reader(owner, saved.connection.id, 'a/song.mp3');
    if ('message' in reader) throw new Error(reader.message);
    expect(reader.kind).toBe('audio');
    expect(await readReply(await reader.read(undefined))).toBe('ID3-song');
    expect(world.requests.at(-1)?.headers?.accesskey).toBe(ZONE_PASSWORD);
    expect(world.requests.at(-1)?.headers?.range).toBeUndefined();
    await readReply(await reader.read('bytes=0-2'));
    expect(world.requests.at(-1)?.headers?.range).toBe('bytes=0-2');
  });

  it('previews only pictures, videos and recordings, of the project’s own connections, by a key that stays in its place', async () => {
    const c = await connectS3();
    expect(await hosts.reader(owner, c.id, 'docs/terms.pdf')).toEqual({ message: expect.stringMatching(/no preview/) });
    expect(await hosts.reader(owner, c.id, '../x.jpg')).toEqual({ message: expect.any(String) });
    expect(await hosts.reader({ projectId: 'p2', dir: '/sites/two' }, c.id, 'a.jpg')).toEqual({
      message: 'That media host is no longer connected to this project.'
    });
  });
});
