/**
 * A project opened in another folder than the one its publishing targets were chosen in (#2654): moved, renamed, or
 * copied outside the app. The targets are kept for the folder they were chosen in, so the project publishes nowhere
 * until its author says so. Asked once per opening of a project this computer can write: keep publishing there (the
 * expected answer for a move), or choose a new target (the expected one for a copy, whose original still publishes
 * there). Nothing is rebound without a yes; a question left unanswered asks again the next time the project opens.
 */
import { useEffect, useRef, useState } from 'react';
import { HOSTING_PROVIDER_LABELS, type FormerPublishing } from '@shared/hosting';
import { api, confirmDialog, getState, setState, toast, useStore, withdrawConfirm, type ConfirmRequest } from '../store';
import { isRemoteOpening } from '@shared/remote-snapshot';

const KEY = 'publishing-recovery';

/** A repository's address as the author knows it: its host and path, without the scheme. */
const repository = (url: string) => url.replace(/^https:\/\//, '');

/** Where the project published to, in words: its site at a host, its Git repository's branch, or both. */
export function formerTargetsText(f: FormerPublishing): string {
  const parts: string[] = [];
  if (f.host) parts.push(`${f.host.siteName} on ${HOSTING_PROVIDER_LABELS[f.host.provider]}`);
  if (f.git) parts.push(`the branch “${f.git.branch}” of ${repository(f.git.url)}`);
  return parts.join(', and to ');
}

/** The question for `f`: a move or rename expects a yes; a copy expects a new target. */
export function formerPublishingQuestion(f: FormerPublishing): Omit<ConfirmRequest, 'resolve' | 'id'> {
  const targets = formerTargetsText(f);
  const both = !!f.host && !!f.git;
  if (f.copy)
    return {
      title: 'This project is a copy',
      body: `This is a copy of a project that published to ${targets}, and the original is still there. Publish this copy there as well?`,
      confirmLabel: both ? 'Use the same targets' : 'Use the same target',
      cancelLabel: 'Choose a new target',
      tone: 'caution',
      icon: 'web',
      details: [
        { kind: 'risk', text: 'Publishing from the copy and from the original each replaces what the other put there.' },
        { kind: 'keep', text: 'The original keeps its targets. Nothing is published until you publish.' }
      ],
      key: KEY
    };
  return {
    title: 'Keep publishing there?',
    body: `This project published to ${targets}. It was in another folder then. Keep publishing there?`,
    confirmLabel: 'Keep publishing there',
    cancelLabel: 'Choose a new target',
    confirmFirst: true,
    icon: 'web',
    key: KEY
  };
}

/** Free of every dialog the store keeps: the editor's, Join live session, and why a project was not opened. */
const isFree = (s: ReturnType<typeof getState>) => !s.modal && !s.joinOpen && !s.damagedProject;

/** Ask about `f` for `opening`, and act on the answer. `again`: asked once more, after what was shown changed. */
async function ask(opening: string, f: FormerPublishing, again = false): Promise<void> {
  const still = () => getState().snapshot?.workspaceKey === opening;
  const answer = await confirmDialog(formerPublishingQuestion(f));
  if (!still()) return;
  if (answer === false) {
    // Never in place of, or beside, a dialog opened meanwhile.
    if (isFree(getState())) setState({ modal: { kind: 'export', tab: 'publish' } });
    return;
  }
  if (answer !== true) return;
  const r = await api.project
    .publishingAdopt({ opening, copy: f.copy, host: f.host?.bindingId ?? null, git: f.git?.bindingId ?? null })
    .catch(() => null);
  if (!still()) return;
  if (r?.ok) {
    toast(`This project publishes to ${formerTargetsText(f)} from this folder now.`, 'success');
    return;
  }
  // What the author was shown changed meanwhile (the old folder is back, say): asked about what there is now, once.
  if (r?.code === 'not-bound' && !again) {
    const now = await api.project.publishingFormer().catch(() => null);
    if (!still()) return;
    // Asked again only with nothing else on screen: otherwise the next opening asks.
    if (now?.ok && now.former && isFree(getState())) return ask(opening, now.former, true);
  }
  toast(r?.message ?? 'Where this project publishes to could not be kept.', 'error');
}

/**
 * Ask about the targets `opening` published to from another folder, if it has any, and act on the answer. 'busy' when
 * a dialog opened while they were read (the handover welcome card, say): nothing was asked, so ask again once it closes.
 */
export async function offerFormerPublishing(opening: string): Promise<'busy' | void> {
  const r = await api.project.publishingFormer().catch(() => null);
  if (getState().snapshot?.workspaceKey !== opening || !r?.ok || !r.former) return;
  if (!isFree(getState())) return 'busy';
  await ask(opening, r.former);
}

/**
 * Offer each opening's former publishing targets once (Editor), as useHandoverWelcome offers its card: as the project
 * arrives, or once a dialog up then has closed. Never for a project open read-only or another computer's.
 */
export function usePublishingRecovery(): void {
  const opening = useStore((s) => s.snapshot?.workspaceKey);
  const writable = useStore((s) => !!s.snapshot && !s.snapshot.readOnly);
  const free = useStore(isFree);
  const asked = useRef<string | null>(null);
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    if (!opening || !writable || !free || asked.current === opening || isRemoteOpening(opening)) return;
    asked.current = opening;
    void offerFormerPublishing(opening).then((busy) => {
      // Asked again once the dialog that came first has closed (the next run of this effect), or now if it already has.
      if (!busy || asked.current !== opening) return;
      asked.current = null;
      if (isFree(getState()) && getState().snapshot?.workspaceKey === opening) setRetry((n) => n + 1);
    });
  }, [opening, writable, free, retry]);
  // A question for a project no longer open is taken back.
  useEffect(() => () => withdrawConfirm(KEY), [opening]);
}
