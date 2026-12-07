import { afterEach, describe, expect, it, vi } from 'vitest';
import type { FormerPublishing } from '@shared/hosting';

// The question a project moved, renamed or copied outside the app asks when it opens (#2654), through the editor's
// own store behind a stand-in for the preload bridge: a move expects a yes, a copy a new target, and only a yes keeps
// the targets the author was shown.
const adopted: unknown[] = [];
let former: FormerPublishing | null = null;
let adoptAnswer: unknown = { ok: true, host: true, git: true };
const bridge = {
  project: {
    publishingFormer: async () => ({ ok: true, former }),
    publishingAdopt: async (r: unknown) => (adopted.push(r), adoptAnswer)
  },
  platform: 'darwin'
};
vi.stubGlobal('window', { builder: bridge });
vi.stubGlobal('document', { activeElement: null, getElementById: () => null });
vi.stubGlobal('HTMLElement', class {});

interface Question {
  title: string;
  body: string;
  confirmLabel: string;
  cancelLabel?: string;
  confirmFirst?: boolean;
  tone?: string;
  resolve: (ok: boolean | null) => void;
}
const load = (path: string) => import(/* @vite-ignore */ path);
const store = (await load('../../src/renderer/src/store')) as {
  getState: () => { snapshot: { workspaceKey: string } | null; modal: unknown; toasts: Array<{ text: string; kind: string }> };
  setState: (p: Record<string, unknown>) => void;
  getConfirm: () => Question | null;
};
const recovery = (await load('../../src/renderer/src/lib/publishing-recovery')) as {
  offerFormerPublishing: (opening: string) => Promise<void>;
  formerPublishingQuestion: (f: FormerPublishing) => Omit<Question, 'resolve'>;
};

const OPENING = 'local:/Users/me/Sites/bookshop';
const moved: FormerPublishing = {
  copy: false,
  host: { bindingId: 'hb_0123456789abcdef01234567', provider: 'netlify', siteName: 'bookshop' },
  git: { bindingId: 'rb_0123456789abcdef01234567', url: 'https://git.example/site.git', branch: 'siteorigin-publish' }
};

/** Open the project, offer its former targets, and wait for the question. */
async function offered(f: FormerPublishing) {
  former = f;
  store.setState({ snapshot: { workspaceKey: OPENING }, modal: null, toasts: [] });
  const done = recovery.offerFormerPublishing(OPENING);
  await vi.waitFor(() => expect(store.getConfirm()).not.toBeNull());
  return { q: store.getConfirm()!, done };
}

afterEach(() => {
  adopted.splice(0);
  adoptAnswer = { ok: true, host: true, git: true };
  store.getConfirm()?.resolve(null);
});

describe('the publishing targets of a project that moved (#2654)', () => {
  it('names the site and host, expects a yes for a move, and keeps the targets shown once confirmed', async () => {
    const { q, done } = await offered(moved);
    expect(q.body).toBe(
      'This project published to bookshop on Netlify, and to the branch “siteorigin-publish” of git.example/site.git. It was in another folder then. Keep publishing there?'
    );
    expect(q).toMatchObject({ confirmLabel: 'Keep publishing there', cancelLabel: 'Choose a new target', confirmFirst: true });
    q.resolve(true);
    await done;
    expect(adopted).toEqual([{ opening: OPENING, copy: false, host: moved.host!.bindingId, git: moved.git!.bindingId }]);
    expect(store.getState().toasts.at(-1)).toMatchObject({ kind: 'success' });
  });

  it('says a copy is one, and expects a new target for it', () => {
    const q = recovery.formerPublishingQuestion({
      copy: true,
      host: moved.host,
      git: { bindingId: 'rb_0123456789abcdef01234567', url: 'https://git.example/site.git', branch: 'gh-pages' }
    });
    expect(q.title).toBe('This project is a copy');
    expect(q.body).toContain(
      'a copy of a project that published to bookshop on Netlify, and to the branch “gh-pages” of git.example/site.git'
    );
    expect(q).toMatchObject({ confirmLabel: 'Use the same targets', cancelLabel: 'Choose a new target', tone: 'caution' });
    expect(q.confirmFirst).toBeFalsy();
  });

  it('keeps nothing when declined: Choose a new target opens Publish to web, and dismissing changes nothing', async () => {
    const declined = await offered({ ...moved, copy: true });
    declined.q.resolve(false);
    await declined.done;
    expect(store.getState().modal).toEqual({ kind: 'export', tab: 'publish' });
    const dismissed = await offered(moved);
    dismissed.q.resolve(null);
    await dismissed.done;
    expect(store.getState().modal).toBeNull();
    expect(adopted).toEqual([]);
  });

  it('asks nothing while another dialog opened as the targets were read, and never puts Publish in place of one', async () => {
    former = moved;
    store.setState({ snapshot: { workspaceKey: OPENING }, modal: { kind: 'handover', opening: OPENING }, toasts: [] });
    expect(await recovery.offerFormerPublishing(OPENING)).toBe('busy');
    expect(store.getConfirm()).toBeNull();
    const { q, done } = await offered({ ...moved, copy: true });
    store.setState({ modal: { kind: 'settings' } });
    q.resolve(false);
    await done;
    expect(store.getState().modal).toEqual({ kind: 'settings' });
  });

  it('acts on no answer given once another project opened', async () => {
    const { q, done } = await offered(moved);
    store.setState({ snapshot: { workspaceKey: 'local:/elsewhere' } });
    q.resolve(true);
    await done;
    expect(adopted).toEqual([]);
  });

  it('asks once more about what there is now when what was shown changed, and says why when it fails', async () => {
    const { q, done } = await offered(moved);
    adoptAnswer = { ok: false, code: 'not-bound', message: 'changed' };
    former = { ...moved, copy: true };
    q.resolve(true);
    await vi.waitFor(() => expect(store.getConfirm()?.title).toBe('This project is a copy'));
    store.getConfirm()!.resolve(true);
    await done;
    expect(adopted).toEqual([
      { opening: OPENING, copy: false, host: moved.host!.bindingId, git: moved.git!.bindingId },
      { opening: OPENING, copy: true, host: moved.host!.bindingId, git: moved.git!.bindingId }
    ]);
    expect(store.getState().toasts.at(-1)).toEqual(expect.objectContaining({ kind: 'error', text: 'changed' }));
  });
});
