import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readPageFolder } from '../../src/main/chat-page-folder';
import type { PageFolder, PageFolderChoice } from '@shared/page-folder';
import { checkTextFiles } from '@shared/chat-text-files';
import type { ChatTextFile } from '@shared/api';

const h = vi.hoisted(() => ({
  opening: 'now',
  state: { chatTextFiles: {} as Record<string, ChatTextFile[]>, chatImages: {} as Record<string, string[]> },
  selected: null as PageFolderChoice | null,
  action: null as null | { run: () => void },
  opened: vi.fn(),
  notices: [] as string[],
  imports: [] as string[][],
  during: () => {},
  cancel: false,
  partial: false
}));
vi.mock('../../src/renderer/src/store', () => ({
  api: {
    ai: { choosePageFolder: async () => h.selected },
    project: {
      importAssets: async (paths: string[]) => {
        h.imports.push(paths);
        h.during();
        const files = paths.map((path, i) => ({ path, assetId: 'a_' + i }));
        if (h.partial) files.pop();
        return { ok: true, assetIds: files.map((f) => f.assetId), files: files.reverse() };
      }
    }
  },
  getState: () => ({ ...h.state, snapshot: { workspaceKey: h.opening } }),
  setState: (data: object) => Object.assign(h.state, data),
  toast: (text: string, _kind: string, action: typeof h.action) => {
    h.notices.push(text);
    h.action = action;
  }
}));
vi.mock('../../src/renderer/src/lib/actions', () => ({ importIntoSite: h.opened }));
vi.mock('../../src/renderer/src/lib/import-review', () => ({
  reviewImport: async (paths: string[]) => (h.cancel ? null : { paths, choices: { opening: h.opening, files: [] } }),
  assetArrived: async () => true
}));
const FOLDER = '../../src/renderer/src/lib/chat-page-folder';
const DROP = '../../src/renderer/src/lib/chat-drop';
const choose = async () => (await import(FOLDER)).choosePageFolderIntoChat('chat');
let root: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'so-page-folder-'));
  h.selected = null;
  h.action = null;
  h.opened.mockClear();
  h.state = { chatTextFiles: {}, chatImages: {} };
  h.opening = 'now';
  h.during = () => {};
  h.cancel = false;
  h.partial = false;
  h.imports = [];
  h.notices = [];
});
afterEach(() => rmSync(root, { force: true, recursive: true }));
const write = (name: string, content = 'photo') => writeFileSync(join(root, name), content);
const folder = (count = 2): PageFolder => ({
  files: [{ name: 'Copy.md', text: '# A page' }],
  pictures: Array.from({ length: count }, (_, i) => ({ name: 'images/' + i + '.webp', path: join(root, 'images', i + '.webp') }))
});

describe('a page folder selected by the author', () => {
  it('groups the whole site in filename order without clipping, changing the originals or widening the chat limits', async () => {
    const files = [1, 2, 3, 4, 10, 11].map((i) => ({ name: i + '.md', text: '# Article ' + i + '\n' + 'é'.repeat(8500) }));
    for (const file of [...files].reverse()) write(file.name, file.text);
    write('photo.jpg');
    write('.secret.md');
    mkdirSync(join(root, 'notes'));
    write('notes/private.md');
    symlinkSync(join(root, '.secret.md'), join(root, 'linked.md'));
    const site = await readPageFolder(root, { site: true });
    if ('error' in site) throw new Error(site.error);
    expect(site.sources).toEqual(files);
    expect(site.files.map((f) => f.name)).toEqual(['Site pages.md', 'Site pages 2.md']);
    const body = site.files.map((f) => f.text).join('\n\n---\n\n');
    expect(body).toBe(files.map((f) => '# ' + f.name + '\n\n' + f.text).join('\n\n---\n\n'));
    expect(body).not.toContain(root);
    h.selected = site;
    expect(await choose()).toEqual({ to: 'chat', added: 4 });
    expect(checkTextFiles(h.state.chatTextFiles.chat)).toHaveProperty('files');
    write('12.md', 'é'.repeat(15000));
    expect(await readPageFolder(root, { site: true })).toHaveProperty('error');
  });
  it('keeps a full-size file separate and refuses an unreadable section of a larger site', async () => {
    write('1.md', 'a'.repeat(65536));
    for (let i = 2; i < 7; i++) write(i + '.md', '# Part ' + i);
    const site = await readPageFolder(root, { site: true });
    if ('error' in site) throw new Error(site.error);
    expect(site.files[0]).toEqual({ name: '1.md', text: 'a'.repeat(65536) });
    write('6.md', 'bad\0section');
    expect(await readPageFolder(root, { site: true })).toHaveProperty('error');
  });
  it('offers the WordPress importer only on a content match and never attaches the export or imports pictures', async () => {
    write('readme.md', 'Instructions');
    write('cover.jpg');
    write('export.xml', '<rss><channel/></rss>');
    const source = join(root, 'export.xml');
    expect(await readPageFolder(root, { site: true })).toHaveProperty('files');
    expect(await readPageFolder(source, { site: true })).not.toHaveProperty('importer');
    write('export.xml', '<rss><channel><wp:wxr_version>1.2</wp:wxr_version></channel></rss>');
    h.selected = await readPageFolder(root, { site: true });
    expect(h.selected).toMatchObject({ importer: 'wordpress' });
    expect(await readPageFolder(source, { site: true })).toEqual(h.selected);
    expect((await choose()).added).toBe(0);
    expect(h.imports).toHaveLength(0);
    expect(h.notices.join(' ')).toMatch(/WordPress.*Import/);
    expect(h.notices.join(' ')).not.toContain(root);
    expect(h.opened).not.toHaveBeenCalled();
    h.action!.run();
    expect(h.opened).toHaveBeenCalledWith('wordpress');
    h.opening = 'another';
    h.action!.run();
    expect(h.opened).toHaveBeenCalledTimes(1);
  });
  it('reads Markdown in natural order, preserves the body and never follows links or unrelated folders', async () => {
    const copy = '# A walk\n\n![View](images/sea.webp)\n\n![Private](../other.png)';
    write('10-end.MARKDOWN', 'Last');
    write('2-copy.md', copy);
    write('map.JPG');
    write('.notes.md');
    write('secret.json');
    write('draft.txt');
    mkdirSync(join(root, 'images'));
    mkdirSync(join(root, 'backup'));
    write('images/sea.webp');
    write('images/draft.md');
    write('backup/extra.png');
    symlinkSync(join(root, 'backup'), join(root, 'photos'), 'dir');
    symlinkSync(join(root, 'secret.json'), join(root, 'linked.md'));
    symlinkSync(join(root, 'map.JPG'), join(root, 'images/other.jpg'));
    expect(await readPageFolder(root)).toEqual({
      files: [
        { name: '2-copy.md', text: copy },
        { name: '10-end.MARKDOWN', text: 'Last' }
      ],
      pictures: [
        { name: 'images/sea.webp', path: join(root, 'images/sea.webp') },
        { name: 'map.JPG', path: join(root, 'map.JPG') }
      ]
    });
  });
  it('rejects a missing, oversized or unreadable brief and never loses one file silently', async () => {
    expect(await readPageFolder(root)).toHaveProperty('error');
    write('copy.md', '\0');
    expect(await readPageFolder(root)).toHaveProperty('error');
    write('copy.md', 'x'.repeat(65537));
    expect(await readPageFolder(root)).toHaveProperty('error');
    for (let i = 0; i < 5; i++) write(i + '.md', 'An offer');
    expect(await readPageFolder(root)).toHaveProperty('error');
  });
  it('reserves room for an index and rejects a message over the combined byte limit', async () => {
    for (let i = 0; i < 3; i++) write(i + '.md', 'x'.repeat(50000));
    expect(await readPageFolder(root)).toHaveProperty('error');
    for (let i = 0; i < 4; i++) write(i + '.md', 'Text');
    expect(await readPageFolder(root)).toHaveProperty('files');
    write('room.jpg');
    expect(await readPageFolder(root)).toHaveProperty('error');
    for (let i = 0; i < 5; i++) write(i + '.jpg');
    expect(await readPageFolder(root)).toHaveProperty('error');
  });
  it('imports pictures through Assets and attaches ordinary Markdown and picture chips together', async () => {
    h.selected = folder();
    expect(await choose()).toEqual({ to: 'chat', added: 4 });
    expect(h.state.chatTextFiles.chat[0].text).toBe('# A page');
    expect(JSON.parse(h.state.chatTextFiles.chat[1].text)).toEqual(h.selected.pictures.map(({ name }, i) => ({ name, assetId: 'a_' + i })));
    expect(h.state.chatImages.chat).toEqual(['a_0', 'a_1']);
    expect(h.imports).toEqual([h.selected.pictures.map((x) => x.path)]);
    expect(JSON.stringify(h.state)).not.toContain(root);
  });
  it('keeps every file in a large gallery paired with its real record, even if they returned out of order', async () => {
    h.selected = folder(6);
    expect(await choose()).toEqual({ added: 2, to: 'chat' });
    const index = h.state.chatTextFiles.chat[1];
    expect(index.name).toBe('Page pictures.json');
    expect(JSON.parse(index.text)).toEqual(h.selected.pictures.map(({ name }, i) => ({ name, assetId: 'a_' + i })));
    expect(JSON.stringify(h.state)).not.toContain(root);
    expect(h.state.chatImages).toEqual({});
  });
  it('does not import pictures if the copy would not fit', async () => {
    h.selected = folder();
    h.state.chatTextFiles.chat = Array.from({ length: 4 }, (_, i) => ({ id: 'tf_' + i, name: i + '.md', text: 'hi' }));
    expect((await choose()).added).toBe(0);
    expect(h.imports).toHaveLength(0);
    expect(h.notices).toHaveLength(1);
  });
  it('keeps the draft together on cancellation, a refused photo, or a switch of project', async () => {
    h.selected = folder();
    h.cancel = true;
    expect((await choose()).added).toBe(0);
    h.cancel = false;
    h.partial = true;
    expect((await choose()).added).toBe(0);
    h.partial = false;
    h.during = () => {
      h.opening = 'different';
    };
    expect((await choose()).added).toBe(0);
    expect(h.state).toEqual({ chatTextFiles: {}, chatImages: {} });
  });
  it('follows the message if moved while its pictures import and never revives a discarded draft', async () => {
    const { retargetDrops } = await import(DROP);
    h.selected = folder();
    h.during = () => retargetDrops('chat', null);
    expect((await choose()).added).toBe(0);
    h.during = () => retargetDrops('chat', 'moved');
    expect((await choose()).to).toBe('moved');
    expect(h.state.chatTextFiles.moved[0].name).toBe('Copy.md');
    expect(h.state.chatImages.moved).toHaveLength(2);
  });
});
