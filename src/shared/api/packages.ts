/** A project's npm packages: what it uses, updates, advisories and changes. Part of `@shared/api`. */

/** One npm package a project's package.json declares (#1480). */
export interface ProjectPackage {
  name: string;
  /** What package.json asks for: a version (`4.1.0`), a range or a tag. */
  wanted: string;
  section: 'dependencies' | 'devDependencies' | 'optionalDependencies' | 'peerDependencies';
  /** The version set up in the project's website tools, or null when it is not set up there. */
  installed: string | null;
  /** One of the website's own tools (Svelte, SvelteKit, Vite), which Packages never changes or removes. */
  tool: boolean;
  /** What the version set up says of itself (#4631), or null when it is not set up or does not say. */
  description: string | null;
  license: string | null;
  /** Its website and its source code, as `https:` addresses, when the version set up names them. */
  homepage: string | null;
  repository: string | null;
  /** Whether the version set up asks npm to run install scripts, which SiteOrigin Studio never runs. */
  installScripts: boolean;
  /** What may stop the version set up working, as far as the project's own files tell (#4631). */
  warnings: PackageWarning[];
}

/**
 * Something about a package set up in the project that may stop it working, found without the network (#4631): a
 * package it needs alongside it (a peer) missing or at a version it doesn't ask for, or a Node.js it doesn't ask for.
 */
export type PackageWarning =
  { kind: 'peer'; peer: string; wants: string; installed: string | null } | { kind: 'engines'; wants: string; node: string };

/** The open project's npm packages, and why they can't be changed now (null when they can). */
export interface ProjectPackages {
  packages: ProjectPackage[];
  locked: string | null;
  /** Whether the author let Packages ask the public npm registry about packages for this project (#4631). */
  registryAllowed: boolean;
  /**
   * Whether the project's npm settings (.npmrc) name a registry of their own, which packages are then added from:
   * it may have other packages and versions than the public registry Packages searches.
   */
  ownRegistry: boolean;
  /** Whether the author let the security check send the project's public packages to npm (#4632), apart from the registry. */
  advisoriesAllowed: boolean;
  /** The last check for updates of this opening of the project (#4632), or null when none ran. */
  updates: PackageUpdatesCheck | null;
  /** The last security check of this opening of the project (#4632), or null when none ran. */
  advisories: PackageAdvisoriesCheck | null;
}

/**
 * How far a package's latest version is from the one set up (#4632): a patch or a minor update keeps its API; a
 * major one (a minor one below 1.0, as npm's carets read it) may break the code using it.
 */
export type PackageUpdateKind = 'patch' | 'minor' | 'major';

/** A newer version of one of the project's own packages on the public npm registry (#4632). */
export interface PackageUpdate {
  name: string;
  /** The version set up. */
  installed: string;
  latest: string;
  kind: PackageUpdateKind;
  /** Where its releases are told of: its source's releases page, else its versions on npm's website. */
  releases: string;
}

/** What a check for updates found (#4632). */
export interface PackageUpdatesCheck {
  /** When it ended (ms since the epoch). */
  checkedAt: number;
  updates: PackageUpdate[];
  /** How many packages are at their latest version. */
  current: number;
  /** Packages whose latest version couldn't be read, each with why. */
  failed: Array<{ name: string; message: string }>;
  /** Packages not checked: not set up, or asked for by something other than a version, range or tag (a folder, Git). */
  skipped: number;
  /** Ran out of time before every package was asked about: those are among `failed`. */
  timedOut: boolean;
}

/** How serious a security advisory is, as npm rates it (#4632). */
export type AdvisorySeverity = 'critical' | 'high' | 'moderate' | 'low' | 'info';

/** A security advisory npm has for a package the project has set up (#4632). */
export interface PackageAdvisory {
  name: string;
  /** The versions set up that it is about. */
  versions: string[];
  severity: AdvisorySeverity;
  title: string;
  /** Its page, as an `https:` address, or null. */
  url: string | null;
  /** The versions it is about, as npm says them (`<4.17.21`), or null. */
  range: string | null;
  id: string | null;
}

/** Packages the security check never names to npm (#4632), counted by where they come from. */
export interface AdvisorySkips {
  /** From a registry other than the public one. */
  private: number;
  /** From a folder or a file on this computer, or linked to one. */
  local: number;
  git: number;
  /** One of the project's own workspaces. */
  workspace: number;
  /** Where it came from can't be told from the lock (no `resolved`, or not the registry's own tarball of it). */
  unverified: number;
}

/** What a security check found (#4632). */
export interface PackageAdvisoriesCheck {
  checkedAt: number;
  advisories: PackageAdvisory[];
  /** How many packages (by name, every version of each) were sent. */
  checked: number;
  skipped: AdvisorySkips;
  /** Public packages past the most one check sends, not checked. */
  over: number;
  /** Advisories npm sent that couldn't be read (no severity or range it knows): the check may be incomplete. */
  unreadable: number;
}

/**
 * A place the project's own files use an npm package (#4633): an import in code (`import`, `export … from`, `import()`,
 * `require()`), a stylesheet's `@import` or `@use`, or a command one of package.json's scripts runs.
 */
export interface PackageSpot {
  /** The package used. */
  name: string;
  /** The part of the package imported (`mini` of `zod/mini`), or null for the package itself. */
  subpath: string | null;
  /** What was written there: the module imported, or the command a script runs. */
  spec: string;
  kind: 'import' | 'dynamic' | 'require' | 'css' | 'script';
  /** The project-relative file, `package.json` for a script, a code component's own path for its code. */
  file: string;
  line: number;
  column: number;
  /** The code component whose code it is, when it is one's. */
  component?: { id: string; name: string };
  /** The script it is in, for a script's command. */
  script?: string;
}

/**
 * Where the project uses one package (#4633), as far as an offline scan of its files read. `complete` is false when
 * the scan stopped at its bounds: no spot then never means the package is unused.
 */
export interface PackageUsage {
  name: string;
  spots: PackageSpot[];
  complete: boolean;
}

/** A package the public npm registry found for a search (#4631), at its latest version. */
export interface PackageSearchHit {
  name: string;
  version: string;
  description: string | null;
}

/**
 * What to know before adding a package from the registry (#4631), none of which stops it being added: its version is
 * deprecated, the package was first published less than 14 days ago, it is downloaded fewer than 500 times a week, or
 * the version runs install scripts (which SiteOrigin Studio never runs).
 */
export type PackageCaution = 'deprecated' | 'very-new' | 'few-downloads' | 'install-scripts';

/** What the public npm registry says of a package (#4631), at its latest version or the one asked about. */
export interface PackageRegistryDetails {
  name: string;
  /** The version described, or null when the registry's record of the package couldn't be read. */
  version: string | null;
  description: string | null;
  license: string | null;
  homepage: string | null;
  repository: string | null;
  /** The registry's reason the version is deprecated, or null when it isn't (or couldn't be read). */
  deprecated: string | null;
  /** When the package was first published (ISO), or null when unknown. */
  created: string | null;
  /** Downloads in the last week, or null when unknown. */
  weeklyDownloads: number | null;
  /** Whether the version runs install scripts, or null when unknown. */
  installScripts: boolean | null;
  cautions: PackageCaution[];
  /**
   * What couldn't be read, so the cautions it would show are unknown: the package's record, its downloads; `retry`
   * when trying again may bring them.
   */
  missing: { record?: string; downloads?: string; retry?: boolean };
}

/** Why the registry couldn't answer (#4631): `retry` when trying again may help (offline, a timeout, the registry busy). */
export type RegistryResult<T> = { ok: true; value: T } | { ok: false; message: string; retry: boolean };

/** A change to a project's npm packages: add or update one (`name` or `name@version`), remove one by name, or update several. */
export type PackageChange =
  | { add: string; remove?: never; update?: never }
  | { remove: string; add?: never; update?: never }
  /** Several of the project's own packages updated together, each to the exact version named (`zod@4.1.0`), in one resolution (#4632). */
  | { update: string[]; add?: never; remove?: never };

/** What reviewPackageChange worked out (#4634): why not, nothing to change (`message`), or a change to review. */
export type PackageReviewResult =
  | { ok: false; message: string; review?: never }
  | { ok: true; message: string; review?: never }
  | { ok: true; review: PackageReview; message?: never };

/** A change to a project's packages as npm worked it out, before anything of the project is changed (#4634). */
export interface PackageReview {
  /** Given to applyPackageChange to make exactly this change. */
  token: string;
  /** What was asked, in words: `Update “zod” to its latest version`. */
  title: string;
  /** Every package whose entry changes, by name. Empty when only packages they depend on change. */
  diff: PackageDiffEntry[];
}

/** A step of package work (#4634), in the order a change takes them; `restoring` puts the files back. */
export type PackageChangePhase = 'resolving' | 'installing' | 'verifying' | 'restoring';

/** Where package work has got to (#4634), sent as `packages:progress` events. */
export interface PackageChangeProgress {
  opening: string;
  /** The work's `id`, as it was asked with. */
  id: string;
  phase: PackageChangePhase;
  /** Its place among the steps (1-based), of `total`. */
  step: number;
  total: number;
  /** npm's output so far, cleaned of secrets, its newest PACKAGE_LOG_LIMIT bytes. */
  log: string;
  /** Older output was let go to keep the log within the limit. */
  trimmed: boolean;
  /** Whether a stop is still taken: not while the files are being put back. */
  cancellable: boolean;
}

/** How applyPackageChange or rollbackPackageChange ended (#4634). */
export interface PackageChangeResult {
  ok: boolean;
  message: string;
  /** The change landed and was checked: give this to rollbackPackageChange to put the files back. */
  undo?: string;
  /** What the check after the change found wrong: each code component import the new packages don't have. */
  problems?: string[];
  /** The files were put back as they were before the change. */
  rolledBack?: boolean;
  /** Putting the files back failed: these still differ from what they were. */
  stillDiffer?: string[];
}

/** One package whose entry a change to the project's packages changes (#4634), as npm worked it out away from the project. */
export interface PackageDiffEntry {
  name: string;
  change: 'added' | 'removed' | 'changed';
  /** Where package.json keeps it (after the change; before it, for one removed). */
  section: 'dependencies' | 'devDependencies' | 'optionalDependencies' | 'peerDependencies';
  /** Where package.json kept it before, when the change moves it. */
  fromSection?: PackageDiffEntry['section'];
  /** The version or range package.json asks for, before and after: null where it isn't declared. */
  wantedBefore: string | null;
  wantedAfter: string | null;
  /** The version the lock resolves it to, before and after: null where it has none. */
  resolvedBefore: string | null;
  resolvedAfter: string | null;
  /** Across a major version (a minor one below 1.0): code using it may need changes. */
  major: boolean;
}
