/**
 * A static site's preview (#3882), under its target in the Publish dialog: the website published to the host at an
 * address of its own, for the author to check or share for sign-off, while the live site stays as it is. The preview
 * the target keeps is shown with its address, to open or copy; publishing it live builds the project again and goes
 * ahead only when that is the very website previewed; discarding it removes it at the host.
 */
import { useId, useState } from 'react';
import { Copy, ExternalLink } from 'lucide-react';
import type { HostingBinding } from '@shared/hosting';
import { api } from '../store';

/** When a preview was made, as the card says it. */
function madeOn(iso: string): string {
  const at = new Date(iso);
  return Number.isNaN(at.getTime()) ? '' : at.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
}

export function PublishPreview({
  binding,
  host,
  disabled,
  discardDisabled,
  protectedSite,
  protectedPages = false,
  discarding,
  onPreview,
  onPromote,
  onDiscard
}: {
  binding: HostingBinding;
  /** The host by name, as the card says it. */
  host: string;
  /** Publishing can't start now (another under way, the target changing, a setting to settle first). */
  disabled: boolean;
  /** Discarding can't start now (the target changing, another publish under way). */
  discardDisabled: boolean;
  /** Password protected: no preview is made of it. */
  protectedSite: boolean;
  /** Password protected pages on a Cloudflare Pages project (#5516): no preview is made of it either. */
  protectedPages?: boolean;
  discarding: boolean;
  onPreview(): void;
  onPromote(deployId: string): void;
  onDiscard(deployId: string): void;
}) {
  const urlId = useId();
  const noteId = useId();
  const preview = binding.preview;
  const [copied, setCopied] = useState<{ url: string; ok: boolean } | null>(null);
  const copy = async (url: string) => {
    try {
      await navigator.clipboard.writeText(url);
      setCopied({ url, ok: true });
    } catch {
      setCopied({ url, ok: false });
    }
  };
  const off = disabled || discarding;
  const newOff = off || protectedSite || protectedPages;
  const discardOff = discardDisabled || discarding;
  const said = copied && preview && copied.url === preview.url ? copied : null;
  return (
    <div className="publish-preview" data-testid="publish-preview">
      {preview ? (
        <div className="publish-receipt is-quiet" data-testid="publish-preview-card">
          <strong className="publish-receipt-title">Preview</strong>
          <span className="publish-receipt-line" id={noteId}>
            Published {madeOn(preview.createdAt)}. The live site doesn’t show it until you publish it live.
          </span>
          <span className="publish-receipt-url" id={urlId} data-testid="publish-preview-url">
            <bdi dir="ltr">{preview.url}</bdi>
          </span>
          {binding.provider === 'vercel' && (
            <span className="faint" data-testid="publish-preview-vercel">
              Vercel may ask visitors to sign in before they see a preview, under the project’s Deployment Protection. To share it with
              someone without a Vercel account, use Share on the deployment at Vercel.
            </span>
          )}
          <span className="publish-receipt-actions">
            <button type="button" className="btn" aria-describedby={urlId} onClick={() => void api.app.openExternal(preview.url)}>
              <ExternalLink size={13} aria-hidden /> Open preview
            </button>
            <button type="button" className="btn" aria-describedby={urlId} onClick={() => void copy(preview.url)}>
              <Copy size={13} aria-hidden /> Copy address
            </button>
            <button
              type="button"
              className="btn"
              data-testid="publish-preview-promote"
              aria-describedby={noteId}
              aria-disabled={off || undefined}
              onClick={() => !off && onPromote(preview.deployId)}
            >
              Publish preview live
            </button>
            <button
              type="button"
              className="btn"
              data-testid="publish-preview-again"
              aria-disabled={newOff || undefined}
              onClick={() => !newOff && onPreview()}
            >
              New preview
            </button>
            <button
              type="button"
              className="btn"
              data-testid="publish-preview-discard"
              aria-disabled={discardOff || undefined}
              onClick={() => !discardOff && onDiscard(preview.deployId)}
            >
              {discarding ? 'Discarding…' : 'Discard preview'}
            </button>
            <span className="faint publish-receipt-copied" role="status">
              {said ? (said.ok ? 'Copied to the clipboard.' : 'Could not copy. Select the address and copy it.') : ''}
            </span>
          </span>
        </div>
      ) : (
        <p className="publish-preview-offer" data-testid="publish-preview-offer">
          <span id={noteId}>
            Publish a preview to check the website at an address of its own on {host}, or share it for sign-off, before it goes live.
          </span>
          <button
            type="button"
            className="btn"
            data-testid="publish-preview-go"
            aria-describedby={noteId}
            aria-disabled={newOff || undefined}
            onClick={() => !newOff && onPreview()}
          >
            Publish preview
          </button>
        </p>
      )}
      {(protectedSite || protectedPages) && (
        <p className="faint" data-testid="publish-preview-protected">
          {protectedSite
            ? 'A Password protected website can’t be published as a preview.'
            : 'A website with password protected pages can’t be published as a preview on Cloudflare Pages.'}
        </p>
      )}
    </div>
  );
}
