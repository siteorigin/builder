/**
 * The welcome card for a handed-over project (#2406): the note its author left for whoever opens it next, shown once
 * on this computer when the project opens (App.openSnapshot), and again whenever asked from the Project panel. It
 * offers the three things a new owner most likely came to do: edit the site, connect an AI provider, export it.
 */
import { useEffect } from 'react';
import { Bot, Download, Handshake, PencilLine } from 'lucide-react';
import { handoverNote } from '@shared/handover-note';
import { setState, useStore } from '../store';
import { markHandoverSeen } from '../lib/handover-seen';
import { Modal } from './ui';
import './HandoverCard.css';

export function HandoverCard() {
  const note = useStore((s) => handoverNote(s.snapshot?.state.handover));
  const siteName = useStore((s) => s.snapshot?.state.site.name ?? '');
  const providers = useStore((s) => s.providers);
  const chosen = useStore((s) => s.settings?.ai.provider);
  const connected = !!providers.find((p) => p.id === chosen)?.configured;
  // Seen once it is on screen, never before: a project left before its card showed still greets its owner next time.
  useEffect(() => {
    if (note) markHandoverSeen(note);
  }, [note]);
  const close = () => setState({ modal: null });
  // The note was cleared while the card was up (History, another window): nothing is left to show.
  useEffect(() => {
    if (!note) close();
  }, [note]);
  if (!note) return null;
  return (
    <Modal
      title={siteName ? `Welcome to ${siteName}` : 'Welcome to your website'}
      icon={<Handshake aria-hidden="true" />}
      describedBy="handover-note"
      onClose={close}
      footer={
        <>
          <span className="grow" />
          <button className="btn btn-primary" data-autofocus onClick={close}>
            Close
          </button>
        </>
      }
    >
      <div className="handover-card">
        <p className="handover-lead">A note left with this project:</p>
        <div id="handover-note" className="handover-note">
          {note}
        </div>
        <p className="handover-later">You’ll find it again under Project, in the panel on the right.</p>
        <div className="handover-actions" role="group" aria-label="Get started">
          <button
            className="action-card"
            onClick={() => {
              // The page and its sections in view, the Inspector beside them rather than an AI not yet set up.
              setState({ modal: null, mode: 'edit', leftTab: 'pages', rightTab: 'inspect', dockOpen: true });
            }}
          >
            <span className="ico">
              <PencilLine size={18} aria-hidden="true" />
            </span>
            <span className="grow">
              <strong>Start editing</strong>
              <span>Click any text or picture on the page to change it</span>
            </span>
          </button>
          <button className="action-card" onClick={() => setState({ modal: { kind: 'settings', tab: 'ai' } })}>
            <span className="ico">
              <Bot size={18} aria-hidden="true" />
            </span>
            <span className="grow">
              <strong>{connected ? 'AI provider settings' : 'Connect an AI provider'}</strong>
              <span>{connected ? 'The AI assistant is ready to use' : 'To make changes by asking the AI assistant'}</span>
            </span>
          </button>
          <button className="action-card" onClick={() => setState({ modal: { kind: 'export' } })}>
            <span className="ico">
              <Download size={18} aria-hidden="true" />
            </span>
            <span className="grow">
              <strong>Export the site</strong>
              <span>To publish your changes</span>
            </span>
          </button>
        </div>
      </div>
    </Modal>
  );
}
