/** What choosing a host costs (#2663): its free plan in a line, with the host's page of its plans, and a free account there. */
import { ExternalLink } from 'lucide-react';
import { HOSTING_FREE_PLANS, HOSTING_PROVIDER_LABELS, RECOMMENDED_STATIC_HOST, type CloudHostingProviderId, type HostingProviderId } from '@shared/hosting';
import { api } from '../store';

export function HostPlan({ provider, recommend = true }: { provider: HostingProviderId; /** The recommendation applies: a static site is going out. */ recommend?: boolean }) {
  // The author's own web server (#2659): hosting they already pay for, with no plan of Builder's to choose.
  if (provider === 'web-server')
    return (
      <p className="host-plan" data-testid="host-plan">
        <span>Use the web hosting you already have, such as cPanel. SiteOrigin Builder uploads the website into one folder and only ever deletes files it put there.</span>
      </p>
    );
  const { line, plansUrl } = HOSTING_FREE_PLANS[provider];
  return (
    <p className="host-plan" data-testid="host-plan">
      {recommend && provider === RECOMMENDED_STATIC_HOST && <strong className="host-plan-recommended">Recommended for static sites</strong>}
      <span>{line}</span>
      <button type="button" className="link-btn host-plan-link" onClick={() => void api.app.openExternal(plansUrl)}>
        See {HOSTING_PROVIDER_LABELS[provider]}’s plans <ExternalLink size={12} aria-hidden />
      </button>
    </p>
  );
}

/** Beside a host's connect step, for someone with no account there yet. */
export function HostSignUp({ provider }: { provider: CloudHostingProviderId }) {
  return (
    <button type="button" className="link-btn host-plan-link" onClick={() => void api.app.openExternal(HOSTING_FREE_PLANS[provider].signUpUrl)}>
      Create a free {HOSTING_PROVIDER_LABELS[provider]} account <ExternalLink size={12} aria-hidden />
    </button>
  );
}
