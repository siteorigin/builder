/**
 * Copying a published address, the same way wherever Publish offers it (the dialog's receipt and preview, the toolbar's
 * popover): success said for a moment, a refusal said in view until the next copy, with what to do instead.
 */
import { CircleAlert } from 'lucide-react';
import { useCopyText } from '../components/ui';

export type AddressCopied = 'yes' | 'no' | null;

/** How the last copy went, and the copy. */
export const useCopyAddress = (): [AddressCopied, (url: string) => void] => useCopyText({ holdFailure: true });

/**
 * What the copy came to, as a status beside the buttons. `quietSuccess`: the button's own label already says Copied, so
 * success is only announced and the status takes no room until there is a refusal to show.
 */
export function CopiedAddress({ copied, quietSuccess = false }: { copied: AddressCopied; quietSuccess?: boolean }) {
  return (
    <span
      className={quietSuccess && copied !== 'no' ? 'sr-only' : `publish-receipt-copied${copied === 'no' ? ' is-failed' : ''}`}
      role="status"
    >
      {copied === 'yes' ? (
        'Copied to the clipboard.'
      ) : copied === 'no' ? (
        <>
          <CircleAlert aria-hidden /> Could not copy. Select the address and copy it.
        </>
      ) : (
        ''
      )}
    </span>
  );
}
