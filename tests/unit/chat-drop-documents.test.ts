/**
 * Files dropped on the AI Chat composer (#1924): a downloadable document is imported into Assets as a document and
 * attached to the unsent message beside dropped images, instead of being refused as "not an image".
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  state: { snapshot: { workspaceKey: 'w1', state: { assets: { assets: {} } } }, chatImages: {} as Record<string, string[]> } as Record<
    string,
    unknown
  >,
  imports: [] as Array<{ paths: string[]; kind: string | undefined; answering?: unknown }>,
  reviews: [] as Array<{ paths: string[]; kind: string | undefined }>,
  toasts: [] as Array<{ text: string; tone: string }>,
  /** Run once an import has been made: another project opening meanwhile, say. */
  after: undefined as (() => void) | undefined,
  released: [] as string[],
  /** What the app's chooser picked, for a review with no paths. */
  chosen: [] as string[],
  /** Whether the new record reaches this window before the import's answer is used. */
  arrives: true,
  /** The project's records, as asking it directly finds them. */
  listed: null as Record<string, unknown> | null,
  singles: [] as boolean[]
}));

vi.mock('../../src/renderer/src/store', () => ({
  api: {
    project: {
      importAssets: async (paths: string[], kind: string | undefined, choices?: { answering?: unknown }) => {
        h.imports.push({ paths, kind, ...(choices?.answering ? { answering: choices.answering } : {}) });
        h.after?.();
        return { ok: true, assetIds: paths.map((p) => `a_${p.split('/').pop()!.replace(/\W/g, '')}`) };
      },
      snapshot: async () => (h.listed ? { workspaceKey: 'w1', state: { assets: { assets: h.listed } } } : null),
      stagePastedImages: async () => ({ ok: true, batch: 'b1', paths: ['/tmp/paste/Pasted image.png'] }),
      releasePastedImages: async (batch: string) => void h.released.push(batch)
    },
    pathForFile: (f: { path?: string }) => f.path ?? ''
  },
  getState: () => h.state,
  setState: (patch: Record<string, unknown>) => Object.assign(h.state, patch),
  toast: (text: string, tone: string) => h.toasts.push({ text, tone })
}));
vi.mock('../../src/renderer/src/lib/import-review', () => ({
  reviewImport: async (paths: string[] | undefined, kind: string | undefined, _wanted?: () => boolean, single?: boolean) => {
    // The chooser cancelled: main answers null.
    if (!paths && !h.chosen.length) return null;
    const picked = paths ?? h.chosen;
    h.reviews.push({ paths: picked, kind });
    if (single !== undefined) h.singles.push(single);
    // A file the review can't add is left out of `paths`, but was still chosen.
    return {
      paths: picked.filter((p) => !p.endsWith('.bad')),
      chosen: picked.length,
      choices: { opening: 'w1', files: [] },
      reviewed: false
    };
  },
  assetArrived: async () => h.arrives
}));

// Imported by a path held in a variable: the Node type-check project does not take in the renderer's store.
const CHAT_DROP_PATH = '../../src/renderer/src/lib/chat-drop';
type Attached = Promise<{ ids: string[]; to: string | null }>;
type Answering = { runId: string; questionId: string };
const { chooseImagesIntoChat, importIntoChat, importPastedIntoChat, importAnswerImage, importPastedAnswerImage } = (await import(
  /* @vite-ignore */ CHAT_DROP_PATH
)) as {
  chooseImagesIntoChat(conversationId: string): Attached;
  importIntoChat(paths: string[], conversationId: string): Attached;
  importPastedIntoChat(files: Array<{ type: string }>, conversationId: string): Attached;
  importAnswerImage(paths: string[] | undefined, q: Answering, stillAsked: () => boolean): Promise<string | null>;
  importPastedAnswerImage(
    files: Array<{ type: string; arrayBuffer?: () => Promise<ArrayBuffer> }>,
    q: Answering,
    stillAsked: () => boolean
  ): Promise<string | null>;
};

describe('documents dropped on the composer (#1924)', () => {
  beforeEach(() => {
    h.state.snapshot = { workspaceKey: 'w1', state: { assets: { assets: {} } } };
    h.after = undefined;
    h.state.chatImages = {};
    h.imports.length = 0;
    h.reviews.length = 0;
    h.toasts.length = 0;
  });

  it('imports pictures picked with the chooser as images and attaches them (#4189)', async () => {
    h.chosen = ['/Users/me/photo.jpg'];
    const r = await chooseImagesIntoChat('c_home');
    expect(h.reviews).toEqual([{ paths: ['/Users/me/photo.jpg'], kind: 'image' }]);
    expect(h.imports).toEqual([{ paths: ['/Users/me/photo.jpg'], kind: 'image' }]);
    expect(r).toEqual({ ids: ['a_photojpg'], to: 'c_home' });
    expect(h.state.chatImages).toEqual({ c_home: ['a_photojpg'] });
  });

  it('changes nothing when the chooser is cancelled (#4189)', async () => {
    h.chosen = [];
    const r = await chooseImagesIntoChat('c_home');
    expect(h.imports).toEqual([]);
    expect(r).toEqual({ ids: [], to: 'c_home' });
    expect(h.state.chatImages).toEqual({});
    expect(h.toasts).toEqual([]);
  });

  it('imports a dropped PDF as a document and attaches it to the unsent message', async () => {
    const r = await importIntoChat(['/Users/me/Guide.pdf'], 'c_home');
    expect(h.reviews).toEqual([{ paths: ['/Users/me/Guide.pdf'], kind: 'document' }]);
    expect(h.imports).toEqual([{ paths: ['/Users/me/Guide.pdf'], kind: 'document' }]);
    expect(r).toEqual({ ids: ['a_Guidepdf'], to: 'c_home' });
    expect(h.state.chatImages).toEqual({ c_home: ['a_Guidepdf'] });
    expect(h.toasts).toEqual([{ text: 'Attached 1 file to your message. It is in Assets too.', tone: 'info' }]);
  });

  it('imports images and documents dropped together, each as its kind, and attaches them all', async () => {
    const r = await importIntoChat(['/d/Prices.xlsx', '/d/hero.png', '/d/notes.txt', '/d/Brochure.PDF'], 'c_home');
    // Anything that is not a downloadable document goes the image way, which says why it can't be added.
    expect(h.imports).toEqual([
      { paths: ['/d/hero.png', '/d/notes.txt'], kind: 'image' },
      { paths: ['/d/Prices.xlsx', '/d/Brochure.PDF'], kind: 'document' }
    ]);
    expect(r.ids).toEqual(['a_heropng', 'a_notestxt', 'a_Pricesxlsx', 'a_BrochurePDF']);
  });

  it('imports dropped font files through the font importer and attaches them (#2021)', async () => {
    const r = await importIntoChat(['/d/Brand-Bold.woff2', '/d/Brand.TTF'], 'c_home');
    expect(h.reviews).toEqual([{ paths: ['/d/Brand-Bold.woff2', '/d/Brand.TTF'], kind: 'font' }]);
    expect(h.imports).toEqual([{ paths: ['/d/Brand-Bold.woff2', '/d/Brand.TTF'], kind: 'font' }]);
    expect(r.ids).toEqual(['a_BrandBoldwoff2', 'a_BrandTTF']);
    expect(h.state.chatImages).toEqual({ c_home: r.ids });
    expect(h.toasts).toEqual([{ text: 'Attached 2 fonts to your message. They are in Assets too.', tone: 'info' }]);
  });

  it('imports fonts beside images and documents dropped together, each as its kind', async () => {
    const r = await importIntoChat(['/d/hero.png', '/d/Brand.otf', '/d/Guide.pdf'], 'c_home');
    expect(h.imports).toEqual([
      { paths: ['/d/hero.png'], kind: 'image' },
      { paths: ['/d/Guide.pdf'], kind: 'document' },
      { paths: ['/d/Brand.otf'], kind: 'font' }
    ]);
    expect(r.ids).toHaveLength(3);
  });

  it('keeps dropped images to the image import alone, as before', async () => {
    await importIntoChat(['/d/hero.png'], 'c_home');
    expect(h.imports).toEqual([{ paths: ['/d/hero.png'], kind: 'image' }]);
    expect(h.toasts).toEqual([{ text: 'Attached 1 image to your message. It is in Assets too.', tone: 'info' }]);
  });

  it('imports none of the rest of a drop once another project has opened', async () => {
    h.after = () => (h.state.snapshot = { workspaceKey: 'w2', state: { assets: { assets: {} } } });
    const r = await importIntoChat(['/d/hero.png', '/d/Guide.pdf'], 'c_home');
    expect(h.imports).toEqual([{ paths: ['/d/hero.png'], kind: 'image' }]);
    expect(r.ids).toEqual([]);
    expect(h.state.chatImages).toEqual({});
  });

  it('imports a paste as pictures only, whatever its file is called', async () => {
    await importPastedIntoChat([{ type: 'image/png', path: '/d/scan.pdf' } as { type: string }], 'c_home');
    expect(h.imports).toEqual([{ paths: ['/d/scan.pdf'], kind: 'image' }]);
  });
});

describe('an image added as the answer to a waiting question (#1968)', () => {
  const q = { runId: 'run_1', questionId: 'q1' };
  beforeEach(() => {
    h.state.snapshot = { workspaceKey: 'w1', state: { assets: { assets: {} } } };
    h.after = undefined;
    h.state.chatImages = {};
    h.imports.length = 0;
    h.reviews.length = 0;
    h.toasts.length = 0;
    h.released.length = 0;
    h.chosen = [];
    h.arrives = true;
    h.listed = null;
    h.singles.length = 0;
  });

  it('opens the chooser for one file, and adds none when more than one was chosen', async () => {
    h.chosen = ['/d/mateo.jpg'];
    expect(await importAnswerImage(undefined, q, () => true)).toBe('a_mateojpg');
    expect(h.singles).toEqual([true]);
    h.chosen = ['/d/mateo.jpg', '/d/broken.bad'];
    expect(await importAnswerImage(undefined, q, () => true)).toBeNull();
    expect(h.imports).toHaveLength(1);
    expect(h.toasts.at(-1)?.text).toBe('One image answers the question. Add just one.');
  });

  it('finds an image that has not reached this window yet in the project, and none the project lacks', async () => {
    h.arrives = false;
    h.listed = { a_mateojpg: {} };
    expect(await importAnswerImage(['/d/mateo.jpg'], q, () => true)).toBe('a_mateojpg');
    h.listed = {};
    expect(await importAnswerImage(['/d/mateo.jpg'], q, () => true)).toBeNull();
  });

  it('imports one dropped image for the question, and never attaches it to the unsent message', async () => {
    expect(await importAnswerImage(['/d/mateo.jpg'], q, () => true)).toBe('a_mateojpg');
    expect(h.reviews).toEqual([{ paths: ['/d/mateo.jpg'], kind: 'image' }]);
    expect(h.imports).toEqual([{ paths: ['/d/mateo.jpg'], kind: 'image', answering: q }]);
    expect(h.state.chatImages).toEqual({});
    expect(h.toasts).toEqual([]);
  });

  it('adds nothing for more than one image, which cannot all answer', async () => {
    expect(await importAnswerImage(['/d/a.jpg', '/d/b.jpg'], q, () => true)).toBeNull();
    expect(await importPastedAnswerImage([{ type: 'image/png' }, { type: 'image/png' }], q, () => true)).toBeNull();
    expect(h.reviews).toEqual([]);
    expect(h.imports).toEqual([]);
    expect(h.toasts.map((t) => t.text)).toEqual([
      'One image answers the question. Add just one.',
      'One image answers the question. Add just one.'
    ]);
  });

  it('adds nothing once the question no longer waits, and says an image that arrived anyway is in Assets', async () => {
    expect(await importAnswerImage(['/d/mateo.jpg'], q, () => false)).toBeNull();
    expect(h.imports).toEqual([]);
    let waiting = true;
    h.after = () => (waiting = false);
    expect(await importAnswerImage(['/d/late.jpg'], q, () => waiting)).toBeNull();
    expect(h.imports).toHaveLength(1);
    expect(h.toasts.at(-1)?.text).toBe('The image is in Assets, but the AI is no longer waiting for that answer.');
  });

  it('says nothing about a project closed or opened again while the image was added', async () => {
    h.after = () => (h.state.snapshot = { workspaceKey: 'w2', state: { assets: { assets: {} } } });
    expect(await importAnswerImage(['/d/mateo.jpg'], q, () => true)).toBeNull();
    expect(h.toasts).toEqual([]);
  });

  it('imports a pasted screenshot for the question, and removes the file written for it only once imported', async () => {
    const shot = { type: 'image/png', arrayBuffer: async () => new ArrayBuffer(4) };
    h.after = () => expect(h.released).toEqual([]);
    expect(await importPastedAnswerImage([shot], q, () => true)).toBe('a_Pastedimagepng');
    expect(h.imports).toEqual([{ paths: ['/tmp/paste/Pasted image.png'], kind: 'image', answering: q }]);
    await new Promise((r) => setTimeout(r, 0));
    expect(h.released).toEqual(['b1']);
  });
});
