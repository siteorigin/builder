/**
 * Mapped pictures keep a stable identity (#5364): a source whose picture addresses are signed and change on every read
 * (Airtable's attachments, Notion's files) names each picture by the source's own ID for it, or by its address without
 * the signature, so an unchanged record is neither fetched again nor written again, while a replaced picture is. The
 * signature never reaches a Test or the assistant.
 */
import { EventEmitter } from 'node:events';
import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import type { ProjectState, SourceDoc, SourceMapping } from '@shared/types';
import type { EditOperation } from '@shared/ops';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { runSync } from '../../src/main/sources/run';
import type { SourceAdapter } from '../../src/main/sources/registry';
import { recordHash } from '../../src/main/sources/hash';
import { mapRecord, shapeConverted } from '../../src/main/sources/mapping';
import { AdapterError } from '../../src/main/sources/registry';
import { planSourceSync, syncOperations } from '../../src/main/sources/reconcile';
import {
  imageKey,
  isImageRef,
  unsignedUrl,
  urlSignatures,
  withoutSignedUrls,
  type FieldKinds,
  type NormalizedRecord,
  type SyncRequest
} from '../../src/main/sources/protocol';
import { createSyncRunner, type SyncHandle } from '../../src/main/sources/client';
import { inspectSource, sampleSource, SIGNED_IN_RECORDS, syncPreflight } from '../../src/main/sources/sync';
import type { SecretStore } from '../../src/main/sources/secrets';

const FIELDS: FieldKinds = {
  photo: 'image',
  shots: { type: 'list', cells: { pic: 'image', caption: 'string' }, max: 20 },
  original: 'string'
};

/** An Airtable attachment: its address is signed in its path and changes on every read; its ID is the file's. */
const attachment = (id: string, read: number, extra: Record<string, unknown> = {}) => ({
  id,
  url: `https://v5.airtableusercontent.com/v3/u/${read}/${read}/17000000${read}/sig${read}AbC/${id}Xyz/blob${read}`,
  filename: `${id}.png`,
  size: 1234,
  type: 'image/png',
  width: 800,
  height: 600,
  ...extra
});

/** A Notion file: its address is stable in its path and signed in its query, which changes on every read. */
const notionFile = (file: string, read: number) => ({
  type: 'file',
  name: `${file}.png`,
  file: {
    url:
      `https://prod-files-secure.s3.us-west-2.amazonaws.com/ws-1111/${file}/${file}.png?X-Amz-Algorithm=AWS4-HMAC-SHA256` +
      `&X-Amz-Content-Sha256=UNSIGNED-PAYLOAD&X-Amz-Credential=ASIAEXAMPLE${read}%2F20261210%2Fus-west-2%2Fs3%2Faws4_request` +
      `&X-Amz-Date=20261210T0${read}0000Z&X-Amz-Expires=3600&X-Amz-Security-Token=tok${read}&X-Amz-Signature=deadbeef${read}` +
      `&X-Amz-SignedHeaders=host&x-id=GetObject`,
    expiry_time: `2026-12-10T0${read}:00:00.000Z`
  }
});

/** One record as a source sends it, read at `read`: a featured image, an image field and a list of pictures. */
const item = (read: number, pics: { cover?: string; photo?: string; shot?: string; size?: number } = {}) => ({
  id: 'rec1',
  name: 'Hello',
  cover: [attachment(pics.cover ?? 'attCover', read, pics.size ? { size: pics.size } : {})],
  photo: notionFile(pics.photo ?? 'file-photo', read),
  shots: [{ key: 's1', caption: 'First', pic: [attachment(pics.shot ?? 'attShot', read)] }]
});

const MAPPING: SourceMapping = {
  externalId: 'id',
  title: 'name',
  featuredImageUrl: 'cover[0]',
  values: { photo: 'photo', shots: { path: 'shots', rowId: 'key', fields: { pic: 'pic[0]', caption: 'caption' } } }
};

const adapterOf = (items: () => unknown[]): SourceAdapter =>
  ({ origin: () => 'https://api.example.test', items: async () => items() }) as unknown as SourceAdapter;

/** One run of the worker over `items`, with the pictures it fetches recorded. */
async function run(items: unknown[], req: Partial<SyncRequest> = {}) {
  const fetched: string[] = [];
  const reply = await runSync(
    { id: 1, adapter: 'fixture', config: {}, mapping: MAPPING, fields: FIELDS, secrets: {}, known: {}, ...req },
    {
      adapters: { fixture: adapterOf(() => items) },
      fetchImage: async (url) => (fetched.push(url), { bytes: new Uint8Array([1, 2, 3]), mime: 'image/png' })
    }
  );
  return { reply, fetched };
}

const recordsOf = (reply: Awaited<ReturnType<typeof run>>['reply']): NormalizedRecord[] => {
  if (!reply.ok) throw new Error(`the run failed: ${reply.code} ${reply.detail ?? ''}`);
  return reply.records;
};

/** A project with a collection shaped as FIELDS and a source for it. */
function project(): ProjectState {
  return applyOperations(createStarterState('business', 'Sources', false), [
    {
      type: 'collection.create',
      collectionId: 'team',
      name: 'Team',
      kind: 'structured',
      pages: { detail: true, archive: false },
      route: '/team/',
      fields: {
        photo: { type: 'image', label: 'Photo', default: { assetId: null, alt: '' } },
        shots: {
          type: 'list',
          label: 'Shots',
          fields: {
            pic: { type: 'image', label: 'Picture', default: { assetId: null, alt: '' } },
            caption: { type: 'string', label: 'Caption', default: '' }
          }
        },
        original: { type: 'string', label: 'Original', default: '' }
      }
    },
    { type: 'source.upsert', sourceId: 'people', name: 'People', adapter: 'fixture', collectionId: 'team', config: {}, mapping: MAPPING }
  ] as EditOperation[]).state;
}

/** One sync of `records` into `s`, each picture given a library image of its own. */
function land(s: ProjectState, records: NormalizedRecord[]) {
  const source = s.sources!.people as SourceDoc;
  const plan = planSourceSync(s, source, records, '2026-12-10T10:00:00.000Z');
  const assetIds = new Map<string, string>();
  const assets: EditOperation[] = [];
  for (const key of plan.images.keys()) {
    // One library image for each picture: the same picture keeps the one it was given.
    const id = `as_${createHash('sha256').update(key).digest('hex').slice(0, 12)}`;
    assetIds.set(key, id);
    if (s.assets.assets[id]) continue;
    assets.push({
      type: 'asset.add',
      asset: {
        id,
        name: 'Picture',
        file: `static/assets/${id}.png`,
        mime: 'image/png',
        bytes: 3,
        width: 1,
        height: 1,
        hash: `h${id}`,
        kind: 'image',
        createdAt: '2026-12-10T10:00:00.000Z'
      }
    } as EditOperation);
  }
  const next = applyOperations(s, [...assets, ...syncOperations(plan, s, assetIds)], {
    sourceSync: { sourceId: source.id, collectionId: plan.collectionId, provenance: plan.provenance }
  }).state;
  return { plan, next };
}

const known = (records: NormalizedRecord[]) => Object.fromEntries(records.map((r) => [r.externalId, recordHash(r)]));

describe('mapped pictures with signed, rotating addresses (#5364)', () => {
  it('names each mapped picture by the source’s own ID, or its address without the signature', () => {
    const first = mapRecord(item(1), MAPPING, FIELDS, 0);
    const second = mapRecord(item(2), MAPPING, FIELDS, 0);
    const pictures = (r: NormalizedRecord) => [
      r.featuredImage,
      r.values?.photo,
      (r.values!.shots as Array<Record<string, unknown>>)[0].pic
    ];
    for (const ref of [...pictures(first), ...pictures(second)]) {
      expect(isImageRef(ref)).toBe(true);
      // A stable identity, never the signature.
      expect(typeof (ref as { $image: { id?: string } }).$image.id).toBe('string');
      expect(JSON.stringify((ref as { $image: { id?: string } }).$image.id)).not.toMatch(/X-Amz|Signature|sig\d/i);
    }
    // Read again, at new addresses, the pictures are the same ones, and so is the record.
    expect(pictures(second).map((p) => imageKey((p as { $image: never }).$image))).toEqual(
      pictures(first).map((p) => imageKey((p as { $image: never }).$image))
    );
    // Three pictures, each its own.
    expect(new Set(pictures(first).map((p) => imageKey((p as { $image: never }).$image))).size).toBe(3);
    expect(recordHash(second)).toBe(recordHash(first));
    // Still fetched from where the source says the picture is now.
    expect((second.featuredImage as { $image: { url: string } }).$image.url).toContain('/v3/u/2/');
  });

  it('fetches nothing and writes nothing again for an unchanged record read at rotated addresses', async () => {
    const one = await run([item(1)]);
    expect(one.fetched).toHaveLength(3);
    const first = recordsOf(one.reply);
    const { next } = land(project(), first);

    const two = await run([item(2)], { known: known(first) });
    expect(two.fetched).toEqual([]);
    const { plan } = land(next, recordsOf(two.reply));
    expect(plan.updates).toEqual([]);
    expect(plan.creates).toEqual([]);
    expect(plan.unchanged).toBe(1);
  });

  it('fetches and writes a picture replaced in the source, however its address is signed', async () => {
    const first = recordsOf((await run([item(1)])).reply);
    const { next } = land(project(), first);
    // Each picture replaced: a new attachment, a new file, a new attachment in the list.
    for (const pics of [{ cover: 'attCover2' }, { photo: 'file-photo-2' }, { shot: 'attShot2' }, { size: 999 }]) {
      const sent = item(2, pics);
      const two = await run([sent], { known: known(first) });
      // The record's pictures where the source says they are now, the replaced one among them.
      expect(two.fetched.sort()).toEqual([sent.cover[0].url, sent.photo.file.url, sent.shots[0].pic[0].url].sort());
      const { plan, next: after } = land(next, recordsOf(two.reply));
      expect(plan.updates.map((u) => u.record.externalId)).toEqual(['rec1']);
      const [before, now] = [next, after].map((st) => Object.values(st.collections.team.entries)[0]);
      const pictures = (e: typeof before) => [
        e.featuredImage,
        (e.values!.photo as { assetId: string }).assetId,
        (e.values!.shots as unknown as Array<{ pic: { assetId: string } }>)[0].pic.assetId
      ];
      // The replaced picture is a library image of its own; the others are the ones they were.
      const changed = pictures(now).filter((id, i) => id !== pictures(before)[i]);
      expect(changed).toHaveLength(1);
      expect(now.source?.contentHash).not.toBe(before.source?.contentHash);
    }
  });

  it('shows a Test and the assistant no signature, in the records or as the source sent them', async () => {
    const items = [
      {
        ...item(1),
        notes: `<p>See <a href="${notionFile('file-x', 1).file.url.replace(/&/g, '&amp;')}">it</a></p>`,
        // Written without its scheme, and as an HTML attribute with numbered separators.
        thumb: `//d.cloudfront.net/t.png?Expires=7&Key-Pair-Id=K1&Signature=${'s'.repeat(40)}`,
        srcset: `<img src="${notionFile('file-y', 1).file.url.replace(/&/g, '&#38;')}">`
      }
    ];
    const spawn = (): SyncHandle => {
      const e = new EventEmitter();
      return {
        postMessage: (m: SyncRequest) =>
          void runSync(m, {
            adapters: { fixture: adapterOf(() => items) },
            fetchImage: async () => expect.unreachable('a Test fetches no picture')
          }).then((reply) => e.emit('message', reply)),
        on: (ev: string, l: (x: never) => void) => (e.on(ev, l as (x: unknown) => void), undefined),
        kill: () => true
      } as unknown as SyncHandle;
    };
    const deps = {
      runner: createSyncRunner(spawn),
      secrets: { resolve: async () => ({}), values: async () => [] } as unknown as SecretStore,
      approvals: { approved: async () => true }
    };
    const s = project();
    const tested = await sampleSource(deps, s, s.sources!.people as SourceDoc, { offline: true });
    expect(tested).toMatchObject({ ok: true, total: 1 });
    const inspected = await inspectSource(deps, s, s.sources!.people as SourceDoc);
    expect(inspected).toMatchObject({ ok: true, total: 1 });
    // The records as they would be written, not only the source's own.
    expect(JSON.stringify((tested as { records: unknown }).records)).toContain(
      'https://prod-files-secure.s3.us-west-2.amazonaws.com/ws-1111/file-photo/file-photo.png?x-id=GetObject'
    );
    for (const shown of [JSON.stringify(tested), JSON.stringify(inspected)]) {
      expect(shown).not.toMatch(/X-Amz-(Signature|Credential|Security-Token)|deadbeef|Key-Pair-Id|sssss/);
      expect(shown).toContain('//d.cloudfront.net/t.png"');
      // The file's own address, its other parameters as they were.
      expect(shown).toContain('https://prod-files-secure.s3.us-west-2.amazonaws.com/ws-1111/file-photo/file-photo.png?x-id=GetObject');
      expect(shown).toContain('/file-x/file-x.png?x-id=GetObject');
      expect(shown).toContain('/file-y/file-y.png?x-id=GetObject');
    }
  });

  it('says why a read failed without a picture’s signature, however long the reason', async () => {
    const signed = notionFile('file-z', 1).file.url;
    const reply = await runSync(
      { id: 1, adapter: 'fixture', config: {}, mapping: MAPPING, fields: FIELDS, secrets: {}, known: {}, mode: 'sample' },
      {
        adapters: {
          fixture: {
            origin: () => 'https://api.example.test',
            items: async () => {
              throw new AdapterError('invalid', `${'x'.repeat(200)} ${signed}`);
            }
          } as unknown as SourceAdapter
        },
        fetchImage: async () => expect.unreachable('nothing is fetched')
      }
    );
    expect(reply).toMatchObject({ ok: false, code: 'invalid' });
    expect(JSON.stringify(reply)).not.toMatch(/X-Amz-(Signature|Credential)|deadbeef/);
  });

  it('knows a file a source gives an ID by it and what says it was replaced, wherever it is', () => {
    const at = (version: number, url = 'https://cdn.example.test/cover.png') => ({
      id: '1',
      name: 'A',
      img: { id: 'asset-7', url, version }
    });
    const m = { externalId: 'id', title: 'name', featuredImageUrl: 'img' };
    const key = (v: unknown) => imageKey((mapRecord(v, m, {}, 0).featuredImage as { $image: never }).$image);
    expect(key(at(1))).toBe(key(at(1)));
    // Replaced at the same address: a new version is another picture.
    expect(key(at(2))).not.toBe(key(at(1)));
    // Two files with one ID at two addresses are two pictures.
    expect(key(at(1, 'https://cdn.example.test/other.png'))).not.toBe(key(at(1)));
  });

  it('knows a converter’s signed picture by its file, given no ID', () => {
    const ref = (read: number) =>
      shapeConverted(
        { externalId: '1', title: 'A', featuredImage: { $image: { url: notionFile('file-c', read).file.url } } },
        FIELDS
      ) as NormalizedRecord;
    expect(recordHash(ref(2))).toBe(recordHash(ref(1)));
    expect((ref(1).featuredImage as { $image: { id?: string } }).$image.id).toMatch(/^url:/);
  });

  it('keeps a picture in text the same picture at a rotated address', () => {
    const text = (read: number, file = 'file-body') => ({
      ...item(read),
      body: `<p>Hi</p><img src="${notionFile(file, read).file.url.replace(/&/g, '&amp;')}" alt="Body">`
    });
    const mapping = { ...MAPPING, body: 'body', bodyFormat: 'html' as const };
    const a = mapRecord(text(1), mapping, FIELDS, 0);
    expect(JSON.stringify(a.body)).toContain('$image:');
    expect(recordHash(mapRecord(text(2), mapping, FIELDS, 0))).toBe(recordHash(a));
    expect(recordHash(mapRecord(text(2, 'file-body-2'), mapping, FIELDS, 0))).not.toBe(recordHash(a));
  });

  it('refuses a record that writes a picture’s signed address into an entry’s text', async () => {
    const photo = notionFile('file-photo', 1).file.url;
    const s = project();
    const mapping = { ...MAPPING, values: { ...MAPPING.values, original: 'photo.file.url' } };
    const r = mapRecord(item(1), mapping, FIELDS, 0);
    expect(r.values?.original).toBe(photo);
    expect(syncPreflight(s, s.sources!.people as SourceDoc, [r], '2026-12-10T10:00:00.000Z')).toBe(SIGNED_IN_RECORDS);
    // Two records show one file at two signed addresses, and the second copies its own into its text: the address the
    // picture is fetched at (the first's) is no cover for the other's.
    const plain = mapRecord(item(1), MAPPING, FIELDS, 0);
    const other = mapRecord({ ...item(1), id: 'rec2', photo: notionFile('file-photo', 2) }, MAPPING, FIELDS, 0);
    const copied = { ...other, values: { ...other.values, original: notionFile('file-photo', 2).file.url } };
    expect(syncPreflight(s, s.sources!.people as SourceDoc, [plain, copied], '2026-12-10T10:00:00.000Z')).toBe(SIGNED_IN_RECORDS);
    // Without it, the record is written as it is.
    expect(
      syncPreflight(s, s.sources!.people as SourceDoc, [mapRecord(item(1), MAPPING, FIELDS, 0)], '2026-12-10T10:00:00.000Z')
    ).toBeNull();
  });

  it('keeps a picture with a plain address named by its address, as before', () => {
    const r = mapRecord(
      { id: '1', name: 'A', img: 'https://cdn.example.test/a.png?w=800' },
      { featuredImageUrl: 'img', externalId: 'id', title: 'name' },
      {},
      0
    );
    expect(r.featuredImage).toEqual({ $image: { url: 'https://cdn.example.test/a.png?w=800' } });
  });
});

describe('an address’s signature', () => {
  it('is taken out only when its parameters together say a signature, the rest kept in order', () => {
    // A picture service's own parameters that happen to share a name are no signature.
    for (const plain of [
      'https://img.example.test/a.png',
      'https://img.example.test/a.png?w=800&signature=abc',
      'https://img.example.test/a.png?Expires=1&w=2',
      'https://img.example.test/a.png?sig=1&w=2',
      'https://img.example.test/a.png?sig=grid&sv=compact&se=light'
    ])
      expect(unsignedUrl(plain)).toBeNull();
    expect(unsignedUrl('https://b.s3.amazonaws.com/k/a.png?versionId=v2&X-Amz-Signature=s1&w=8&X-Amz-Credential=c%2F1#top')).toBe(
      'https://b.s3.amazonaws.com/k/a.png?versionId=v2&w=8#top'
    );
    expect(unsignedUrl('https://b.s3.amazonaws.com/a.png?AWSAccessKeyId=AK&Expires=99&Signature=s%2B1')).toBe(
      'https://b.s3.amazonaws.com/a.png'
    );
    expect(unsignedUrl('https://d.cloudfront.net/a.png?Expires=9&Signature=s~1&Key-Pair-Id=K1&w=4')).toBe(
      'https://d.cloudfront.net/a.png?w=4'
    );
    expect(unsignedUrl('https://storage.googleapis.com/b/a.png?X-Goog-Signature=s&X-Goog-Credential=c&X-Goog-Date=d')).toBe(
      'https://storage.googleapis.com/b/a.png'
    );
    expect(unsignedUrl('https://acct.blob.core.windows.net/c/a.png?sv=2024&se=2026&sp=r&sig=s%3D')).toBe(
      'https://acct.blob.core.windows.net/c/a.png'
    );
    expect(unsignedUrl(`https://acct.blob.core.windows.net/c/a.png?sv=2024&si=policy1&sr=b&sig=${'A'.repeat(43)}%3D`)).toBe(
      'https://acct.blob.core.windows.net/c/a.png'
    );
    expect(unsignedUrl(`https://cdn.example.test/a.png?Expires=9&KeyName=k1&Signature=${'b'.repeat(28)}`)).toBe(
      'https://cdn.example.test/a.png'
    );
    expect(unsignedUrl('https://b.s3.amazonaws.com/a.png?X-Amz-Signature=s&#38;w=8&#38;X-Amz-Credential=c')).toBe(
      'https://b.s3.amazonaws.com/a.png?w=8'
    );
    // Written into HTML, given back as written there.
    expect(unsignedUrl('https://b.s3.amazonaws.com/a.png?X-Amz-Signature=s&amp;w=8&amp;X-Amz-Credential=c')).toBe(
      'https://b.s3.amazonaws.com/a.png?w=8'
    );
    expect(
      urlSignatures(
        `https://b.s3.amazonaws.com/a.png?X-Amz-Signature=${'s'.repeat(20)}&X-Amz-Credential=AKIAEXAMPLE%2F20261210%2Fus&X-Amz-Date=d`
      )
    ).toEqual(['s'.repeat(20), 'AKIAEXAMPLE/20261210/us']);
    expect(urlSignatures('https://img.example.test/a.png?signature=abc')).toEqual([]);
    // Only what signs it: a parameter of the address's own is never taken for one.
    expect(urlSignatures(`https://b.s3.amazonaws.com/a.png?policy=public&X-Amz-Signature=${'f'.repeat(64)}&X-Amz-Credential=c`)).toEqual([
      'f'.repeat(64)
    ]);
  });

  it('is never in what is shown, wherever in it an address is', () => {
    const signed = 'https://b.s3.amazonaws.com/a.png?X-Amz-Signature=s1&X-Amz-Credential=c1';
    expect(
      withoutSignedUrls({
        a: [signed, `see ${signed}.`, `[x](${signed})`],
        b: 2,
        c: null,
        d: 'https://plain.example.test/?sig=1',
        [signed]: 1
      })
    ).toEqual({
      a: ['https://b.s3.amazonaws.com/a.png', 'see https://b.s3.amazonaws.com/a.png.', '[x](https://b.s3.amazonaws.com/a.png)'],
      b: 2,
      c: null,
      d: 'https://plain.example.test/?sig=1',
      'https://b.s3.amazonaws.com/a.png': 1
    });
  });

  it('keeps the identity an adapter gave a picture, and names an attachment by its file', () => {
    const ref = { $image: { url: 'https://v5.airtableusercontent.com/x/y', id: 'att1', alt: 'A' } };
    const r = mapRecord({ id: '1', name: 'A', img: ref }, { externalId: 'id', title: 'name', featuredImageUrl: 'img' }, {}, 0);
    expect(r.featuredImage).toEqual(ref);
    const named = mapRecord(item(1), MAPPING, FIELDS, 0).featuredImage as { $image: { name?: string } };
    expect(named.$image.name).toBe('attCover');
    // An attachment read only by its address has nothing else to be known by.
    const bare = mapRecord(
      { id: '1', name: 'A', img: attachment('attX', 1).url },
      { externalId: 'id', title: 'name', featuredImageUrl: 'img' },
      {},
      0
    );
    expect(bare.featuredImage).toEqual({ $image: { url: attachment('attX', 1).url } });
  });
});
