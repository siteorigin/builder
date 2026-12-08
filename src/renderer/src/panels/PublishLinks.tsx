/**
 * The hosting links already in the project's folder, offered in Publish (#4561): a `.vercel/project.json`,
 * `.netlify/state.json` or Wrangler file names a site at a host, and while the way the website goes out has no target,
 * the site it names is offered to publish to with one click, once a connected account is found to have it. A file that
 * doesn't settle which site (several accounts reach one, or it names no account) is chosen from, or confirmed, never
 * taken on its own; one whose host isn't connected says to connect it. A saved target always comes first: none is
 * offered while there is one.
 */
import { useEffect, useId, useRef, useState } from 'react';
import { Link2 } from 'lucide-react';
import {
  CLOUD_HOSTING_PROVIDERS,
  HOSTING_LINK_FILES,
  HOSTING_PROVIDER_LABELS,
  type CloudHostingProviderId,
  hostingKindNoun,
  type HostingBindingResult,
  type HostingDetectedLink,
  type HostingProviderId,
  type HostingPublishMode,
  type HostingTarget
} from '@shared/hosting';
import { api } from '../store';

/** What the link names, in a sentence: “the Vercel project bookshop”, or by its ID when the file gives no name. */
function linkedSite(link: HostingDetectedLink): string {
  const { hint } = link;
  const found = link.targets[0]?.siteName;
  const name = found ?? hint.siteName ?? hint.siteId ?? '';
  const noun = hint.provider === 'vercel' ? 'project' : hostingKindNoun(hint.kind);
  return `the ${HOSTING_PROVIDER_LABELS[hint.provider]} ${noun} ${name}`;
}

/** Where a target is, as a choice says it: its account's name, or its ID when the host gives none. */
const accountOf = (t: HostingTarget): string => t.accountName ?? t.accountId;

/** What the line under a link says of it, by what it came to. */
function linkLine(link: HostingDetectedLink, mode: HostingPublishMode): string {
  const host = HOSTING_PROVIDER_LABELS[link.hint.provider];
  const links = `${link.hint.file} links this project to ${linkedSite(link)}`;
  switch (link.state) {
    case 'ready':
      return `${links}, in ${accountOf(link.targets[0])}.`;
    case 'confirm':
      return link.targets.length > 1
        ? `${links}, which more than one connected account can publish to. Choose which one to use.`
        : `${links}. The file doesn’t say which account it is in, so check that this is the one.`;
    case 'not-connected':
      return `${links}. Connect ${host} below to publish there.`;
    case 'not-found':
      return `${links}, which none of the ${host} accounts connected here has. Connect the account it is in, or choose another site below.`;
    case 'unchecked':
      return `${links}, but ${host}’s sites couldn’t all be read, so it wasn’t found. Check again in a moment.`;
    case 'permission':
      return `${links}, but your ${host} sign-in doesn’t allow listing ${hostingKindNoun(link.hint.kind)}s, so it wasn’t found. Allow it under ${host} below, then check again.`;
    case 'other-mode':
      return `${links}. A ${hostingKindNoun(link.hint.kind)} takes ${mode === 'full' ? 'a static site' : 'a site with a server'} only, so it can’t be used for this one.`;
  }
}

/** One link file, as offered: what it names, and the button that chooses it (or the account to choose it in first). */
function LinkOffer({
  link,
  mode,
  disabled,
  onImport,
  onShowHost,
  onRecheck,
  connectionName
}: {
  link: HostingDetectedLink;
  mode: HostingPublishMode;
  disabled: boolean;
  connectionName: (connectionId: string) => string | undefined;
  onImport: (target: HostingTarget) => Promise<HostingBindingResult>;
  onShowHost: (provider: HostingProviderId) => void;
  onRecheck: () => void;
}) {
  const id = useId();
  // A choice to confirm: none until the author makes it, even with one to choose from.
  const [picked, setPicked] = useState<number | null>(link.state === 'ready' ? 0 : null);
  const [saying, setSaying] = useState('');
  const [importing, setImporting] = useState(false);
  const alive = useRef(true);
  useEffect(() => () => void (alive.current = false), []);
  const choosable = link.state === 'ready' || link.state === 'confirm';
  const target = picked === null ? null : (link.targets[picked] ?? null);
  // Reached through more than one connection: each choice names the one it publishes with, or two would read alike.
  const byConnection = new Set(link.targets.map((t) => t.connectionId)).size > 1;
  const importIt = async () => {
    if (!target || importing) return;
    setImporting(true);
    setSaying('');
    try {
      const r = await onImport(target);
      // What it serves, asked about under the hosts (live-elsewhere), is the next thing to say: nothing more here.
      if (alive.current && !r.ok && r.code !== 'live-elsewhere') setSaying(r.message);
    } catch {
      if (alive.current) setSaying('The site couldn’t be chosen. Try again.');
    } finally {
      if (alive.current) setImporting(false);
    }
  };
  return (
    <div
      className="publish-link"
      data-testid="publish-link"
      data-state={link.state}
      data-file={link.hint.file}
      role="group"
      aria-labelledby={`${id}-line`}
    >
      <p className="publish-dest-note" id={`${id}-line`}>
        <Link2 aria-hidden /> <span>{linkLine(link, mode)}</span>
      </p>
      {link.state === 'confirm' && (
        <fieldset className="publish-link-choices" disabled={disabled || importing}>
          <legend className="sr-only">Site to publish to</legend>
          {link.targets.map((t, i) => (
            <label key={`${t.connectionId}:${t.accountId}:${t.siteId}`}>
              <input type="radio" name={`${id}-target`} checked={picked === i} onChange={() => setPicked(i)} /> {t.siteName} in{' '}
              {accountOf(t)}
              {byConnection && t.connectionId ? `, connected as ${connectionName(t.connectionId) ?? t.connectionId}` : ''}
            </label>
          ))}
        </fieldset>
      )}
      {choosable && (
        <div className="publish-link-actions">
          <button
            type="button"
            className="btn"
            data-testid="publish-link-import"
            disabled={disabled || importing || !target}
            onClick={() => void importIt()}
          >
            {importing ? 'Choosing…' : 'Use this site'}
          </button>
        </div>
      )}
      {(link.state === 'not-connected' || link.state === 'not-found' || link.state === 'permission') && (
        <div className="publish-link-actions">
          <button type="button" className="link-btn" disabled={disabled} onClick={() => onShowHost(link.hint.provider)}>
            Show {HOSTING_PROVIDER_LABELS[link.hint.provider]}
          </button>
        </div>
      )}
      {(link.state === 'unchecked' || link.state === 'permission') && (
        <div className="publish-link-actions">
          <button type="button" className="link-btn" disabled={disabled} onClick={onRecheck}>
            Check again
          </button>
        </div>
      )}
      {saying && (
        <p className="publish-link-problem" role="alert">
          {saying}
        </p>
      )}
    </div>
  );
}

/**
 * The link files found for the way the website goes out (`mode`), read again whenever the project, that way, its
 * target or the connections change; nothing while it has a target (`bound`).
 */
export function PublishLinks({
  opening,
  mode,
  bound,
  connectionsKey,
  disabled,
  onImport,
  onShowHost,
  connectionName
}: {
  opening: string | undefined;
  mode: HostingPublishMode;
  bound: boolean;
  /** The connected accounts, said as one string: one connected or signed out since reads the links again. */
  connectionsKey: string | null;
  disabled: boolean;
  onImport: (target: HostingTarget) => Promise<HostingBindingResult>;
  onShowHost: (provider: HostingProviderId) => void;
  /** The name a connection's account goes by here, to tell apart two choices of the same site and account. */
  connectionName: (connectionId: string) => string | undefined;
}) {
  // Each host's answer, kept as it comes, so a slow host never holds up another's offer.
  const [found, setFound] = useState<{ key: string; by: Partial<Record<CloudHostingProviderId, HostingDetectedLink[]>> } | null>(null);
  const [checks, setChecks] = useState(0);
  // Read only for the project, way and connections it was asked for: an answer to an earlier ask is dropped.
  const key = `${opening ?? ''}\n${mode}\n${connectionsKey ?? ''}\n${checks}`;
  useEffect(() => {
    // What an earlier ask found is never shown meanwhile: coming back to a way of publishing, or to none chosen, asks again.
    setFound(opening && !bound && connectionsKey !== null ? { key, by: {} } : null);
    if (!opening || bound || connectionsKey === null) return;
    let here = true;
    const took = (provider: CloudHostingProviderId, links: HostingDetectedLink[]) =>
      here && setFound((f) => (f?.key === key ? { key, by: { ...f.by, [provider]: links } } : f));
    for (const provider of CLOUD_HOSTING_PROVIDERS)
      // A bridge that can't answer is no link found: Publish works as it did.
      void Promise.resolve()
        .then(() => api.project.hostingDetectLinks(mode, provider))
        .then((r) => took(provider, r?.ok === true && Array.isArray(r.links) ? r.links : []))
        .catch(() => took(provider, []));
    return () => void (here = false);
  }, [key, opening, mode, bound, connectionsKey]); // eslint-disable-line react-hooks/exhaustive-deps
  // In the order the files are looked for, whichever host answered first.
  const links =
    !bound && found?.key === key
      ? Object.values(found.by)
          .flat()
          .sort((a, b) => HOSTING_LINK_FILES.indexOf(a.hint.file) - HOSTING_LINK_FILES.indexOf(b.hint.file))
      : [];
  if (!links.length) return null;
  return (
    <div className="publish-links" data-testid="publish-links">
      {links.map((link) => (
        <LinkOffer
          // A new answer's choices start unchosen: one picked among the last answer's never carries over.
          key={`${key}\n${link.hint.file}\n${link.state}\n${link.targets.map((t) => `${t.connectionId}:${t.accountId}:${t.siteId}`).join(',')}`}
          link={link}
          mode={mode}
          disabled={disabled}
          onImport={onImport}
          onShowHost={onShowHost}
          onRecheck={() => setChecks((n) => n + 1)}
          connectionName={connectionName}
        />
      ))}
    </div>
  );
}
