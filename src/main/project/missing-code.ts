/**
 * What is said of a project code component whose file is gone (#1540), with nothing else imported: Project health, the
 * export and the project CLI's `doctor` (#4576) all say it this way.
 */
export function missingCodeMessage(name: string, path: string): string {
  return `The code component “${name}” has no file at ${path}: it was moved or deleted outside SiteOrigin Builder. Put the file back, or remove the component and its placements.`;
}
