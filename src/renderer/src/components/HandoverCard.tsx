/**
 * The welcome card for a handed-over project (#2406): the note its author left for whoever opens it next, shown once
 * on this computer when the project opens (useHandoverWelcome), and again whenever asked from Site settings' Project
 * group (#2897), where the note is kept. It
 * offers the three things a new owner most likely came to do: edit the site, connect an AI provider, and publish it to
 * where the note says it is published (#3070), or with no such place, export it.
 */
import { useEffect, useRef } from 'react';
import { Bot, Download, Handshake, PencilLine, Upload } from 'lucide-react';
import { handoverNote, handoverPublication } from '@shared/handover-note';
import { HOSTING_KIND_LABELS, HOSTING_PROVIDER_LABELS } from '@shared/hosting';
import { getState, setState, useStore } from '../store';
import { handoverCardOnOpen, markHandoverDocSeen } from '../lib/handover-seen';
import { isRemoteOpening } from '@shared/remote-snapshot';
import { openProjectSettings } from '../lib/site-settings';
import { Modal } from './ui';
import { Tooltip } from './Tooltip';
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
  const doc = useStore((s) => s.snapshot?.state.handover);
  const note = handoverNote(doc);
  const published = handoverPublication(doc);
  const present = !!note || !!published;
  const siteName = useStore((s) => s.snapshot?.state.site.name ?? '');
  const providers = useStore((s) => s.providers);
  const chosen = useStore((s) => s.settings?.ai.provider);
  // No AI card while AI features are off (#3385).
  const aiOn = useStore((s) => s.settings?.ai?.enabled !== false);
  const connected = !!providers.find((p) => p.id === chosen)?.configured;
  // Opened read-only (another window has it): nothing can be saved or exported from here, so those wait.
  const readOnly = useStore((s) => s.snapshot?.readOnly?.reason ?? null);
  // Seen once it is on screen, never before: a project left before its card showed (the window minimised meanwhile,
  // say) still greets its owner next time.
  useEffect(() => {
    if (!present) return;
    if (document.visibilityState !== 'hidden') {
      markHandoverDocSeen(doc);
      return;
    }
    const shown = () => {
      if (document.visibilityState === 'hidden') return;
      markHandoverDocSeen(doc);
      document.removeEventListener('visibilitychange', shown);
    };
    document.addEventListener('visibilitychange', shown);
    return () => document.removeEventListener('visibilitychange', shown);
  }, [doc, present]);
  const close = () => setState({ modal: null });
  // The note was cleared while the card was up (History, another window): nothing is left to show.
  useEffect(() => {
    if (!present) close();
  }, [present]);
  if (!present) return null;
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
        {note ? (
          <>
            <p className="handover-lead">A note left with this project:</p>
            <div id="handover-note" className="handover-note">
              {note}
            </div>
          </>
        ) : (
          <p className="handover-lead" id="handover-note">
            This project was handed over to you.
          </p>
        )}
        {published && (
          <div className="handover-published" data-testid="handover-published">
            <strong>Where the site is published</strong>
            <span>
              {HOSTING_PROVIDER_LABELS[published.provider]}
              {published.accountName ? `, account ${published.accountName}` : ''},{' '}
              {published.kind === 'site' ? 'site' : HOSTING_KIND_LABELS[published.kind]} {published.siteName}
              {published.url ? (
                <>
                  {' ('}
                  <bdi dir="ltr">{published.url}</bdi>
                  {')'}
                </>
              ) : null}
            </span>
            <span>
              {published.provider === 'web-server'
                ? 'To publish there, choose Publish, then Web server, and enter that server’s details.'
                : `To publish there rather than make a second site, choose Publish, connect ${HOSTING_PROVIDER_LABELS[published.provider]} and choose that site.`}
            </span>
          </div>
        )}
        {/* Where the note is kept (#2897): the card closes, and Site settings opens at it. */}
        <p className="handover-later">
          You’ll find it again in Site settings, under Project.{' '}
          <button type="button" className="link-btn handover-find" onClick={() => void openProjectSettings('handover')}>
            Show it there
          </button>
        </p>
        <div className="handover-actions" role="group" aria-label="Get started">
          <Tooltip state={readOnly ?? undefined}>
            <button
              className="action-card"
              disabled={!!readOnly}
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
          </Tooltip>
          {aiOn && (
            <button className="action-card" onClick={() => setState({ modal: { kind: 'settings', tab: 'ai' } })}>
              <span className="ico">
                <Bot size={18} aria-hidden="true" />
              </span>
              <span className="grow">
                <strong>{connected ? 'AI provider settings' : 'Connect an AI provider'}</strong>
                <span>{connected ? 'The AI assistant is ready to use' : 'To make changes by asking the AI assistant'}</span>
              </span>
            </button>
          )}
          <Tooltip state={readOnly ?? undefined}>
            {published ? (
              // Where the note says the site is published (#3070): Publish to web, where that site is chosen, not Export files.
              <button className="action-card" disabled={!!readOnly} onClick={() => setState({ modal: { kind: 'export', tab: 'publish' } })}>
                <span className="ico">
                  <Upload size={18} aria-hidden="true" />
                </span>
                <span className="grow">
                  <strong>Publish</strong>
                  <span>
                    To <bdi dir="ltr">{published.url ?? published.siteName}</bdi>
                  </span>
                </span>
              </button>
            ) : (
              <button className="action-card" disabled={!!readOnly} onClick={() => setState({ modal: { kind: 'export' } })}>
                <span className="ico">
                  <Download size={18} aria-hidden="true" />
                </span>
                <span className="grow">
                  <strong>Export the site</strong>
                  <span>To publish your changes</span>
                </span>
              </button>
            )}
          </Tooltip>
        </div>
      </div>
    </Modal>
  );
}
