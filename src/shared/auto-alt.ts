/**
 * Writing suggested alt text for new images automatically (#4269): an opt-in of Settings > AI that names the model the
 * author saw when they turned it on. Pictures go to that model alone: Settings that would describe with another pause it
 * until the author turns it on again for the new one.
 */
import type { DescriberChoice, DescriberRoute } from './api';
import { PROVIDER_LABELS } from './turn-model';

/** The model a saved or sent opt-in names, or null when it names none Builder knows (off). */
export function autoAltRoute(raw: unknown): DescriberRoute | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const r = raw as Partial<Record<keyof DescriberRoute, unknown>>;
  if (typeof r.provider !== 'string' || !Object.hasOwn(PROVIDER_LABELS, r.provider)) return null;
  if (typeof r.model !== 'string' || !r.model || r.model.length > 200) return null;
  if (r.server !== undefined && (typeof r.server !== 'string' || r.server.length > 500)) return null;
  return {
    provider: r.provider as DescriberRoute['provider'],
    model: r.model,
    ...(typeof r.server === 'string' && r.server ? { server: r.server } : {})
  };
}

/** Whether two opt-ins name the same model, on the same server for a local one. */
export function sameRoute(a: DescriberRoute | null | undefined, b: DescriberRoute | null | undefined): boolean {
  return !!a && !!b && a.provider === b.provider && a.model === b.model && (a.server || undefined) === (b.server || undefined);
}

/** Whether `choice` describes with the model the opt-in names, on the same server for a local one. */
export function choiceIsRoute(choice: DescriberChoice | null | undefined, route: DescriberRoute | null | undefined): boolean {
  return (
    !!choice?.ok &&
    !!route &&
    choice.provider === route.provider &&
    choice.model === route.model &&
    (choice.server || undefined) === (route.server || undefined)
  );
}

/** The opt-in's route as Settings name it: the model a choice names, with its server for a local one. */
export function routeOf(choice: Extract<DescriberChoice, { ok: true }>): DescriberRoute {
  return { provider: choice.provider, model: choice.model, ...(choice.server ? { server: choice.server } : {}) };
}
