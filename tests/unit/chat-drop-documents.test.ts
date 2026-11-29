/**
 * Files dropped on the AI Chat composer (#1924): a downloadable document is imported into Assets as a document and
 * attached to the unsent message beside dropped images, instead of being refused as "not an image".
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  state: { snapshot: { workspaceKey: 'w1', state: { assets: { assets: {} } } }, chatImages: {} as Record<string, string[]> } as Record<string, unknown>,
  imports: [] as Array<{ paths: string[]; kind: string | undefined }>,
  reviews: [] as Array<{ paths: string[]; kind: string | undefined }>,
  toasts: [] as Array<{ text: string; tone: string }>
}));

vi.mock('../../src/renderer/src/store', () => ({
  api: {
    project: {
      importAssets: async (paths: string[], kind: string | undefined) => {
        h.imports.push({ paths, kind });
        return { ok: true, assetIds: paths.map((p) => `a_${p.split('/').pop()!.replace(/\W/g, '')}`) };
      },
      snapshot: async () => null
    },
    pathForFile: () => ''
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

const { importIntoChat } = await import('../../src/renderer/src/lib/chat-drop');

describe('documents dropped on the composer (#1924)', () => {
  beforeEach(() => {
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

  it('keeps dropped images to the image import alone, as before', async () => {
    await importIntoChat(['/d/hero.png'], 'c_home');
    expect(h.imports).toEqual([{ paths: ['/d/hero.png'], kind: 'image' }]);
    expect(h.toasts).toEqual([{ text: 'Attached 1 image to your message. It is in Assets too.', tone: 'info' }]);
  });
});
