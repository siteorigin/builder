/**
 * Fills a fresh local Ghost with the import corpus's reference content (#5589), as the Ghost seed (#5593), so its
 * Content API replies can be recorded (`record.ts`, #5607). Ghost runs locally with no account:
 *
 *   ghost install local          # in a folder of its own, outside this repository
 *   npx tsx scripts/import-corpus/ghost-seed.ts fill   [--url http://127.0.0.1:2368] [--state .tmp/ghost-seed]
 *   npx tsx scripts/import-corpus/ghost-seed.ts change # before the recorder's `changed` capture
 *   npx tsx scripts/import-corpus/ghost-seed.ts delete # before its `deleted` capture
 *
 * `fill` sets the site up with a made-up owner, uploads the pictures, imports the posts, pages, tags and authors as one
 * Ghost import file, and makes an integration. The owner's password and the integration's keys go to `<state>/keys.json`
 * (mode 0600, never printed): `GHOST_KEY` for the recorder is its `content` key. `change` edits one post and `delete`
 * deletes another, with the integration's Admin API key. tests/import-corpus/ghost/README.md says what Ghost can't hold.
 */
import { randomBytes } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { load } from 'js-yaml';
import sharp from 'sharp';
import { adminToken, convert, slugify, type Sizes } from './ghost-html';

const REF = resolve(dirname(fileURLToPath(import.meta.url)), '../../tests/import-corpus/reference');
/** Where a picture Ghost refuses (HEIC) is linked from instead, as the Webflow seed links it. */
const RAW = 'https://raw.githubusercontent.com/siteorigin/studio/develop/tests/import-corpus/reference/posts/pictures/';
/** Ghost's own uploads take these; anything else is linked from RAW. */
const UPLOADS = new Set(['.jpg', '.jpeg', '.png', '.webp', '.svg', '.gif']);
/** The post `change` edits and the post `delete` deletes. */
const CHANGED = 'compost-heap';
const DELETED = 'harvest-supper';

type Front = { title?: string; description?: string; image?: string };
type RefPost = {
  file: string;
  title: string;
  slug: string;
  date: string;
  status: string;
  authors: string[];
  categories: string[];
  tags: string[];
  pictures?: string[];
};
type RefPage = { file: string; title: string; slug: string; parent?: string; order: number };
type Manifest = {
  site: { title: string; tagline?: string };
  authors: string[];
  categories: { name: string; parent?: string }[];
  posts: RefPost[];
  pages: RefPage[];
};
type Keys = { url: string; owner: { email: string; password: string }; content: string; admin: string };

const args = process.argv.slice(2);
const command = args[0];
const option = (name: string, fallback: string) => {
  const at = args.indexOf(`--${name}`);
  return at > 0 && args[at + 1] ? args[at + 1]! : fallback;
};
const url = option('url', 'http://127.0.0.1:2368').replace(/\/$/, '');
const state = resolve(option('state', '.tmp/ghost-seed'));
const keysFile = join(state, 'keys.json');

function read(file: string): { front: Front; body: string } {
  const m = readFileSync(join(REF, file), 'utf8').match(/^---\n([\s\S]*?)\n---\n?([\s\S]*)$/);
  if (!m) throw new Error(`${file} has no front matter.`);
  return { front: load(m[1]!) as Front, body: m[2]! };
}

// ---------------------------------------------------------------------------------------------------------------------
// Ghost's Admin API.

let cookie = '';
/** The address Ghost is configured with, which it checks every Admin API request's origin against. */
let origin = url;

// oxlint-disable-next-line typescript/no-explicit-any -- the seeding script reads loose JSON from the CMS's own API
async function admin(path: string, init: { method?: string; json?: unknown; form?: FormData; token?: string } = {}): Promise<any> {
  const method = init.method ?? (init.json !== undefined || init.form ? 'POST' : 'GET');
  const headers: Record<string, string> = { origin, 'accept-version': 'v6.0' };
  if (init.token) headers.authorization = `Ghost ${init.token}`;
  else if (cookie) headers.cookie = cookie;
  if (init.json !== undefined) headers['content-type'] = 'application/json';
  const res = await fetch(`${url}/ghost/api/admin/${path}`, {
    method,
    headers,
    body: init.form ?? (init.json !== undefined ? JSON.stringify(init.json) : undefined)
  });
  const set = res.headers.getSetCookie().find((c) => c.startsWith('ghost-admin-api-session='));
  if (set) cookie = set.split(';')[0]!;
  const text = await res.text();
  if (!res.ok) throw new Error(`${method} ${path}: ${res.status} ${text.slice(0, 600)}`);
  // Some replies are plain words ("Created" for a session).
  return res.headers.get('content-type')?.includes('json') ? JSON.parse(text) : {};
}

const keys = (): Keys => {
  if (!existsSync(keysFile)) throw new Error(`No ${keysFile}: run fill first.`);
  return JSON.parse(readFileSync(keysFile, 'utf8')) as Keys;
};

async function postBySlug(slug: string, token: string): Promise<{ id: string; updated_at: string; title: string }> {
  const r = await admin(`posts/slug/${slug}/?formats=lexical`, { token });
  return r.posts[0];
}

// ---------------------------------------------------------------------------------------------------------------------

async function fill(): Promise<void> {
  const manifest = JSON.parse(readFileSync(join(REF, 'manifest.json'), 'utf8')) as Manifest;
  origin = new URL((await admin('site/')).site.url).origin;
  const setUp = (await admin('authentication/setup/')).setup?.[0]?.status === true;
  // A made-up owner: the recorder keeps example.com addresses as they are, and the Content API never shows them. A Ghost
  // set up by a fill that stopped part way is carried on with the owner it saved; any other set-up Ghost is refused.
  const saved = existsSync(keysFile) ? keys() : undefined;
  if (setUp && !saved?.owner)
    throw new Error(`${url} is set up already, by no fill whose keys are in ${keysFile}: fill needs a fresh Ghost.`);
  if (saved?.content) throw new Error(`${url} is filled already: its keys are in ${keysFile}.`);
  const owner = setUp ? saved!.owner : { email: 'editor@example.com', password: randomBytes(18).toString('base64url') };
  if (!setUp) {
    mkdirSync(state, { recursive: true });
    // Kept before setup, so a fill that fails after it still leaves the way in.
    writeFileSync(keysFile, JSON.stringify({ url, owner, content: '', admin: '' } satisfies Keys, null, 2), { mode: 0o600 });
    await admin('authentication/setup/', {
      json: { setup: [{ name: 'Hillside Editor', email: owner.email, password: owner.password, blogTitle: manifest.site.title }] }
    });
  }
  if (!cookie) await admin('session/', { json: { username: owner.email, password: owner.password } });
  if (manifest.site.tagline)
    await admin('settings/', { method: 'PUT', json: { settings: [{ key: 'description', value: manifest.site.tagline }] } });

  // Ghost's own first post and page go, so the reference's About page keeps its address.
  for (const type of ['posts', 'pages'] as const) {
    const listed: { id: string }[] = (await admin(`${type}/?limit=all&fields=id`))[type];
    for (const p of listed) await admin(`${type}/${p.id}/`, { method: 'DELETE' });
  }
  const sizes = new Map<string, { width: number; height: number }>() satisfies Sizes;
  for (const name of manifest.posts.flatMap((p) => p.pictures ?? [])) {
    const file = join(REF, 'posts/pictures', name);
    if (!existsSync(file)) continue;
    const m = await sharp(file).metadata();
    if (m.width && m.height) sizes.set(name, { width: m.width, height: m.height });
  }

  // Each picture once, by its name; one Ghost refuses is linked from the repository, and a missing one stays missing.
  const uploaded = new Map<string, string>();
  const pictures = (src: string): string => {
    const name = basename(src);
    return uploaded.get(name) ?? (existsSync(join(REF, 'posts/pictures', name)) ? RAW + name : `/content/images/missing/${name}`);
  };
  for (const name of new Set(manifest.posts.flatMap((p) => p.pictures ?? []).concat('beds.jpg'))) {
    const file = join(REF, 'posts/pictures', name);
    const ext = name.slice(name.lastIndexOf('.')).toLowerCase();
    if (!existsSync(file) || !UPLOADS.has(ext)) continue;
    const form = new FormData();
    form.append(
      'file',
      new Blob([readFileSync(file)], { type: ext === '.svg' ? 'image/svg+xml' : `image/${ext === '.jpg' ? 'jpeg' : ext.slice(1)}` }),
      name
    );
    form.append('purpose', 'image');
    form.append('ref', name);
    const r = await admin('images/upload/', { form });
    uploaded.set(name, new URL(r.images[0].url).pathname);
  }

  // One Ghost import file: its importer makes the authors as users, which the Admin API can only invite by email.
  const users = manifest.authors.map((name, i) => ({ id: `u${i + 1}`, name, slug: slugify(name), email: `${slugify(name)}@example.com` }));
  const userId = (name: string) => users.find((u) => u.name === name)!.id;
  const tagNames = [...manifest.categories.map((c) => c.name), ...new Set(manifest.posts.flatMap((p) => p.tags))];
  const tags = tagNames.map((name, i) => {
    const category = manifest.categories.find((c) => c.name === name);
    const description = category ? `A category${category.parent ? `, under ${category.parent}` : ''}.` : null;
    return { id: `t${i + 1}`, name, slug: slugify(name), description };
  });
  const tagId = (name: string) => tags.find((t) => t.name === name)!.id;
  const posts: Record<string, unknown>[] = [];
  const postsAuthors: Record<string, unknown>[] = [];
  const postsTags: Record<string, unknown>[] = [];
  manifest.posts.forEach((p, i) => {
    const { front, body } = read(p.file);
    const id = `p${i + 1}`;
    const at = `${p.date}T09:00:00.000Z`;
    posts.push({
      id,
      type: 'post',
      title: p.title,
      slug: slugify(p.slug),
      html: convert(body, pictures, sizes),
      custom_excerpt: front.description ?? null,
      feature_image: front.image ? pictures(front.image) : null,
      // Ghost has no private post: the members-only one is for members, which the Content API leaves out unless asked.
      status: p.status === 'private' ? 'published' : p.status,
      visibility: p.status === 'private' ? 'members' : 'public',
      published_at: p.status === 'draft' ? null : at,
      created_at: at,
      updated_at: at,
      author_id: userId(p.authors[0]!)
    });
    p.authors.forEach((a, n) => postsAuthors.push({ id: `pa${i + 1}-${n}`, post_id: id, author_id: userId(a), sort_order: n }));
    [...p.categories, ...p.tags].forEach((t, n) => postsTags.push({ id: `pt${i + 1}-${n}`, post_id: id, tag_id: tagId(t), sort_order: n }));
  });
  manifest.pages.forEach((p, i) => {
    const id = `g${i + 1}`;
    // Ghost's pages have no parent: each is at its own address, so the team's pages lose their place under About.
    posts.push({
      id,
      type: 'page',
      title: p.title,
      slug: p.slug,
      html: convert(read(p.file).body, pictures, sizes),
      status: 'published',
      visibility: 'public',
      published_at: '2025-09-01T09:00:00.000Z',
      created_at: '2025-09-01T09:00:00.000Z',
      updated_at: '2025-09-01T09:00:00.000Z',
      author_id: 'u1'
    });
    postsAuthors.push({ id: `ga${i + 1}`, post_id: id, author_id: 'u1', sort_order: 0 });
  });
  const file = {
    db: [
      {
        meta: { exported_on: Date.now(), version: '6.0.0' },
        data: {
          posts,
          tags,
          users,
          posts_tags: postsTags,
          posts_authors: postsAuthors,
          roles: [{ id: 'r1', name: 'Author' }],
          roles_users: users.map((u) => ({ id: `ru-${u.id}`, role_id: 'r1', user_id: u.id }))
        }
      }
    ]
  };
  writeFileSync(join(state, 'import.json'), JSON.stringify(file, null, 2));
  const form = new FormData();
  form.append('importfile', new Blob([JSON.stringify(file)], { type: 'application/json' }), 'hillside-notes.json');
  const imported = await admin('db/', { form });
  const problems = imported.db?.[0]?.problems ?? [];

  const made = await admin('integrations/?include=api_keys', { json: { integrations: [{ name: 'Import corpus recorder' }] } });
  const apiKeys: { type: string; id: string; secret: string }[] = made.integrations[0].api_keys;
  const content = apiKeys.find((k) => k.type === 'content')!.secret;
  const adminKey = apiKeys.find((k) => k.type === 'admin')!;
  // The Admin API's key is `id:secret`; Ghost gives it whole as the secret.
  const adminWhole = adminKey.secret.includes(':') ? adminKey.secret : `${adminKey.id}:${adminKey.secret}`;
  writeFileSync(keysFile, JSON.stringify({ url, owner, content, admin: adminWhole } satisfies Keys, null, 2));
  chmodSync(keysFile, 0o600);

  // Ghost imports in the background: wait until every post and page is there.
  const token = () => adminToken(adminWhole);
  const want = manifest.posts.length + manifest.pages.length;
  let have = 0;
  for (let tries = 0; tries < 120 && have < want; tries++) {
    if (tries) await new Promise((r) => setTimeout(r, 500));
    const listed = await Promise.all(['posts', 'pages'].map((t) => admin(`${t}/?limit=all&fields=id`, { token: token() })));
    have = listed[0].posts.length + listed[1].pages.length;
  }
  if (have < want) throw new Error(`Ghost's import made ${have} of the ${want} posts and pages.`);
  // The importer tags every post it makes with an internal tag naming the import; the reference has no such tag.
  for (const t of (await admin('tags/?limit=all&filter=visibility:internal', { token: token() })).tags)
    if (t.slug.startsWith('hash-import-')) await admin(`tags/${t.id}/`, { method: 'DELETE', token: token() });
  console.log(
    `Filled ${url}: ${uploaded.size} pictures uploaded, ${manifest.posts.length} posts, ${manifest.pages.length} pages, ${tags.length} tags, ${users.length} authors.`
  );
  for (const p of problems) console.log(`Ghost's importer: ${p.message}${p.context ? ` (${String(p.context).slice(0, 120)})` : ''}`);
  console.log(`The keys are in ${keysFile}: GHOST_KEY for the recorder is its "content" key.`);
}

async function change(): Promise<void> {
  const token = adminToken(keys().admin);
  const post = await postBySlug(CHANGED, token);
  await admin(`posts/${post.id}/`, {
    method: 'PUT',
    token,
    json: { posts: [{ title: `${post.title.replace(/ \(updated\)$/, '')} (updated)`, updated_at: post.updated_at }] }
  });
  console.log(`Changed ${CHANGED}'s title. Record the "changed" capture now.`);
}

async function remove(): Promise<void> {
  const token = adminToken(keys().admin);
  const post = await postBySlug(DELETED, token);
  await admin(`posts/${post.id}/`, { method: 'DELETE', token });
  console.log(`Deleted ${DELETED}. Record the "deleted" capture now.`);
}

const run = { fill, change, delete: remove }[command as 'fill' | 'change' | 'delete'];
if (!run) {
  console.error('Usage: ghost-seed.ts fill|change|delete [--url http://127.0.0.1:2368] [--state .tmp/ghost-seed]');
  process.exit(2);
}
run().catch((e: unknown) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
