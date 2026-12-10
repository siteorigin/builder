/**
 * What a button does when clicked in place of going somewhere (#5392, LinkNode.clickAction): copy text to the visitor's
 * clipboard, or call one of the site's own API endpoints with a GET. Each is an ordinary Svelte handler in the generated
 * site (the ButtonAction helper, generator/button-action.ts), on the pages that show such a button only. Shared by the
 * engine, validation, the generator and the Inspector; nothing here touches the disk.
 */
import type { ButtonClickAction, GraphNode } from './types';
import { isBinding } from './types';
import type { EndpointFile } from './endpoints';

/** The longest text a button copies. */
export const MAX_COPY_TEXT = 2000;

/**
 * A route a button can call: a path of the site's own under /api/, of plain parts (letters, digits and `._~-`, never
 * `.` or `..`), with no parameter, query or fragment, and no slash at its end: the address an endpoint answers at
 * (shared/endpoints.ts endpointRoute), where SvelteKit would send `/api/status/` on to `/api/status`, a redirect the
 * button's call refuses.
 */
export function apiActionRoute(value: unknown): string | undefined {
  if (typeof value !== 'string' || value.length > 400) return undefined;
  return /^\/api(?:\/[A-Za-z0-9._~-]+)+$/.test(value) && !value.split('/').some((part) => part === '.' || part === '..')
    ? value
    : undefined;
}

/** What is wrong with a click action's own shape, as a sentence that follows the button's name, or null. */
export function clickActionProblem(action: unknown): string | null {
  if (!action || typeof action !== 'object' || Array.isArray(action)) return 'has a click action that is not one.';
  const a = action as Record<string, unknown>;
  const keys = Object.keys(a);
  if (a.kind === 'copy') {
    if (keys.some((k) => k !== 'kind' && k !== 'text')) return 'has a copy action with something other than its text.';
    if (typeof a.text !== 'string' || !a.text.trim()) return 'copies no text. Give it the text to copy.';
    if (a.text.length > MAX_COPY_TEXT) return `copies more than ${MAX_COPY_TEXT} characters.`;
    return null;
  }
  if (a.kind === 'api') {
    if (keys.some((k) => k !== 'kind' && k !== 'route')) return 'has an API action with something other than its route.';
    if (!apiActionRoute(a.route))
      return 'calls an address that is not one of the site’s own API endpoints: a path under /api/ with no parameters and no slash at its end, such as /api/status.';
    return null;
  }
  return 'has a click action that is neither copying text nor calling an API endpoint.';
}

/**
 * Why a button cannot have the click action it holds where it is, or null: it must go nowhere (a link of type `none`,
 * never a bound one, which a placement or an entry could give a destination) and change no UI state, so a click does
 * one thing.
 */
export function clickActionConflict(node: GraphNode): string | null {
  if (node.kind !== 'link') return 'has a click action, which only a button can have.';
  if (isBinding(node.link))
    return 'takes its link from a property or an entry, so it may go somewhere instead of doing what it does when clicked.';
  if ((node.link as { type?: unknown } | undefined)?.type !== 'none')
    return 'goes somewhere, so it can’t also do something else when clicked.';
  if (node.stateAction !== undefined) return 'changes UI state, so it can’t also do something else when clicked.';
  return null;
}

/** A button's click action, when it is one the site can run: well formed, on a button that goes nowhere and changes no state. */
export function workingClickAction(node: GraphNode | undefined): ButtonClickAction | null {
  if (node?.kind !== 'link' || node.clickAction === undefined) return null;
  return clickActionProblem(node.clickAction) || clickActionConflict(node) ? null : node.clickAction;
}

/**
 * The routes a button can call, as the Inspector offers them: each endpoint whose route a button can name
 * (apiActionRoute, so not one with a parameter) and whose file appears to answer a GET, once each, in order.
 */
export function apiActionRoutes(endpoints: readonly Pick<EndpointFile, 'route' | 'methods'>[]): string[] {
  const routes = endpoints
    .filter((e) => e.methods.includes('GET') || e.methods.includes('fallback'))
    .flatMap((e) => apiActionRoute(e.route) ?? []);
  return [...new Set(routes)].sort();
}

/** A click action in a few words, for the Inspector's summary and the editor's messages. */
export function clickActionWords(action: ButtonClickAction): string {
  return action.kind === 'copy' ? 'Copies text' : `Calls ${action.route}`;
}
