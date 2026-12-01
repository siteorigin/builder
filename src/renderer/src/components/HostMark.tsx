import type { HostingProviderId } from '@shared/hosting';
import { HOSTING_PROVIDER_LABELS } from '@shared/hosting';
import { HOST_MARK_PATHS } from '@shared/host-marks';

/**
 * A host's mark, named for assistive technology by the host's name unless `decorative` (when text beside it already
 * names the host). Null for a host with no mark.
 */
export function HostMark({ provider, size = 20, decorative = false, className }: { provider: HostingProviderId; size?: number; decorative?: boolean; className?: string }) {
  const d = HOST_MARK_PATHS[provider];
  if (!d) return null;
  const label = `${HOSTING_PROVIDER_LABELS[provider]} logo`;
  return (
    <svg className={['host-mark', className].filter(Boolean).join(' ')} width={size} height={size} viewBox="0 0 24 24" fill="currentColor" focusable="false" data-host-mark={provider} {...(decorative ? { 'aria-hidden': true } : { role: 'img', 'aria-label': label })}>
      {!decorative && <title>{label}</title>}
      <path d={d} />
    </svg>
  );
}
