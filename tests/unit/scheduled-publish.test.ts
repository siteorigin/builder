/**
 * Publishing scheduled entries from the Git repository (#5510): a publication whose connection opts in carries the
 * approved scheduled entries' documents (never a draft's), holds their pictures out of static/, and carries the sync
 * script, its theme and a GitHub Actions workflow. The script's `--due` run, with nothing of SiteOrigin Builder
 * installed, writes nothing until an entry's time comes, then puts it on every surface at once: its page, the blog's
 * list, the sitemap, the feed, llms.txt and the search index.
 */
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { load } from 'js-yaml';
import type { AssetRecord, ProjectState } from '@shared/types';
import { partOf } from './controller-parts';

const env = vi.hoisted(() => ({ userData: '' }));
vi.mock('electron', () => ({
  app: { isPackaged: false, getPath: () => env.userData, getVersion: () => '0.0.0', getAppPath: () => process.cwd() },
  BrowserWindow: class {},
  shell: { showItemInFolder: () => undefined },
  nativeImage: { createFromPath: () => ({ isEmpty: () => true }) },
  dialog: { showOpenDialog: async () => ({ canceled: true, filePaths: [] }), showSaveDialog: async () => ({ canceled: true }) },
  utilityProcess: { fork: () => undefined }
}));

const { Controller } = await import('../../src/main/controller');
const { ProjectSession } = await import('../../src/main/project/session');
const { createStarterState } = await import('@catalogue/starters');
const { applyOperations } = await import('@pipeline/apply');
const { createGitClient } = await import('../../src/main/git/client');
const { createGitService } = await import('../../src/main/git/service');
const { PUBLISH_EMAIL } = await import('../../src/main/git/protocol');
const { PUBLISH_BRANCH } = await import('../../src/main/publication');
const { setScheduledCli } = await import('../../src/main/controller/export');
const { readRemoteState, writeRemoteState } = await import('../../src/main/remote/binding');
const { cli: runScript, publishDue, readSyncFile, registerSyncPacks } = await import('../../src/main/sources/standalone');
const cli = runScript;
const { buildSyncCli } = await import('../../scripts/sync-cli');
const { listThemes, registerPacks } = await import('@catalogue/index');
const { DUE_COMMITTER, DUE_FLAG, SCHEDULED_KEY, SCHEDULED_WORKFLOW, isGitHubRepository, scheduledWorkflow } =
  await import('@shared/scheduled-publish');
const { scheduledSiteAt } = await import('@engine/publication-state');
const { libraryFilesUsed } = await import('@generator/library-use');
const { todayDate } = await import('@shared/dates');
type GitRepository = import('../../src/main/git/protocol').GitRepository;
type GitWorkerHandle = import('../../src/main/git/client').GitWorkerHandle;

/** What only the draft says, and its picture. */
const DRAFT_PHRASE = 'Embargoed glaze recipe 9KQ4';
const DRAFT_SVG = '<svg xmlns="http://www.w3.org/2000/svg"><rect id="draft-glaze-only"/></svg>';
/** The scheduled post, and the picture only it shows. */
const TITLE = 'Kiln opening night';
const SLUG = 'kiln-opening-night';
const KILN_SVG = '<svg xmlns="http://www.w3.org/2000/svg"><rect id="kiln-firing"/></svg>';
const KILN_FILE = 'static/assets/kiln-33333333.svg';
const DRAFT_FILE = 'static/assets/glaze-44444444.svg';
const PAGE = `src/routes/blog/${SLUG}/+page.svelte`;
const WHEEL_SVG = '<svg xmlns="http://www.w3.org/2000/svg"><circle id="wheel-turning"/></svg>';
const WHEEL_FILE = 'static/assets/wheel-55555555.svg';
const WEEK = 7 * 86_400_000;
const SEARCH = 'src/lib/siteorigin/runtime/search-index.js';
const BINDING = 'rb_0123456789abcdef01234567';

const dirs: string[] = [];
const controllers: Array<InstanceType<typeof Controller>> = [];
const clients: Array<ReturnType<typeof createGitClient>> = [];
const temp = (name: string) => {
  const d = realpathSync(mkdtempSync(join(tmpdir(), `so-scheduled-${name}-`)));
  dirs.push(d);
  return d;
};
let bundle = '';
beforeAll(async () => {
  bundle = await buildSyncCli();
  setScheduledCli(async () => bundle);
}, 120_000);
afterAll(() => {
  setScheduledCli(null);
  registerPacks(listThemes());
});
beforeEach(() => {
  env.userData = temp('userdata');
});
afterEach(async () => {
  for (const c of controllers.splice(0)) await c.close();
  for (const g of clients.splice(0)) g.stop();
  dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true }));
});

/** The Git worker's service in this process, behind the real client. */
function inProcessGit() {
  const client = createGitClient(() => {
    const on: Record<string, Array<(x?: unknown) => void>> = {};
    const emit = (e: string, x?: unknown) => (on[e] ?? []).forEach((l) => l(x));
    const service = createGitService((reply) => setImmediate(() => emit('message', structuredClone(reply))));
    let alive = true;
    return {
      postMessage: (m) => {
        if (!alive) throw new Error('gone');
        void service.handle(structuredClone(m));
      },
      on: (e: string, l: (x?: unknown) => void) => ((on[e] ??= []).push(l), undefined),
      kill: () => {
        if (!alive) return false;
        alive = false;
        setImmediate(() => emit('exit', 0));
        return true;
      }
    } as GitWorkerHandle;
  });
  clients.push(client);
  return client;
}

const image = (id: string, name: string, file: string, svg: string): AssetRecord => ({
  id,
  name,
  file,
  mime: 'image/svg+xml',
  bytes: svg.length,
  hash: id,
  kind: 'image',
  createdAt: '2026-01-01T00:00:00.000Z'
});

/**
 * A business site with a blog: a published post, a post scheduled for `at` showing a picture only it shows, and a draft
 * with a phrase and picture of its own; connected to a Git repository, publishing scheduled entries from it when `on`.
 * With `later`, another post scheduled a week after `at`, with a picture of its own whose ID the published post's
 * excerpt happens to spell. `edit` changes the state before it is saved.
 */
async function project(at: number, on = true, later = false, edit?: (state: ProjectState) => ProjectState) {
  const dir = temp('project');
  let state = createStarterState('business', 'Pottery', false);
  state.site.baseUrl = 'https://pottery.example';
  state.assets.assets.kiln = image('kiln', 'Kiln', KILN_FILE, KILN_SVG);
  state.assets.assets.glaze = image('glaze', 'Glaze', DRAFT_FILE, DRAFT_SVG);
  if (later) state.assets.assets.wheel = image('wheel', 'Wheel', WHEEL_FILE, WHEEL_SVG);
  state = applyOperations(state, [
    // The site's search, which indexes every published post.
    { type: 'node.insert', owner: { kind: 'page', id: state.site.homePageId }, componentId: 'site.search' },
    { type: 'collection.create', collectionId: 'posts' },
    {
      type: 'entry.create',
      collectionId: 'posts',
      entryId: 'en_open',
      title: 'Open day',
      draft: false,
      publishedAt: '2026-01-05',
      ...(later ? { excerpt: 'wheel' } : {})
    },
    ...(later
      ? [
          {
            type: 'entry.create' as const,
            collectionId: 'posts',
            entryId: 'en_wheel',
            title: 'The new wheel',
            draft: false,
            publishedAt: new Date(at + WEEK).toISOString().slice(0, 10),
            publishAt: new Date(at + WEEK).toISOString(),
            featuredImage: 'wheel'
          }
        ]
      : []),
    {
      type: 'entry.create',
      collectionId: 'posts',
      entryId: 'en_kiln',
      title: TITLE,
      draft: false,
      publishedAt: new Date(at).toISOString().slice(0, 10),
      publishAt: new Date(at).toISOString(),
      // A later post's picture's ID, spelled: no reason to put the picture on the website.
      excerpt: later ? 'wheel' : 'The new kiln’s first firing.',
      featuredImage: 'kiln'
    },
    {
      type: 'entry.create',
      collectionId: 'posts',
      entryId: 'en_glaze',
      title: DRAFT_PHRASE,
      draft: true,
      // A draft with a time already passed is still a draft.
      publishAt: new Date(at - 86_400_000 * 60).toISOString(),
      featuredImage: 'glaze'
    }
  ]).state;
  if (edit) state = edit(state);
  cpSync(join(process.cwd(), 'templates/sveltekit-brochure/files'), dir, { recursive: true });
  await (await ProjectSession.create(dir, state)).close();
  mkdirSync(join(dir, 'static/assets'), { recursive: true });
  writeFileSync(join(dir, KILN_FILE), KILN_SVG);
  writeFileSync(join(dir, DRAFT_FILE), DRAFT_SVG);
  if (later) writeFileSync(join(dir, WHEEL_FILE), WHEEL_SVG);
  await writeRemoteState(dir, {
    binding: {
      id: BINDING,
      provider: 'https-git',
      url: 'https://github.com/example/pottery.git',
      branch: 'main',
      site: null,
      ...(on ? { scheduledRebuild: true as const } : {})
    },
    content: null,
    acknowledged: null,
    receipt: null
  });
  return dir;
}

async function open(dir: string) {
  const c = new Controller(() => null);
  c.send = () => undefined;
  partOf(c, 'lifecycle').startRuntime = async () => undefined;
  controllers.push(c);
  const git = inProcessGit();
  c.repository = (root) => git.repository(root);
  expect((await c.trustAndOpen(dir)).ok).toBe(true);
  await vi.waitFor(() => expect(c.snapshot()).not.toBeNull());
  return { c, repo: git.repository(dir) };
}

/** The files of the publication branch's tip, written into a new folder, as a checkout of it would be. */
async function checkout(repo: GitRepository): Promise<string> {
  const dir = temp('checkout');
  const walk = async (tree: string, base: string) => {
    for (const e of await repo.readTree(tree)) {
      const p = join(base, e.path);
      if (e.type === 'tree') {
        mkdirSync(p, { recursive: true });
        await walk(e.oid, p);
      } else writeFileSync(p, await repo.readBlob(e.oid));
    }
  };
  await walk((await repo.readCommit((await repo.listCommits(PUBLISH_BRANCH, 1))[0].oid)).tree, dir);
  return dir;
}

/** Every file below `dir`, by its path, with its bytes' hash. */
function tree(dir: string, base = ''): Map<string, string> {
  const out = new Map<string, string>();
  for (const name of readdirSync(join(dir, base))) {
    const rel = base ? `${base}/${name}` : name;
    if (statSync(join(dir, rel)).isDirectory()) for (const [k, v] of tree(dir, rel)) out.set(k, v);
    else
      out.set(
        rel,
        createHash('sha256')
          .update(readFileSync(join(dir, rel)))
          .digest('hex')
      );
  }
  return out;
}

/** Every text file below `dir` that says `phrase`. */
const saying = (dir: string, phrase: string) =>
  [...tree(dir).keys()].filter((rel) => !rel.endsWith('.mjs') && readFileSync(join(dir, rel), 'utf8').includes(phrase));

const manifestOf = (dir: string) => JSON.parse(readFileSync(join(dir, 'siteorigin/generated-manifest.json'), 'utf8'));

describe('the scheduled publishing workflow', () => {
  it('runs every hour and by hand, on the publication’s branch, and pushes as a publication of the app’s', () => {
    const wf = (load as (t: string) => any)(scheduledWorkflow('siteorigin-publish'));
    expect(wf.on.schedule).toEqual([{ cron: '7 * * * *' }]);
    expect(Object.hasOwn(wf.on, 'workflow_dispatch')).toBe(true);
    // Never on a push: only what the scheduled run makes goes out.
    expect(Object.keys(wf.on).sort()).toEqual(['schedule', 'workflow_dispatch']);
    expect(wf.permissions).toEqual({ contents: 'write' });
    expect(wf.concurrency).toEqual({ group: 'siteorigin-scheduled-publish', 'cancel-in-progress': false });
    const job = wf.jobs.publish;
    expect(job.env.PUBLISH_BRANCH).toBe('siteorigin-publish');
    const [checkout, node, make, push] = job.steps;
    expect(node).toMatchObject({ uses: 'actions/setup-node@v5', with: { 'node-version': 22 } });
    // The branch by its full name, never a tag of the same name.
    expect(checkout.with).toEqual({ ref: 'refs/heads/siteorigin-publish', 'fetch-depth': 1 });
    // Every file the run wrote, whatever the branch's ignore rules say.
    expect(push.run).toContain("git add -A --force -- . ':!.siteorigin'");
    expect(make.run).toContain('node scripts/sync-sources.mjs --due');
    // A branch without the workflow or the script any more (turned off, nothing scheduled) does nothing.
    expect(make.run).toMatch(
      /if \[ ! -f scripts\/sync-sources\.mjs \] \|\| \[ ! -f \.github\/workflows\/siteorigin-scheduled-publish\.yml \]; then[\s\S]*exit 0/
    );
    // Nothing changed is nothing pushed; one commit after the tip it read, never forced, by the app's marker.
    expect(push.run).toMatch(/if \[ -z "\$\(git status --porcelain\)" \]; then\n\s*echo "Nothing was pushed\."\n\s*else\n/);
    expect(push.run).toContain('git push origin "HEAD:refs/heads/$PUBLISH_BRANCH"');
    expect(
      push.run
        .split('\n')
        .filter((l: string) => l.includes('git push'))
        .map((l: string) => l.trim())
    ).toEqual(['git push origin "HEAD:refs/heads/$PUBLISH_BRANCH"']);
    expect(push.run).toContain(`GIT_COMMITTER_EMAIL="${PUBLISH_EMAIL}"`);
    expect(DUE_COMMITTER.email).toBe(PUBLISH_EMAIL);
    // A deploy hook, when the repository has one as a secret, is called after a push, and on every run by hand.
    expect(push.env).toEqual({ DEPLOY_HOOK: '${{ secrets.SITEORIGIN_DEPLOY_HOOK }}' });
    expect(push.run).toMatch(/git push origin[^\n]*\n\s*pushed=1\n\s*fi\n/);
    expect(push.run).toContain('if [ -n "$DEPLOY_HOOK" ] && { [ -n "$pushed" ] || [ "$GITHUB_EVENT_NAME" = "workflow_dispatch" ]; }; then');
    expect(push.run).toContain('curl -fsS --retry 5 --retry-all-errors --retry-delay 10 -X POST "$DEPLOY_HOOK" > /dev/null\n');
    // A failure anywhere fails the run, where the author sees it.
    expect(push.run).not.toContain('|| true');
    expect(Object.keys(push).sort()).toEqual(['env', 'name', 'run']);
    expect(Object.keys(make).sort()).toEqual(['name', 'run']);
  });

  it('names a branch GitHub would read as an expression literally', () => {
    const odd = 'Release/${{github.token}}/${{secrets.x}}/${{vars.NAME}}';
    const text = scheduledWorkflow(odd);
    const wf = (load as (t: string) => any)(text);
    // GitHub reads `${{ '${{' }}` as the characters `${{`, so the value is the branch's name as it is.
    const escaped = "Release/${{ '${{' }}github.token}}/${{ '${{' }}secrets.x}}/${{ '${{' }}vars.NAME}}";
    expect(wf.jobs.publish.env.PUBLISH_BRANCH).toBe(escaped);
    expect(wf.jobs.publish.steps[0].with.ref).toBe(`refs/heads/${escaped}`);
    // Only its comments, which GitHub never reads as expressions, name it as it is; the one expression is the deploy hook's.
    expect(text.split('\n').filter((l) => !l.startsWith('#') && l.includes('${{') && !l.includes("${{ '${{' }}"))).toEqual([
      '          DEPLOY_HOOK: ${{ secrets.SITEORIGIN_DEPLOY_HOOK }}'
    ]);
  });
});

describe('where scheduled posts can be published from', () => {
  it('is a GitHub repository only, whose workflows the publication carries', () => {
    expect(isGitHubRepository('https://github.com/example/pottery.git')).toBe(true);
    expect(isGitHubRepository('https://GitHub.com/example/pottery')).toBe(true);
    expect(isGitHubRepository('https://gitlab.com/example/pottery.git')).toBe(false);
    expect(isGitHubRepository('https://bitbucket.org/example/pottery.git')).toBe(false);
    expect(isGitHubRepository('https://gist.github.com/example/abc.git')).toBe(false);
    expect(isGitHubRepository('https://github.com.example.net/pottery.git')).toBe(false);
    expect(isGitHubRepository('not a url')).toBe(false);
  });
});

describe('which library files a website uses', () => {
  it('reads them from what the generator made, as the app judges them', () => {
    const site = createStarterState('business', 'Pottery', false);
    site.assets.assets.kiln = {
      ...image('kiln', 'Kiln', KILN_FILE, KILN_SVG),
      variants: [{ width: 640, file: 'static/assets/kiln-33333333-640.svg' }]
    };
    site.assets.assets.wheel = image('wheel', 'Wheel', WHEEL_FILE, WHEEL_SVG);
    site.assets.assets.glaze = image('glaze', 'Glaze', DRAFT_FILE, DRAFT_SVG);
    const used = (files: Record<string, string>) => [...libraryFilesUsed(site, new Map(Object.entries(files))).named].sort();
    // A page's address, its copy in a srcset, and nothing a page merely mentions.
    expect(
      used({ 'src/routes/+page.svelte': '<img src="/assets/kiln-33333333.svg" srcset="/assets/kiln-33333333-640.svg 640w"> glaze' })
    ).toEqual(['static/assets/kiln-33333333-640.svg', KILN_FILE]);
    // Never what the search index or the icon module's list of every SVG names.
    expect(
      used({
        'src/lib/siteorigin/runtime/search-index.js': 'export default [{"text":"/assets/kiln-33333333.svg"}]',
        'src/lib/siteorigin/runtime/icons.js': 'export const x = 1;\nexport const ASSET_ICONS = {"wheel":"/assets/wheel-55555555.svg"};'
      })
    ).toEqual([]);
    // An address inside another, as a site at an address ending in /assets writes it.
    expect(used({ 'src/routes/+layout.svelte': '<meta content="https://pottery.example/assets/assets/kiln-33333333.svg">' })).toEqual([
      KILN_FILE
    ]);
    // A browsed listing's words and values load nothing, in a file the generator writes; code of the author's keeps
    // every line.
    const browsing = '<script>\n\tconst so_browse_0 = [{"id":"a","i":0,"values":{"k":"/assets/kiln-33333333.svg"}}];\n</script>';
    expect(used({ 'src/routes/about/+page.svelte': browsing })).toEqual([KILN_FILE]);
    expect(
      used({
        'src/routes/blog/+page.svelte': `<!-- Generated by SiteOrigin Builder -->\n${browsing}`
      })
    ).toEqual([]);
    // A JPEG or PNG copy needs its original, whose credits it carries.
    site.assets.assets.pot = {
      ...image('pot', 'Pot', 'static/assets/pot-77777777.webp', KILN_SVG),
      variants: [{ width: 640, file: 'static/assets/pot-77777777-640.jpg' }]
    };
    expect(used({ 'src/routes/+page.svelte': '<img src="/assets/pot-77777777-640.jpg">' })).toEqual([
      'static/assets/pot-77777777-640.jpg',
      'static/assets/pot-77777777.webp'
    ]);
    site.assets.assets.pot.variants = [{ width: 640, file: 'static/assets/pot-77777777-640.png' }];
    expect(used({ 'src/routes/+page.svelte': '<img src="/assets/pot-77777777-640.png">' })).toEqual([
      'static/assets/pot-77777777-640.png',
      'static/assets/pot-77777777.webp'
    ]);
    // A WebP copy carries its own.
    site.assets.assets.pot.variants = [{ width: 640, file: 'static/assets/pot-77777777-640.avif' }];
    expect(used({ 'src/routes/+page.svelte': '<img src="/assets/pot-77777777-640.avif">' })).toEqual([
      'static/assets/pot-77777777-640.avif'
    ]);
    // A name as part of a longer one loads nothing.
    expect(used({ 'src/routes/+page.svelte': '<img src="/assets/pot-77777777.webp.png"> prefix-pot-77777777.webp' })).toEqual([]);
    // A file's name spelled on its own, as code of the author's may put an address together from it.
    expect(used({ 'src/lib/Photo.svelte': "<img src={`/assets/${'pot-77777777.webp'}`}>" })).toEqual(['static/assets/pot-77777777.webp']);
    delete site.assets.assets.pot;
    // An SVG shown as an icon, wherever it is shown.
    expect(used({ 'src/routes/+page.svelte': '<Icon name="asset:wheel" />' })).toEqual([WHEEL_FILE]);
  });
});

describe('the website a scheduled publication shows', () => {
  it('gives each synced entry back the ID its source has, which the documents carry no source for', () => {
    let s = createStarterState('business', 'Pottery', false);
    s = applyOperations(s, [
      { type: 'collection.create', collectionId: 'posts' },
      { type: 'entry.create', collectionId: 'posts', entryId: 'en_open', title: 'Open day', draft: false },
      { type: 'entry.create', collectionId: 'posts', entryId: 'en_later', title: 'Later', draft: false, publishAt: '2030-01-01T00:00:00Z' }
    ]).state;
    const now = Date.parse('2029-01-01T00:00:00Z');
    const site = scheduledSiteAt(s, now, { en_open: 'rec_42', en_later: 'rec_43' });
    expect(site.collections.posts.entries.en_open.source?.externalId).toBe('rec_42');
    // The entry still waiting is not on the website yet.
    expect(site.collections.posts.entries.en_later).toBeUndefined();
    expect(scheduledSiteAt(s, Date.parse('2030-01-01T00:00:00Z')).collections.posts.entries.en_later).toBeDefined();
  });
});

describe('a publication that publishes its scheduled entries', { timeout: 120_000 }, () => {
  it('carries the scheduled post’s documents and held picture, never the draft, and publishes it once its time comes', async () => {
    const at = Date.now() + 30 * 86_400_000;
    const dir = await project(at, true, true);
    const { c, repo } = await open(dir);
    await repo.init();
    expect(await c.preparePublication()).toMatchObject({ ok: true, changed: true });
    const site = await checkout(repo);
    // The approved post's document is there; the website it builds doesn't show it yet, nor serve its picture.
    expect(existsSync(join(site, 'siteorigin/collections/posts/entries/en_kiln.json'))).toBe(true);
    expect(existsSync(join(site, PAGE))).toBe(false);
    expect(saying(site, TITLE).filter((rel) => !rel.startsWith('siteorigin/'))).toEqual([]);
    expect(existsSync(join(site, KILN_FILE))).toBe(false);
    expect(readFileSync(join(site, 'siteorigin/draft-assets/kiln-33333333.svg'), 'utf8')).toBe(KILN_SVG);
    // The draft, its picture and its document never go.
    expect(saying(site, DRAFT_PHRASE)).toEqual([]);
    expect(saying(site, 'en_glaze')).toEqual([]);
    expect([...tree(site).keys()].filter((rel) => rel.includes('glaze-44444444'))).toEqual([]);
    // What runs it, recorded as showing no scheduled entry yet.
    expect(readFileSync(join(site, SCHEDULED_WORKFLOW), 'utf8')).toBe(scheduledWorkflow('main'));
    expect(readFileSync(join(site, 'scripts/sync-sources.mjs'), 'utf8')).toBe(bundle);
    expect(existsSync(join(site, 'scripts/sync-theme.json'))).toBe(true);
    // With the moment and day the files were made for (no scheduled post's time has come), for the next run to make
    // them again as they were.
    const record = manifestOf(site)[SCHEDULED_KEY];
    expect(record).toEqual({ live: [], at: expect.any(Number), day: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/) });
    expect(record.at).toBe(0);
    // Nothing else of the project's own setup goes with it: no `npm run sync`, no sources.
    expect(JSON.parse(readFileSync(join(site, 'package.json'), 'utf8')).scripts?.sync).toBeUndefined();
    expect(existsSync(join(site, 'siteorigin/sources'))).toBe(false);
    // Preparing it again, nothing having changed, makes no new publication.
    expect(await c.preparePublication()).toMatchObject({ ok: true, changed: false });

    // Before its time, the script run on its own (nothing installed, as a workflow runs it) changes nothing.
    const untouched = tree(site);
    const run = await new Promise<{ code: number; out: string }>((resolve) =>
      execFile(process.execPath, [join(site, 'scripts/sync-sources.mjs'), '--due', site], { cwd: site }, (e, stdout, stderr) =>
        resolve({ code: e ? ((e as { code?: number }).code ?? 1) : 0, out: stdout + stderr })
      )
    );
    expect(run, run.out).toMatchObject({ code: 0 });
    expect(run.out).toContain('2 scheduled entries are waiting');
    expect(tree(site)).toEqual(untouched);

    // At its time, the script's own entry (which reads the theme beside it) shows it on every surface in one run, its
    // picture put in place, and the draft still nowhere.
    registerPacks(listThemes().filter((t) => t.id !== 'foundation'));
    const said: string[] = [];
    const log = vi.spyOn(console, 'log').mockImplementation((line: string) => void said.push(line));
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      vi.setSystemTime(at - 1);
      expect(await cli([DUE_FLAG, site], join(site, 'scripts/sync-sources.mjs'))).toBe(0);
      expect(tree(site)).toEqual(untouched);
      // A second after it: the record names the post's time, not the run's, so the app's next publication matches.
      vi.setSystemTime(at + 1000);
      expect(await cli([DUE_FLAG, site], join(site, 'scripts/sync-sources.mjs'))).toBe(0);
    } finally {
      vi.useRealTimers();
      log.mockRestore();
      registerPacks(listThemes());
    }
    expect(said).toContain(`Published “${TITLE}”.`);
    expect(said).toContain(`1 scheduled entry is waiting, the next at ${new Date(at + WEEK).toISOString()}.`);
    // Only the files the post changes, and its picture: what the app made otherwise stays as it made it.
    const changed = [...tree(site)].filter(([rel, h]) => untouched.get(rel) !== h).map(([rel]) => rel);
    expect(changed).toContain(PAGE);
    expect(changed).not.toContain('src/app.html');
    for (const rel of changed)
      expect(rel === KILN_FILE || rel === 'siteorigin/generated-manifest.json' || Object.hasOwn(manifestOf(site).files, rel), rel).toBe(
        true
      );
    // The later post's picture stays held, though the published posts' excerpts spell its ID.
    expect(existsSync(join(site, WHEEL_FILE))).toBe(false);
    expect(readFileSync(join(site, 'siteorigin/draft-assets/wheel-55555555.svg'), 'utf8')).toBe(WHEEL_SVG);
    expect(readFileSync(join(site, PAGE), 'utf8')).toContain(TITLE);
    for (const rel of ['src/routes/blog/+page.svelte', 'static/sitemap.xml', 'static/rss.xml', 'static/llms.txt', SEARCH])
      expect(readFileSync(join(site, rel), 'utf8'), rel).toContain(rel === 'static/sitemap.xml' ? SLUG : TITLE);
    expect(readFileSync(join(site, KILN_FILE), 'utf8')).toBe(KILN_SVG);
    expect(manifestOf(site)[SCHEDULED_KEY]).toEqual({ live: ['en_kiln'], at, day: todayDate(new Date(at + 1000)) });
    expect(manifestOf(site).files[PAGE]).toBeDefined();
    expect(saying(site, DRAFT_PHRASE)).toEqual([]);
    // Run again, or later, it has nothing more to do.
    const synced = await readSyncFile(site);
    registerSyncPacks(synced.themes, synced.kept);
    const published = tree(site);
    expect(await publishDue(site, { now: at + 3_600_000 })).toMatchObject({ published: [], waiting: 1, next: at + WEEK });
    expect(tree(site)).toEqual(published);
    // A clock behind the one that made the files takes nothing off the website.
    expect(await publishDue(site, { now: at - 1 })).toMatchObject({ published: [] });
    expect(tree(site)).toEqual(published);
  });

  it('leaves the scheduled post, its picture and the workflow out until the connection opts in, and when nothing is waiting', async () => {
    const at = Date.now() + 30 * 86_400_000;
    const dir = await project(at, false);
    const { c, repo } = await open(dir);
    await repo.init();
    expect(await c.preparePublication()).toMatchObject({ ok: true, changed: true });
    const off = await checkout(repo);
    expect(existsSync(join(off, 'siteorigin/collections/posts/entries/en_kiln.json'))).toBe(false);
    expect(existsSync(join(off, SCHEDULED_WORKFLOW))).toBe(false);
    expect(existsSync(join(off, 'scripts/sync-sources.mjs'))).toBe(false);
    expect([...tree(off).keys()].filter((rel) => rel.includes('kiln-33333333'))).toEqual([]);
    expect(manifestOf(off)[SCHEDULED_KEY]).toBeUndefined();

    // Turned on through the editor's request, the next publication carries them.
    expect(await c.gitRemoteSetScheduled({ bindingId: 'rb_ffffffffffffffffffffffff', on: true })).toMatchObject({
      ok: false,
      code: 'conflict'
    });
    expect(await c.gitRemoteSetScheduled({ bindingId: BINDING, on: 'true' })).toMatchObject({ ok: false, code: 'invalid' });
    // A repository elsewhere would run no GitHub Actions workflow.
    const state = (await readRemoteState(dir))!;
    await writeRemoteState(dir, { ...state, binding: { ...state.binding, url: 'https://gitlab.com/example/pottery.git' } });
    expect(await c.gitRemoteSetScheduled({ bindingId: BINDING, on: true })).toMatchObject({ ok: false, code: 'invalid' });
    // Turning it off always works.
    expect(await c.gitRemoteSetScheduled({ bindingId: BINDING, on: false })).toMatchObject({ ok: true });
    // And a connection there that says it is on carries nothing of it.
    await writeRemoteState(dir, {
      ...state,
      binding: { ...state.binding, url: 'https://gitlab.com/example/pottery.git', scheduledRebuild: true }
    });
    expect(await c.preparePublication()).toMatchObject({ ok: true });
    expect(existsSync(join(await checkout(repo), SCHEDULED_WORKFLOW))).toBe(false);
    await writeRemoteState(dir, state);
    expect((await readRemoteState(dir))!.binding.scheduledRebuild).toBeUndefined();
    expect(await c.gitRemoteSetScheduled({ bindingId: BINDING, on: true })).toMatchObject({ ok: true, remote: { scheduledRebuild: true } });
    expect((await readRemoteState(dir))!.binding.scheduledRebuild).toBe(true);
    expect(await c.preparePublication()).toMatchObject({ ok: true, changed: true });
    expect(existsSync(join(await checkout(repo), SCHEDULED_WORKFLOW))).toBe(true);
    // And off again, they go.
    expect(await c.gitRemoteSetScheduled({ bindingId: BINDING, on: false })).toMatchObject({
      ok: true,
      remote: { scheduledRebuild: false }
    });
    expect((await readRemoteState(dir))!.binding.scheduledRebuild).toBeUndefined();
    expect(await c.preparePublication()).toMatchObject({ ok: true, changed: true });
    expect(existsSync(join(await checkout(repo), SCHEDULED_WORKFLOW))).toBe(false);
  });

  it('stops, rather than leave the workflow out, when this build has no script to carry', async () => {
    const dir = await project(Date.now() + 30 * 86_400_000);
    const { c, repo } = await open(dir);
    await repo.init();
    setScheduledCli(async () => null);
    try {
      expect(await c.preparePublication()).toMatchObject({
        ok: false,
        message: expect.stringContaining('script that publishes scheduled posts')
      });
    } finally {
      setScheduledCli(async () => bundle);
    }
  });

  it('publishes nothing at a post’s time when a file it shows is missing, rather than put it out without it', async () => {
    const at = Date.now() + 30 * 86_400_000;
    const dir = await project(at);
    rmSync(join(dir, KILN_FILE));
    const { c, repo } = await open(dir);
    await repo.init();
    expect(await c.preparePublication()).toMatchObject({ ok: true });
    const site = await checkout(repo);
    const synced = await readSyncFile(site);
    registerSyncPacks(synced.themes, synced.kept);
    const before = tree(site);
    try {
      await expect(publishDue(site, { now: at })).rejects.toThrow(
        `${KILN_FILE}, which the website uses once the scheduled entries due now`
      );
    } finally {
      registerPacks(listThemes());
    }
    expect(tree(site)).toEqual(before);
  });

  it('publishes nothing when something other than folders lies on the way to a file it shows', async () => {
    const at = Date.now() + 30 * 86_400_000;
    const dir = await project(at);
    const { c, repo } = await open(dir);
    await repo.init();
    expect(await c.preparePublication()).toMatchObject({ ok: true });
    const site = await checkout(repo);
    // A file where the library's folder goes: the held picture has nowhere to go back to.
    rmSync(join(site, 'static/assets'), { recursive: true, force: true });
    writeFileSync(join(site, 'static/assets'), 'not a folder');
    const synced = await readSyncFile(site);
    registerSyncPacks(synced.themes, synced.kept);
    const before = tree(site);
    try {
      await expect(publishDue(site, { now: at })).rejects.toThrow(
        `${KILN_FILE}, which the website uses once the scheduled entries due now`
      );
    } finally {
      registerPacks(listThemes());
    }
    expect(tree(site)).toEqual(before);
  });

  it('publishes when a waiting post only spells the ID of a library item it doesn’t show, whose file is missing', async () => {
    const dir = await project(Date.now() + 30 * 86_400_000);
    const assets = JSON.parse(readFileSync(join(dir, 'siteorigin/assets.json'), 'utf8'));
    assets.assets.ghost = image('ghost', 'Ghost', 'static/assets/ghost-66666666.svg', KILN_SVG);
    writeFileSync(join(dir, 'siteorigin/assets.json'), JSON.stringify(assets, null, 2));
    const entry = join(dir, 'siteorigin/collections/posts/entries/en_kiln.json');
    writeFileSync(entry, JSON.stringify({ ...JSON.parse(readFileSync(entry, 'utf8')), excerpt: 'ghost' }, null, 2));
    const { c, repo } = await open(dir);
    await repo.init();
    expect(await c.preparePublication()).toMatchObject({ ok: true });
  });

  it('never moves a file a record places outside the library', async () => {
    const at = Date.now() + 30 * 86_400_000;
    const dir = await project(at, true, true);
    const assets = JSON.parse(readFileSync(join(dir, 'siteorigin/assets.json'), 'utf8'));
    // A record edited by hand to a path that leads out of static/assets/, named by a later scheduled post.
    assets.assets.escape = image('escape', 'Escape', 'static/assets/../escape/kiln-99999999.svg', KILN_SVG);
    writeFileSync(join(dir, 'siteorigin/assets.json'), JSON.stringify(assets, null, 2));
    mkdirSync(join(dir, 'static/escape'), { recursive: true });
    writeFileSync(join(dir, 'static/escape/kiln-99999999.svg'), KILN_SVG);
    // While one named by hand otherwise, in capitals, waits with its post as the app's own do.
    assets.assets.poster = image('poster', 'Poster', 'static/assets/Poster-13131313.svg', KILN_SVG);
    writeFileSync(join(dir, 'siteorigin/assets.json'), JSON.stringify(assets, null, 2));
    writeFileSync(join(dir, 'static/assets/Poster-13131313.svg'), KILN_SVG);
    const entry = join(dir, 'siteorigin/collections/posts/entries/en_wheel.json');
    writeFileSync(entry, JSON.stringify({ ...JSON.parse(readFileSync(entry, 'utf8')), excerpt: 'escape', title: 'poster' }, null, 2));
    const { c, repo } = await open(dir);
    await repo.init();
    expect(await c.preparePublication()).toMatchObject({ ok: true });
    // It stays where it is, and nothing is moved anywhere a path like it leads, while what the waiting posts show is held.
    const files = [...tree(await checkout(repo)).keys()];
    expect(files.filter((rel) => rel.includes('kiln-99999999'))).toEqual(['static/escape/kiln-99999999.svg']);
    expect(files).toEqual(
      expect.arrayContaining([
        'siteorigin/draft-assets/kiln-33333333.svg',
        'siteorigin/draft-assets/wheel-55555555.svg',
        'siteorigin/draft-assets/Poster-13131313.svg'
      ])
    );
    expect(files.filter((rel) => rel.includes('13131313'))).toEqual(['siteorigin/draft-assets/Poster-13131313.svg']);
  });

  it('never takes away a file of the website’s that a scheduled post’s file is on a disk that ignores case', async () => {
    const at = Date.now() + 30 * 86_400_000;
    const dir = await project(at);
    const assets = JSON.parse(readFileSync(join(dir, 'siteorigin/assets.json'), 'utf8'));
    // A file put in the library's folder by hand, in capitals, and the app's own spelling of it for a scheduled post.
    assets.assets.shout = image('shout', 'Shout', 'static/assets/logo-12121212.svg', KILN_SVG);
    writeFileSync(join(dir, 'siteorigin/assets.json'), JSON.stringify(assets, null, 2));
    writeFileSync(join(dir, 'static/assets/LOGO-12121212.svg'), KILN_SVG);
    const set = (id: string, excerpt: string) => {
      const entry = join(dir, `siteorigin/collections/posts/entries/${id}.json`);
      writeFileSync(entry, JSON.stringify({ ...JSON.parse(readFileSync(entry, 'utf8')), excerpt }, null, 2));
    };
    // The published post loads it.
    set('en_open', 'See /assets/LOGO-12121212.svg');
    set('en_kiln', 'shout');
    const oneFile = existsSync(join(dir, 'static/assets/logo-12121212.svg'));
    const { c, repo } = await open(dir);
    await repo.init();
    const result = await c.preparePublication();
    if (oneFile) {
      // The two are one file here: holding one back would take the other off the website, so nothing is published.
      expect(result).toMatchObject({
        ok: false,
        message: expect.stringContaining('static/assets/logo-12121212.svg is stored on this computer under another spelling')
      });
      expect(await repo.listCommits(PUBLISH_BRANCH, 1).catch(() => [])).toEqual([]);
    } else {
      expect(result).toMatchObject({ ok: true });
      expect([...tree(await checkout(repo)).keys()].filter((rel) => rel.includes('static/assets/LOGO-12121212.svg'))).toEqual([
        'static/assets/LOGO-12121212.svg'
      ]);
    }
  });

  it('stops when two scheduled posts’ files are one file on a disk that ignores case', async () => {
    const at = Date.now() + 30 * 86_400_000;
    const dir = await project(at, true, true);
    const assets = JSON.parse(readFileSync(join(dir, 'siteorigin/assets.json'), 'utf8'));
    // Two records named by hand, in a folder of their own, whose paths differ only in case: one file on such a disk.
    assets.assets.upper = image('upper', 'Upper', 'static/assets/art/Poster-13131313.svg', KILN_SVG);
    assets.assets.lower = image('lower', 'Lower', 'static/assets/art/poster-13131313.svg', KILN_SVG);
    writeFileSync(join(dir, 'siteorigin/assets.json'), JSON.stringify(assets, null, 2));
    mkdirSync(join(dir, 'static/assets/art'), { recursive: true });
    writeFileSync(join(dir, 'static/assets/art/Poster-13131313.svg'), KILN_SVG);
    const set = (id: string, excerpt: string) => {
      const entry = join(dir, `siteorigin/collections/posts/entries/${id}.json`);
      writeFileSync(entry, JSON.stringify({ ...JSON.parse(readFileSync(entry, 'utf8')), excerpt }, null, 2));
    };
    set('en_kiln', 'upper');
    set('en_wheel', 'lower');
    const oneFile = existsSync(join(dir, 'static/assets/art/poster-13131313.svg'));
    const { c, repo } = await open(dir);
    await repo.init();
    const result = await c.preparePublication();
    if (oneFile)
      expect(result).toMatchObject({
        ok: false,
        message: expect.stringContaining('static/assets/art/poster-13131313.svg is stored on this computer under another spelling')
      });
    else {
      expect(result).toMatchObject({ ok: true });
      expect([...tree(await checkout(repo)).keys()].filter((rel) => rel.includes('13131313'))).toEqual([
        'siteorigin/draft-assets/art/Poster-13131313.svg'
      ]);
    }
  });

  it('stops when the published post’s picture, recorded in another case than it is stored, is a scheduled post’s file', async () => {
    const at = Date.now() + 30 * 86_400_000;
    const dir = await project(at);
    const assets = JSON.parse(readFileSync(join(dir, 'siteorigin/assets.json'), 'utf8'));
    // The published post's picture is recorded in capitals but stored in lower case, as the scheduled post's is.
    assets.assets.logo = image('logo', 'Logo', 'static/assets/LOGO-12121212.svg', KILN_SVG);
    assets.assets.shout = image('shout', 'Shout', 'static/assets/logo-12121212.svg', KILN_SVG);
    writeFileSync(join(dir, 'siteorigin/assets.json'), JSON.stringify(assets, null, 2));
    writeFileSync(join(dir, 'static/assets/logo-12121212.svg'), KILN_SVG);
    const set = (id: string, fields: Record<string, string>) => {
      const entry = join(dir, `siteorigin/collections/posts/entries/${id}.json`);
      writeFileSync(entry, JSON.stringify({ ...JSON.parse(readFileSync(entry, 'utf8')), ...fields }, null, 2));
    };
    set('en_open', { featuredImage: 'logo' });
    set('en_kiln', { excerpt: 'shout' });
    // Only a disk that ignores case makes the two one file; elsewhere the published post's picture is missing.
    if (!existsSync(join(dir, 'static/assets/LOGO-12121212.svg'))) return;
    const { c, repo } = await open(dir);
    await repo.init();
    expect(await c.preparePublication()).toMatchObject({
      ok: false,
      message: expect.stringContaining('static/assets/LOGO-12121212.svg is stored on this computer under another spelling')
    });
    expect(await repo.listCommits(PUBLISH_BRANCH, 1).catch(() => [])).toEqual([]);
  });

  it('stops when an author’s portrait is recorded in another case than it is stored', async () => {
    const at = Date.now() + 30 * 86_400_000;
    const dir = await project(at, true, false, (state) => {
      state.assets.assets.portrait = image('portrait', 'Portrait', 'static/assets/PORTRAIT-16161616.svg', KILN_SVG);
      state = applyOperations(state, [{ type: 'author.create', authorId: 'au_aaaa1111', name: 'Ana Ruiz', avatar: 'portrait' }]).state;
      // The published post credits her, so her portrait goes with the website, and shows the same file as the disk spells it.
      state.assets.assets.pic = image('pic', 'Pic', 'static/assets/portrait-16161616.svg', KILN_SVG);
      state.collections.posts.entries.en_open.authors = [{ authorId: 'au_aaaa1111' }];
      state.collections.posts.entries.en_open.featuredImage = 'pic';
      return state;
    });
    writeFileSync(join(dir, 'static/assets/portrait-16161616.svg'), KILN_SVG);
    // Only a disk that ignores case finds it; elsewhere the portrait is missing, which the publication already says.
    if (!existsSync(join(dir, 'static/assets/PORTRAIT-16161616.svg'))) return;
    const { c, repo } = await open(dir);
    await repo.init();
    // It would go out as the disk spells it, and the website would ask for it by the record's spelling.
    expect(await c.preparePublication()).toMatchObject({
      ok: false,
      message: expect.stringContaining('static/assets/PORTRAIT-16161616.svg is stored on this computer under another spelling')
    });
    expect(await repo.listCommits(PUBLISH_BRANCH, 1).catch(() => [])).toEqual([]);
  });

  it('doesn’t stop for a portrait’s copy no page loads, recorded in another case than it is stored', async () => {
    const at = Date.now() + 30 * 86_400_000;
    const dir = await project(at, true, false, (state) => {
      state.assets.assets.portrait = {
        ...image('portrait', 'Portrait', 'static/assets/portrait-17171717.svg', KILN_SVG),
        variants: [{ width: 480, file: 'static/assets/THUMB-17171717-480w.svg' }]
      };
      // A copy no page loads (no picture has SVG copies), named in capitals, of a file stored in lower case that a
      // published post links to as stored.
      state.assets.assets.thumb = image('thumb', 'Thumb', 'static/assets/thumb-17171717-480w.svg', KILN_SVG);
      state = applyOperations(state, [{ type: 'author.create', authorId: 'au_aaaa1111', name: 'Ana Ruiz', avatar: 'portrait' }]).state;
      state.collections.posts.entries.en_open.authors = [{ authorId: 'au_aaaa1111' }];
      state.collections.posts.entries.en_open.excerpt = 'See /assets/thumb-17171717-480w.svg';
      return state;
    });
    writeFileSync(join(dir, 'static/assets/portrait-17171717.svg'), KILN_SVG);
    writeFileSync(join(dir, 'static/assets/thumb-17171717-480w.svg'), KILN_SVG);
    const { c, repo } = await open(dir);
    await repo.init();
    expect(await c.preparePublication()).toMatchObject({ ok: true });
    expect([...tree(await checkout(repo)).keys()]).toEqual(expect.arrayContaining(['siteorigin/draft-assets/kiln-33333333.svg']));
  });

  it('carries nothing of it once no scheduled post is waiting for its time', async () => {
    // Its time has come already: the website shows it, and there is nothing for a workflow to do.
    const dir = await project(Date.now() - 60_000);
    const { c, repo } = await open(dir);
    await repo.init();
    expect(await c.preparePublication()).toMatchObject({ ok: true, changed: true });
    const site = await checkout(repo);
    expect(readFileSync(join(site, PAGE), 'utf8')).toContain(TITLE);
    expect(existsSync(join(site, SCHEDULED_WORKFLOW))).toBe(false);
    expect(existsSync(join(site, 'scripts/sync-sources.mjs'))).toBe(false);
    expect(existsSync(join(site, 'scripts/sync-theme.json'))).toBe(false);
    expect(manifestOf(site)[SCHEDULED_KEY]).toBeUndefined();
    expect(saying(site, DRAFT_PHRASE)).toEqual([]);
  });
});
