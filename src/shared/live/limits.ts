/**
 * The bounds every side of a live session holds to: the host's main process, the relay Worker and the guests. Each
 * is checked where a message is read (messages.ts), so a frame one side would refuse is never sent by the other.
 * Imports nothing, so the relay can take it as it is.
 */

/** Bumped on any change a peer built against the older contract would misread. A peer on another version is refused. */
export const LIVE_PROTOCOL_VERSION = 6;

const KiB = 1024;
const MiB = 1024 * KiB;

/**
 * A room's ID is its invite: unguessable, from 24 characters of a 32-letter alphabet (120 bits), with no letters
 * that are easily misread when it is read out on a call (no 0, 1, l, o).
 */
export const ROOM_ID_ALPHABET = '23456789abcdefghijkmnpqrstuvwxyz';
export const ROOM_ID_LENGTH = 24;
export const ROOM_ID_RE = /^[23456789abcdefghijkmnpqrstuvwxyz]{24}$/;

/**
 * The roles a guest can hold, from the least it may do to the most. A viewer watches the live preview, follows pages
 * and sees where the others are; a copy editor can also change the words and pictures on the site's pages and nothing
 * else (shared/live/copy-editor.ts); a collaborator can make any visual edit and shows the others where it is. Each
 * may do all the one before it may, and nothing the host alone may do is ever granted to any.
 */
export const GUEST_ROLES = ['viewer', 'copy-editor', 'collaborator'] as const;
export type GuestRole = (typeof GUEST_ROLES)[number];

/** Whether `role` may do less than `than`: a change from `than` to it takes something away. */
export const narrower = (role: GuestRole, than: GuestRole): boolean => GUEST_ROLES.indexOf(role) < GUEST_ROLES.indexOf(than);

/** The role that may do least of those given: what a guest holds while any of them may still apply. */
export const leastRole = (first: GuestRole, ...rest: readonly GuestRole[]): GuestRole =>
  rest.reduce((least, role) => (narrower(role, least) ? role : least), first);

/** A guest's display name, in characters (code points) after trimming: what the host reads in the waiting room. */
export const DISPLAY_NAME_MAX = 40;
/** The project's name as guests are shown it, in characters. Never a path. */
export const PROJECT_NAME_MAX = 80;
/** How many guests a room holds at once, admitted or waiting. */
export const MAX_GUESTS = 8;

/**
 * The longest a relay may keep a room for its host after the host's connection drops, in milliseconds. Each room's own
 * grace (at most this) comes in room:ready, and the host keeps trying to take the room back for exactly that long.
 */
export const MAX_HOST_GRACE_MS = 15 * 60_000;

/**
 * The largest text frame anyone sends or accepts, in UTF-8 bytes. This is the protocol's own limit, kept well under
 * 1 MiB so it fits any WebSocket message limit Cloudflare applies, and the relay never has to split or drop a frame.
 */
export const MAX_FRAME_BYTES = 768 * KiB;
/**
 * Room the relay keeps when it passes a guest's frame on to the host: it adds the guest's ID, so a guest's frame may
 * be at most this much smaller than the limit.
 */
export const GUEST_FRAME_HEADROOM_BYTES = 256;
/**
 * A project snapshot too large for one frame travels in chunks of this many bytes of its JSON (the last may be fewer),
 * base64url encoded in their frame (#3888): 512 KiB is 683 KiB encoded, which leaves room in a frame for the rest.
 */
export const SNAPSHOT_CHUNK_BYTES = 512 * KiB;
/**
 * The most a whole snapshot may be, as JSON in UTF-8 bytes, however many chunks it takes. Its chunks go out together,
 * about a third larger encoded, and stay well under what the relay lets queue for a guest (8 MiB) and what the host
 * lets queue before answering anyone else, so a project this large still reaches a guest whose connection keeps up.
 */
export const MAX_SNAPSHOT_BYTES = 4 * MiB;
/** How many chunks the largest snapshot takes. */
export const MAX_SNAPSHOT_CHUNKS = Math.ceil(MAX_SNAPSHOT_BYTES / SNAPSHOT_CHUNK_BYTES);
/** Preview response bodies travel in chunks of at most this many bytes, base64 encoded in their frame. */
export const PREVIEW_CHUNK_BYTES = 256 * KiB;
/** The most a single tunnelled preview response may carry in all; the host stops a larger one and aborts it. */
export const MAX_PREVIEW_RESPONSE_BYTES = 32 * MiB;
/** How many preview requests one guest may have in flight at once. */
export const MAX_PREVIEW_REQUESTS_IN_FLIGHT = 16;
/**
 * Flow control for preview responses. The host sends a body only as far as the relay's credit for that request lets
 * it: each chunk spends its bytes plus PREVIEW_CHUNK_OVERHEAD_BYTES (what holding a chunk costs the relay beyond its
 * bytes), and the relay gives the spend back as the guest reads. A response's credit and its unread chunks together
 * never pass PREVIEW_RESPONSE_WINDOW.
 */
export const PREVIEW_RESPONSE_WINDOW = 4 * MiB;
export const PREVIEW_CHUNK_OVERHEAD_BYTES = 512;
/** Header lists on preview frames: how many, and how long each name and value may be. */
export const MAX_PREVIEW_HEADERS = 64;
export const MAX_HEADER_NAME_LENGTH = 128;
export const MAX_HEADER_VALUE_LENGTH = 4 * KiB;
/** The path and query of a tunnelled preview request. */
export const MAX_PREVIEW_PATH_LENGTH = 2 * KiB;

/** The ID a request carries so its answer, chunks or abort can be matched to it. */
export const REQUEST_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
/** A guest's ID, given by the relay when it joins. */
export const GUEST_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
/** A page, node, part or other document ID named in presence. */
export const MAX_ID_LENGTH = 128;
/** How deep a presence selection may reach: instances entered, or repeated items. */
export const MAX_SELECTION_DEPTH = 16;
/** The viewport widths a presence update may report, in CSS pixels. */
export const MIN_VIEWPORT_WIDTH = 200;
export const MAX_VIEWPORT_WIDTH = 8192;
/**
 * Collaborator cursors (#4645): the least time between two positions a participant sends (the latest move waits for
 * the next turn, never dropped), how long a reader keeps showing a pointer that has stopped moving, and how many
 * pointers a canvas shows at once.
 */
export const CURSOR_INTERVAL_MS = 50;
export const CURSOR_IDLE_MS = 15_000;
export const MAX_CURSORS_SHOWN = 8;
/**
 * A socket with more than this queued is sent no pointer position, by its sender or by the relay: a position is
 * worth nothing late, the next says it again, and what is queued (edits, a pointer leaving) is not held up behind
 * them. A pointer leaving is always sent.
 */
export const CURSOR_BACKLOG_BYTES = 64 * 1024;
/**
 * The most a pointer's position may take as the relay passes it on (UTF-8 bytes of its JSON): a well-formed one takes
 * far less (live-messages.test.ts), so one this large is refused, without ending the sender's connection.
 */
export const MAX_CURSOR_BYTES = 8 * 1024;
/**
 * Cursor chat (#4646): the most a remark typed beside a pointer may hold (UTF-16 code units, as an input's maxLength
 * counts them), and how long one sent with Enter stays beside the pointer before it goes, unless another is started.
 */
export const MAX_CURSOR_CHAT_CHARS = 160;
export const CURSOR_CHAT_LINGER_MS = 5_000;
/**
 * A remark still being typed is said again every CURSOR_CHAT_REFRESH_MS, and a reader shows it for CURSOR_CHAT_TYPING_MS
 * after it last heard it: one whose sender went quiet (a clear lost on the way) is never left showing as being typed.
 */
export const CURSOR_CHAT_REFRESH_MS = 2_000;
export const CURSOR_CHAT_TYPING_MS = 6_000;
/** A human-readable message carried by an error or a status, shown to a person. */
export const MAX_MESSAGE_LENGTH = 500;

/** The longest label a guest's batch of edits may carry, in characters: it names the step in the host's History. */
export const LIVE_BATCH_LABEL_MAX = 120;

/**
 * Component properties only the host sets, wherever they are placed: the form settings that send the site's messages
 * or sign-ups to someone's own account (the form's FORM_DESTINATIONS, which names every setting of each newsletter
 * provider the app ships, so each is listed here too). This goes by the property's name only. A project
 * component that passes one of its own properties into a nested form's settings is caught by the host's check against
 * the project as the batch would leave it (engine/guest-edits.ts), which this contract cannot see.
 */
export const HOST_ONLY_PROPS = [
  'endpoint',
  'accessKey',
  'buttondownUsername',
  'kitForm',
  'mailchimpAction',
  'mailerliteForm',
  'beehiivForm'
] as const;
