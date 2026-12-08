import { describe, expect, it } from 'vitest';
import { canonicalJson, fixedBytes, newId, readCanonicalJson, toBase64Url, transcript, utf8 } from '@shared/editorial/bytes';
import { checkStreamFrames, chunksFor, descriptorConsistent, frameBytes, sealStream } from '@shared/editorial/frames';
import {
  CHUNK_BYTES,
  MAX_ATTACHMENT_BYTES,
  MAX_ATTACHMENT_CHUNKS,
  MAX_GRANTS,
  MAX_MAILBOX_CIPHERTEXT_BYTES,
  MAX_PENDING_SUBMISSIONS,
  MAX_STRUCTURED_BYTES
} from '@shared/editorial/limits';
import {
  BODY_DESCRIPTOR_SCHEMA,
  GRANT_SCOPE_SCHEMA,
  ID_SCHEMA,
  quotaExceeded,
  SEALED_INVITE_SCHEMA,
  SUBMISSION_ENVELOPE_SCHEMA
} from '@shared/editorial/wire';
import { sealSubmission } from '@shared/editorial/envelope';
import { entryBody, makeWorld, NOW } from './editorial-fixtures';

describe('canonical JSON', () => {
  it('sorts members by UTF-16 code units, drops undefined, and writes numbers and strings as JSON does', () => {
    expect(canonicalJson({ b: 1, a: [true, null, 'x'], c: undefined, '10': 0, '9': 0, é: 1, Z: 2 })).toBe(
      '{"10":0,"9":0,"Z":2,"a":[true,null,"x"],"b":1,"é":1}'
    );
    expect(canonicalJson({ n: -0, f: 1e21, s: 'line\n"q"\u0001' })).toBe('{"f":1e+21,"n":0,"s":"line\\n\\"q\\"\\u0001"}');
    // Surrogate pairs sort by their code units, as RFC 8785 asks.
    expect(canonicalJson({ '\u{1F600}': 1, דּ: 2 })).toBe('{"\u{1F600}":1,"דּ":2}');
  });

  it('refuses what has no one spelling: non-finite numbers, lone surrogates, class instances, too deep', () => {
    expect(() => canonicalJson(NaN)).toThrow();
    expect(() => canonicalJson({ x: Infinity })).toThrow();
    expect(() => canonicalJson('\uD800')).toThrow();
    expect(() => canonicalJson(new Date(0))).toThrow();
    expect(() => canonicalJson(new Uint8Array(2))).toThrow();
    let deep: unknown = 1;
    for (let i = 0; i < 40; i++) deep = [deep];
    expect(() => canonicalJson(deep)).toThrow();
    // An array with a hole has no JSON spelling: JSON.stringify would write null, a join would write nothing.
    expect(() => canonicalJson(Array(2))).toThrow();
    // oxlint-disable-next-line eslint/no-sparse-arrays -- the canonical encoder refuses a sparse array
    expect(() => canonicalJson([1, , 3])).toThrow();
  });

  it('reads back only bytes written canonically, within the limit', () => {
    expect(readCanonicalJson(utf8('{"a":1,"b":[2]}'), 100)).toEqual({ a: 1, b: [2] });
    expect(readCanonicalJson(utf8('{"b":1,"a":1}'), 100)).toBeNull();
    expect(readCanonicalJson(utf8('{"a": 1}'), 100)).toBeNull();
    // A member named twice: JSON.parse keeps the last, so the bytes are not what canonicalJson writes.
    expect(readCanonicalJson(utf8('{"a":1,"a":2}'), 100)).toBeNull();
    expect(readCanonicalJson(Uint8Array.of(0x22, 0xc3, 0x28, 0x22), 100)).toBeNull();
    expect(readCanonicalJson(utf8('"\\ud800"'), 100)).toBeNull();
    expect(readCanonicalJson(utf8(`"${'é'.repeat(50)}"`), 101)).toBeNull();
    expect(readCanonicalJson(utf8(`"${'é'.repeat(50)}"`), 102)).toBe('é'.repeat(50));
    // A byte-order mark is a byte the sender never wrote: it is kept, and so refused.
    expect(readCanonicalJson(utf8('\uFEFF{"a":1}'), 100)).toBeNull();
  });

  it('labels every transcript so none is valid for another purpose', () => {
    const a = transcript('device-claim', { x: 1 });
    const b = transcript('bootstrap-claim', { x: 1 });
    expect(a).not.toEqual(b);
    expect(new TextDecoder().decode(a)).toBe('siteorigin-editorial/v1/device-claim\u0000{"x":1}');
    expect(() => transcript('Bad Label', {})).toThrow();
  });
});

describe('IDs and fixed-length values', () => {
  it('have one canonical spelling each', () => {
    const id = newId();
    expect(id).toHaveLength(22);
    expect(ID_SCHEMA.safeParse(id).success).toBe(true);
    // 22 characters carry four spare bits; set, they spell no 16-byte value.
    const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
    const sibling = id.slice(0, -1) + alphabet[alphabet.indexOf(id.at(-1)!) | 1];
    expect([ID_SCHEMA.safeParse(sibling).success, fixedBytes(sibling, 16) === null]).toEqual([false, true]);
    expect(ID_SCHEMA.safeParse(`${id}A`).success).toBe(false);
    expect(ID_SCHEMA.safeParse(toBase64Url(new Uint8Array(15))).success).toBe(false);
  });
});

describe('ceilings', () => {
  it('are the product’s numbers', () => {
    expect(MAX_MAILBOX_CIPHERTEXT_BYTES).toBe(128 * 1024 * 1024);
    expect(MAX_PENDING_SUBMISSIONS).toBe(100);
    expect(MAX_GRANTS).toBe(32);
    expect(MAX_STRUCTURED_BYTES).toBe(256 * 1024);
    expect(MAX_ATTACHMENT_BYTES).toBe(8 * 1024 * 1024);
    expect(CHUNK_BYTES).toBe(256 * 1024);
    expect(MAX_ATTACHMENT_CHUNKS).toBe(32);
  });

  it('let a mailbox fill to each limit and no further', () => {
    const usage = {
      cipherBytes: MAX_MAILBOX_CIPHERTEXT_BYTES - 10,
      pendingSubmissions: MAX_PENDING_SUBMISSIONS - 1,
      grants: MAX_GRANTS - 1
    };
    expect(quotaExceeded(usage, { cipherBytes: 10, pendingSubmissions: 1, grants: 1 })).toBeNull();
    expect(quotaExceeded(usage, { cipherBytes: 11 })).toBe('ciphertext');
    expect(quotaExceeded(usage, { pendingSubmissions: 2 })).toBe('submissions');
    expect(quotaExceeded(usage, { grants: 2 })).toBe('grants');
    // Adding nothing to a mailbox already over a limit still says so.
    expect(quotaExceeded({ ...usage, pendingSubmissions: MAX_PENDING_SUBMISSIONS + 1 }, {})).toBe('submissions');
    expect(quotaExceeded({ ...usage, cipherBytes: MAX_MAILBOX_CIPHERTEXT_BYTES + 1 }, {})).toBe('ciphertext');
  });

  it('frame a stream in full chunks and one last, the size of what is left', () => {
    expect([chunksFor(1), chunksFor(CHUNK_BYTES), chunksFor(CHUNK_BYTES + 1), chunksFor(MAX_ATTACHMENT_BYTES)]).toEqual([1, 1, 2, 32]);
    expect([frameBytes(CHUNK_BYTES + 1, 0), frameBytes(CHUNK_BYTES + 1, 1), frameBytes(CHUNK_BYTES + 1, 2)]).toEqual([
      CHUNK_BYTES + 16,
      17,
      -1
    ]);
    expect(descriptorConsistent({ plainBytes: CHUNK_BYTES, totalChunks: 1, cipherBytes: CHUNK_BYTES + 16 })).toBe(true);
    expect(descriptorConsistent({ plainBytes: CHUNK_BYTES, totalChunks: 2, cipherBytes: CHUNK_BYTES + 32 })).toBe(false);
    // The right number of chunks, the wrong sealed size.
    expect(descriptorConsistent({ plainBytes: CHUNK_BYTES, totalChunks: 1, cipherBytes: CHUNK_BYTES + 17 })).toBe(false);
    expect(descriptorConsistent({ plainBytes: 0, totalChunks: 0, cipherBytes: 0 })).toBe(false);
  });

  it('count a chunk still missing from a sparse list as missing', async () => {
    const { descriptor, frames } = await sealStream(
      new Uint8Array(32).fill(7),
      { m: 1 },
      { kind: 'body' },
      new Uint8Array(CHUNK_BYTES + 5)
    );
    expect(await checkStreamFrames(descriptor, frames)).toBe(true);
    const sparse: Uint8Array[] = [];
    sparse[1] = frames[1];
    sparse.length = 2;
    expect(await checkStreamFrames(descriptor, sparse)).toBe(false);
  });

  it('hold a submission envelope to eight pictures, 8 MiB each and 24 MiB together', async () => {
    const world = await makeWorld();
    const sealed = await sealSubmission({
      invitation: world.writer.invitation,
      assignmentId: world.brief.assignmentId,
      device: world.writer.device,
      body: entryBody(world, []),
      attachments: [],
      now: NOW
    });
    const descriptor = (plainBytes: number) => ({
      attachmentId: newId(),
      plainBytes,
      totalChunks: chunksFor(plainBytes),
      cipherBytes: plainBytes + 16 * chunksFor(plainBytes),
      cipherDigest: sealed.envelope.body.cipherDigest
    });
    const withAttachments = (sizes: number[]) =>
      SUBMISSION_ENVELOPE_SCHEMA.safeParse({ ...sealed.envelope, attachments: sizes.map(descriptor) }).success;
    const MiB = 1024 * 1024;
    expect(withAttachments([8 * MiB, 8 * MiB, 8 * MiB])).toBe(true);
    expect(withAttachments([8 * MiB, 8 * MiB, 8 * MiB, 1])).toBe(false);
    expect(withAttachments([8 * MiB + 1])).toBe(false);
    expect(withAttachments(Array(8).fill(1000))).toBe(true);
    expect(withAttachments(Array(9).fill(1000))).toBe(false);
    // Sealed keys: one for the owner, in key ID order.
    const wraps = sealed.envelope.wraps;
    expect(SUBMISSION_ENVELOPE_SCHEMA.safeParse({ ...sealed.envelope, wraps: [...wraps].reverse() }).success).toBe(false);
    expect(
      SUBMISSION_ENVELOPE_SCHEMA.safeParse({ ...sealed.envelope, wraps: wraps.filter((w) => w.recipient.kind !== 'owner') }).success
    ).toBe(false);
    // A body's sizes all agreeing, at the ceiling and one byte past it.
    const body = (plainBytes: number) => ({
      ...sealed.envelope.body,
      plainBytes,
      totalChunks: chunksFor(plainBytes),
      cipherBytes: plainBytes + 16 * chunksFor(plainBytes)
    });
    expect(BODY_DESCRIPTOR_SCHEMA.safeParse(body(MAX_STRUCTURED_BYTES)).success).toBe(true);
    expect(BODY_DESCRIPTOR_SCHEMA.safeParse(body(MAX_STRUCTURED_BYTES + 1)).success).toBe(false);
    expect(SUBMISSION_ENVELOPE_SCHEMA.safeParse({ ...sealed.envelope, body: body(MAX_STRUCTURED_BYTES + 1) }).success).toBe(false);
  });

  it('take a sealed invitation only as bytes that decode', () => {
    const iv = toBase64Url(new Uint8Array(12));
    expect(SEALED_INVITE_SCHEMA.safeParse({ iv, ciphertext: toBase64Url(new Uint8Array(40)) }).success).toBe(true);
    // 25 characters of the alphabet spell no whole number of bytes.
    expect(SEALED_INVITE_SCHEMA.safeParse({ iv, ciphertext: 'A'.repeat(25) }).success).toBe(false);
  });
});

describe('grant scopes', () => {
  it('never name a grant as its own reviewer, nor an assignment twice', async () => {
    const world = await makeWorld();
    const scope = world.writer.scope;
    expect(GRANT_SCOPE_SCHEMA.safeParse(scope).success).toBe(true);
    const self = { kind: 'grant' as const, grantId: scope.grantId, generation: 1, keyId: scope.keyId };
    expect(GRANT_SCOPE_SCHEMA.safeParse({ ...scope, assignments: [{ ...scope.assignments[0], reviewers: [self] }] }).success).toBe(false);
    expect(GRANT_SCOPE_SCHEMA.safeParse({ ...scope, assignments: [scope.assignments[0], scope.assignments[0]] }).success).toBe(false);
    // One reviewer named twice, by grant or by key.
    const reviewer = scope.assignments[0].reviewers[0];
    const twice = (second: typeof reviewer) =>
      GRANT_SCOPE_SCHEMA.safeParse({ ...scope, assignments: [{ ...scope.assignments[0], reviewers: [reviewer, second] }] }).success;
    expect(twice({ ...reviewer, keyId: toBase64Url(new Uint8Array(32).fill(1)) })).toBe(false);
    expect(twice({ ...reviewer, grantId: newId() })).toBe(false);
    expect(twice({ ...reviewer, grantId: newId(), keyId: toBase64Url(new Uint8Array(32).fill(1)) })).toBe(true);
    expect(GRANT_SCOPE_SCHEMA.safeParse({ ...scope, role: 'owner' }).success).toBe(false);
    expect(GRANT_SCOPE_SCHEMA.safeParse({ ...scope, authorId: 'jane' }).success).toBe(false);
  });
});
