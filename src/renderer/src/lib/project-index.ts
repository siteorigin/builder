/**
 * What the code editor completes from the open project (#4629), gathered for every editor of it: the site's variables
 * and the classes of the theme's stylesheet and Custom CSS from the project as it stands, and, read in the background,
 * the project's own files, the classes its stylesheets name and the packages its package.json declares.
 *
 * Files are listed in Developer mode alone; without it (a code component opened from the canvas) the components' own
 * files are still known. What is read is read again when the app comes back into focus, since the files may have been
 * changed in another editor.
 */
import { useEffect, useMemo, useState } from 'react';
import { api, useStore } from '../store';
import { EMPTY_INDEX, projectVariables, stylesheetClasses, themeCss, type ClassHint, type ProjectIndex } from './project-completions';

/** Stylesheets of the project's own read for their classes, at most, and the largest read. */
const MOST_STYLESHEETS = 40;
const LARGEST_STYLESHEET = 256 * 1024;

interface Read {
  files: string[];
  packages: string[];
  classes: ClassHint[];
  /** Read, rather than still being read. */
  done: boolean;
}

const NOTHING: Read = { files: [], packages: [], classes: [], done: false };

/** Each stylesheet's classes, by opening, path and size; read again when the app regains focus. */
const sheets = new Map<string, string[]>();
/** The last read, and the read under way, of each opening and Developer mode (which decides what is listed). */
let last: { key: string; read: Read; at: number } | null = null;
const pending = new Map<string, Promise<Read>>();
/** Moved on by every change to what is known: a read started before it keeps none of the stylesheets it found. */
let era = 0;
/** Heard by every open index when the project's files change. */
const STALE = 'siteorigin:project-index-stale';

/**
 * Says the project's files changed (made, renamed, removed, or `changed` saved), so every open index lists them again
 * rather than joining a read that started before, and a saved stylesheet is read again whatever its size.
 */
export function staleProjectIndex(changed?: string): void {
  era++;
  last = null;
  pending.clear();
  if (changed) for (const k of sheets.keys()) if (k.split('\u0000')[1] === changed) sheets.delete(k);
  window.dispatchEvent(new Event(STALE));
}

async function read(opening: string, fresh: boolean): Promise<Read> {
  if (fresh) {
    era++;
    // What was kept may be out of date: nothing of this opening's is reused, so a failed read is not covered up.
    for (const k of sheets.keys()) if (k.startsWith(`${opening}\u0000`)) sheets.delete(k);
  }
  const started = era;
  const [listed, packages] = await Promise.all([
    api.project.codeFiles(opening).catch(() => null),
    api.project.packages().catch(() => null)
  ]);
  // Only what answers in the shape asked for: Developer mode off, or a project closed meanwhile, lists nothing.
  const entries = listed?.ok === true && Array.isArray(listed.files) ? listed.files.filter((f) => typeof f?.path === 'string') : [];
  const classes: ClassHint[] = [];
  const css = entries.filter((f) => f.path.endsWith('.css') && !f.path.endsWith('.module.css') && f.size <= LARGEST_STYLESHEET);
  if (sheets.size > 4 * MOST_STYLESHEETS) sheets.clear();
  for (const f of css.slice(0, MOST_STYLESHEETS)) {
    const key = `${opening}\u0000${f.path}\u0000${f.size}`;
    // Back from another editor, a stylesheet may have changed without changing size.
    let names = fresh ? undefined : sheets.get(key);
    if (!names) {
      const got = await api.project.readCodeFile(opening, f.path).catch(() => null);
      names = got?.ok === true && typeof got.text === 'string' ? stylesheetClasses(got.text) : undefined;
      // Only a read that worked is kept: a failed one is tried again next time.
      if (names && era === started) sheets.set(key, names);
    }
    for (const name of names ?? []) classes.push({ name, source: f.path });
  }
  const declared = Array.isArray(packages?.packages) ? packages.packages.flatMap((p) => (typeof p?.name === 'string' ? [p.name] : [])) : [];
  return { files: entries.map((f) => f.path), packages: declared, classes, done: true };
}

/** One read of `key` at a time: a second asks for the one under way, unless it must be fresh and that one is not. */
function readOnce(opening: string, key: string, fresh: boolean): Promise<Read> {
  const going = pending.get(key);
  if (going && !fresh) return going;
  const p = read(opening, fresh).finally(() => {
    if (pending.get(key) === p) pending.delete(key);
  });
  pending.set(key, p);
  return p;
}

/** The project's files, packages and stylesheet classes, read once per opening and again when the app regains focus. */
function useRead(opening: string | undefined, on: boolean): Read {
  const developer = useStore((s) => !!s.settings?.developerMode);
  const key = `${opening ?? ''}\u0000${developer}`;
  const [got, setGot] = useState<{ key: string; read: Read }>(() => ({ key, read: last?.key === key ? last.read : NOTHING }));
  useEffect(() => {
    if (!on || !opening) return;
    let live = true;
    let asked = 0;
    const load = (fresh: boolean) => {
      if (!fresh && last?.key === key && Date.now() - last.at < 2000) return void setGot({ key, read: last.read });
      const id = ++asked;
      void readOnce(opening, key, fresh).then((r) => {
        // Only the latest answer, for the project still open: an older read finishing late changes nothing.
        if (!live || id !== asked || useStore.getState().snapshot?.workspaceKey !== opening) return;
        last = { key, read: r, at: Date.now() };
        setGot({ key, read: r });
      });
    };
    load(false);
    const focus = () => load(true);
    window.addEventListener('focus', focus);
    // A changed listing needs listing again; a stylesheet kept by its size still reads the same.
    // Until the new listing is in, the index says it is not ready, so a path asked for meanwhile is asked again.
    const changed = () => {
      setGot((g) => (g.key === key ? { key, read: { ...g.read, done: false } } : g));
      load(false);
    };
    window.addEventListener(STALE, changed);
    return () => {
      live = false;
      window.removeEventListener('focus', focus);
      window.removeEventListener(STALE, changed);
    };
  }, [key, on]); // eslint-disable-line react-hooks/exhaustive-deps
  // What was read for another project or mode is not this one's.
  return got.key === key ? got.read : NOTHING;
}

/** What the open project offers the code editor's completions; empty while `on` is false. */
export function useProjectIndex(on: boolean): ProjectIndex {
  const snap = useStore((s) => s.snapshot);
  const loadedPacks = useStore((s) => s.packs);
  const state = snap?.state;
  const read = useRead(snap?.workspaceKey, on);
  const variables = useMemo(
    () => (on && state ? projectVariables(state) : []),
    [on, state?.tokens, state?.site.themeId, state?.themeLock.theme, state?.site.globalCss, loadedPacks] // eslint-disable-line react-hooks/exhaustive-deps
  );
  const siteClasses = useMemo((): ClassHint[] => {
    if (!on || !state) return [];
    return [
      ...stylesheetClasses(themeCss(state)).map((name) => ({ name, source: 'Theme' })),
      ...stylesheetClasses(state.site.globalCss ?? '').map((name) => ({ name, source: 'Custom CSS' }))
    ];
  }, [on, state?.site.themeId, state?.themeLock.theme, state?.site.globalCss, loadedPacks]); // eslint-disable-line react-hooks/exhaustive-deps
  const componentFiles = useMemo(
    () =>
      on && state ? Object.values(state.components ?? {}).flatMap((d) => (d.kind === 'code' && d.sourcePath ? [d.sourcePath] : [])) : [],
    [on, state?.components] // eslint-disable-line react-hooks/exhaustive-deps
  );
  return useMemo(() => {
    if (!on) return EMPTY_INDEX;
    const classes = new Map<string, ClassHint>();
    for (const c of [...siteClasses, ...read.classes]) if (!classes.has(c.name)) classes.set(c.name, c);
    return {
      variables,
      classes: [...classes.values()],
      files: [...new Set([...read.files, ...componentFiles])],
      packages: read.packages,
      ready: read.done
    };
  }, [on, variables, siteClasses, read, componentFiles]);
}
