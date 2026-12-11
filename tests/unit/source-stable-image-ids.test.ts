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
  imageAddressProblem,
  imageKey,
  isImageRef,
  textImageAsset,
  textImages,
  unsignedUrl,
  withoutSignedUrls,
  withoutTextSignatures,
  type FieldKinds,
  type NormalizedRecord,
  type SyncRequest
} from '../../src/main/sources/protocol';
import { createSyncRunner, type SyncHandle } from '../../src/main/sources/client';
import { inspectSource, sampleSource } from '../../src/main/sources/sync';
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
      // Nor an Airtable attachment's address, signed in its path (#5365): only its stand-in.
      expect(shown).not.toMatch(/airtableusercontent\.com\/v3|sig1AbC/);
      expect(shown).toContain('https://airtableusercontent.com/');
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
              throw new AdapterError('invalid', `the server said ${signed} is gone`);
            }
          } as unknown as SourceAdapter
        },
        fetchImage: async () => expect.unreachable('nothing is fetched')
      }
    );
    expect(reply).toMatchObject({
      ok: false,
      code: 'invalid',
      detail: 'the server said https://prod-files-secure.s3.us-west-2.amazonaws.com/ws-1111/file-z/file-z.png?x-id=GetObject is gone'
    });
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
    // Two files with one ID at two addresses are two pictures, and so are two IDs at one address.
    expect(key(at(1, 'https://cdn.example.test/other.png'))).not.toBe(key(at(1)));
    expect(key({ ...at(1), img: { ...at(1).img, id: 'asset-8' } })).not.toBe(key(at(1)));
    const tagged = (etag: string) => key({ ...at(1), img: { id: 'asset-7', url: at(1).img.url, etag } });
    expect(tagged('e2')).not.toBe(tagged('e1'));
    expect(tagged('e1')).toBe(tagged('e1'));
    // Said by the object giving the address, or with no ID at all.
    const nested = (etag: string, read = 1) =>
      key({ id: '1', name: 'A', img: { asset: { id: 'a1', url: notionFile('file-n', read).file.url, etag } } });
    expect(nested('e1', 2)).toBe(nested('e1', 1));
    expect(nested('e2')).not.toBe(nested('e1'));
    // Two pictures that share a file's ID, each described under an ID of its own, are two.
    const wrapped = (outer: string) =>
      key({ id: '1', name: 'A', img: { id: outer, asset: { id: 'a1', url: attachment('attW', 1).url, etag: 'e1' } } });
    expect(wrapped('w1')).not.toBe(wrapped('w2'));
    // An ID that is itself a signed address is the same ID at every read.
    expect(wrapped(notionFile('file-w', 2).file.url)).toBe(wrapped(notionFile('file-w', 1).file.url));
    const bare = (etag: string, read = 1) => key({ id: '1', name: 'A', img: { url: notionFile('file-b', read).file.url, etag } });
    expect(bare('e1', 2)).toBe(bare('e1', 1));
    expect(bare('e2')).not.toBe(bare('e1'));
  });

  it('knows a converter’s signed picture by its file, given no ID', () => {
    const ref = (read: number) =>
      shapeConverted(
        {
          externalId: '1',
          title: 'A',
          featuredImage: { $image: { url: notionFile('file-c', read).file.url } },
          values: {
            photo: { $image: { url: notionFile('file-d', read).file.url } },
            shots: [{ id: 'r1', pic: { $image: { url: notionFile('file-e', read).file.url } } }]
          }
        },
        FIELDS
      ) as NormalizedRecord;
    expect(recordHash(ref(2))).toBe(recordHash(ref(1)));
    const r = ref(1);
    const ids = [r.featuredImage, r.values!.photo, (r.values!.shots as unknown as Array<{ pic: unknown }>)[0].pic].map(
      (pic) => (pic as { $image: { id?: string } }).$image.id
    );
    for (const id of ids) expect(id).toMatch(/^url:/);
    expect(new Set(ids).size).toBe(3);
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

  it('writes no signed address into an entry’s text, and keeps the record the same at a rotated one', async () => {
    const mapping = { ...MAPPING, body: 'body', bodyFormat: 'html' as const, values: { ...MAPPING.values, original: 'photo.file.url' } };
    const linked = (read: number) => ({
      ...item(read),
      body: `<p>Get <a href="${notionFile('file-pdf', read).file.url.replace(/&/g, '&amp;')}">the file</a>.</p>`
    });
    const read = async (n: number, known: Record<string, string> = {}) => {
      const fetched: string[] = [];
      const reply = await runSync(
        { id: 1, adapter: 'fixture', config: {}, mapping, fields: FIELDS, secrets: {}, known },
        {
          adapters: { fixture: adapterOf(() => [linked(n)]) },
          fetchImage: async (url) => (fetched.push(url), { bytes: new Uint8Array([1, 2, 3]), mime: 'image/png' })
        }
      );
      return { records: recordsOf(reply), fetched };
    };
    const one = await read(1);
    const [r] = one.records;
    // The text and the link say the file's own address; the pictures are still fetched where they are.
    expect(r.values?.original).toBe(
      'https://prod-files-secure.s3.us-west-2.amazonaws.com/ws-1111/file-photo/file-photo.png?x-id=GetObject'
    );
    expect(JSON.stringify(r.body)).toContain('/file-pdf/file-pdf.png?x-id=GetObject');
    expect(JSON.stringify({ ...r, featuredImage: null, values: { ...r.values, photo: null, shots: null } })).not.toMatch(
      /X-Amz-(Signature|Credential)|deadbeef/
    );
    expect(one.fetched).toContain(notionFile('file-photo', 1).file.url);
    const { next } = land(project(), one.records);
    expect(JSON.stringify(next.collections.team.entries)).not.toMatch(/X-Amz-(Signature|Credential)|deadbeef/);
    // Read again at new addresses, the record is the same one: nothing fetched, nothing written.
    const two = await read(2, known(one.records));
    expect(two.fetched).toEqual([]);
    expect(land(next, two.records).plan.updates).toEqual([]);
  });

  it('keeps a list row’s ID, a record’s ID and a picture’s words free of a signature that rotates', async () => {
    // A row with no key of its own, known by what it holds: a signed address in a cell beside its picture.
    const unkeyed = { ...MAPPING, values: { shots: { path: 'shots', fields: { pic: 'pic[0]', caption: 'caption' } } } };
    const rowItem = (read: number) => ({
      ...item(read),
      id: `https://api.example.test/rec1?X-Amz-Signature=sig${read}&X-Amz-Credential=c${read}`,
      cover: [{ ...attachment('attCover', read), alt: notionFile('file-alt', read).file.url }],
      shots: [{ caption: `From ${notionFile('file-cap', read).file.url}`, pic: [attachment('attShot', read)] }]
    });
    const read = async (n: number, known: Record<string, string> = {}) => {
      const fetched: string[] = [];
      const reply = await runSync(
        { id: 1, adapter: 'fixture', config: {}, mapping: unkeyed, fields: FIELDS, secrets: {}, known },
        {
          adapters: { fixture: adapterOf(() => [rowItem(n)]) },
          fetchImage: async (url) => (fetched.push(url), { bytes: new Uint8Array([1, 2, 3]), mime: 'image/png' })
        }
      );
      return { records: recordsOf(reply), fetched };
    };
    const one = await read(1);
    const [r] = one.records;
    // Its ID, as every detail of it, without the signature: the same record on every read.
    expect(r.externalId).toBe('https://api.example.test/rec1');
    expect((r.featuredImage as { $image: { alt?: string } }).$image.alt).toBe(
      'https://prod-files-secure.s3.us-west-2.amazonaws.com/ws-1111/file-alt/file-alt.png?x-id=GetObject'
    );
    const { next } = land(project(), one.records);
    const saved = Object.fromEntries(
      Object.values(next.collections.team.entries).map((e) => [e.source!.externalId, e.source!.contentHash])
    );
    expect(JSON.stringify(next.collections.team.entries)).not.toMatch(/X-Amz-(Signature|Credential)|sig1|deadbeef/);
    const two = await read(2, saved);
    expect(two.fetched).toEqual([]);
    expect((two.records[0].values!.shots as unknown as Array<{ id: string }>)[0].id).toBe(
      (r.values!.shots as unknown as Array<{ id: string }>)[0].id
    );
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

describe('a picture in text that says who it is (#5369)', () => {
  it('is fetched from its address and known by who it is, however that is spelled', () => {
    const url = 'https://cdn.example.test/a.png?w=800';
    // At most 512 characters as it is, however long escaping makes it.
    for (const id of ['notion:abc', 'a:b%c/d e', 'café/日本', 'x'.repeat(512), ':'.repeat(512)])
      expect(textImages([{ type: 'image', assetId: textImageAsset(url, id), alt: 'A' }])).toEqual([{ url, id, alt: 'A' }]);
    // One that says nothing of who it is is written and read as before.
    expect(textImageAsset(url)).toBe(`$image:${url}`);
    expect(textImages([{ type: 'image', assetId: textImageAsset(url), alt: '' }])).toEqual([{ url }]);
    // Saying who it is in a way no picture is (nothing, too long, unreadable) gives no address a picture is at.
    for (const assetId of [
      `$image:id::${url}`,
      `$image:id:${'x'.repeat(513)}:${url}`,
      textImageAsset(url, ':'.repeat(513)),
      `$image:id:%E0%A4%A:${url}`
    ]) {
      const [img] = textImages([{ type: 'image', assetId, alt: '' }]);
      expect(img.id).toBeUndefined();
      expect(imageAddressProblem(img.url)).toBe('a picture is not at a web address');
    }
  });

  it('is the same in a record at a rotated address, and shows a Test no signature', () => {
    const block = (read: number, id = 'notion:abc', caption?: string) => ({
      type: 'image',
      assetId: textImageAsset(notionFile('file-t', read).file.url, id),
      alt: '',
      ...(caption ? { caption } : {})
    });
    const record = (read: number, id?: string, caption?: string): NormalizedRecord => ({
      externalId: 'p1',
      title: 'A',
      body: [block(read, id, caption)] as never
    });
    expect(recordHash(record(2))).toBe(recordHash(record(1)));
    expect(recordHash(record(1, 'notion:def'))).not.toBe(recordHash(record(1)));
    // What is said of it is part of the record: only its address is not.
    expect(recordHash(record(2, undefined, 'Ours'))).toBe(recordHash(record(1, undefined, 'Ours')));
    expect(recordHash(record(1, undefined, 'Ours'))).not.toBe(recordHash(record(1)));
    expect(recordHash(record(1, undefined, 'Theirs'))).not.toBe(recordHash(record(1, undefined, 'Ours')));
    // Kept as given in what is written (it is where the picture is fetched from), and without its signature in what is shown.
    expect(withoutTextSignatures(record(1)).body).toEqual([block(1)]);
    const shown = withoutSignedUrls(record(1));
    expect(JSON.stringify(shown)).not.toMatch(/X-Amz-(Signature|Credential|Security-Token)|deadbeef/);
    expect((shown.body![0] as { assetId: string }).assetId).toBe(
      '$image:id:notion%3Aabc:https://prod-files-secure.s3.us-west-2.amazonaws.com/ws-1111/file-t/file-t.png?x-id=GetObject'
    );
    // A file named with brackets in its address too, where it is fetched from: an address alone, or a picture's asset.
    const bracketed = notionFile('file-t', 1).file.url.replace('file-t.png', 'file-t (1)[2].png'.replace(' ', '%20'));
    const unsigned = 'https://prod-files-secure.s3.us-west-2.amazonaws.com/ws-1111/file-t/file-t%20(1)[2].png?x-id=GetObject';
    expect(
      withoutSignedUrls({ assetId: textImageAsset(bracketed, 'notion:abc'), url: bracketed, plain: textImageAsset(bracketed) })
    ).toEqual({
      assetId: `$image:id:notion%3Aabc:${unsigned}`,
      url: unsigned,
      plain: `$image:${unsigned}`
    });
    // An address inside one, or beside it in text, still loses its own.
    const inner = notionFile('file-i', 1).file.url;
    const innerUnsigned = 'https://prod-files-secure.s3.us-west-2.amazonaws.com/ws-1111/file-i/file-i.png?x-id=GetObject';
    expect(withoutSignedUrls(`https://docs.example/#photos(${inner})`)).toBe(`https://docs.example/#photos(${innerUnsigned})`);
    expect(withoutSignedUrls(`See (${inner}) and ${inner}.`)).toBe(`See (${innerUnsigned}) and ${innerUnsigned}.`);
  });
});

describe('a Notion page’s pictures in a Test (#5369)', () => {
  it('are shown without their signatures, in the records and as the source sent them', async () => {
    const picture = {
      object: 'block',
      id: 'blk-1',
      type: 'image',
      has_children: false,
      image: { type: 'file', file: { url: notionFile('file-p', 1).file.url, expiry_time: '2026-12-10T01:00:00.000Z' }, caption: [] }
    };
    const items = [{ ...item(1), page: [picture] }];
    const spawn = (): SyncHandle => {
      const e = new EventEmitter();
      return {
        postMessage: (m: SyncRequest) =>
          void runSync(m, {
            adapters: { fixture: adapterOf(() => structuredClone(items)) },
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
    const source = { ...(s.sources!.people as SourceDoc), mapping: { ...MAPPING, body: 'page' } };
    const tested = await sampleSource(deps, s, source, { offline: true });
    expect(tested).toMatchObject({ ok: true, total: 1 });
    const inspected = await inspectSource(deps, s, source);
    expect(inspected).toMatchObject({ ok: true, total: 1 });
    // The record as it would be written names the picture by its block and file, and where it is without its signature;
    // so does the page as Notion sent it.
    const unsigned = 'https://prod-files-secure.s3.us-west-2.amazonaws.com/ws-1111/file-p/file-p.png?x-id=GetObject';
    const shownRecords = (tested as { records: NormalizedRecord[] }).records;
    expect((shownRecords[0].body![0] as { assetId: string }).assetId).toMatch(
      new RegExp(`^\\$image:id:notion%3A[0-9a-f]{64}:${unsigned.replace(/[.?]/g, '\\$&')}$`)
    );
    expect((tested as { raw: Array<{ page: Array<{ image: { file: { url: string } } }> }> }).raw[0].page[0].image.file.url).toBe(unsigned);
    for (const shown of [JSON.stringify(tested), JSON.stringify(inspected)]) {
      expect(shown).not.toMatch(/X-Amz-(Signature|Credential|Security-Token)|deadbeef/);
      expect(shown).toContain('https://prod-files-secure.s3.us-west-2.amazonaws.com/ws-1111/file-p/file-p.png?x-id=GetObject');
    }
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
    expect(unsignedUrl(`https://acct.blob.core.windows.net/c/a.png?sv=2024&se=2026&sp=r&sig=${'Q'.repeat(43)}%3D`)).toBe(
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
    // A signed address given whole to a picture service loses its signature, the service's own parameters kept.
    const inner = notionFile('file-p', 1).file.url;
    expect(unsignedUrl(`https://site.example.test/_next/image?url=${encodeURIComponent(inner)}&w=640`)).toBe(
      `https://site.example.test/_next/image?url=${encodeURIComponent(unsignedUrl(inner)!)}&w=640`
    );
    expect(unsignedUrl('https://site.example.test/_next/image?url=https%3A%2F%2Fcdn.example.test%2Fa.png&w=640')).toBeNull();
    // Wrapped in as many services as are followed, each family loses its signature at the innermost address.
    const wrap = (u: string, n: number): string => (n ? wrap(`https://p${n}.example.test/i?url=${encodeURIComponent(u)}&w=1`, n - 1) : u);
    const signed = [
      inner,
      'https://d.cloudfront.net/a.png?Expires=9&Signature=s~1&Key-Pair-Id=K1&w=4',
      'https://acct.blob.core.windows.net/c/a.png?sv=2024-01-01&se=2030-01-01&sr=b&sp=r&sig=' + 'a'.repeat(40)
    ];
    for (const u of signed) expect(unsignedUrl(wrap(u, 8))).toBe(wrap(unsignedUrl(u)!, 8));
    // One wrapped deeper is never kept as given: it becomes a digest of itself, so two such addresses stay two.
    const deep = (u: string) => unsignedUrl(wrap(u, 9))!;
    for (const u of signed) {
      expect(deep(u)).not.toMatch(/Signature|sig%3D|X-Amz|Key-Pair/i);
      let text = deep(u);
      for (let i = 0; i < 9; i++) text = decodeURIComponent(text);
      expect(text).toMatch(/p9\.example\.test\/i\?url=[0-9a-f]{64}&w=1/);
    }
    expect(deep(signed[1])).not.toBe(deep(signed[2]));
    const digest = (u: string) => createHash('sha256').update(u).digest('hex');
    for (const u of signed) {
      let text = deep(u);
      for (let i = 0; i < 9; i++) text = decodeURIComponent(text);
      expect(text).toContain(`p9.example.test/i?url=${digest(u)}&w=1`);
    }
    const variant = signed[1].replace('w=4', 'w=8');
    expect(deep(variant)).not.toBe(deep(signed[1]));
    // Half a character pair in a nested address is written back, never refused.
    // A whole pair (an emoji) is kept as it is.
    const emoji = `https://p.example.test/i?url=${encodeURIComponent(`${inner}&n=\u{1F600}`)}&w=1`;
    expect(unsignedUrl(emoji)).toBe(`https://p.example.test/i?url=${encodeURIComponent(`${unsignedUrl(inner)}&n=\u{1F600}`)}&w=1`);
    // A short address nested past what is read is never made longer by its digest.
    const short = wrap('//a.b', 9);
    expect(unsignedUrl(short)!.length).toBeLessThanOrEqual(short.length);
    for (const half of ['\uD800', '\uDC00']) {
      const halfPair = `https://p.example.test/i?url=${encodeURIComponent(`${inner}&n=`)}${half}&w=1`;
      expect(unsignedUrl(halfPair)).toBe(`https://p.example.test/i?url=${encodeURIComponent(`${unsignedUrl(inner)}&n=\uFFFD`)}&w=1`);
    }
    // Each separator is written back as it was written, so nothing given back is longer than what was read.
    const pad = `&#${'0'.repeat(200)}38;`;
    const padded = `https://b.s3.amazonaws.com/a.png?X-Amz-Signature=s${pad}X-Amz-Credential=c&#38;a=1&#38;b=2`;
    expect(unsignedUrl(padded)).toBe('https://b.s3.amazonaws.com/a.png?a=1&#38;b=2');
    const many = `https://b.s3.amazonaws.com/a.png?a=1${pad}b=2${'&c=3'.repeat(50)}&X-Amz-Signature=s&X-Amz-Credential=c`;
    expect(unsignedUrl(many)).toBe(`https://b.s3.amazonaws.com/a.png?a=1${pad}b=2${'&c=3'.repeat(50)}`);
    // Two addresses written with different separators stay two.
    expect(unsignedUrl(`${inner}&#x026;w=640`)).toBe(`${unsignedUrl(inner)}&#x026;w=640`);
    expect(unsignedUrl(`${inner}&amp;w=640`)).toBe(`${unsignedUrl(inner)}&amp;w=640`);
    // Deep but unsigned, within what is read, stays as given.
    expect(unsignedUrl(wrap('https://cdn.example.test/a.png', 8))).toBeNull();
    // Cloudflare Images' private pictures, and only there.
    expect(unsignedUrl('https://imagedelivery.net/acct/img-1/public?exp=1700000000&sig=abc123')).toBe(
      'https://imagedelivery.net/acct/img-1/public'
    );
    expect(unsignedUrl('https://img.example.test/a.png?exp=1&sig=2')).toBeNull();
    // Written into HTML, given back as written there.
    expect(unsignedUrl('https://b.s3.amazonaws.com/a.png?X-Amz-Signature=s&amp;w=8&amp;X-Amz-Credential=c')).toBe(
      'https://b.s3.amazonaws.com/a.png?w=8'
    );
    // A parameter of the address's own, whatever it is called, stays.
    expect(unsignedUrl(`https://b.s3.amazonaws.com/a.png?policy=${'p'.repeat(20)}&X-Amz-Signature=s&X-Amz-Credential=c`)).toBe(
      `https://b.s3.amazonaws.com/a.png?policy=${'p'.repeat(20)}`
    );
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
