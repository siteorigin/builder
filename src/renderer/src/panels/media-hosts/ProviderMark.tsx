import { Database, Rabbit } from 'lucide-react';
import { HOST_MARK_PATHS } from '@shared/host-marks';
import type { MediaHostProvider } from '@shared/media-hosts';

/**
 * The mark of a media host's provider (#4644): Cloudflare's for R2, and a plain sign for Bunny Storage and S3-compatible
 * storage. Always decorative: the words beside it name the provider.
 */
export function ProviderMark({ provider, size = 16 }: { provider: MediaHostProvider; size?: number }) {
  if (provider === 'r2')
    return (
      <svg
        className="mh-mark"
        width={size}
        height={size}
        viewBox="0 0 24 24"
        fill="currentColor"
        focusable="false"
        aria-hidden="true"
        data-provider="r2"
      >
        <path d={HOST_MARK_PATHS.cloudflare} />
      </svg>
    );
  const Icon = provider === 'bunny' ? Rabbit : Database;
  return <Icon className="mh-mark" width={size} height={size} aria-hidden="true" data-provider={provider} />;
}
