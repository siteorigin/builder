/**
 * The README section of an editable project export that hands the site over (#2134): what this site depends on outside
 * its folder, so a successor sees the accounts and services to take over. It names services and where they are set
 * up, never a key, token or secret value.
 */
import type { HandoverPublication, NodeTree, ProjectState } from '@shared/types';
import { publicationSummary } from '@shared/handover-note';
import { HOSTING_PROVIDER_LABELS, type HostingBinding, type HostingTargetKind } from '@shared/hosting';
import { walkRendered } from '@generator/checks';
import { publicUrl, siteMount } from '@shared/public-url';
import { runsOnNode } from '@shared/deploy-target';
import { isFormContract, turnstileOn } from '@shared/form-contract';
import { isEmbedContract, parseEmbedUrl } from '@shared/embed';
import { MAP_PROVIDERS, isMapContract, readMap } from '@shared/map';
import { VIDEO_PROVIDERS, isVideoContract, parseVideoUrl, videoAddress } from '@shared/video';
import { asksConsent, setsCookies, usableIntegrations } from '@shared/integrations';
import { VERIFICATION_SERVICES, verificationSet } from '@shared/site-verification';
import { SOURCE_ADAPTERS, sourceReadSecretNames } from '@shared/sources';
import { secretEnvName } from './sources/standalone';

/** The heading of the section, which `isGeneratedReadme` reads to take it off before it compares the rest. */
export const HANDOVER_HEADING = '## Handover: services and accounts';
/** What the section's first paragraph starts with, which tells the app's section from one the owner wrote under the same heading. */
export const HANDOVER_INTRO = 'To make routine edits without the terminal, open this folder';

/** The host a project publishes to straight from SiteOrigin Builder (#2492): its provider, kind of target and, when known, name there. */
export type HandoverHost = Pick<HostingBinding, 'provider' | 'kind'> & { siteName?: string };

/** Each kind of target as a sentence names it. */
const TARGET_NAMES: Record<HostingTargetKind, string> = {
  site: 'site',
  pages: 'Pages project',
  worker: 'Worker',
  folder: 'folder',
  app: 'Node.js app'
};

/** Text as one line of inline code, with nothing in it that could end the span. */
const code = (text: string): string => `\`${text.replace(/[`\r\n]+/g, ' ').trim()}\``;
/** Text as one plain line. */
const plain = (text: string): string =>
  text
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/[\\`*_[\]()<>!|#]/g, '\\$&');
/** A setting as text, whatever hand-edited value it holds. */
const text = (v: unknown): string => (typeof v === 'string' ? v : typeof v === 'number' || typeof v === 'boolean' ? String(v) : '');

/** The host (and path, for the site's own endpoints) an address sends to, without its query: it may hold a token. */
function destination(raw: unknown): string | null {
  const given = text(raw).trim();
  if (!given) return null;
  // A path on the site itself: letters, digits and plain separators only, so nothing else passes as one.
  if (/^\/[\w./-]*(?:[?#].*)?$/.test(given) && !given.startsWith('//')) return `the site’s own endpoint ${code(given.split(/[?#]/)[0])}`;
  try {
    const url = new URL(given.startsWith('//') ? `https:${given}` : given);
    return url.host ? code(url.host) : null;
  } catch {
    return null;
  }
}

type Use = { where: string; what: string };

/** What each tree's code components reach outside the site, by where they are placed. */
function reaches(state: ProjectState, trees: ReadonlyArray<{ tree: NodeTree; label: string }>) {
  const forms: Use[] = [];
  const embeds: Use[] = [];
  const maps: Use[] = [];
  const videos: Use[] = [];
  for (const { tree, label: named } of trees) {
    // A draft page stays in the project and is left out of the website (its services are used only once it is published).
    const label = (tree as { draft?: boolean }).draft === true ? `${named} (draft)` : named;
    walkRendered(state, tree, {
      kept: true,
      code: (def, props) => {
        const ids = [def.componentId, def.provenance?.componentId];
        const is = (test: (id: string | undefined) => boolean) => ids.some((id) => test(id));
        const prop = (key: string) => props[key] ?? (Object.hasOwn(def.properties, key) ? def.properties[key].default : undefined);
        if (is(isFormContract)) {
          const provider = text(prop('provider')) || 'endpoint';
          // Its secret key is in the form service's settings; the widget, with its allowed hostnames, in Cloudflare's.
          const checked = turnstileOn(def, props) ? ', after Cloudflare Turnstile’s check' : '';
          if (provider === 'netlify') {
            const name = text(prop('formName')).trim();
            forms.push({
              where: label,
              what: name ? `Netlify Forms, form ${code(name)}` : 'Netlify Forms (no form name set yet)'
            });
          } else if (provider === 'builtin')
            forms.push({
              where: label,
              what: `the site’s built-in form handler, which delivers by email or to a webhook as the server’s SITEORIGIN_FORM_ variables say${checked}`
            });
          else if (provider === 'web3forms')
            forms.push({
              where: label,
              what: text(prop('accessKey')).trim() ? `Web3Forms (an access key is set)${checked}` : 'Web3Forms (no access key set yet)'
            });
          else {
            const to = destination(prop('endpoint'));
            forms.push({
              where: label,
              what: to ? `a form endpoint at ${to}${checked}` : 'a form endpoint (none set yet)'
            });
          }
        } else if (is(isEmbedContract)) {
          const source = parseEmbedUrl(prop('url'));
          if (source) embeds.push({ where: label, what: code(source.host) });
        } else if (is(isMapContract)) {
          const place = readMap(props);
          if (place)
            maps.push({
              where: label,
              what: MAP_PROVIDERS[place.provider].name
            });
        } else if (is(isVideoContract)) {
          const value = prop('url');
          const source = parseVideoUrl(typeof value === 'string' ? value : videoAddress(value));
          if (source && source.provider !== 'file')
            videos.push({
              where: label,
              what: VIDEO_PROVIDERS[source.provider].name
            });
          else if (source && /^https:/i.test(source.src))
            videos.push({
              where: label,
              what: `video files from ${destination(source.src)}`
            });
        }
      }
    });
  }
  return { forms, embeds, maps, videos };
}

/** `uses` as list lines, each service once per page: "- Home, Contact: Web3Forms". */
function grouped(uses: readonly Use[]): string[] {
  const byWhat = new Map<string, string[]>();
  for (const u of uses) {
    const places = byWhat.get(u.what) ?? [];
    if (!places.includes(u.where)) places.push(u.where);
    byWhat.set(u.what, places);
  }
  return [...byWhat].map(([what, places]) => `- ${places.map(plain).join(', ')}: ${what}`);
}

/**
 * The section for `state`, ending with a blank line, or an empty string when there is nothing to hand over but how to
 * reopen the project. `trees` are the pages and shared header and footer the site shows, each with its name. `bound` is
 * the host the project publishes to, when it has one: a publish there writes that host's own redirect and caching rules,
 * whatever the Redirects setting names (#2642).
 */
export function projectHandover(
  state: ProjectState,
  trees: ReadonlyArray<{ tree: NodeTree; label: string }>,
  bound: HandoverHost | null = null,
  published: HandoverPublication | null = state.handover?.published ?? null
): string {
  const { site } = state;
  const lines: string[] = [HANDOVER_HEADING, ''];
  lines.push(
    `${HANDOVER_INTRO} (or the ZIP it came in) in [SiteOrigin Builder](https://siteorigin.com) with File › Open Project… (Open Project Folder… for a folder on Windows and Linux), change the content there and export again. This section lists what the site depends on outside this folder. It names accounts and services, never a key or secret value: those stay with the accounts, and whoever takes over needs access to them.`,
    ''
  );
  const url = publicUrl(site);
  const folder = url ? '' : siteMount(site);
  lines.push(
    `- Public URL: ${url ? code(url) : folder ? `no address yet; the site is served from the folder ${code(folder)} (Site settings › Site details)` : 'not set yet (Site settings › Site details)'}`
  );
  lines.push(
    `- Deployment: ${runsOnNode(site) ? 'a Node.js server (`node build/index.js`)' : 'a static website (the contents of `build/`)'}`
  );
  if (bound) {
    const target = `${HOSTING_PROVIDER_LABELS[bound.provider]}${bound.siteName ? `, the ${TARGET_NAMES[bound.kind]} ${code(bound.siteName)}` : ''}`;
    lines.push(`- Published to: ${target}${runsOnNode(site) ? '' : ', with that host’s own redirect and caching rules'}`);
  }
  if (!runsOnNode(site))
    lines.push(
      `- Redirect and caching rules${bound ? ' in this folder, for a build of its own,' : ''} are written for Cloudflare Pages, Netlify, Vercel and Apache or LiteSpeed (cPanel hosting)`
    );
  if (published)
    lines.push(
      `- Published at: ${publicationSummary(published)}. To publish to the same site rather than make a second one, connect that host in Publish and choose it there; the account that holds it may need to invite whoever takes over.`
    );
  lines.push('');

  const { forms, embeds, maps, videos } = reaches(state, trees);
  lines.push(
    '### Forms',
    '',
    ...(forms.length
      ? [
          'Where each form sends its inquiries, by page (the header and footer are shown on the pages that use them), by the service’s host: the full address is in the form’s settings in SiteOrigin Builder. The service’s account receives them, so it must be handed over too:',
          '',
          ...grouped(forms),
          ...(forms.some((f) => f.what.endsWith('’s check'))
            ? [
                '',
                'Cloudflare Turnstile’s widget is in the Cloudflare account that made it, with the hostnames it works on. Hand that account over too, or make a new widget, put its site key in the form’s settings and its secret key in the form service’s.'
              ]
            : [])
        ]
      : ['No form on this site sends inquiries to an outside service.']),
    ''
  );

  const analytics = usableIntegrations(site);
  const verified = verificationSet(site).map((id) => VERIFICATION_SERVICES.find((s) => s.id === id)?.name ?? id);
  lines.push('### Analytics and verification', '');
  if (!analytics.length && !verified.length) lines.push('No analytics or search engine verification is set up.');
  else {
    for (const { integration, settings } of analytics) {
      // A site that asks holds every integration for the visitor's yes (publishedHeadParts), cookieless ones included.
      // Advertising says what its cookies are for either way.
      const cookies = setsCookies(integration, settings)
        ? `sets cookies${integration.advertising ? ' for advertising' : ''}`
        : 'sets no cookies';
      const held = asksConsent(site)
        ? `; it ${cookies}, and loads only after a visitor agrees`
        : integration.advertising
          ? `; it ${cookies}`
          : '';
      lines.push(
        `- ${integration.name}: the service’s own account holds the data${integration.handover ? `; ${integration.handover}` : ''}${held}`
      );
    }
    for (const name of verified)
      lines.push(`- ${name}: verification tag on every page; the site is verified under the account that set it up`);
  }
  lines.push('');

  const third = [
    ...grouped(embeds).map((l) => `${l}: embedded content`),
    ...grouped(maps).map((l) => `${l}: map`),
    ...grouped(videos).map((l) => `${l}: hosted video`)
  ];
  lines.push(
    '### Third-party maps, embeds and video',
    '',
    ...(third.length ? third : ['None: the site loads no embedded content, map or hosted video from another service.']),
    ''
  );

  const sources = Object.values(state.sources ?? {});
  lines.push('### External data sources', '');
  if (!sources.length) lines.push('None: the site’s content is all in this folder.');
  else {
    for (const s of sources) {
      const where = destination(s.config?.url);
      const adapter = SOURCE_ADAPTERS[s.adapter]?.label ?? s.adapter;
      // Only those a sync reads with: the secret a Sanity source edits its drafts with (#4651) is never set for one.
      const secrets = sourceReadSecretNames(s);
      lines.push(
        `- ${plain(s.name)} (${adapter}${where ? `, ${where}` : ''}) fills the collection ${code(s.collectionId)}${secrets.length ? `; needs ${secrets.map((n) => code(secretEnvName(n))).join(', ')} set in the environment when the sources are synced (\`npm run sync\`, where the project has that script), with values from the source’s own account` : ''}`
      );
    }
  }
  lines.push('');
  return lines.join('\n') + '\n';
}
