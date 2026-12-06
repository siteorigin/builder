/**
 * Copies of text typed but not saved yet (#3838): what an Inspector field or a code editor holds before it is left or
 * saved, kept on this computer, outside the project, so an editor that stops (a crash, the app killed) does not take
 * it with it. The editor sends the whole set it holds for the open project; the main process keeps it in the app's own
 * data folder and hands it back to the editor that opens the project next.
 */
import { FORM_DESTINATIONS, TURNSTILE_PROP } from './form-contract';

export interface DraftCopy {
  /** The field or editor it was typed in, stable across a reload and a reopen: `field:<place>` or `code:<kind>:<target>`. */
  key: string;
  /** What it was for, as History names the edit: "Edit Heading in Split hero on Home". */
  label: string;
  /** What was typed, whole. */
  text: string;
  /** What the field or file held when typing began: put back in its field only while it still holds exactly that. */
  base: string;
  /** The project's revision when typing began: put back in its field only at that revision. Code compares its file. */
  revision: number;
  /** When it was last typed in (milliseconds since 1970). */
  at: number;
}

/** How much is kept for one project: a copy longer than `text`, or past `count` or `bytes` in all, is not kept. */
export const DRAFT_COPY_LIMITS = { text: 4 * 1024 * 1024, count: 200, bytes: 32 * 1024 * 1024 };

/**
 * Properties that hold a credential, or text a credential is pasted into by mistake (a Turnstile secret key in its
 * public site key's field, #3683): what is typed in them is never kept outside the field.
 */
export const UNKEPT_PROPS: ReadonlySet<string> = new Set<string>([...FORM_DESTINATIONS, TURNSTILE_PROP]);

const KEY = /^(field|code):[^\n]{1,1024}$/;

const isCopy = (v: unknown): v is DraftCopy => {
  if (!v || typeof v !== 'object') return false;
  const c = v as Record<string, unknown>;
  return (
    typeof c.key === 'string' &&
    KEY.test(c.key) &&
    typeof c.label === 'string' &&
    c.label.length <= 1024 &&
    typeof c.text === 'string' &&
    c.text.length <= DRAFT_COPY_LIMITS.text &&
    typeof c.base === 'string' &&
    c.base.length <= DRAFT_COPY_LIMITS.text &&
    typeof c.revision === 'number' &&
    Number.isInteger(c.revision) &&
    c.revision >= 0 &&
    typeof c.at === 'number' &&
    Number.isFinite(c.at)
  );
};

/**
 * The copies in `v` that are well formed, one per key (the last), within the limits: what the editor sends and what a
 * file read back holds are both read through this, so neither can carry anything else. Null when `v` is not a list.
 */
export function readDraftCopies(v: unknown): DraftCopy[] | null {
  if (!Array.isArray(v)) return null;
  const byKey = new Map<string, DraftCopy>();
  for (const c of v) if (isCopy(c)) byKey.set(c.key, { key: c.key, label: c.label, text: c.text, base: c.base, revision: c.revision, at: c.at });
  const out: DraftCopy[] = [];
  let bytes = 0;
  for (const c of byKey.values()) {
    if (out.length >= DRAFT_COPY_LIMITS.count) break;
    bytes += (c.text.length + c.base.length + c.label.length) * 2;
    if (bytes > DRAFT_COPY_LIMITS.bytes) break;
    out.push(c);
  }
  return out;
}
