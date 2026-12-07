/**
 * describe_image (#4267): the assistant can't see pictures, but with an image describer (#4262) it can have a library
 * picture described, for its alt text or to answer what it shows. A small copy goes to the describer's model, never
 * to the chat's, and only its words come back. It changes nothing: alt text is written with the usual edits.
 */
import { z } from 'zod';
import type { DescribeImageResult } from '@shared/api';
import { modelInfo } from './models';
import { toolError, type ToolOutcome } from './result';

export const DESCRIBE_IMAGE_ARGS = z.object({
  assetId: z.string().min(1).describe('The library picture, by its assetId (search_assets, <editor_context> or where it is placed).'),
  pageId: z
    .string()
    .optional()
    .describe('The page it is on or goes on: the alt text is written in its language, with its title as context.'),
  collectionId: z.string().optional().describe('Instead of a page, the collection of the post it is in or goes in.'),
  entryId: z.string().optional().describe('With collectionId, the post: its title is context.')
});

type DescribeImageArgs = z.infer<typeof DESCRIBE_IMAGE_ARGS>;

export const DESCRIBE_IMAGE_DESCRIPTION =
  "Have a library picture described, since you can't see pictures: a small copy of it, without its location or camera details, goes to the image describer your instructions name, which returns alt text for it in the site's (or the page's) language, or says it looks purely decorative. It changes nothing. Use it to write the alt text of a picture you place or that has none (with no altSuggestion and no words from the author), and to answer what a picture shows. Use the alt text as it comes unless the page needs it shorter, and name it in your reply so the author can check it. A decorative verdict is only an offer: never mark a picture decorative for it; say it looks decorative and that the author can mark it so. When it fails, ask the author what the picture shows, or leave its alt text blank and say so.";

export const DESCRIBE_IMAGE_BRIEF =
  'Alt text for a library picture from the image describer (a small copy is sent), or that it looks decorative: offer that, never apply it. Name the alt text in your reply. On failure, ask the author.';

/** The run's part: describing one picture, for this request only. Absent where no describer is available. */
export interface DescribeToolHost {
  describeImage?(args: DescribeImageArgs): Promise<DescribeImageResult>;
}

/** The model that described a picture, as the result names it to the assistant and the result card to the author. */
export const describedBy = (by: { provider: string; model: string }): string =>
  modelInfo(by.provider as Parameters<typeof modelInfo>[0], by.model).label || by.model;

const FALLBACK =
  'Ask the author what the picture shows (with a choice to set it later), or leave its alt text blank and say in your reply that it still needs writing.';

export async function runDescribeImage(args: DescribeImageArgs, host: DescribeToolHost): Promise<ToolOutcome> {
  if (!host.describeImage)
    return toolError('SCOPE_MISMATCH', `Pictures cannot be described from this request. ${FALLBACK}`, { recoverable: false });
  if (args.pageId !== undefined && (args.collectionId !== undefined || args.entryId !== undefined))
    return toolError('INVALID_ARGUMENT', 'Name a page or a collection, not both.');
  const r = await host.describeImage(args);
  if (!r.ok) {
    if (r.reason === 'cancelled') return toolError('CANCELLED', 'The description was called off.', { recoverable: false });
    if (r.reason === 'image') return toolError('INVALID_ARGUMENT', `${r.message} ${FALLBACK}`, { details: { assetId: args.assetId } });
    // A describer that has gone describes nothing more in this request; one that failed on this picture may on another.
    return toolError('VALIDATION_FAILED', `The picture could not be described: ${r.message} ${FALLBACK}`, {
      ...(r.reason === 'unavailable' ? { recoverable: false } : {}),
      details: { assetId: args.assetId, ...(r.reason === 'unavailable' ? { unavailable: r.unavailable } : {}) }
    });
  }
  const by = describedBy(r.by);
  return {
    ok: true,
    content:
      r.description.kind === 'alt'
        ? { assetId: args.assetId, alt: r.description.text, describedBy: by }
        : {
            assetId: args.assetId,
            decorative: true,
            describedBy: by,
            note: 'It looks purely decorative. Do not mark it decorative: say so in your reply, and that the author can mark it decorative where it is placed if it adds nothing the words around it do not say.'
          }
  };
}
