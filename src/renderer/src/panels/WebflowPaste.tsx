/**
 * Insert's paste target for a section copied in Webflow's Designer (#5385): a field to paste into, saying where the
 * section goes. A paste adds it at once, as one change with an Undo, and closes; one that can't be added says why in
 * the field and leaves it open to paste again.
 */
import { useId, useState } from 'react';
import { ClipboardPaste } from 'lucide-react';
import { whereText } from '@shared/insert-at';
import { Field, Modal } from '../components/ui';
import { BlockedNote, BlockedStatus, useProjectBlock } from '../components/BlockedNote';
import { useStore } from '../store';
import { pasteWebflow, webflowPlace } from '../lib/webflow-paste';
import { Badge, FormStatus, useCloseOwn } from './Dialogs';

/** What the field says when a paste brings no text at all. */
const NOTHING = 'There was nothing to paste. Copy a section in Webflow’s Designer, then paste it here.';

export function WebflowPasteModal({ opener }: { opener?: HTMLElement | null }) {
  const snap = useStore((s) => s.snapshot);
  // Read so where it goes follows the selection, the page or layout, Component Studio and a slot picked for Insert.
  useStore((s) => s.selection);
  useStore((s) => s.slotTarget);
  useStore((s) => s.pageId);
  useStore((s) => s.templateMode);
  useStore((s) => s.definitionMode);
  const place = webflowPlace(snap);
  // Read-only or the AI at work holds the paste: the field stays, with why under it.
  const hold = useProjectBlock('paste it');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const close = useCloseOwn();
  const uid = useId();
  const take = async (text: string) => {
    if (busy || hold) return;
    if (!text.trim()) return setError(NOTHING);
    setBusy(true);
    setError('');
    const r = await pasteWebflow(text).finally(() => setBusy(false));
    if (r.added) close();
    else if (r.error) setError(r.error);
  };
  const problem = error || (place.at ? '' : place.reason);
  return (
    <Modal
      title="Paste from Webflow"
      subtitle={place.at ? `Goes ${whereText(place.where)}` : undefined}
      icon={<Badge icon={<ClipboardPaste />} />}
      onClose={close}
      busy={busy}
      opener={opener}
      describedBy={`${uid}-lead`}
      footer={
        <button className="btn" onClick={close} disabled={busy}>
          Cancel
        </button>
      }
    >
      <BlockedStatus block={hold} lifted="You can paste it now." />
      {/* Said aloud too, since focus stays in the field. */}
      <FormStatus text={busy ? 'Adding the section' : problem || undefined} />
      <div className="authoring-form">
        <p id={`${uid}-lead`} className="confirm-lead">
          In Webflow’s Designer, select a section or element and copy it, then paste it here. Its containers, headings and paragraphs come
          across as elements you can edit. Its styles, images, embeds, symbols and interactions are left out.
        </p>
        <Field label="Paste from Webflow’s Designer" error={problem || undefined}>
          <textarea
            className="textarea"
            data-testid="webflow-paste-target"
            autoFocus
            rows={3}
            spellCheck={false}
            readOnly={busy}
            value=""
            placeholder={busy ? 'Adding the section…' : 'Paste here'}
            aria-invalid={!!problem || undefined}
            aria-describedby={hold ? `${uid}-held` : undefined}
            // What is typed is never kept: only a paste is read.
            onChange={() => undefined}
            onPaste={(e) => {
              e.preventDefault();
              // Designer puts its payload on the clipboard as JSON; shared as text, it is read the same way.
              const data = e.clipboardData;
              void take(data.getData('application/json') || data.getData('text/plain'));
            }}
          />
        </Field>
        {hold && <BlockedNote block={hold} id={`${uid}-held`} live={false} />}
      </div>
    </Modal>
  );
}
