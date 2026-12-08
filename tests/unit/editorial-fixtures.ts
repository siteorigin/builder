import { issueBrief, type Brief, type EntryDraft, type InvitationPayload, type SubmissionBody } from '../../src/shared/editorial/briefs';
import { fromBase64Url, newId, toBase64Url } from '../../src/shared/editorial/bytes';
import { newRecipientKey, type ReaderKey } from '../../src/shared/editorial/envelope';
import { importHpkePrivateKey, type HpkeKeyPair } from '../../src/shared/editorial/hpke';
import { mailboxIdForKeys } from '../../src/shared/editorial/mailbox';
import { generateSigningKeyPair, type SigningKeyPair } from '../../src/shared/editorial/signatures';
import type { GrantScope } from '../../src/shared/editorial/wire';

/**
 * A small editorial world for the tests: an owner with its keys, an Editor grant, and a contributor grant whose one
 * assignment is a new post the Editor reviews, with both invitations as their links open them.
 */

export const NOW = 1_780_000_000_000;
export const DAY = 24 * 60 * 60_000;

/** Bytes that start as a PNG, a JPEG or a WebP file and go on as `length` bytes in all. */
export function picture(kind: 'png' | 'jpeg' | 'webp', length: number, seed = 1): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(length);
  for (let i = 0; i < length; i++) out[i] = (i * 31 + seed * 17) & 0xff;
  const head =
    kind === 'png'
      ? [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]
      : kind === 'jpeg'
        ? [0xff, 0xd8, 0xff, 0xe0]
        : [0x52, 0x49, 0x46, 0x46, 1, 2, 3, 4, 0x57, 0x45, 0x42, 0x50];
  out.set(head);
  return out;
}

export const emptyDraft = (): EntryDraft => ({
  title: '',
  excerpt: '',
  body: [],
  featuredImage: null,
  credits: [],
  terms: {},
  values: {},
  seo: { title: '', description: '' }
});

/** A brief for a new post in “posts”, with custom fields of several kinds, two groupings and two credits on offer. */
export function entryBrief(assignmentId = newId()): Promise<Brief> {
  return issueBrief({
    v: 1,
    assignmentId,
    target: 'entry',
    title: 'A post on the spring open day',
    instructions: 'About 600 words, with a photo or two.',
    collection: { id: 'posts', name: 'Posts' },
    fields: [
      { name: 'subtitle', label: 'Subtitle', kind: 'string', required: true },
      { name: 'eventDate', label: 'Date', kind: 'date' },
      { name: 'rating', label: 'Rating', kind: 'number', min: 1, max: 5, integer: true },
      {
        name: 'tone',
        label: 'Tone',
        kind: 'enum',
        options: [
          { value: 'warm', label: 'Warm' },
          { value: 'formal', label: 'Formal' }
        ]
      },
      {
        name: 'related',
        label: 'Related',
        kind: 'reference',
        collectionId: 'posts',
        multiple: true,
        choices: [{ entryId: 'en_abcd1234', label: 'Last year' }]
      },
      {
        name: 'facts',
        label: 'Key facts',
        kind: 'list',
        itemLabel: 'Fact',
        fields: [
          { name: 'text', label: 'Text', kind: 'string', required: true },
          { name: 'photo', label: 'Photo', kind: 'image' }
        ]
      },
      { name: 'hero', label: 'Hero', kind: 'image', required: false }
    ],
    taxonomies: [
      {
        id: 'categories',
        label: 'Categories',
        terms: [
          { id: 'news', label: 'News' },
          { id: 'events', label: 'Events' }
        ]
      },
      { id: 'tags', label: 'Tags', terms: [{ id: 'spring', label: 'Spring' }] }
    ],
    credits: [{ authorId: 'jane', name: 'Jane Doe' }, { credit: 'Guest Writer' }],
    mode: 'create',
    entryId: null,
    snapshot: { ...emptyDraft(), featuredImage: { source: { assetId: 'as_logo' }, alt: 'Logo' } }
  });
}

/** A brief for a standalone prose page: an assigned privacy policy, its one region of text to revise. */
export function documentPageBrief(assignmentId = newId()): Promise<Brief> {
  return issueBrief({
    v: 1,
    assignmentId,
    target: 'document-page',
    title: 'Privacy policy',
    instructions: 'Plain English.',
    mode: 'assigned',
    pageId: 'pg_privacy',
    snapshot: {
      title: 'Privacy',
      routeHint: '/privacy-policy',
      seo: { title: 'Privacy', description: '' },
      regions: [{ regionId: 'body', label: 'Policy text', blocks: [{ type: 'p', spans: [{ text: 'We keep little.' }] }] }]
    }
  });
}

/** A brief for a page's copy: one section with a heading to rewrite. */
export function pageCopyBrief(assignmentId = newId()): Promise<Brief> {
  return issueBrief({
    v: 1,
    assignmentId,
    target: 'page-copy',
    title: 'Home page copy',
    instructions: '',
    pageId: 'pg_home',
    pageTitle: 'Home',
    sections: [
      {
        sectionId: 'hero',
        label: 'Hero',
        fields: [
          { fieldId: 'f1', kind: 'text', label: 'Heading', value: 'Welcome', locator: { at: 'prop', nodeId: 'n1', prop: 'heading' } }
        ]
      }
    ]
  });
}

export interface Party {
  /** The grant's or owner's X25519 key, as a reader opens with it. */
  reader: ReaderKey;
  publicKey: string;
}

export interface World {
  mailboxId: string;
  owner: Party & { signing: SigningKeyPair };
  editor: Party & { scope: GrantScope; device: SigningKeyPair; invitation: InvitationPayload };
  writer: Party & { scope: GrantScope; device: SigningKeyPair; invitation: InvitationPayload };
  brief: Brief;
}

async function party(kind: 'owner' | 'grant', grantId?: string): Promise<Party & { privateKey: string; keyId: string }> {
  const key = await newRecipientKey();
  const keyPair = await importHpkePrivateKey(fromBase64Url(key.privateKey)!);
  const recipient =
    kind === 'owner'
      ? { kind: 'owner' as const, keyId: key.keyId }
      : { kind: 'grant' as const, grantId: grantId!, generation: 1, keyId: key.keyId };
  return { reader: { recipient, keyPair }, publicKey: key.publicKey, privateKey: key.privateKey, keyId: key.keyId };
}

/**
 * The world, as of `now` (NOW by default): its grants last 30 days from then. Its writer is a Contributor unless
 * `writerRole` says otherwise. A `certified` world's mailbox ID is the
 * one its owner's keys make (mailboxIdForKeys), as a relay's mailbox requires; otherwise it is random.
 */
export async function makeWorld(
  options: {
    now?: number;
    certified?: boolean;
    brief?: Brief;
    writerRole?: 'contributor' | 'author';
    /** The owner's keys, as the key store opens them (EditorialAuthority's), in place of fresh ones. */
    owner?: { signing: SigningKeyPair; encryption: HpkeKeyPair; encryptionKeyId: string };
  } = {}
): Promise<World> {
  const now = options.now ?? NOW;
  const editorGrantId = newId();
  const writerGrantId = newId();
  const given = options.owner;
  const owner = given
    ? {
        reader: { recipient: { kind: 'owner' as const, keyId: given.encryptionKeyId }, keyPair: given.encryption },
        publicKey: toBase64Url(given.encryption.publicKey)
      }
    : await party('owner');
  const editor = await party('grant', editorGrantId);
  const writer = await party('grant', writerGrantId);
  const signing = given?.signing ?? (await generateSigningKeyPair());
  const brief = options.brief ?? (await entryBrief());
  const ownerKeys = { encryptionKey: owner.publicKey, signingKey: signing.publicKey };
  const mailboxId = options.certified ? await mailboxIdForKeys(ownerKeys) : newId();
  const editorScope: GrantScope = {
    grantId: editorGrantId,
    generation: 1,
    role: 'editor',
    keyId: editor.keyId,
    expiresAt: now + 30 * DAY,
    allowAttachments: true,
    assignments: []
  };
  const writerScope: GrantScope = {
    grantId: writerGrantId,
    generation: 1,
    role: options.writerRole ?? 'contributor',
    keyId: writer.keyId,
    expiresAt: now + 30 * DAY,
    allowAttachments: true,
    assignments: [
      { assignmentId: brief.assignmentId, reviewers: [{ kind: 'grant', grantId: editorGrantId, generation: 1, keyId: editor.keyId }] }
    ]
  };
  return {
    mailboxId,
    owner: { reader: owner.reader, publicKey: owner.publicKey, signing },
    editor: {
      reader: editor.reader,
      publicKey: editor.publicKey,
      scope: editorScope,
      device: await generateSigningKeyPair(),
      invitation: {
        v: 1,
        mailboxId,
        grant: { scope: editorScope, name: 'Ed' },
        grantKey: editor.privateKey,
        owner: ownerKeys,
        assignments: [],
        reviewing: [brief],
        writers: [{ grantId: writerGrantId, generation: 1, name: 'Sam' }],
        issuedAt: now
      }
    },
    writer: {
      reader: writer.reader,
      publicKey: writer.publicKey,
      scope: writerScope,
      device: await generateSigningKeyPair(),
      invitation: {
        v: 1,
        mailboxId,
        grant: { scope: writerScope, name: 'Sam', authorId: 'jane' },
        grantKey: writer.privateKey,
        owner: ownerKeys,
        assignments: [{ brief, reviewers: [{ grantId: editorGrantId, generation: 1, encryptionKey: editor.publicKey }] }],
        reviewing: [],
        issuedAt: now
      }
    },
    brief
  };
}

/** A draft answering the world's brief, with a photo attached and placed twice. */
export function entryBody(
  world: World,
  attachments: Array<{ attachmentId: string; kind: 'png' | 'jpeg' | 'webp'; bytes: number }>
): SubmissionBody {
  const first = attachments[0]?.attachmentId;
  return {
    v: 1,
    target: 'entry',
    assignmentId: world.brief.assignmentId,
    baseDigest: world.brief.baseDigest,
    note: 'Photos are mine.',
    attachments: attachments.map((a, i) => ({
      attachmentId: a.attachmentId,
      mediaType: `image/${a.kind}` as const,
      name: `photo-${i}.${a.kind}`,
      bytes: a.bytes
    })),
    draft: {
      title: 'Spring open day',
      excerpt: 'What we saw.',
      body: [
        { type: 'p', spans: [{ text: 'Hello ' }, { text: 'world', strong: true, link: { type: 'url', target: 'https://example.com/' } }] },
        ...(first ? [{ type: 'image' as const, image: { source: { attachmentId: first }, alt: 'The hall' }, caption: 'Morning' }] : [])
      ],
      featuredImage: first ? { source: { attachmentId: first }, alt: 'The hall' } : { source: { assetId: 'as_logo' }, alt: 'Logo' },
      credits: [{ credit: 'Guest Writer' }, { authorId: 'jane' }],
      terms: { categories: ['news', 'events'] },
      values: {
        subtitle: 'A morning out',
        eventDate: '2026-04-12',
        rating: 4,
        tone: 'warm',
        related: ['en_abcd1234'],
        facts: [{ id: 'f1', values: { text: 'Free entry' } }]
      },
      seo: { title: 'Spring open day', description: 'A morning out.' }
    }
  };
}
