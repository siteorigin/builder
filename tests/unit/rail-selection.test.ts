/** The rail's one selected item (#2963): the workspace in the centre, whether or not its list shows, else the open list. */
import { describe, expect, it } from 'vitest';
import type { PostRef } from '../../src/renderer/src/lib/posts';

const WORKSPACE = '../../src/renderer/src/lib/workspace';
const post = { id: 'p' } as unknown as PostRef;
type S = {
  workspace: string | null;
  postView: 'write' | 'preview';
  mode: 'edit' | 'preview';
  post: PostRef | null;
  leftTab: string | null;
};
const base: S = { workspace: null, postView: 'write', mode: 'edit', post: null, leftTab: 'pages' };

describe('railSelection', () => {
  it.each([
    ['site settings, list shown', { workspace: 'site', leftTab: 'site' }, 'site'],
    ['site settings, list hidden', { workspace: 'site', leftTab: null }, 'site'],
    ['site settings over another list', { workspace: 'site', leftTab: 'layers' }, 'site'],
    ['the SEO view, list hidden', { workspace: 'seo', leftTab: null }, 'seo'],
    ['the post writer', { post, postView: 'write', leftTab: 'posts' }, 'posts'],
    ['a post’s preview beside another list', { post, postView: 'preview', mode: 'preview', leftTab: 'layers' }, 'posts'],
    ['a page tool', { leftTab: 'layers' }, 'layers'],
    ['nothing open', { leftTab: null }, null]
  ] as const)('%s', async (_name, patch, want) => {
    const { railSelection } = await import(/* @vite-ignore */ WORKSPACE);
    expect(railSelection({ ...base, ...patch })).toBe(want);
  });
});
