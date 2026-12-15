/**
 * Giscus comments (#5798, shared/comments-giscus.ts): the settings it takes, its whole embed code pasted included, where
 * it loads from as consent, hidden windows and the handover README have it, and its client in the website and not in the
 * editor. How it draws and changes threads in a browser is giscus-comments-browser.test.ts.
 */
import { describe, expect, it } from 'vitest';
import type { EditOperation } from '@shared/ops';
import type { CollectionComments, ProjectState } from '@shared/types';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { commentHostChange } from '@engine/comment-review';
import { RUNTIME_DIR, generateProject } from '@generator/index';
import { commentClientFile, commentConsentHosts, commentServices } from '@generator/comments';
import { checkCollectionComments, commentAdapter, commentOrigins, fillCommentSettings } from '@shared/comments';
import { quietRequest } from '@shared/integrations';
import { projectHandover } from '../../src/main/handover';

const GISCUS = 'https://giscus.app';
const REQUIRED = { repo: 'octo-org/blog.comments', repoId: 'R_kgDOAbc-_1', categoryId: 'DIC_kwDOAbc-_4CXyz' };
const on = (settings: Record<string, string> = {}): CollectionComments => ({
  provider: 'giscus',
  enabled: true,
  clickToLoad: true,
  settings: { ...REQUIRED, ...settings }
});
const adapter = commentAdapter('giscus')!;
const apply = (s: ProjectState, ops: EditOperation[]) => applyOperations(s, ops).state;
const journal = (value: CollectionComments | null): ProjectState =>
  apply(createStarterState('journal', 'Studio', false), [
    { type: 'collection.update', collectionId: 'journal', comments: value } as EditOperation
  ]);

/** The code giscus.app gives, as it lays it out. */
const CODE = `<script src="https://giscus.app/client.js"
        data-repo="octo-org/blog.comments"
        data-repo-id="R_kgDOAbc-_1"
        data-category="Q&A"
        data-category-id="DIC_kwDOAbc-_4CXyz"
        data-mapping="pathname"
        data-strict="1"
        data-reactions-enabled="0"
        data-emit-metadata="0"
        data-input-position="top"
        data-theme="dark_dimmed"
        data-lang="en"
        data-loading="lazy"
        crossorigin="anonymous"
        async>
</script>`;
const FILLED = {
  ...REQUIRED,
  category: 'Q&A',
  mapping: 'pathname',
  strict: '1',
  reactionsEnabled: '0',
  inputPosition: 'top',
  theme: 'dark_dimmed'
};
const pasted = (code: string, before: Record<string, string> = {}) =>
  checkCollectionComments({ ...on(), settings: { ...before, repo: code } });

describe('Giscus’s settings', () => {
  it('need the repository, its ID and the category’s, each in GitHub’s own form', () => {
    expect(checkCollectionComments(on())).toEqual({ ok: true, value: on() });
    for (const [key, label] of [
      ['repo', 'Repository'],
      ['repoId', 'Repository ID'],
      ['categoryId', 'Category ID']
    ])
      expect(checkCollectionComments(on({ [key]: '' }))).toEqual({
        ok: false,
        message: `Giscus needs its ${label}.`,
        field: `settings.${key}`
      });
    for (const repo of [
      'octo',
      'octo/',
      '/blog',
      'octo/blog/x',
      'https://github.com/octo/blog',
      'octo/..',
      '-o/blog',
      'o c/blog',
      '[ENTER REPO HERE]'
    ])
      expect(checkCollectionComments(on({ repo })), repo).toMatchObject({ ok: false, field: 'settings.repo' });
    for (const repoId of ['1234', 'R_', 'DIC_kwDOAbc', 'octo/blog', '[ENTER REPO ID HERE]'])
      expect(checkCollectionComments(on({ repoId })), repoId).toMatchObject({ ok: false, field: 'settings.repoId' });
    for (const categoryId of ['Announcements', 'R_kgDOAbc', 'DIC_'])
      expect(checkCollectionComments(on({ categoryId })), categoryId).toMatchObject({ ok: false, field: 'settings.categoryId' });
  });

  it('take GitHub’s older IDs', () => {
    const older = { repoId: 'MDEwOlJlcG9zaXRvcnkyOTg=', categoryId: 'MDE4OkRpc2N1c3Npb25DYXRlZ29yeTEyMzQ1Njc4' };
    expect(checkCollectionComments(on(older))).toEqual({ ok: true, value: on(older) });
  });

  it('take Giscus’s own choices and no other', () => {
    const choices: Record<string, string[]> = {
      mapping: ['specific', 'pathname', 'url', 'title', 'og:title'],
      strict: ['0', '1'],
      reactionsEnabled: ['1', '0'],
      inputPosition: ['bottom', 'top']
    };
    for (const [key, values] of Object.entries(choices)) {
      expect(adapter.fields.find((f) => f.key === key)?.options?.map((o) => o.value)).toEqual(values);
      expect(checkCollectionComments(on({ [key]: 'number' }))).toMatchObject({ ok: false, field: `settings.${key}` });
    }
    expect(adapter.fields.find((f) => f.key === 'theme')?.options?.[0].value).toBe('preferred_color_scheme');
    // A stylesheet of the author's own would load from an address the visitor was never told of.
    expect(checkCollectionComments(on({ theme: 'https://example.com/theme.css' }))).toMatchObject({ ok: false, field: 'settings.theme' });
  });

  it('warn of every way to find a thread that a rename or a new title breaks, and not of the entry’s own ID', () => {
    const options = adapter.fields.find((f) => f.key === 'mapping')!.options!;
    expect(options.filter((o) => !o.warning).map((o) => o.value)).toEqual(['specific']);
    for (const value of ['pathname', 'url']) expect(options.find((o) => o.value === value)?.warning).toMatch(/slug/);
    for (const value of ['title', 'og:title']) expect(options.find((o) => o.value === value)?.warning).toMatch(/title/);
  });

  it('are all read out of pasted embed code', () => {
    const value = { ...on(), settings: FILLED };
    expect(pasted(CODE)).toEqual({ ok: true, value });
    // As a one-line box keeps it, escaped, in single quotes or none, and with a commented-out copy beside it.
    expect(pasted(CODE.replace(/\n/g, ''))).toEqual({ ok: true, value });
    expect(pasted(CODE.replace('Q&A', 'Q&amp;A'))).toEqual({ ok: true, value });
    expect(pasted(CODE.replace(/"/g, "'"))).toEqual({ ok: true, value });
    expect(pasted(CODE.replace('"dark_dimmed"', 'dark_dimmed'))).toEqual({ ok: true, value });
    expect(pasted(`<!-- ${CODE.replace('octo-org', 'other')} -->${CODE}<script src="/a.js"></script>`)).toEqual({ ok: true, value });
    // Into any of its text boxes.
    expect(fillCommentSettings(adapter, { repo: 'a/b', categoryId: CODE })).toEqual(FILLED);
  });

  it('take the place of all there were before, with what the code leaves out as Giscus has it', () => {
    const code = `<script src="https://giscus.app/client.js" data-repo="octo-org/blog.comments" data-repo-id="R_kgDOAbc-_1" data-category-id="DIC_kwDOAbc-_4CXyz" async></script>`;
    expect(pasted(code, { category: 'Old', theme: 'cobalt', mapping: 'title' })).toEqual({
      ok: true,
      value: { ...on(), settings: { ...REQUIRED, mapping: 'pathname' } }
    });
    // A term of the code's own would give every entry one thread: each entry's ID takes its place.
    expect(pasted(code.replace(' async', ' data-mapping="specific" data-term="Welcome"'))).toEqual({
      ok: true,
      value: { ...on(), settings: { ...REQUIRED, mapping: 'specific' } }
    });
  });

  it('say which setting of pasted code can’t be used, and leave text that isn’t the code alone', () => {
    expect(pasted(CODE.replace('"pathname"', '"number"'))).toMatchObject({ ok: false, field: 'settings.mapping' });
    expect(pasted(CODE.replace('dark_dimmed', 'https://example.com/a.css'))).toMatchObject({ ok: false, field: 'settings.theme' });
    expect(pasted(CODE.replace('octo-org/blog.comments', '[ENTER REPO HERE]'))).toMatchObject({ ok: false, field: 'settings.repo' });
    for (const text of [
      'octo/blog',
      CODE + CODE,
      CODE.replace('giscus.app', 'giscus.app.example.com'),
      CODE.replace('client.js', 'other.js'),
      `<!-- ${CODE} -->`,
      CODE.replace('<script', '<script-preview'),
      '<script src="https://giscus.app/client.js" async></script>',
      '<script src="https://giscus.app/client.js" data-repo="a/b'
    ]) {
      expect(adapter.fill!(text), text).toBeNull();
      expect(fillCommentSettings(adapter, { repo: text })).toEqual({ repo: text });
    }
  });

  it('are kept as read when the assistant gives the code as the repository', () => {
    const s = journal({ ...on(), settings: { repo: CODE } });
    expect(s.collections.journal.settings.comments?.settings).toEqual(FILLED);
  });

  it('come with a link to get the code', () => {
    expect(adapter.setup?.url).toBe(GISCUS);
  });
});

describe('where Giscus loads from', () => {
  it('is its own origin, counted for consent, left out of hidden windows, and no address for the author to allow', () => {
    expect(commentOrigins(on())).toEqual([GISCUS]);
    expect(commentServices(journal(on()))).toEqual([{ provider: 'giscus', name: 'Giscus', origins: [GISCUS] }]);
    expect(commentConsentHosts(journal(on()))).toEqual([`giscus ${GISCUS}`]);
    expect(quietRequest(`${GISCUS}/client.js`, 'script')).toBe(true);
    expect(quietRequest(`${GISCUS}/en/widget?repo=a`, 'subFrame')).toBe(true);
    expect(commentHostChange(journal(null), journal(on()))).toBeNull();
  });

  it('is said in the handover README', () => {
    const readme = (s: ProjectState) =>
      projectHandover(
        s,
        s.site.pageOrder.map((id) => ({ tree: s.pages[id], label: s.pages[id].title }))
      );
    expect(readme(journal(on()))).toContain('- Journal: Giscus\n');
    expect(readme(journal({ ...on(), enabled: false }))).not.toContain('Giscus');
  });
});

describe('Giscus in the generated project', () => {
  const file = `${RUNTIME_DIR}/${commentClientFile('giscus')}`;
  const regions = (s: ProjectState) =>
    [...generateProject(s).values()].filter((v): v is string => typeof v === 'string' && v.includes('<So_CommentRegion'));

  it('is its client in the website, and nothing of it in the editor', () => {
    const s = journal(on());
    expect(generateProject(s).get(file)).toContain(adapter.client);
    expect(regions(s).length).toBeGreaterThan(0);
    for (const page of regions(s)) expect(page).toMatch(/load=\{\(\) => import\("[^"]*\/comment-giscus\.js"\)\}/);
    const editor = generateProject(s, { instrument: true });
    expect(editor.has(file)).toBe(false);
    expect([...editor.values()].filter((v) => typeof v === 'string' && /giscus\.app/.test(v))).toEqual([]);
  });

  it('keeps an entry’s thread as its address changes', () => {
    const s = journal(on());
    const entryId = Object.keys(s.collections.journal.entries)[0];
    const renamed = apply(s, [{ type: 'entry.update', collectionId: 'journal', entryId, slug: 'a-new-address' } as EditOperation]);
    const ids = (state: ProjectState) =>
      regions(state)
        .map((page) => /entryId=\{("[^"]+")\}/.exec(page)![1])
        .sort();
    expect(ids(renamed)).toEqual(ids(s));
    expect(ids(renamed)).toContain(JSON.stringify(entryId));
  });
});
