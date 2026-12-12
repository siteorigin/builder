/**
 * Records a connected source's replies for the import corpus (#5607), by hand, with a test account's key or a local
 * install: `npx tsx --tsconfig tsconfig.node.json scripts/import-corpus/record.ts <options>`. It syncs the source the way the app does (recorder.ts), once for each
 * capture, asking before each after the baseline for the source to be changed to show it; scrubs what it heard
 * (scrub.ts); writes the set to a private folder under `.tmp/`; refuses it if it still holds a secret, an address that
 * expires or an email address, or if it does not replay as the live source synced (verify.ts); and only then puts it
 * in `tests/import-corpus/<adapter>/<set>/` and prints a draft of its manifest entry. No test suite runs this script.
 *
 *   --adapter ghost --set blog
 *   --config '{"url":"http://127.0.0.1:2368","credentials":{"token":{"$secret":"ghost-key"}}}'
 *   --secret ghost-key=GHOST_KEY          the secret named ghost-key is read from the environment variable GHOST_KEY
 *   --replace http://127.0.0.1:2368=https://blog.example.com
 *                                         text written as other text everywhere: the source's own address as the
 *                                         service's stand-in, a workspace's name; in the manifest draft's settings too
 *   --personal you@yours.com              a value of the recording account's own, written as a stand-in of its shape
 *   --keep-email author@planted.test      an email address that is the planted content's own, kept
 *   --captures baseline,changed,deleted   the syncs to record, the baseline first (baseline,changed when unsaid)
 *   --mapping '{...}' --removal unpublish --fields '{...}'
 *   --force                               replace a set that is already there
 */
import { cpSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { safeFetch } from '../../src/main/safe-fetch';
import { checkHost } from '../../src/main/sources/fetch-image';
import type { Fetch } from '../../src/main/sources/transport';
import { manifestDraft, recordSource, replySetFiles } from './recorder';
import { replySetProblems, scrubber } from './scrub';
import { replayProblems } from './verify';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');

const pair = (s: string, flag: string): [string, string] => {
  const at = s.indexOf('=');
  if (at < 1) throw new Error(`${flag} takes NAME=VALUE, not ${s}`);
  return [s.slice(0, at), s.slice(at + 1)];
};

const json = (s: string | undefined, flag: string): Record<string, unknown> | undefined => {
  if (s === undefined) return undefined;
  const v = JSON.parse(s) as unknown;
  if (!v || typeof v !== 'object' || Array.isArray(v)) throw new Error(`${flag} takes a JSON object`);
  return v as Record<string, unknown>;
};

async function main() {
  // The project a sync lands in starts from a starter, which the theme packs this checkout carries give.
  const { loadBundledPacks } = await import('../../src/main/packs/installed');
  await loadBundledPacks(ROOT);
  const { values: a } = parseArgs({
    options: {
      adapter: { type: 'string' },
      set: { type: 'string' },
      config: { type: 'string' },
      secret: { type: 'string', multiple: true, default: [] },
      replace: { type: 'string', multiple: true, default: [] },
      personal: { type: 'string', multiple: true, default: [] },
      'keep-email': { type: 'string', multiple: true, default: [] },
      captures: { type: 'string', default: 'baseline,changed' },
      mapping: { type: 'string' },
      removal: { type: 'string' },
      fields: { type: 'string' },
      force: { type: 'boolean', default: false }
    }
  });
  if (!a.adapter || !a.set || !a.config) throw new Error('Name the source with --adapter, --set and --config (see the top of this file).');
  if (!/^[a-z0-9-]+$/.test(a.adapter) || !/^[a-z0-9-]+$/.test(a.set)) throw new Error('--adapter and --set are lower-case words.');
  const secrets = Object.fromEntries(
    a.secret.map((s) => {
      const [name, env] = pair(s, '--secret');
      const value = process.env[env];
      if (!value) throw new Error(`The environment variable ${env}, which --secret names for ${name}, is not set.`);
      return [name, value];
    })
  );
  const removal = a.removal as 'unpublish' | 'remove' | 'keep' | undefined;
  if (removal !== undefined && !['unpublish', 'remove', 'keep'].includes(removal))
    throw new Error('--removal is unpublish, remove or keep.');
  const settings = {
    adapter: a.adapter,
    config: json(a.config, '--config')!,
    mapping: json(a.mapping, '--mapping'),
    removal,
    fields: json(a.fields, '--fields')
  };
  const captures = a.captures.split(',').map((c) => c.trim().replace(/\.json$/, ''));
  const path = `${a.adapter}/${a.set}`;
  const dest = join(ROOT, 'tests', 'import-corpus', path);
  if (existsSync(dest) && !a.force) throw new Error(`${dest} is already there: pass --force to record it again.`);

  const rl = createInterface({ input: process.stdin, output: process.stdout });
  const stage = mkdtempSync(join(ROOT, '.tmp', 'import-record-'));
  try {
    const recorded = await recordSource({
      ...settings,
      secrets,
      captures,
      fetch: globalThis.fetch as unknown as Fetch,
      safeFetch,
      checkHost,
      async before(capture) {
        await rl.question(`Change the source to show ${capture} (for changed, change one record), then press Enter. `);
      }
    });
    for (const c of recorded)
      console.log(
        `${c.name}: ${c.heard.length} requests, ${c.result.ok ? `created ${c.result.created}, updated ${c.result.updated}` : `failed: ${c.result.message}`}`
      );
    const scrub = scrubber({
      secrets,
      replace: a.replace.map((s) => pair(s, '--replace')),
      personal: a.personal,
      keepEmails: a['keep-email']
    });
    for (const [file, bytes] of replySetFiles(recorded, scrub)) {
      mkdirSync(dirname(join(stage, file)), { recursive: true });
      writeFileSync(join(stage, file), bytes);
    }
    // Replayed with its settings as the manifest will name them: the service's address, not the one recorded.
    const draft = manifestDraft(path, settings, recorded, scrub);
    const problems = [...replySetProblems(stage, Object.values(secrets)), ...(await replayProblems(stage, draft, recorded))];
    if (problems.length) throw new Error(`The recording is not safe to keep, so nothing was written:\n- ${problems.join('\n- ')}`);
    rmSync(dest, { recursive: true, force: true });
    mkdirSync(dirname(dest), { recursive: true });
    cpSync(stage, dest, { recursive: true });
    console.log(`Wrote ${dest}. Add its entry to tests/import-corpus/manifest.json's replays, checking each variant's outcome:`);
    console.log(JSON.stringify(draft, null, 2));
  } finally {
    rl.close();
    rmSync(stage, { recursive: true, force: true });
  }
}

mkdirSync(join(ROOT, '.tmp'), { recursive: true });
main().then(
  () => process.exit(0),
  (e: unknown) => {
    console.error(e instanceof Error ? e.message : String(e));
    process.exit(1);
  }
);
