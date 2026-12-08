/**
 * Component packages on disk (#371): the file written for a project component, and a file read, checked and made
 * ready to import. What a package holds, and how it lands, is the engine's (engine/component-package.ts).
 */
import { promises as fs } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, posix } from 'node:path';
import type { Token } from 'acorn';
import { acorn } from '../lazy-packages';
import type { AssetRecord, ComponentDefinition, ProjectState } from '@shared/types';
import { altUnchecked } from '@shared/asset-alt';
import { isAppCodePath } from '@shared/code-workspace';
import {
  MAX_PACKAGE_BYTES,
  MAX_PACKAGE_FILES,
  MAX_PACKAGE_FILES_BYTES,
  MAX_PACKAGE_IMAGE_BYTES,
  MAX_PACKAGE_IMAGES_BYTES,
  PACKAGE_IMAGE_EXTENSIONS,
  PackageError,
  decodeComponentPackage,
  packageFilePathProblem,
  type ComponentPackage,
  type PackageFile,
  type PackageImageMime
} from '@shared/component-package';
import { importSpecifiers, importedCode, planComponentPackage, type ComponentImport } from '@engine/component-package';
import { RUNTIME_DIR } from '@generator/index';
import { defFile } from '@shared/component-paths';
import { PACKAGE_SECTIONS, declaredPackages, moduleFiles, packageOf, withoutQuery } from '../codecheck';
import { landPackageFiles, readCodeFile } from './code-files';
import { isPrivateFileName } from './private-files';
import { newId } from '@shared/ids';
import { readRegularFile } from '../packs/files';
import { readIfExists, safeJoin, sha } from './fsutil';
import { importPackageImage, type WriteFence } from './assets';
import { createStarterState } from '@catalogue/starters';
import { ProjectSession } from './session';
import { siteIconRecord } from './site-icons';

const MB = 1024 * 1024;

/**
 * The package file for one project component: its text, and what it leaves out. Each image it shows is read from the
 * project folder and must still be the file its library record names. Fails, saying why, when it can't be made.
 */
export async function buildComponentPackage(
  projectDir: string,
  state: ProjectState,
  definitionId: string,
  app?: string
): Promise<{ text: string; notes: string[]; pkg: ComponentPackage }> {
  const { text, notes, pkg } = await packComponent(projectDir, state, definitionId, app);
  // Only a package this app can read again is written, and only one another project can import (#1417): code the
  // author's project saves with warnings may be what an import, holding a package's code to a stricter policy, refuses.
  await trialImport(
    decodeComponentPackage(text),
    state.site.themeId,
    await readIfExists(join(projectDir, 'package.json')).catch(() => null)
  );
  return { text, notes, pkg };
}

/**
 * The package for one project component as it is now, without the check that a blank project would take it: what Copy
 * component holds for a Paste into another project (#3475), whose own import checks it against that project. `links`
 * counts the links to this site's own pages it left out. Fails, saying why, as buildComponentPackage does.
 */
export async function packComponent(
  projectDir: string,
  state: ProjectState,
  definitionId: string,
  app?: string
): Promise<{ text: string; notes: string[]; pkg: ComponentPackage; links: number }> {
  const { pkg, images, notes, links } = planComponentPackage(state, definitionId, app);
  const files = await packageFilesOf(projectDir, pkg.definitions);
  if (files.length) pkg.files = files;
  let total = 0;
  for (const a of images) {
    const buf = await readRegularFile(safeJoin(projectDir, a.file), MAX_PACKAGE_IMAGE_BYTES).catch(() => null);
    if (!buf || sha(buf) !== a.hash)
      throw new Error(
        `The image “${a.name}” is missing from the project folder or has changed since it was added. Locate it in Assets, then try again.`
      );
    total += buf.length;
    if (total > MAX_PACKAGE_IMAGES_BYTES)
      throw new Error(
        `Its images add up to more than ${MAX_PACKAGE_IMAGES_BYTES / MB} MB, more than one package carries. Use smaller images first.`
      );
    pkg.images.push({
      id: a.id,
      name: a.name,
      mime: a.mime as PackageImageMime,
      hash: a.hash,
      data: buf.toString('base64'),
      ...(a.description ? { description: a.description } : {}),
      ...(a.altSuggestion ? { altSuggestion: a.altSuggestion } : {}),
      ...(altUnchecked(a) ? { altSuggestionUnchecked: true as const } : {})
    });
  }
  const text = `${JSON.stringify(pkg, null, 2)}\n`;
  if (Buffer.byteLength(text) > MAX_PACKAGE_BYTES)
    throw new Error(`The package would be larger than ${MAX_PACKAGE_BYTES / MB} MB. Use smaller images first.`);
  return { text, notes, pkg, links };
}

/** Scripts read token by token (moduleSpecifiers); anything else (Svelte, CSS, JSON) by its import statements' shape. */
const SCRIPT_FILE = /\.(?:[cm]?[jt]sx?)$/i;

/**
 * The import specifiers a module of the project's own names: for a script, read token by token, so an import in a
 * comment or a string is none, and a fixed template (`import(\`./units.ts\`)`) is one; for anything else, or a script
 * the tokenizer can't read (TypeScript it doesn't know), as importSpecifiers finds them.
 */
function moduleSpecifiers(file: string, text: string): string[] {
  if (!SCRIPT_FILE.test(file)) return importSpecifiers(text);
  try {
    const { tokenizer, tokTypes } = acorn();
    const toks = [...tokenizer(text, { ecmaVersion: 'latest', sourceType: 'module', allowHashBang: true })] as Array<
      Token & { value: unknown }
    >;
    const out: string[] = [];
    for (let i = 0; i < toks.length; i++) {
      const t = toks[i];
      const before = toks[i - 1]?.type;
      // Never a property (`labels.import('x')`, `Array.from('abc')`): `from` follows what it imports (`x`, `{ x }`, `*`).
      const isImport = t.type === tokTypes._import && before !== tokTypes.dot && before !== tokTypes.questionDot;
      const isFrom =
        t.type === tokTypes.name &&
        t.value === 'from' &&
        (before === tokTypes.braceR || before === tokTypes.star || before === tokTypes.name || before === tokTypes.string);
      if (!isImport && !isFrom) continue;
      let j = i + 1;
      // import('x') and import(`x`), as well as import 'x' and from 'x'.
      if (isImport && toks[j]?.type === tokTypes.parenL) j++;
      if (toks[j]?.type === tokTypes.string) out.push(String(toks[j].value));
      else if (
        isImport &&
        toks[j]?.type === tokTypes.backQuote &&
        toks[j + 1]?.type === tokTypes.template &&
        toks[j + 2]?.type === tokTypes.backQuote
      )
        out.push(String(toks[j + 1].value));
    }
    return out;
  } catch {
    return importSpecifiers(text);
  }
}

/**
 * Where a package's code reaches into the project's own files (#2233): the helper modules under src/lib/ that its code
 * components import, and those import in turn, each found as the site's build finds it (the first of the files an
 * import may be that is there), and the npm packages those helpers import. `found` says whether a file is there, and
 * whether it is one the package carries; `read` gives a carried file's text. What a code component imports that isn't
 * there, and the files the app writes (code components, the runtime), are left to the code checks. Throws the reason
 * a helper can't travel.
 */
async function helperGraph(
  defs: readonly ComponentDefinition[],
  found: (path: string) => Promise<'carried' | 'own' | null>,
  read: (path: string) => Promise<string>
): Promise<{ files: Map<string, string>; packages: Map<string, string> }> {
  const files = new Map<string, string>();
  const packages = new Map<string, string>();
  const queue: Array<{ file: string; text: string; helper: boolean }> = defs.flatMap((d) =>
    d.kind === 'code' && typeof d.source === 'string' ? [{ file: d.sourcePath ?? defFile(d), text: d.source, helper: false }] : []
  );
  while (queue.length) {
    const { file, text, helper } = queue.shift()!;
    for (const spec of helper ? moduleSpecifiers(file, text) : importSpecifiers(text)) {
      const bare = withoutQuery(spec);
      const pkg = bare === 'svelte' || bare.startsWith('svelte/') ? null : packageOf(bare);
      if (pkg !== null) {
        if (helper && !packages.has(pkg)) packages.set(pkg, file);
        continue;
      }
      // `#lib/…`, a path from the file, or one from the project's root (`/src/lib/…`), as the build resolves them.
      const at = /^#lib(?=$|\/)/.test(bare)
        ? posix.normalize(`src/lib${bare.slice(4)}`)
        : bare.startsWith('./') || bare.startsWith('../')
          ? posix.normalize(`${posix.dirname(file)}/${bare}`)
          : bare.startsWith('/') && !bare.startsWith('//')
            ? posix.normalize(bare.slice(1))
            : null;
      if (at === null) continue;
      if (isAppCodePath(at)) {
        // A helper may use the runtime every site has. A component or design lands under a new name, which a helper
        // naming it by its old one would never find, and one placing a contact form would decide where it sends.
        if (helper && !at.startsWith(`${RUNTIME_DIR}/`))
          throw new Error(
            `${file} imports the code component or design "${spec}", which takes a new name wherever the package lands. Import it from a code component instead.`
          );
        continue;
      }
      let target: string | null = null;
      for (const candidate of moduleFiles(at)) {
        const there = await found(candidate);
        if (!there) continue;
        if (there === 'own')
          throw new Error(
            `${file} imports "${spec}", which would load ${candidate} of this project instead of the file the package brings. Rename or remove ${candidate}, then import again.`
          );
        target = candidate;
        break;
      }
      // What a component imports that isn't there, its code check names; a helper's, nothing else would.
      if (target === null && helper) throw new Error(`${file} imports "${spec}", which is not a file of the project's own.`);
      if (target === null || files.has(target)) continue;
      const problem = packageFilePathProblem(target);
      if (problem) throw new Error(`${file} imports "${spec}", which a package can't bring: ${problem}.`);
      if (files.size >= MAX_PACKAGE_FILES)
        throw new Error(`Its code imports more than ${MAX_PACKAGE_FILES} files of the project's own, more than one package carries.`);
      const body = await read(target);
      files.set(target, body);
      queue.push({ file: target, text: body, helper: true });
    }
  }
  return { files, packages };
}

/** The project's own files the code of `defs` imports, read from the project folder for its package (#2233). */
async function packageFilesOf(projectDir: string, defs: readonly ComponentDefinition[]): Promise<PackageFile[]> {
  const { files } = await helperGraph(
    defs,
    (path) =>
      fs.lstat(safeJoin(projectDir, path)).then(
        (st) => (st.isFile() || st.isSymbolicLink() ? 'carried' : null),
        () => null
      ),
    async (path) => {
      const r = await readCodeFile(projectDir, path, isAppCodePath);
      if (!r.ok) throw new Error(r.message);
      return r.text;
    }
  );
  let bytes = 0;
  for (const text of files.values()) bytes += Buffer.byteLength(text);
  if (bytes > MAX_PACKAGE_FILES_BYTES)
    throw new Error(
      `The files of the project's own its code imports add up to more than ${MAX_PACKAGE_FILES_BYTES / MB} MB, more than one package carries.`
    );
  return [...files].map(([path, text]) => ({ path, text }));
}

/** A blank project on `themeId`, or on the default theme when that theme can't make one here (a release without its shell). */
function blankOn(themeId: string): ProjectState {
  try {
    return createStarterState('blank', 'Package check', false, themeId);
  } catch {
    return createStarterState('blank', 'Package check', false);
  }
}

/**
 * Import a package as the editor does, with Developer mode on, into a blank project on the theme it was made on (`themeId`),
 * made for it in a folder of its own and removed afterwards: whatever that import refuses, a new project on that theme
 * in this build would refuse too. Throws the reason.
 */
async function trialImport(pkg: ComponentPackage, themeId: string, packageJson: string | null): Promise<void> {
  let dir: string | null = null;
  let session: ProjectSession | null = null;
  let refused: string | null = null;
  try {
    dir = await fs.mkdtemp(join(tmpdir(), 'so-package-check-'));
    // Kept before its first file is written, so a project that fails to be made is still closed.
    session = ProjectSession.starting(dir, blankOn(themeId));
    await session.writeNew();
    // A project with the npm packages the source project has, which one importing it is told to add (#2233).
    await withPackagesOf(dir, packageJson);
    // As the editor imports: the package's images are written before their records land, with sweeping held off.
    const trial = session;
    const at = dir;
    refused = await trial.withImport(async () => {
      let prepared: PreparedImport;
      try {
        prepared = await preparePackageImport(at, trial.state, pkg, { codeAllowed: true });
      } catch (e) {
        if (e instanceof PackageError) return e.message;
        throw e;
      }
      const r = await trial.apply(
        { operations: [...prepared.assets, { type: 'component.import', importId: prepared.input.id }] },
        { label: 'Import component', source: 'user', codeAllowed: true, componentImport: prepared.input }
      );
      return r.ok ? null : (r.error?.message ?? 'it could not be added.').replace(/^Operation \d+ \([\w.]+\): /, '');
    });
  } catch (e) {
    throw new Error(`whether another project could import it could not be checked: ${(e as Error).message}`);
  } finally {
    await session?.close().catch(() => undefined);
    if (dir) {
      // Nor is the note of its site icons, kept for a project's next opening, left behind.
      const icons = siteIconRecord(dir);
      if (icons) await fs.rm(icons.file, { force: true }).catch(() => undefined);
      await fs.rm(dir, { recursive: true, force: true }).catch(() => undefined);
    }
  }
  if (refused)
    throw new Error(`another project would refuse it on import. ${refused.replace(/\s*$/, '')} Fix what it names, then try again.`);
}

/** Read a package file, check its structure and bring its components to the current format. Throws a PackageError. */
export async function readComponentPackage(path: string): Promise<ComponentPackage> {
  const size = await fs.stat(path).then(
    (st) => (st.isFile() ? st.size : -1),
    () => -1
  );
  if (size < 0) throw new PackageError('That component package could not be found. It may have been moved or deleted.');
  if (size > MAX_PACKAGE_BYTES)
    throw new PackageError(`This component package can’t be imported: it is larger than ${MAX_PACKAGE_BYTES / MB} MB.`);
  let buf: Buffer;
  try {
    buf = await readRegularFile(path, MAX_PACKAGE_BYTES);
  } catch (e) {
    throw new PackageError(`That component package could not be read: ${(e as Error).message}`);
  }
  return decodeComponentPackage(buf.toString('utf8'));
}

/** A package ready to land: the import its operation names, and the library records its new images need. */
export interface PreparedImport {
  input: ComponentImport;
  assets: Array<{ type: 'asset.add'; asset: AssetRecord }>;
  /** Take away the helper files the import made (#2233), for an import that does not land. */
  discard: () => Promise<void>;
}

/** The refusals an edit makes before anything of it is saved: an import refused with one of them never lands. */
const REFUSED_UNSAVED = new Set([
  'VALIDATION_FAILED',
  'INVALID_ARGUMENT',
  'SCOPE_MISMATCH',
  'STALE_REVISION',
  'CANCELLED',
  'PATH_DENIED',
  'BUSY'
]);

/**
 * Whether an import refused with `error` never landed, so the helper files it brought (#2233) can be taken away. Any
 * other failure (a save that failed or stopped part way, or anything thrown) may have landed it, or may land it when
 * the project is reopened: its helpers stay, files of the project's own, rather than leave it importing nothing.
 */
export function importRefusedUnsaved(error: { code?: string; recoverable?: boolean } | undefined): boolean {
  // A conflict with the files on disk that can be retried was found before anything was written.
  return !!error?.code && (REFUSED_UNSAVED.has(error.code) || (error.code === 'CONFLICT' && error.recoverable === true));
}

/** The source project's npm packages (its package.json's sections), declared in the project at `dir` too. */
async function withPackagesOf(dir: string, packageJson: string | null): Promise<void> {
  if (!declaredPackages(packageJson).size) return;
  const from = JSON.parse(packageJson!) as Record<string, unknown>;
  const file = join(dir, 'package.json');
  const to = JSON.parse((await readIfExists(file)) ?? '{}') as Record<string, unknown>;
  for (const section of PACKAGE_SECTIONS) {
    const deps = from[section];
    if (deps && typeof deps === 'object' && !Array.isArray(deps)) to[section] = { ...(to[section] as object | undefined), ...deps };
  }
  await fs.writeFile(file, `${JSON.stringify(to, null, 2)}\n`);
}

/**
 * Check a package's helper files against the project it lands in (#2233): each is what its code imports, found where
 * the build finds it, never shadowed by a file of the project's own, and the npm packages they import are ones the
 * project has. Throws a PackageError saying what to change.
 */
async function checkPackageFiles(projectDir: string, pkg: ComponentPackage): Promise<void> {
  const carried = new Map((pkg.files ?? []).map((f) => [f.path, f.text]));
  const refuse = (why: string): never => {
    throw new PackageError(`This component package can’t be imported: ${why}`);
  };
  let graph: Awaited<ReturnType<typeof helperGraph>>;
  try {
    graph = await helperGraph(
      pkg.definitions,
      async (path) => {
        if (carried.has(path)) return 'carried';
        const st = await fs.lstat(safeJoin(projectDir, path)).catch(() => null);
        return st && (st.isFile() || st.isSymbolicLink()) ? 'own' : null;
      },
      async (path) => carried.get(path)!
    );
  } catch (e) {
    return refuse((e as Error).message);
  }
  const unused = [...carried.keys()].find((path) => !graph.files.has(path));
  if (unused) refuse(`it carries ${unused}, which none of its code imports.`);
  const secret = [...carried.keys()].find((path) => path.split('/').some(isPrivateFileName));
  if (secret) refuse(`it carries ${secret}, which is named like a credential or key.`);
  // A file it adds never changes what an import of the project's own loads: for its name without an extension, and
  // with each extension, the file the build finds there now is the one it finds once the package's new files land.
  const here = new Map<string, boolean>();
  const inProject = async (path: string) => {
    if (!here.has(path))
      here.set(
        path,
        await fs.lstat(safeJoin(projectDir, path)).then(
          (st) => st.isFile() || st.isSymbolicLink(),
          () => false
        )
      );
    return here.get(path)!;
  };
  const added = new Set<string>();
  for (const path of carried.keys()) if (!(await inProject(path))) added.add(path);
  for (const path of added) {
    const stem = path.replace(/\.[^./]+$/, '');
    for (const spec of [stem, ...['.mjs', '.cjs', '.js', '.mts', '.cts', '.ts', '.jsx', '.tsx', '.json', '.svelte'].map((e) => stem + e)]) {
      let now: string | null = null;
      let then: string | null = null;
      for (const c of moduleFiles(spec)) {
        const there = await inProject(c);
        if (now === null && there) now = c;
        if (then === null && (there || added.has(c))) then = c;
        if (now !== null && then !== null) break;
      }
      if (now !== null && then !== now)
        refuse(
          `it brings ${then}, which would change what this project's own imports of ${now} load. Rename or remove ${now}, then import again.`
        );
    }
  }
  const have = declaredPackages(await readIfExists(join(projectDir, 'package.json')).catch(() => null));
  for (const [name, file] of graph.packages)
    if (!have.has(name))
      throw new PackageError(
        `${file} in this component package imports "${name}", which is not a package this project has. Add it under Packages in Project health, then import it.`
      );
}

/**
 * Store a package's images in the project, each checked as the library checks a file it imports, and say which library
 * record each became: one the library already has for the same picture, or a new one to add with the import. Nothing
 * is written for a package that would bring code into a project that may not have it (`codeAllowed`), or once any image
 * is refused. Images written for an import that then fails are swept with the project's other unused files; the
 * helper files its code imports (#2233) are written last, and an import that then fails takes them away (`discard`).
 */
export async function preparePackageImport(
  projectDir: string,
  state: ProjectState,
  pkg: ComponentPackage,
  opts: { codeAllowed: boolean; fence?: WriteFence }
): Promise<PreparedImport> {
  const input: ComponentImport = { id: newId('imp'), pkg, images: {} };
  const code = importedCode(state, input);
  if (code.length && !opts.codeAllowed)
    throw new PackageError(
      `This package includes ${code.length === 1 ? `the code component “${code[0].name}”` : `${code.length} code components`}, which ${code.length === 1 ? 'needs' : 'need'} Developer mode. Turn on Developer mode in Settings to import it.`
    );
  if (pkg.files?.length && !opts.codeAllowed)
    throw new PackageError('This package includes code files, which need Developer mode. Turn on Developer mode in Settings to import it.');
  if (pkg.files?.length) await checkPackageFiles(projectDir, pkg);
  const known = Object.values(state.assets.assets);
  const assets: PreparedImport['assets'] = [];
  const createdAt = new Date().toISOString();
  for (const img of pkg.images) {
    const bytes = Buffer.from(img.data, 'base64');
    if (sha(bytes) !== img.hash)
      throw new PackageError(`This component package can’t be imported: the image “${img.name}” in it is damaged.`);
    let stored: { record: AssetRecord; existing: boolean };
    try {
      stored = await importPackageImage(
        projectDir,
        { name: img.name, mime: img.mime, ext: PACKAGE_IMAGE_EXTENSIONS[img.mime], bytes },
        known,
        opts.fence,
        createdAt
      );
    } catch (e) {
      throw new PackageError(`This component package can’t be imported: ${(e as Error).message}`);
    }
    if (!stored.existing) {
      if (img.description) stored.record.description = img.description;
      if (img.altSuggestion) stored.record.altSuggestion = img.altSuggestion;
      // AI's words nobody has checked stay marked in the project they go to (#4263).
      if (img.altSuggestionUnchecked && altUnchecked({ kind: 'image', ...img })) stored.record.altSuggestionUnchecked = true;
      assets.push({ type: 'asset.add', asset: stored.record });
      known.push(stored.record);
    }
    input.images[img.id] = stored.record.id;
  }
  // Its helper files land last, once everything else is checked; one already here with the same code is used as it is.
  let discard = async (): Promise<void> => undefined;
  if (pkg.files?.length) {
    const landed = await landPackageFiles(projectDir, pkg.files, opts.fence ?? (async (write) => (await write(), true)));
    if (!landed.ok) throw new PackageError(`This component package can’t be imported: ${landed.message}`);
    discard = landed.discard;
  }
  return { input, assets, discard };
}
