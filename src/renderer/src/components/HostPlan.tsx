/** What choosing a host costs (#2663): its free plan in a line, with the host's page of its plans, and a free account there. */
import { ExternalLink } from 'lucide-react';
import {
  HOSTING_FREE_PLANS,
  HOSTING_PROVIDER_LABELS,
  RECOMMENDED_HOST_NOTE,
  hostingPlanLine,
  hostingReadyLine,
  type CloudHostingProviderId,
  type HostingProviderId,
  type HostingPublishMode
} from '@shared/hosting';
import { api } from '../store';

export function HostPlan({
  provider,
  mode,
  recommended = false,
  brief = false,
  id
}: {
  provider: HostingProviderId;
  /** How the site publishes: a host's free plan can say something different for a site with a server. */ mode: HostingPublishMode;
  /** It is the host recommended for the way this site publishes: said first, so its plan reads as the reason (#4003). */ recommended?: boolean;
  /** The plan as a reminder once the host is chosen (hostingReadyLine): Publish's ready card. */ brief?: boolean;
  /** The plan's words, for the control they describe (Publish, on the ready card). */ id?: string;
}) {
  // The author's own web server (#2659): hosting they already pay for, with no plan of Builder's to choose.
  if (provider === 'web-server')
    return (
      <p className="host-plan" data-testid="host-plan">
        <span id={id}>
          Use the web hosting you already have, such as cPanel. SiteOrigin Builder uploads the website into one folder and only ever deletes
          files it put there.
        </span>
      </p>
    );
  const { plansUrl } = HOSTING_FREE_PLANS[provider];
  return (
    <p className="host-plan" data-testid={brief ? 'host-plan-brief' : 'host-plan'}>
      <span id={id}>
        {recommended && `${RECOMMENDED_HOST_NOTE} `}
        {brief ? hostingReadyLine(provider, mode) : hostingPlanLine(provider, mode)}
      </span>
      <button type="button" className="link-btn host-plan-link" onClick={() => void api.app.openExternal(plansUrl)}>
        See {HOSTING_PROVIDER_LABELS[provider]}’s plans <ExternalLink size={12} aria-hidden />
      </button>
    </p>
  );
}

/** Beside a host's connect step, for someone with no account there yet. */
export function HostSignUp({ provider }: { provider: CloudHostingProviderId }) {
  return (
    <button
      type="button"
      className="link-btn host-plan-link"
      onClick={() => void api.app.openExternal(HOSTING_FREE_PLANS[provider].signUpUrl)}
    >
      Create a free {HOSTING_PROVIDER_LABELS[provider]} account <ExternalLink size={12} aria-hidden />
    </button>
  );
}
