import { stopsExportOnly, type Diagnostic } from '@pipeline/validate';

/** These links are safe to save and undo. The website still cannot be exported. */
export function exportBlockers(diagnostics: readonly Diagnostic[]) {
  const count = diagnostics.filter((d) => d.severity === 'error' && stopsExportOnly(d)).length;
  if (!count) return;
  const links = count === 1 ? '1 link to unpublished content blocks' : `${count} links to unpublished content block`;
  return {
    count,
    message: `${links} website export. Open Project health to check the links. Change them or wait until their destinations are published.`
  };
}
