import { expect, it, vi } from 'vitest';
import { PostsImport } from '../../src/main/controller/posts-import';

const planning = vi.hoisted(() => vi.fn());
vi.mock('../../src/main/posts-import/plan', async (original) => {
  planning();
  return original();
});
vi.mock('electron', () => ({ app: { isPackaged: false, getVersion: () => '0.0.0' }, dialog: {} }));

function start() {
  const lifecycle = { workspaceKey: 'one', closing: false };
  const send = vi.fn();
  const session = { state: { collections: {} }, revision: 1 };
  type Args = ConstructorParameters<typeof PostsImport>;
  const posts = new PostsImport({ session, send } as unknown as Args[0], { lifecycle } as unknown as Args[1]);
  const review = () => posts.readForReview('static-site', 'one', { collectionId: null, pages: true }, 'folder', 'read');
  return { posts, lifecycle, send, review };
}

it('loads the planner only for a review and honours cancellation during its first load', async () => {
  const { posts, send, review } = start();
  expect(planning).not.toHaveBeenCalled();
  const pending = review();
  posts.stopPostRead('read');
  expect(await pending).toEqual({ ok: false });
  expect(planning).toHaveBeenCalledTimes(1);
  expect(send).not.toHaveBeenCalled();
});

it('does not start a reader in a different opening after loading the planner', async () => {
  const { lifecycle, send, review } = start();
  const pending = review();
  lifecycle.workspaceKey = 'two';
  expect(await pending).toEqual({ ok: false, message: 'The project was closed before the posts could be read.' });
  expect(send).not.toHaveBeenCalled();
});
