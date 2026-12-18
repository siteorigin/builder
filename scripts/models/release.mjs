// Prepare, publish or audit one immutable Studio model release. Only the files
// named here can leave the staging directory. No prompts, adapters or logs.
import { createHash } from 'node:crypto';
import { checkModelNotices } from './notices.mjs';
import { createReadStream } from 'node:fs';
import { lstat, readFile, writeFile, mkdtemp, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { setTimeout as delay } from 'node:timers/promises';

const bucket = 'siteorigin-studio-models';
const origin = 'https://siteorigin-studio-models.siteorigin.workers.dev';
const block = 64 * 1024 * 1024;
const [action, directory, ...groups] = process.argv.slice(2);
if (!['prepare', 'stage', 'publish', 'verify'].includes(action) || !directory || (action === 'stage') !== Boolean(groups.length)) {
  throw new Error('Usage: node scripts/models/release.mjs prepare|stage|publish|verify <staging-directory> [groups to stage]');
}
const folder = resolve(directory);
const input = JSON.parse(await readFile(join(folder, 'versions.json'), 'utf8'));
const slug = (v) => typeof v === 'string' && /^[a-z0-9][a-z0-9-]{0,63}$/u.test(v);
if (!slug(input.release)) throw new Error('Invalid release name.');
const blobs = new Map();
const sha = (data) => createHash('sha256').update(data).digest('hex');
async function files(group, names) {
  return Promise.all(
    names.map(async (name) => {
      const source = join(folder, group, name);
      const stat = await lstat(source);
      if (!stat.isFile() || stat.size <= 0) throw new Error('Missing regular file ' + name);
      const sum = createHash('sha256');
      const parts = [];
      let count = 0;
      for await (const buf of createReadStream(source, { highWaterMark: block })) {
        if (buf.length !== Math.min(block, stat.size - count)) throw new Error('Short read for ' + name);
        sum.update(buf);
        const digest = sha(buf);
        blobs.set(digest, { source, group, offset: count, bytes: buf.length });
        parts.push(digest);
        count += buf.length;
      }
      if (count !== stat.size) throw new Error('Unstable file size for ' + name);
      return { name, bytes: count, sha256: sum.digest('hex'), ...(parts.length > 1 ? { parts } : {}) };
    })
  );
}
const targets = {};
for (const id of ['local-0.8b', 'local-2b', 'local-4b']) {
  const { version, sectionEdits, pageEvidence, sectionInserts = false } = input[id];
  if (
    !slug(version) ||
    typeof sectionEdits !== 'boolean' ||
    typeof pageEvidence !== 'boolean' ||
    typeof sectionInserts !== 'boolean' ||
    (sectionInserts && !sectionEdits)
  )
    throw new Error('Invalid version or profile.');
  const { precisions } = input[id];
  if (!precisions || Object.keys(precisions).sort().join() !== 'gguf,mlx') throw new Error('Missing platform precisions.');
  const variants = {};
  for (const type of ['mlx', 'gguf']) {
    const supported = type === 'mlx' ? ['q4', 'q6', 'q8'] : ['q5', 'q6', 'q8'];
    const available = precisions[type];
    if (
      !Array.isArray(available) ||
      !available.includes('q6') ||
      new Set(available).size !== available.length ||
      !available.every((p) => supported.includes(p))
    )
      throw new Error('Invalid model precisions.');
    const weights = new Set();
    for (const precision of available) {
      const group = precision === 'q6' ? id : `${id}-${precision}`;
      const assets = await files(group, type === 'mlx' ? ['config.json', 'model.safetensors'] : ['model.gguf']);
      const digest = assets.at(-1).sha256;
      if (weights.has(digest)) throw new Error('Two quality settings point to identical weights.');
      weights.add(digest);
      (variants[precision] ??= {})[type] = assets;
    }
  }
  targets[id] = {
    version,
    sectionEdits,
    pageEvidence,
    ...(sectionInserts ? { sectionInserts } : {}),
    variants
  };
}
const manifest = {
  release: input.release,
  block,
  shared: await files('shared', ['tokenizer.json', 'NOTICES.txt']),
  engines: {
    'darwin-arm64': await files('darwin-arm64', ['studio-mlx', 'default.metallib']),
    'win32-x64': await files('win32-x64', [
      'studio-gguf.exe',
      'ggml.dll',
      'ggml-base.dll',
      'ggml-cpu-x64.dll',
      'ggml-cpu-haswell.dll',
      'ggml-vulkan.dll',
      'llama.dll',
      'libomp.dll'
    ]),
    'linux-x64': await files('linux-x64', [
      'studio-gguf',
      'libllama.so.0',
      'libggml.so.0',
      'libggml-base.so.0',
      'libggml-cpu-x64.so',
      'libggml-cpu-haswell.so'
    ])
  },
  targets
};
const data = Buffer.from(JSON.stringify(manifest, null, 2) + '\n');
const notices = await readFile(join(folder, 'shared', 'NOTICES.txt'));
if (sha(notices) !== manifest.shared.find((file) => file.name === 'NOTICES.txt').sha256) {
  throw new Error('Model notices changed while preparing the release.');
}
checkModelNotices(notices.toString('utf8'));
const pin = join(folder, 'release.json');
console.log(
  manifest.release,
  blobs.size,
  'unique parts',
  [...blobs.values()].reduce((n, v) => n + v.bytes, 0),
  'bytes',
  sha(data)
);
if (action === 'prepare') {
  await writeFile(pin, data, { flag: 'wx' });
  console.log('Prepared', pin);
} else {
  if (!data.equals(await readFile(pin))) throw new Error('Staging changed since prepare. Use a new staging directory.');
  await transfer();
}

async function transfer() {
  const key = (await readFile('.tmp/editor-preview-key', 'utf8')).trim();
  if (!/^[a-f0-9]{64}$/u.test(key)) throw new Error('Invalid preview key.');
  const scratch = await mkdtemp('.tmp/publish-model-');
  const run = promisify(execFile);
  async function send(path, digest, bytes, makeFile) {
    const existing = await fetch(origin + '/' + path, {
      method: action !== 'verify' && !makeFile.manifest ? 'HEAD' : 'GET',
      headers: { Authorization: 'Bearer ' + key },
      redirect: 'error',
      signal: AbortSignal.timeout(180000)
    });
    if (existing.status === 200) {
      if (existing.body) {
        const check = createHash('sha256');
        for await (const chunk of existing.body) check.update(chunk);
        if (check.digest('hex') !== digest) throw new Error('Different content at ' + path);
      } else if (Number(existing.headers.get('content-length')) !== bytes) throw new Error('Wrong length for ' + path);
      return;
    }
    await existing.body?.cancel();
    if (existing.status !== 404 || action === 'verify') throw new Error('Read ' + existing.status + ' for ' + path);
    const file = join(scratch, digest);
    const content = await makeFile();
    if (sha(content) !== digest) throw new Error('Staging changed for ' + path);
    await writeFile(file, content, { mode: 0o600 });
    try {
      await run(
        'wrangler',
        [
          'r2',
          'object',
          'put',
          bucket + '/' + path,
          '--remote',
          '--file',
          file,
          '--content-type',
          makeFile.manifest ? 'application/json' : 'application/octet-stream'
        ],
        { timeout: 180000, env: { ...process.env, WRANGLER_SEND_METRICS: 'false' } }
      );
    } finally {
      await rm(file, { force: true });
    }
  }
  async function retry(path, digest, bytes, makeFile) {
    for (let attempt = 1; ; attempt++) {
      try {
        await send(path, digest, bytes, makeFile);
        return;
      } catch (e) {
        if (attempt >= 4) throw e;
        console.warn(path, 'retrying after', attempt);
        await delay(1500 * attempt);
      }
    }
  }
  try {
    const pending = [...blobs.entries()]
      .filter(([, v]) => action !== 'stage' || groups.includes(v.group))
      .sort(([, a], [, b]) => a.bytes - b.bytes);
    const total = pending.length;
    for (const group of groups) if (!pending.some(([, v]) => v.group === group)) throw new Error('Unknown group ' + group);
    let done = 0;
    async function queue() {
      while (pending.length) {
        const [digest, { source, offset, bytes }] = pending.shift();
        await retry('v1/blobs/' + digest, digest, bytes, async () => {
          const pieces = [];
          for await (const chunk of createReadStream(source, { start: offset, end: offset + bytes - 1 })) pieces.push(chunk);
          return Buffer.concat(pieces);
        });
        console.log(++done + '/' + total, digest.slice(0, 12), bytes);
      }
    }
    const outcomes = await Promise.allSettled([queue(), queue()]);
    for (const item of outcomes) if (item.status === 'rejected') throw item.reason;
    if (action === 'stage') return;
    // The immutable release name is published last. It is never used as an
    // instruction to execute a new binary. Studio pins a reviewed copy.
    await retry(
      'v1/releases/' + manifest.release + '.json',
      sha(data),
      data.length,
      Object.assign(async () => data, { manifest: true })
    );
    console.log(action, 'finished', manifest.release);
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}
