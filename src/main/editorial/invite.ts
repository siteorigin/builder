/**
 * Minting a contributor's link (#4344): what the owner chose in the Contributors dialog (InviteDraft), made into the
 * briefs a writer is given, read from the project as it is now, and the invitation their link opens (InvitationPayload),
 * which EditorialService.issueGrant signs, keeps and has the relay register.
 *
 * Every grant the dialog issues names no reviewer, and an Editor's names nothing to review: an Editor writes its own
 * assignments, under the trust the owner gives an Editor. Naming an Editor to review a writer needs both links issued
 * together (the writer's scope names the Editor's key, and the Editor's sealed invitation carries the writer's briefs),
 * which this dialog does not do yet.
 *
 * A reissue (a writer who moved to another browser, or a link the owner wants to replace) gives the same things again:
 * each assignment under its own ID and wording, its brief read afresh from the project, under the next generation, a
 * new grant key and a new link (reissueAssignments).
 */
import { projectAuthors } from '@shared/authors';
import type { Brief, InvitationPayload } from '@shared/editorial/briefs';
import { newId, toBase64Url } from '@shared/editorial/bytes';
import { LABEL_MAX } from '@shared/editorial/content';
import { newRecipientKey } from '@shared/editorial/envelope';
import { EDITORIAL_VERSION } from '@shared/editorial/limits';
import type { ContributorTargets, InviteDraft, InviteTarget } from '@shared/editorial/management';
import { slugify } from '@shared/routes';
import type { ProjectState } from '@shared/types';
import { documentPageRegions, extractDocumentPageBrief, extractPageCopyBrief, pageCopySlots } from '@engine/editorial-pages';
import { entryBriefProblem, issueEntryBrief } from '@pipeline/editorial-entries';
import type { EditorialAuthority, StoredGrant } from './keys';

const DAY = 24 * 60 * 60_000;

/** Why a link cannot be made as asked, in the owner's words. */
export class InviteError extends Error {}

const own = <T>(rec: Record<string, T> | undefined, key: string): T | undefined => (rec && Object.hasOwn(rec, key) ? rec[key] : undefined);
const clip = (text: string) => (text.length > LABEL_MAX ? `${text.slice(0, LABEL_MAX - 1)}…` : text);
const named = (text: string | undefined, fallback: string) => (text ?? '').trim() || fallback;

/** One assignment as a reissue gives it again: its ID, its wording and what it is about. */
interface Assignment {
  assignmentId: string;
  title: string;
  instructions: string;
  dueAt?: number;
  target: InviteTarget;
  /** For an existing page's prose: the parts of it given, by region ID. */
  regions?: string[];
}

/** What the dialog offers to give a writer, as the project is now. */
export function contributorTargets(state: ProjectState): ContributorTargets {
  const collections: ContributorTargets['collections'] = [];
  for (const [id, c] of Object.entries(state.collections ?? {})) {
    if (entryBriefProblem(state, id)) continue;
    collections.push({
      id,
      name: named(c.settings.name, id),
      entries: Object.values(c.entries ?? {})
        .filter((e) => e && typeof e === 'object')
        .map((e) => ({ id: e.id, title: named(e.title, 'Untitled') }))
    });
  }
  const prosePages: ContributorTargets['prosePages'] = [];
  const copyPages: ContributorTargets['copyPages'] = [];
  for (const [id, page] of Object.entries(state.pages ?? {})) {
    const title = named(page.title, 'Untitled page');
    if (documentPageRegions(state, id).length) prosePages.push({ id, title });
    if (pageCopySlots(state, id).length) copyPages.push({ id, title });
  }
  const authors = Object.values(projectAuthors(state)).map((a) => ({ id: a.id, name: named(a.name, a.id) }));
  return { collections, prosePages, copyPages, authors };
}

/** The title an assignment is given for `target`, from what the project calls it. */
function titleOf(state: ProjectState, target: InviteTarget): string {
  switch (target.kind) {
    case 'collection': {
      const c = own(state.collections, target.collectionId);
      return clip(`Write a new entry for ${named(c?.settings.name, target.collectionId)}`);
    }
    case 'entry': {
      const e = own(own(state.collections, target.collectionId)?.entries, target.entryId);
      return clip(`Revise “${named(e?.title, 'Untitled')}”`);
    }
    case 'new-page':
      return clip(`Draft the ${target.title.trim()} page`);
    case 'prose-page':
      return clip(`Revise the text of “${named(own(state.pages, target.pageId)?.title, 'Untitled page')}”`);
    case 'page-copy':
      return clip(`Rewrite the copy of “${named(own(state.pages, target.pageId)?.title, 'Untitled page')}”`);
  }
}

/** The brief for one assignment, read from the project now. Throws InviteError when it cannot be given. */
async function briefFor(state: ProjectState, a: Assignment, authorId: string | undefined): Promise<Brief> {
  const base = {
    assignmentId: a.assignmentId,
    title: a.title,
    instructions: a.instructions,
    ...(a.dueAt !== undefined ? { dueAt: a.dueAt } : {})
  };
  try {
    switch (a.target.kind) {
      case 'collection':
        return await issueEntryBrief(state, { ...base, collectionId: a.target.collectionId, ...(authorId ? { authorId } : {}) });
      case 'entry':
        return await issueEntryBrief(state, {
          ...base,
          collectionId: a.target.collectionId,
          entryId: a.target.entryId,
          ...(authorId ? { authorId } : {})
        });
      case 'new-page':
        return await extractDocumentPageBrief(state, {
          ...base,
          template: { title: a.target.title.trim(), routeHint: `/${slugify(a.target.title) || 'page'}/` }
        });
      case 'prose-page':
        return await extractDocumentPageBrief(state, { ...base, pageId: a.target.pageId, ...(a.regions ? { regions: a.regions } : {}) });
      case 'page-copy':
        if (!pageCopySlots(state, a.target.pageId).length) throw new InviteError('That page has no copy a writer can rewrite.');
        return await extractPageCopyBrief(state, { ...base, pageId: a.target.pageId });
    }
  } catch (e) {
    if (e instanceof InviteError) throw e;
    // The extractors say why in the owner's words; anything else (a schema the brief cannot meet) is said plainly.
    const message = (e as Error).message;
    throw new InviteError(
      e instanceof Error && e.name !== 'ZodError' && !message.startsWith('[')
        ? message
        : `“${a.title}” cannot be given to a writer as it is.`
    );
  }
}

/** The briefs for the assignments `given`, read from one state of the project, in order. */
async function briefsFor(state: ProjectState, given: readonly Assignment[], authorId: string | undefined): Promise<Brief[]> {
  const briefs: Brief[] = [];
  for (const a of given) briefs.push(await briefFor(state, a, authorId));
  return briefs;
}

/**
 * The field a writer must put a picture in and could not without attaching one, by its label: a required picture or
 * gallery an entry's brief starts empty. Null when there is none.
 */
function needsPicture(brief: Brief): string | null {
  if (brief.target !== 'entry') return null;
  const pictured = (kind: string) => kind === 'image' || kind === 'gallery';
  for (const f of brief.fields) {
    const v: unknown = brief.mode === 'create' ? undefined : brief.snapshot.values[f.name];
    const empty = v === undefined || v === null || (Array.isArray(v) && v.length === 0);
    if (!empty) continue;
    if (f.required && pictured(f.kind)) return f.label;
    // A list that must have a row, each of which must hold a picture.
    if (f.kind === 'list' && (f.required || (f.min ?? 0) > 0) && f.fields.some((c) => c.required && pictured(c.kind))) return f.label;
  }
  return null;
}

/** What a reissue of `grant` gives again: each assignment as it was given, and the author and window it named. */
export function reissueAssignments(grant: StoredGrant): Assignment[] {
  return grant.briefs.map((b): Assignment => {
    const wording = {
      assignmentId: b.assignmentId,
      title: b.title,
      instructions: b.instructions,
      ...(b.dueAt !== undefined ? { dueAt: b.dueAt } : {})
    };
    switch (b.target) {
      case 'entry':
        return {
          ...wording,
          target:
            b.mode === 'create'
              ? { kind: 'collection', collectionId: b.collection.id }
              : { kind: 'entry', collectionId: b.collection.id, entryId: b.entryId! }
        };
      case 'document-page':
        return b.mode === 'create'
          ? { ...wording, target: { kind: 'new-page', title: named(b.snapshot.title, b.title) } }
          : { ...wording, target: { kind: 'prose-page', pageId: b.pageId! }, regions: b.snapshot.regions.map((r) => r.regionId) };
      case 'page-copy':
        return { ...wording, target: { kind: 'page-copy', pageId: b.pageId } };
    }
  });
}

/** The assignments a new link's draft asks for, each under a new ID and the title the project gives it. */
export function draftAssignments(state: ProjectState, draft: InviteDraft): Assignment[] {
  return draft.targets.map((target) => ({
    assignmentId: newId(),
    title: titleOf(state, target),
    instructions: draft.instructions,
    target
  }));
}

export interface InviteInput {
  grantId: string;
  generation: number;
  role: InviteDraft['role'];
  name: string;
  authorId: string | null;
  days: number;
  allowAttachments: boolean;
  assignments: readonly Assignment[];
}

/**
 * The invitation for one link: the briefs read from `state`, a new grant key, the owner's public keys, and the grant's
 * scope, lasting `days` from `now`. Throws InviteError when an assignment or the author cannot be given.
 */
export async function inviteFor(
  state: ProjectState,
  authority: EditorialAuthority,
  input: InviteInput,
  now: number
): Promise<InvitationPayload> {
  const authorId = input.authorId ?? undefined;
  if (authorId && !own(projectAuthors(state), authorId)) throw new InviteError('That author is no longer in the site’s directory.');
  const briefs = await briefsFor(state, input.assignments, authorId);
  if (!input.allowAttachments) {
    const stuck = briefs.map((b) => [b, needsPicture(b)] as const).find(([, field]) => field);
    if (stuck)
      throw new InviteError(
        `“${stuck[0].title}” needs a picture in ${stuck[1]}, and this link does not take photos. Let it take photos, or give the writer something else.`
      );
  }
  const key = await newRecipientKey();
  return {
    v: EDITORIAL_VERSION,
    mailboxId: authority.mailboxId,
    grant: {
      scope: {
        grantId: input.grantId,
        generation: input.generation,
        role: input.role,
        keyId: key.keyId,
        expiresAt: now + input.days * DAY,
        allowAttachments: input.allowAttachments,
        assignments: briefs.map((b) => ({ assignmentId: b.assignmentId, reviewers: [] }))
      },
      name: clip(input.name.trim()),
      ...(authorId ? { authorId } : {})
    },
    grantKey: key.privateKey,
    owner: { encryptionKey: toBase64Url(authority.owner.encryption.publicKey), signingKey: authority.owner.signing.publicKey },
    assignments: briefs.map((brief) => ({ brief, reviewers: [] })),
    reviewing: [],
    issuedAt: now
  };
}
