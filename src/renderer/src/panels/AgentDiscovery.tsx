import { useCallback, useMemo, useState, type ReactNode } from 'react';
import type { ProjectState, SiteDoc } from '@shared/types';
import { agentDiscovery, LLMS_FULL_FILE, LLMS_TXT_FILE, MARKDOWN_MIRROR_FILE } from '@shared/llms';
import { publicUrl } from '@shared/public-url';
import { webMcpOn } from '@shared/webmcp';
import { siteNoindex } from '@shared/seo';
import { blocksAiReaders, crawlerRules } from '@shared/crawler-policy';
import { TEXT_LIMITS } from '@shared/text-limits';
import { generateLlmsTxt } from '@generator/llms';
import { DisclosureMark, DraftInput, Field, SwitchRow } from '../components/ui';
import { CopyText } from '../components/CopyText';

/** Which of the section's four features are on, for its closed heading ("Page index on", "3 on", "All off"). */
export function agentsScope(site: SiteDoc): string {
  const s = agentDiscovery(site);
  // Named while one or two are on, so the closed heading says which; counted past that.
  const on = (
    [
      [s.llmsTxt, 'Page index'],
      [s.llmsFull, 'Full text'],
      [s.markdownMirrors, 'Page copies'],
      [webMcpOn(site), 'WebMCP']
    ] as const
  )
    .filter(([v]) => v)
    .map(([, name]) => name);
  return !on.length ? 'All off' : on.length > 2 ? `${on.length} on` : `${on.join(' and ')} on`;
}

/** A switch's label: what it does in plain words, then the file or standard it writes, as secondary text. */
function Named({ name, tech }: { name: string; tech: string }) {
  return (
    <>
      {name} <span className="agents-tech">{tech}</span>
    </>
  );
}

/**
 * Site settings' AI agents section: what the website offers AI agents beside its pages (see shared/llms.ts). The page
 * index's summary and its preview sit under the index's switch, the only setting they belong to; the other three
 * are written whether or not the index is. While Crawlers keeps AI search and AI assistants out, a note says so: the
 * index is then off unless the author turns it on, and those crawlers can't read any of these files.
 */
export function AgentDiscoveryFields({ state, onChange }: { state: ProjectState; onChange: (patch: Record<string, unknown>) => unknown }) {
  const site = state.site;
  const settings = agentDiscovery(site);
  // The summary as the field shows it while it holds unsaved text (typed, or refused and shown again), until it is
  // saved or put back.
  const [typed, setTyped] = useState<string | null>(null);
  // The file itself is looked at now and then, not each visit: shown on request, so the four switches stay together.
  const [showFile, setShowFile] = useState(false);
  const shown = useCallback((dirty: boolean, draft: string) => setTyped(dirty ? draft : null), []);
  // The documents it lists are worked out once per project state; typing changes only its opening.
  const preview = useMemo(
    () => (settings.llmsTxt && !siteNoindex(site) ? generateLlmsTxt(state, typed === null ? undefined : { summary: typed }) : null),
    [state, typed, settings.llmsTxt, site]
  );
  const own = typeof site.llmsSummary === 'string' ? site.llmsSummary : '';
  const described = typeof site.description === 'string' && site.description.trim() !== '';
  // One line for what the index opens with now; how to change that is behind the field's info button.
  const summaryHint: ReactNode = (typed ?? own).trim() ? undefined : described ? 'Using the site description' : undefined;
  const aiBlocked = blocksAiReaders(crawlerRules(site));
  return (
    <>
      {siteNoindex(site) && (
        <div className="field-hint" data-testid="agents-site-hidden">
          Site visibility hides the whole site from search engines, so llms.txt, llms-full.txt and the Markdown copies aren’t written. These
          settings are kept for when it’s turned off.
        </div>
      )}
      {aiBlocked && (
        <div className="field-hint" data-testid="agents-ai-blocked">
          Crawlers asks AI search and AI assistant crawlers to stay away from this site, so the page index is off unless you turn it on.
        </div>
      )}
      <div className={`agents-feature${settings.llmsTxt ? ' on' : ''}`}>
        <SwitchRow
          id="site-llms-txt"
          checked={settings.llmsTxt}
          onChange={(v) => onChange({ llmsTxt: v })}
          label={<Named name="Page index for AI tools" tech={LLMS_TXT_FILE} />}
          infoLabel="Page index for AI tools"
          info={
            settings.llmsTxt
              ? 'Lists the pages and posts search engines may list, each with its description.'
              : 'Lists the pages and posts search engines may list. Turn it on to write its summary and see the file.'
          }
        />
        {settings.llmsTxt && (
          <div className="agents-sub">
            <Field label="Index summary" hint={summaryHint}>
              <DraftInput
                multiline
                rows={2}
                limit={TEXT_LIMITS.siteDescription}
                quietCount
                keep="site:llmsSummary"
                value={own}
                placeholder={described ? (site.description as string) : 'One or two sentences the index opens with'}
                onDirty={shown}
                onCommit={(v) => onChange({ llmsSummary: v })}
              />
            </Field>
            {/* No file while Site visibility hides the site: the summary stays editable for when it is written. */}
            {preview !== null && (
              <div className="agents-file">
                <div className="agents-file-head">
                  <button
                    type="button"
                    className="disclosure-trigger agents-file-toggle"
                    aria-expanded={showFile}
                    aria-controls="site-llms-preview"
                    onClick={() => setShowFile(!showFile)}
                  >
                    <DisclosureMark />
                    The file as written
                  </button>
                  <CopyText text={preview} what={LLMS_TXT_FILE} className="agents-copy" />
                </div>
                <div id="site-llms-preview" className="agents-file-body" hidden={!showFile}>
                  {showFile && (
                    <>
                      <pre
                        className="code-view agents-preview"
                        tabIndex={0}
                        aria-label={`${LLMS_TXT_FILE} as the website writes it`}
                        data-testid="llms-txt-preview"
                      >
                        {preview}
                      </pre>
                      {!publicUrl(site) && <div className="field-hint">Relative links until the site has a public URL</div>}
                    </>
                  )}
                </div>
              </div>
            )}
          </div>
        )}
      </div>
      <SwitchRow
        id="site-llms-full"
        checked={settings.llmsFull}
        onChange={(v) => onChange({ llmsFull: v })}
        label={<Named name="All page text in one file" tech={LLMS_FULL_FILE} />}
        infoLabel="All page text in one file"
        info="Every page and post search engines may list, as Markdown, for tools that read the whole site."
      />
      <SwitchRow
        id="site-markdown-mirrors"
        checked={settings.markdownMirrors}
        onChange={(v) => onChange({ markdownMirrors: v })}
        label={<Named name="Text copy of each page" tech={MARKDOWN_MIRROR_FILE} />}
        infoLabel="Text copy of each page"
        info="Markdown beside each page search engines may list, without the header and footer, linked from it."
      />
      <SwitchRow
        id="site-webmcp"
        checked={webMcpOn(site)}
        onChange={(v) => onChange({ webmcp: v })}
        label={<Named name="Forms and search for browser assistants" tech="WebMCP" />}
        infoLabel="Forms and search for browser assistants"
        info="An assistant in the visitor’s browser can search the site and fill in a contact or signup form for the visitor to check and send."
      />
    </>
  );
}
