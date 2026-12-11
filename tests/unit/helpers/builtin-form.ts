/**
 * A theme form as builder-themes will write it for the site's built-in form handler (#5503): Foundation's, with the
 * contract's snippets in its code and the service among its choices. Until a Foundation release carries them, tests
 * build the form this way.
 */
import type { ComponentDefinition } from '@shared/types';
import {
  BUILTIN_IMPORT,
  BUILTIN_SERVICE_SOURCE,
  BUILTIN_SITE_KEY_SOURCE,
  BUILTIN_SPEC_SOURCE,
  PROJECT_SERVICE_SOURCE
} from '@shared/form-contract';

const SITE_KEY_BEFORE = `	const siteKey = $derived(connected && /^https:\\/\\//i.test(action ?? '') ? String(turnstileSiteKey ?? '').trim() : '');`;
const NETLIFY_NAME_INPUT = `{#if provider === 'netlify'}<input type="hidden" name="form-name" value={netlifyName} />{/if}`;

/** A theme form as builder-themes will write it: Foundation's, taking part in the built-in handler's contract. */
export function withBuiltin(def: ComponentDefinition): ComponentDefinition {
  const source = def
    .source!.replace(PROJECT_SERVICE_SOURCE, BUILTIN_SERVICE_SOURCE)
    .replace(SITE_KEY_BEFORE, BUILTIN_SITE_KEY_SOURCE)
    .replace(
      `\timport SoTurnstile from '../runtime/Turnstile.svelte';`,
      `\timport SoTurnstile from '../runtime/Turnstile.svelte';\n\t${BUILTIN_IMPORT}`
    )
    .replace('\tasync function submit(event) {', `${BUILTIN_SPEC_SOURCE}\n\n\tasync function submit(event) {`)
    .replace(
      NETLIFY_NAME_INPUT,
      `${NETLIFY_NAME_INPUT}{#if provider === 'builtin'}<input type="hidden" name="form-name" value={builtinFormSpec(netlifyName, fields, names, !!siteKey)} />{/if}`
    );
  const provider = def.properties.provider;
  if (provider.type !== 'enum') throw new Error('no provider');
  return {
    ...def,
    source,
    properties: {
      ...def.properties,
      provider: { ...provider, options: [...provider.options, { value: 'builtin', label: 'Built-in (the site’s own server)' }] }
    }
  };
}
