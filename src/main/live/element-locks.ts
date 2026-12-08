import type { ElementTarget } from '@shared/live/messages';
import { lockKey, type LockCommand, type LockHolder, type LockView } from '@shared/live/element-locks';
import { GUEST_OWNER_KINDS } from '@shared/live/capabilities';

/**
 * The live session's soft edit locks (#4647), kept by the host: who edits each element someone has selected, and who
 * waits to. One claim for each editor (the host, and each collaborator), replaced by every selection it makes; one lock
 * for each element claimed, held by the first editor to claim it, with everyone else who claims it after waiting in
 * the order they did. Synchronous, and nothing in it knows of sockets: the host says what happened, and is told whose
 * claim changed, to tell each of them.
 */

/** The host as an editor: no guest ID holds a `#` (GUEST_ID_RE). */
export const HOST_EDITOR = '#host';

interface Claim {
  claimId: string;
  ref: ElementTarget | null;
  key: string | null;
}

interface Lock {
  holder: string;
  version: number;
  /** Who else has it selected, first come first: the first of them edits it when the holder lets go. */
  waiting: string[];
}

/** An editor whose claim changed without its asking, and (once) who took over what it was editing. */
export interface LockMoved {
  editor: string;
  takenBy?: string;
}

export interface LockAnswer {
  view: LockView;
  moved: LockMoved[];
}

export class ElementLocks {
  private readonly claims = new Map<string, Claim>();
  private readonly locks = new Map<string, Lock>();
  private version = 0;

  constructor(private readonly holderOf: (editor: string) => LockHolder) {}

  /** An editor's claim as it stands, or null when it has made none since it last let go. */
  view(editor: string): LockView | null {
    const claim = this.claims.get(editor);
    if (!claim) return null;
    const lock = claim.key === null ? undefined : this.locks.get(claim.key);
    if (!lock) return { claimId: claim.claimId, ref: null, own: false, holder: null, version: 0 };
    const own = lock.holder === editor;
    return { claimId: claim.claimId, ref: claim.ref, own, holder: own ? null : this.holderOf(lock.holder), version: lock.version };
  }

  /** What an editor asked, done, with its claim as it stands now and whose else changed. */
  command(editor: string, command: LockCommand): LockAnswer {
    return command.kind === 'select'
      ? this.select(editor, command.claimId, command.ref)
      : this.take(editor, command.claimId, command.version);
  }

  /**
   * An editor selected `ref` (or nothing): it lets go of what it held or waited for, and edits `ref` when nobody does,
   * else waits for it. The same element selected again keeps its place, a claim answered again changes nothing. Only
   * what a guest may edit is claimed (a page's, or the shared header's and footer's): a component's design or a
   * collection's layout is the host's alone, so selecting one claims nothing.
   */
  select(editor: string, claimId: string, selected: ElementTarget | null): LockAnswer {
    const ref = selected && (GUEST_OWNER_KINDS as readonly string[]).includes(selected.owner.kind) ? selected : null;
    const key = ref ? lockKey(ref) : null;
    const was = this.claims.get(editor);
    if (was && key !== null && was.key === key) {
      was.claimId = claimId;
      return { view: this.view(editor)!, moved: [] };
    }
    const moved = was ? this.leave([editor]) : [];
    this.claims.set(editor, { claimId, ref, key });
    if (key !== null) {
      const lock = this.locks.get(key);
      if (lock) lock.waiting.push(editor);
      else this.locks.set(key, { holder: editor, version: ++this.version, waiting: [] });
    }
    return { view: this.view(editor)!, moved };
  }

  /**
   * An editor waiting for an element takes it over from whoever edits it, as of the `version` it was shown: that editor
   * waits for it now, first, and is told who took it. One shown an older version (someone else took it over, or it
   * passed on, since) is answered with the claim as it stands, to look again; so is a claim already replaced.
   */
  take(editor: string, claimId: string, version: number): LockAnswer {
    const claim = this.claims.get(editor);
    const lock = claim?.key ? this.locks.get(claim.key) : undefined;
    if (!claim || claim.claimId !== claimId || !lock || lock.holder === editor || lock.version !== version)
      return { view: this.view(editor) ?? { claimId, ref: null, own: false, holder: null, version: 0 }, moved: [] };
    const was = lock.holder;
    lock.holder = editor;
    lock.version = ++this.version;
    lock.waiting = [was, ...lock.waiting.filter((w) => w !== editor)];
    return {
      view: this.view(editor)!,
      moved: [{ editor: was, takenBy: editor }, ...lock.waiting.slice(1).map((w) => ({ editor: w }))]
    };
  }

  /**
   * Editors gone from the session, made viewers or copy editors, or no longer known to be there: everything they held
   * or waited for is let go at once, together, so each element they held passes to the first of those still there.
   */
  release(editors: Iterable<string>): LockMoved[] {
    const gone = [...editors].filter((e) => this.claims.has(e));
    if (!gone.length) return [];
    const moved = this.leave(gone);
    for (const editor of gone) this.claims.delete(editor);
    return moved.filter((m) => !gone.includes(m.editor));
  }

  /** Every editor but `keep` let go: the host lost the room, and knows of nobody's claim until each makes it again. */
  releaseAllBut(keep: string): LockMoved[] {
    return this.release([...this.claims.keys()].filter((e) => e !== keep));
  }

  /** Every editor with a claim. */
  editors(): string[] {
    return [...this.claims.keys()];
  }

  /** The element `editor`'s claim is on while someone else edits it, or null. */
  waiting(editor: string): ElementTarget | null {
    const claim = this.claims.get(editor);
    const lock = claim?.key ? this.locks.get(claim.key) : undefined;
    return lock && lock.holder !== editor ? claim!.ref : null;
  }

  /** Take `editors` out of whatever they held or waited for: each lock they held passes to the first left waiting. */
  private leave(editors: string[]): LockMoved[] {
    const moved: LockMoved[] = [];
    const keys = new Set(editors.flatMap((e) => this.claims.get(e)?.key ?? []));
    for (const key of keys) {
      const lock = this.locks.get(key)!;
      lock.waiting = lock.waiting.filter((w) => !editors.includes(w));
      if (!editors.includes(lock.holder)) continue;
      const next = lock.waiting.shift();
      if (next === undefined) {
        this.locks.delete(key);
        continue;
      }
      lock.holder = next;
      lock.version = ++this.version;
      moved.push({ editor: next }, ...lock.waiting.map((w) => ({ editor: w })));
    }
    return moved;
  }
}

/**
 * Whether a batch of edits changes `ref`'s element: one of its operations names the element's node in its owner (the
 * placement, for a part of one), other than to copy or duplicate it, which leaves it as it was. An operation on another
 * named part of the same placement (a code component's title, when its description is the element) is not this one's.
 */
export function editsElement(batch: unknown, ref: ElementTarget): boolean {
  const operations = (batch as { operations?: unknown } | null)?.operations;
  if (!Array.isArray(operations)) return false;
  const nodeId = ref.instancePath[0] ?? ref.nodeId;
  return operations.some((op: unknown) => {
    if (!op || typeof op !== 'object') return false;
    const o = op as {
      type?: unknown;
      owner?: { kind?: unknown; id?: unknown } | null;
      nodeId?: unknown;
      nodeIds?: unknown;
      partId?: unknown;
    };
    if (typeof o.type === 'string' && /\.(copy|duplicate)$/.test(o.type)) return false;
    if (o.owner?.kind !== ref.owner.kind || o.owner?.id !== ref.owner.id) return false;
    if (ref.partId !== undefined && typeof o.partId === 'string' && o.partId !== ref.partId) return false;
    return o.nodeId === nodeId || (Array.isArray(o.nodeIds) && o.nodeIds.includes(nodeId));
  });
}
