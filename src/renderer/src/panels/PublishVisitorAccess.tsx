/**
 * Who the target's live address is open to (#2815), said beside Publish before anything goes there: a Netlify site on a
 * new team is private to the team's members unless someone makes it public, and visitors would get Netlify's sign-in
 * page. Asked for the target shown (the panel is keyed by it, so another target starts afresh) and again after each
 * publish's result. Make it public opens it from here; the site's settings at Netlify are a link away, for a team whose
 * Owner must change it. Not said of a Password protected website (#2620): the host's sign-in keeps its visitors out.
 */
import { useEffect, useRef, useState } from 'react';
import { TriangleAlert } from 'lucide-react';
import { HOSTING_PROVIDER_LABELS, netlifyVisibilityUrl, type HostingBinding, type HostingVisitorAccess } from '@shared/hosting';
import { passwordProtected } from '@shared/site-visibility';
import { api, useStore } from '../store';
import { HostLink, HostProblem } from './HostPanelParts';

export function PublishVisitorAccess({ binding, disabled, published }: { binding: HostingBinding; disabled: boolean; /** The last publish's result shown: asked again when it changes. */ published?: string }) {
  const readOnly = useStore((s) => !!s.snapshot?.readOnly);
  const protectedSite = useStore((s) => passwordProtected(s.snapshot?.state.site));
  const [access, setAccess] = useState<HostingVisitorAccess | null>(null);
  const [opening, setOpening] = useState(false);
  const [opened, setOpened] = useState(false);
  const [problem, setProblem] = useState('');
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => void (mounted.current = false);
  }, []);
  const said = useRef<HTMLParagraphElement>(null);
  // Each Make it public asked: a read begun before one is older than its answer, and is dropped.
  const changes = useRef(0);
  const { id, mode, server } = binding;

  useEffect(() => {
    if (server) return;
    let current = true;
    const asked = changes.current;
    Promise.resolve()
      .then(() => api.project.hostingVisitorAccess(mode, id))
      .then((r) => {
        if (current && asked === changes.current && r?.ok === true) setAccess(r.access);
      })
      .catch(() => undefined);
    return () => void (current = false);
  }, [id, mode, server, published]);

  // Made public here: said where the button was, which takes the focus it had.
  useEffect(() => {
    if (opened) said.current?.focus();
  }, [opened]);

  const host = HOSTING_PROVIDER_LABELS[binding.provider];
  // Password protected now, or the version live there published so: the host's sign-in may be what keeps visitors out.
  if (protectedSite || binding.receipt?.hostProtected) return null;
  if (opened && access === 'public')
    return (
      <p className="publish-host-unverified publish-visitor-access" data-testid="publish-visitor-opened" role="status" tabIndex={-1} ref={said}>
        <span>
          {host} now lets anyone see {binding.siteName}.
        </span>
      </p>
    );
  if (access !== 'team') return null;
  const open = async () => {
    if (disabled || readOnly || opening) return;
    changes.current++;
    setOpening(true);
    setProblem('');
    try {
      const r = await api.project.hostingVisitorAccess(mode, id, true);
      if (!mounted.current) return;
      if (!r.ok) setProblem(r.message);
      // Only what the host says now clears the warning: a site it still keeps private, or says nothing of, stays said.
      else if (r.access === 'public') {
        setAccess('public');
        setOpened(true);
      } else setProblem(`${host} didn’t say that ${binding.siteName} is public now. Check its visibility settings at ${host}.`);
    } catch {
      if (mounted.current) setProblem(`${host} could not be asked. Try again.`);
    } finally {
      if (mounted.current) setOpening(false);
    }
  };
  return (
    <div className="publish-host-password publish-visitor-access" data-testid="publish-visitor-access">
      <p className="publish-host-unverified">
        <TriangleAlert aria-hidden />
        <span>
          <strong>Only members of your {host} team can see {binding.siteName}.</strong> Visitors get {host}’s sign-in page instead of the website. Make it public so anyone can visit it.
        </span>
      </p>
      <div className="host-connect-links">
        {!readOnly && (
          <button type="button" className="btn btn-sm" aria-disabled={disabled || opening || undefined} onClick={() => void open()}>
            {opening ? 'Making it public…' : 'Make it public'}
          </button>
        )}
        {binding.provider === 'netlify' && <HostLink url={netlifyVisibilityUrl(binding.siteName)}>Visibility settings at Netlify</HostLink>}
      </div>
      {problem && <HostProblem>{problem}</HostProblem>}
    </div>
  );
}
