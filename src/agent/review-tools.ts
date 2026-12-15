/**
 * Client review editions (#1984): listing them, and queueing one to capture.
 */
import type { z } from 'zod';
import type { ProjectState } from '@shared/types';
import { normalizeRoute } from '@shared/routes';
import { toolError, type ResultOutcome, type ToolOutcome } from './result';
import { pickReviewPages, reviewPages, reviewRoutes, reviewWidths } from '@shared/review-edition';
import { publishedState } from '@engine/published-state';
import type { TOOL_ARGS } from './tool-args';
import type { ToolHost } from './tool-host';

/** list_review_editions: the project’s client review editions, newest first. */
export async function listReviewEditions(host: ToolHost): Promise<ToolOutcome | ResultOutcome> {
  if (!host.reviewEditions)
    return toolError('SCOPE_MISMATCH', 'Review editions cannot be listed from this request. The author can see them in Client review.', {
      recoverable: false
    });
  const editions = await host.reviewEditions();
  return {
    ok: true,
    content: {
      editions: editions.slice(0, 50).map((m) => ({
        editionId: m.editionId,
        createdAt: m.createdAt,
        // The author's name for the round; their note to the reviewer stays out of the model's context.
        ...(m.round ? { round: m.round } : {}),
        pages: m.routes.map((p) => `${p.title || p.route} (${p.route})`),
        widths: m.widths.map((w) => `${w.label} ${w.width}px`),
        pictures: `${m.captures.filter((c) => c.status === 'captured').length} of ${m.captures.length} taken`
      })),
      ...(editions.length > 50 ? { more: editions.length - 50 } : {}),
      note: editions.length
        ? 'Newest first. The author saves one as an HTML review sheet in Client review.'
        : 'The project has no review editions yet.'
    }
  };
}

/** capture_review_edition: a review edition queued until the request’s changes are kept. */
export async function captureReviewEdition(
  a: z.infer<(typeof TOOL_ARGS)['capture_review_edition']>,
  state: ProjectState,
  host: ToolHost
): Promise<ToolOutcome | ResultOutcome> {
  if (!host.queueReviewEdition)
    return toolError(
      'SCOPE_MISMATCH',
      'A review edition cannot be captured from this request. The author can capture one in Client review.',
      { recoverable: false }
    );
  const routes = reviewRoutes(a.routes.map((r) => normalizeRoute(r)));
  if ('error' in routes) return toolError('INVALID_ARGUMENT', routes.error);
  const widths = reviewWidths(a.widths);
  if ('error' in widths) return toolError('INVALID_ARGUMENT', widths.error);
  const pages = pickReviewPages(reviewPages(publishedState(state)), routes);
  if ('error' in pages)
    return toolError('INVALID_ARGUMENT', `${pages.error} Use the routes read_project lists for published pages, entries and archives.`);
  const r = await host.queueReviewEdition(pages, widths);
  if (!r.ok) return toolError('CONFLICT', r.message, { recoverable: false });
  return {
    ok: true,
    content: {
      queued: {
        pages: r.pages.map((p) => `${p.title || p.route} (${p.route})`),
        widths: r.widths.map((w) => `${w.label} ${w.width}px`)
      },
      note: 'Queued: it is captured after your reply, once every change this request makes is kept, and the card then offers "Save HTML review sheet…". It is not captured yet: never say it was.'
    }
  };
}
