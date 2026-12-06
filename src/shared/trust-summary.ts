/**
 * The trust prompt's plain account of what a project holds (#2406), from the summary read before it is trusted
 * (ProjectTrustSummary): how many pages, then each kind of code of its own it brings, or that it brings none. It
 * informs the choice and never makes it: the prompt's warning and buttons stay as they are whatever this says.
 */
import type { ProjectTrustSummary } from './api';

export interface TrustSummaryText {
  /** "4 pages.", or null when the pages could not be counted. */
  pages: string | null;
  /** Each kind of code of its own, as a list item; empty when it brings none (or none that could be read). */
  code: string[];
  /** Other things worth knowing that are not code: its own <head> markup without scripts. */
  other: string[];
  /**
   * What to say when it brings none of the code counted, or null when it does: only of what is counted, never that it
   * has no code at all (its own setup files, a server hook, can still run).
   */
  none: string | null;
  /** Set when part of the project could not be read, so there may be more than is listed. */
  partial: string | null;
}

const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

export function trustSummaryText(s: ProjectTrustSummary): TrustSummaryText {
  const code: string[] = [];
  if (s.codeComponents) code.push(count(s.codeComponents, 'custom code component', 'custom code components'));
  if (s.endpoints) code.push(count(s.endpoints, 'API endpoint', 'API endpoints'));
  if (s.converters) code.push(count(s.converters, 'external source converter', 'external source converters'));
  if (s.headCode === 'scripts') code.push('Scripts of its own in every page’s <head>');
  if (s.packages) code.push(`${count(s.packages, 'npm package', 'npm packages')} beyond the website’s own tools`);
  const other = s.headCode === 'markup' ? ['Its own markup in every page’s <head>, with no scripts'] : [];
  const partial = Object.values(s).some((v) => v === null) ? 'Some of its files couldn’t be read, so it may hold more than this.' : null;
  return {
    pages: s.pages === null ? null : `${count(s.pages, 'page', 'pages')}.`,
    code,
    other,
    none: code.length
      ? null
      : partial
        ? 'None of these were found in the files that could be read: custom code components, API endpoints, source converters, head scripts or added npm packages.'
        : 'It has no custom code components, API endpoints, source converters, head scripts or added npm packages.',
    partial
  };
}
