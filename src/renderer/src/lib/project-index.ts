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
import { getTheme } from '@catalogue/index';
import { api, useStore } from '../store';
import { EMPTY_INDEX, projectVariables, stylesheetClasses, type ClassHint, type ProjectIndex } from './project-completions';

/** Stylesheets of the project's own read for their classes, at most, and the largest read. */
const MOST_STYLESHEETS = 40;
const LARGEST_STYLESHEET = 256 * 1024;

interface Read {
  files: string[];
  packages: string[];
  classes: ClassHint[];
}

const NOTHING: Read = { files: [], packages: [], classes: [] };

/** The last read of each opening, with each stylesheet's classes kept by its path and size. */
let last: { opening: string; read: Read; at: number } | null = null;
const sheets = new Map<string, string[]>();
let running: Promise<Read> | null = null;
let runningFor = '';

async function read(opening: string): Promise<Read> {
  const [listed, packages] = await Promise.all([
    api.project.codeFiles(opening).catch(() => null),
    api.project.packages().catch(() => null)
  ]);
  // Only what answers in the shape asked for: Developer mode off, or a project closed meanwhile, lists nothing.
  const entries = listed?.ok === true && Array.isArray(listed.files) ? listed.files.filter((f) => typeof f?.path === 'string') : [];
  const classes: ClassHint[] = [];
  const css = entries.filter((f) => f.path.endsWith('.css') && !f.path.endsWith('.module.css') && f.size <= LARGEST_STYLESHEET);
  for (const f of css.slice(0, MOST_STYLESHEETS)) {
    const key = `${opening}\u0000${f.path}\u0000${f.size}`;
    let names = sheets.get(key);
    if (!names) {
      const got = await api.project.readCodeFile(opening, f.path).catch(() => null);
      names = got?.ok === true && typeof got.text === 'string' ? stylesheetClasses(got.text) : [];
      sheets.set(key, names);
    }
    for (const name of names) classes.push({ name, source: f.path });
  }
  const declared = Array.isArray(packages?.packages) ? packages.packages.flatMap((p) => (typeof p?.name === 'string' ? [p.name] : [])) : [];
  return { files: entries.map((f) => f.path), packages: declared, classes };
}

/** The project's files, packages and stylesheet classes, read once per opening and again when the app regains focus. */
function useRead(opening: string | undefined, on: boolean): Read {
  const [got, setGot] = useState<Read>(() => (last && last.opening === opening ? last.read : NOTHING));
  useEffect(() => {
    if (!on || !opening) return;
    let live = true;
    const load = (fresh: boolean) => {
      if (!fresh && last?.opening === opening && Date.now() - last.at < 2000) return void setGot(last.read);
      if (!running || runningFor !== opening) {
        runningFor = opening;
        running = read(opening).finally(() => (running = null));
      }
      void running.then((r) => {
        last = { opening, read: r, at: Date.now() };
        if (live && useStore.getState().snapshot?.workspaceKey === opening) setGot(r);
      });
    };
    load(false);
    const focus = () => load(true);
    window.addEventListener('focus', focus);
    return () => {
      live = false;
      window.removeEventListener('focus', focus);
    };
  }, [opening, on]);
  return got;
}

/** What the open project offers the code editor's completions; empty while `on` is false. */
export function useProjectIndex(on: boolean): ProjectIndex {
  const snap = useStore((s) => s.snapshot);
  const loadedPacks = useStore((s) => s.packs);
  const state = snap?.state;
  const read = useRead(snap?.workspaceKey, on);
  const variables = useMemo(
    () => (on && state ? projectVariables(state) : []),
    [on, state?.tokens, state?.site.themeId, state?.site.globalCss, loadedPacks] // eslint-disable-line react-hooks/exhaustive-deps
  );
  const siteClasses = useMemo((): ClassHint[] => {
    if (!on || !state) return [];
    return [
      ...stylesheetClasses(getTheme(state.site.themeId).baseCss).map((name) => ({ name, source: 'Theme' })),
      ...stylesheetClasses(state.site.globalCss ?? '').map((name) => ({ name, source: 'Custom CSS' }))
    ];
  }, [on, state?.site.themeId, state?.site.globalCss, loadedPacks]); // eslint-disable-line react-hooks/exhaustive-deps
  const componentFiles = useMemo(
    () => (on && state ? Object.values(state.components).flatMap((d) => (d.kind === 'code' && d.sourcePath ? [d.sourcePath] : [])) : []),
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
      packages: read.packages
    };
  }, [on, variables, siteClasses, read, componentFiles]);
}
