/**
 * Which saved versions the site matches as it is now (#4216), for the snapshot: worked out off the snapshot's own path,
 * a moment after the site last changed, and shown only for the site it was worked out for. Until it is known for the
 * site as it is, no version is said to match it.
 */
import type { ProjectSession } from '../project/session';

/** What a match was worked out for: any change to one of these is another site, or another list. */
interface MatchKey {
  session: ProjectSession;
  revision: number;
  docs: object;
  versions: readonly object[];
  problem: string | null;
  /** Counts every change the session told of, the files alone included (a restored version's pictures). */
  epoch: number;
  /** Counts the times the project's files were seen changing outside the app. */
  files: number;
}

const sameKey = (a: MatchKey, b: MatchKey) =>
  a.session === b.session &&
  a.revision === b.revision &&
  a.docs === b.docs &&
  a.versions === b.versions &&
  a.problem === b.problem &&
  a.epoch === b.epoch &&
  a.files === b.files;

export class VersionMatch {
  /** The last answer, and what it was worked out for: null ids when it could not be. */
  private shown: { key: MatchKey; ids: string[] | null } | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private running = false;
  /** The current editor has asked for an answer, including while the previous editor’s pass winds down. */
  private wanted = false;
  private files = 0;
  /** The documents' hashes, kept across passes for the open project: a pass hashes only what changed. */
  private hashes: { session: ProjectSession; map: Map<string, { text: string; hash: string }> } | null = null;

  /**
   * `current`: the open project; `epochOf`: its change count; `changed`: tell the editor (a new answer is ready).
   * `delayMs`: how long the site must stay as it is before a pass starts.
   */
  constructor(
    private readonly current: () => ProjectSession | null,
    private readonly epochOf: (s: ProjectSession) => number,
    private readonly changed: () => void,
    private readonly delayMs = 150
  ) {}

  private keyOf(s: ProjectSession): MatchKey {
    const { docs, versions, problem } = s.versionMatchInputs();
    return {
      session: s,
      revision: s.revision,
      docs,
      versions,
      problem,
      epoch: this.epochOf(s),
      files: this.files
    };
  }

  /** The project's files were seen changing outside the app: no answer from before stands, and it is worked out again. */
  filesChanged() {
    this.files++;
    if (!this.shown) return;
    // What the editor shows was worked out before the change: it is told at once, and nothing is said of a match (that
    // one does, or that none does) until the site is looked at again.
    const said = !!this.shown.ids;
    // Once: the events of one burst after it have nothing more to take back.
    this.shown = null;
    this.soon();
    if (said) this.changed();
  }

  /** The IDs of the versions `s` matches as it is now; undefined while that isn't known, and a pass is then asked for. */
  ids(s: ProjectSession): string[] | undefined {
    this.wanted = true;
    const key = this.keyOf(s);
    if (this.shown && sameKey(this.shown.key, key)) return this.shown.ids ?? undefined;
    this.soon();
    return undefined;
  }

  /** The editor went away. Drop the documents and withdraw even a pass already under way. */
  forget() {
    this.wanted = false;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.shown = null;
    this.hashes = null;
  }

  private soon() {
    if (this.timer || this.running) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.run();
    }, this.delayMs);
    this.timer.unref?.();
  }

  private async run() {
    const s = this.current();
    if (!s) return;
    const key = this.keyOf(s);
    if (this.shown && sameKey(this.shown.key, key)) return;
    if (this.hashes?.session !== s) this.hashes = { session: s, map: new Map() };
    const hashes = this.hashes.map;
    this.running = true;
    let ids: string[] | null;
    // Forgetting the editor drops the map, even when the same session stays open without a window.
    const stop = () => this.hashes?.map !== hashes || this.current() !== s || !sameKey(key, this.keyOf(s));
    try {
      ids = await s.matchingVersions(hashes, stop);
    } catch {
      ids = null;
    } finally {
      this.running = false;
    }
    if (!this.wanted) return;
    // The site changed or a new editor asked for its own pass while this one was running.
    if (stop()) {
      if (this.current()) this.soon();
      return;
    }
    this.shown = { key, ids };
    if (ids) this.changed();
  }
}
