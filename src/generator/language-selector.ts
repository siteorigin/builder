import { languageDirection, languageKey, type TextDirection } from '@shared/languages';
import { MEDIA_QUERIES } from '@shared/styles';

/**
 * The visitor's language selector, for a site set to show one (`SiteDoc.languageSelector`): on a page that has
 * published versions in other languages (linked translations, see shared/languages.ts), a slim bar just above the
 * shared header lists every version, the page itself among them, each named in its own language. The others are links
 * to their pages; the one shown is marked as the current page. It is plain markup the layout writes and every page is
 * prerendered with, so it works without JavaScript, on pages served as plain HTML too, and needs no listener or timer.
 * A page that hides the shared header hides the bar with it; it is still listed on its versions' bars.
 */

/** One version in the selector: its language as the author wrote it, its name in that language, and where it is. */
export interface LanguageChoice {
  /** The page's language code, as its `lang` and `hreflang`. */
  language: string;
  /** The language's name in itself ("English", "العربية", "اردو"), or the code when the platform has no name for it. */
  name: string;
  /** Which way the name runs. */
  dir: TextDirection;
  /** The page's route ID, as SvelteKit names the route the visitor is on (`page.route.id`). */
  id: string;
  /** The page's address, which the layout resolves under the site's base path. */
  route: string;
}

/**
 * A language's name in that language, capitalized as a choice in a list is ("Français", not "français"): what a
 * reader of that language looks for. A code the platform knows by another (an old or extended one, "iw", "zh-yue") is
 * named as the one that replaced it. The code as written when the platform knows no name for it in that language and
 * script (an ancient or private-use language, Arabic written in Latin letters), rather than its name in another.
 */
export function ownLanguageName(code: string): string {
  try {
    const [locale] = Intl.getCanonicalLocales(languageKey(code));
    if (!locale || !Intl.DisplayNames.supportedLocalesOf([locale]).length) return code;
    const names = new Intl.DisplayNames([locale], { type: 'language', fallback: 'none' });
    // A language the platform has wording for in another script only, which would name it in that script.
    const script = (tag: string) => new Intl.Locale(tag).maximize().script;
    if (script(names.resolvedOptions().locale) !== script(locale)) return code;
    const name = names.of(locale);
    if (!name) return code;
    const [first = '', ...rest] = [...name];
    return first.toLocaleUpperCase(locale) + rest.join('');
  } catch {
    // A code the platform cannot read, though it has a language code's shape ("en-12").
    return code;
  }
}

/** A version of a page as the selector lists it. */
export function languageChoice(version: { language: string; route: string }, id: string): LanguageChoice {
  const name = ownLanguageName(version.language);
  // A language named by its code reads left to right, as the code is written.
  return {
    language: version.language,
    name,
    dir: name === version.language ? 'ltr' : languageDirection(version.language),
    id,
    route: version.route
  };
}

/**
 * The bar's rules, appended to site.css while some page shows it: a wrapping row of small links in the page's text
 * colour, the current language marked by its weight and an underline as well as by colour, with the theme's focus
 * outline. Below tablet width each choice expands to a 44px tap target and wraps long labels within its row, with a
 * single class of weight so generic element rules (`nav a`) cannot shrink it while targeted selector rules still win.
 * The base rules add no weight (`:where`), so a theme's own rules for the bar win; the list's weighs as much as a
 * theme's reset of every list (`ul, ol`), which it follows, so the reset never takes its spacing. Print leaves it out.
 */
export const LANGUAGE_SELECTOR_CSS = `/* The visitor's language selector, above the shared header (Site details > Language and direction). */
:where(.so-language-selector) { background: var(--so-color-surface-alt, transparent); color: var(--so-color-text, inherit); border-block-end: 1px solid var(--so-color-border, color-mix(in srgb, currentColor 14%, transparent)); font-size: var(--so-text-small-size, 0.875rem); line-height: 1.4; }
ul:where(.so-language-selector__list) { box-sizing: border-box; display: flex; flex-wrap: wrap; justify-content: flex-end; gap: 4px 8px; max-width: var(--so-container-content, 1200px); margin: 0 auto; padding: 4px var(--so-container-gutter, 16px); list-style: none; }
:where(.so-language-selector__list > li) { margin: 0; }
:where(.so-language-selector a, .so-language-selector__current) { display: inline-flex; align-items: center; min-height: 32px; padding: 0 8px; border-radius: var(--so-radius-sm, 4px); color: inherit; text-decoration: none; }
:where(.so-language-selector a:hover) { background: color-mix(in srgb, currentColor 8%, transparent); text-decoration: underline; }
:where(.so-language-selector a:focus-visible) { outline: 2px solid var(--so-color-focus, currentColor); outline-offset: 2px; }
:where(.so-language-selector__current) { font-weight: 600; text-decoration: underline; text-decoration-thickness: 2px; text-underline-offset: 0.3em; }
@media ${MEDIA_QUERIES.phone} { .so-language-selector :where(.so-language-selector__list > li) { max-inline-size: 100%; } .so-language-selector :where(a, .so-language-selector__current) { box-sizing: border-box; min-width: 44px; min-height: 44px; max-inline-size: 100%; justify-content: center; text-align: center; white-space: normal; overflow-wrap: anywhere; } }
@media print { .so-language-selector { display: none !important; } }
`;

/**
 * The bar, as the layout writes it inside its shared-header block, reading the layout's `languageChoices` (the
 * versions of the page the visitor is on, or null), `page`, `resolve`, `text` and `textLang`.
 */
export const LANGUAGE_SELECTOR_MARKUP = `	{#if languageChoices}
		<nav class="so-language-selector" aria-label={text().languages} lang={textLang('languages')} data-search-ignore>
			<ul class="so-language-selector__list">
				{#each languageChoices as choice (choice.id)}
					<li>
						{#if choice.id === page.route.id}
							<span class="so-language-selector__current" aria-current="page" lang={choice.language} dir={choice.dir}>{choice.name}</span>
						{:else}
							<a href={resolve(choice.route)} lang={choice.language} hreflang={choice.language} dir={choice.dir}>{choice.name}</a>
						{/if}
					</li>
				{/each}
			</ul>
		</nav>
	{/if}`;
