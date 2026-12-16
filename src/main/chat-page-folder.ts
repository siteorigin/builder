import { lstat, opendir } from 'node:fs/promises';
import { extname, join } from 'node:path';
import { MAX_TEXT_FILES, MAX_TEXT_FILE_BYTES, MAX_TEXT_MESSAGE_BYTES, textBytes, textFileName } from '@shared/chat-text-files';
import { MAX_PAGE_PICTURES, isSiteExport, pictureListEstimate, type PageFolder, type PageFolderChoice } from '@shared/page-folder';
import { IMPORT_IMAGE_EXTENSIONS } from '@shared/picture-formats';
import { readChosenTextFiles } from './chat-text-files';

type Offer = Extract<PageFolderChoice, { error: string }>;

const website: Offer = {
  importer: 'website',
  error: 'This looks like a static website. Choose File › Import… to review the site. Nothing was attached.'
};

async function offerImport(path: string): Promise<Offer | null> {
  const { identifyImport } = await import('./import-kind');
  const source = await identifyImport(path);
  if (source.kind === 'wordpress')
    return {
      importer: 'wordpress',
      error:
        'This looks like a WordPress export or backup. Choose File › Import… and select the export file to review it. Nothing was attached.'
    };
  if (source.kind === 'static-site') return website;
  return null;
}

/** Preserve whole file boundaries, including an original file already at the per-file limit. */
function groupPages(sources: PageFolder['files']): PageFolder['files'] {
  const files: PageFolder['files'] = [];
  const separator = '\n\n---\n\n';
  let group = '';
  let number = 0;
  const flush = () => {
    if (!group) return;
    let name: string;
    do {
      number++;
      name = number === 1 ? 'Site pages.md' : `Site pages ${number}.md`;
    } while (sources.some((f) => f.name.toLowerCase() === name.toLowerCase()));
    files.push({ name, text: group });
    group = '';
  };
  for (const file of sources) {
    const part = `# ${file.name}\n\n${file.text}`;
    if (group && textBytes(group + separator + part) > MAX_TEXT_FILE_BYTES) flush();
    if (textBytes(part) > MAX_TEXT_FILE_BYTES) files.push(file);
    else group = group ? group + separator + part : part;
  }
  flush();
  return files;
}

/**
 * Only read top-level Markdown and pictures here or in the named picture folders.
 * Never follow references in Markdown, links on disk or an arbitrary tree of private files.
 * For a site, an export goes to the standard Import dialog only on the author's request.
 */
export async function readPageFolder(root: string, options: { site?: boolean } = {}): Promise<PageFolderChoice> {
  const markdown: string[] = [];
  const pictures: PageFolder['pictures'] = [];
  const exports: string[] = [];
  let hasIndex = false;
  let visited = 0;
  async function visit(folder: string, prefix: string): Promise<string | null> {
    if (!(await lstat(folder)).isDirectory()) return 'Choose the folder itself instead of a link to it.';
    const dir = await opendir(folder);
    for await (const entry of dir) {
      if (++visited > 1000) return 'Choose a smaller folder with just the Markdown and pictures.';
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
      if (!prefix && options.site) {
        if (isSiteExport(name)) exports.push(path);
        if (/^index\.html?$/i.test(name)) hasIndex = true;
      }
      if (!prefix && (ext === 'md' || ext === 'markdown')) markdown.push(path);
      if (IMPORT_IMAGE_EXTENSIONS.includes(ext)) pictures.push({ name: prefix + name, path });
    }
    return null;
  }
  try {
    if (options.site && (await lstat(root)).isFile()) {
      const offer = isSiteExport(root) && (await offerImport(root));
      return offer || { error: 'For a site export, choose File › Import… to check the file. Nothing was attached.' };
    }
    const error = await visit(root, '');
    if (error) return { error };
    // Bound the inspection even when a folder is full of archives.
    if (exports.length > 8) return { error: 'Drop one export file or choose File › Import… to review it.' };
    for (const path of exports) {
      const offer = await offerImport(path);
      if (offer) return offer;
    }
    if (!markdown.length && hasIndex && (await (await import('./import-kind')).staticSiteIndex(root))) return website;
    if (!markdown.length) return { error: 'Choose a folder with a Markdown file (.md or .markdown) at the top level.' };
    if (pictures.length > MAX_PAGE_PICTURES)
      return { error: `A folder can have up to ${MAX_PAGE_PICTURES} pictures. Choose fewer pictures and try again.` };
    const slots = MAX_TEXT_FILES - Number(pictures.length > 0);
    const group = markdown.length > slots;
    if (group && !options.site)
      return {
        error:
          `Combine the copy into at most ${slots} Markdown files.` +
          (pictures.length ? ' One attachment is needed for the picture list.' : '')
      };
    const list = pictureListEstimate(pictures);
    if (list.some((f) => textBytes(f.text) > MAX_TEXT_FILE_BYTES))
      return { error: 'The picture list is too long. Use fewer pictures or shorter names.' };
    const tooLarge = {
      error: `The copy and any picture list must fit in one message of ${MAX_TEXT_MESSAGE_BYTES / 1024} KB. Use less copy or fewer pictures.`
    };
    const order = new Intl.Collator('en', { numeric: true });
    markdown.sort(order.compare);
    const sources: PageFolder['files'] = [];
    let bytes = list.reduce((n, f) => n + textBytes(f.text), 0);
    const names = new Set<string>();
    for (let i = 0; i < markdown.length; i += MAX_TEXT_FILES) {
      const { files, refused } = await readChosenTextFiles(markdown.slice(i, i + MAX_TEXT_FILES));
      if (refused.length) return { error: refused.join(' ') };
      for (const file of files) {
        const key = textFileName(file.name).normalize('NFC').toLowerCase();
        if (names.has(key) || /[\r\n]/.test(file.name))
          return { error: 'Give each Markdown file a distinct name on one line, then try again.' };
        names.add(key);
        bytes += textBytes(file.text);
        if (bytes > MAX_TEXT_MESSAGE_BYTES) return tooLarge;
        sources.push(file);
      }
    }
    const files = group ? groupPages(sources) : sources;
    if (files.length > slots || [...files, ...list].reduce((n, f) => n + textBytes(f.text), 0) > MAX_TEXT_MESSAGE_BYTES) return tooLarge;
    return { files, ...(group ? { sources } : {}), pictures: pictures.sort((a, b) => order.compare(a.name, b.name)) };
  } catch {
    return { error: 'That folder or file couldn’t be read. Check that it is available and try again.' };
  }
}
