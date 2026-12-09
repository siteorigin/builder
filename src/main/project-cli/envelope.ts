/**
 * What the project CLI (#4576) answers with: one envelope per command, the same for `--json` and for the words it
 * prints, and the exit code each kind of failure gives. Scripts and CI read these, so they are a contract: the golden
 * tests in tests/unit/project-cli.test.ts pin them.
 */
import type { Diagnostic } from '@shared/api';

/** The envelope's own format: raised only when a field changes meaning or goes. */
export const CLI_SCHEMA_VERSION = 1;

/** The exit code of each kind of outcome. */
export const EXIT = {
  /** Done: a read, a plan, an applied change, a change that turned out to change nothing, an empty undo. */
  OK: 0,
  /** Something went wrong that is no fault of the request: a file that could not be read or written. */
  INTERNAL: 1,
  /** The command, a flag, or the operations given are not ones the CLI takes. */
  USAGE: 2,
  /** The folder is no project this CLI can read, its theme is not here, or `doctor` found errors. */
  INVALID_PROJECT: 3,
  /** A valid request the project refuses: it would break the project, needs `--yes`, or needs the app. */
  REFUSED: 4,
  /** A file changed between reading the project and writing it, or since the change being undone. */
  CONFLICT: 5,
  /** The project is open in SiteOrigin Builder, or another CLI is writing it. */
  LOCKED: 6,
  /** A change was cut short part way: `undo --apply` puts the files back first. */
  INTERRUPTED: 7,
  /** The theme catalog, or a theme's download, could not be reached: the computer may be offline (`theme fetch`). */
  OFFLINE: 8
} as const;

export type ErrorCode =
  | 'USAGE'
  | 'INVALID_OPERATION'
  | 'INVALID_PROJECT'
  | 'THEME_UNAVAILABLE'
  | 'THEME_WITHDRAWN'
  | 'CATALOG_UNAVAILABLE'
  | 'OFFLINE'
  | 'REFUSED'
  | 'VALIDATION_REFUSED'
  | 'UNSUPPORTED_OPERATION'
  | 'CONFIRMATION_REQUIRED'
  | 'CONFLICT'
  | 'LOCKED'
  | 'INTERRUPTED'
  | 'INTERNAL';

const EXIT_OF: Record<ErrorCode, number> = {
  USAGE: EXIT.USAGE,
  INVALID_OPERATION: EXIT.USAGE,
  INVALID_PROJECT: EXIT.INVALID_PROJECT,
  THEME_UNAVAILABLE: EXIT.INVALID_PROJECT,
  THEME_WITHDRAWN: EXIT.REFUSED,
  CATALOG_UNAVAILABLE: EXIT.INTERNAL,
  OFFLINE: EXIT.OFFLINE,
  REFUSED: EXIT.REFUSED,
  VALIDATION_REFUSED: EXIT.REFUSED,
  UNSUPPORTED_OPERATION: EXIT.REFUSED,
  CONFIRMATION_REQUIRED: EXIT.REFUSED,
  CONFLICT: EXIT.CONFLICT,
  LOCKED: EXIT.LOCKED,
  INTERRUPTED: EXIT.INTERRUPTED,
  INTERNAL: EXIT.INTERNAL
};

export const exitOf = (code: ErrorCode) => EXIT_OF[code];

/** A failure the CLI reports as it is: its code, its words, the project files it is about, and what was planned. */
export class CliError extends Error {
  constructor(
    public readonly code: ErrorCode,
    message: string,
    public readonly extra: { paths?: string[]; diagnostics?: Diagnostic[]; result?: unknown } = {}
  ) {
    super(message);
  }
}

/** One project file a change writes: its path, what happens to it, and its content's SHA-256 before and after (null: absent). */
export interface FileChangeSummary {
  path: string;
  change: 'create' | 'update' | 'delete';
  beforeSha256: string | null;
  afterSha256: string | null;
}

/** What a write command (or an undo) planned or did. */
export interface WriteResult {
  action: 'apply' | 'undo' | 'recover';
  status: 'planned' | 'applied' | 'unchanged' | 'nothingToUndo';
  /** Whether `--apply` needs `--yes` too: the change removes something. */
  requiresYes: boolean;
  /** The operations' types, in order. */
  operations: string[];
  /** Each operation's result, as the pipeline gave it (the IDs it made, say). */
  results: unknown[];
  files: FileChangeSummary[];
  /** Files putting back an interrupted change leaves as they are, changed since by something else: it ends in a conflict. */
  leftAsIs?: string[];
}

export interface Envelope {
  schemaVersion: typeof CLI_SCHEMA_VERSION;
  /** The command's name in the command table (`pages.create`), or null when none could be told from the arguments. */
  command: string | null;
  ok: boolean;
  /** True for a write command run without `--apply`: nothing was written. */
  dryRun: boolean;
  exitCode: number;
  result: unknown;
  diagnostics: Diagnostic[];
  error: { code: ErrorCode; message: string; paths: string[] } | null;
}

/** Diagnostics in a fixed order, so the same project always reads the same. */
function sortDiagnostics(list: readonly Diagnostic[]): Diagnostic[] {
  const rank = { error: 0, warning: 1, info: 2 } as const;
  const key = (d: Diagnostic) => `${d.owner?.kind ?? ''}\0${d.owner?.id ?? ''}\0${d.nodeId ?? ''}\0${d.code}\0${d.message}`;
  return [...list].sort((a, b) => rank[a.severity] - rank[b.severity] || (key(a) < key(b) ? -1 : key(a) > key(b) ? 1 : 0));
}

export function okEnvelope(
  command: string,
  result: unknown,
  opts: { dryRun?: boolean; diagnostics?: Diagnostic[]; exitCode?: number } = {}
): Envelope {
  const exitCode = opts.exitCode ?? EXIT.OK;
  return {
    schemaVersion: CLI_SCHEMA_VERSION,
    command,
    ok: exitCode === EXIT.OK,
    dryRun: opts.dryRun ?? false,
    exitCode,
    result,
    diagnostics: sortDiagnostics(opts.diagnostics ?? []),
    error: null
  };
}

export function errorEnvelope(command: string | null, e: CliError, dryRun = false): Envelope {
  return {
    schemaVersion: CLI_SCHEMA_VERSION,
    command,
    ok: false,
    dryRun,
    exitCode: exitOf(e.code),
    result: e.extra.result ?? null,
    diagnostics: sortDiagnostics(e.extra.diagnostics ?? []),
    error: { code: e.code, message: e.message, paths: [...(e.extra.paths ?? [])].sort() }
  };
}
