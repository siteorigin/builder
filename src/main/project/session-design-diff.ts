/**
 * Structural design diffs between conversation branches' design states (#5171): two states' documents read from
 * History's blob store and compared by engine/design-diff.ts, without asking a model. A comparison is kept by the two
 * refs it compared (content hashes, so the same pair always compares alike), and each document read for one by its
 * blob's hash, so lookups from the branch list and from a prompt read nothing they read before.
 */
import type { ComponentDefinition, PageDoc, SiteDoc, ThemeLock, TokenDef, TokensDoc } from '@shared/types';
import type { DesignDiffResult, DesignStateDocs, DesignSwatches } from '@shared/design-diff';
import { getTheme } from '@catalogue/index';
import { designSwatches, diffDesign, type DesignSide } from '@engine/design-diff';
import { branchOf, type CachedDiff, DIFF_CACHE, DOC_CACHE, type Manifest, STATE_REF } from './design-state';
import type { BranchesHost } from './session-branches';

/** What a comparison needs of the project session: ProjectSession itself, as its delegates hand it over. */
export type DesignDiffHost = Pick<BranchesHost, 'designCache' | 'history' | 'getBlob' | 'designManifest' | 'serialize'>;

/** A state's documents could not be read whole: the comparison is unavailable, and is tried afresh next time. */
class Unreadable extends Error {}

/** The latest used last: `map` keeps the most recent `max` of what it holds. */
function touch<K, V>(map: Map<K, V>, key: K, value: V, max: number) {
  map.delete(key);
  map.set(key, value);
  while (map.size > max) map.delete(map.keys().next().value as K);
}

/** The document stored as blob `hash`, parsed: read once while it is among the latest DOC_CACHE read. */
async function parsedDoc(session: DesignDiffHost, hash: string): Promise<unknown> {
  const cache = session.designCache.parsed;
  if (cache.has(hash)) {
    const doc = cache.get(hash);
    touch(cache, hash, doc, DOC_CACHE);
    return doc;
  }
  let doc: unknown;
  try {
    doc = JSON.parse(await session.getBlob(hash));
  } catch {
    throw new Unreadable();
  }
  // Shared by every state that holds the blob, so a document two states share is one object, never compared further.
  touch(cache, hash, doc, DOC_CACHE);
  return doc;
}

const PAGE = /^siteorigin\/pages\/(.+)\.json$/;
const COMPONENT = /^siteorigin\/components\/(.+)\/component\.json$/;
const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

/** The documents of the state `manifest` names that a comparison reads: its site, tokens, theme lock, pages and components. */
async function sideOf(session: DesignDiffHost, manifest: Manifest): Promise<DesignSide> {
  const read = (path: string) => (manifest.has(path) ? parsedDoc(session, manifest.get(path)!) : Promise.resolve(null));
  const side: DesignSide & { pages: Record<string, PageDoc>; components: Record<string, ComponentDefinition> } = {
    site: (await read('siteorigin/site.json')) as SiteDoc | null,
    tokens: (await read('siteorigin/tokens.json')) as TokensDoc | null,
    themeLock: (await read('siteorigin/theme-lock.json')) as ThemeLock | null,
    pages: {},
    components: {}
  };
  const sources: Record<string, string> = {};
  for (const [path, hash] of manifest) {
    const page = PAGE.exec(path);
    if (page) {
      const doc = await parsedDoc(session, hash);
      if (isRecord(doc)) side.pages[page[1]] = doc as unknown as PageDoc;
      continue;
    }
    if (!COMPONENT.test(path)) continue;
    const def = await parsedDoc(session, hash);
    if (!isRecord(def) || typeof def.id !== 'string') continue;
    side.components[def.id] = def as unknown as ComponentDefinition;
    // A code component's code is its own document: its hash is what tells a change of the code.
    if (typeof def.sourcePath === 'string') sources[def.id] = manifest.get(def.sourcePath) ?? '';
  }
  if (Object.keys(sources).length) side.sources = sources;
  // The theme's own tokens as the state was saved with them: a list, or the state's tokens resolve against the pack
  // installed now.
  if (manifest.theme) {
    const theme = await parsedDoc(session, manifest.theme);
    if (Array.isArray(theme)) side.themeTokens = theme as TokenDef[];
  }
  return side;
}

/** The comparison of `base` and `head`, worked out (compareDesignStates). */
async function compare(session: DesignDiffHost, entry: CachedDiff): Promise<DesignDiffResult> {
  let before: Manifest | null;
  let after: Manifest | null;
  try {
    before = await session.designManifest(entry.base);
    after = await session.designManifest(entry.head);
  } catch {
    return { ok: false, unavailable: 'state-unreadable' };
  }
  if (!before || !after) return { ok: false, unavailable: 'state-missing' };
  let a: DesignSide;
  let b: DesignSide;
  try {
    a = await sideOf(session, before);
    b = await sideOf(session, after);
  } catch (e) {
    if (e instanceof Unreadable) return { ok: false, unavailable: 'state-unreadable' };
    throw e;
  }
  // Only a side stored without its theme's tokens depends on the pack installed now.
  const themeId = (s: DesignSide) => (typeof s.site?.themeId === 'string' ? s.site.themeId : '');
  entry.themes = [a, b].filter((s) => !s.themeTokens).map((s) => [themeId(s), getTheme(themeId(s))]);
  const diff = diffDesign(a, b);
  // Shared by every caller that asks for the pair: none can change what the next is given.
  return deepFreeze({ ok: true, diff, swatches: designSwatches(diff, b) });
}

function deepFreeze<T>(v: T): T {
  if (v && typeof v === 'object' && !Object.isFrozen(v)) {
    Object.freeze(v);
    for (const x of Object.values(v)) deepFreeze(x);
  }
  return v;
}

/**
 * The structural design diff of design state `base` (a branch's base, or any state History keeps) to `head` (#5171),
 * or why it can't be made: a state gone from History, or one whose documents can't be read. Kept by the pair, so a
 * repeat reads nothing; a failure is never kept, and neither is a comparison of a state a sweep has removed since.
 * Read in turn with the saves and sweeps queued before it, so no state it reads goes while it reads it.
 */
export function compareDesignStates(session: DesignDiffHost, base: string, head: string): Promise<DesignDiffResult> {
  if (!STATE_REF.test(base) || !STATE_REF.test(head)) return Promise.resolve({ ok: false, unavailable: 'state-missing' });
  const cache = session.designCache.diffs;
  const key = `${base}:${head}`;
  const kept = cache.get(key);
  // A theme pack replaced since resolves the tokens differently: the pair is compared again.
  if (kept && kept.themes.every(([id, pack]) => getTheme(id) === pack)) {
    touch(cache, key, kept, DIFF_CACHE);
    return kept.result;
  }
  const entry: CachedDiff = { base, head, themes: [], result: Promise.resolve({ ok: false, unavailable: 'state-missing' }) };
  const drop = () => {
    if (cache.get(key) === entry) cache.delete(key);
  };
  entry.result = session
    .serialize(() => compare(session, entry), false)
    .then(
      (r) => {
        if (!r.ok) drop();
        return r;
      },
      (e: unknown) => {
        drop();
        throw e;
      }
    );
  touch(cache, key, entry, DIFF_CACHE);
  return entry.result;
}

/**
 * The comparison of conversation `id`'s branch, its head with its base (#5171), or null for a conversation that is not
 * a fork with a design state (one never forked has no base). What a run is told of a branch its request names (#5174).
 */
export async function branchDesignDiff(session: DesignDiffHost, id: string): Promise<DesignDiffResult | null> {
  // The branch as the saves queued before the question leave it, and again if a save moved it on meanwhile.
  const branch = () => session.serialize(async () => branchOf(session.history, id), false);
  let r: DesignDiffResult | null = null;
  for (let tries = 0; tries < 2; tries++) {
    const b = await branch();
    if (!b?.base || !b.head) return null;
    r = await compareDesignStates(session, b.base, b.head);
    if (r.ok) return { ...r, head: b.head };
    if (r.unavailable !== 'state-missing') return r;
  }
  return r;
}

/**
 * What conversation `id`'s row shows of its design at a glance (#5171): its branch's head compared with its base. Null
 * for a conversation that is not a fork with a design state (one never forked has no base), or whose states can't be
 * compared now.
 */
export async function branchDesignSwatches(session: DesignDiffHost, id: string): Promise<DesignSwatches | null> {
  const r = await branchDesignDiff(session, id);
  return r?.ok ? r.swatches : null;
}

/**
 * The design state `ref` holds, document by document (#5178): its site, tokens, theme tokens, pages and components as
 * saved, with each project code component's source, for inspect_variation to read exact values from a branch's head
 * without asking a model. Read in turn with the saves and sweeps queued before it, so no document it reads goes while
 * it reads it. A state gone from History, or whose documents can't be read, says so.
 */
export function designStateDocs(
  session: DesignDiffHost,
  ref: string
): Promise<{ ok: true; docs: DesignStateDocs } | { ok: false; unavailable: 'state-missing' | 'state-unreadable' }> {
  if (!STATE_REF.test(ref)) return Promise.resolve({ ok: false, unavailable: 'state-missing' });
  return session.serialize(async () => {
    let manifest: Manifest | null;
    try {
      manifest = await session.designManifest(ref);
    } catch {
      return { ok: false as const, unavailable: 'state-unreadable' as const };
    }
    if (!manifest) return { ok: false as const, unavailable: 'state-missing' as const };
    try {
      const side = (await sideOf(session, manifest)) as DesignSide & {
        pages: Record<string, PageDoc>;
        components: Record<string, ComponentDefinition>;
      };
      // Each code component's source, from its file or kept in its definition: one that can't be read is left out, so it
      // never stops a read of anything else.
      const code: Record<string, string> = {};
      for (const def of Object.values(side.components)) {
        const hash = typeof def.sourcePath === 'string' ? manifest.get(def.sourcePath) : undefined;
        const text = hash ? await session.getBlob(hash).catch(() => null) : typeof def.source === 'string' ? def.source : null;
        if (text !== null) code[def.id] = text;
      }
      const { sources: _sources, ...docs } = side;
      return { ok: true as const, docs: { ...docs, code } };
    } catch (e) {
      if (e instanceof Unreadable) return { ok: false as const, unavailable: 'state-unreadable' as const };
      throw e;
    }
  }, false);
}

/**
 * The design state conversation `id`'s branch is at now, its head (#5178), or null for a conversation that is not a
 * branch with a design state of its own.
 */
export function branchDesignHead(session: DesignDiffHost, id: string): Promise<string | null> {
  return session.serialize(async () => branchOf(session.history, id)?.head ?? null, false);
}
