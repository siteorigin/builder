/**
 * Files dropped on the AI Chat composer (#1924): a downloadable document is imported into Assets as a document and
 * attached to the unsent message beside dropped images, instead of being refused as "not an image".
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  state: { snapshot: { workspaceKey: 'w1', state: { assets: { assets: {} } } }, chatImages: {} as Record<string, string[]> } as Record<string, unknown>,
  imports: [] as Array<{ paths: string[]; kind: string | undefined }>,
  reviews: [] as Array<{ paths: string[]; kind: string | undefined }>,
  toasts: [] as Array<{ text: string; tone: string }>,
  /** Run once an import has been made: another project opening meanwhile, say. */
  after: undefined as (() => void) | undefined
}));

vi.mock('../../src/renderer/src/store', () => ({
  api: {
    project: {
      importAssets: async (paths: string[], kind: string | undefined) => {
        h.imports.push({ paths, kind });
        h.after?.();
        return { ok: true, assetIds: paths.map((p) => `a_${p.split('/').pop()!.replace(/\W/g, '')}`) };
      },
      snapshot: async () => null
    },
    pathForFile: (f: { path?: string }) => f.path ?? ''
  },
  getState: () => h.state,
  setState: (patch: Record<string, unknown>) => Object.assign(h.state, patch),
  toast: (text: string, tone: string) => h.toasts.push({ text, tone })
}));
vi.mock('../../src/renderer/src/lib/import-review', () => ({
  reviewImport: async (paths: string[], kind: string | undefined) => {
    h.reviews.push({ paths, kind });
    return { paths, chosen: paths.length, choices: { opening: 'w1', files: [] }, reviewed: false };
  },
  assetArrived: async () => true
}));

// Imported by a path held in a variable: the Node type-check project does not take in the renderer's store.
const CHAT_DROP_PATH = '../../src/renderer/src/lib/chat-drop';
type Attached = Promise<{ ids: string[]; to: string | null }>;
const { importIntoChat, importPastedIntoChat } = (await import(/* @vite-ignore */ CHAT_DROP_PATH)) as { importIntoChat(paths: string[], conversationId: string): Attached; importPastedIntoChat(files: Array<{ type: string }>, conversationId: string): Attached };

describe('documents dropped on the composer (#1924)', () => {
  beforeEach(() => {
    h.state.snapshot = { workspaceKey: 'w1', state: { assets: { assets: {} } } };
    h.after = undefined;
    h.state.chatImages = {};
    h.imports.length = 0;
    h.reviews.length = 0;
    h.toasts.length = 0;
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
