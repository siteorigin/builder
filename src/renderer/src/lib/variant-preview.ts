/**
 * An option of a component's design (its tone, its layout) shown on the canvas as the author points at it or moves to it
 * with the keys in the Inspector's list, before anything is chosen (#4595): nothing is saved and History is untouched.
 * And the option chosen, kept on the canvas from the moment it is chosen until the page shows its save, so no update
 * the page takes before then (an older revision's, a reload) shows the option it had.
 *
 * The site's stylesheet already holds every option's rules (the generator's definitionRules writes them all, under the
 * option's class), so the page shows an option by giving the elements that carry the axis's class the option's class
 * in its place: the placement's root, and the design's nodes an option styles (nodeAxes). Shown only where that is
 * exactly what the save will show: a page's placement of a design (never code, whose options arrive as properties), on
 * an axis it chooses itself (not one a property sets), where the placement's own styles write the same with the option
 * as without (they are written over the options' styles). Anything else shows when its save does, as before.
 *
 * The page answers each option shown, and the list waits for that answer before it sends the next: at most one is on
 * its way, and only the latest pointed at waits behind it. The options worked out for an open list are kept (a few,
 * while the project and the page are the ones they were worked out for), so going back to one shows it at once.
 */
import type { ElementRef, InstanceNode, OwnerRef, ProjectState } from '@shared/types';
import { axesOf, selectedVariants } from '@shared/variants';
import { nodeAxes, variantClass } from '@shared/component-names';
import { placementCss } from '@generator/style-rules';
import { treeFor } from '@shared/model';

/** What the page is told to show for an option. */
export interface VariantShow {
  /** The class every option of the axis has on the page, up to the option's own name. */
  prefix: string;
  /** The option's class. */
  cls: string;
  /** Where the page carries the axis's class: the placement's root, then the design's nodes an option styles. */
  refs: ElementRef[];
}

/** One axis of one placement, whose options a list offers. */
export interface VariantTarget {
  owner: OwnerRef;
  nodeId: string;
  axis: string;
}

const own = <T>(map: Record<string, T> | undefined, key: string): T | undefined => (map && Object.hasOwn(map, key) ? map[key] : undefined);

/** Whether the placement writes rules of its own (its parts' overrides, its items' own styles). */
const hasOwnRules = (n: InstanceNode) => Object.keys(n.overrides ?? {}).length > 0 || Object.keys(n.itemOverrides ?? {}).length > 0;

/** What the page is told to show for an option of a placement's axis, or null when it must wait for its save to show. */
export function variantShow(state: ProjectState, t: VariantTarget, option: string): VariantShow | null {
  // A design's own placements (edited everywhere) are shown through the pages that place it: left to the save.
  if (t.owner.kind === 'component') return null;
  const node = own(treeFor(state, t.owner)?.nodes, t.nodeId);
  if (node?.kind !== 'instance') return null;
  const def = own(state.components, node.definitionId);
  if (def?.kind !== 'managed' || !def.tree) return null;
  const axis = axesOf(def).find(([id]) => id === t.axis)?.[1];
  if (!axis || !Object.hasOwn(axis.options, option)) return null;
  // An axis a property of the component around it sets: the placement does not choose it.
  if (typeof selectedVariants(def, node.variants)[t.axis] !== 'string') return null;
  // The placement's own styles are written over the options' (see the generator's overrideOpts): with the option they
  // must write what they write now, or the save shows something the class alone does not.
  if (hasOwnRules(node) && placementCss(state, { ...node, variants: { ...node.variants, [t.axis]: option } }) !== placementCss(state, node))
    return null;
  const refs: ElementRef[] = [{ owner: t.owner, instancePath: [], nodeId: t.nodeId }];
  for (const id of Object.keys(def.tree.nodes).sort())
    if (nodeAxes(def, id).includes(t.axis)) refs.push({ owner: t.owner, instancePath: [t.nodeId], nodeId: id });
  return { prefix: variantClass(def, t.axis, ''), cls: variantClass(def, t.axis, option), refs };
}

// ---------------------------------------------------------------------------
// The way to the canvas
// ---------------------------------------------------------------------------

/**
 * What the canvas does with an option: show it on the page (false when it cannot now), as one pointed at or as one
 * chosen (`hold`: kept until the page shows its save), hand a chosen one to its save's revision, or take one off.
 */
export interface VariantPreviewSink {
  show(id: string, seq: number, show: VariantShow, hold: boolean): boolean;
  handoff(id: string, seq: number, revision: number): void;
  clear(id: string, seq: number): void;
}

/** Set while a canvas is shown and ready for its page to be told (see Canvas). */
let sink: VariantPreviewSink | null = null;
export function setVariantPreviewSink(s: VariantPreviewSink | null): void {
  sink = s;
}

let seqs = 0;
/** How long the page's answer to an option shown is waited for: then the next one goes anyway. */
export const ANSWER_WAIT_MS = 400;
/** How long a chosen option is kept at most: as long as the page keeps one whose save never answers. */
export const HOLD_MS = 15000;
/** The most options an open list keeps worked out. */
export const KEPT_OPTIONS = 16;

const targetKey = (t: VariantTarget) => JSON.stringify([t.owner.kind, t.owner.id, t.nodeId, t.axis]);
const hoverId = (t: VariantTarget) => `hover:${targetKey(t)}`;
const holdId = (t: VariantTarget) => `hold:${targetKey(t)}`;

/** Who waits for the page's answer to what is shown under an id. */
const answers = new Map<string, (seq: number) => void>();

/** The page's word on an option shown under `id`: shown (`answer`), or a chosen one it has let go (`done`). */
export function variantReply(m: { id?: unknown; answer?: unknown; done?: unknown }): void {
  if (typeof m.id !== 'string') return;
  if (Number.isSafeInteger(m.answer)) answers.get(m.id)?.(m.answer as number);
  if (Number.isSafeInteger(m.done)) {
    const h = holds.get(m.id);
    if (h?.seq === m.done) endHold(m.id);
  }
}

/** The options chosen and kept on the page until it shows their saves, by axis: told again to a page that reloads. */
interface Hold {
  seq: number;
  /** The opening of the project it was chosen in: never told to another's page. */
  workspace: string;
  target: VariantTarget;
  option: string;
  show: VariantShow;
  until: number | null;
  timer: ReturnType<typeof setTimeout>;
}
const holds = new Map<string, Hold>();
function endHold(id: string, tell = false): void {
  const h = holds.get(id);
  if (!h) return;
  clearTimeout(h.timer);
  holds.delete(id);
  if (tell) sink?.clear(id, h.seq);
}

/**
 * Keep `show` on the page from now, as chosen. What it returns takes the choice's save, and keeps it there until the page
 * shows the save's revision (the page lets it go then), or the save is refused or fails, or HOLD_MS. A later choice on
 * the same axis takes its place. Null when nothing is shown.
 */
function holdChoice(workspace: string, t: VariantTarget, option: string, show: VariantShow): ((saved: unknown) => void) | null {
  const id = holdId(t);
  endHold(id);
  const s = sink;
  const seq = ++seqs;
  if (!s || !s.show(id, seq, show, true)) return null;
  holds.set(id, { seq, workspace, target: t, option, show, until: null, timer: setTimeout(() => endHold(id, true), HOLD_MS) });
  return (saved) =>
    void Promise.resolve(saved).then(
      (r) => {
        const h = holds.get(id);
        if (h?.seq !== seq) return;
        const res = r as { ok?: boolean; revision?: number } | null | undefined;
        if (res && res.ok && typeof res.revision === 'number') {
          h.until = res.revision;
          sink?.handoff(id, seq, res.revision);
        } else endHold(id, true);
      },
      () => {
        if (holds.get(id)?.seq === seq) endHold(id, true);
      }
    );
}

/**
 * Tell a page that has just loaded the options still kept for their saves (it knows nothing of the last page's), each
 * handed to its save's revision when it has one. One chosen in another project's opening is let go, as is one the project no longer chooses once it has that save (an Undo took
 * it back since) is let go; one whose save the project has yet to show is kept, as is one the canvas cannot take now,
 * for the next page that can, until its time is up.
 */
export function replayHolds(snapshot: { state: ProjectState; revision: number; workspaceKey: string } | null | undefined): void {
  for (const [id, h] of [...holds]) {
    if (snapshot && snapshot.workspaceKey !== h.workspace) {
      endHold(id);
      continue;
    }
    if (snapshot && h.until !== null && snapshot.revision >= h.until) {
      const node = own(treeFor(snapshot.state, h.target.owner)?.nodes, h.target.nodeId);
      const def = node?.kind === 'instance' ? own(snapshot.state.components, node.definitionId) : undefined;
      if (node?.kind !== 'instance' || !def || selectedVariants(def, node.variants)[h.target.axis] !== h.option) {
        endHold(id);
        continue;
      }
    }
    if (!sink?.show(id, h.seq, h.show, true)) continue;
    if (h.until !== null) sink.handoff(id, h.seq, h.until);
  }
}

/** What the list reads of the editor now: the project, the page the canvas shows, and whether to show nothing early. */
export interface VariantContext {
  state: ProjectState | null;
  /** The page the canvas shows (an option worked out for another is worked out again). */
  view: string;
  /** Show nothing before its save (the AI is changing the project). */
  quiet: boolean;
  /** The opening of the project (its snapshot's workspaceKey). */
  workspace: string;
}

/**
 * An open list of one axis's options: what is pointed at shows on the page, one at a time (see the file's comment), and
 * a choice is kept there until its save shows.
 */
export class VariantPicker {
  private kept = new Map<string, VariantShow | null>();
  private keptFor: { state: ProjectState | null; view: string } | null = null;
  /** The option on its way to the page, until the page answers or ANSWER_WAIT_MS. */
  private flying: { seq: number; timer: ReturnType<typeof setTimeout> } | null = null;
  /** The latest pointed at while one was on its way (null: none, take it off); undefined: nothing waits. */
  private waiting: string | null | undefined = undefined;
  /** The option pointed at that the page shows now. */
  private shown: number | null = null;
  private closed = false;

  constructor(
    private readonly target: VariantTarget,
    private readonly context: () => VariantContext
  ) {
    answers.set(hoverId(target), this.onAnswer);
  }
  private readonly onAnswer = (seq: number) => this.answered(seq);

  /** What the page is told for an option, worked out once for this project and page. */
  plan(option: string): VariantShow | null {
    const c = this.context();
    if (!c.state) return null;
    if (this.keptFor?.state !== c.state || this.keptFor.view !== c.view) {
      this.kept.clear();
      this.keptFor = { state: c.state, view: c.view };
    }
    if (this.kept.has(option)) {
      const v = this.kept.get(option)!;
      // The latest used goes last, so the one used longest ago is the first to go.
      this.kept.delete(option);
      this.kept.set(option, v);
      return v;
    }
    const v = variantShow(c.state, this.target, option);
    this.kept.set(option, v);
    if (this.kept.size > KEPT_OPTIONS) this.kept.delete(this.kept.keys().next().value!);
    return v;
  }

  /** The option pointed at, or moved to with the keys; null when none is (the list closed). */
  point(option: string | null): void {
    if (this.closed) return;
    if (this.flying) {
      this.waiting = option;
      return;
    }
    this.send(option);
  }

  private send(option: string | null): void {
    this.waiting = undefined;
    const show = option === null || this.context().quiet ? null : this.plan(option);
    const s = sink;
    if (!show || !s) return this.takeOff();
    const id = hoverId(this.target);
    const seq = ++seqs;
    if (!s.show(id, seq, show, false)) return this.takeOff();
    this.shown = seq;
    this.flying = { seq, timer: setTimeout(() => this.answered(seq), ANSWER_WAIT_MS) };
  }

  private answered(seq: number): void {
    if (this.flying?.seq !== seq) return;
    clearTimeout(this.flying.timer);
    this.flying = null;
    if (this.waiting !== undefined && !this.closed) this.send(this.waiting);
  }

  /** Take the option pointed at off the page: the page shows what it renders, or a choice kept for its save. */
  private takeOff(): void {
    if (this.shown === null) return;
    sink?.clear(hoverId(this.target), this.shown);
    this.shown = null;
  }

  /**
   * Choose an option: it is kept on the page (in place of the one pointed at, with nothing between) until its save
   * shows. Returns what `save` returns.
   */
  choose<R>(option: string, save: () => R): R {
    this.waiting = undefined;
    const show = this.context().quiet ? null : this.plan(option);
    // Shown as chosen before the one pointed at comes off and before the save goes, so the page never shows the option
    // it had between them.
    const handOn = show ? holdChoice(this.context().workspace, this.target, option, show) : null;
    this.takeOff();
    let saved: R;
    try {
      saved = save();
    } catch (e) {
      handOn?.(Promise.reject(e));
      throw e;
    }
    handOn?.(saved);
    return saved;
  }

  /** The list closed or went: what was pointed at comes off the page; a choice kept for its save stays. */
  close(): void {
    this.closed = true;
    this.waiting = undefined;
    if (this.flying) clearTimeout(this.flying.timer);
    this.flying = null;
    this.takeOff();
    // Only this list's own: a list opened for the same axis since has its own.
    const id = hoverId(this.target);
    if (answers.get(id) === this.onAnswer) answers.delete(id);
  }
}
