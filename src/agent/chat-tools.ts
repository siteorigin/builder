/**
 * What belongs to the conversation itself: its questions, its attached and offered files, its design cards, and more tools.
 */
import type { z } from 'zod';
import type { ProjectState } from '@shared/types';
import { answered, toolError, type ResultOutcome, type ToolOutcome } from './result';
import { DEFAULT_FILE_PAGE } from './attached-files';
import { textFilePart } from '@shared/chat-text-files';
import { checkDownloadContent, downloadFileName } from '@shared/chat-downloads';
import { makeDirections } from '@shared/design-directions';
import type { TOOL_ARGS } from './tool-args';
import type { ToolHost } from './tool-host';
import { libraryImage, imageRef } from './asset-tools';

/** read_attached_file: a text file the user attached, a part at a time. */
export function readAttachedFile(a: z.infer<(typeof TOOL_ARGS)['read_attached_file']>, host: ToolHost): ToolOutcome | ResultOutcome {
  const file = host.attachedFile?.(a.fileId) ?? null;
  if (!file)
    return toolError(
      'INVALID_ARGUMENT',
      `No text file attached to this conversation has the fileId "${a.fileId}". The request's own files are listed in <editor_context> attachedFiles.`
    );
  const part = textFilePart(file.text, a.offset ?? 0, a.limit ?? DEFAULT_FILE_PAGE);
  return {
    ok: true,
    content: {
      fileId: file.id,
      name: file.name,
      chars: file.text.length,
      offset: part.offset,
      nextOffset: part.nextOffset,
      text: part.text,
      ...(part.nextOffset === null ? { note: 'This is the end of the file.' } : {})
    }
  };
}

/** propose_design_directions: directions shown as cards on the reply. */
export function proposeDesignDirections(
  a: z.infer<(typeof TOOL_ARGS)['propose_design_directions']>,
  host: ToolHost
): ToolOutcome | ResultOutcome {
  const made = makeDirections(a.directions);
  if ('error' in made) return toolError('INVALID_ARGUMENT', made.error);
  return {
    ok: true,
    directions: made.list,
    content: {
      revision: host.revision(),
      shown: made.list.map((d) => d.title),
      note: 'The cards are on your reply, each with a way to branch it into a variation and all of them to compare. Introduce them in a sentence or two; never repeat what they say.'
    }
  };
}

/** create_download: a file attached to the reply for the author to save. */
export function createDownload(a: z.infer<(typeof TOOL_ARGS)['create_download']>, host: ToolHost): ToolOutcome | ResultOutcome {
  if (!host.makeDownload)
    return toolError('SCOPE_MISMATCH', 'Files cannot be made from this request. Give the content in your reply instead.', {
      recoverable: false
    });
  const checked = checkDownloadContent(a.content, a.format);
  if ('error' in checked) return toolError('INVALID_ARGUMENT', checked.error);
  const made = host.makeDownload({
    name: downloadFileName(a.filename, a.format),
    format: a.format,
    content: a.content,
    bytes: checked.bytes
  });
  if (!made.ok) return toolError('INVALID_ARGUMENT', made.message);
  return {
    ok: true,
    content: {
      fileId: made.file.id,
      name: made.file.name,
      format: made.file.format,
      bytes: made.file.bytes,
      note: 'The file is attached to your reply with a Save button. Say in a sentence what it holds; do not repeat its content.'
    }
  };
}

/** request_tools: more groups of tools opened for the next step. */
export function requestTools(a: z.infer<(typeof TOOL_ARGS)['request_tools']>, host: ToolHost): ToolOutcome | ResultOutcome {
  if (!host.requestTools)
    return toolError(
      'SCOPE_MISMATCH',
      'No more tools can be offered to this request. Do what you can with the tools you have, and tell the author what is left.',
      { recoverable: false }
    );
  const r = host.requestTools(a.groups);
  if (!r.ok) return toolError('INVALID_ARGUMENT', r.message);
  return {
    ok: true,
    content: {
      revision: host.revision(),
      opened: r.opened,
      tools: r.tools,
      note: `From your next step you also have ${r.tools.join(', ')}. Use them for what the author asked, and nothing else.`
    }
  };
}

/** request_clarification: a question to the author, with choices or library images to pick from. */
export async function requestClarification(
  a: z.infer<(typeof TOOL_ARGS)['request_clarification']>,
  state: ProjectState,
  host: ToolHost
): Promise<ToolOutcome | ResultOutcome> {
  // The whole offer is checked before the user is asked: a question never shows a picture that is not there.
  const ids = [...new Set(a.assetIds ?? [])];
  if (ids.length && a.widenScope)
    return toolError('INVALID_ARGUMENT', 'A widenScope question takes no assetIds: ask about the images in a separate question.');
  const missing = ids.filter((id) => libraryImage(state, id) === null);
  if (missing.length)
    return toolError(
      'INVALID_ARGUMENT',
      `No library image has the assetId ${missing.map((id) => `"${id}"`).join(', ')}. Use the assetIds search_assets returns.`
    );
  const images = ids.map((id) => imageRef(libraryImage(state, id)!));
  // A choice is answered by its label alone, as the user reads it (runs of spaces show as one), so two labels that
  // read the same could never be told apart. A widening question's choices are the app's own: the model's are dropped.
  const plain = (t: string) => t.replace(/\s+/g, ' ').trim();
  const offered = a.widenScope
    ? []
    : (a.choices ?? []).map((c) =>
        typeof c === 'string' ? { label: plain(c), description: '' } : { label: plain(c.label), description: plain(c.description) }
      );
  if (offered.some((c) => !c.label))
    return toolError('INVALID_ARGUMENT', 'A choice has no label: give each choice a few words the user can pick.');
  const seen = new Set<string>();
  const twice = offered.find((c) => (seen.has(c.label.toLowerCase()) ? true : (seen.add(c.label.toLowerCase()), false)));
  if (twice)
    return toolError(
      'INVALID_ARGUMENT',
      `Two choices are both "${twice.label}": give each choice its own label, since the answer is the label.`
    );
  const described = offered.some((c) => c.description);
  const answer = await host.ask(
    a.question,
    offered.map((c) => c.label),
    a.widenScope,
    images.length ? images : undefined,
    described ? offered.map((c) => c.description || null) : undefined
  );
  // The project as it is once answered: an edit or image the author saved while it waited moved it on (#1281, #1968).
  return { ok: true, content: { revision: host.revision(), ...answered(answer, host) } };
}
