/**
 * The cPanel Setup Node.js App step, for a site with a server on the author's own web server where Builder can't set
 * the app up itself (#3343): over FTPS, or an SFTP account that can't run commands, the author makes the app once in
 * cPanel, and Builder publishes to it from then on. Every field of cPanel's form is given the value this site needs,
 * each with its own Copy button: the web server form shows them as the app's folder and address are typed (cPanel
 * makes the app's folder, which Test and connect then looks for), and the saved target's card shows them until the
 * author says the app is set up, which the next publish waits for. Once a publish's check finds no app answering at
 * the site's address, the card shows them again, to check the step.
 *
 * Over SFTP with a shell where Node.js apps are *unavailable*, a site with a server can't go there at all: the form
 * and the card say why instead (webServerNodeUnavailableMessage).
 */
import { useEffect, useId, useRef, useState } from 'react';
import { Check, TriangleAlert } from 'lucide-react';
import type { HostingBinding, HostingSmoke } from '@shared/hosting';
import {
  webServerAppAwaitsSetup,
  webServerAppNotAnswering,
  webServerAppSetupKey,
  webServerAppSetupValues,
  webServerNodeUnavailableMessage,
  type WebServerAppSetupValues
} from '@shared/web-server-app';
import { CopyText } from '../components/CopyText';
import { targetChanges } from '../lib/hosting-run';
import { Disclosure } from '../components/Disclosure';
import { HostProblem } from './HostPanelParts';
import { api, getState } from '../store';
import './WebServerPanel.css';

/** One field of cPanel's form, as the guide shows it. */
interface Row {
  label: string;
  /** What is copied: the value as it is typed in cPanel. Empty: the field is left empty. */
  value: string;
  /** What the value is shown as, when it says more than the value alone. */
  shown?: string;
  /** How cPanel takes it, when it isn't typed. */
  hint?: string;
}

/** The fields of cPanel's Setup Node.js App form, in its order, with this site's value for each. */
export function setupRows(v: WebServerAppSetupValues): Row[] {
  return [
    { label: 'Node.js version', value: v.minNode, shown: `${v.minNode} or newer`, hint: 'Choose it, or a newer one, from the list.' },
    { label: 'Application mode', value: v.mode, hint: 'Choose it from the list.' },
    { label: 'Application root', value: v.root },
    { label: 'Application URL', value: v.domain, hint: 'Choose the domain from the list.' },
    {
      label: 'Application URL path',
      value: v.path,
      hint: v.path ? 'Type it in the box beside the domain.' : 'Leave the box beside the domain empty: the app is at the domain’s root.'
    },
    { label: 'Application startup file', value: v.startupFile }
  ];
}

/** The steps in cPanel, with every field's value to give it. */
export function WebServerAppSetupSteps({
  values,
  id,
  create = true
}: {
  values: WebServerAppSetupValues;
  id?: string;
  /** How to create the app, said first; not for an app already set up, whose values are only to check. */
  create?: boolean;
}) {
  return (
    <div className="web-server-app-steps" id={id} data-testid="web-server-app-steps">
      {create && (
        <p className="web-server-note">
          In cPanel, open Setup Node.js App and choose Create Application. Give it these values, then choose Create. If your cPanel has no
          Setup Node.js App, ask your host whether it can run Node.js apps.
        </p>
      )}
      <dl className="web-server-app-fields">
        {setupRows(values).map((row) => (
          <div className="web-server-app-field" key={row.label} data-testid="web-server-app-field">
            <dt>{row.label}</dt>
            <dd>
              <span className="web-server-app-value">
                {row.value ? <code>{row.shown ?? row.value}</code> : <span className="faint">Empty</span>}
                {row.value && <CopyText text={row.value} what={row.label} compact />}
              </span>
              {row.hint && <span className="web-server-app-hint">{row.hint}</span>}
            </dd>
          </div>
        ))}
      </dl>
    </div>
  );
}

/**
 * The saved target's Node.js app, on its card: why its server can't run it, or the steps in cPanel with the author's
 * word that they are done (until they give it), or the same steps folded away, open again once a publish found no app
 * answering. Nothing for a target that is none of these.
 */
export function WebServerAppCard({
  binding,
  disabled,
  refresh,
  describedId,
  smoke
}: {
  binding: HostingBinding;
  disabled: boolean;
  refresh: () => Promise<unknown>;
  /** The ID the Publish button is described by while it waits for this. */
  describedId: string;
  /** The check of a publish just made, before the target's receipt has it. */
  smoke?: HostingSmoke | null;
}) {
  const ids = useId();
  const [confirming, setConfirming] = useState(false);
  const [problem, setProblem] = useState('');
  const confirmButton = useRef<HTMLButtonElement>(null);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => void (mounted.current = false);
  }, []);
  const setup = webServerAppSetupKey(binding);
  // What was said of one app is not said of another.
  useEffect(() => setProblem(''), [setup]);
  const app = binding.provider === 'web-server' ? binding.app : undefined;
  if (!app || !binding.server) return null;
  if (app.nodeUnavailable)
    return (
      // Held until the web server changes: the amber cause line every destination's held target has (HostBlocked), as a note
      // rather than an alert, since it is said each time the card shows.
      <div className="host-panel-blocked is-warning" data-testid="web-server-app-unavailable">
        <p className="host-panel-blocked-text" id={describedId} role="note">
          <TriangleAlert aria-hidden />
          <span>{webServerNodeUnavailableMessage(app.nodeUnavailable, app.minNode)} Change the web server to publish it.</span>
        </p>
      </div>
    );
  if (!app.manualSetup) return null;
  const values = webServerAppSetupValues(app, binding.server.publicUrl);
  if (!values) return null;
  if (webServerAppAwaitsSetup(binding)) {
    const confirm = async () => {
      if (disabled || confirming) return;
      const opening = getState().snapshot?.workspaceKey;
      // The target's card, which stays: its Publish button is where focus goes once the word is kept.
      const card =
        document.activeElement === confirmButton.current
          ? confirmButton.current?.closest<HTMLElement>('[data-testid="publish-target"]')
          : null;
      // A change of the target under way, as a choice of it is: a dialog opened again meanwhile, or the toolbar's Publish
      // changes, reads the target once it lands.
      let done!: () => void;
      const change = new Promise<void>((resolve) => (done = resolve));
      targetChanges.add(change);
      setConfirming(true);
      setProblem('');
      try {
        const r = await api.project.hostingConfirmWebServerApp(binding.id, setup);
        if (getState().snapshot?.workspaceKey !== opening) return;
        if (!r.ok && mounted.current) setProblem(r.message);
        await refresh();
        // The button is gone with the step: focus goes on to Publish, which the word was for.
        const at = document.activeElement;
        if (r.ok && card && (at === confirmButton.current || !at || at === document.body))
          card.querySelector<HTMLButtonElement>('.publish-go')?.focus();
      } catch (x) {
        if (mounted.current) setProblem((x as Error).message || 'That could not be saved.');
      } finally {
        targetChanges.delete(change);
        done();
        if (mounted.current) setConfirming(false);
      }
    };
    return (
      <div className="web-server-app-setup" role="group" aria-labelledby={`${ids}-title`} data-testid="web-server-app-setup">
        <p id={describedId}>
          <strong id={`${ids}-title`}>Set up the Node.js app in cPanel first.</strong> SiteOrigin Builder can’t set it up on this server
          itself, so it publishes once you have.
        </p>
        <WebServerAppSetupSteps values={values} />
        <div className="web-server-actions">
          <button
            ref={confirmButton}
            type="button"
            className="btn btn-primary"
            aria-disabled={disabled || confirming || undefined}
            onClick={() => void confirm()}
          >
            <Check size={13} aria-hidden /> {confirming ? 'Saving…' : 'I’ve set up the app'}
          </button>
        </div>
        {problem && <HostProblem>{problem}</HostProblem>}
      </div>
    );
  }
  // Set up, as the author said: the values stay at hand, and open once a publish found no app answering.
  const notAnswering = webServerAppNotAnswering(smoke ?? binding.receipt?.smoke);
  return (
    <Disclosure
      key={`${setup}:${notAnswering}`}
      className="web-server-app-setup"
      summary={notAnswering ? 'Check the Setup Node.js App step' : 'Setup Node.js App values'}
      open={notAnswering || undefined}
      testId="web-server-app-values"
    >
      {notAnswering && (
        <p className="web-server-note">
          The last publish found no app answering at {binding.server.publicUrl}. Check the app in cPanel’s Setup Node.js App has these
          values and is started, then publish again.
        </p>
      )}
      <WebServerAppSetupSteps values={values} create={false} />
    </Disclosure>
  );
}
