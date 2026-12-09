import { Fragment, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import {
  Check,
  CircleAlert,
  CloudDownload,
  Copy,
  CopyCheck,
  FileArchive,
  FolderOpen,
  Globe,
  Import,
  Info,
  LayoutTemplate,
  ShieldAlert,
  TriangleAlert
} from 'lucide-react';
import type {
  Downloading,
  DuplicateProjectResult,
  ProgressEvent,
  ProjectTrustSummary,
  SiteDiscovery,
  TrustRequest,
  Unpacking,
  WebsiteTools,
  WebsiteStart,
  WordPressStart
} from '@shared/api';
import { newId } from '@shared/ids';
import { trustSummaryText } from '@shared/trust-summary';
import { MAX_COPY_NAME, projectDisplayName, projectFolderName } from '@shared/project-name';
import type { StyleVariation } from '@catalogue/content';
import { defaultTheme, findTheme, getTheme, listThemes, type ThemePack } from '@catalogue/index';
import { startersFor, starterTakesSamples, type StarterId, type StarterOption } from '@catalogue/starter-options';
import { showcaseHome, showcasePages } from '@catalogue/showcase';
import { kitSheetPages, sheetPreviewFile, type SheetSection } from '@catalogue/kit-sheets';
import { installedKitCovers } from '@catalogue/kit-covers';
import { isImeComposing } from '../lib/ime';
import { rowStep } from '../lib/row-keys';
import { endEditingHold, settleEdits } from '../lib/leave';
import { afterEditsSettle } from '../lib/pending';
import { api, errorText, getState, memoryRelease, setState, toast, useStore } from '../store';
import { damagedReply, reopenRepaired } from '../lib/damaged-project';
import { savedAt } from '../lib/versions';
import { loadEditor } from '../lib/editor-module';
import { usePackPreview, usePreviewExtent } from './PackPreview';
import { hasCovers, installedVariation, KitCoverCard, KitCoverDialog } from './KitCoverPreview';
import { siteLookVars, variationSwatches } from '../lib/site-look';
import { Field, Modal, Spinner, SwitchRow } from './ui';
import { perfMark, perfMarkAtCommit } from '../lib/perf';
import { themeCue, themeLater, themeMeta } from '../lib/theme-choice';
import { importOnceOpen } from '../lib/wordpress-start-pending';
import './ProjectDialogs.css';

/*
 * New project, Duplicate project and Trust this project, shown over Welcome or over the open project. Either way the
 * project behind stays open (its page and selection as they were) until the new one has opened: cancelling, or a new
 * project that cannot be made or opened, leaves the author where they were (#80).
 */

/** npm's own output is for the log. Lines written for people start with a capital and don't name it. */
const isPlainDetail = (d?: string) => !!d && /^[A-Z]/.test(d) && !/\bnpm\b/i.test(d);

/** A control about to disable itself hands focus to its dialog, so Tab and Escape still belong to the dialog. */
const keepFocusInDialog = (from: Element | null) => from?.closest<HTMLElement>('.modal')?.focus();

/** Minutes and seconds since `since`, once a wait is long enough to be worth counting; null before that. */
function useElapsed(since: number | null, after = 5000) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (since === null) return;
    setNow(Date.now());
    const t = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(t);
  }, [since]);
  if (since === null || now - since < after) return null;
  const s = Math.floor((now - since) / 1000);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

/** A path's style is read from its root, so a POSIX folder name that happens to hold a backslash stays POSIX. */
const isWindowsPath = (p: string) => /^([A-Za-z]:\\|\\\\)/.test(p);

/**
 * A folder path as one selectable readout: the folders it sits in are quiet, the folder it names in full ink. The
 * whole path is always shown (a shortened one hides whose home folder it is), and it may break after any separator.
 * `pending` stands in for the folder's own name until there is one.
 */
export function PathReadout({ path, pending, id, className = '' }: { path: string; pending?: string; id?: string; className?: string }) {
  const sep = isWindowsPath(path) ? '\\' : '/';
  const parts = path.split(sep);
  if (pending && parts[parts.length - 1] !== '') parts.push('');
  const leaf = parts.pop() ?? '';
  return (
    <div id={id} className={`path-readout ${className}`.trim()}>
      <FolderOpen aria-hidden="true" />
      {/* A path reads left to right whichever way the editor does (#4564). */}
      <span className="path-text" dir="ltr">
        {parts.map((p, i) => (
          <Fragment key={i}>
            <span className="path-parent">
              {p}
              {sep}
            </span>
            <wbr />
          </Fragment>
        ))}
        {leaf ? (
          <span className="path-leaf">{leaf}</span>
        ) : pending ? (
          <span className="path-pending" aria-hidden="true">
            {pending}
          </span>
        ) : null}
      </span>
    </div>
  );
}

// ---------- Starting points ----------

type PageSketch = { name: string; sections: Array<SheetSection & { whole?: boolean }> };

/** A starter's pages on this theme: a kit's pages and sections, or the showcase's kinds of component (catalogue/showcase.ts). */
function starterPages(starter: StarterId, themeId: string): PageSketch[] {
  if (starter === 'blank') return [{ name: 'Home', sections: [] }];
  if (starter !== 'showcase') {
    const theme = getTheme(themeId);
    const kit = theme.siteKits?.find((k) => k.id === starter);
    return kit ? kitSheetPages(theme, kit) : [{ name: 'Home', sections: [] }];
  }
  const kinds = showcasePages(themeId);
  return [
    { name: 'Home', sections: showcaseHome(themeId).map((componentId) => ({ componentId })) },
    ...kinds.map((k) => ({
      name: k.title,
      sections: k.components.filter((c) => c.insertAs !== 'element').map((c) => ({ componentId: c.componentId }))
    }))
  ];
}

/** What each starter makes, pages first: the card's one line under its name. */
function starterBlurb(s: StarterOption): string {
  if (s.id === 'blank') return 'One empty Home page with your header and footer.';
  if (s.id === 'showcase') return 'Every component the theme ships, on a page for each kind.';
  // The sketch above names the kit's pages: the words say what it is for.
  return s.description;
}

/**
 * The site's own colours and type, from the theme it starts with, so the sketch around the thumbnails matches them.
 * The fonts are the theme's stacks: the editor does not load a pack's font files, so each falls back to a face of
 * its own kind (a serif display stays a serif), which keeps a theme's character even on a blank page.
 */
function siteLook(themeId: string, variationId?: string): CSSProperties {
  const theme = getTheme(themeId);
  return siteLookVars(theme.tokens, variationId ? theme.styleVariations?.find((v) => v.id === variationId) : undefined) as CSSProperties;
}

/**
 * One section's thumbnail, cropped to where its content ends, as the Insert panel shows it: in the style variation the
 * sheet is drawn in when the theme drew the section in it (#4053), so the page and its sections share one look.
 */
function SectionShot({
  themeId,
  section,
  variation,
  whole,
  onReady
}: {
  themeId: string;
  section: SheetSection;
  variation?: string;
  whole?: boolean;
  onReady: (ready: boolean) => void;
}) {
  const file = sheetPreviewFile(getTheme(themeId).previews?.[section.componentId], section, variation);
  const url = usePackPreview(file ? themeId : undefined, file);
  // Cropped where its content ends, unless that content is drawn too close to the page colour to be told from it.
  const measured = usePreviewExtent(file && !whole ? themeId : undefined, file, url);
  const extent = whole ? 1 : measured;
  const ready = !file || !!url;
  useEffect(() => onReady(ready), [ready, onReady]);
  // A thumbnail taken away while it loads (the sheets of another theme, another kit's pages) is no longer waited for.
  const report = useRef(onReady);
  useEffect(() => {
    report.current = onReady;
  });
  useEffect(() => () => report.current(true), []);
  // Another style's thumbnail is fetched when the style changes: the one shown until then stays while it comes, so
  // the sheet keeps its height rather than closing up and opening again.
  const [held, setHeld] = useState<{ url: string; extent: number } | null>(null);
  useEffect(() => {
    if (url) setHeld({ url, extent });
  }, [url, extent]);
  const shown = url ? { url, extent } : file ? held : null;
  if (!shown || shown.extent <= 0) return null;
  return (
    <div className="sheet-shot" style={{ aspectRatio: `320 / ${Math.max(24, Math.round(200 * shown.extent))}` }}>
      <img src={shown.url} alt="" draggable={false} />
    </div>
  );
}

/**
 * A page of the site: its header (with the name being typed, as the site's own header has it) and its sections. `at`
 * is its place among the starter's pages, which tells two pages of one title apart.
 */
function PageSheet({
  themeId,
  variation,
  at,
  page,
  nav,
  siteName,
  className,
  onReady
}: {
  themeId: string;
  variation?: string;
  at: number;
  page: PageSketch;
  nav: string[];
  siteName: string;
  className: string;
  onReady: (key: string, ready: boolean) => void;
}) {
  return (
    <div className={`sheet ${className}`}>
      <div className="sheet-head">
        <b className="ellipsis">{siteName}</b>
        <span className="sheet-nav">
          {nav.map((p, k) => (
            <span key={`${k}:${p}`} className={p === page.name ? 'here' : undefined}>
              {p}
            </span>
          ))}
        </span>
      </div>
      {page.sections.length ? (
        <div className="sheet-page">
          {page.sections.map((s, i) => (
            <SectionShot
              key={`${i}:${s.componentId}`}
              themeId={themeId}
              section={s}
              variation={variation}
              whole={s.whole}
              onReady={(r) => onReady(`${at}:${i}:${s.componentId}`, r)}
            />
          ))}
        </div>
      ) : (
        <>
          <div className="sheet-empty">
            <span>Your first section</span>
          </div>
          <div className="sheet-foot">
            <span className="ellipsis">
              © {new Date().getFullYear()} {siteName}
            </span>
          </div>
        </>
      )}
    </div>
  );
}

/**
 * What a starter makes, drawn as its pages in the site's own colours: Home as a tall sheet built from the theme's
 * real section thumbnails in the order the starter builds it, and each other page beside it, showing its top. A
 * blank site is its one empty page, at the same scale.
 */
function StarterArt({
  starter,
  siteName,
  themeId,
  variation
}: {
  starter: StarterId;
  siteName: string;
  themeId: string;
  variation?: string;
}) {
  // The showcase draws Home and the first two of its kind pages, each showing its top; the rest would be slivers.
  const pages = starter === 'showcase' ? starterPages(starter, themeId).slice(0, 3) : starterPages(starter, themeId);
  const keys = () => pages.flatMap((p, at) => p.sections.map((s, i) => `${at}:${i}:${s.componentId}`));
  const [waiting, setWaiting] = useState<Set<string>>(() => new Set(keys()));
  const onReady = useRef((key: string, ready: boolean) =>
    setWaiting((w) => {
      if (ready === !w.has(key)) return w;
      const next = new Set(w);
      if (ready) next.delete(key);
      else next.add(key);
      return next;
    })
  ).current;
  const [home, ...rest] = pages;
  const name = siteName.trim() || 'Your site';
  const nav = pages.map((p) => p.name);
  return (
    <div
      className={`starter-art ${starter === 'blank' || starter === 'showcase' ? starter : 'kit'}`}
      aria-hidden="true"
      data-loading={waiting.size ? '' : undefined}
      data-theme={themeId}
      style={siteLook(themeId, variation)}
    >
      <PageSheet
        key={themeId}
        themeId={themeId}
        variation={variation}
        at={0}
        page={home}
        nav={nav}
        siteName={name}
        className="home"
        onReady={onReady}
      />
      {rest.length > 0 && (
        <div className="sheet-side">
          {rest.map((p, k) => (
            <PageSheet
              key={`${themeId}:${k + 1}`}
              themeId={themeId}
              variation={variation}
              at={k + 1}
              page={p}
              nav={[p.name]}
              siteName={name}
              className="side"
              onReady={onReady}
            />
          ))}
        </div>
      )}
    </div>
  );
}

/** A kit starter's covers from the theme's installed release (#4990); none for the blank site, the showcase or a kit without. */
function starterCovers(themeId: string, starter: StarterId) {
  const theme = findTheme(themeId);
  const kit = theme?.siteKits?.find((k) => k.id === starter);
  return theme && kit ? { theme, kit, pages: installedKitCovers(theme.id, kit) } : null;
}

/**
 * What a starter makes, as New project pictures it: a site kit by its release's own cover of Home (#4990), with the
 * style it will be made in named beside it; the blank site, the showcase and a kit its release drew no covers of by
 * StarterArt.
 */
function StarterPicture({
  starter,
  siteName,
  themeId,
  variation
}: {
  starter: StarterId;
  siteName: string;
  themeId: string;
  variation?: string;
}) {
  const art = <StarterArt starter={starter} siteName={siteName} themeId={themeId} variation={variation} />;
  const covers = starterCovers(themeId, starter);
  if (!covers || !hasCovers(covers.pages)) return art;
  return (
    <KitCoverCard
      className="starter-art cover"
      pages={covers.pages}
      variation={installedVariation(covers.theme, variation, covers.kit.variation)}
      fallback={art}
    />
  );
}

// ---------- Trust ----------

/**
 * Why the project is asked about, which is what differs from one prompt to the next, so it is worth reading. A change
 * to a project trusted here before is the reason to pause, so the warning itself says it, and nothing is repeated here.
 */
const TRUST_REASON: Record<TrustRequest['reason'], string> = {
  new: 'Builder hasn’t opened this project from this folder before. It may have come from another computer, or been moved or copied here.',
  changed: '',
  unpacked: 'It was just unpacked from a ZIP file into a new folder, so Builder asks before running anything in it.'
};

/**
 * Ask before running a project's own website tools; Trust and open records the trust, then opens it. What trusting
 * allows comes first, with the safe choice beside it, then exactly which project, then why it is asked now.
 * `project.replaces`: the missing recent entry the project was chosen for, which it takes over once open (#217).
 */
export function TrustProjectModal({ project, onClose }: { project: TrustRequest & { replaces?: string }; onClose: () => void }) {
  const [since, setSince] = useState<number | null>(null);
  const trusting = since !== null;
  const elapsed = useElapsed(since);
  // The project open behind the dialog, if any, when it was asked.
  const askedIn = useStore((s) => s.snapshot?.workspaceKey);
  return (
    <Modal
      title="Trust this project?"
      describedBy="trust-body"
      icon={<ShieldAlert />}
      onClose={onClose}
      busy={trusting}
      footer={
        <>
          {/* In the footer, so the dialog and its buttons hold still at the moment of commitment. */}
          <span className="foot-note" role="status">
            {trusting ? (
              <>
                <Spinner decorative />
                <span className="ellipsis">Opening {project.name}…</span>
                {elapsed && (
                  <span className="elapsed" aria-hidden="true">
                    {elapsed}
                  </span>
                )}
              </>
            ) : null}
          </span>
          <button className="btn" data-autofocus disabled={trusting} onClick={onClose}>
            Cancel
          </button>
          <button
            className="btn btn-primary"
            disabled={trusting}
            onClick={(e) =>
              void (async () => {
                keepFocusInDialog(e.currentTarget);
                setSince(Date.now());
                memoryRelease.forgone();
                // Trusted by now, a project restored from a saved version opens straight away (#3837).
                const sayDamaged = damagedReply(askedIn, (dir) => reopenRepaired(dir, project.replaces));
                try {
                  // A siteorigin:// link's page (#4578) is shown once the project is open, as without the prompt.
                  const opts = {
                    ...(project.replaces ? { replaces: project.replaces } : {}),
                    ...(project.page ? { page: project.page } : {})
                  };
                  const r = await api.projects.trustAndOpen(project.dir, Object.keys(opts).length ? opts : undefined);
                  if (!r.ok) {
                    // The project behind the dialog, if any, is still open and takes input again.
                    endEditingHold();
                    if (r.damaged) sayDamaged(r.damaged);
                    else if (r.message) toast(r.message, 'error');
                  }
                } catch (e) {
                  endEditingHold();
                  toast(`Could not open the project: ${errorText(e)}`, 'error');
                } finally {
                  setSince(null);
                  onClose();
                }
              })()
            }
          >
            Trust and open
          </button>
        </>
      }
    >
      <div id="trust-body" className="trust-body">
        <div className="trust-risk">
          <TriangleAlert aria-hidden="true" />
          <p>
            <strong>Trust and open lets this project run code on your computer</strong> to build its preview.{' '}
            {project.reason === 'changed'
              ? 'The files that build its preview have changed since you last trusted this folder. If you weren’t expecting that, choose Cancel: nothing is opened or changed.'
              : project.reason === 'unpacked'
                ? 'If you’re not sure where it came from, choose Cancel: nothing runs, and the unpacked folder stays where it is.'
                : 'If you’re not sure where it came from, choose Cancel: nothing is opened or changed.'}
          </p>
        </div>
        <div className="trust-project">
          <div className="trust-name">{project.name}</div>
          {/* The exact path: shortened, folders in two people's home folders would look the same. */}
          <span className="sr-only">Project folder:</span>
          <PathReadout path={project.dir} className="trust-path" />
        </div>
        {project.summary && <TrustSummary summary={project.summary} />}
        <p className="trust-why">
          {TRUST_REASON[project.reason] && `${TRUST_REASON[project.reason]} `}If you trust it, Builder won’t ask again for this folder
          unless its setup files change.
        </p>
      </div>
    </Modal>
  );
}

/**
 * What the project holds (#2406), read before it is trusted: its pages, then the code of its own it brings, or that it
 * brings none. Facts for the choice, under the warning, which stays as it is.
 */
function TrustSummary({ summary }: { summary: ProjectTrustSummary }) {
  const text = trustSummaryText(summary);
  return (
    <section className="trust-summary" aria-labelledby="trust-summary-title">
      <h3 id="trust-summary-title">What’s in it</h3>
      {text.pages && <p>{text.pages}</p>}
      {text.code.length > 0 && (
        <>
          <p>Code of its own:</p>
          <ul>
            {text.code.map((line) => (
              <li key={line}>{line}</li>
            ))}
          </ul>
        </>
      )}
      {text.none && <p>{text.none}</p>}
      {text.other.map((line) => (
        <p key={line}>{line}.</p>
      ))}
      {text.partial && <p className="trust-summary-partial">{text.partial}</p>}
    </section>
  );
}

// ---------- Sites in a folder ----------

/** Where a site found in a folder is, inside that folder ("clients/bakery"); its full path when it is not inside it. */
export function siteWithin(folder: string, dir: string): string {
  const sep = isWindowsPath(folder) ? '\\' : '/';
  const base = folder.endsWith(sep) ? folder : folder + sep;
  return dir.startsWith(base) && dir.length > base.length ? dir.slice(base.length) : dir;
}

/**
 * The projects and plain websites found inside a folder that was dropped on the window, handed to the app or chosen
 * with Open project… (#4563), to choose one from: a project opens as Open project… opens one, and a website starts a
 * new project from it (#4562). When only part of the folder could be looked through, the list says so. `onChoose` is
 * given the chosen site's folder, which is opened as a drop of that folder is; Cancel opens nothing.
 */
export function SitePickerModal({
  sites,
  onChoose,
  onClose
}: {
  sites: SiteDiscovery;
  onChoose: (dir: string) => void;
  onClose: () => void;
}) {
  const [chosen, setChosen] = useState(sites.found[0]?.dir ?? '');
  const site = sites.found.find((s) => s.dir === chosen) ?? null;
  const projects = sites.found.filter((s) => s.kind === 'project').length;
  const websites = sites.found.length - projects;
  const holds = [
    projects ? `${projects} ${projects === 1 ? 'project' : 'projects'}` : '',
    websites ? `${websites} ${websites === 1 ? 'website' : 'websites'}` : ''
  ]
    .filter(Boolean)
    .join(' and ');
  const choose = () => {
    if (!site) return;
    onClose();
    onChoose(site.dir);
  };
  return (
    <Modal
      title="Choose a site to open"
      describedBy="sites-intro"
      icon={<FolderOpen />}
      onClose={onClose}
      footer={
        <>
          <button className="btn" onClick={onClose}>
            Cancel
          </button>
          <button className="btn btn-primary" disabled={!site} onClick={choose}>
            {site?.kind === 'website' ? 'Start a project from it' : 'Open'}
          </button>
        </>
      }
    >
      <div className="sites-body">
        <p id="sites-intro">
          {sites.partial ? `This folder holds at least ${holds}.` : `This folder holds ${holds}.`} A project opens as it is. A website
          starts a new project with its pages imported, and its folder is left as it is.
        </p>
        <span className="sr-only">Folder:</span>
        <PathReadout path={sites.folder} />
        <fieldset className="sites-list-wrap">
          <legend className="sr-only">Sites in this folder</legend>
          <div className="sites-list">
            {sites.found.map((s) => (
              <label key={s.dir} className="sites-item" onDoubleClick={() => (setChosen(s.dir), onClose(), onChoose(s.dir))}>
                <input
                  type="radio"
                  name="found-site"
                  value={s.dir}
                  checked={s.dir === chosen}
                  data-autofocus={s.dir === chosen ? '' : undefined}
                  onChange={() => setChosen(s.dir)}
                />
                <span className="sites-item-text">
                  <span className="sites-item-name">{s.name}</span>
                  <span className="sites-item-path" dir="ltr">
                    {siteWithin(sites.folder, s.dir)}
                  </span>
                </span>
                <span className="badge">{s.kind === 'project' ? 'Project' : 'Website'}</span>
              </label>
            ))}
          </div>
        </fieldset>
        {sites.partial && (
          <p className="sites-partial" role="note">
            Not all of this folder could be looked through: it holds a great deal, or some of it couldn’t be read. If the site you want
            isn’t listed, drop or choose its own folder.
          </p>
        )}
      </div>
    </Modal>
  );
}

// ---------- Damaged ----------

/**
 * A project not opened because one of its files is damaged (#2151): which file and why, where the project is, and what
 * can be done. Show in folder leaves the dialog up, so the entry can still be removed once the file has been looked at.
 * The saved versions it holds that can be read are listed, newest first and the newest chosen, to restore it from (#3837):
 * its own files are kept aside in .siteorigin/recovery, then it opens as the request that found it damaged opens
 * projects. A version that can't be restored after all is said here, with the others still to choose from. Focus starts
 * on the chosen version, never on Restore, so a key still held from opening the project restores nothing.
 */
export function DamagedProjectModal() {
  const project = useStore((s) => s.damagedProject);
  const [chosen, setChosen] = useState<{ for: object; id: string } | null>(null);
  // The reply being restored: another project's dialog shown meanwhile is not busy with it.
  const [restoringFor, setRestoringFor] = useState<object | null>(null);
  const busy = useRef<object | null>(null);
  const [problem, setProblem] = useState<{ for: object; message: string } | null>(null);
  if (!project) return null;
  const restoring = restoringFor === project;
  const versions = project.versions ?? [];
  // What was chosen or went wrong belongs to the reply it was chosen in: another project's dialog starts afresh.
  const selected = chosen?.for === project && versions.some((v) => v.id === chosen.id) ? chosen.id : versions[0]?.id;
  const failed = problem?.for === project ? problem.message : null;
  const onClose = () => {
    if (!restoring) setState({ damagedProject: null });
  };
  const remove = async (dir: string) => {
    try {
      await api.projects.removeRecent(dir);
    } catch (e) {
      toast(`Could not remove the project from Recent projects: ${errorText(e)}`, 'error');
      return;
    }
    // Only this dialog, and not while it restores: another project's may have taken its place while the list was saved.
    if (getState().damagedProject === project && busy.current !== project) setState({ damagedProject: null });
    setState({ removedRecent: { dir } });
    toast('The project was removed from Recent projects. Its folder is untouched.');
  };
  const restore = async () => {
    if (!selected || busy.current) return;
    busy.current = project;
    setRestoringFor(project);
    setProblem(null);
    let r: Awaited<ReturnType<typeof api.projects.repair>>;
    try {
      r = await api.projects.repair(project.dir, selected);
    } catch (e) {
      r = { ok: false, message: `The saved version could not be restored: ${errorText(e)}` };
    } finally {
      busy.current = null;
      setRestoringFor(null);
    }
    if (!r.ok) {
      setProblem({ for: project, message: r.message });
      return;
    }
    const kept = `Restored “${r.name}”. The project’s files as they were are kept in ${r.archive}.`;
    // Another project's dialog has taken this one's place: that request stands, and this project waits to be opened.
    if (getState().damagedProject !== project) return toast(`${kept} Open it from Recent projects.`);
    setState({ damagedProject: null });
    toast(kept);
    // The editor that asked went with the project it closed: Welcome's own open takes over, trust prompt and all.
    if (r.closed) setState({ repairedOpen: project.dir });
    else (project.reopen ?? reopenRepaired)(project.dir);
  };
  return (
    <Modal
      title="Couldn’t open project"
      describedBy="damaged-reason"
      icon={<CircleAlert />}
      onClose={onClose}
      footer={
        <>
          {project.recent !== undefined && (
            <button className="btn damaged-remove" disabled={restoring} onClick={() => void remove(project.recent!)}>
              Remove from Recent projects
            </button>
          )}
          <button className="btn" disabled={restoring} onClick={onClose}>
            Close
          </button>
          <button
            className={versions.length ? 'btn' : 'btn btn-primary'}
            data-autofocus={versions.length ? undefined : ''}
            onClick={() => void api.projects.reveal(project.reveal)}
          >
            Show in folder
          </button>
          {versions.length > 0 && (
            <button className="btn btn-primary" disabled={restoringFor !== null || !selected} onClick={() => void restore()}>
              {restoring && <Spinner decorative />}
              {restoring ? 'Restoring…' : 'Restore and open'}
            </button>
          )}
        </>
      }
    >
      <div id="damaged-body" className="damaged-body">
        <p id="damaged-reason">{project.reason}</p>
        <span className="sr-only">Project folder:</span>
        <PathReadout path={project.dir} />
        {versions.length > 0 ? (
          <fieldset className="damaged-versions" disabled={restoring}>
            <legend>Restore a saved version</legend>
            <p className="damaged-help">
              These saved versions of the project can be read. Restoring one keeps the project’s files as they are now in
              .siteorigin/recovery, then opens it.
            </p>
            <div className="damaged-version-list">
              {versions.map((v) => (
                <label key={v.id} className="damaged-version">
                  <input
                    type="radio"
                    name="damaged-version"
                    value={v.id}
                    checked={v.id === selected}
                    data-autofocus={v.id === selected ? '' : undefined}
                    onChange={() => setChosen({ for: project, id: v.id })}
                  />
                  <span className="damaged-version-name">{v.name}</span>
                  <span className="damaged-version-time">{savedAt(v.time)}</span>
                </label>
              ))}
            </div>
          </fieldset>
        ) : (
          <p className="damaged-help">
            No saved version of this project can be read. Restore the file from a backup or an earlier version, then open the project again.
          </p>
        )}
        {failed && (
          <p className="field-error" role="alert">
            {failed}
          </p>
        )}
      </div>
    </Modal>
  );
}

// ---------- Duplicate ----------

/** The folder a path sits in, in the path's own style ("/Users/ana/Sites" for "/Users/ana/Sites/storefront"). */
function parentFolder(path: string): string {
  const sep = isWindowsPath(path) ? '\\' : '/';
  const trimmed = path.length > 1 && path.endsWith(sep) ? path.slice(0, -1) : path;
  const at = trimmed.lastIndexOf(sep);
  if (at < 0) return trimmed;
  // The root keeps its separator ("/", "C:\\").
  return at === 0 || (sep === '\\' && at === 2 && trimmed[1] === ':') ? trimmed.slice(0, at + 1) : trimmed.slice(0, at);
}

/**
 * The suggested name for a copy: "Storefront copy", unless the length limit would cut " copy" off or its folder would be
 * the original's own, when the words that tell it apart go first ("Copy of Storefront…").
 */
function copyName(name: string, dir: string): string {
  const suffixed = `${name} copy`;
  // Folder names are compared as most disks do, ignoring case.
  const own = dir
    .split(isWindowsPath(dir) ? '\\' : '/')
    .filter(Boolean)
    .pop()
    ?.toLowerCase();
  if (suffixed.length <= MAX_COPY_NAME && projectFolderName(suffixed).toLowerCase() !== own) return suffixed;
  return `Copy of ${name}`.slice(0, MAX_COPY_NAME).trim();
}

/** What could not be saved, when it stops a copy before it starts (#1373), said as Export says it. */
const notCopied = (problems: string[]) =>
  `The project wasn’t copied, because a change isn’t saved yet. ${problems.join(' ')} Cancel, save or discard it, then duplicate the project again.`;

/**
 * Duplicate project (#176), over the open project: the copy's own name, which Recent projects and the toolbar show in
 * place of the site's (the site's visitor-facing name is copied as it is), and the folder it is made in. A problem is
 * explained beneath the two, with the form kept to correct it and focus on what fixes it: the name when a folder by
 * that name is already there, Choose… when the folder cannot be used, Duplicate when the copy itself failed. What is
 * still being typed is saved first, so the copy holds what is on screen; an edit that can't be saved (text a field
 * refused, an edit kept on hold) stops it before any folder is made, and is said the same way (#1373). Once made, the
 * copy is offered to open; until then, and unless it is opened, every change stays in the project open now.
 */
export function DuplicateProjectModal({ onClose, onOpen }: { onClose: () => void; onOpen: (dir: string) => void }) {
  const snap = useStore((s) => s.snapshot);
  // The project as it was when Duplicate was chosen: the copy is of that opening, and of no other.
  const [source] = useState(() =>
    snap ? { opening: snap.workspaceKey, name: projectDisplayName(snap.state), site: snap.state.site.name, dir: snap.dir } : null
  );
  const [name, setName] = useState(() => (source ? copyName(source.name, source.dir) : ''));
  // An exact working copy, or a new site for another client from this one's structure and styles (#2133).
  const [mode, setMode] = useState<'copy' | 'fresh'>('copy');
  const [parent, setParent] = useState(() => (source ? parentFolder(source.dir) : ''));
  const [problem, setProblem] = useState<{ field: 'name' | 'location' | 'form'; text: string; target: string; parent: string } | null>(
    null
  );
  const [since, setSince] = useState<number | null>(null);
  const busy = since !== null;
  const elapsed = useElapsed(since);
  // Saving what is still being typed, before the copy is asked for.
  const [saving, setSaving] = useState(false);
  const [done, setDone] = useState<{ dir: string; name: string; mode: 'copy' | 'fresh' } | null>(null);
  const nameRef = useRef<HTMLInputElement>(null);
  const openRef = useRef<HTMLButtonElement>(null);
  const chooseRef = useRef<HTMLButtonElement>(null);
  const duplicateRef = useRef<HTMLButtonElement>(null);
  const live = useRef(true);
  useEffect(() => {
    live.current = true;
    // The suggested name is there to be typed over.
    nameRef.current?.select();
    return () => {
      live.current = false;
    };
  }, []);
  useEffect(() => {
    if (done) openRef.current?.focus();
  }, [done]);
  // Back on the form with a problem: focus goes to what fixes it, which reads the problem out.
  useEffect(() => {
    if (problem?.field === 'location') chooseRef.current?.focus();
    else if (problem?.field === 'form') duplicateRef.current?.focus();
    else if (problem) nameRef.current?.focus();
  }, [problem]);

  const trimmed = name.replace(/\s+/g, ' ').trim();
  const sep = isWindowsPath(parent) ? '\\' : '/';
  const target = parent && trimmed ? `${parent.endsWith(sep) ? parent : parent + sep}${projectFolderName(trimmed)}` : parent;
  // A folder by the copy's name stays the problem while the name and folder still lead to it; a folder that cannot be
  // used, while it is the one chosen (another name does not answer it); a problem with the copy itself, until the next
  // try. Neither of the first two is offered again.
  const shown = !problem
    ? null
    : problem.field === 'name'
      ? problem.target === target
        ? problem
        : null
      : problem.field === 'location'
        ? problem.parent === parent
          ? problem
          : null
        : problem;
  const canDuplicate = !!source && !!trimmed && !!parent && !busy && (!shown || shown.field === 'form');

  const duplicate = async () => {
    if (!source || !canDuplicate) return;
    keepFocusInDialog(nameRef.current);
    setSince(Date.now());
    setSaving(true);
    setProblem(null);
    let r: DuplicateProjectResult | null;
    try {
      const started = await afterEditsSettle(
        () => settleEdits(),
        async () => {
          // The dialog went with the project it was over while its edits were being saved: nothing is copied. Another
          // opening in its place is refused by the copy itself, which says so.
          if (!live.current) return null;
          setSaving(false);
          return api.projects.duplicate({ name: trimmed, parentDir: parent, opening: source.opening, mode });
        }
      );
      r = started.ok ? started.value : live.current ? { ok: false, field: 'form', message: notCopied(started.problems) } : null;
    } catch (e) {
      r = { ok: false, field: 'form', message: `The project could not be copied: ${errorText(e)}` };
    }
    if (!r) return;
    // The dialog went with the project it was over: what happened is told as a notice.
    if (!live.current) {
      if (r.ok) toast(`${r.name} was copied to ${r.dir}. Open it from Recent projects.`, 'success');
      else toast(r.message, 'error');
      return;
    }
    setSince(null);
    setSaving(false);
    if (r.ok) setDone({ dir: r.dir, name: r.name, mode });
    else setProblem({ field: r.field, text: r.message, target, parent });
  };

  if (done && source)
    return (
      <Modal
        title="Copy created"
        icon={<CopyCheck />}
        onClose={onClose}
        describedBy="duplicate-done"
        footer={
          <>
            <button className="btn" onClick={onClose}>
              Keep editing here
            </button>
            {/* Focus lands here as the form gives way, so it reads out what was made. */}
            <button ref={openRef} className="btn btn-primary" aria-describedby="duplicate-done" onClick={() => onOpen(done.dir)}>
              Open copy
            </button>
          </>
        }
      >
        <div className="duplicate-form">
          <p id="duplicate-done" className="duplicate-note">
            {done.mode === 'fresh' ? (
              <>
                <strong>{done.name}</strong> is ready in its own folder, with this site’s pages, designs and styles. Its public URL,
                business details, analytics, form destinations, brief and tasks start empty: Project health lists what to fill in. You’re
                still editing <strong>{source.name}</strong>.
              </>
            ) : (
              <>
                <strong>{done.name}</strong> is ready in its own folder, with every change made so far. You’re still editing{' '}
                <strong>{source.name}</strong>, and from here on each project keeps its own changes.
              </>
            )}
          </p>
          <div className="path-group">
            <div className="field-label">Copy’s folder</div>
            <PathReadout path={done.dir} />
          </div>
        </div>
      </Modal>
    );

  const invalid = shown?.field === 'name' || shown?.field === 'location';
  return (
    <Modal
      title="Duplicate project"
      icon={<Copy />}
      onClose={onClose}
      busy={busy}
      footer={
        <>
          <span className="foot-note" role="status">
            {busy ? (
              <>
                <Spinner decorative />
                <span className="ellipsis">
                  {saving ? 'Saving your changes first…' : 'Copying the project… The original is not changed.'}
                </span>
                {elapsed && (
                  <span className="elapsed" aria-hidden="true">
                    {elapsed}
                  </span>
                )}
              </>
            ) : null}
          </span>
          <button className="btn" disabled={busy} onClick={onClose}>
            Cancel
          </button>
          <button
            ref={duplicateRef}
            className="btn btn-primary"
            disabled={!canDuplicate}
            aria-describedby={shown?.field === 'form' ? 'duplicate-error' : undefined}
            onClick={() => void duplicate()}
          >
            Duplicate
          </button>
        </>
      }
    >
      <div className="duplicate-form">
        <fieldset className="duplicate-modes" disabled={busy}>
          <legend className="field-label">Make</legend>
          <label className="duplicate-mode">
            <input type="radio" name="duplicate-mode" value="copy" checked={mode === 'copy'} onChange={() => setMode('copy')} />
            <span className="duplicate-mode-text">
              <strong>An exact working copy</strong>
              <span className="duplicate-mode-desc">
                Everything as it is now, including the site’s name, business details, settings, brief and tasks.
              </span>
            </span>
          </label>
          <label className="duplicate-mode">
            <input type="radio" name="duplicate-mode" value="fresh" checked={mode === 'fresh'} onChange={() => setMode('fresh')} />
            <span className="duplicate-mode-text">
              <strong>A new site from this one</strong>
              <span className="duplicate-mode-desc">
                The same pages, designs and styles for another client. The site is named after the copy, and its public URL, business
                details, analytics, verification, redirects, form destinations, brief and tasks start empty.
              </span>
            </span>
          </label>
        </fieldset>
        <Field
          label="Copy name"
          controlId="duplicate-name"
          hint={
            <>
              {mode === 'fresh' ? (
                <>Shown in Recent projects and the toolbar, and the new site’s name for visitors.</>
              ) : (
                <>
                  Shown in Recent projects and the toolbar, so you can tell the copy from {source?.name ?? 'the original'}. Visitors still
                  see the site name{source ? <> “{source.site}”</> : null}.
                </>
              )}
            </>
          }
        >
          <input
            ref={nameRef}
            id="duplicate-name"
            className="input"
            autoFocus
            maxLength={MAX_COPY_NAME}
            value={name}
            disabled={busy}
            aria-invalid={shown?.field === 'name' ? true : undefined}
            aria-describedby={shown?.field === 'name' ? 'duplicate-error' : undefined}
            onChange={(e) => setName(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && !isImeComposing(e) && void duplicate()}
          />
        </Field>
        <div className="field">
          <div className="field-label" id="duplicate-path-label">
            Copy’s folder
          </div>
          <div className="np-path-row">
            <PathReadout
              id="duplicate-path"
              path={target}
              pending={trimmed ? undefined : 'copy-name'}
              className={invalid ? 'invalid' : ''}
            />
            <button
              ref={chooseRef}
              className="btn"
              disabled={busy}
              aria-describedby={invalid ? 'duplicate-path-label duplicate-path duplicate-error' : 'duplicate-path-label duplicate-path'}
              onClick={() =>
                void (async () => {
                  const d = await api.dialogs.chooseFolder('Choose where to put the copy', parent || undefined);
                  if (d && live.current) {
                    setParent(d);
                    // Choosing a folder again asks afresh, in case it was emptied or its permissions changed meanwhile.
                    if (problem?.field === 'location' || problem?.field === 'name') setProblem(null);
                  }
                })()
              }
            >
              Choose…
            </button>
          </div>
        </div>
        {shown && (
          <div id="duplicate-error" className="scope-note danger" role="alert">
            <CircleAlert aria-hidden="true" />
            <span>{shown.text}</span>
          </div>
        )}
      </div>
    </Modal>
  );
}

// ---------- Unpacking ----------

/**
 * A project ZIP file being unpacked into a new folder (#263), over Welcome or the open project, from the moment its
 * folder is chosen until the copy is ready (then Trust this project follows) or has gone. It counts the files written
 * against the ZIP file's total, so a long unpacking reads as one rather than as a hang. Cancel, or Esc, calls it off:
 * nothing it wrote is left, and the ZIP file was only read. A failure closes it and is told as a notice.
 */
export function UnpackingModal() {
  const [unpacking, setUnpacking] = useState<Unpacking | null>(null);
  const [cancelling, setCancelling] = useState(false);
  const [since, setSince] = useState<number | null>(null);
  // The unpacking the dialog is showing: progress on it keeps the dialog as it is, a new one starts it afresh.
  const current = useRef<string | null>(null);
  useEffect(
    () =>
      api.on('projects:unpacking', (u) => {
        const key = u ? `${u.dir}\n${u.folder}` : null;
        if (key !== current.current) {
          current.current = key;
          setCancelling(false);
          setSince(u ? Date.now() : null);
        }
        setUnpacking(u);
      }),
    []
  );
  const elapsed = useElapsed(since);
  const done = unpacking?.done ?? 0;
  const total = unpacking?.total ?? 0;
  const count = total > 0 ? `${done.toLocaleString()} of ${total.toLocaleString()} ${total === 1 ? 'file' : 'files'}` : null;
  // A long wait is told as it starts to show (the count so far), then once per quarter of the way, so it is heard to be
  // moving without a running commentary; a short one stays quiet.
  const quarter = total > 0 ? Math.floor((done / total) * 4) : 0;
  const told = useRef<{ quarter: number; text: string } | null>(null);
  if (!elapsed || !count || cancelling) told.current = null;
  else if (!told.current || told.current.quarter !== quarter) told.current = { quarter, text: `${count} unpacked.` };
  if (!unpacking) return null;
  const cancel = () => {
    keepFocusInDialog(document.activeElement);
    setCancelling(true);
    void api.projects.cancelOpen().catch(() => setCancelling(false));
  };
  return (
    <Modal
      title={`Unpacking ${unpacking.name}`}
      describedBy="unpack-status"
      icon={<FileArchive />}
      onClose={cancel}
      busy={cancelling}
      dismissOnBackdrop={false}
      footer={
        <button className="btn busy-cancel" data-autofocus disabled={cancelling} onClick={cancel}>
          {cancelling ? 'Canceling…' : 'Cancel'}
        </button>
      }
    >
      <div className="unpack-body">
        <p id="unpack-status" className="unpack-status" role="status">
          {cancelling
            ? 'Nothing unpacked is kept, and the ZIP file is unchanged.'
            : 'Making a working copy of the project. The ZIP file is only read, and Cancel removes the unfinished copy.'}
        </p>
        <div className="sr-only" role="status">
          {told.current?.text ?? ''}
        </div>
        <div className="unpack-progress">
          {/* Its place is kept while the unfinished copy is removed, so nothing moves, but it no longer measures anything. */}
          {cancelling ? (
            <div className="unpack-bar retired" aria-hidden="true" />
          ) : count ? (
            <div
              className="unpack-bar"
              role="progressbar"
              aria-label="Files unpacked"
              aria-valuemin={0}
              aria-valuemax={total}
              aria-valuenow={done}
              aria-valuetext={count}
            >
              <span style={{ width: `${Math.min(100, (done / total) * 100)}%` }} />
            </div>
          ) : (
            <div className="unpack-bar" aria-hidden="true" />
          )}
          <div className="unpack-count" aria-hidden="true">
            <Spinner decorative />
            <span>{cancelling ? 'Removing the unfinished copy…' : (count ?? 'Starting…')}</span>
            {elapsed && !cancelling && <span className="elapsed">{elapsed}</span>}
          </div>
        </div>
        <div className="path-group">
          <div className="field-label">New folder</div>
          {/* The folder it goes in and its own name, which gains a number only if that name is taken by then. */}
          <PathReadout path={`${unpacking.dir.replace(/[\\/]$/, '')}${isWindowsPath(unpacking.dir) ? '\\' : '/'}${unpacking.folder}`} />
        </div>
      </div>
    </Modal>
  );
}

// ---------- Downloading ----------

/**
 * The files of a project being opened that a cloud drive (iCloud Drive and the like) left in the cloud only, being
 * downloaded before the project is read (#3413), over Welcome, the opening's outline or the trust prompt. It counts
 * them against the total, so a wait of seconds to a minute reads as one rather than as a hang. Cancel, or Esc, calls
 * the open off, leaving the folder as it was. A failure closes it and is told as a notice.
 */
export function DownloadingModal() {
  const [downloading, setDownloading] = useState<Downloading | null>(null);
  const [cancelling, setCancelling] = useState(false);
  const [since, setSince] = useState<number | null>(null);
  // The download the dialog is showing: progress on it keeps the dialog as it is, another one starts it afresh.
  const current = useRef<number | null>(null);
  useEffect(
    () =>
      api.on('projects:downloading', (d) => {
        const key = d?.id ?? null;
        if (key !== current.current) {
          current.current = key;
          setCancelling(false);
          setSince(d ? Date.now() : null);
        }
        setDownloading(d);
      }),
    []
  );
  const elapsed = useElapsed(since);
  const done = downloading?.done ?? 0;
  const total = downloading?.total ?? 0;
  const count = `${done.toLocaleString()} of ${total.toLocaleString()} ${total === 1 ? 'file' : 'files'}`;
  // As unpacking is told: once the wait starts to show, then once per quarter of the way.
  const quarter = total > 0 ? Math.floor((done / total) * 4) : 0;
  const told = useRef<{ quarter: number; text: string } | null>(null);
  if (!elapsed || cancelling) told.current = null;
  else if (!told.current || told.current.quarter !== quarter) told.current = { quarter, text: `${count} downloaded.` };
  if (!downloading) return null;
  const cancel = () => {
    keepFocusInDialog(document.activeElement);
    setCancelling(true);
    void api.projects.cancelOpen(downloading.id).catch(() => setCancelling(false));
  };
  return (
    <Modal
      title={`Downloading ${downloading.name}`}
      describedBy="download-status"
      icon={<CloudDownload />}
      onClose={cancel}
      closeLabel="Cancel opening"
      busy={cancelling}
      dismissOnBackdrop={false}
      footer={
        <button className="btn busy-cancel" data-autofocus disabled={cancelling} onClick={cancel}>
          {cancelling ? 'Canceling…' : 'Cancel'}
        </button>
      }
    >
      <div className="unpack-body" data-testid="downloading-project">
        <p id="download-status" className="unpack-status" role="status">
          {cancelling
            ? 'The project isn’t opened. The files already downloaded stay on this Mac.'
            : 'Some of this project’s files are stored only in the cloud, so they’re downloaded before it opens.'}
        </p>
        <div className="sr-only" role="status">
          {told.current?.text ?? ''}
        </div>
        <div className="unpack-progress">
          {cancelling ? (
            <div className="unpack-bar retired" aria-hidden="true" />
          ) : (
            <div
              className="unpack-bar"
              role="progressbar"
              aria-label="Files downloaded"
              aria-valuemin={0}
              aria-valuemax={total}
              aria-valuenow={done}
              aria-valuetext={count}
            >
              <span style={{ width: `${total > 0 ? Math.min(100, (done / total) * 100) : 0}%` }} />
            </div>
          )}
          <div className="unpack-count" aria-hidden="true">
            <Spinner decorative />
            <span>{cancelling ? 'Stopping the download…' : `Downloading from the cloud… ${count}`}</span>
            {elapsed && !cancelling && <span className="elapsed">{elapsed}</span>}
          </div>
        </div>
        <div className="path-group">
          <div className="field-label">Project folder</div>
          <PathReadout path={downloading.dir} />
        </div>
      </div>
    </Modal>
  );
}

// ---------- New project ----------

// The website tools are set up once the project is open, its preview saying so (#3830): the dialog waits for neither.
const STEPS: Array<{ id: ProgressEvent['step']; label: string }> = [
  { id: 'files', label: 'Preparing files' },
  { id: 'preview', label: 'Opening your project' }
];

/**
 * What a failed attempt is about, so the message lands beside what it concerns: the name (a folder by that name is
 * already there), the chosen location, or neither. Cancel is not a failure and is told as such.
 */
const EMPTY_NAME = 'Enter a project name.';
type Problem = { text: string; about: 'name' | 'location' | 'other' | 'canceled'; target?: string };
function problemOf(message: string): Problem {
  if (/^Cancell?ed\b/i.test(message)) {
    const rest = message.replace(/^Cancell?ed\.?\s*/i, '');
    return { about: 'canceled', text: rest ? `Setup was canceled. ${rest}` : 'Setup was canceled. Nothing it made was kept.' };
  }
  // A folder the preview cannot run under (#1366), told first: the folder's own name, quoted in it, may read like any other.
  if (/^The preview can’t run from a folder/.test(message)) return { about: 'location', text: message };
  // A folder by this name is already there: a new name or another folder answers it.
  if (/already exists and is not empty|^Enter a project name/i.test(message)) return { about: 'name', text: message };
  // The chosen folder cannot be written to, is inside the open project, or inside what the project starts from (#4562),
  // or is no folder: only another folder answers it.
  if (
    /does not have permission to write|outside the open project|^The project can’t be made inside |is not a folder\. Choose another folder/i.test(
      message
    )
  )
    return { about: 'location', text: message };
  return { about: 'other', text: message };
}

/**
 * The themes side by side (#3756), each as a sample of its colours and display face with its whole name and what it
 * comes with, so they compare at a glance. One row: more themes than fit scroll sideways rather than taking height
 * from the previews below. A radio group, moved through by the arrow keys as the starters are.
 */
function ThemeSwitcher({ themes, value, onChange }: { themes: ThemePack[]; value: string; onChange: (id: string) => void }) {
  const group = useRef<HTMLDivElement>(null);
  // The chosen theme is in view, whether it was chosen by keys or opened on (a redesign starts on another theme). The
  // row scrolls sideways only: the dialog's body stays where it is.
  useEffect(() => {
    const row = group.current;
    const card = row?.querySelector<HTMLElement>('[aria-checked="true"]');
    if (!row || !card) return;
    // The row is its cards' offset parent, so these are places in its content, whatever it is scrolled to.
    const pad = getComputedStyle(row);
    const start = card.offsetLeft - parseFloat(pad.paddingLeft);
    const end = card.offsetLeft + card.offsetWidth + parseFloat(pad.paddingRight) - row.clientWidth;
    if (row.scrollLeft > start) row.scrollLeft = start;
    else if (row.scrollLeft < end) row.scrollLeft = end;
  }, [value]);
  return (
    <div
      ref={group}
      className="theme-row"
      role="radiogroup"
      aria-labelledby="new-project-theme-label"
      aria-describedby="new-project-theme-about"
      onKeyDown={(e) => {
        if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End'].includes(e.key)) return;
        e.preventDefault();
        const at = themes.findIndex((t) => t.id === value);
        const next =
          e.key === 'Home'
            ? 0
            : e.key === 'End'
              ? themes.length - 1
              : (at + (rowStep(e.key, e.currentTarget) || (e.key === 'ArrowUp' ? -1 : 1)) + themes.length) % themes.length;
        onChange(themes[next].id);
        const row = e.currentTarget;
        // The row has already scrolled sideways to it; focusing reveals it in the dialog's body if that has scrolled away.
        requestAnimationFrame(() => row.querySelector<HTMLElement>('[aria-checked="true"]')?.focus());
      }}
    >
      {themes.map((t) => {
        const on = t.id === value;
        const cue = themeCue(t);
        return (
          <button
            key={t.id}
            type="button"
            className="theme-card"
            role="radio"
            aria-checked={on}
            aria-labelledby={`theme-${t.id}-name`}
            aria-describedby={`theme-${t.id}-meta`}
            data-theme={t.id}
            tabIndex={on ? 0 : -1}
            onClick={() => onChange(t.id)}
          >
            <span className="mark" aria-hidden="true">
              {on && <Check />}
            </span>
            <span
              className="theme-sample"
              aria-hidden="true"
              style={{ background: cue.background, color: cue.text, fontFamily: cue.display }}
            >
              <span className="theme-sample-type">Aa</span>
              <span className="theme-sample-swatches">
                {cue.swatches.map((c, i) => (
                  <i key={i} style={{ background: c }} />
                ))}
              </span>
            </span>
            <span className="theme-copy">
              <strong id={`theme-${t.id}-name`}>{t.name}</strong>
              <span className="theme-meta" id={`theme-${t.id}-meta`}>
                {themeMeta(t)}
              </span>
            </span>
          </button>
        );
      })}
    </div>
  );
}

/** New project, once the themes it offers have arrived: Welcome shows, and takes New project, before they have. */
/**
 * New project. `wordpress`: started from a WordPress site on Welcome (#3698), whose import review the new project opens
 * on; its site's name is suggested for the project. `website`: from a plain website's folder (#4562), the same way.
 */
export function NewProjectModal({
  onClose,
  redesign,
  wordpress,
  website
}: {
  onClose: () => void;
  redesign?: boolean;
  wordpress?: WordPressStart;
  website?: WebsiteStart;
}) {
  const ready = useStore((s) => s.packs.ready);
  // The editor's code loads while the form is filled in, so the new project shows as soon as it is made.
  useEffect(() => void loadEditor().catch(() => undefined), []);
  if (ready) return <NewProjectForm onClose={onClose} redesign={redesign} wordpress={wordpress} website={website} />;
  return (
    <Modal title={wordpress ? NEW_FROM_WORDPRESS : website ? NEW_FROM_WEBSITE : 'New project'} icon={<LayoutTemplate />} onClose={onClose}>
      <p className="muted" role="status">
        <Spinner decorative /> Loading themes…
      </p>
    </Modal>
  );
}

/** The New project dialog's title when it starts from a WordPress site (#3698), or a website's folder (#4562). */
const NEW_FROM_WORDPRESS = 'New project from WordPress';
const NEW_FROM_WEBSITE = 'New project from a website';

/** How long typing pauses before New project checks where the project would go (#4562). */
const DESTINATION_CHECK_MS = 250;

function NewProjectForm({
  onClose,
  redesign,
  wordpress,
  website
}: {
  onClose: () => void;
  redesign?: boolean;
  wordpress?: WordPressStart;
  website?: WebsiteStart;
}) {
  const openName = useStore((s) => s.snapshot?.state.site.name ?? '');
  const openTheme = useStore((s) => s.snapshot?.state.site.themeId);
  const [name, setName] = useState(() => (redesign ? openName : (wordpress?.siteName ?? website?.siteName ?? '')).slice(0, MAX_COPY_NAME));
  // What the project starts from, which is only read: the project is never made inside it.
  const source = wordpress?.path ?? website?.path;
  const [parent, setParent] = useState('');
  // Development fixtures are offered only when the app is not packaged; until that is known, none is.
  const [dev, setDev] = useState(false);
  useEffect(() => void api.app.info().then((i) => setDev(i.dev)), []);
  // Every theme that can start a site: development fixtures are only for switching. The theme is chosen first, and
  // its site kits are the starting points, its default kit first.
  const packs = useStore((s) => s.packs);
  const themes = useMemo(() => listThemes().filter((t) => !t.devOnly), [packs]); // eslint-disable-line react-hooks/exhaustive-deps
  // A redesign starts on another theme than the site's own: the same theme is the same design.
  const [themeId, setThemeId] = useState(() =>
    redesign ? (themes.find((t) => t.id !== openTheme)?.id ?? defaultTheme().id) : defaultTheme().id
  );
  const theme = themes.find((t) => t.id === themeId) ?? themes[0] ?? getTheme(themeId);
  // A starting point the theme cannot make is left out: each is made once, as Create would make it, by the engine that
  // comes with the editor's code (loading while the form is filled in), so Welcome's launch never evaluates it.
  const [refused, setRefused] = useState<{ themeId: string; ids: ReadonlySet<StarterId> } | null>(null);
  useEffect(() => {
    let current = true;
    void loadEditor()
      .then(({ starterProblem }) => {
        if (current)
          setRefused({
            themeId: theme.id,
            ids: new Set(startersFor(theme.id).flatMap((s) => (starterProblem(s.id, theme.id) ? [s.id] : [])))
          });
      })
      .catch(() => undefined);
    return () => {
      current = false;
    };
  }, [theme.id, packs]); // eslint-disable-line react-hooks/exhaustive-deps
  const STARTERS = useMemo(
    () =>
      startersFor(theme.id)
        .filter((s) => (!s.devOnly || dev) && !(refused?.themeId === theme.id && refused.ids.has(s.id)))
        .map((s) => ({ ...s, blurb: starterBlurb(s) })),
    [theme.id, dev, refused, packs] // eslint-disable-line react-hooks/exhaustive-deps
  );
  const [chosen, setStarter] = useState<StarterId | null>(null);
  // A starter the chosen theme does not have shows its first.
  const starter: StarterId = STARTERS.find((s) => s.id === chosen)?.id ?? STARTERS[0]?.id ?? 'blank';
  // The theme's style variations; the kit's own until one is chosen.
  const [variation, setVariation] = useState<string>('');
  // The style the previews draw: the chosen one, else the starting point's own.
  const chosenVariation = theme.styleVariations?.some((v) => v.id === variation) ? variation : '';
  const shownFor = (id: StarterId) =>
    id === 'showcase' ? undefined : chosenVariation || theme.siteKits?.find((k) => k.id === id)?.variation || undefined;
  const shownVariation = shownFor(starter);
  // The chosen kit's covers, which Preview pages shows each of on a desktop and a phone (#4990).
  const chosenCovers = starterCovers(theme.id, starter);
  const inspectable = chosenCovers && hasCovers(chosenCovers.pages) ? chosenCovers : null;
  const [inspecting, setInspecting] = useState(false);
  const [images, setImages] = useState(true);
  const [progress, setProgress] = useState<ProgressEvent | null>(null);
  const [problem, setProblem] = useState<Problem | null>(null);
  // Whether setup will download anything, known before Create is pressed (null while it is being checked).
  const [tools, setTools] = useState<WebsiteTools | null>(null);
  const [cancelling, setCancelling] = useState(false);
  const [stepSince, setStepSince] = useState<number | null>(null);
  const nameRef = useRef<HTMLInputElement>(null);
  const chooseRef = useRef<HTMLButtonElement>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);
  // Progress belongs to this dialog's own attempt, named in its create call: another attempt still running (from a
  // window closed meanwhile, or one that replaced the open project and is starting its preview) reports nothing
  // here. Once this dialog has gone, its attempt's answer is only told as a notice.
  const attempt = useRef<string | null>(null);
  // Set once the author picks a folder: the suggested one arriving later must not replace it.
  const chosenParent = useRef(false);
  const live = useRef(true);
  const stepRef = useRef<ProgressEvent['step'] | null>(null);
  // A long destination wraps, and a problem appears beneath the name and folder; the previews give back whatever height
  // that adds to the row (--np-extra), so the form still fits the window and the dialog keeps its height.
  const pathWatch = useRef<{ disconnect: () => void } | null>(null);
  const watchPath = useCallback((form: HTMLDivElement | null) => {
    pathWatch.current?.disconnect();
    pathWatch.current = null;
    const row = form?.querySelector<HTMLElement>('.np-identity');
    const field = row?.firstElementChild as HTMLElement | null | undefined;
    if (!form || !row || !field) return;
    // The body reserves a classic scrollbar's gutter (#2143) inside its right padding, so the form still lines up
    // with the header and the footer's buttons. An overlay scrollbar reserves nothing.
    const body = form.parentElement;
    if (body) body.style.setProperty('--np-gutter', `${Math.max(0, body.offsetWidth - body.clientWidth)}px`);
    // The name field is the row's height when the destination is one line and nothing is wrong.
    const modal = form.closest<HTMLElement>('.modal');
    const measure = () => {
      const extra = Math.max(0, row.offsetHeight - field.offsetHeight);
      form.style.setProperty('--np-extra', `${extra}px`);
      // Everything but the previews, as it stands (#3759): a wrapped blurb or the theme header takes more than any
      // fixed budget. The dialog's parts less the previews' own height, whether or not the body is scrolling now.
      const art = form.querySelector<HTMLElement>('.starter-art');
      if (!modal || !body || !art) return;
      const parts = Array.from(modal.children).reduce(
        (sum, el) => sum + (el === body ? body.scrollHeight + body.offsetHeight - body.clientHeight : (el as HTMLElement).offsetHeight),
        0
      );
      const rest = Math.ceil(parts - art.offsetHeight - extra) + 1;
      if (rest > 0) form.style.setProperty('--np-rest', `${rest}px`);
    };
    // Measured a frame later, so writing the budget never resizes what the observer is still delivering (a loop error).
    let frame = 0;
    const later = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(measure);
    };
    const watch = new ResizeObserver(later);
    watch.observe(row);
    watch.observe(form);
    // The dialog's own parts, too: a footer that grows takes its room from the body without resizing the form.
    if (modal) for (const part of Array.from(modal.children)) watch.observe(part);
    pathWatch.current = {
      disconnect: () => {
        cancelAnimationFrame(frame);
        watch.disconnect();
      }
    };
  }, []);
  // The form on screen, and the check of the website tools settled, which Create waits for (src/shared/perf.ts).
  useLayoutEffect(() => perfMarkAtCommit('newProject.formShown'), []);
  useLayoutEffect(() => {
    if (tools !== null) perfMarkAtCommit('newProject.toolsKnown', { tools });
  }, [tools]);
  useEffect(() => {
    live.current = true;
    // Without a suggested folder there is nowhere to create the project until one is chosen, so the form says so.
    void api.dialogs.defaultProjectsFolder().then(
      (d) => !chosenParent.current && setParent(d),
      () =>
        live.current &&
        !chosenParent.current &&
        setProblem({ about: 'location', text: 'Builder couldn’t suggest a folder. Choose where to create the project.' })
    );
    // This form's hold on the starter's tools, set up from the ones shipped with the app while it is open (#4393):
    // let go as it closes, so they stop unless a Create waits on them.
    const hold = newId('tools');
    void api.projects.websiteTools(hold).then(
      (t) => live.current && setTools(t),
      () => live.current && setTools('unknown')
    );
    const off = api.on('create:progress', (p) => {
      if (!attempt.current || p.attempt !== attempt.current) return;
      // Each step is timed from when it began, so a long one shows it is still going.
      if (stepRef.current !== p.step) {
        stepRef.current = p.step;
        setStepSince(Date.now());
      }
      // The last line written for people stays up while the install runs.
      setProgress((prev) => ({ ...p, detail: isPlainDetail(p.detail) ? p.detail : prev?.step === p.step ? prev.detail : undefined }));
    });
    return () => {
      live.current = false;
      void api.projects.releaseWebsiteTools(hold).catch(() => undefined);
      off();
    };
  }, []);
  const running = !!progress && progress.step !== 'error' && progress.step !== 'done';
  const inProgress = !!progress && progress.step !== 'error';
  const lastStep = progress?.step === 'preview' || progress?.step === 'done';
  // Setup can be called off (by Cancel, the close button or Esc) until the new project is starting its preview.
  const canCancel = running && !lastStep && !cancelling;
  const elapsed = useElapsed(running && !cancelling ? stepSince : null, 8000);
  // The form's controls went with it: focus moves to Cancel, then to the dialog once nothing is left to cancel.
  useEffect(() => {
    if (inProgress) cancelRef.current?.focus();
  }, [inProgress]);
  useEffect(() => {
    if (lastStep) keepFocusInDialog(cancelRef.current);
  }, [lastStep]);
  // Back on the form with a problem: the fields it talks about are in view, and focus is on what fixes it: Choose…
  // when only another folder answers it (as Duplicate project does), the name otherwise.
  useEffect(() => {
    if (!problem) return;
    nameRef.current?.closest('.modal-body')?.scrollTo({ top: 0 });
    (problem.about === 'location' ? chooseRef : nameRef).current?.focus();
  }, [problem]);
  // The folder main makes, worked out the same way, so the one shown is the one created.
  const slug = projectFolderName(name.trim());

  const separator = isWindowsPath(parent) ? '\\' : '/';
  const target = parent && name.trim() ? `${parent.endsWith(separator) ? parent : parent + separator}${slug}` : parent;
  // Where the project would go, checked as it is typed (#4562): a folder of its name already taken, a folder that can't
  // be written or served, or one inside what it starts from is said before Create is pressed. Only the answer for the
  // name and folder now in the form counts; Create checks it all again.
  const [checked, setChecked] = useState<{ target: string; problem: Problem | null } | null>(null);
  // Bumped each time a folder is chosen, the same one again included: what is there may have changed meanwhile.
  const [chosenAgain, setChosenAgain] = useState(0);
  useEffect(() => {
    if (!name.trim() || !parent || progress) return;
    let current = true;
    const timer = setTimeout(() => {
      Promise.resolve()
        .then(() => api.projects.checkCreateDestination(name.trim(), parent, source))
        .then(
          (p) => current && setChecked({ target, problem: p ? { about: p.about, text: p.message, target } : null }),
          () => current && setChecked({ target, problem: null })
        );
    }, DESTINATION_CHECK_MS);
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [name, parent, source, target, progress, chosenAgain]);
  const liveProblem = checked?.target === target && name.trim() && parent ? checked.problem : null;
  // A folder that is already there stays the problem while the name still leads to it, and goes when it doesn't; it
  // comes back if the name returns to it. Choosing a folder again asks afresh, in case it was emptied meanwhile.
  const shown = (problem?.about === 'name' && problem.target && problem.target !== target ? null : problem) ?? liveProblem;
  // The author learns whether anything is downloaded before committing to it, by the button or by Enter, and is not
  // offered the same folder again once it was found taken.
  const canCreate =
    !!name.trim() &&
    !!parent &&
    tools !== null &&
    !(shown?.about === 'name' && shown.target === target) &&
    !(shown === liveProblem && liveProblem?.about === 'location');
  const idx = progress ? STEPS.findIndex((s) => s.id === progress.step) : -1;
  // One line per step for a screen reader, in a region that is already there when the form gives way to progress.
  const announce =
    !progress || !inProgress
      ? problem?.about === 'canceled'
        ? problem.text
        : ''
      : cancelling && !lastStep
        ? 'Canceling setup, and removing what it made so far.'
        : idx < 0
          ? progress.message
          : `Step ${idx + 1} of ${STEPS.length}. ${STEPS[idx].label}.${progress.detail ? ` ${progress.detail}` : ''}${lastStep ? ' Setup can no longer be canceled.' : ''}`;
  const status = (
    <div className="sr-only" role="status">
      {announce}
    </div>
  );

  const create = async () => {
    if (attempt.current) return;
    // Enter on an empty name says what is missing and puts the cursor there, rather than doing nothing.
    if (!name.trim() && !running) {
      // A problem already on show (a taken folder, a folder that can't be written) stays the one shown.
      if (!problem) setProblem({ about: 'other', text: EMPTY_NAME });
      nameRef.current?.focus();
      return;
    }
    if (!canCreate) return;
    const id = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
    attempt.current = id;
    setProblem(null);
    setCancelling(false);
    stepRef.current = 'files';
    setStepSince(Date.now());
    setProgress({ step: 'files', message: 'Preparing project files…' });
    perfMark('create.requested', { starter, sampleImages: images });
    // Nothing a closed project left is given back while this one is made and opened (lib/release-memory.ts).
    memoryRelease.forgone();
    let r: { ok: boolean; message?: string; workspaceKey?: string };
    try {
      r = await api.projects.create({
        name: name.trim(),
        parentDir: parent,
        starter,
        sampleImages: images,
        themeId: theme.id,
        ...(variation && starter !== 'showcase' && theme.styleVariations?.some((v) => v.id === variation) ? { variation } : {}),
        ...(redesign ? { redesign: true } : {}),
        ...(source ? { source } : {}),
        ...(wordpress ? { wordpressStart: wordpress.path } : {}),
        attempt: id
      });
    } catch (e) {
      r = { ok: false, message: `The project could not be created: ${errorText(e)}` };
    } finally {
      attempt.current = null;
    }
    // Made from a WordPress site (#3698): the project it made opens on its review, whether or not this dialog is still here.
    // Only remembered here; the editor reads it and shows the review (lib/wordpress-start.ts), so Welcome never loads Import.
    if (r.ok && wordpress && r.workspaceKey) importOnceOpen(wordpress.path, r.workspaceKey);
    // So does one made from a website's folder (#4562).
    if (r.ok && website && r.workspaceKey) importOnceOpen(website.path, r.workspaceKey, 'static-site');
    // The dialog went with the project it was over (the switch happened), so a failure after that is told here.
    if (!live.current) {
      if (!r.ok && r.message) toast(r.message, 'error');
      return;
    }
    // Shown: the dialog has done its job (over the editor it would otherwise stay over the new project).
    if (r.ok) return onClose();
    // The project behind the dialog, if any, is still open and takes input again.
    endEditingHold();
    // The author chose to keep editing it: the dialog makes way.
    if (!r.message) return onClose();
    // Anything else is explained here, with the form as it was, to fix and try again.
    setProblem({ ...problemOf(r.message), target });
    setProgress(null);
  };

  if (progress && progress.step !== 'error') {
    const cancel = () => {
      if (!canCancel) return;
      keepFocusInDialog(cancelRef.current);
      setCancelling(true);
      // Setup goes on when the request to stop it fails: said so, with Cancel back under focus to try again.
      void api.projects.cancelCreate().catch(() => {
        if (!live.current) return;
        setCancelling(false);
        toast('Setup could not be canceled, and is still running. Try Cancel again.', 'error');
        requestAnimationFrame(() => cancelRef.current?.focus());
      });
    };
    return (
      <Modal
        title={`Creating ${name.trim()}`}
        icon={<LayoutTemplate />}
        onClose={cancel}
        closeLabel="Cancel setup"
        busy={!canCancel}
        dismissOnBackdrop={false}
        describedBy="setup-steps"
        footer={
          <>
            <span className="foot-note">{lastStep ? 'Setup can no longer be canceled' : null}</span>
            {/* Once the new project is starting its preview it has replaced the open one: nothing is left to cancel. */}
            {/* data-autofocus: focus lands here from Create, so its ring shows even after a pointer press. */}
            <button
              ref={cancelRef}
              className="btn busy-cancel"
              data-autofocus
              // Enter held down to create lands its repeats here: only a fresh press cancels.
              onKeyDown={(e) => e.key === 'Enter' && e.repeat && e.preventDefault()}
              onClick={cancel}
              disabled={!canCancel}
            >
              {cancelling && !lastStep ? 'Canceling…' : 'Cancel'}
            </button>
          </>
        }
      >
        {status}
        <div className={`setup${cancelling && !lastStep ? ' stopping' : ''}`}>
          <StarterPicture starter={starter} siteName={name} themeId={theme.id} variation={shownVariation} />
          <div className="setup-main">
            <ol id="setup-steps" className="progress-steps">
              {STEPS.map((s, i) => {
                const done = i < idx || progress.step === 'done';
                const active = i === idx;
                return (
                  <li
                    key={s.id}
                    className={`progress-step${done ? ' done' : active ? ' active' : ''}`}
                    aria-current={active ? 'step' : undefined}
                  >
                    <span className="dot">
                      {done ? (
                        <Check aria-hidden="true" />
                      ) : active && !(cancelling && !lastStep) ? (
                        <Spinner decorative />
                      ) : active ? (
                        <span className="stop" />
                      ) : null}
                    </span>
                    <span className="step-label">
                      {done ? <span className="sr-only">Done: </span> : null}
                      {s.label}
                    </span>
                    {active && elapsed && (
                      <span className="elapsed" aria-hidden="true">
                        {elapsed}
                      </span>
                    )}
                    {active && cancelling && !lastStep ? (
                      <span className="progress-detail">Removing what setup made so far…</span>
                    ) : active && progress.detail ? (
                      <span className="progress-detail">{progress.detail}</span>
                    ) : null}
                  </li>
                );
              })}
            </ol>
            <div className="path-group">
              <div className="field-label">Project folder</div>
              <PathReadout path={target} />
            </div>
          </div>
        </div>
      </Modal>
    );
  }

  const onName = shown?.about === 'name';
  const onLocation = shown?.about === 'name' || shown?.about === 'location';
  // What happens offline is in view from the moment the check says setup downloads, before anything is typed (#905).
  // It is the status's second line, in room the footer always keeps, so the dialog never grows as the check settles.
  const showToolsNote = tools === 'download' || tools === 'unknown';
  const oneTheme = themes.length <= 1;
  return (
    <Modal
      title={redesign ? 'Redesign with another theme' : wordpress ? NEW_FROM_WORDPRESS : website ? NEW_FROM_WEBSITE : 'New project'}
      icon={<LayoutTemplate />}
      onClose={onClose}
      footer={
        <>
          {/* Read out as it settles, and describes Create, so nobody creates a project without hearing it: what Create
              does about the website tools, then, when it downloads them, what happens without a connection. */}
          <span id="new-project-tools" className="foot-note tools-note" data-tools={tools ?? 'checking'} role="status">
            {tools === null ? (
              <Spinner decorative />
            ) : tools === 'local' ? (
              <Check aria-hidden="true" />
            ) : (
              <CloudDownload aria-hidden="true" />
            )}
            <span className="tools-text">
              <span className="tools-what">
                {tools === null
                  ? 'Checking website tools…'
                  : tools === 'local'
                    ? 'Website tools are already on this computer'
                    : `Creating your project ${tools === 'download' ? 'downloads' : 'may download'} the website tools that build and preview your site.`}
              </span>
              {showToolsNote && (
                <span id="new-project-tools-note" className="tools-offline">
                  If you’re offline, your project still opens, just without its preview.
                </span>
              )}
            </span>
          </span>
          <button className="btn" onClick={onClose}>
            Cancel
          </button>
          <button className="btn btn-primary" disabled={!canCreate} aria-describedby="new-project-tools" onClick={() => void create()}>
            Create project
          </button>
        </>
      }
    >
      {status}
      {wordpress && (
        <p className="np-wordpress" data-testid="new-project-wordpress">
          <Import aria-hidden="true" />
          <span>
            Starts from <b>{wordpress.file}</b>. Once the project is made, its posts and pages are shown for review before anything is
            imported.
          </span>
        </p>
      )}
      {website && (
        <p className="np-wordpress" data-testid="new-project-website">
          <Globe aria-hidden="true" />
          <span>
            Starts from the folder <b>{website.folder}</b>. Once the project is made, its pages are shown for review before anything is
            imported. The folder isn’t changed.
          </span>
        </p>
      )}
      <div className="new-project-form" ref={watchPath}>
        <div className="np-identity">
          <Field label="Project name" controlId="new-project-name">
            <input
              ref={nameRef}
              id="new-project-name"
              className="input"
              maxLength={MAX_COPY_NAME}
              autoFocus
              placeholder="For example, Harbor Lane Studio"
              value={name}
              aria-invalid={onName || shown?.text === EMPTY_NAME ? true : undefined}
              aria-describedby={shown && (shown.about === 'name' || shown.about === 'other') ? 'new-project-error' : undefined}
              onChange={(e) => {
                setName(e.target.value);
                // A clash with a folder of that name follows the destination; a problem with the chosen folder stays.
                if (problem?.about === 'canceled' || (problem?.text === EMPTY_NAME && e.target.value.trim())) setProblem(null);
              }}
              // Only a fresh press: Enter held through a cancel that hands focus back here must not start again.
              onKeyDown={(e) => e.key === 'Enter' && !e.repeat && !isImeComposing(e) && void create()}
            />
          </Field>
          <div className="field">
            <div className="field-label" id="new-project-path-label">
              Project folder
            </div>
            <div className="np-path-row">
              <PathReadout
                id="new-project-path"
                path={target}
                pending={name.trim() ? undefined : 'your-site'}
                className={onLocation ? 'invalid' : ''}
              />
              <button
                ref={chooseRef}
                className="btn"
                // Focus lands here after a folder failure: its ring shows even when Create was pressed by pointer.
                data-autofocus={shown?.about === 'location' ? '' : undefined}
                aria-describedby={
                  onLocation ? 'new-project-path-label new-project-path new-project-error' : 'new-project-path-label new-project-path'
                }
                onClick={() =>
                  void (async () => {
                    const d = await api.dialogs.chooseFolder('Choose where to create the project', parent);
                    if (d) {
                      chosenParent.current = true;
                      setParent(d);
                      setChecked(null);
                      setChosenAgain((n) => n + 1);
                      if (problem && problem.about !== 'other') setProblem(null);
                    }
                  })()
                }
              >
                Choose…
              </button>
            </div>
          </div>
          {shown && (
            <div
              id="new-project-error"
              className={`scope-note ${shown.about === 'canceled' ? 'info' : 'danger'}`}
              role={shown.about === 'canceled' ? undefined : 'alert'}
            >
              {shown.about === 'canceled' ? <Info aria-hidden="true" /> : <CircleAlert aria-hidden="true" />}
              <span>{shown.text}</span>
            </div>
          )}
        </div>
        <div className="np-start">
          {/* The theme heads the choice it changes, and the previews below are drawn in it. With one theme there is
              nothing to choose, so it is said quietly beside the choice rather than drawn as a setting. */}
          {!oneTheme && (
            <div className="np-theme">
              <div className="field-label" id="new-project-theme-label">
                Theme
              </div>
              <ThemeSwitcher
                themes={themes}
                value={theme.id}
                onChange={(id) => {
                  setThemeId(id);
                  // A variation belongs to the theme that offers it; the new theme starts on its own default.
                  setVariation('');
                }}
              />
              <p className="np-theme-about" id="new-project-theme-about">
                {theme.description} <span className="np-theme-later">{themeLater(theme)}</span>
              </p>
            </div>
          )}
          <div className="np-start-head">
            <div className="field-label" id="new-project-starter-label">
              Start from
            </div>
            {oneTheme && (
              <p className="np-theme-note" id="new-project-theme-about">
                <span className="np-theme-name">{theme.name} theme.</span> {theme.description}
              </p>
            )}
            {/* Outside the radio group, so each card stays one control: it previews the kit chosen there. */}
            {inspectable && (
              <button
                type="button"
                className="link-btn np-preview-kit"
                aria-haspopup="dialog"
                onClick={() => setInspecting(true)}
              >
                Preview {inspectable.kit.name} pages
              </button>
            )}
          </div>
          {inspecting && inspectable && (
            <KitCoverDialog
              title={inspectable.kit.name}
              subtitle={`A site kit of the ${theme.name} theme`}
              pages={inspectable.pages}
              variation={installedVariation(theme, shownVariation, inspectable.kit.variation)}
              onClose={() => setInspecting(false)}
            />
          )}
          <div
            className="starter-grid"
            role="radiogroup"
            aria-labelledby="new-project-starter-label"
            aria-describedby={oneTheme ? 'new-project-theme-about' : undefined}
            onKeyDown={(e) => {
              // Enter creates from a starter as from the name, as a form's radio buttons submit it.
              if (e.key === 'Enter' && !e.repeat) {
                e.preventDefault();
                void create();
                return;
              }
              if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(e.key)) return;
              e.preventDefault();
              const group = e.currentTarget;
              const step = rowStep(e.key, group) || (e.key === 'ArrowUp' ? -1 : 1);
              const at = STARTERS.findIndex((s) => s.id === starter);
              setStarter(STARTERS[(at + step + STARTERS.length) % STARTERS.length].id);
              requestAnimationFrame(() => group.querySelector<HTMLElement>('[aria-checked="true"]')?.focus());
            }}
          >
            {STARTERS.map((s) => {
              const on = starter === s.id;
              return (
                <button
                  key={s.id}
                  className="starter-card"
                  role="radio"
                  aria-checked={on}
                  aria-labelledby={`starter-${s.id}-name`}
                  aria-describedby={`starter-${s.id}-blurb`}
                  tabIndex={on ? 0 : -1}
                  onClick={() => setStarter(s.id)}
                >
                  <StarterPicture starter={s.id} siteName={name} themeId={theme.id} variation={shownFor(s.id)} />
                  <span className="copy">
                    <span className="title-row">
                      <span className="mark" aria-hidden="true">
                        {on && <Check />}
                      </span>
                      <strong id={`starter-${s.id}-name`}>{s.name}</strong>
                    </span>
                    <span className="blurb" id={`starter-${s.id}-blurb`}>
                      {s.blurb}
                    </span>
                  </span>
                </button>
              );
            })}
          </div>
          {/* The same height for either starter, so choosing one never moves the buttons under the pointer. */}
          <div className="np-option">
            {(theme.styleVariations?.length ?? 0) > 0 && starter !== 'showcase' && (
              <div
                className="np-variation"
                role="radiogroup"
                aria-label="Style"
                onKeyDown={(e) => {
                  const ids = ['', ...theme.styleVariations!.map((v) => v.id)];
                  const step = rowStep(e.key, e.currentTarget) || (e.key === 'ArrowDown' ? 1 : e.key === 'ArrowUp' ? -1 : 0);
                  if (!step) return;
                  e.preventDefault();
                  const next = ids[(ids.indexOf(chosenVariation) + step + ids.length) % ids.length];
                  setVariation(next);
                  const radios = e.currentTarget.querySelectorAll<HTMLElement>('[role="radio"]');
                  radios[ids.indexOf(next)]?.focus();
                }}
              >
                <span className="field-label">Style</span>
                {[
                  {
                    id: '',
                    name: theme.siteKits?.find((k) => k.id === starter)?.variation ? 'Starting point’s own' : `${theme.name} default`
                  },
                  ...theme.styleVariations!
                ].map((v) => {
                  const own =
                    v.id === ''
                      ? theme.styleVariations!.find((x) => x.id === theme.siteKits?.find((k) => k.id === starter)?.variation)
                      : (v as StyleVariation);
                  const on = chosenVariation === v.id;
                  return (
                    <button
                      key={v.id}
                      type="button"
                      role="radio"
                      aria-checked={on}
                      tabIndex={on ? 0 : -1}
                      className="np-style"
                      data-on={on ? '' : undefined}
                      onClick={() => setVariation(v.id)}
                    >
                      <span className="np-swatches" aria-hidden="true">
                        {variationSwatches(theme.tokens, own).map((c, k) => (
                          <i key={k} style={{ background: c }} />
                        ))}
                      </span>
                      {v.name}
                    </button>
                  );
                })}
              </div>
            )}
            {starterTakesSamples(starter, theme.id) ? (
              <SwitchRow
                checked={images}
                onChange={setImages}
                label="Include sample images"
                hint="Adds photos to the empty spaces when your site is created."
              />
            ) : (
              <p className="np-option-note">This starting point has no sample images to include.</p>
            )}
          </div>
        </div>
      </div>
    </Modal>
  );
}
