/**
 * A static site's preview (#3882), under its target in the Publish dialog: the website published to the host at an
 * address of its own, for the author to check or share for sign-off, while the live site stays as it is. The preview
 * the target keeps is shown with its address, to open or copy; publishing it live builds the project again and goes
 * ahead only when that is the very website previewed; discarding it removes it at the host.
 */
import { useId, useState } from 'react';
import { Copy, ExternalLink, QrCode as QrCodeIcon } from 'lucide-react';
import type { HostingBinding } from '@shared/hosting';
import { api } from '../store';
import { QrCode } from '../components/QrCode';
import { CopiedAddress, useCopyAddress } from './CopyAddress';

/** When a preview was made, as the card (and Share, #6991) says it. */
export function madeOn(iso: string): string {
  const at = new Date(iso);
  return Number.isNaN(at.getTime()) ? '' : at.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
}

/** Said wherever a Vercel preview's address is offered (#3882, #6991): who can open it may be limited at Vercel. */
export const VERCEL_PREVIEW_SIGN_IN =
  'Vercel may ask visitors to sign in before they see a preview, under the project’s Deployment Protection. To share it with someone without a Vercel account, use Share on the deployment at Vercel.';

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
  const [copied, copy] = useCopyAddress();
  // The code is shown for one preview only (#6990): a replaced or discarded preview starts hidden, so a code never outlives its address.
  const qrId = useId();
  const [qrFor, setQrFor] = useState<string | null>(null);
  // Hidden as soon as the preview is being discarded, whatever the host answers.
  const qr = !!preview && qrFor === preview.deployId && !discarding;
  const off = disabled || discarding;
  const newOff = off || protectedSite || protectedPages;
  const discardOff = discardDisabled || discarding;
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
              {VERCEL_PREVIEW_SIGN_IN}
            </span>
          )}
          <span className="publish-receipt-actions">
            <button
              data-external-link
              type="button"
              className="btn"
              aria-describedby={urlId}
              onClick={() => void api.app.openExternal(preview.url)}
            >
              <ExternalLink size={13} aria-hidden /> Open preview
            </button>
            <button type="button" className="btn" aria-describedby={urlId} onClick={() => copy(preview.url)}>
              <Copy size={13} aria-hidden /> Copy address
            </button>
            <button
              type="button"
              className="btn"
              data-testid="publish-preview-qr-toggle"
              aria-expanded={qr}
              aria-controls={qrId}
              aria-describedby={urlId}
              onClick={() => setQrFor(qr ? null : preview.deployId)}
            >
              <QrCodeIcon size={13} aria-hidden /> {qr ? 'Hide QR code' : 'Show QR code'}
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
            <CopiedAddress copied={copied} />
          </span>
          <span id={qrId} className="publish-preview-qr" hidden={!qr}>
            {qr && (
              <>
                <QrCode text={preview.url} label={`QR code for the preview at ${preview.url}`} testId="publish-preview-qr" />
                <span className="faint">Opens this preview, not the live site. It is made on this computer.</span>
              </>
            )}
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
