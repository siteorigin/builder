import {
  SUBMISSION_BODY_SCHEMA,
  submissionProblem,
  type Brief,
  type DocumentPageDraft,
  type EntryDraft,
  type PageCopyDraft,
  type SubmissionBody
} from '../../src/shared/editorial/briefs';
import { EDITORIAL_VERSION, type AttachmentMediaType } from '../../src/shared/editorial/limits';

/**
 * A draft as the protocol reads it, apart from where the browser keeps it (db.ts): the body it makes for its brief,
 * what it is called, and why it cannot be sent yet. Nothing here touches the page or the browser's storage.
 */

/** A draft of an assignment of any kind: an entry, a prose page, or a page's copy, as its brief's target has it. */
export type WriterDraft = EntryDraft | DocumentPageDraft | PageCopyDraft;

/** What a saved draft holds that its submission carries: the draft, the note, and the photos attached, in order. */
export interface DraftContent {
  draft: WriterDraft;
  note: string;
  attachments: readonly { attachmentId: string; mediaType: AttachmentMediaType; name: string; bytes: number }[];
}

/**
 * The submission body a draft makes for its brief: the draft itself, for the brief's own target and against its base,
 * the photos in order, and the note if any.
 */
export function submissionBody(brief: Brief, record: DraftContent): SubmissionBody {
  const note = record.note.trim();
  const base: Omit<SubmissionBody, 'target' | 'draft'> = {
    v: EDITORIAL_VERSION,
    assignmentId: brief.assignmentId,
    baseDigest: brief.baseDigest,
    ...(note ? { note: record.note } : {}),
    attachments: record.attachments.map(({ attachmentId, mediaType, name, bytes }) => ({ attachmentId, mediaType, name, bytes }))
  };
  // The draft store holds each assignment's draft as its brief's writer made it.
  switch (brief.target) {
    case 'entry':
      return { ...base, target: 'entry', draft: record.draft as EntryDraft };
    case 'document-page':
      return { ...base, target: 'document-page', draft: record.draft as DocumentPageDraft };
    case 'page-copy':
      return { ...base, target: 'page-copy', draft: record.draft as PageCopyDraft };
  }
}

/** What a submission is called in the list of what was sent: the title written, else what the brief calls it. */
export function submissionTitle(brief: Brief, draft: WriterDraft): string {
  switch (brief.target) {
    case 'entry':
      return (draft as EntryDraft).title;
    case 'document-page':
      return (draft as DocumentPageDraft).title.trim() || brief.snapshot.title.trim() || brief.title;
    case 'page-copy':
      return brief.pageTitle;
  }
}

/** One reason a draft cannot be sent yet: where in the draft (a path into the body, `draft` first) and why. */
export interface DraftIssue {
  path: readonly (string | number)[];
  message: string;
}

/**
 * Why a draft cannot be sent as it stands, or nothing: the protocol's own schema and the brief's rules
 * (submissionProblem), exactly what sealing and every reader check, never a copy of them.
 */
export function draftIssues(brief: Brief, body: SubmissionBody): DraftIssue[] {
  const parsed = SUBMISSION_BODY_SCHEMA.safeParse(body);
  if (!parsed.success)
    return parsed.error.issues.map((issue) => ({
      path: issue.path.filter((p): p is string | number => typeof p !== 'symbol'),
      message: issue.message
    }));
  const manifest = body.attachments.map((a) => ({ attachmentId: a.attachmentId, plainBytes: a.bytes }));
  const problem = submissionProblem(brief, parsed.data, manifest as never);
  return problem ? [{ path: [], message: problem }] : [];
}
