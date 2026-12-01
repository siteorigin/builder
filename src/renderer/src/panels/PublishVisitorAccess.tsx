/**
 * Who the target's live address is open to (#2815), said beside Publish before anything goes there: a Netlify site on a
 * new team is private to the team's members unless someone makes it public, and visitors would get Netlify's sign-in
 * page. Asked once for each target shown; Make it public opens it from here.
 */
import { useEffect, useState } from 'react';
import { TriangleAlert } from 'lucide-react';
import { HOSTING_PROVIDER_LABELS, type HostingBinding, type HostingVisitorAccess } from '@shared/hosting';
import { api } from '../store';
import { HostProblem } from './HostPanelParts';

export function PublishVisitorAccess({ binding, disabled }: { binding: HostingBinding; disabled: boolean }) {
  // What the host said, for the target it was asked about: another target shown since is asked about afresh.
  const [said, setSaid] = useState<{ bindingId: string; access: HostingVisitorAccess } | null>(null);
  const [opening, setOpening] = useState(false);
  const [problem, setProblem] = useState('');
  const { id, mode, server } = binding;

  useEffect(() => {
    setProblem('');
    if (server) return;
    let current = true;
    Promise.resolve()
      .then(() => api.project.hostingVisitorAccess(mode, id))
      .then((r) => {
        if (current && r?.ok) setSaid({ bindingId: id, access: r.access });
      })
      .catch(() => undefined);
    return () => void (current = false);
  }, [id, mode, server]);

  if (said?.bindingId !== id || said.access !== 'team') return null;
  const host = HOSTING_PROVIDER_LABELS[binding.provider];
  const open = async () => {
    if (disabled || opening) return;
    setOpening(true);
    setProblem('');
    try {
      const r = await api.project.hostingVisitorAccess(mode, id, true);
      if (!r.ok) setProblem(r.message);
      else setSaid({ bindingId: id, access: r.access });
    } catch {
      setProblem(`${host} could not be asked. Try again.`);
    } finally {
      setOpening(false);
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
      <div>
        <button type="button" className="btn btn-sm" aria-disabled={disabled || opening || undefined} onClick={() => void open()}>
          {opening ? 'Making it public…' : 'Make it public'}
        </button>
      </div>
      {problem && <HostProblem>{problem}</HostProblem>}
    </div>
  );
}
