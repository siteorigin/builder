/**
 * Insert's paste target for a section copied in Webflow's Designer (#5385): a field to paste into, saying where the
 * section goes. A paste adds it as one change with an Undo, and closes; one that can't be added says why in the field
 * and leaves it open to paste again. Its pictures are downloaded into Assets first (#5389), which Cancel calls off.
 */
import { useEffect, useId, useRef, useState } from 'react';
import { ClipboardPaste } from 'lucide-react';
import { whereText } from '@shared/insert-at';
import { Field, Modal } from '../components/ui';
import { BlockedNote, BlockedStatus, useProjectBlock } from '../components/BlockedNote';
import { useStore } from '../store';
import { pasteWebflow, webflowPlace } from '../lib/webflow-paste';
import { plural } from '../lib/storage';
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
  // How many pictures are being downloaded, while they are: Cancel calls that off, and nothing is added.
  const [images, setImages] = useState(0);
  const paste = useRef<AbortController | null>(null);
  const closeOwn = useCloseOwn();
  const uid = useId();
  // Closed by any means (Cancel, Escape, another dialog taking its place): a download under way is called off.
  useEffect(() => () => paste.current?.abort(), []);
  const close = () => {
    paste.current?.abort();
    closeOwn();
  };
  const take = async (text: string) => {
    if (busy || hold) return;
    if (!text.trim()) return setError(NOTHING);
    const job = new AbortController();
    paste.current = job;
    setBusy(true);
    setError('');
    const r = await pasteWebflow(text, { signal: job.signal, onImages: (n) => !job.signal.aborted && setImages(n) }).finally(() => {
      if (paste.current !== job) return;
      paste.current = null;
      setBusy(false);
      setImages(0);
    });
    if (job.signal.aborted) return;
    if (r.added) closeOwn();
    else if (r.error) setError(r.error);
  };
  const downloading = busy && images > 0;
  const status = downloading ? `Downloading ${plural(images, 'image', 'images')}` : 'Adding the section';
  const problem = error || (place.at ? '' : place.reason);
  return (
    <Modal
      title="Paste from Webflow"
      subtitle={place.at ? `Goes ${whereText(place.where)}` : undefined}
      icon={<Badge icon={<ClipboardPaste />} />}
      onClose={close}
      // While its pictures download, Cancel and Escape call the paste off; once it is being added, it is added.
      busy={busy && !downloading}
      opener={opener}
      describedBy={`${uid}-lead`}
      footer={
        <button className="btn" onClick={close} disabled={busy && !downloading}>
          Cancel
        </button>
      }
    >
      <BlockedStatus block={hold} lifted="You can paste it now." />
      {/* Said aloud too, since focus stays in the field. */}
      <FormStatus text={busy ? status : problem || undefined} />
      <div className="authoring-form">
        <p id={`${uid}-lead`} className="confirm-lead">
          In Webflow’s Designer, select a section or element and copy it, then paste it here. Its containers, headings, paragraphs and
          images come across as elements you can edit, with the layout, spacing, type, color, background, border and corner styles of their
          classes. Its images are downloaded into Assets. Embeds, symbols, interactions and the styles of combo classes and breakpoints are
          left out.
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
            placeholder={busy ? `${status}…` : 'Paste here'}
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
