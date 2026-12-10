import type { ImportChoices } from '@shared/api';

/** An import review's confirmed choices from the renderer, kept only as far as they are well formed. */
export function importChoices(v: unknown): ImportChoices | undefined {
  const c = v as
    | { opening?: unknown; files?: unknown; answering?: { runId?: unknown; questionId?: unknown } | null; preview?: unknown }
    | null
    | undefined;
  // An answer's image is never added as an ordinary import, however malformed the rest: no project opening matches ''.
  if (c && typeof c === 'object' && c.answering !== undefined && (typeof c.opening !== 'string' || !Array.isArray(c.files)))
    return { opening: '', files: [], answering: { runId: '', questionId: '' } };
  if (!c || typeof c.opening !== 'string' || !Array.isArray(c.files)) return undefined;
  const files = c.files.flatMap((f: { path?: unknown; fingerprint?: unknown; webCopy?: unknown }) =>
    f && typeof f.path === 'string' && typeof f.fingerprint === 'string'
      ? [{ path: f.path, fingerprint: f.fingerprint, webCopy: f.webCopy === true }]
      : []
  );
  // The View as preview the files are added in (#5206): its History step says so.
  const preview = typeof c.preview === 'string' && c.preview ? { preview: c.preview } : {};
  if (c.answering === undefined) return { opening: c.opening, files, ...preview };
  // A malformed one still names a question, which none matches: the image is never added as an ordinary import.
  const { runId, questionId } = c.answering && typeof c.answering === 'object' ? c.answering : {};
  return {
    opening: c.opening,
    files,
    ...preview,
    answering: typeof runId === 'string' && typeof questionId === 'string' ? { runId, questionId } : { runId: '', questionId: '' }
  };
}
