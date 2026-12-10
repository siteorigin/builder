/**
 * Mapped pictures keep a stable identity (#5364): a source whose picture addresses are signed and change on every read
 * (Airtable's attachments, Notion's files) names each picture by the source's own ID for it, or by its address without
 * the signature, so an unchanged record is neither fetched again nor written again, while a replaced picture is. The
 * signature never reaches a Test or the assistant.
 */
import { describe, expect, it } from 'vitest';
import type { ProjectState, SourceDoc, SourceMapping } from '@shared/types';
import type { EditOperation } from '@shared/ops';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { runSync } from '../../src/main/sources/run';
import type { SourceAdapter } from '../../src/main/sources/registry';
import { recordHash } from '../../src/main/sources/hash';
import { mapRecord } from '../../src/main/sources/mapping';
import { planSourceSync, syncOperations } from '../../src/main/sources/reconcile';
import { imageKey, isImageRef, type FieldKinds, type NormalizedRecord, type SyncRequest } from '../../src/main/sources/protocol';

const FIELDS: FieldKinds = { photo: 'image', shots: { type: 'list', cells: { pic: 'image', caption: 'string' }, max: 20 } };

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
        }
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
    const id = `as_${assets.length + 1}`;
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
    assetIds.set(key, id);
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
      (r.values?.shots as Array<Record<string, unknown>>)[0].pic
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
      const two = await run([item(2, pics)], { known: known(first) });
      // Only the record's pictures, the replaced one among them.
      expect(two.fetched).toHaveLength(3);
      const { plan } = land(next, recordsOf(two.reply));
      expect(plan.updates.map((u) => u.record.externalId)).toEqual(['rec1']);
    }
  });

  it('shows a Test no signature, in the records or as the source sent them', async () => {
    const { reply, fetched } = await run([item(1)], { mode: 'sample', offline: true });
    expect(fetched).toEqual([]);
    expect(reply.ok).toBe(true);
    const shown = JSON.stringify(reply);
    expect(shown).not.toMatch(/X-Amz-(Signature|Credential|Security-Token)/);
    expect(shown).toContain('prod-files-secure.s3.us-west-2.amazonaws.com/ws-1111/file-photo/file-photo.png');
  });

  it('keeps a picture with a plain address named by its address, as before', () => {
    const r = mapRecord({ id: '1', name: 'A', img: 'https://cdn.example.test/a.png?w=800' }, { featuredImageUrl: 'img', externalId: 'id', title: 'name' }, {}, 0);
    expect(r.featuredImage).toEqual({ $image: { url: 'https://cdn.example.test/a.png?w=800' } });
  });
});
