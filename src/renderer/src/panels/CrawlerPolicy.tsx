import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import type { ProjectState } from '@shared/types';
import {
  checkCrawlerPathLines,
  checkCrawlerTokenLines,
  crawlerAction,
  CRAWLER_LIMITS,
  crawlerRules,
  CRAWLER_KINDS,
  CRAWLER_PRESET_LABELS,
  CRAWLER_PRESETS,
  FIXED_CRAWLER_PRESETS,
  foldToken,
  groupPresetAction,
  KNOWN_CRAWLERS,
  knownCrawler,
  NOAI_META,
  patchCrawlerPolicy,
  patchedCrawlerRules,
  siteMount,
  siteRobotsTxt,
  type CrawlerAction,
  type CrawlerActionSource,
  type CrawlerKind,
  type CrawlerPolicyPatch,
  type CrawlerPreset,
  type CrawlerRules,
  type FixedCrawlerPreset
} from '@shared/crawler-policy';
import {
  crawlerPathMatchesRoutes,
  crawlerPathPatterns,
  crawlerRouteChoices,
  CRAWLER_PATH_MODE_LABELS,
  CRAWLER_PATH_MODE_PLACEHOLDERS,
  CRAWLER_PATH_MODES,
  describeCrawlerPath,
  type CrawlerPathMode,
  type CrawlerRoute
} from '@shared/crawler-path-rules';
import { publicUrl } from '@shared/public-url';
import type { Checked } from '@shared/site-identity';
import { DraftInput, Field, SwitchRow, useLockedFields, type DraftProblem } from '../components/ui';
import { Tooltip } from '../components/Tooltip';
import { commitDraft, useStore } from '../store';
import { revealSiteSection } from '../lib/site-settings';
import { crawlerRoutes } from '../lib/crawler-routes';

const PRESET_HINTS: Record<CrawlerPreset, string> = {
  'allow-all': 'Every crawler may read every page: search engines, AI search engines and AI training crawlers alike.',
  'block-ai-training':
    'Search engines and AI search engines may read and cite the site. The AI training crawlers listed below are asked to stay away.',
  'search-engines-only':
    'Asks the listed AI crawlers and assistants to stay off this site, for search and training alike. Search engines and other crawlers can still visit.',
  custom: 'Start from a preset, then let crawlers in or keep them out by name, and close paths to every crawler.'
};

const KIND_LABELS: Record<CrawlerKind, string> = {
  search: 'Search engines',
  'ai-search': 'AI search',
  'ai-assistant': 'AI assistants',
  'ai-training': 'AI training'
};
const ACTION_LABELS: Record<CrawlerAction, string> = { allow: 'Allowed', disallow: 'Blocked' };
/** What a crawler's row says of where its answer comes from, after Allowed or Blocked. */
const SOURCE_WORDS: Record<CrawlerActionSource, string> = { own: ' here', group: ' with its group', preset: ' by the preset' };
const isAction = (v: string): v is CrawlerAction => v === 'allow' || v === 'disallow';
const isMode = (v: string): v is CrawlerPathMode => (CRAWLER_PATH_MODES as readonly string[]).includes(v);
/** The most addresses a closed path's tooltip names before saying how many more it closes. */
const LISTED_ROUTES = 12;

const isPreset = (v: string): v is CrawlerPreset => (CRAWLER_PRESETS as readonly string[]).includes(v);
const isFixed = (v: string): v is FixedCrawlerPreset => (FIXED_CRAWLER_PRESETS as readonly string[]).includes(v);

/** Shows the section, which may be closed, before leaving the project's Keep editing returns to a field in it. */
const revealCrawlers = () => revealSiteSection('site-crawlers');

/** The crawlers Custom keeps out that no list above names, one per line, as the field shows them. */
const extraTokens = (rules: CrawlerRules) =>
  [...rules.overrides.values()]
    .filter((o) => o.action === 'disallow' && !knownCrawler(o.token))
    .map((o) => o.token)
    .join('\n');

/**
 * A field of lines that saves as one part of the policy, checked as it is typed against the policy it would leave:
 * text it can't take stays in it with the reason, unsaved.
 */
function CheckedLines({
  id,
  label,
  hint,
  info,
  value,
  placeholder,
  toPatch,
  toLines,
  onLive,
  onSave
}: {
  id: string;
  label: string;
  hint?: string;
  info?: string;
  value: string;
  placeholder: string;
  toPatch: (v: string) => Checked<CrawlerPolicyPatch>;
  toLines: (v: string) => Checked<CrawlerPolicyPatch>;
  onLive: (v: string | null) => void;
  onSave: (patch: CrawlerPolicyPatch) => unknown;
}) {
  const [problem, setProblem] = useState<DraftProblem | null>(null);
  const settled = useCallback((dirty: boolean) => void (dirty || onLive(null)), [onLive]);
  const error = problem && (
    <span role="alert">
      {problem.message} <span className="field-saved">Not saved.</span>
    </span>
  );
  return (
    <Field label={label} hint={hint} info={info} error={error}>
      <DraftInput
        id={id}
        multiline
        rows={3}
        value={value}
        placeholder={placeholder}
        check={(v) => {
          const c = toPatch(v);
          return c.ok ? null : { message: c.message };
        }}
        onProblem={setProblem}
        onLive={onLive}
        onDirty={settled}
        reveal={revealCrawlers}
        onCommit={(v) => {
          // Only the lines themselves are checked here: the project decides the rest as it is when the save lands.
          const c = toLines(v);
          if (!c.ok) return false;
          // The preview shows the saved policy from here, whether or not the field's text changes with it.
          onLive(null);
          return onSave(c.value);
        }}
      />
    </Field>
  );
}

/** The addresses a closed path keeps crawlers off, for its tooltip: the first few, then how many more. */
function routeList(routes: readonly CrawlerRoute[]): string {
  const shown = routes.slice(0, LISTED_ROUTES).map((r) => r.route);
  const more = routes.length - shown.length;
  return more > 0 ? `${shown.join(', ')} and ${more} more` : shown.join(', ');
}

const pages = (n: number) => (n === 1 ? '1 page' : `${n} pages`);

/** What a closed path does to the website's pages: how many it closes, named in a tooltip, and what to look out for. */
function PathReach({ reach, id }: { reach: ReturnType<typeof crawlerPathMatchesRoutes>; id: string }) {
  const { matched, noindex, catalogue, someCatalogue, others } = reach;
  // The store's products and collections are told by kind, all or some: their pages are known only to the store.
  const store = [...catalogue.map((kind) => `the store’s ${kind}`), ...someCatalogue.map((kind) => `some of the store’s ${kind}`)].join(
    ' and '
  );
  return (
    <div className="crawler-path-reach" id={id}>
      {matched.length ? (
        <>
          <Tooltip state={routeList(matched)}>
            <span className="crawler-path-count" tabIndex={0}>
              Closes {pages(matched.length)}
            </span>
          </Tooltip>
          {store && <span className="crawler-path-store">and {store}</span>}
        </>
      ) : store ? (
        <span className="crawler-path-store">Closes {store}</span>
      ) : others ? (
        <span className="crawler-path-store">
          {others === 'query'
            ? 'Closes no page of the site, only addresses with that query'
            : 'Closes no page of the site, only addresses of files such as downloads'}
        </span>
      ) : (
        <span className="field-warning">Matches no page of the site</span>
      )}
      {noindex.length > 0 && (
        <span className="field-warning">
          {noindex.length === matched.length ? (matched.length === 1 ? 'It is' : 'All are') : `${noindex.length} are`} hidden from search
          engines already: closed, crawlers can’t read that, and may still list the address
        </span>
      )}
    </div>
  );
}

/**
 * Custom's closed paths, one rule to a row: what it closes in words, its robots.txt pattern, and how many of the
 * website's pages it keeps crawlers off. A rule is added from a page or folder of the site, a piece of its addresses,
 * or robots.txt's own pattern, and shows what it would close before it is added. Each change saves the whole list
 * the panel shows, checked against the policy it would leave, and is written only while the list still holds what the
 * panel showed (commitDraft, tentative: never held), so one changed elsewhere meanwhile is never written over, and the
 * author is told nothing was saved. One change at a time: Add and Remove wait while a save is on its way, until it is
 * refused or the list shows it, so no change is ever built on a list another is replacing. While the AI works the
 * change is refused, as every other control of the section is.
 */
function ClosedPaths({
  paths,
  routes,
  toPatch,
  onSave
}: {
  paths: readonly string[];
  routes: readonly CrawlerRoute[];
  toPatch: (list: string[]) => Checked<CrawlerPolicyPatch>;
  onSave: (patch: CrawlerPolicyPatch) => unknown;
}) {
  const uid = useId();
  // Read-only (a project open to read only): the closed paths are read, never added or removed.
  const locked = useLockedFields();
  const shownSnapshot = useStore((s) => s.snapshot ?? null);
  const [mode, setMode] = useState<CrawlerPathMode>('folder');
  const [text, setText] = useState('');
  const [problem, setProblem] = useState<string | null>(null);
  // The rule just added, with the text it was added from: that text is cleared once the saved list has the rule, and
  // kept when the save was refused or the author has typed on since.
  const adding = useRef<{ patterns: string[]; text: string; mode: CrawlerPathMode } | null>(null);
  // The kind of rule chosen now, for a save that lands after the author has moved on.
  const modeRef = useRef(mode);
  modeRef.current = mode;
  // The save on its way: the list it was made from, and once it is answered whether it was applied and the revision it
  // made. Add and Remove wait until it is refused, or applied and the panel shows that revision (or, when no revision is
  // told, another list).
  const [saving, setSaving] = useState<{ id: number; from: string; answered: boolean; applied: boolean; revision?: number } | null>(null);
  const saves = useRef(0);
  const shownKey = paths.join('\n');
  const shownRevision = shownSnapshot?.revision;
  const landed = (s: NonNullable<typeof saving>) =>
    s.revision !== undefined && shownRevision !== undefined ? shownRevision >= s.revision : s.from !== shownKey;
  const busy = !!saving && !(saving.answered && (!saving.applied || landed(saving)));
  // A save done with is let go, so a list put back as it was (an Undo) never waits on it again.
  useEffect(() => {
    if (saving && !busy) setSaving(null);
  }, [saving, busy]);
  const aiBusy = useStore((s) => !!s.snapshot?.aiBusy);
  useEffect(() => {
    const was = adding.current;
    if (was && was.patterns.every((p) => paths.includes(p))) {
      adding.current = null;
      if (modeRef.current === was.mode) setText((t) => (t === was.text ? '' : t));
    }
  }, [paths]);
  const choices = useMemo(() => crawlerRouteChoices(routes), [routes]);
  // Each saved rule's reach, worked out once per list and set of pages rather than on every keystroke.
  const reaches = useMemo(() => new Map(paths.map((p) => [p, crawlerPathMatchesRoutes(p, routes)])), [paths, routes]);
  const suggestions = mode === 'folder' ? choices.folders : mode === 'exact' || mode === 'starts' ? choices.pages : [];
  const built = text.trim() ? crawlerPathPatterns(mode, text) : null;
  // The rule being typed, by its patterns, so its reach is worked out again only when they change.
  const builtKey = built?.ok ? built.value.join('\n') : '';
  const draftReach = useMemo(() => (builtKey ? crawlerPathMatchesRoutes(builtKey.split('\n'), routes) : null), [builtKey, routes]);
  const shown = problem ?? (built && !built.ok ? built.message : null);
  const send = (list: string[]): boolean => {
    if (busy) return false;
    const patch = toPatch(list);
    if (!patch.ok) {
      setProblem(patch.message);
      return false;
    }
    setProblem(null);
    // While the AI works a gesture is refused with the reason. Otherwise it is written only cleanly: never held, where a
    // second change would replace it, and the author hears when it was not saved.
    const sent = aiBusy
      ? onSave(patch.value)
      : commitDraft(shownSnapshot, () => onSave(patch.value), null, {
          tentative: true,
          refused: () =>
            setProblem('That change may not have been saved: look at the closed paths again, and make it once more if it is missing.')
        });
    const id = ++saves.current;
    setSaving({ id, from: shownKey, answered: false, applied: false });
    const answer = (applied: boolean, revision?: number) =>
      setSaving((now) => (now?.id === id ? { ...now, answered: true, applied, revision } : now));
    void Promise.resolve(sent).then(
      (r) => {
        // A result that says it was not applied (ok: false) is a refusal too.
        const refused = r === null || r === false || (typeof r === 'object' && (r as { ok?: unknown }).ok === false);
        const revision = typeof r === 'object' && r ? (r as { revision?: unknown }).revision : undefined;
        answer(!refused, typeof revision === 'number' ? revision : undefined);
      },
      () => answer(false)
    );
    return true;
  };
  const add = () => {
    if (busy || locked) return;
    const rule = built ?? crawlerPathPatterns(mode, text);
    if (!rule.ok) return setProblem(rule.message);
    const fresh = rule.value.filter((p) => !paths.includes(p));
    if (!fresh.length) return setProblem(`${rule.value.join(' and ')} ${rule.value.length > 1 ? 'are' : 'is'} closed already.`);
    if (send([...paths, ...fresh])) adding.current = { patterns: fresh, text, mode };
  };
  const inputId = 'site-crawler-path-text';
  return (
    <Field
      label="Closed paths"
      info="Paths of the site no crawler may fetch, from the site’s root: a folder closes everything inside it, Ends with .pdf every address ending in .pdf. Pages hidden from search engines need none: they already say so, and a crawler kept off can’t read it."
    >
      <div className="crawler-paths" id="site-crawler-paths">
        {paths.length > 0 && (
          <ul className="crawler-path-list" aria-label="Closed paths">
            {paths.map((p, i) => (
              <li key={p} className="crawler-path">
                <div className="crawler-path-text">
                  <div className="ss-name">{describeCrawlerPath(p)}</div>
                  <code className="crawler-path-pattern">{p}</code>
                  <PathReach reach={reaches.get(p)!} id={`${uid}-reach-${i}`} />
                </div>
                <button
                  type="button"
                  className="btn btn-sm btn-ghost"
                  aria-label={`Remove ${p}`}
                  aria-describedby={`${uid}-reach-${i}`}
                  aria-disabled={busy || undefined}
                  disabled={locked}
                  onClick={() => send(paths.filter((x) => x !== p))}
                >
                  Remove
                </button>
              </li>
            ))}
          </ul>
        )}
        {paths.length > CRAWLER_LIMITS.paths && (
          <div className="crawler-path-over">
            <span className="field-warning">
              {paths.length} paths, more than the {CRAWLER_LIMITS.paths} a policy keeps: remove them all, then add back those you need
            </span>
            <button type="button" className="btn btn-sm" aria-disabled={busy || undefined} disabled={locked} onClick={() => send([])}>
              Remove all
            </button>
          </div>
        )}
        <div className="crawler-path-add" role="group" aria-label="Add a closed path">
          <select
            id="site-crawler-path-mode"
            className="select"
            aria-label="Kind of rule"
            value={mode}
            disabled={locked}
            onChange={(e) => {
              if (isMode(e.target.value)) setMode(e.target.value);
              setProblem(null);
            }}
          >
            {CRAWLER_PATH_MODES.map((m) => (
              <option key={m} value={m}>
                {CRAWLER_PATH_MODE_LABELS[m]}
              </option>
            ))}
          </select>
          <input
            id={inputId}
            className="input"
            aria-label={CRAWLER_PATH_MODE_LABELS[mode]}
            aria-describedby={`${uid}-built`}
            aria-invalid={shown ? true : undefined}
            list={suggestions.length ? `${uid}-routes` : undefined}
            value={text}
            readOnly={locked}
            placeholder={CRAWLER_PATH_MODE_PLACEHOLDERS[mode]}
            spellCheck={false}
            autoComplete="off"
            onChange={(e) => {
              setText(e.target.value);
              setProblem(null);
            }}
            onKeyDown={(e) => {
              // Enter confirming a composition (an input method) is not Enter adding the rule.
              if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                e.preventDefault();
                add();
              }
            }}
          />
          {suggestions.length > 0 && (
            <datalist id={`${uid}-routes`}>
              {suggestions.map((r) => (
                <option key={r} value={r} />
              ))}
            </datalist>
          )}
          <button
            type="button"
            id="site-crawler-path-add"
            className="btn btn-sm"
            aria-disabled={busy || undefined}
            disabled={locked}
            onClick={add}
          >
            Add
          </button>
        </div>
        <div id={`${uid}-built`} aria-live="polite">
          {shown ? (
            <div className="field-error" role="alert">
              {shown}
            </div>
          ) : built?.ok && draftReach ? (
            <div className="crawler-path-draft">
              <span className="field-hint">
                Adds{' '}
                {built.value.map((p, i) => (
                  <span key={p}>
                    {i > 0 && ' and '}
                    <code>{p}</code>
                  </span>
                ))}
              </span>
              <PathReach reach={draftReach} id={`${uid}-draft-reach`} />
            </div>
          ) : (
            <div className="field-hint">Pick a page or folder, or type part of an address</div>
          )}
        </div>
      </div>
    </Field>
  );
}

/** What the Crawlers section's closed heading says: the policy in force. */
export const crawlersScope = (state: ProjectState): string => CRAWLER_PRESET_LABELS[crawlerRules(state.site).preset];

/**
 * Site settings' Crawlers section: which crawlers the website's robots.txt keeps out (see shared/crawler-policy.ts),
 * whether its pages ask AI services not to train on them, and the robots.txt it writes, shown as it will be while
 * Custom's lines are typed. Each control saves on its own, changing only its part of the policy.
 */
export function CrawlerPolicyFields({ state, onChange }: { state: ProjectState; onChange: (patch: Record<string, unknown>) => unknown }) {
  const uid = useId();
  // Read-only (a project open to read only): the policy and its rules are read, never chosen or changed.
  const locked = useLockedFields();
  const site = state.site;
  const rules = crawlerRules(site);
  const custom = rules.preset === 'custom';
  const save = (patch: CrawlerPolicyPatch) => onChange({ crawlerPolicy: patch });
  // The website's pages, as closed paths are matched against them.
  const routes = useMemo(() => (custom ? crawlerRoutes(state) : []), [custom, state]);
  // Custom's lines as they are typed, until they are saved or put back.
  const [typedTokens, setTypedTokens] = useState<string | null>(null);
  // Each field's lines replace its whole list, so a save never depends on what the panel last heard of the policy.
  // They are checked against the policy they would leave (its limits among them) before anything is sent.
  const lines = (part: 'alsoBlock' | 'disallowPaths', text: string): Checked<CrawlerPolicyPatch> => {
    const c = part === 'alsoBlock' ? checkCrawlerTokenLines(text) : checkCrawlerPathLines(text);
    return c.ok ? { ok: true, value: { [part]: c.value } } : c;
  };
  // While the AI works, an edit is held and checked against the project once it finishes: only its lines are checked here.
  const aiBusy = useStore((s) => !!s.snapshot?.aiBusy);
  const linesPatch = (part: 'alsoBlock' | 'disallowPaths', text: string): Checked<CrawlerPolicyPatch> => {
    const patch = lines(part, text);
    if (!patch.ok || aiBusy) return patch;
    const next = patchCrawlerPolicy(site.crawlerPolicy, patch.value);
    return next.ok ? patch : next;
  };
  // The preview shows the lines being typed once they can be saved.
  const typed: CrawlerPolicyPatch = {};
  const tokensTyped = custom && typedTokens !== null ? linesPatch('alsoBlock', typedTokens) : null;
  if (tokensTyped?.ok) Object.assign(typed, tokensTyped.value);
  const preview = siteRobotsTxt(site, (Object.keys(typed).length ? patchedCrawlerRules(site, typed) : null) ?? rules);
  const mount = siteMount(site);
  const url = publicUrl(site);
  const origin = url ? new URL(url).origin : '';
  return (
    <>
      <Field label="Crawler policy" info={PRESET_HINTS[rules.preset]}>
        <select
          id="site-crawler-preset"
          className="select"
          value={rules.preset}
          disabled={locked}
          onChange={(e) => isPreset(e.target.value) && save({ preset: e.target.value })}
        >
          {CRAWLER_PRESETS.map((p) => (
            <option key={p} value={p}>
              {CRAWLER_PRESET_LABELS[p]}
            </option>
          ))}
        </select>
      </Field>
      {custom && (
        <>
          <Field
            label="Starts from"
            info={`Custom starts from this preset. A group left on Inherit follows it, and a crawler left on Inherit follows its group. ${PRESET_HINTS[rules.base]}`}
          >
            <select
              id="site-crawler-base"
              className="select"
              value={rules.base}
              disabled={locked}
              onChange={(e) => isFixed(e.target.value) && save({ base: e.target.value })}
            >
              {FIXED_CRAWLER_PRESETS.map((p) => (
                <option key={p} value={p}>
                  {CRAWLER_PRESET_LABELS[p]}
                </option>
              ))}
            </select>
          </Field>
          {CRAWLER_KINDS.map((kind) => {
            const group = rules.groups[kind];
            const groupId = `site-crawler-group-${kind}`;
            const groupAction = group ?? groupPresetAction(rules.base, kind);
            return (
              <div key={kind} className="ss-group" role="group" aria-labelledby={`${uid}-${kind}`}>
                <div className={`crawler-row crawler-group-row${group ? ' overridden' : ''}`}>
                  <div>
                    <label className="ss-group-label" id={`${uid}-${kind}`} htmlFor={groupId}>
                      {KIND_LABELS[kind]}
                    </label>
                    <div className={`crawler-outcome${groupAction === 'disallow' ? ' blocked' : ''}`} id={`${groupId}-o`}>
                      {group ? `${ACTION_LABELS[group]} for the whole group` : `${ACTION_LABELS[groupAction]} by the preset`}
                    </div>
                  </div>
                  <select
                    id={groupId}
                    className="select"
                    aria-describedby={`${groupId}-o`}
                    value={group ?? ''}
                    disabled={locked}
                    onChange={(e) => save({ groups: { [kind]: isAction(e.target.value) ? e.target.value : null } })}
                  >
                    <option value="">Inherit</option>
                    <option value="allow">Allow</option>
                    <option value="disallow">Block</option>
                  </select>
                </div>
                {KNOWN_CRAWLERS.filter((c) => c.kind === kind).map((c) => {
                  const own = rules.overrides.get(foldToken(c.token));
                  const { action, from } = crawlerAction(rules, c.token);
                  const id = `site-crawler-${c.token}`;
                  return (
                    <div key={c.token} className={`crawler-row${own ? ' overridden' : ''}`}>
                      <div>
                        <label className="ss-name" htmlFor={id}>
                          {c.token}
                        </label>
                        <div className="field-hint" id={`${id}-h`}>
                          {c.operator}: {c.purpose}
                        </div>
                        {/* What it is told, in words: the short choice beside it never has to carry the group's or preset's answer. */}
                        <div className="crawler-outcome-row">
                          <span className={`crawler-outcome${action === 'disallow' ? ' blocked' : ''}`} id={`${id}-o`}>
                            {ACTION_LABELS[action]}
                            {SOURCE_WORDS[from]}
                          </span>
                          {own && (
                            <button
                              type="button"
                              className="btn btn-sm btn-ghost crawler-reset"
                              aria-label={`Reset ${c.token} to inherit from ${KIND_LABELS[kind]}`}
                              disabled={locked}
                              onClick={() => save({ overrides: { [c.token]: null } })}
                            >
                              Reset
                            </button>
                          )}
                        </div>
                      </div>
                      <select
                        id={id}
                        className="select"
                        aria-describedby={`${id}-h ${id}-o`}
                        value={own?.action ?? ''}
                        disabled={locked}
                        onChange={(e) => save({ overrides: { [c.token]: isAction(e.target.value) ? e.target.value : null } })}
                      >
                        <option value="">Inherit</option>
                        <option value="allow">Allow</option>
                        <option value="disallow">Block</option>
                      </select>
                    </div>
                  );
                })}
              </div>
            );
          })}
          <CheckedLines
            id="site-crawler-extra"
            label="Also block"
            hint="One crawler name per line"
            info="Other crawlers to keep out of the whole site, by the name robots.txt gives them. Those listed above are chosen on their own rows."
            value={extraTokens(rules)}
            placeholder="ExampleBot"
            toPatch={(v) => linesPatch('alsoBlock', v)}
            toLines={(v) => lines('alsoBlock', v)}
            onLive={setTypedTokens}
            onSave={save}
          />
          <ClosedPaths paths={rules.paths} routes={routes} toPatch={(list) => linesPatch('disallowPaths', list.join('\n'))} onSave={save} />
        </>
      )}
      <SwitchRow
        id="site-crawler-noai"
        checked={rules.noAiMeta}
        onChange={(v) => save({ noAiMeta: v })}
        label="Ask AI services not to train on pages"
        hint={rules.noAiMeta ? 'A request that keeps no crawler out' : undefined}
        info={
          rules.noAiMeta
            ? `Adds ${NOAI_META} to every page. Some AI services honor it.`
            : `Adds ${NOAI_META} to every page. A request: some AI services honor it, and it keeps no crawler out.`
        }
      />
      <Field
        label="robots.txt preview"
        hint={mount ? 'Applies once merged into the domain’s own robots.txt' : undefined}
        info={
          mount
            ? `Crawlers read robots.txt only at the root of the domain (${origin}/robots.txt), so these lines apply once they are merged into that file. A crawler named there follows only its own group: give each group here the domain’s own rules for that crawler too.`
            : undefined
        }
      >
        <pre
          className="code-view crawler-preview"
          tabIndex={0}
          aria-label="robots.txt as the website writes it"
          data-testid="robots-txt-preview"
        >
          {preview}
        </pre>
      </Field>
    </>
  );
}
