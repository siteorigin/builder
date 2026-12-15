import type { PostImportChoices } from '@shared/api';

type MenuChoice = NonNullable<PostImportChoices['menus']>;

/**
 * The menus a review's Import puts in the header and footer (#3706), each by a menu's ID, and in one language's own
 * (#6312), as they arrive from the editor: those that are one, and those whose links to the old site's shop are kept
 * going there (#6177), only of the menus chosen, each once. A language's choice is never left out, as the import would
 * then go on without it: one that can't be read names nothing the review offered, which the controller refuses.
 */
export function menuChoiceOf(given: unknown): MenuChoice | undefined {
  if (!given || typeof given !== 'object') return undefined;
  const m = given as Record<string, unknown>;
  const id = (x: unknown) => (typeof x === 'string' && x.length <= 200 ? x : undefined);
  const header = id(m.header);
  const footer = id(m.footer);
  const languages = (Array.isArray(m.languages) ? (m.languages as unknown[]) : []).slice(0, 1000).map((given) => {
    const l = (given && typeof given === 'object' ? given : {}) as Record<string, unknown>;
    const named = (part: 'header' | 'footer') => (l[part] === undefined ? {} : { [part]: id(l[part]) ?? '' });
    return { language: id(l.language) ?? '', ...named('header'), ...named('footer') } as NonNullable<MenuChoice['languages']>[number];
  });
  const chosen = new Set([header, footer, ...languages.flatMap((l) => [l.header, l.footer])].filter((x): x is string => !!x));
  const store = Array.isArray(m.store) ? [...chosen].filter((x) => (m.store as unknown[]).includes(x)) : [];
  return {
    ...(header !== undefined ? { header } : {}),
    ...(footer !== undefined ? { footer } : {}),
    ...(languages.length ? { languages } : {}),
    ...(store.length ? { store } : {})
  };
}
