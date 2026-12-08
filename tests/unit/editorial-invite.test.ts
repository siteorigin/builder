/**
 * Minting a contributor's link from the Contributors dialog (#4344): what the dialog offers to give a writer, the draft it
 * sends, and the invitation made of it, read from the project as it is now; and a reissue, which gives the same
 * assignments again.
 */
import { describe, expect, it } from 'vitest';
import type { EditOperation } from '@shared/ops';
import type { ProjectState } from '@shared/types';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { INVITATION_PAYLOAD_SCHEMA } from '@shared/editorial/briefs';
import { createInvitation } from '@shared/editorial/bootstrap';
import { INVITE_DRAFT_SCHEMA, type InviteDraft } from '@shared/editorial/management';
import { mailboxIdForKeys } from '@shared/editorial/mailbox';
import { fromBase64Url, newId } from '@shared/editorial/bytes';
import { importHpkePrivateKey } from '@shared/editorial/hpke';
import { generateSigningKeyPair } from '@shared/editorial/signatures';
import { newOwnerKeys, NO_TRUST, type EditorialAuthority, type StoredGrant } from '../../src/main/editorial/keys';
import { contributorTargets, draftAssignments, InviteError, inviteFor, reissueAssignments } from '../../src/main/editorial/invite';

const NOW = 1_780_000_000_000;
const DAY = 24 * 60 * 60_000;
const GRANT = newId();

const run = (s: ProjectState, ops: EditOperation[]) => applyOperations(s, ops).state;

/** A site with an author, a collection of stories with one, and an About page holding a text section. */
function site(): ProjectState {
  const owner = { kind: 'page' as const, id: 'pg_about001' };
  return run(createStarterState('blank', 'Harbour', false), [
    { type: 'author.create', authorId: 'au_ana1', name: 'Ana Diaz' } as EditOperation,
    { type: 'collection.create', collectionId: 'stories', name: 'Stories', route: '/stories/' } as EditOperation,
    { type: 'entry.create', collectionId: 'stories', entryId: 'en_story1', title: 'Spring open day', draft: false } as EditOperation,
    {
      type: 'asset.add',
      asset: {
        id: 'as_cover1',
        name: 'Harbour at dawn',
        file: 'static/assets/harbour-1a2b3c4d.jpg',
        mime: 'image/jpeg',
        bytes: 1000,
        width: 1600,
        height: 900,
        hash: 'h',
        kind: 'image',
        createdAt: '2026-01-01T00:00:00Z'
      }
    } as EditOperation,
    // A required picture always has a default in the library; a new entry's brief shows none of it.
    {
      type: 'collection.create',
      collectionId: 'gallery',
      name: 'Gallery',
      route: '/gallery/',
      fields: { cover: { type: 'image', label: 'Cover', required: true, default: { assetId: 'as_cover1', alt: 'Harbour at dawn' } } }
    } as EditOperation,
    // A list whose rows each need a photo: one a new entry may leave out, however few rows it takes once it has any.
    {
      type: 'collection.create',
      collectionId: 'walks',
      name: 'Walks',
      route: '/walks/',
      fields: {
        stops: {
          type: 'list',
          label: 'Stops',
          itemLabel: 'Stop',
          titleField: 'name',
          min: 1,
          fields: { name: { type: 'string', label: 'Name', required: true }, photo: { type: 'image', label: 'Photo', required: true } }
        }
      }
    } as EditOperation,
    { type: 'page.create', pageId: 'pg_about001', title: 'About', route: '/about/' } as EditOperation,
    { type: 'page.create', pageId: 'pg_empty001', title: 'Contact', route: '/contact/' } as EditOperation,
    {
      type: 'node.insert',
      owner,
      newNodeId: 'n_text0001',
      componentId: 'content.text',
      props: { heading: 'Our story', body: [{ type: 'p', spans: [{ text: 'Since 1990.' }] }] }
    } as EditOperation
  ]);
}

/** A mailbox's authority, its owner's keys opened as the key store opens them. */
async function authority(): Promise<EditorialAuthority> {
  const owner = await newOwnerKeys();
  const signing = await generateSigningKeyPair();
  const encryption = await importHpkePrivateKey(fromBase64Url(owner.encryption.privateKey)!);
  const mailboxId = await mailboxIdForKeys({ signingKey: signing.publicKey, encryptionKey: owner.encryption.publicKey });
  return {
    mailboxId,
    relay: 'https://siteorigin.link',
    provisioned: true,
    published: {},
    owner: { encryption, encryptionKeyId: owner.encryption.keyId, signing },
    grants: []
  };
}

const draft = (over: Partial<InviteDraft> = {}): InviteDraft =>
  INVITE_DRAFT_SCHEMA.parse({
    name: 'Sam Rivers',
    role: 'author',
    authorId: 'au_ana1',
    days: 7,
    allowAttachments: false,
    targets: [
      { kind: 'collection', collectionId: 'stories' },
      { kind: 'entry', collectionId: 'stories', entryId: 'en_story1' },
      { kind: 'new-page', title: 'Privacy policy' },
      { kind: 'prose-page', pageId: 'pg_about001' },
      { kind: 'page-copy', pageId: 'pg_about001' }
    ],
    instructions: 'Keep it short.',
    trust: { autoAccept: false, autoDeploy: null },
    ...over
  });

describe('what a link can give its writer', () => {
  it('offers the collections and their entries, the pages with prose or copy, and the site’s authors', () => {
    const targets = contributorTargets(site());
    expect(targets.collections.find((c) => c.id === 'stories')).toEqual({
      id: 'stories',
      name: 'Stories',
      entries: [{ id: 'en_story1', title: 'Spring open day' }]
    });
    expect(targets.prosePages).toContainEqual({ id: 'pg_about001', title: 'About' });
    expect(targets.copyPages).toContainEqual({ id: 'pg_about001', title: 'About' });
    // A page with no prose to write is not offered for its text.
    expect(targets.prosePages.map((p) => p.id)).not.toContain('pg_empty001');
    expect(targets.authors).toEqual([{ id: 'au_ana1', name: 'Ana Diaz' }]);
  });
});

describe('the draft the dialog sends', () => {
  it('refuses Auto-accept for a Contributor, Auto-deploy without Auto-accept, nothing to write, and the same thing twice', () => {
    const base = {
      name: 'Sam',
      role: 'contributor',
      authorId: null,
      days: 7,
      allowAttachments: true,
      targets: [{ kind: 'collection', collectionId: 'stories' }],
      instructions: '',
      trust: { autoAccept: false, autoDeploy: null }
    };
    expect(INVITE_DRAFT_SCHEMA.safeParse(base).success).toBe(true);
    expect(INVITE_DRAFT_SCHEMA.safeParse({ ...base, trust: { autoAccept: true, autoDeploy: null } }).success).toBe(false);
    expect(INVITE_DRAFT_SCHEMA.safeParse({ ...base, role: 'author', trust: { autoAccept: false, autoDeploy: 'vercel1' } }).success).toBe(
      false
    );
    expect(INVITE_DRAFT_SCHEMA.safeParse({ ...base, role: 'author', trust: { autoAccept: true, autoDeploy: 'vercel1' } }).success).toBe(
      true
    );
    expect(INVITE_DRAFT_SCHEMA.safeParse({ ...base, targets: [] }).success).toBe(false);
    expect(INVITE_DRAFT_SCHEMA.safeParse({ ...base, targets: [base.targets[0], base.targets[0]] }).success).toBe(false);
    // A new page is the same one whatever its title's case and spaces.
    const pages = [
      { kind: 'new-page', title: 'Privacy policy' },
      { kind: 'new-page', title: '  privacy POLICY ' }
    ];
    expect(INVITE_DRAFT_SCHEMA.safeParse({ ...base, targets: pages }).success).toBe(false);
    expect(INVITE_DRAFT_SCHEMA.safeParse({ ...base, targets: [pages[0], { kind: 'new-page', title: 'Terms' }] }).success).toBe(true);
    // A window the dialog does not offer, and a field it does not send.
    expect(INVITE_DRAFT_SCHEMA.safeParse({ ...base, days: 3 }).success).toBe(false);
    expect(INVITE_DRAFT_SCHEMA.safeParse({ ...base, extra: 1 }).success).toBe(false);
  });
});

describe('a new link’s invitation', () => {
  it('gives each target as a brief read from the project, credited to the author, under a signed scope of its window and photos', async () => {
    const state = site();
    const a = await authority();
    const d = draft();
    const payload = await inviteFor(
      state,
      a,
      {
        grantId: GRANT,
        generation: 1,
        role: d.role,
        name: d.name,
        authorId: d.authorId,
        days: d.days,
        allowAttachments: d.allowAttachments,
        assignments: draftAssignments(state, d)
      },
      NOW
    );
    expect(INVITATION_PAYLOAD_SCHEMA.safeParse(payload).success).toBe(true);
    expect(payload.mailboxId).toBe(a.mailboxId);
    expect(payload.grant).toMatchObject({ name: 'Sam Rivers', authorId: 'au_ana1' });
    expect(payload.grant.scope).toMatchObject({
      grantId: GRANT,
      generation: 1,
      role: 'author',
      expiresAt: NOW + 7 * DAY,
      allowAttachments: false
    });
    // Nobody reviews what the dialog's links send but the owner.
    expect(payload.grant.scope.assignments.every((x) => x.reviewers.length === 0)).toBe(true);
    expect(payload.reviewing).toEqual([]);
    const briefs = payload.assignments.map((x) => x.brief);
    // A page's copy is always an assignment of what is there: its brief names no mode.
    expect(briefs.map((b) => [b.target, 'mode' in b ? b.mode : null, b.title])).toEqual([
      ['entry', 'create', 'Write a new entry for Stories'],
      ['entry', 'assigned', 'Revise “Spring open day”'],
      ['document-page', 'create', 'Draft the Privacy policy page'],
      ['document-page', 'assigned', 'Revise the text of “About”'],
      ['page-copy', null, 'Rewrite the copy of “About”']
    ]);
    expect(briefs.every((b) => b.instructions === 'Keep it short.')).toBe(true);
    // The new entry is credited to the link's author, who is the one credit offered first.
    const entry = briefs[0];
    if (entry.target !== 'entry') throw new Error('Not an entry.');
    expect(entry.snapshot.credits).toEqual([{ authorId: 'au_ana1' }]);
    const page = briefs[2];
    if (page.target !== 'document-page' || page.mode !== 'create') throw new Error('Not a new page.');
    expect(page.snapshot).toMatchObject({ title: 'Privacy policy', routeHint: '/privacy-policy/' });
    // It signs: the owner's link is made of it as it is.
    await expect(createInvitation(payload, a.owner.signing)).resolves.toMatchObject({ fragment: expect.any(String) });
  });

  it('refuses an author no longer in the directory, and an entry or page that is gone, in the owner’s words', async () => {
    const state = site();
    const a = await authority();
    const input = (d: InviteDraft) => ({
      grantId: newId(),
      generation: 1,
      role: d.role,
      name: d.name,
      authorId: d.authorId,
      days: d.days,
      allowAttachments: d.allowAttachments,
      assignments: draftAssignments(state, d)
    });
    const refusal = (d: InviteDraft) =>
      inviteFor(state, a, input(d), NOW).then(
        () => null,
        (e: unknown) => e as Error
      );
    const author = await refusal(draft({ authorId: 'au_gone1' }));
    expect(author).toBeInstanceOf(InviteError);
    expect(author?.message).toBe('That author is no longer in the site’s directory.');
    // The extractors' own words, never the plain fallback.
    for (const target of [
      { kind: 'entry', collectionId: 'stories', entryId: 'en_gone1' },
      { kind: 'prose-page', pageId: 'pg_gone001' }
    ] as const) {
      const e = await refusal(draft({ targets: [target] }));
      expect(e).toBeInstanceOf(InviteError);
      expect(e?.message).not.toMatch(/cannot be given to a writer as it is/);
    }
  });

  it('refuses a link without photos for a new entry that must have a picture, and makes it with them', async () => {
    const state = site();
    const a = await authority();
    const d = draft({ targets: [{ kind: 'collection', collectionId: 'gallery' }] });
    const input = (allowAttachments: boolean) => ({
      grantId: newId(),
      generation: 1,
      role: d.role,
      name: d.name,
      authorId: null,
      days: d.days,
      allowAttachments,
      assignments: draftAssignments(state, d)
    });
    await expect(inviteFor(state, a, input(false), NOW)).rejects.toThrow(
      '“Write a new entry for Gallery” needs a picture in Cover, and this link does not take photos.'
    );
    await expect(inviteFor(state, a, input(true), NOW)).resolves.toMatchObject({ grant: { scope: { allowAttachments: true } } });
    // Rows whose photo is required, in a list the entry may leave out.
    const walks = {
      ...input(false),
      assignments: draftAssignments(state, draft({ targets: [{ kind: 'collection', collectionId: 'walks' }] }))
    };
    await expect(inviteFor(state, a, walks, NOW)).resolves.toMatchObject({ grant: { scope: { allowAttachments: false } } });
    // One that asks for none is made without photos.
    const stories = { ...input(false), assignments: draftAssignments(state, draft()) };
    await expect(inviteFor(state, a, stories, NOW)).resolves.toMatchObject({ grant: { scope: { allowAttachments: false } } });
  });
});

describe('a reissue', () => {
  it('gives the same assignments again, under their own IDs and wording, read from the project as it is now', async () => {
    const state = site();
    const a = await authority();
    const d = draft();
    const first = await inviteFor(
      state,
      a,
      {
        grantId: GRANT,
        generation: 1,
        role: d.role,
        name: d.name,
        authorId: d.authorId,
        days: d.days,
        allowAttachments: d.allowAttachments,
        assignments: draftAssignments(state, d)
      },
      NOW
    );
    const link = await createInvitation(first, a.owner.signing);
    const stored: StoredGrant = {
      registration: link.registration,
      briefs: first.assignments.map((x) => x.brief),
      name: d.name,
      authorId: 'au_ana1',
      days: 7,
      deviceKey: null,
      claimedBefore: null,
      revoked: false,
      policy: NO_TRUST
    };
    // The entry was renamed since: the reissue reads it as it is now, under the title it was given.
    const now = run(state, [
      { type: 'entry.update', collectionId: 'stories', entryId: 'en_story1', title: 'Summer open day' } as EditOperation
    ]);
    const again = await inviteFor(
      now,
      a,
      {
        grantId: GRANT,
        generation: 2,
        role: d.role,
        name: d.name,
        authorId: 'au_ana1',
        days: 7,
        allowAttachments: false,
        assignments: reissueAssignments(stored)
      },
      NOW + DAY
    );
    const before = first.assignments.map((x) => x.brief);
    const after = again.assignments.map((x) => x.brief);
    expect(after.map((b) => [b.assignmentId, b.title, b.instructions, b.target, 'mode' in b ? b.mode : null])).toEqual(
      before.map((b) => [b.assignmentId, b.title, 'Keep it short.', b.target, 'mode' in b ? b.mode : null])
    );
    const entry = after[1];
    if (entry.target !== 'entry') throw new Error('Not an entry.');
    expect(entry.snapshot?.title).toBe('Summer open day');
    // A new grant key, under the next generation, for the same window from now.
    expect(again.grant.scope).toMatchObject({ generation: 2, expiresAt: NOW + DAY + 7 * DAY });
    expect(again.grant.scope.keyId).not.toBe(first.grant.scope.keyId);
  });
});
