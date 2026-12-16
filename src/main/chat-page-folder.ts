import { lstat, opendir } from 'node:fs/promises';
import { extname, join } from 'node:path';
import { MAX_TEXT_FILES, MAX_TEXT_FILE_BYTES, MAX_TEXT_MESSAGE_BYTES, textBytes } from '@shared/chat-text-files';
import { MAX_PAGE_PICTURES, pictureListEstimate, type PageFolder } from '@shared/page-folder';
import { IMPORT_IMAGE_EXTENSIONS } from '@shared/picture-formats';
import { readChosenTextFiles } from './chat-text-files';

/**
 * A single page, not a site import. Read the Markdown at the top level and hand
 * picture paths to the normal image importer. Never follow Markdown links on disk.
 * Only look inside the explicit pictures subfolders, never a tree of private files.
 */
export async function readPageFolder(root: string): Promise<PageFolder | { error: string }> {
  const markdown: string[] = [];
  const pictures: PageFolder['pictures'] = [];
  let visited = 0;
  async function visit(folder: string, prefix: string): Promise<string | null> {
    if (!(await lstat(folder)).isDirectory()) return 'Choose the page folder itself instead of a link to it.';
    const dir = await opendir(folder);
    for await (const entry of dir) {
      if (++visited > 1000) return 'Choose a smaller folder with the Markdown and pictures for one page.';
      const name = entry.name;
      if (name.startsWith('.') || entry.isSymbolicLink()) continue;
      const path = join(folder, name);
      if (!prefix && entry.isDirectory() && /^(?:images|photos|pictures|media)$/i.test(name)) {
        const error = await visit(path, name + '/');
        if (error) return error;
        continue;
      }
      if (!entry.isFile()) continue;
      const ext = extname(name).slice(1).toLowerCase();
      if (!prefix && (ext === 'md' || ext === 'markdown')) markdown.push(path);
      if (IMPORT_IMAGE_EXTENSIONS.includes(ext)) pictures.push({ name: prefix + name, path });
      if (pictures.length > MAX_PAGE_PICTURES)
        return `A page folder can have up to ${MAX_PAGE_PICTURES} pictures. Choose a folder for a single page.`;
    }
    return null;
  }
  try {
    const error = await visit(root, '');
    if (error) return { error };
    if (!markdown.length) return { error: 'Choose a folder with a Markdown file (.md or .markdown) at the top level.' };
    const index = pictures.length > 0;
    if (markdown.length + Number(index) > MAX_TEXT_FILES)
      return {
        error: index
          ? `Combine the copy into at most ${MAX_TEXT_FILES - 1} Markdown files. One attachment is needed for the picture list.`
          : `Combine the copy into at most ${MAX_TEXT_FILES} Markdown files.`
      };
    const order = new Intl.Collator('en', { numeric: true });
    const { files, refused } = await readChosenTextFiles(markdown.sort(order.compare));
    if (refused.length) return { error: refused.join(' ') };
    const list = pictureListEstimate(pictures);
    if (list.some((f) => textBytes(f.text) > MAX_TEXT_FILE_BYTES))
      return { error: 'The picture list is too long. Use fewer pictures or shorter names.' };
    if ([...files, ...list].reduce((n, f) => n + textBytes(f.text), 0) > MAX_TEXT_MESSAGE_BYTES)
      return {
        error: `The page copy and any picture list must fit in one message of ${MAX_TEXT_MESSAGE_BYTES / 1024} KB. Use less copy or fewer pictures.`
      };
    return { files, pictures: pictures.sort((a, b) => order.compare(a.name, b.name)) };
  } catch {
    return { error: 'That page folder couldn’t be read. Check that it is available and try again.' };
  }
}
