/**
 * The open project's files changed outside the app (#1533, #2237), moved out of the Controller (#3716): the watches on
 * its folders, the polls that back them up, and the looks they ask for.
 */
import { existsSync, statSync } from 'node:fs';
import { basename, join, sep } from 'node:path';
import { ProjectSession } from '../project/session';
import { watchTree, type FolderWatch } from '../folder-watch';
import { perf } from '../perf';
import type { ControllerContext, Coordinators } from './context';

/**
 * How often the open project's folder is looked for. A folder moved with a parent of it, or renamed as a whole, may tell
 * no watch, and the preview must not go on serving (and writing at) an address with no project there (#1454).
 */
export const FOLDER_POLL_MS = 1000;

/** Watches the open project's folders for changes made outside the app. */
export class ExternalChanges {
  /** What this sees of the Controller: read when needed, never a copy. */
  private readonly context: ControllerContext;
  /** The other coordinators the Controller made with this one. */
  private readonly peers: Coordinators;

  constructor(context: ControllerContext, peers: Coordinators) {
    this.context = context;
    this.peers = peers;
  }

  watchers: FolderWatch[] = [];

  /** The folders the last watchExternalChanges could not watch because they were not there, project-relative. */
  unwatched = new Set<string>();

  watchTimer: NodeJS.Timeout | null = null;

  /** Which installation of the document watches is current: a look one that has gone set off never runs. */
  watchGeneration = 0;

  /** Look at what the watches were told while an AI request held the project, now that it has ended (#1533). */
  lookAfterAi: () => void = () => undefined;

  /** Every generated file the open project's watches cover is looked at soon, for an edit made outside the app (#2237). */
  lookAtGenerated: () => void = () => undefined;

  assetTimer: NodeJS.Timeout | null = null;

  assetPoll: NodeJS.Timeout | null = null;

  folderTimer: NodeJS.Timeout | null = null;

  folderPoll: NodeJS.Timeout | null = null;

  /**
   * Watch a folder of the open project. A watch that fails (its folder went, too many files) just stops: unhandled, its
   * error would be thrown. Whatever a watch reports may be the project folder going, so that is looked at too.
   */
  watchFolder(session: ProjectSession, dir: string, listener: (event: string, file: string | null) => void, tree = false): FolderWatch {
    const w = watchTree(
      dir,
      (event, file) => {
        this.checkFolderSoon(session);
        listener(event, file);
      },
      // On macOS the tree is told of changes by one native watch: a watch per folder is costly to close (#6517).
      { tree: tree || !(process.platform === 'darwin' || process.platform === 'win32'), shared: process.platform === 'darwin' }
    );
    w.on('error', () => {
      w.close();
      this.checkFolderSoon(session);
    });
    return w;
  }

  /** Once things settle, report the open project as gone if its folder was moved, renamed or deleted. */
  private checkFolderSoon(session: ProjectSession) {
    if (this.folderTimer) clearTimeout(this.folderTimer);
    this.folderTimer = setTimeout(() => {
      this.folderTimer = null;
      if (this.context.session === session) void session.checkFolder().catch(() => false);
    }, 300);
  }

  /** Look for the library's image files again, and tell the window when what is missing changed. */
  async checkAssetFiles(session: ProjectSession): Promise<void> {
    // A folder that is gone is reported as that, not as every picture missing, and nothing is made at its old address.
    if (await session.checkFolder()) return;
    const changed = await session.refreshAssetFiles().catch(() => false);
    if (changed && this.context.session === session) this.peers.snapshots.broadcast();
    // The website's icons follow a favicon file put back or replaced in the folder.
    await session.refreshSiteIcons().catch(() => null);
  }

  /**
   * Accept valid external edits to canonical documents and authored code components, and notice image files being
   * moved out of (or back into) static/assets/.
   */
  watchExternalChanges(session: ProjectSession, opts: { owed?: boolean; look?: boolean } = {}) {
    for (const w of this.watchers) w.close();
    this.watchers = [];
    this.unwatched.clear();
    // A folder moved with a parent of it may tell no watch, and the lock heartbeat (none while read-only) is slow: the
    // folder is looked for every second, one look at a time, whatever the watches are reporting.
    if (this.folderPoll) clearInterval(this.folderPoll);
    let lookingForFolder = false;
    this.folderPoll = setInterval(() => {
      if (lookingForFolder || this.context.session !== session) return;
      lookingForFolder = true;
      void session
        .checkFolder()
        .catch(() => false)
        .finally(() => (lookingForFolder = false));
    }, FOLDER_POLL_MS);
    this.folderPoll.unref?.();
    if (this.assetTimer) clearTimeout(this.assetTimer);
    this.assetTimer = null;
    const onAssetChange = () => {
      if (this.assetTimer) clearTimeout(this.assetTimer);
      this.assetTimer = setTimeout(() => {
        this.assetTimer = null;
        if (this.context.session === session) void this.checkAssetFiles(session);
      }, 300);
    };
    // A platform watch can stay silent for a freshly created project folder. Directory metadata is cheap to check
    // and changes when an asset is added or removed, so it can wake the same full asset check as the watch.
    if (this.assetPoll) clearInterval(this.assetPoll);
    const assetsDir = join(session.dir, 'static', 'assets');
    const assetStamp = () => {
      try {
        const s = statSync(assetsDir);
        return `${s.dev}:${s.ino}:${s.mtimeMs}:${s.ctimeMs}`;
      } catch {
        return '';
      }
    };
    let lastAssetStamp = assetStamp();
    this.assetPoll = setInterval(() => {
      if (this.context.session !== session) return;
      const next = assetStamp();
      if (next === lastAssetStamp) return;
      lastAssetStamp = next;
      onAssetChange();
    }, FOLDER_POLL_MS);
    this.assetPoll.unref?.();
    // static/ rather than static/assets/, so the assets folder itself being removed or put back is seen too.
    try {
      const dir = join(session.dir, 'static');
      if (existsSync(dir)) {
        // An event without a file name may be about anything in static/, so it is looked at too.
        this.watchers.push(
          this.watchFolder(session, dir, (_e, f) => {
            this.peers.exports.publishingSoon();
            if (!f || /^assets([\\/]|$)/.test(f)) onAssetChange();
          })
        );
      } else this.unwatched.add('static');
    } catch {
      /* watching is best-effort: the check still runs when the library changes and before every export */
    }
    // The files the watch has named since the last look. The look is owed in full (as every look was before the app
    // could tell its own saves) when the one before it was refused or failed, when a watch told of a change without
    // naming it, and for good once a watch has ended: the app's own saves name only files that hold what it wrote, and a
    // change named nowhere could be anywhere. Watches put back after a close that failed owe one too: what they had
    // been told went with the old ones, and so does a watch that could not be made. Looks run one after another, each
    // deciding once the one before has finished, and only while these watches are the ones in place.
    const generation = ++this.watchGeneration;
    const current = () => this.watchGeneration === generation && this.context.session === session;
    let named = new Set<string>();
    let owed = !!opts.owed;
    let blind = false;
    let looking: Promise<void> = Promise.resolve();
    // The generated files (src/routes/, src/lib/siteorigin/generated/) the watch has named since the last look, and
    // whether every one the app claims is owed a look (#2237): an edit made to one outside the app is named in Project
    // health as soon as it is saved, or the editor window is focused again, never only at the next save.
    let generatedNamed = new Set<string>();
    // Watches put back owe a look at every one too: what the ones they replace had been told went with them.
    let generatedOwed = !!opts.owed;
    let generatedBlind = false;
    const look = async () => {
      if (!current() || this.context.aiBusy()) return;
      const paths = named;
      const whole = owed || blind;
      named = new Set();
      owed = false;
      if (paths.size || whole) {
        const r = await (whole ? session.reloadFromDisk() : session.reloadChanged(paths)).catch((e: Error) => ({
          ok: false,
          message: e.message
        }));
        if (!r.ok) owed = true;
        if (!r.ok && r.message && r.message !== 'Busy') this.context.send('runtime:status', this.peers.runtime.runtimeStatus());
      }
      // Looked at whatever became of the documents' look: generated files are the app's to compare, never to read in.
      // An AI request asked for meanwhile has the project first; what was named waits for the look after it.
      if (!current() || this.context.aiBusy()) return;
      const files = generatedNamed;
      const all = generatedOwed || generatedBlind;
      generatedNamed = new Set();
      generatedOwed = false;
      if (!files.size && !all) return;
      const g = await session.checkGeneratedFiles(all ? undefined : files).catch(() => 'checked' as const);
      // An AI request took the project first: what was named waits for the look after it.
      if (g === 'busy') {
        if (all) generatedOwed = true;
        for (const f of files) generatedNamed.add(f);
      }
    };
    const onChange = (path: string | null) => {
      this.peers.exports.publishingSoon();
      if (path === null) owed = true;
      else named.add(path);
      lookSoon();
    };
    const onGeneratedChange = (path: string | null) => {
      this.peers.exports.publishingSoon();
      if (path === null) generatedOwed = true;
      else generatedNamed.add(path);
      lookSoon();
    };
    // A change told while an AI request held the project waited for it, with no later one to bring it to a look.
    this.lookAfterAi = () => {
      if (current() && (named.size || owed || generatedNamed.size || generatedOwed)) lookSoon();
    };
    this.lookAtGenerated = () => {
      if (!current()) return;
      // A watch that ended, or a folder that was not there to watch, is put back once it can be: the full look that
      // owes covers the generated files too.
      if ([...this.unwatched].some((rel) => existsSync(join(session.dir, rel))))
        this.watchExternalChanges(session, { owed: true, look: true });
      else onGeneratedChange(null);
    };
    const lookSoon = () => {
      if (this.watchTimer) clearTimeout(this.watchTimer);
      this.watchTimer = setTimeout(
        () =>
          void (async () => {
            // The watch has seen the documents change and gone quiet: what follows is the look at them.
            perf.mark('controller.watchFired');
            // Not now: what was named waits for the next look.
            if (!current() || this.context.aiBusy()) return;
            if (await session.checkFolder()) return;
            looking = looking.then(look).catch(() => undefined);
            await looking;
          })(),
        400
      );
    };
    // Watch src/lib/siteorigin (not just custom/) so a custom folder created later is still seen; its generated/ folder
    // and src/routes/ hold generated files, which are only compared with what the app wrote there.
    for (const [rel, accept, documents] of [
      // Only the generated manifest itself is left out: a collection or entry may have any name.
      ['siteorigin', (f: string) => f !== 'generated-manifest.json', true],
      ['src/lib/siteorigin', (f: string) => f.startsWith('custom'), true],
      ['src/routes', () => false, false]
    ] as const) {
      const dir = join(session.dir, rel);
      const generated = rel !== 'siteorigin';
      // What a watch of the documents could not tell of could be anywhere in them; one of generated files alone costs
      // a look at every generated file instead.
      const unseen = () => {
        if (documents) blind = true;
        if (generated) generatedBlind = true;
      };
      try {
        if (!existsSync(dir)) {
          unseen();
          this.unwatched.add(rel);
          continue;
        }
        // A file rewritten in place by another program can leave the macOS watch of a whole tree silent: generated
        // files are followed as the preview's copy follows them (watchStageSources), by the tree watch, which also
        // looks at each file's stat every few seconds.
        const w = this.watchFolder(
          session,
          dir,
          (_e, f) => {
            // Told of a change without its name: the folder itself (which ends the watch, or comes under its own name),
            // or anything in it.
            if (!f || f === basename(dir)) {
              if (f === '') {
                unseen();
                this.unwatched.add(rel);
              }
              if (generated) onGeneratedChange(null);
              if (documents) onChange(null);
              return;
            }
            const name = f.split(sep).join('/');
            if (name.endsWith('.tmp')) return;
            if (accept(name)) onChange(`${rel}/${name}`);
            // Anything else is compared only when the app claims it; a folder named stands for every file in it.
            else if (generated) onGeneratedChange(`${rel}/${name}`);
          },
          generated && process.platform === 'darwin'
        );
        // What it would have told of from now on is not known: looked at in full soon, and at every look after.
        w.on('error', () => {
          unseen();
          this.unwatched.add(rel);
          if (generated) onGeneratedChange(null);
          if (documents) onChange(null);
        });
        this.watchers.push(w);
      } catch {
        /* watching is best-effort, and a folder not watched could hold anything */
        unseen();
      }
    }
    if (opts.look) onChange(null);
  }
}
