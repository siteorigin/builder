import { useEffect, useRef, useState } from 'react';
import { Check, CircleAlert, Info } from 'lucide-react';
import type { ProviderStatus } from '@shared/api';
import { SERVICE_CHECK_TEXT, SITEORIGIN_AI_DISCLOSURE, SITEORIGIN_AI_MODEL, type ServiceCheck } from '@shared/siteorigin-ai';
import { api, refreshProviders } from '../store';
import { Spinner } from '../components/ui';

/** What the tier showed last, in a title and the service's details: never more than it showed (#3865). */
export function serviceStatus(check: ServiceCheck | undefined): { tone: 'neutral' | 'ready' | 'problem'; title: string; detail: string } {
  if (!check)
    return {
      tone: 'neutral',
      title: 'Free · no key needed',
      detail: 'Not tested yet. A test sends one short message, with nothing from your project.'
    };
  if (check.ok) return { tone: 'ready', title: 'Connected', detail: `${SITEORIGIN_AI_MODEL.label} answered.` };
  return { tone: 'problem', title: SERVICE_CHECK_TEXT[check.cause], detail: check.message };
}

/**
 * The free SiteOrigin AI tier's setup in Settings › AI assistant (#3865): nothing to enter, so what it receives, how it
 * stands, and a test. Choosing it for new chats is the Default model menu's, as for every provider.
 */
export function SiteOriginAiSettings({ status }: { status: ProviderStatus | undefined }) {
  const [testing, setTesting] = useState(false);
  const live = useRef(true);
  useEffect(
    () => () => {
      live.current = false;
    },
    []
  );
  const test = async () => {
    if (testing) return;
    setTesting(true);
    try {
      await api.ai.testProvider('siteorigin');
    } catch {
      // What the test found is read back from the provider's status, which main records either way.
    } finally {
      await refreshProviders().catch(() => undefined);
      if (live.current) setTesting(false);
    }
  };
  const view = testing
    ? { tone: 'busy' as const, title: 'Testing the connection…', detail: `Sending ${SITEORIGIN_AI_MODEL.label} one short message.` }
    : serviceStatus(status?.serviceCheck);
  return (
    <div className="settings-siteorigin-ai">
      <p className="settings-provider-note" id="settings-siteorigin-disclosure">
        <Info aria-hidden="true" />
        <span>{status?.disclosure ?? SITEORIGIN_AI_DISCLOSURE}</span>
      </p>
      <div className={`settings-status ${view.tone}`}>
        <span className="settings-status-icon" aria-hidden="true">
          {view.tone === 'busy' ? (
            <Spinner decorative />
          ) : view.tone === 'ready' ? (
            <Check />
          ) : view.tone === 'problem' ? (
            <CircleAlert />
          ) : (
            <Info />
          )}
        </span>
        <div className="settings-status-text" role="status" id="settings-siteorigin-status">
          <div className="settings-status-title">{view.title}</div>
          <div className="settings-status-detail">{view.detail}</div>
        </div>
        <div className="settings-status-actions">
          <button
            type="button"
            className={`btn${view.tone === 'problem' ? ' btn-primary' : ''}`}
            aria-disabled={testing || undefined}
            onClick={testing ? undefined : () => void test()}
          >
            {testing ? 'Testing…' : 'Test connection'}
          </button>
        </div>
      </div>
    </div>
  );
}
