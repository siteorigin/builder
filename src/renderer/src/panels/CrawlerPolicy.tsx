import { useCallback, useId, useState } from 'react';
import type { ProjectState } from '@shared/types';
import {
  checkCrawlerPathLines,
  checkCrawlerTokenLines,
  crawlerRules,
  CRAWLER_PRESET_LABELS,
  CRAWLER_PRESETS,
  FIXED_CRAWLER_PRESETS,
  foldToken,
  KNOWN_CRAWLERS,
  knownCrawler,
  NOAI_META,
  patchCrawlerPolicy,
  patchedCrawlerRules,
  presetAction,
  siteMount,
  siteRobotsTxt,
  type CrawlerAction,
  type CrawlerKind,
  type CrawlerPolicyPatch,
  type CrawlerPreset,
  type CrawlerRules,
  type FixedCrawlerPreset
} from '@shared/crawler-policy';
import { publicUrl } from '@shared/public-url';
import type { Checked } from '@shared/site-identity';
import { DraftInput, Field, SwitchRow, type DraftProblem } from '../components/ui';
import { useStore } from '../store';
import { revealSiteSection } from '../lib/site-settings';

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
const KINDS: readonly CrawlerKind[] = ['search', 'ai-search', 'ai-assistant', 'ai-training'];
const ACTION_LABELS: Record<CrawlerAction, string> = { allow: 'Allowed', disallow: 'Blocked' };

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

/** What the Crawlers section's closed heading says: the policy in force. */
export const crawlersScope = (state: ProjectState): string => CRAWLER_PRESET_LABELS[crawlerRules(state.site).preset];

/**
 * Site settings' Crawlers section: which crawlers the website's robots.txt keeps out (see shared/crawler-policy.ts),
 * whether its pages ask AI services not to train on them, and the robots.txt it writes, shown as it will be while
 * Custom's lines are typed. Each control saves on its own, changing only its part of the policy.
 */
export function CrawlerPolicyFields({ state, onChange }: { state: ProjectState; onChange: (patch: Record<string, unknown>) => unknown }) {
  const uid = useId();
  const site = state.site;
  const rules = crawlerRules(site);
  const custom = rules.preset === 'custom';
  const save = (patch: CrawlerPolicyPatch) => onChange({ crawlerPolicy: patch });
  // Custom's lines as they are typed, until they are saved or put back.
  const [typedPaths, setTypedPaths] = useState<string | null>(null);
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
  for (const [part, text] of [
    ['disallowPaths', typedPaths],
    ['alsoBlock', typedTokens]
  ] as const) {
    const c = custom && text !== null ? linesPatch(part, text) : null;
    if (c?.ok) Object.assign(typed, c.value);
  }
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
            info={`Custom starts from this preset. Crawlers left on Default follow it. ${PRESET_HINTS[rules.base]}`}
          >
            <select
              id="site-crawler-base"
              className="select"
              value={rules.base}
              onChange={(e) => isFixed(e.target.value) && save({ base: e.target.value })}
            >
              {FIXED_CRAWLER_PRESETS.map((p) => (
                <option key={p} value={p}>
                  {CRAWLER_PRESET_LABELS[p]}
                </option>
              ))}
            </select>
          </Field>
          {KINDS.map((kind) => (
            <div key={kind} className="ss-group" role="group" aria-labelledby={`${uid}-${kind}`}>
              <div className="ss-group-label" id={`${uid}-${kind}`}>
                {KIND_LABELS[kind]}
              </div>
              {KNOWN_CRAWLERS.filter((c) => c.kind === kind).map((c) => {
                const own = rules.overrides.get(foldToken(c.token));
                const fallback = presetAction(rules.base, c.token);
                const id = `site-crawler-${c.token}`;
                const action = own?.action ?? fallback;
                return (
                  <div key={c.token} className="crawler-row">
                    <div>
                      <label className="ss-name" htmlFor={id}>
                        {c.token}
                      </label>
                      <div className="field-hint" id={`${id}-h`}>
                        {c.operator}: {c.purpose}
                      </div>
                      {/* What it is told, in words: the short choice beside it never has to carry the preset's answer. */}
                      <div className={`crawler-outcome${action === 'disallow' ? ' blocked' : ''}`} id={`${id}-o`}>
                        {ACTION_LABELS[action]}
                        {own ? ' here' : ' by the preset'}
                      </div>
                    </div>
                    <select
                      id={id}
                      className="select"
                      aria-describedby={`${id}-h ${id}-o`}
                      value={own?.action ?? ''}
                      onChange={(e) =>
                        save({
                          overrides: { [c.token]: e.target.value === 'allow' || e.target.value === 'disallow' ? e.target.value : null }
                        })
                      }
                    >
                      <option value="">Default</option>
                      <option value="allow">Allow</option>
                      <option value="disallow">Block</option>
                    </select>
                  </div>
                );
              })}
            </div>
          ))}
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
          <CheckedLines
            id="site-crawler-paths"
            label="Closed paths"
            hint="One path per line"
            info="Paths of the site no crawler may fetch, from the site’s root: /private/ closes everything under it, /*.pdf$ every PDF. Pages hidden from search engines need none: they already say so."
            value={rules.paths.join('\n')}
            placeholder="/private/"
            toPatch={(v) => linesPatch('disallowPaths', v)}
            toLines={(v) => lines('disallowPaths', v)}
            onLive={setTypedPaths}
            onSave={save}
          />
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
