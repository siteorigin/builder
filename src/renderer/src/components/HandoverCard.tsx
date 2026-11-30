/**
 * The welcome card for a handed-over project (#2406): the note its author left for whoever opens it next, shown once
 * on this computer when the project opens (useHandoverWelcome), and again whenever asked from the Project panel. It
 * offers the three things a new owner most likely came to do: edit the site, connect an AI provider, export it.
 */
import { useEffect, useRef } from 'react';
import { Bot, Download, Handshake, PencilLine } from 'lucide-react';
import { handoverNote } from '@shared/handover-note';
import { getState, setState, useStore } from '../store';
import { handoverCardOnOpen, markHandoverSeen } from '../lib/handover-seen';
import { isRemoteOpening } from '../lib/remote-snapshot';
import { Modal } from './ui';
import './HandoverCard.css';

/**
 * Offer each opening's welcome card once (Editor): as the project arrives, or, when a dialog was up then (one opened
 * while it was on its way), once that has closed. A card not shown before the project closes still greets next time.
 */
export function useHandoverWelcome(): void {
  const opening = useStore((s) => s.snapshot?.workspaceKey);
  // Free of every dialog the store keeps: the editor's, Join live session, and why a project was not opened.
  const free = useStore((s) => !s.modal && !s.joinOpen && !s.damagedProject);
  const offered = useRef<string | null>(null);
  useEffect(() => {
    if (!opening || !free || offered.current === opening) return;
    offered.current = opening;
    const snap = getState().snapshot;
    const card = snap ? handoverCardOnOpen(snap, { remote: isRemoteOpening(snap.workspaceKey), dialogOpen: false }) : null;
    if (card) setState({ modal: card });
  }, [opening, free]);
}

export function HandoverCard() {
  const note = useStore((s) => handoverNote(s.snapshot?.state.handover));
  const siteName = useStore((s) => s.snapshot?.state.site.name ?? '');
  const providers = useStore((s) => s.providers);
  const chosen = useStore((s) => s.settings?.ai.provider);
  const connected = !!providers.find((p) => p.id === chosen)?.configured;
  // Opened read-only (another window has it): nothing can be saved or exported from here, so those wait.
  const readOnly = useStore((s) => s.snapshot?.readOnly?.reason ?? null);
  // Seen once it is on screen, never before: a project left before its card showed (the window minimised meanwhile,
  // say) still greets its owner next time.
  useEffect(() => {
    if (!note) return;
    if (document.visibilityState !== 'hidden') {
      markHandoverSeen(note);
      return;
    }
    const shown = () => {
      if (document.visibilityState === 'hidden') return;
      markHandoverSeen(note);
      document.removeEventListener('visibilitychange', shown);
    };
    document.addEventListener('visibilitychange', shown);
    return () => document.removeEventListener('visibilitychange', shown);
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
            disabled={!!readOnly}
            title={readOnly ?? undefined}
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
          <button className="action-card" disabled={!!readOnly} title={readOnly ?? undefined} onClick={() => setState({ modal: { kind: 'export' } })}>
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
