/**
 * Who the target's live address is open to (#2815), said beside Publish before anything goes there: a Netlify site on a
 * new team is private to the team's members unless someone makes it public, and visitors would get Netlify's sign-in
 * page. Asked for the target shown (the panel is keyed by it, so another target starts afresh), again after each
 * publish's result, and on Check again. Made public at the host, where the link leads: never changed from here. Not
 * said of a Password protected website, nor where the version live there was published so (#2620): the host's sign-in
 * may be what keeps its visitors out.
 */
import { useEffect, useState } from 'react';
import { TriangleAlert } from 'lucide-react';
import { HOSTING_PROVIDER_LABELS, netlifyVisibilityUrl, type HostingBinding, type HostingVisitorAccess } from '@shared/hosting';
import { passwordProtected } from '@shared/site-visibility';
import { api, useStore } from '../store';
import { HostLink } from './HostPanelParts';

export function PublishVisitorAccess({
  binding,
  disabled,
  published
}: {
  binding: HostingBinding;
  disabled: boolean;
  /** The last publish's result shown: asked again when it changes. */ published?: string;
}) {
  const protectedSite = useStore((s) => passwordProtected(s.snapshot?.state.site));
  const [access, setAccess] = useState<HostingVisitorAccess | null>(null);
  // Check again: asked once more, the warning kept until the answer.
  const [asks, setAsks] = useState(0);
  const [checking, setChecking] = useState(false);
  const { id, mode, server } = binding;

  useEffect(() => {
    if (server) return;
    let current = true;
    setChecking(true);
    Promise.resolve()
      .then(() => api.project.hostingVisitorAccess(mode, id))
      .then((r) => {
        if (current && r?.ok === true) setAccess(r.access);
      })
      .catch(() => undefined)
      .finally(() => current && setChecking(false));
    return () => void (current = false);
  }, [id, mode, server, published, asks]);

  if (protectedSite || binding.receipt?.hostProtected || access !== 'team') return null;
  const host = HOSTING_PROVIDER_LABELS[binding.provider];
  return (
    <div className="publish-host-password publish-visitor-access" data-testid="publish-visitor-access">
      <p className="publish-host-unverified">
        <TriangleAlert aria-hidden />
        <span>
          <strong>
            Only members of your {host} team can see {binding.siteName}.
          </strong>{' '}
          Visitors get {host}’s sign-in page instead of the website. Make it public at {host}: in the site’s Who can see it settings, set
          Project visibility to public.
        </span>
      </p>
      <div className="host-connect-links">
        {binding.provider === 'netlify' && (
          <HostLink url={netlifyVisibilityUrl(binding.siteName)}>Open its visibility settings at Netlify</HostLink>
        )}
        <button
          type="button"
          className="btn"
          aria-disabled={disabled || checking || undefined}
          onClick={() => !disabled && !checking && setAsks((n) => n + 1)}
        >
          {checking ? 'Checking…' : 'Check again'}
        </button>
      </div>
    </div>
  );
}
