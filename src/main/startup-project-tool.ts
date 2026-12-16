/**
 * The startup chat's way back into a project (#6720): find_projects looks through the projects Welcome lists (the recent
 * projects in Settings, never a search of the disk) by name or by what the project is, or lists them newest first, so
 * "open the test site" or "what was I working on last week?" is answered from the same list the cards show.
 *
 * It opens nothing itself. Its outcome carries the projects it found for the answer to offer, and, when the author asked
 * to open one and exactly one project matches with its folder there, that one: Welcome opens it as its card does once the
 * answer has arrived (StartupChatEvent `answer`'s `open`). Every folder comes from the list, never from the model.
 */
import { z } from 'zod';
import { toolError, type ToolOutcome } from '@agent/result';
import { cutAtWord } from '@agent/turn-name';
import type { StartupChatProject } from '@shared/startup-chat';
import type { StartupChatTool } from './startup-chat';

/** A project on Welcome's list, as the lookup reads it. */
export interface ListedProject {
  dir: string;
  name: string;
  /** When it was last opened (ISO). */
  openedAt: string;
  pinned?: boolean;
  /** Its folder isn't there now. */
  missing?: boolean;
  /** Its brief's description, when its folder has one. */
  description?: string;
  /** Its description couldn't be read in time (a share slow to answer): it may match words its name doesn't have. */
  unread?: boolean;
}

export const FIND_PROJECTS = 'find_projects';

/** The most projects a lookup by name names to the model, each with its description; the rest are counted. */
export const FOUND_ROWS = 12;
/**
 * The most projects a list of every project names, without descriptions: enough for the whole recent list (20, and the
 * pinned beside them), so a question about when something was worked on never misses a project for the cap.
 */
export const LISTED_ROWS = 40;
/** The most characters of a project's description a result gives. */
const ABOUT_CHARS = 100;

export const FIND_PROJECTS_ARGS = z.strictObject({
  query: z
    .string()
    .trim()
    .min(1, 'For a list, send {}. Otherwise give a nonempty project name or description.')
    .max(120)
    .optional()
    .describe('The project’s name, or a few words of what it is (such as "bakery"). Leave it out to list every project, newest first.'),
  open: z
    .boolean()
    .optional()
    .describe('True only when the author asked to open the project: the one project that matches is opened once you answer.')
});

const DEFINITION = {
  name: FIND_PROJECTS,
  description:
    'Search recent projects on Welcome only. Send {} for the list, newest first, including pins. Never send an empty query. A nonempty query matches every word in the name or description, best matches first. recency 1 means most recently opened, even on the same day. Check folderMissing. Only use open true with a query when asked to open one. Only opening in the result confirms which single available match opens after your reply. If several match, ask which one. No edits.',
  brief:
    'Find the author’s recent projects by name or description (query), or list them all newest first; open: true opens the one match once you answer.',
  parameters: (() => {
    const schema = z.toJSONSchema(FIND_PROJECTS_ARGS, { unrepresentable: 'any', io: 'input' }) as Record<string, unknown>;
    delete schema.$schema;
    return schema;
  })()
};

/** The words a name or a request may start with and mean the same: "The Harbour" is given whole by "harbour". */
const ARTICLES = new Set(['a', 'an', 'the', 'my', 'our']);
/** Words a request names a project with that say nothing about which one: "please open the bakery one". */
const FILLER = new Set([...ARTICLES, 'and', 'one', 'ones', 'project', 'projects', 'called', 'named', 'please', 'open', 'reopen']);

/** Text as matching reads it: lower case, accents and punctuation gone, "&" as "and", one space between words. */
function plain(text: string): string {
  return text
    .normalize('NFKD')
    .replace(/\p{M}+/gu, '')
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

const words = (text: string) => plain(text).split(' ').filter(Boolean);
/** The words that pick a project out, filler left out; all of them when they are all filler. */
function keyWords(text: string): string[] {
  const all = words(text);
  const kept = all.filter((w) => !FILLER.has(w));
  return kept.length ? kept : all;
}
const same = (a: string[], b: string[]) => a.length > 0 && a.length === b.length && a.every((w, i) => w === b[i]);
/** Words without one leading article. */
const bare = (w: string[]) => (ARTICLES.has(w[0] ?? '') ? w.slice(1) : w);
/** Every word, one leading article aside: what a name is, and what a request that is a name says. */
const whole = (text: string) => bare(words(text));
/** The name a request gives once its asking is off: "open Shop One" gives "Shop One"; "open Open House", "Open House". */
function unasked(text: string): string[] {
  let w = words(text);
  if (w[0] === 'please') w = w.slice(1);
  if (w[0] === 'open' || w[0] === 'reopen') w = w.slice(1);
  return bare(w);
}
/** The name a request gives after "called" or "named": "the project called Atlas" gives "Atlas". */
function called(text: string): string[] {
  const w = words(text);
  const at = Math.max(w.lastIndexOf('called'), w.lastIndexOf('named'));
  return at < 0 ? [] : bare(w.slice(at + 1));
}

/** A span in straight or curly double quotes with a letter or number in it. */
const QUOTED = /["“]([^"“”]*[\p{L}\p{N}][^"“”]*)["”]/gu;

/** The rank of a project found only through its description. */
const DESCRIBED = 5;

/**
 * The projects `query` names, best first:
 * 0. those whose name is the request as it stands ("Project One", "the shop", "Open House");
 * 1. those whose name is the request with its asking off ("open Shop One", "open A Place Called Home");
 * 2. those whose name follows "called" or "named" in it ("the project called Atlas");
 * 3. those whose name, its articles aside, is the request's key words ("please open my harbour project");
 * 4. those whose name has every key word as the start of one of its words;
 * 5. those whose name and description together have them.
 * A project's place on the list breaks ties.
 */
export function matchProjects(projects: readonly ListedProject[], query: string): ListedProject[] {
  // A name in quotes is in the name asked for, its words whole and together: '"Studio 1" staging' is never Studio 10
  // Staging. Alone with only the asking around it, it is the whole request: 'open "House"' is House, not Open House.
  const quotes = [...query.matchAll(QUOTED)];
  if (quotes.length) {
    const phrases = quotes.map((q) => words(q[1]));
    const holds = (name: string[], phrase: string[]) => name.some((_, i) => phrase.every((w, k) => name[i + k] === w));
    const among = projects.filter((p) => phrases.every((phrase) => holds(words(p.name), phrase)));
    const alone = quotes.length === 1 && words(query.replace(QUOTED, ' ')).every((w) => FILLER.has(w));
    return matchProjects(among, alone ? quotes[0][1] : query.replace(/["“”]/g, ' '));
  }
  // Only letters and numbers name anything: "&!?" is no request.
  if (!/[\p{L}\p{N}]/u.test(query)) return [];
  const wanted = keyWords(query);
  const asked = whole(query);
  const given = unasked(query);
  const after = called(query);
  // A word may be the start of one, but a number is all of one: "store 1" is not Store 10.
  const has = (haystack: string[], w: string) => haystack.some((h) => (/^\p{N}+$/u.test(w) ? h === w : h.startsWith(w)));
  const ranked: { p: ListedProject; rank: number; at: number }[] = [];
  const rankOf = (p: ListedProject): number | null => {
    const name = words(p.name);
    if (same(whole(p.name), asked)) return 0;
    if (same(whole(p.name), given)) return 1;
    if (same(whole(p.name), after)) return 2;
    if (
      same(
        name.filter((w) => !ARTICLES.has(w)),
        wanted
      )
    )
      return 3;
    if (wanted.every((w) => has(name, w))) return 4;
    if (wanted.every((w) => has([...name, ...words(p.description ?? '')], w))) return DESCRIBED;
    return null;
  };
  projects.forEach((p, at) => {
    const rank = rankOf(p);
    if (rank !== null) ranked.push({ p, rank, at });
  });
  ranked.sort((a, b) => a.rank - b.rank || a.at - b.at);
  // A name the author gave whole is the project they meant over other names, unless another project has that name too. A
  // project whose description has the words still stands beside it: "the bakery one" may mean either the project named
  // Bakery or the one a bakery's site is in.
  const best = ranked[0]?.rank;
  const alone = ranked.filter((r) => r.rank === best).length === 1;
  // The request that is a project's name letter for letter (case, spacing and a leading article aside) is that project
  // alone; one only made the same by dropping punctuation ("C++ Course" and C Course) still has projects beside it.
  const literal = (text: string) => {
    const w = text.normalize('NFC').toLowerCase().split(/\s+/).filter(Boolean);
    return (ARTICLES.has(w[0] ?? '') ? w.slice(1) : w).join(' ');
  };
  if (alone && best === 0 && literal(ranked[0].p.name) === literal(query)) return [ranked[0].p];
  if (alone && best !== undefined && best <= 3) return ranked.filter((r, i) => i === 0 || r.rank === DESCRIBED).map((r) => r.p);
  // A project found only by the starts of words, or its description, is never the one match while another project has
  // those words loosely (any word starting with each, in its name or description): all of them are offered instead, so
  // a narrower reading of a word never leaves a project to open that the author didn't name.
  if (ranked.length === 1) {
    const loose = projects.filter(
      (p) => p !== ranked[0].p && wanted.every((w) => [...words(p.name), ...words(p.description ?? '')].some((h) => h.startsWith(w)))
    );
    if (loose.length) return [ranked[0].p, ...loose];
  }
  return ranked.map((r) => r.p);
}

/** A local date as YYYY-MM-DD. */
function day(at: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())}`;
}

const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

/** Whole local days from `then` to `now`. */
function daysBetween(then: Date, now: Date): number {
  const start = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  return Math.max(0, Math.round((start(now) - start(then)) / 86_400_000));
}

const offered = (p: ListedProject): StartupChatProject => ({ dir: p.dir, name: p.name, ...(p.missing ? { missing: true as const } : {}) });

/**
 * find_projects for the startup chat. `projects`: Welcome's list as it is now, read again for each call. `now`: the time
 * a call reads "today" at.
 */
export function startupProjectTool({
  projects,
  now = () => Date.now()
}: {
  projects(): Promise<readonly ListedProject[]>;
  now?: () => number;
}): StartupChatTool {
  return {
    definition: DEFINITION,
    async run(rawArgs): Promise<ToolOutcome> {
      let parsed: unknown;
      try {
        parsed = rawArgs.trim() ? JSON.parse(rawArgs) : {};
      } catch {
        return toolError('INVALID_ARGUMENT', 'Arguments were not valid JSON.');
      }
      // Match the advertised contract. A bad search must never silently expose the whole list.
      const r = FIND_PROJECTS_ARGS.safeParse(parsed);
      if (!r.success)
        return toolError(
          'INVALID_ARGUMENT',
          r.error.issues
            .slice(0, 4)
            .map((i) => `${i.path.join('.') || 'arguments'}: ${i.message}`)
            .join('; ')
        );
      const { query, open } = r.data;
      const listed = await projects();
      const today = new Date(now());
      const recent = [...listed].sort((a, b) => b.openedAt.localeCompare(a.openedAt));
      const found = query === undefined ? recent : matchProjects(listed, query);
      // A list goes by when each was opened, its descriptions left out to keep it short; a lookup says what each one is.
      const listing = query === undefined;
      const rows = found.slice(0, listing ? LISTED_ROWS : FOUND_ROWS).map((p) => {
        const at = new Date(p.openedAt);
        const valid = !Number.isNaN(at.getTime());
        const about = p.description && !listing ? cutAtWord(p.description.replace(/\s+/g, ' ').trim(), ABOUT_CHARS) : '';
        return {
          name: p.name,
          ...(!listing ? { recency: recent.indexOf(p) + 1 } : {}),
          ...(valid ? { lastOpened: day(at), daysAgo: daysBetween(at, today) } : {}),
          ...(p.pinned ? { pinned: true } : {}),
          ...(p.missing ? { folderMissing: true } : {}),
          ...(about ? { description: about } : {})
        };
      });
      const one = found.length === 1 ? found[0] : undefined;
      // One match is the one meant only when every description was read: one that wasn't may have matched too.
      const unsure = listed.some((p) => p.unread && p !== one);
      const opening = open && query !== undefined && one && !one.missing && !unsure ? one : undefined;
      const note =
        query === undefined
          ? listed.length
            ? open
              ? 'This list is newest first, even for projects opened on the same day. Nothing opens from a list. To reopen a requested project, call again with its exact name and open true.'
              : undefined
            : 'Welcome lists no projects yet.'
          : !found.length
            ? 'No project on the list matches: say so, and name no project.'
            : opening
              ? `"${opening.name}" opens for the author once you answer: say so in one short sentence.`
              : open && one?.missing
                ? 'Its folder is missing, so it can’t be opened: say so. Find folder… on its card on Welcome looks for it.'
                : open && one
                  ? 'It is shown to the author to open: another project’s details couldn’t be read in time, so it may not be the only match.'
                  : open
                    ? 'Several projects match: they are shown to the author to choose from. Ask which one they meant.'
                    : undefined;
      return {
        ok: true,
        content: {
          today: day(today),
          weekday: WEEKDAYS[today.getDay()],
          total: listed.length,
          ...(query === undefined ? { order: 'newest first' } : { matched: found.length }),
          ...(opening ? { opening: opening.name } : {}),
          projects: rows,
          ...(found.length > rows.length ? { more: found.length - rows.length } : {}),
          ...(note ? { note } : {})
        },
        // A lookup by name offers what it found; a list of every project is the cards Welcome already shows.
        ...(query === undefined ? {} : { foundProjects: { found: found.map(offered), ...(opening ? { open: offered(opening) } : {}) } })
      };
    }
  };
}
