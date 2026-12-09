import type { Diagnostic, RuntimeState } from '../api';
import type {
  AssetRecord,
  AssetsDoc,
  AuthorProfile,
  AuthorsDoc,
  Collection,
  ComponentDefinition,
  EntryDoc,
  ProjectManifest,
  ProjectState
} from '../types';
import type { RpcError } from './messages';

/**
 * The project as a live session's guests are given it (#765): `project.snapshot` answers with it and `project:changed`
 * carries it. It is the host's project documents and what a guest needs to know about editing them now, and nothing
 * of the host's computer or editor: no folder, no opening, no exports, versions, history, conflicts, chat drafts or
 * error text. Of Project health it holds only what the documents themselves have wrong (#1797), never a check of the
 * host's disk. The host's own snapshot (ProjectSnapshot) never leaves the main process.
 */
export interface LiveProjectSnapshot {
  revision: number;
  state: LiveProjectState;
  /** The host's project is open read-only: guests' edits are refused until it is not. */
  readOnly: boolean;
  /** The host's AI is making changes: guests' edits are refused until it finishes. */
  aiBusy: boolean;
  runtime: LiveRuntimeStatus;
  /**
   * By design, the properties of a placed component a copy editor may change (engine/copy-editor.ts
   * copyEditableProps), so a copy editor's editor offers those and no others (#1318). The host checks every edit again.
   */
  copyEditable: Record<string, string[]>;
  /**
   * By ID, the hash of each component definition that is exactly one the app bundles (engine/shipped-copy.ts
   * shippedHashes), code and all, which guests are not sent (#2184): a guest's app puts its own copy back when it
   * bundles the same one, so what it works out from the code (a Section showing its content once) is as the host's.
   */
  shipped?: Record<string, string>;
  /**
   * By theme ID, the exact first-party release each of those definitions comes from (engine/shipped-copy.ts
   * shippedReleases, #4995): the host's own theme's and any theme's whose sections the project mixes in. A guest's app
   * that has not that very release is told, and offered it from the theme catalogue; another release of the theme,
   * even a newer one, is not it. Sent with `shipped` and only with it.
   */
  releases?: Record<string, LiveThemeRelease>;
  /**
   * What Project health finds wrong with these documents, as the host works it out (#1797): guests are never sent the
   * code that some of it reads, so they could not work it out themselves. Absent when the snapshot would not fit with
   * them, even in parts (MAX_SNAPSHOT_BYTES).
   */
  diagnostics?: Diagnostic[];
}

/**
 * The project's documents, less what stays the author's: the private brief and to-do list, the handover note for
 * whoever the project is handed to (#2406), and external sources' settings (which name the secrets they sign in
 * with). The manifest leaves out the author's own name for this working copy and the package name the app gave it,
 * components their code and where it is (guests never edit code, and a project's copy of a theme's code may hold
 * the author's own changes), library files the name they had on the author's computer, and a synced entry where it
 * was synced from, which can name a file anywhere on the host's computer.
 */
export type LiveProjectState = Omit<
  ProjectState,
  'brief' | 'tasks' | 'handover' | 'sources' | 'manifest' | 'components' | 'collections' | 'assets' | 'authors'
> & {
  manifest: Omit<ProjectManifest, 'workingCopyName' | 'editingMode' | 'publishPostsLive' | 'generatedPackageName'>;
  /** The author directory's public fields (#4327): never the WordPress user a profile was imported from. */
  authors?: Omit<AuthorsDoc, 'authors'> & { authors: Record<string, LiveAuthorProfile> };
  components: Record<string, Omit<ComponentDefinition, 'sourcePath' | 'source'>>;
  collections: Record<string, Omit<Collection, 'entries'> & { entries: Record<string, Omit<EntryDoc, 'source' | 'imported'>> }>;
  assets: Omit<AssetsDoc, 'assets'> & { assets: Record<string, Omit<AssetRecord, 'originalName' | 'edit'>> };
};

/** A theme release as the host names it to its guests (LiveProjectSnapshot.releases): its version, the SHA-256 of its `pack.json`, and its name to show. */
export interface LiveThemeRelease {
  version: string;
  digest: string;
  name: string;
}

/** What the preview is doing, without its address (a port on the host's computer) or its messages. */
export interface LiveRuntimeStatus {
  state: RuntimeState['state'];
}

/**
 * One part of a snapshot too large for one frame (#3888): its JSON's UTF-8 bytes, cut into SNAPSHOT_CHUNK_BYTES pieces
 * numbered from zero, each base64url encoded. Every part says what the whole is (its revision, how many parts and how
 * many bytes), and the parts of one snapshot go out one after another with nothing else of the project between them,
 * so a receiver takes them strictly in order and gives up on any gap. A `project.snapshot` call is answered with its
 * parts as that many responses to the one request; a change is sent as that many `project:changed` events.
 */
export interface LiveSnapshotChunk {
  kind: 'chunk';
  revision: number;
  seq: number;
  count: number;
  bytes: number;
  data: string;
}

/**
 * The `project:changed` event: the snapshot whole when it fits in one frame, else in its parts, one event each. A
 * snapshot over MAX_SNAPSHOT_BYTES even in parts is announced by its revision alone: asking for it then fails the
 * same way until a later, smaller one. `missed` comes from the relay, in place of a snapshot (or a part of one) a
 * guest's connection was too far behind to take: the guest asks for the project once it has caught up.
 */
export type LiveProjectChanged =
  { kind: 'snapshot'; snapshot: LiveProjectSnapshot } | LiveSnapshotChunk | { kind: 'too-large'; revision: number } | { kind: 'missed' };

/**
 * The host's answer to a collaborator's `project.apply`: the revision the edit made and, operation by operation, the
 * IDs of what it made (a new node or page), so the guest can go on editing it; or why nothing was changed.
 */
export type LiveApplyResult =
  | { ok: true; revision: number; results: Array<Record<string, string | string[]>> }
  | { ok: false; error: RpcError; delivery?: LiveDelivery };

/**
 * What became of an edit the live session's connection let down (#4650): `unsent`, it never left this computer (the
 * host away, the socket down); `uncertain`, it left and its answer never came (the connection dropped, the host did not
 * answer in time), so the host may have made it. Absent for an answer the host gave.
 */
export type LiveDelivery = 'unsent' | 'uncertain';

/** What the host's snapshot is built from. */
export interface LiveSnapshotSource {
  state: ProjectState;
  revision: number;
  readOnly: boolean;
  aiBusy: boolean;
  runtime: RuntimeState['state'];
  copyEditable: Record<string, string[]>;
  /** The definitions exactly as the app bundles them, by the hash of each (LiveProjectSnapshot.shipped). */
  shipped: Record<string, string>;
  /** The releases those definitions come from, by theme ID (LiveProjectSnapshot.releases); none when absent. */
  releases?: Record<string, LiveThemeRelease>;
  /** What Project health finds wrong with `state`'s documents: none of the host's disk checks, nor its file conflicts. */
  diagnostics: readonly Diagnostic[];
}

/** Stands in for a host path wherever one turns up in text. */
export const HOST_PATH_PLACEHOLDER = '…';

const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * A pattern for the host's own paths (the project folder, the home folder) as text may hold them: either slash, any
 * case (the host's disk may not tell them apart), and only as a path of its own. It ends at a separator, a sentence's
 * end or the end of the text, so `/home/ann` never matches inside `/home/anna`; and it starts a path rather than
 * continuing a word or an address, so a web address that happens to contain it (`https://example.org/home/ann/`) is
 * left as it is, where a `file://` address is not. Paths too short to tell apart from ordinary text (the root) are
 * left out. Null when nothing is left to look for.
 */
function hostPathPattern(paths: readonly string[]): RegExp | null {
  const forms = hostPathForms(paths);
  if (!forms.size) return null;
  // The longest first, so the project folder inside the home folder is matched whole.
  const alternatives = [...forms].sort((a, b) => b.length - a.length).map(escape);
  return new RegExp(`(?<![\\w.~%-])(?:${alternatives.join('|')})(?=$|[\\\\/\\s"'”’<>()\`,;:?#!]|\\.(?:$|\\s|[\\\\/"'”’<>)]))`, 'gi');
}

/** The host's paths as text may write them: either slash, without a trailing one. Too short to tell apart: left out. */
function hostPathForms(paths: readonly string[]): Set<string> {
  const forms = new Set<string>();
  for (const raw of paths) {
    const path = raw.replace(/[\\/]+$/, '');
    if (path.replace(/[\\/:]/g, '').length < 3) continue;
    forms.add(path);
    forms.add(path.replace(/\\/g, '/'));
    forms.add(path.replace(/\//g, '\\'));
  }
  return forms;
}

/**
 * How many characters at the end of `text` could be the start of one of the host's paths, still being written (at
 * least `min` of them): text that streams is sent only up to there, so no part of a path goes out before it can be
 * taken out whole (#769). Any case, as hostPathPattern matches.
 */
export function hostPathTail(text: string, hostPaths: readonly string[], min = 1): number {
  const lower = text.toLowerCase();
  let longest = 0;
  for (const form of hostPathForms(hostPaths)) {
    const f = form.toLowerCase();
    for (let n = Math.min(f.length, lower.length); n > longest; n--) {
      if (n >= min && lower.endsWith(f.slice(0, n))) {
        longest = n;
        break;
      }
    }
  }
  return longest;
}

/** `text` with every host path in it (see liveSnapshot) replaced: for anything else a guest is sent, such as an error. */
export function scrubHostPaths(text: string, hostPaths: readonly string[]): string {
  const pattern = hostPathPattern(hostPaths);
  return pattern ? text.replace(pattern, HOST_PATH_PLACEHOLDER) : text;
}

/** A deep copy of a JSON value with every host path in its text (keys too) replaced. */
function scrub(value: unknown, pattern: RegExp): unknown {
  if (typeof value === 'string') return value.replace(pattern, HOST_PATH_PLACEHOLDER);
  if (!value || typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.map((v) => scrub(v, pattern));
  const out: Record<string, unknown> = {};
  for (const [key, v] of Object.entries(value)) {
    if (v === undefined) continue;
    // Defined, never assigned: a key such as __proto__ is kept as data.
    Object.defineProperty(out, key.replace(pattern, HOST_PATH_PLACEHOLDER), {
      value: scrub(v, pattern),
      enumerable: true,
      writable: true,
      configurable: true
    });
  }
  return out;
}

/**
 * Whether a finding may go to guests: not one about a source's settings, which stay the author's (they name the secrets
 * a source signs in with), nor about where a synced entry came from, which can be a file on the host's computer.
 */
const shareable = (d: Diagnostic) => d.owner?.kind !== 'source' && !(d.code === 'ENTRY_SOURCE_INVALID' && d.site === 'source');

/**
 * Findings as guests are given them: an HTML ID used twice is not named (pipeline/accessibility.ts DUPLICATE_ID_CODE),
 * since code can write it out, and guests are never sent code. Each is still told apart from the others.
 */
function forGuests(findings: readonly Diagnostic[]): Diagnostic[] {
  let ids = 0;
  return findings.filter(shareable).map((d) =>
    d.code === 'HTML_ID_DUPLICATE'
      ? {
          ...d,
          message:
            'Elements here share an HTML ID, so a link to it, and anything else that refers to the ID, reaches only the first. Give each its own ID.',
          site: `id:${++ids}`
        }
      : { ...d }
  );
}

/**
 * Text with case, escapes and separators set aside: a path reads the same however it was written into it. JSON's
 * escapes for a line break or a tab (however often escaped) read as the space they stand for; a host path is set
 * aside the same way, so one holding such a pair still matches.
 */
const plain = (text: string) =>
  text
    .toLowerCase()
    .replace(/\\+"/g, '"')
    .replace(/\\+[nrtbf]/g, ' ')
    .replace(/[\\/]+/g, '/');

/**
 * Findings as guests are sent them, with every host path in their text replaced (JSON's doubled backslashes too: a
 * finding can locate itself by JSON text quoting a document). The words around a path are the engine's, which may
 * escape it, cut it short or run it into other text, so a finding in which a host path can still be read is not
 * sent at all.
 */
function shareFindings(findings: readonly Diagnostic[], hostPaths: readonly string[]): Diagnostic[] {
  const shared = forGuests(findings);
  const pattern = hostPathPattern([...hostPaths, ...hostPaths.map((p) => p.replace(/[\\/]/g, '\\\\'))]);
  if (!pattern) return shared;
  // As a path of its own, as hostPathPattern finds one: never inside a longer folder's name or a web address.
  const left = new RegExp(
    `(?<![\\w.~%-])(?:${[...new Set([...hostPathForms(hostPaths)].map(plain))].map(escape).join('|')})(?![\\w-]|\\.\\w)`
  );
  return shared.map((d) => scrub(d, pattern) as Diagnostic).filter((d) => !left.test(plain(JSON.stringify(d))));
}

/** A snapshot without its findings: what is sent when it would not fit, even in parts, with them. */
export function withoutDiagnostics(snapshot: LiveProjectSnapshot): LiveProjectSnapshot {
  if (!snapshot.diagnostics) return snapshot;
  const { diagnostics: _diagnostics, ...rest } = snapshot;
  return rest;
}

/**
 * Smaller snapshots to send in turn when the whole one would not fit, even in parts: without the findings, then without
 * the releases the host names (#4995), then without the sections the host vouches for too (#2184), which leaves a copy
 * editor's words in them to the host alone, but the documents shared.
 */
export function smallerSnapshots(snapshot: LiveProjectSnapshot): LiveProjectSnapshot[] {
  const out: LiveProjectSnapshot[] = [];
  if (snapshot.diagnostics) out.push(withoutDiagnostics(snapshot));
  // The releases first (#4995): a guest that has them keeps the sections' code, though one without is not told.
  if (snapshot.releases && snapshot.shipped) {
    const { releases: _releases, ...rest } = withoutDiagnostics(snapshot);
    out.push(rest);
  }
  if (snapshot.shipped || snapshot.releases) {
    const { shipped: _shipped, releases: _releases, ...rest } = withoutDiagnostics(snapshot);
    out.push(rest);
  }
  return out;
}

function shareComponent(def: ComponentDefinition): LiveProjectState['components'][string] {
  const { sourcePath: _path, source: _source, ...rest } = def;
  return rest;
}

/**
 * A cropped picture's source (#1932) is the host's to go back to: a guest sees the picture every use shows. A font
 * family's licence is sent once: each of its files carries the same notice, and a Japanese family's hundred-odd files
 * would fill a frame with copies of it (#2329). The guest puts it back (withFontNotices).
 */
const shareAssets = (doc: AssetsDoc): LiveProjectState['assets'] => {
  const sent = new Map<string, string>();
  return {
    ...doc,
    assets: Object.fromEntries(
      Object.entries(doc.assets).map(([id, { originalName: _name, edit: _edit, ...asset }]) => {
        const source = asset.fontSource;
        if (!source || typeof source.package !== 'string' || typeof source.notice !== 'string' || !source.notice) return [id, asset];
        if (sent.get(source.package) === source.notice) return [id, { ...asset, fontSource: { ...source, notice: '' } }];
        if (!sent.has(source.package)) sent.set(source.package, source.notice);
        return [id, asset];
      })
    )
  };
};

/** A snapshot's font notices as the host has them: each file sent without one takes its package's (shareAssets). */
export function withFontNotices<T extends Pick<LiveProjectSnapshot, 'state'>>(snapshot: T): T {
  const assets = snapshot.state.assets?.assets;
  if (!assets || typeof assets !== 'object') return snapshot;
  const notices = new Map<string, string>();
  for (const a of Object.values(assets)) {
    const source = a?.fontSource;
    if (source && typeof source.package === 'string' && typeof source.notice === 'string' && source.notice && !notices.has(source.package))
      notices.set(source.package, source.notice);
  }
  for (const a of Object.values(assets)) {
    const source = a?.fontSource;
    if (source && source.notice === '' && notices.has(source.package)) source.notice = notices.get(source.package)!;
  }
  return snapshot;
}

/** What guests are given of an author's profile: what the website may show of them, and whether they are retired. */
export type LiveAuthorProfile = Pick<AuthorProfile, 'id' | 'name' | 'slug' | 'role' | 'bio' | 'avatar' | 'url' | 'sameAs' | 'retired'>;

/** The fields of a profile a guest is given, by name: an allowlist, so a field added later stays the host's until named. */
const LIVE_AUTHOR_FIELDS = ['id', 'name', 'slug', 'role', 'bio', 'avatar', 'url', 'sameAs', 'retired'] as const;

/** The author directory as guests get it (#4327): each profile's public fields, never where an import found it. */
const shareAuthors = (doc: AuthorsDoc): NonNullable<LiveProjectState['authors']> => ({
  schemaVersion: doc.schemaVersion,
  authors: Object.fromEntries(
    Object.entries(doc.authors ?? {}).map(([id, a]) => [
      id,
      Object.fromEntries(LIVE_AUTHOR_FIELDS.filter((k) => a?.[k] !== undefined).map((k) => [k, a[k]])) as LiveAuthorProfile
    ])
  )
});

// Where an entry was synced or imported from (a Markdown file's name in the host's folder) is the host's own.
const shareCollection = (c: Collection): LiveProjectState['collections'][string] => ({
  ...c,
  entries: Object.fromEntries(Object.entries(c.entries).map(([id, { source: _from, imported: _imported, ...entry }]) => [id, entry]))
});

/**
 * The snapshot guests are given, made from the host's: only the fields named here, and every host path in their text
 * (`hostPaths`: the project folder and the home folder) replaced, so a page that quotes one, or a document that holds
 * one where it should not, never sends it over the relay.
 */
export function liveSnapshot(source: LiveSnapshotSource, hostPaths: readonly string[]): LiveProjectSnapshot {
  const {
    brief: _brief,
    tasks: _tasks,
    handover: _handover,
    sources: _sources,
    manifest,
    components,
    collections,
    assets,
    authors,
    ...documents
  } = source.state;
  // The host's own Content mode (#2403) is the host's: its check refuses a guest's design edits all the same.
  // Nor is the package name the project was made with, which may be a former client's (#2755), nor whether the host's
  // writer updates the live site (#3069): a guest never publishes.
  const {
    workingCopyName: _name,
    editingMode: _mode,
    publishPostsLive: _live,
    generatedPackageName: _package,
    ...sharedManifest
  } = manifest;
  const state: LiveProjectState = {
    ...documents,
    manifest: sharedManifest,
    components: Object.fromEntries(Object.entries(components).map(([id, def]) => [id, shareComponent(def)])),
    collections: Object.fromEntries(Object.entries(collections).map(([id, c]) => [id, shareCollection(c)])),
    assets: shareAssets(assets),
    ...(authors ? { authors: shareAuthors(authors) } : {})
  };
  const pattern = hostPathPattern(hostPaths);
  return {
    revision: source.revision,
    state: pattern ? (scrub(state, pattern) as LiveProjectState) : state,
    readOnly: source.readOnly,
    aiBusy: source.aiBusy,
    runtime: { state: source.runtime },
    // Named as the documents are: a property's name holding a host path is scrubbed in both.
    copyEditable: pattern ? (scrub(source.copyEditable, pattern) as Record<string, string[]>) : source.copyEditable,
    // Named as the documents are, and hashes of what the app bundles, never of the author's own code.
    shipped: pattern ? (scrub(source.shipped, pattern) as Record<string, string>) : source.shipped,
    // The releases those come from, named as the themes loaded here name them; left out when there are none.
    ...(source.releases && Object.keys(source.releases).length
      ? { releases: pattern ? (scrub(source.releases, pattern) as Record<string, LiveThemeRelease>) : source.releases }
      : {}),
    // A finding's text can quote a document, or a path the host typed into one: scrubbed as the documents are.
    diagnostics: shareFindings(source.diagnostics, hostPaths)
  };
}
