/**
 * The bounds every side of the editorial protocol holds to: the owner's Builder, the relay's mailbox and the browser
 * writer. Contributor share links (#4322) carry briefs out to writers and their drafts and photos back, end to end
 * encrypted through a mailbox on the relay, so each side checks the same numbers where it reads a message, and a
 * message one side would refuse is never sealed by another. Imports nothing, so the relay can take it as it is.
 */

/** Bumped on any change a peer built against the older contract would misread. Every signed or sealed message names it. */
export const EDITORIAL_VERSION = 1;

const KiB = 1024;
const MiB = 1024 * KiB;

/**
 * What a grant lets its holder do. A contributor writes drafts against the briefs it was given; an author does the
 * same, and may be trusted by the owner to have accepted work published without review; an editor also reviews the
 * submissions it is named a recipient of. Each may do all the one before it may. None is ever a public credit: the
 * byline an entry shows (`authorId`) is the site's own, and holding it grants nothing.
 */
export const GRANT_ROLES = ['contributor', 'author', 'editor'] as const;
export type GrantRole = (typeof GRANT_ROLES)[number];

/** The three kinds of work a brief asks for, and a submission answers: one collection entry, a prose page, or a page's copy. */
export const BRIEF_TARGETS = ['entry', 'document-page', 'page-copy'] as const;
export type BriefTarget = (typeof BRIEF_TARGETS)[number];

/** What a reviewer may decide about a submission. */
export const REVIEW_DECISIONS = ['accept', 'reject', 'request-changes'] as const;
export type ReviewDecision = (typeof REVIEW_DECISIONS)[number];

/** All the ciphertext one mailbox keeps at once, in bytes: sealed invitations, submissions, their photos and decisions. */
export const MAX_MAILBOX_CIPHERTEXT_BYTES = 128 * MiB;
/** How many submissions one mailbox holds waiting for the owner. */
export const MAX_PENDING_SUBMISSIONS = 100;
/** How many grants one mailbox has at once, claimed or still waiting to be. */
export const MAX_GRANTS = 32;
/** How many briefs (assignments) one grant carries. */
export const MAX_ASSIGNMENTS_PER_GRANT = 32;
/** How many Editor grants one assignment names as reviewers, each sealed a copy of every submission's key. */
export const MAX_REVIEWERS_PER_ASSIGNMENT = 8;

/**
 * The most structured text one message carries, in UTF-8 bytes of its canonical JSON before encryption: a brief
 * inside an invitation, a submission's draft, or a decision's feedback.
 */
export const MAX_STRUCTURED_BYTES = 256 * KiB;
/** How many pictures one submission attaches. */
export const MAX_ATTACHMENTS = 8;
/** The largest one picture may be, in bytes of the file. */
export const MAX_ATTACHMENT_BYTES = 8 * MiB;
/** All of one submission's pictures together, in bytes of the files. */
export const MAX_ATTACHMENT_TOTAL_BYTES = 24 * MiB;
/**
 * The most pixels one attached picture may decode to, every frame of an animation counted: what the owner's Builder
 * stages (#4329). A writer's photo from any phone camera fits; a picture built to swell when decoded does not.
 */
export const MAX_ATTACHMENT_PIXELS = 24_000_000;
/** The only kinds of picture a writer attaches. */
export const ATTACHMENT_MEDIA_TYPES = ['image/jpeg', 'image/png', 'image/webp'] as const;
export type AttachmentMediaType = (typeof ATTACHMENT_MEDIA_TYPES)[number];
/**
 * Every stream (a message's structured body, each picture) is sealed in chunks of this many bytes, the last of them
 * shorter or the same, each with its own 16-byte tag, so a relay stores and serves a picture in pieces and a reader
 * checks each piece as it arrives.
 */
export const CHUNK_BYTES = 256 * KiB;
export const GCM_TAG_BYTES = 16;
/** How many chunks the largest picture takes. */
export const MAX_ATTACHMENT_CHUNKS = Math.ceil(MAX_ATTACHMENT_BYTES / CHUNK_BYTES);

/** The longest a grant's link may wait to be claimed, and a claimed grant may last, in milliseconds. */
export const MAX_GRANT_LIFETIME_MS = 366 * 24 * 60 * 60_000;
/** The longest a relay's claim or device challenge stays open, in milliseconds. */
export const MAX_CHALLENGE_LIFETIME_MS = 5 * 60_000;
