import type { SiteDoc } from './types';
import { siteDirection, siteLanguage } from './languages';
import { builtInLanguage, type BuiltInLanguage } from './built-in-language';

/**
 * The page visitors see at an address the site does not have. It is built as `404.html` at the root of the
 * website, the file static hosts serve for a missing address, and is never a page of its own in the page list.
 */

/** Its SvelteKit route: page routes cannot contain a dot, so no page or old address can take it. */
export const NOT_FOUND_ROUTE = '/404.html';
/** The file the build writes it to, relative to the website folder. */
export const NOT_FOUND_FILE = '404.html';

export const NOT_FOUND_DEFAULTS = {
  heading: 'Page not found',
  message: 'Sorry, there is no page at this address. It may have moved, or the address may be mistyped.',
  linkLabel: 'Go to the home page'
};

/** The built-in wording in other languages, by language (built-in-language.ts says which a code reads). */
const NOT_FOUND_TRANSLATIONS: Partial<Record<BuiltInLanguage, typeof NOT_FOUND_DEFAULTS>> = {
  ar: {
    heading: 'الصفحة غير موجودة',
    message: 'عذرًا، لا توجد صفحة على هذا العنوان. ربما نُقلت، أو ربما كُتب العنوان بشكل خاطئ.',
    linkLabel: 'الانتقال إلى الصفحة الرئيسية'
  },
  he: {
    heading: 'הדף לא נמצא',
    message: 'מצטערים, אין דף בכתובת הזו. ייתכן שהוא הועבר, או שהכתובת הוקלדה בטעות.',
    linkLabel: 'מעבר לדף הבית'
  },
  es: {
    heading: 'Página no encontrada',
    message: 'Lo sentimos, no hay ninguna página en esta dirección. Puede que se haya movido o que la dirección esté mal escrita.',
    linkLabel: 'Ir a la página de inicio'
  },
  fr: {
    heading: 'Page introuvable',
    message: 'Désolé, il n’y a aucune page à cette adresse. Elle a peut-être été déplacée, ou l’adresse comporte une faute de frappe.',
    linkLabel: 'Aller à la page d’accueil'
  },
  de: {
    heading: 'Seite nicht gefunden',
    message: 'Leider gibt es unter dieser Adresse keine Seite. Sie wurde möglicherweise verschoben, oder die Adresse enthält einen Tippfehler.',
    linkLabel: 'Zur Startseite'
  },
  pt: {
    heading: 'Página não encontrada',
    message: 'Desculpe, não há nenhuma página neste endereço. Ela pode ter sido movida ou o endereço pode estar digitado incorretamente.',
    linkLabel: 'Ir para a página inicial'
  },
  it: {
    heading: 'Pagina non trovata',
    message: 'Spiacenti, a questo indirizzo non c’è nessuna pagina. Potrebbe essere stata spostata, oppure l’indirizzo potrebbe contenere un errore di battitura.',
    linkLabel: 'Vai alla home page'
  },
  nl: {
    heading: 'Pagina niet gevonden',
    message: 'Sorry, op dit adres staat geen pagina. Mogelijk is de pagina verplaatst, of is het adres verkeerd getypt.',
    linkLabel: 'Naar de homepage'
  },
  ja: {
    heading: 'ページが見つかりません',
    message: '申し訳ありません。このアドレスにページはありません。移動されたか、アドレスが間違っている可能性があります。',
    linkLabel: 'トップページへ'
  },
  zh: {
    heading: '找不到页面',
    message: '抱歉，找不到此地址对应的页面。页面可能已迁移，也可能是网址输入有误。',
    linkLabel: '前往首页'
  },
  'zh-Hant': {
    heading: '找不到頁面',
    message: '抱歉，找不到您要瀏覽的頁面。頁面可能已移至其他位置，或是網址輸入有誤。',
    linkLabel: '前往首頁'
  },
  ko: {
    heading: '페이지를 찾을 수 없습니다',
    message: '죄송합니다. 이 주소에는 페이지가 없습니다. 페이지가 이동되었거나 주소가 잘못 입력되었을 수 있습니다.',
    linkLabel: '홈페이지로 이동'
  }
};

/** The page's built-in wording in a language: its own when there is some, English otherwise. */
export function notFoundDefaults(language: string): typeof NOT_FOUND_DEFAULTS {
  const built = builtInLanguage(language);
  return (built && NOT_FOUND_TRANSLATIONS[built]) || NOT_FOUND_DEFAULTS;
}

/** The longest wording an author can set for each. */
export const NOT_FOUND_LIMITS = { heading: 120, message: 400, linkLabel: 60 };

/** `text` cut to at most `limit` UTF-16 units (what the operation's schema counts) without splitting a character. */
export function clipText(text: string, limit: number): string {
  let out = '';
  for (const ch of text) {
    if (out.length + ch.length > limit) break;
    out += ch;
  }
  return out;
}

/** Characters that show nothing: spaces, and the zero-width and other invisible formatting characters. */
const INVISIBLE = /^[\s\p{Cf}\u115F\u1160\u2800\u3164\uFFA0]*$/u;

/** Whether text shows nothing at all, so the page uses its built-in wording in its place. */
export const showsNothing = (text: string): boolean => INVISIBLE.test(text);

type NotFoundWording = Pick<SiteDoc, 'notFoundHeading' | 'notFoundMessage' | 'notFoundLinkLabel'> & Partial<Pick<SiteDoc, 'language'>>;

/** The author's wording as the page uses it, or empty where it uses the built-in wording. */
function ownWordingOf(site: NotFoundWording): typeof NOT_FOUND_DEFAULTS {
  const own = (v: unknown, limit: number) => {
    const text = typeof v === 'string' ? clipText(v.trim(), limit).trim() : '';
    return showsNothing(text) ? '' : text;
  };
  return {
    heading: own(site.notFoundHeading, NOT_FOUND_LIMITS.heading),
    message: own(site.notFoundMessage, NOT_FOUND_LIMITS.message),
    linkLabel: own(site.notFoundLinkLabel, NOT_FOUND_LIMITS.linkLabel)
  };
}

/** The built-in wording of a site's page: it is in the site's language. */
const siteDefaults = (site: NotFoundWording) => notFoundDefaults(siteLanguage({ language: site.language ?? '' }));

/**
 * What the page says: the author's own wording, or the default for anything left empty or showing nothing. Read
 * defensively, since site.json may have been edited by hand: the link home always has a name visitors can read.
 */
export function notFoundCopy(site: NotFoundWording): typeof NOT_FOUND_DEFAULTS {
  const own = ownWordingOf(site);
  const defaults = siteDefaults(site);
  return {
    heading: own.heading || defaults.heading,
    message: own.message || defaults.message,
    linkLabel: own.linkLabel || defaults.linkLabel
  };
}

/** The attributes of a phrase in built-in English, on a page that does not already read as left-to-right English. */
export const NOT_FOUND_ENGLISH = { lang: 'en', dir: 'ltr' } as const;

/**
 * Which of the page's phrases need NOT_FOUND_ENGLISH: left unmarked, they would be taken for the site's language, and
 * on a right-to-left page their punctuation would move. The author's own wording is never marked.
 */
export function notFoundEnglish(site: NotFoundWording & Partial<Pick<SiteDoc, 'direction'>>): Record<keyof typeof NOT_FOUND_DEFAULTS, boolean> {
  const own = ownWordingOf(site);
  const language = siteLanguage({ language: site.language ?? '' });
  const marked = siteDefaults(site) === NOT_FOUND_DEFAULTS && (language.toLowerCase().split('-')[0] !== 'en' || siteDirection({ language, direction: site.direction }) === 'rtl');
  return { heading: marked && !own.heading, message: marked && !own.message, linkLabel: marked && !own.linkLabel };
}

/** Where a host's error-document setting must point for a site published under `base` ("" or "/my-site"). */
export const notFoundPath = (base: string) => `${base}/${NOT_FOUND_FILE}`;
