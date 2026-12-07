import { describe, expect, it } from 'vitest';
import { createInvitation } from '../../src/shared/editorial/bootstrap';
import { issueBrief, type Brief, type SubmissionBody } from '../../src/shared/editorial/briefs';
import { fromBase64Url, newId, randomBytes, toBase64Url } from '../../src/shared/editorial/bytes';
import { decisionAuthorityProblem, sealDecision, sealSubmission, submissionDigest } from '../../src/shared/editorial/envelope';
import type { MailboxMessage, Receipt } from '../../src/shared/editorial/mailbox';
import { generateSigningKeyPair, signingKeyId, type SigningKeyPair } from '../../src/shared/editorial/signatures';
import type { SubmissionEnvelope } from '../../src/shared/editorial/wire';
import {
  changeCount,
  compareRevision,
  diffBlocks,
  diffSequence,
  diffText,
  type DiffRow,
  type DiffSection,
  type Revision
} from '../../relay/writer/diff';
import { openForReview, type ReviewInput } from '../../relay/writer/review-open';
import { documentPageBrief, entryBody, makeWorld, NOW, pageCopyBrief, type World } from './editorial-fixtures';
import { claimFor, frames64, photoSubmission } from './mailbox-fixtures';

/**
 * An Editor's review queue in the browser writer (relay/writer/), its pure parts: comparing a revision with what it is
 * reviewed against (diff.ts), and opening a submission the queue fetched only when the owner's records say this
 * Editor may (review-open.ts). The queue's screens and its decisions run in relay-writer-browser.test.ts.
 */

const same = (text: string) => ({ op: 'same', text });
const add = (text: string) => ({ op: 'add', text });
const del = (text: string) => ({ op: 'del', text });

/** Both sides of a comparison, read back from its operations. */
const sides = (ops: { op: string; text: string }[]) => [
  ops
    .filter((o) => o.op !== 'add')
    .map((o) => o.text)
    .join(''),
  ops
    .filter((o) => o.op !== 'del')
    .map((o) => o.text)
    .join('')
];

describe('comparing words', () => {
  it('marks only the words that changed, a rewritten phrase as one change', () => {
    expect(diffText('The gates opened at nine.', 'The gates opened at ten sharp.')).toEqual([
      same('The gates opened at '),
      del('nine'),
      add('ten sharp'),
      same('.')
    ]);
    expect(diffText('one two three', 'one four five three')).toEqual([same('one '), del('two'), add('four five'), same(' three')]);
    expect(diffText('', 'New')).toEqual([add('New')]);
    expect(diffText('Gone', '')).toEqual([del('Gone')]);
    expect(diffText('', '')).toEqual([]);
  });

  it('always reads back as both texts, whatever they are', () => {
    const words = ['a', 'b', 'c', 'the', ' ', '  ', ',', '.', '’', 'naïve', '😀', '\n'];
    let seed = 7;
    const pick = () => words[(seed = (seed * 1103515245 + 12345) % 2 ** 31) % words.length];
    for (let t = 0; t < 400; t++) {
      const a = Array.from({ length: t % 17 }, pick).join('');
      const b = Array.from({ length: (t * 7) % 19 }, pick).join('');
      expect(sides(diffText(a, b))).toEqual([a, b]);
    }
  });

  it('finds the shortest edit between two sequences, and gives up past its bound', () => {
    const steps = diffSequence(['a', 'b', 'c', 'a', 'b', 'b', 'a'], ['c', 'b', 'a', 'b', 'a', 'c'])!;
    expect(steps.filter((s) => s.op !== 'same')).toHaveLength(5);
    const long = Array.from({ length: 400 }, (_, i) => `w${i}`);
    expect(
      diffSequence(
        long,
        long.map((w) => `${w}x`),
        50
      )
    ).toBeNull();
    // Too different to compare in reasonable time: the whole of one removed, the whole of the other added.
    const many = Array.from({ length: 1000 }, (_, i) => `w${i}`);
    const [before, after] = [many.join(' '), many.map((w) => `${w}x`).join(' ')];
    expect(diffText(before, after)).toEqual([del(before), add(after)]);
  });
});

describe('comparing rich text', () => {
  const photo = (id: string) => `photo:${id}`;

  it('keeps what is the same, marks what was added or removed, and compares a block changed in place word by word', () => {
    const diff = diffBlocks(
      [
        { type: 'h2', spans: [{ text: 'Opening' }] },
        { type: 'p', spans: [{ text: 'The gates opened at nine.' }] },
        { type: 'p', spans: [{ text: 'Cut this.' }] },
        { type: 'hr' }
      ],
      [
        { type: 'h2', spans: [{ text: 'Opening' }] },
        { type: 'p', spans: [{ text: 'The gates opened at ten.' }] },
        { type: 'hr' },
        { type: 'p', spans: [{ text: 'A new ending.' }] }
      ],
      photo
    );
    expect(diff.map((d) => d.op)).toEqual(['same', 'change', 'del', 'same', 'add']);
    const changed = diff[1] as Extract<(typeof diff)[number], { op: 'change' }>;
    expect(changed.text).toEqual([same('The gates opened at '), del('nine'), add('ten'), same('.')]);
    expect(changed.retyped).toBe(false);
    expect(changed.formatting).toBe(false);
  });

  it('says when a block became another kind, or only its formatting or links changed', () => {
    const [retyped] = diffBlocks([{ type: 'p', spans: [{ text: 'Title' }] }], [{ type: 'h2', spans: [{ text: 'Title' }] }], photo);
    expect(retyped).toMatchObject({ op: 'change', retyped: true, text: [same('Title')] });
    const [bolded] = diffBlocks(
      [{ type: 'p', spans: [{ text: 'Read more' }] }],
      [{ type: 'p', spans: [{ text: 'Read more', link: { type: 'url', target: 'https://example.com/' } }] }],
      photo
    );
    expect(bolded).toMatchObject({ op: 'change', formatting: true, text: [same('Read more')] });
  });

  it('compares a list’s items, a table’s cells and a picture’s file and caption', () => {
    const [list] = diffBlocks(
      [{ type: 'ul', items: [[{ text: 'Tea' }], [{ text: 'Cake' }]] }],
      [{ type: 'ul', items: [[{ text: 'Tea' }], [{ text: 'Scones' }], [{ text: 'Jam' }]] }],
      photo
    );
    expect(list.op).toBe('change');
    expect((list as { items: { op: string }[] }).items.map((i) => i.op)).toEqual(['same', 'change', 'add']);
    const [table] = diffBlocks(
      [{ type: 'table', rows: [[[{ text: 'a' }], [{ text: 'b' }]]] }],
      [{ type: 'table', rows: [[[{ text: 'a' }], [{ text: 'c' }]]] }],
      photo
    );
    expect((table as { cells: unknown }).cells).toEqual([[[same('a')], [del('b'), add('c')]]]);
    // The same attachment ID holding another file is another picture.
    const image = { type: 'image' as const, image: { source: { attachmentId: newId() }, alt: 'Hall' }, caption: 'Morning' };
    const [kept] = diffBlocks([image], [image], () => 'photo:same');
    expect(kept.op).toBe('same');
    const [swapped] = diffBlocks(
      [image],
      [{ ...image, caption: 'Noon' }],
      () => 'photo:old',
      () => 'photo:new'
    );
    expect(swapped).toMatchObject({ op: 'change', picture: true, text: [del('Morning'), add('Noon')] });
  });
});

const rows = (sections: DiffSection[]): Record<string, DiffRow> =>
  Object.fromEntries(sections.flatMap((s) => s.rows.map((r) => [`${s.title}/${r.label}`, r])));
const changed = (sections: DiffSection[]) => sections.flatMap((s) => s.rows.filter((r) => r.changed).map((r) => `${s.title}/${r.label}`));

describe('comparing a revision', () => {
  it('lists every field of an entry against its brief, marking what changed and keeping false and zero as values', async () => {
    const world = await makeWorld();
    const attachmentId = newId();
    const body = entryBody(world, [{ attachmentId, kind: 'png', bytes: 100 }]);
    const revision: Revision = { body, photos: [{ attachmentId, name: 'photo-0.png', key: 'photo:aaa' }] };
    const sections = compareRevision(world.brief, null, revision);
    expect(sections.map((s) => s.title)).toEqual(['Entry', 'Posts details', 'Search engines', 'Photos attached']);
    const all = rows(sections);
    expect(all['Entry/Title']).toMatchObject({ changed: true, value: { kind: 'text', ops: [add('Spring open day')] } });
    expect(all['Entry/Byline'].value).toEqual({ kind: 'text', ops: [add('Guest Writer, Jane Doe')] });
    expect(all['Entry/Categories'].value).toEqual({ kind: 'text', ops: [add('News, Events')] });
    expect(all['Entry/Tags'].changed).toBe(false);
    expect(all['Entry/Featured image']).toMatchObject({ changed: true, value: { kind: 'image', after: { source: { attachmentId } } } });
    expect(all['Posts details/Tone'].value).toEqual({ kind: 'text', ops: [add('Warm')] });
    expect(all['Posts details/Related'].value).toEqual({ kind: 'text', ops: [add('Last year')] });
    expect(all['Posts details/Key facts, Fact 1: Text'].value).toEqual({ kind: 'text', ops: [add('Free entry')] });
    expect(all['Posts details/Hero'].changed).toBe(false);
    expect(all['Photos attached/photo-0.png']).toMatchObject({ changed: true, value: { before: null } });

    // Against itself, nothing changed; a later revision shows only what it changed.
    expect(changeCount(compareRevision(world.brief, revision, revision))).toBe(0);
    const zero = structuredClone(body);
    if (zero.target === 'entry') zero.draft.values.rating = 0;
    const next: Revision = { body: zero, photos: revision.photos };
    expect(changed(compareRevision(world.brief, revision, next))).toEqual(['Posts details/Rating']);
    expect(rows(compareRevision(world.brief, revision, next))['Posts details/Rating'].value).toEqual({
      kind: 'text',
      ops: [del('4'), add('0')]
    });
  });

  it('tells a new file under a photo’s old ID from the same file kept', async () => {
    const world = await makeWorld();
    const attachmentId = newId();
    const body = entryBody(world, [{ attachmentId, kind: 'png', bytes: 100 }]);
    const first: Revision = { body, photos: [{ attachmentId, name: 'photo-0.png', key: 'photo:one' }] };
    const kept: Revision = { body, photos: [{ attachmentId, name: 'photo-0.png', key: 'photo:one' }] };
    const replaced: Revision = { body, photos: [{ attachmentId, name: 'photo-0.png', key: 'photo:two' }] };
    expect(changed(compareRevision(world.brief, first, kept))).toEqual([]);
    expect(changed(compareRevision(world.brief, first, replaced))).toEqual([
      'Entry/Body',
      'Entry/Featured image',
      'Photos attached/photo-0.png',
      'Photos attached/photo-0.png'
    ]);
  });

  it('lays a prose page’s rewritten regions over its brief, so a later revision that leaves one out shows it restored', async () => {
    const brief = await documentPageBrief();
    const base = {
      v: 1 as const,
      target: 'document-page' as const,
      assignmentId: brief.assignmentId,
      baseDigest: brief.baseDigest,
      attachments: []
    };
    const first: SubmissionBody = {
      ...base,
      draft: {
        title: 'Privacy',
        routeHint: '/privacy-policy',
        seo: { title: 'Privacy', description: '' },
        regions: [{ regionId: 'body', blocks: [{ type: 'p', spans: [{ text: 'We keep nothing.' }] }] }]
      }
    };
    const second: SubmissionBody = { ...first, draft: { ...first.draft, title: 'Your privacy', regions: [] } } as SubmissionBody;
    const vsBrief = compareRevision(brief, null, { body: first, photos: [] });
    expect(changed(vsBrief)).toEqual(['Page/Policy text']);
    const region = rows(vsBrief)['Page/Policy text'].value as { kind: 'rich'; blocks: { op: string; text?: unknown }[] };
    expect(region.blocks).toMatchObject([{ op: 'change', text: [same('We keep '), del('little'), add('nothing'), same('.')] }]);
    const vsFirst = compareRevision(brief, { body: first, photos: [] }, { body: second, photos: [] });
    expect(changed(vsFirst)).toEqual(['Page/Title', 'Page/Policy text']);
  });

  it('compares a page’s copy field by field, section by section', async () => {
    const brief = await pageCopyBrief();
    const body: SubmissionBody = {
      v: 1,
      target: 'page-copy',
      assignmentId: brief.assignmentId,
      baseDigest: brief.baseDigest,
      attachments: [],
      draft: { changes: [{ fieldId: 'f1', value: 'Welcome home' }] }
    };
    const sections = compareRevision(brief, null, { body, photos: [] });
    expect(sections.map((s) => s.title)).toEqual(['Hero']);
    expect(rows(sections)['Hero/Heading']).toMatchObject({ changed: true, value: { kind: 'text', ops: [same('Welcome'), add(' home')] } });
    // A revision that drops a change puts the field back as the brief had it.
    expect(changeCount(compareRevision(brief, { body, photos: [] }, { body: { ...body, draft: { changes: [] } }, photos: [] }))).toBe(1);
  });

  it('compares a worksheet’s rich text, pictures and table cells', async () => {
    const brief = (await issueBrief({
      v: 1,
      assignmentId: newId(),
      target: 'page-copy',
      title: 'About page',
      instructions: '',
      pageId: 'pg_about',
      pageTitle: 'About',
      sections: [
        {
          sectionId: 's1',
          label: 'Story',
          fields: [
            {
              fieldId: 'r1',
              kind: 'richtext',
              label: 'Story',
              value: [{ type: 'p', spans: [{ text: 'Founded in 1990.' }] }],
              locator: { at: 'node', nodeId: 'n1' }
            },
            {
              fieldId: 'i1',
              kind: 'image',
              label: 'Portrait',
              value: { source: { assetId: 'as_1' }, alt: 'Founder' },
              locator: { at: 'prop', nodeId: 'n2', prop: 'image' }
            },
            {
              fieldId: 'c1',
              kind: 'cell',
              label: 'Price',
              value: [{ text: '$10' }],
              locator: { at: 'table-cell', nodeId: 'n3', prop: 'rows', rowId: 'r1', columnId: 'c1' }
            }
          ]
        }
      ]
    })) as Brief;
    const body: SubmissionBody = {
      v: 1,
      target: 'page-copy',
      assignmentId: brief.assignmentId,
      baseDigest: brief.baseDigest,
      attachments: [],
      draft: {
        changes: [
          { fieldId: 'r1', value: [{ type: 'p', spans: [{ text: 'Founded in 1991.' }] }] },
          { fieldId: 'i1', value: { source: { assetId: 'as_1' }, alt: 'Our founder' } },
          { fieldId: 'c1', value: [{ text: '$12' }] }
        ]
      }
    };
    const all = rows(compareRevision(brief, null, { body, photos: [] }));
    expect(all['Story/Story']).toMatchObject({
      changed: true,
      value: { kind: 'rich', blocks: [{ op: 'change', text: [same('Founded in '), del('1990'), add('1991'), same('.')] }] }
    });
    expect(all['Story/Portrait']).toMatchObject({
      changed: true,
      value: { kind: 'image', before: { alt: 'Founder' }, after: { alt: 'Our founder' } }
    });
    expect(all['Story/Price']).toMatchObject({
      changed: true,
      value: { kind: 'rich', blocks: [{ op: 'change', text: [same('$'), del('10'), add('12')] }] }
    });
  });
});

// ---- Opening what the queue fetched ----

/**
 * The writer's grant as the owner registered it and its link bound the writer's device: what the mailbox serves. With
 * `signedBy`, a registration of the same grant signed by another key, as no one but the owner should be able to make.
 */
async function writerProof(world: World, signedBy?: SigningKeyPair) {
  const invitation = signedBy
    ? { ...world.writer.invitation, owner: { ...world.writer.invitation.owner, signingKey: signedBy.publicKey } }
    : world.writer.invitation;
  const { fragment, header, registration } = await createInvitation(invitation, signedBy ?? world.owner.signing);
  const claim = await claimFor(
    fragment,
    {
      v: 1,
      mailboxId: world.mailboxId,
      grantId: header.grant.grantId,
      generation: header.grant.generation,
      lookupId: header.lookupId,
      inviteDigest: registration.inviteDigest,
      nonce: toBase64Url(randomBytes(32)),
      challengeExpiresAt: NOW + 60_000
    },
    world.writer.device
  );
  return { registration, claim };
}

async function fetched(world: World, sizes: number[] = [300_000]) {
  const { sealed, photos } = await photoSubmission(world, NOW, sizes);
  const receipt: Receipt = {
    kind: 'submission',
    messageId: sealed.envelope.context.submissionId,
    digest: await submissionDigest(sealed.envelope),
    seq: 3,
    acceptedAt: NOW,
    expiresAt: NOW + 30 * 86_400_000
  };
  const message: MailboxMessage = { receipt, envelope: sealed.envelope, body: frames64(sealed.body), signer: await writerProof(world) };
  const chunks = new Map(sealed.envelope.attachments.map((a, i) => [a.attachmentId, sealed.attachments[i]]));
  const input: ReviewInput = {
    invitation: world.editor.invitation,
    listed: receipt,
    message,
    reader: world.editor.reader.keyPair,
    chunk: async (attachmentId, index) => chunks.get(attachmentId)?.[index] ?? null
  };
  return { input, sealed, photos };
}

describe('opening a submission for review', () => {
  it('opens one sealed to the Editor for a brief it reviews, from a writer the owner registered, photos and all', async () => {
    const world = await makeWorld({ certified: true });
    const { input, photos } = await fetched(world);
    const opened = await openForReview(input);
    if (!opened.ok) throw new Error(opened.problem);
    expect(opened.value.body.target).toBe('entry');
    expect(opened.value.writer.scope.grantId).toBe(world.writer.scope.grantId);
    expect(opened.value.writer.encryptionKey).toBe(world.writer.publicKey);
    expect(opened.value.brief.assignmentId).toBe(world.brief.assignmentId);
    expect(Buffer.from(opened.value.attachments[0].bytes).equals(Buffer.from(photos[0].bytes))).toBe(true);
  });

  it('refuses one outside the Editor’s briefs, not naming it, not sealed to it, or not as listed, before fetching a photo', async () => {
    const world = await makeWorld({ certified: true });
    const { input } = await fetched(world);
    let fetchedChunks = 0;
    const counting = {
      ...input,
      chunk: async (id: string, i: number) => {
        fetchedChunks++;
        return input.chunk(id, i);
      }
    };
    const refused = async (change: Partial<ReviewInput>) => {
      const outcome = await openForReview({ ...counting, ...change });
      expect(outcome).toMatchObject({ ok: false, reason: 'refused' });
    };

    // A brief this Editor does not review, or the same assignment issued again on another base.
    await refused({ invitation: { ...world.editor.invitation, reviewing: [] } });
    const other = { ...world.brief, baseDigest: toBase64Url(randomBytes(32)) };
    await refused({ invitation: { ...world.editor.invitation, reviewing: [other] } });
    // Another Editor grant, or another generation of this one.
    const scope = { ...world.editor.invitation.grant.scope, generation: 2 };
    await refused({ invitation: { ...world.editor.invitation, grant: { ...world.editor.invitation.grant, scope } } });
    // A writer the owner never registered: the registration is signed by another key.
    await refused({ message: { ...input.message, signer: await writerProof(world, await generateSigningKeyPair()) } });
    await refused({ message: { ...input.message, signer: null } });
    // Another message than the one listed.
    await refused({ listed: { ...input.listed, seq: input.listed.seq + 1 } });
    await refused({ listed: { ...input.listed, digest: toBase64Url(randomBytes(32)) } });
    // A link that is not an Editor's opens nothing for review.
    await refused({ invitation: world.writer.invitation });
    expect(fetchedChunks).toBe(0);
  });

  it('refuses a submission whose writer’s grant does not name the Editor as its reviewer', async () => {
    const world = await makeWorld({ certified: true });
    // The writer's assignment names no reviewer, so its submission is sealed to the owner alone.
    world.writer.scope.assignments[0].reviewers = [];
    world.writer.invitation.assignments[0].reviewers = [];
    const { input } = await fetched(world);
    expect(await openForReview(input)).toMatchObject({ ok: false, reason: 'refused' });
  });

  it('stops, to be tried again, when a photo’s part cannot be fetched (the owner collected it meanwhile)', async () => {
    const world = await makeWorld({ certified: true });
    const { input } = await fetched(world);
    const outcome = await openForReview({ ...input, chunk: async (id, i) => (i === 1 ? null : input.chunk(id, i)) });
    expect(outcome).toMatchObject({ ok: false, reason: 'unavailable' });
  });

  it('refuses a damaged photo or body even when the envelope checks out', async () => {
    const world = await makeWorld({ certified: true });
    const { input, sealed } = await fetched(world);
    const flipped = new Uint8Array(sealed.attachments[0][0]);
    flipped[5] ^= 1;
    expect(await openForReview({ ...input, chunk: async (id, i) => (i === 0 ? flipped : input.chunk(id, i)) })).toMatchObject({
      ok: false,
      reason: 'refused'
    });
    const body = [...input.message.body];
    const bytes = fromBase64Url(body[0])!;
    bytes[3] ^= 1;
    body[0] = toBase64Url(bytes);
    expect(await openForReview({ ...input, message: { ...input.message, body } })).toMatchObject({ ok: false, reason: 'refused' });
  });

  it('signs an approval for exactly the revision reviewed: it never stands for a later one', async () => {
    const world = await makeWorld({ certified: true });
    const first = await sealSubmission({
      invitation: world.writer.invitation,
      assignmentId: world.brief.assignmentId,
      device: world.writer.device,
      body: entryBody(world, []),
      attachments: [],
      now: NOW
    });
    const edited = entryBody(world, []);
    if (edited.target === 'entry') edited.draft.title = 'Spring open day, revised';
    const later = await sealSubmission({
      invitation: world.writer.invitation,
      assignmentId: world.brief.assignmentId,
      device: world.writer.device,
      body: edited,
      attachments: [],
      now: NOW + 1
    });
    const approval = await sealDecision({
      mailboxId: world.mailboxId,
      signer: { kind: 'grant', grantId: world.editor.scope.grantId, generation: 1, device: world.editor.device },
      subject: { submissionId: first.envelope.context.submissionId, envelopeDigest: await submissionDigest(first.envelope) },
      ownerKey: world.owner.publicKey,
      writer: { grantId: world.writer.scope.grantId, generation: 1, encryptionKey: world.writer.publicKey },
      body: { v: 1, decision: 'accept' }
    });
    const ownerKeyId = (world.owner.reader.recipient as { keyId: string }).keyId;
    const ownerSigningKeyId = await signingKeyId(world.owner.signing.publicKey);
    const check = (subject: SubmissionEnvelope) =>
      decisionAuthorityProblem(approval.envelope, subject, {
        ownerSigningKeyId,
        ownerKeyId,
        subjectGrant: world.writer.scope,
        signerGrant: world.editor.scope
      });
    expect(await check(first.envelope)).toBeNull();
    expect(await check(later.envelope)).toMatch(/another submission/);
  });
});
