import type { SeoReport } from '../../seo-report';
import { projectQuery } from '../protocol';

/**
 * The site's search and AI readiness (#4300): the SEO audit, the SEO view's documents and its overview of them, as they
 * read on `day` (lib/seo-report.ts). Asked through lib/seo-report-cache.ts, which shares each answer.
 */
export const seoReport = projectQuery<{ day: string }, SeoReport>('seo-report');
