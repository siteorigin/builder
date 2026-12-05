import type { SiteDoc } from '@shared/types';
import { asksConsent, FORM_SUBMITTED_EVENT, usableIntegrations } from '@shared/integrations';
import { CONSENT_CHOICE_ATTR } from './turnstile';

/**
 * Counting the forms the published website sends in its analytics (#3613). A theme's form says a message went, once
 * its service has taken it (never for a failed or refused send, or the quiet drop of a bot's), with a
 * FORM_SUBMITTED_EVENT on the document whose detail names the form (`form`) and may take the promise of a report
 * (`waitUntil`), which the page after sending waits a moment for. This listener, one classic script after the
 * integrations' tags, hears it and calls each added service that takes events (Integration.formEvent), with the form's
 * name and nothing the visitor typed.
 *
 * It is one of the integrations' tags, so on a site that asks for consent it waits in the consent template with them,
 * and runs only once the visitor accepts; even then it calls nothing unless the choice on <html> still says yes (it is
 * cleared on a withdrawal, before the page reloads). A service whose script has not run yet (one loading after the page,
 * or after consent) is waited for half a minute, then left out; a form going on to the page after sending waits a
 * second at most for the reports, so a service still loading then may miss that one. Installed once a document, it lasts the page's life:
 * moving between the site's pages keeps the document, and a full load starts a new one.
 */
export function formEventsScript(site: Pick<SiteDoc, 'integrations' | 'privacyConsent'>): string {
  const services = usableIntegrations(site).flatMap(({ integration, settings }) => (integration.formEvent ? [integration.formEvent(settings)] : []));
  if (!services.length) return '';
  const allowed = asksConsent(site) ? `d.documentElement.getAttribute(${JSON.stringify(CONSENT_CHOICE_ATTR)}) === 'accept'` : 'true';
  return `<script>(() => {
	const d = document, mark = Symbol.for('so-form-events');
	if (d[mark]) return;
	d[mark] = true;
	const allowed = () => ${allowed};
	// Each service's call once its script has run, and what records a sent form there.
	const services = [
${services.map((s) => `\t\t[() => ${s.ready}, ${s.send}]`).join(',\n')}
	];
	// Whether a service's script has run, waiting up to half a minute for one still loading.
	const ready = (find) =>
		new Promise((done) => {
			let tries = 0;
			const look = () => (typeof find() === 'function' ? done(true) : ++tries > 120 ? done(false) : setTimeout(look, 250));
			look();
		});
	d.addEventListener(${JSON.stringify(FORM_SUBMITTED_EVENT)}, (event) => {
		const detail = event.detail ?? {};
		const form = typeof detail.form === 'string' ? detail.form.trim().slice(0, 100) : '';
		if (!form || !allowed()) return;
		for (const [find, send] of services) {
			// One service failing never stops another, or the form.
			const report = ready(find)
				.then((found) => (found && allowed() ? send(form) : undefined))
				.catch(() => {});
			if (typeof detail.waitUntil === 'function') detail.waitUntil(report);
		}
	});
})();</script>`;
}
