import type { SiteDoc } from './types';
import { siteLanguage } from './languages';
import { builtInLanguage, BUILT_IN_LANGUAGES, type BuiltInLanguage } from './built-in-language';
import { DE, ES, FR, IT, JA, KO, NL, PT, ZH, ZH_HANT } from './visitor-text-translations';

/**
 * The words a generated site says on its own, around the author's content: the skip link, the menu and submenu
 * buttons, the Light/Dark switch, landmark names, a contact form's progress, search results, the image viewer, a carousel's buttons and
 * count, and the video player. Each
 * comes in the language of the page it is on, from the author's own wording for that language when there is one,
 * then the built-in wording for the language, then English.
 */

export interface VisitorTextField {
  key: VisitorTextKey;
  /** What the field is called in Site settings. */
  label: string;
  /** Where visitors meet it. */
  hint: string;
  /** Names in braces the wording may use, filled in when it is shown ("{count}"). */
  fills?: string[];
  /** Fills a wording may leave out because the site still shows that value ("{title}" goes at the end). */
  optionalFills?: string[];
}

export const VISITOR_TEXT_KEYS = [
  'skipLink',
  'menu',
  'mainNav',
  'submenu',
  'home',
  'searchLink',
  'breadcrumb',
  'themeToggle',
  'languages',
  'formSubmit',
  'formSending',
  'formSendingStatus',
  'formSent',
  'formFailed',
  'formUnconfirmed',
  'formNotConnected',
  'formDuplicateNames',
  'formNoChoices',
  'formChoose',
  'formChooseSome',
  'formHoneypot',
  'formCheck',
  'formCheckNeeded',
  'formCheckConsent',
  'formCheckFailed',
  'formCheckRetry',
  'formField',
  'formQuestion',
  'formTypeEmail',
  'formTypePhone',
  'formTypeUrl',
  'formTypeNumber',
  'formTypeDate',
  'formTypeTime',
  'formTypeFile',
  'formConsentUnstated',
  'formNeedsScript',
  'searchLandmark',
  'searchLabel',
  'searchButton',
  'searchClear',
  'searchEmpty',
  'searchSearching',
  'searchFailed',
  'searchUnavailable',
  'searchNone',
  'searchAdvice',
  'searchShort',
  'searchOne',
  'searchMany',
  'searchLimited',
  'searchResults',
  'imageOpen',
  'imageDialog',
  'imageClose',
  'imagePrevious',
  'imageNext',
  'imageCount',
  'carouselLabel',
  'carouselPrevious',
  'carouselNext',
  'carouselOne',
  'carouselMany',
  'actionCopied',
  'actionCopyFailed',
  'actionWorking',
  'actionDone',
  'actionFailed',
  'filterLabel',
  'filterAll',
  'filterOne',
  'filterMany',
  'videoPlay',
  'videoPause',
  'tickerPause',
  'tickerPlay',
  'videoFrom',
  'videoLoads',
  'mapShow',
  'mapOf',
  'mapLoads',
  'mapDirections',
  'embedShow',
  'embedFrom',
  'embedLoads',
  'embedOpen',
  'embedConsent',
  'tableRegion',
  'tableScroll',
  'audioLabel',
  'audioKicker',
  'audioPlay',
  'audioPause',
  'audioSeek',
  'redirect',
  'readingTime',
  'entryNav',
  'entryPrevious',
  'entryNext',
  'commentsTitle',
  'commentsLoad',
  'commentsFrom',
  'commentsConsent',
  'archiveNav',
  'archivePrevious',
  'archiveNext',
  'archivePage',
  'archivePageOf',
  'archiveCategory',
  'archiveTag',
  'archiveAuthor',
  'archiveEmpty',
  'archiveReadMore',
  'archiveDescription',
  'archiveCategoryTitle',
  'archiveCategoryDescription',
  'browseLabel',
  'browseSearch',
  'browseSort',
  'browseSortDefault',
  'browseAscending',
  'browseDescending',
  'browseLowest',
  'browseHighest',
  'browseOldest',
  'browseNewest',
  'browseSortOption',
  'browseTitle',
  'browseDate',
  'browseAny',
  'browseYes',
  'browseNo',
  'browseMin',
  'browseMax',
  'browseRange',
  'browseUnavailable',
  'browseClear',
  'browseLoading',
  'browseFailed',
  'browseRetry',
  'browseNone',
  'browseOne',
  'browseMany',
  'browseMore',
  'browsePrinted',
  'shopAdd',
  'shopAdding',
  'shopAdded',
  'shopAddFailed',
  'shopNoCart',
  'shopInStock',
  'shopSoldOut',
  'shopUnavailable',
  'shopNoChoice',
  'shopSubscription',
  'shopSale',
  'shopWas',
  'shopFrom',
  'shopQuantity',
  'shopLess',
  'shopMore',
  'shopImage',
  'shopApply',
  'shopSortFeatured',
  'shopSortBest',
  'shopSortNewest',
  'shopSortPriceUp',
  'shopSortPriceDown',
  'shopPrice',
  'shopProduct',
  'shopCollection',
  'shopPriceInvalid',
  'archiveTagTitle',
  'archiveTagDescription',
  'archiveTermTitle',
  'archiveTermDescription',
  'archiveAuthorTitle',
  'archiveAuthorDescription',
  'notFoundHeading',
  'notFoundMessage',
  'notFoundLinkLabel',
  'consentTitle',
  'consentMessage',
  'consentAccept',
  'consentReject',
  'consentSettings',
  'consentClose',
  'consentAnalytics',
  'consentAnalyticsInfo',
  'consentMarketing',
  'consentMarketingInfo',
  'consentAcceptAll',
  'consentRejectAll',
  'consentSave',
  'storeShop',
  'storeCollections',
  'storeInStock',
  'storeSoldOut',
  'storeFrom',
  'storeWas',
  'storeEmpty',
  'storeNone',
  'storeFailed',
  'storeMore',
  'storeMarket',
  'storeMarketCountry',
  'storeMarketLanguage',
  'storeMarketApply',
  'storeMarketFailed',
  'cart',
  'cartItemsOne',
  'cartItemsMany',
  'cartClose',
  'cartViewCart',
  'cartLoading',
  'cartEmpty',
  'cartQuantity',
  'cartIncrease',
  'cartDecrease',
  'cartRemove',
  'cartDiscountLabel',
  'cartDiscountApply',
  'cartDiscountRemove',
  'cartDiscountApplied',
  'cartDiscountRefused',
  'cartSubtotal',
  'cartTotal',
  'cartEstimated',
  'cartTaxNote',
  'cartCheckout',
  'cartDemoCheckout',
  'cartDemoNote',
  'cartPreviewNote',
  'cartAdded',
  'cartUpdated',
  'cartRemoved',
  'cartExpired',
  'cartFailed',
  'cartUnconfirmed',
  'cartIncomplete',
  'cartCheckoutFailed',
  'cartRetry',
  'cartMarketCurrency',
  'cartMarketUnavailable',
  'cartMarketRepriced',
  'cartUnavailableNote',
  'cartSoldOut',
  'cartNotSoldIn'
] as const;

export type VisitorTextKey = (typeof VISITOR_TEXT_KEYS)[number];
export type VisitorText = Record<VisitorTextKey, string>;

/** The longest wording an author can set for one of them. */
export const VISITOR_TEXT_LIMIT = 300;

/**
 * The not-found page's wording (heading, message and link home), kept with the rest of what the site says in each
 * language but edited in Site settings > Not-found page, so it is in no group of VISITOR_TEXT_GROUPS.
 */
export const NOT_FOUND_TEXT_KEYS = ['notFoundHeading', 'notFoundMessage', 'notFoundLinkLabel'] as const;
export type NotFoundTextKey = (typeof NOT_FOUND_TEXT_KEYS)[number];

/** The longest wording an author can set for each piece of the not-found page. */
export const NOT_FOUND_LIMITS: Record<NotFoundTextKey, number> = { notFoundHeading: 120, notFoundMessage: 400, notFoundLinkLabel: 60 };

/** Whether a piece of visitor text is the not-found page's. */
export const isNotFoundTextKey = (key: string): key is NotFoundTextKey => (NOT_FOUND_TEXT_KEYS as readonly string[]).includes(key);

/** The longest wording an author can set for a piece. */
export const visitorTextLimit = (key: string): number => (isNotFoundTextKey(key) ? NOT_FOUND_LIMITS[key] : VISITOR_TEXT_LIMIT);

/** The longest any piece can be: what site.update's schema lets through before each piece's own limit. */
export const VISITOR_TEXT_MAX = Math.max(VISITOR_TEXT_LIMIT, ...Object.values(NOT_FOUND_LIMITS));

/** `text` cut to at most `limit` UTF-16 units (what the operation's schema counts) without splitting a character. */
export function clipText(text: string, limit: number): string {
  let out = '';
  for (const ch of text) {
    if (out.length + ch.length > limit) break;
    out += ch;
  }
  return out;
}

/** The fields as Site settings lists them, in groups. */
export const VISITOR_TEXT_GROUPS: Array<{ label: string; fields: VisitorTextField[] }> = [
  {
    label: 'Header and navigation',
    fields: [
      { key: 'skipLink', label: 'Skip link', hint: 'The first link keyboard users reach, which jumps past the header.' },
      { key: 'menu', label: 'Menu button', hint: 'The menu button on phones. Screen readers also say whether the menu is open.' },
      { key: 'mainNav', label: 'Main navigation', hint: 'The name screen readers give the header’s links.' },
      { key: 'submenu', label: 'Submenu button', hint: 'The button beside a header link that shows the links under it.', fills: ['link'] },
      {
        key: 'home',
        label: 'Home link',
        hint: 'The name of the logo’s link on a header without a site name, whose logo has no alternative text.'
      },
      { key: 'searchLink', label: 'Search link', hint: 'The name of the header’s search link, on a header set to show search.' },
      {
        key: 'breadcrumb',
        label: 'Breadcrumb',
        hint: 'The name screen readers give the trail of links back to Home, on a page introduction set to show it.'
      },
      {
        key: 'themeToggle',
        label: 'Light and dark switch',
        hint: 'The header’s button that switches between the light and dark colors, on a site whose visitors can switch (Site styles > Colors).'
      },
      {
        key: 'languages',
        label: 'Language selector',
        hint: 'The name screen readers give the links to the page in other languages, on a site set to show them (Site details > Language and direction).'
      }
    ]
  },
  {
    label: 'Contact form',
    fields: [
      { key: 'formSubmit', label: 'Send button', hint: 'The send button of a form whose own label is empty.' },
      { key: 'formSending', label: 'Sending button', hint: 'The send button while a message is on its way.' },
      { key: 'formSendingStatus', label: 'Sending message', hint: 'Announced while a message is on its way.' },
      {
        key: 'formSent',
        label: 'Sent',
        hint: 'Announced once a message is sent, on a form without a message of its own, and on a form the visitor left while it was sending and came back to with Back once it had gone.'
      },
      {
        key: 'formFailed',
        label: 'Not sent',
        hint: 'Announced when a message could not be sent, on a form without a message of its own, and on a form the visitor left while it was sending and came back to with Back: their answers are back in the form.'
      },
      {
        key: 'formUnconfirmed',
        label: 'Not known to be sent',
        hint: 'Announced when a visitor comes back with Back to a form they left while it was sending, after the page has loaded again, so nothing can say how the message went: their answers are back in the form.'
      },
      { key: 'formNotConnected', label: 'Not connected', hint: 'Shown on a form that has no form service yet.' },
      { key: 'formDuplicateNames', label: 'Fields share a name', hint: 'Shown on a form with two fields of the same name.' },
      { key: 'formNoChoices', label: 'Question without answers', hint: 'Shown on a form with a choice question that has no answers.' },
      {
        key: 'formChoose',
        label: 'Dropdown prompt',
        hint: 'What a dropdown shows until the visitor picks an answer, on a dropdown without a placeholder of its own.'
      },
      {
        key: 'formChooseSome',
        label: 'No answer ticked',
        hint: 'Shown under a required group of checkboxes when the visitor sends the form without ticking any.'
      },
      {
        key: 'formHoneypot',
        label: 'Spam trap label',
        hint: 'The label of the hidden field that catches spam robots, on Contact and Signup forms. Visitors never see it, but software that fills in forms can read it, so it asks to leave the field empty.'
      },
      {
        key: 'formCheck',
        label: 'Security check',
        hint: 'Where a form with a Cloudflare Turnstile site key shows its check, until it has loaded and for a visitor whose browser runs no scripts.'
      },
      { key: 'formCheckNeeded', label: 'Security check not done', hint: 'Shown when the visitor sends before the security check is done.' },
      {
        key: 'formCheckConsent',
        label: 'Security check needs consent',
        hint: 'Shown in place of the security check until the visitor accepts, on a site that asks for consent (Site settings > Integrations and code > Integrations). The Privacy settings button is under it.'
      },
      {
        key: 'formCheckFailed',
        label: 'Security check failed',
        hint: 'Shown when Cloudflare Turnstile did not load, or could not check the visitor.'
      },
      {
        key: 'formCheckRetry',
        label: 'Security check again',
        hint: 'The button under that message, which loads the security check again.'
      },
      {
        key: 'formField',
        label: 'Unnamed field',
        hint: 'The name of a field with no label, name or placeholder, by its place in the form.',
        fills: ['number']
      },
      {
        key: 'formQuestion',
        label: 'Unnamed question',
        hint: 'The name of a choice question with no label, by its place in the form.',
        fills: ['number']
      },
      {
        key: 'formTypeEmail',
        label: 'Email field',
        hint: 'What a theme calls an email field, such as in the message about a wrong answer.'
      },
      { key: 'formTypePhone', label: 'Phone field', hint: 'What a theme calls a telephone field.' },
      { key: 'formTypeUrl', label: 'Web address field', hint: 'What a theme calls a web address field.' },
      { key: 'formTypeNumber', label: 'Number field', hint: 'What a theme calls a number field.' },
      { key: 'formTypeDate', label: 'Date field', hint: 'What a theme calls a date field.' },
      { key: 'formTypeTime', label: 'Time field', hint: 'What a theme calls a time field.' },
      { key: 'formTypeFile', label: 'File field', hint: 'What a theme calls a file upload field.' },
      {
        key: 'formConsentUnstated',
        label: 'Consent without wording',
        hint: 'Shown on a form with a consent box that has no words to agree to.'
      },
      {
        key: 'formNeedsScript',
        label: 'Form needs JavaScript',
        hint: 'Shown where a form that checks its answers before it sends cannot, because the browser runs no scripts.'
      }
    ]
  },
  {
    label: 'Site search',
    fields: [
      { key: 'searchLandmark', label: 'Search area', hint: 'The name screen readers give a search box without a heading.' },
      { key: 'searchLabel', label: 'Search box', hint: 'The search box’s label when its own is empty.' },
      { key: 'searchButton', label: 'Search button', hint: 'The search button when its own label is empty.' },
      {
        key: 'searchClear',
        label: 'Clear search button',
        hint: 'What screen readers call the button that empties the search box, when its own name is empty.'
      },
      {
        key: 'searchEmpty',
        label: 'Empty search',
        hint: 'Shown when the visitor searches for nothing, on a search box without a message of its own.'
      },
      { key: 'searchSearching', label: 'Searching', hint: 'Announced while the search runs.' },
      { key: 'searchFailed', label: 'Search failed', hint: 'Shown when the search cannot load.' },
      {
        key: 'searchUnavailable',
        label: 'Search needs JavaScript',
        hint: 'Shown in place of the search box where the browser runs no scripts, so the search cannot work.'
      },
      { key: 'searchNone', label: 'No results', hint: 'Shown when nothing matches, before the advice.', fills: ['query'] },
      {
        key: 'searchAdvice',
        label: 'No-results advice',
        hint: 'Shown after the no-results message, on a search box without advice of its own.'
      },
      { key: 'searchShort', label: 'Search too short', hint: 'Shown when a search has fewer than the two characters it needs.' },
      { key: 'searchOne', label: 'One result', hint: 'Shown when one page matches.', fills: ['query'] },
      { key: 'searchMany', label: 'Several results', hint: 'Shown when several pages match.', fills: ['count', 'query'] },
      {
        key: 'searchLimited',
        label: 'Too many results',
        hint: 'Shown when more pages match than the list shows.',
        fills: ['count', 'query', 'shown']
      },
      { key: 'searchResults', label: 'Results list', hint: 'The name screen readers give the list of results.', fills: ['query'] }
    ]
  },
  {
    label: 'Image viewer',
    fields: [
      { key: 'imageOpen', label: 'Open image', hint: 'Read out on an image that opens full size.' },
      { key: 'imageDialog', label: 'Viewer', hint: 'The viewer’s name when the image has no caption or alternative text.' },
      { key: 'imageClose', label: 'Close', hint: 'The viewer’s close button.' },
      { key: 'imagePrevious', label: 'Previous image', hint: 'The viewer’s button for the image before.' },
      { key: 'imageNext', label: 'Next image', hint: 'The viewer’s button for the image after.' },
      { key: 'imageCount', label: 'Position', hint: 'Where the image is among a gallery’s images.', fills: ['index', 'count'] }
    ]
  },
  {
    label: 'Carousel',
    fields: [
      {
        key: 'carouselLabel',
        label: 'Slides',
        hint: 'The name screen readers give a carousel’s slides when it has no heading or name of its own.'
      },
      { key: 'carouselPrevious', label: 'Previous slide', hint: 'The carousel’s button for the slide before.' },
      { key: 'carouselNext', label: 'Next slide', hint: 'The carousel’s button for the slide after.' },
      {
        key: 'carouselOne',
        label: 'One slide showing',
        hint: 'Beside the buttons, and announced, when one slide shows.',
        fills: ['index', 'count']
      },
      {
        key: 'carouselMany',
        label: 'Several slides showing',
        hint: 'Beside the buttons, and announced, when several slides show at once.',
        fills: ['first', 'last', 'count']
      }
    ]
  },
  {
    label: 'Button actions',
    fields: [
      { key: 'actionCopied', label: 'Copied', hint: 'Shown and announced when a button has copied its text.' },
      { key: 'actionCopyFailed', label: 'Couldn’t copy', hint: 'Shown and announced when the browser didn’t let a button copy its text.' },
      { key: 'actionWorking', label: 'Working', hint: 'Shown and announced while a button waits for the site’s API endpoint to answer.' },
      { key: 'actionDone', label: 'Done', hint: 'Shown and announced when the site’s API endpoint has answered a button.' },
      {
        key: 'actionFailed',
        label: 'Failed',
        hint: 'Shown and announced when the site’s API endpoint didn’t answer a button, or answered with an error.'
      }
    ]
  },
  {
    label: 'Category filters',
    fields: [
      { key: 'filterLabel', label: 'Filters', hint: 'The name screen readers give a list’s row of category buttons.' },
      { key: 'filterAll', label: 'All', hint: 'The button that shows every item again.' },
      { key: 'filterOne', label: 'One item showing', hint: 'Announced when a category leaves one item showing.' },
      {
        key: 'filterMany',
        label: 'Several items showing',
        hint: 'Announced when a category leaves several items showing.',
        fills: ['count']
      }
    ]
  },
  {
    label: 'Video, tickers, tables and moved pages',
    fields: [
      { key: 'videoPlay', label: 'Play video', hint: 'The video’s play button.' },
      { key: 'videoPause', label: 'Pause video', hint: 'The button that pauses a looping video file.' },
      { key: 'tickerPause', label: 'Pause logos', hint: 'The button that pauses a Logo strip moving as a ticker.' },
      { key: 'tickerPlay', label: 'Play logos', hint: 'The button that sets a paused Logo strip ticker moving again.' },
      { key: 'videoFrom', label: 'Untitled video', hint: 'The name of a video without a title.', fills: ['host'] },
      { key: 'videoLoads', label: 'Player note', hint: 'Under the play button, saying where the player comes from.', fills: ['host'] },
      { key: 'tableRegion', label: 'Table', hint: 'The name screen readers give a table without a caption or heading.' },
      { key: 'tableScroll', label: 'Table scrolls', hint: 'The hint under a table wider than its place, saying it scrolls sideways.' },
      { key: 'redirect', label: 'Moved page', hint: 'The link on an old address, for browsers that do not go on by themselves.' }
    ]
  },
  {
    label: 'Audio',
    fields: [
      { key: 'audioLabel', label: 'Audio player', hint: 'The name screen readers give an audio player without a title.' },
      { key: 'audioKicker', label: 'Audio heading', hint: 'The small heading above an audio section, on a theme that shows one.' },
      { key: 'audioPlay', label: 'Play recording', hint: "The name of a theme's own Play button on an audio section." },
      { key: 'audioPause', label: 'Pause recording', hint: 'The name of that button while the recording plays.' },
      { key: 'audioSeek', label: 'Recording position', hint: "The name of a theme's own seek bar on an audio section." }
    ]
  },
  {
    label: 'Maps and embedded content',
    fields: [
      { key: 'mapShow', label: 'Show map', hint: 'The button that loads a map.' },
      { key: 'mapOf', label: 'Map name', hint: 'The name of a map without a title of its own.', fills: ['place'] },
      { key: 'mapLoads', label: 'Map note', hint: 'Under the Show map button, saying where the map comes from.', fills: ['host'] },
      { key: 'mapDirections', label: 'Get directions', hint: 'The link beside a map to directions on the map’s site.' },
      { key: 'embedShow', label: 'Show content', hint: 'The button that loads embedded content, such as a booking calendar.' },
      { key: 'embedFrom', label: 'Untitled content', hint: 'The name of embedded content without a title.', fills: ['host'] },
      {
        key: 'embedLoads',
        label: 'Content note',
        hint: 'Under the Show content button, saying where the content comes from.',
        fills: ['host']
      },
      {
        key: 'embedOpen',
        label: 'Open on its site',
        hint: 'The link under embedded content to the same content on its own site.',
        fills: ['host']
      },
      {
        key: 'embedConsent',
        label: 'Embed needs consent',
        hint: 'Shown in place of an embedded widget or booking calendar until the visitor accepts, on a site that asks for consent (Site settings > Integrations and code > Integrations). The Privacy settings button is under it.',
        fills: ['host']
      }
    ]
  },
  {
    label: 'Posts',
    fields: [
      { key: 'readingTime', label: 'Reading time', hint: 'In a post’s layout, how long its text takes to read.', fills: ['count'] },
      { key: 'entryNav', label: 'Links between posts', hint: 'The name screen readers give a post’s links to the posts beside it.' },
      {
        key: 'entryPrevious',
        label: 'Previous post',
        hint: 'A post’s link to the one listed before it.',
        fills: ['title'],
        optionalFills: ['title']
      },
      {
        key: 'entryNext',
        label: 'Next post',
        hint: 'A post’s link to the one listed after it.',
        fills: ['title'],
        optionalFills: ['title']
      },
      { key: 'commentsTitle', label: 'Comments heading', hint: 'Above the comments under a post, on a collection that shows them.' },
      { key: 'commentsLoad', label: 'Load comments', hint: 'The button that loads a post’s comments, where they load on a click.' },
      {
        key: 'commentsFrom',
        label: 'Comments note',
        hint: 'Beside the Load comments button, saying which service shows the comments.',
        fills: ['provider']
      },
      {
        key: 'commentsConsent',
        label: 'Comments need consent',
        hint: 'Shown in place of a post’s comments until the visitor accepts, on a site that asks for consent (Site settings > Integrations and code > Integrations). The Privacy settings button is beside it.',
        fills: ['provider']
      },
      {
        key: 'archiveNav',
        label: 'Page links',
        hint: 'The name screen readers give the links between the pages of a blog’s index or of a category’s or tag’s archive.'
      },
      { key: 'archivePrevious', label: 'Previous page', hint: 'The link to the page of newer posts before it.' },
      { key: 'archiveNext', label: 'Next page', hint: 'The link to the page of older posts after it.' },
      { key: 'archivePage', label: 'Page link', hint: 'Read out on the link to one numbered page.', fills: ['page'] },
      { key: 'archivePageOf', label: 'Page number', hint: 'Under the heading of every page after the first.', fills: ['page', 'count'] },
      { key: 'archiveCategory', label: 'Category', hint: 'Above the category’s name on its archive page.' },
      { key: 'archiveTag', label: 'Tag', hint: 'Above the tag’s name on its archive page.' },
      { key: 'archiveAuthor', label: 'Author', hint: 'Above the author’s name on their archive page.' },
      { key: 'archiveEmpty', label: 'Nothing published', hint: 'On a blog’s index before anything is published.' },
      {
        key: 'archiveReadMore',
        label: 'Read more',
        hint: 'Under each post on a blog’s index whose layout shows it. The post’s title is its link.'
      },
      {
        key: 'archiveDescription',
        label: 'Index description',
        hint: 'What a blog’s index says of itself to search engines and link previews, when neither it nor the site has a description.',
        fills: ['collection', 'site']
      },
      {
        key: 'archiveCategoryTitle',
        label: 'Category title',
        hint: 'The title of a category’s archive in browser tabs, search results and link previews, before the site’s name, when it has no search title of its own.',
        fills: ['collection', 'category']
      },
      {
        key: 'archiveCategoryDescription',
        label: 'Category description',
        hint: 'What a category’s archive says of itself to search engines and link previews, when the category has no description.',
        fills: ['collection', 'category', 'site']
      },
      {
        key: 'archiveTagTitle',
        label: 'Tag title',
        hint: 'The title of a tag’s archive in browser tabs, search results and link previews, before the site’s name, when it has no search title of its own.',
        fills: ['collection', 'tag']
      },
      {
        key: 'archiveTagDescription',
        label: 'Tag description',
        hint: 'What a tag’s archive says of itself to search engines and link previews, when the tag has no description.',
        fills: ['collection', 'tag', 'site']
      },
      {
        key: 'archiveTermTitle',
        label: 'Term title',
        hint: 'The title of the archive of a term of another grouping in browser tabs, search results and link previews, before the site’s name, when it has no search title of its own.',
        fills: ['collection', 'term', 'grouping']
      },
      {
        key: 'archiveTermDescription',
        label: 'Term description',
        hint: 'What the archive of a term of another grouping says of itself to search engines and link previews, when the term has no description.',
        fills: ['collection', 'term', 'grouping', 'site']
      },
      {
        key: 'archiveAuthorTitle',
        label: 'Author title',
        hint: 'The title of an author’s archive in browser tabs, search results and link previews, before the site’s name.',
        fills: ['collection', 'author']
      },
      {
        key: 'archiveAuthorDescription',
        label: 'Author description',
        hint: 'What an author’s archive says of itself to search engines and link previews.',
        fills: ['collection', 'author', 'site']
      }
    ]
  },
  {
    label: 'Collection browsing',
    fields: [
      {
        key: 'browseLabel',
        label: 'Browse controls',
        hint: 'The name screen readers give the search, filters and sorting on a collection’s index.',
        fills: ['collection']
      },
      { key: 'browseSearch', label: 'Search box', hint: 'The label of the box that searches a collection’s index.' },
      { key: 'browseSort', label: 'Sort', hint: 'The label of the list that sorts a collection’s index.' },
      { key: 'browseSortDefault', label: 'Default order', hint: 'The sort that lists entries as the index does.' },
      { key: 'browseAscending', label: 'A to Z', hint: 'Sorting by a text field, first to last letter.' },
      { key: 'browseDescending', label: 'Z to A', hint: 'Sorting by a text field, last to first letter.' },
      { key: 'browseLowest', label: 'Lowest first', hint: 'Sorting by a number field, smallest first.' },
      { key: 'browseHighest', label: 'Highest first', hint: 'Sorting by a number field, largest first.' },
      { key: 'browseOldest', label: 'Oldest first', hint: 'Sorting by a date, earliest first.' },
      { key: 'browseNewest', label: 'Newest first', hint: 'Sorting by a date, latest first.' },
      {
        key: 'browseSortOption',
        label: 'Sort choice',
        hint: 'One choice of the sort list: the field and its direction.',
        fills: ['field', 'order']
      },
      { key: 'browseTitle', label: 'Title', hint: 'The entries’ titles, as the sort list names them.' },
      { key: 'browseDate', label: 'Date', hint: 'The entries’ publication dates, as the sort list names them.' },
      { key: 'browseAny', label: 'Any', hint: 'The choice of a yes/no filter that shows every entry.' },
      { key: 'browseYes', label: 'Yes', hint: 'The choice of a yes/no filter that shows the entries that are.' },
      { key: 'browseNo', label: 'No', hint: 'The choice of a yes/no filter that shows the entries that are not.' },
      { key: 'browseMin', label: 'Minimum', hint: 'The lowest number a number filter lets through.' },
      { key: 'browseMax', label: 'Maximum', hint: 'The highest number a number filter lets through.' },
      { key: 'browseRange', label: 'Reversed range', hint: 'Shown on a number filter whose minimum is above its maximum.' },
      {
        key: 'browseUnavailable',
        label: 'Options no longer offered',
        hint: 'Shown when a shared link to the index asks for a filter, option or sort it no longer offers.'
      },
      { key: 'browseClear', label: 'Clear all', hint: 'The button that clears the search, filters and sorting.' },
      {
        key: 'browseLoading',
        label: 'Loading',
        hint: 'Announced while the entries load, the first time a visitor searches, filters or sorts.'
      },
      { key: 'browseFailed', label: 'Could not load', hint: 'Shown when the entries could not load.' },
      { key: 'browseRetry', label: 'Try again', hint: 'The button that loads the entries again after they could not load.' },
      { key: 'browseNone', label: 'Nothing matches', hint: 'Shown when no entry matches.' },
      { key: 'browseOne', label: 'One match', hint: 'Announced when one entry matches.' },
      { key: 'browseMany', label: 'Several matches', hint: 'Announced when several entries match.', fills: ['count'] },
      { key: 'browseMore', label: 'Show more', hint: 'The button under the matches that shows the next ones.' },
      {
        key: 'browsePrinted',
        label: 'Matches on paper',
        hint: 'Printed in place of the controls while more entries match than the page lists.',
        fills: ['shown', 'count']
      }
    ]
  },
  {
    label: 'Shopify store',
    fields: [
      { key: 'storeShop', label: 'Shop', hint: 'The heading of the shop’s own page, and its step in each product’s breadcrumb.' },
      { key: 'storeCollections', label: 'Collections', hint: 'The heading above the store’s collections.' },
      { key: 'storeInStock', label: 'In stock', hint: 'Beside the price of a product that can be bought.' },
      { key: 'storeSoldOut', label: 'Sold out', hint: 'Beside the price of a product that can’t.' },
      { key: 'storeFrom', label: 'Price from', hint: 'The price of a product whose variants cost different amounts.', fills: ['price'] },
      { key: 'storeWas', label: 'Price before', hint: 'A product’s price before its sale, beside its price now.', fills: ['price'] },
      { key: 'storeEmpty', label: 'No products', hint: 'Shown where the store or a collection has no products.' },
      { key: 'storeNone', label: 'No products found', hint: 'Shown when no product matches a search of the store.', fills: ['query'] },
      { key: 'storeFailed', label: 'Store not reached', hint: 'Shown when the store does not answer.' },
      { key: 'storeMore', label: 'Show more products', hint: 'The link to the next products.' },
      {
        key: 'storeMarket',
        label: 'Country and language',
        hint: 'The name of the selector after the footer where a buyer chooses the country and language they shop in, on a store that sells in more than one.'
      },
      { key: 'storeMarketCountry', label: 'Country or region', hint: 'The label of the selector’s list of countries the store sells to.' },
      { key: 'storeMarketLanguage', label: 'Language', hint: 'The label of the selector’s list of languages the store sells in.' },
      {
        key: 'storeMarketApply',
        label: 'Update country and language',
        hint: 'The selector’s button that moves the buyer to the country and language they chose.'
      },
      { key: 'storeMarketFailed', label: 'Country not changed', hint: 'Shown when the buyer’s country or language could not be changed.' }
    ]
  },
  {
    label: 'Cart',
    fields: [
      {
        key: 'cart',
        label: 'Cart',
        hint: 'The header’s Cart button, the cart’s heading in its drawer, and the cart page’s title, on a site that sells from a Shopify store.'
      },
      { key: 'cartItemsOne', label: 'One item', hint: 'Said with the Cart button’s name when the cart holds one item.' },
      {
        key: 'cartItemsMany',
        label: 'Several items',
        hint: 'Said with the Cart button’s name when the cart holds several items.',
        fills: ['count']
      },
      { key: 'cartClose', label: 'Close cart', hint: 'The button that closes the cart drawer.' },
      { key: 'cartViewCart', label: 'View cart', hint: 'The cart drawer’s link to the cart page.' },
      { key: 'cartLoading', label: 'Loading', hint: 'Shown while the cart loads.' },
      { key: 'cartEmpty', label: 'Empty cart', hint: 'Shown when the cart has nothing in it.' },
      { key: 'cartQuantity', label: 'Quantity', hint: 'The name screen readers give an item’s − and + buttons together.', fills: ['item'] },
      { key: 'cartIncrease', label: 'More of an item', hint: 'The name screen readers give an item’s + button.', fills: ['item'] },
      { key: 'cartDecrease', label: 'Fewer of an item', hint: 'The name screen readers give an item’s − button.', fills: ['item'] },
      {
        key: 'cartRemove',
        label: 'Remove an item',
        hint: 'The name screen readers give the button that takes an item out of the cart.',
        fills: ['item']
      },
      { key: 'cartDiscountLabel', label: 'Discount code', hint: 'The label of the box buyers type a discount code in.' },
      { key: 'cartDiscountApply', label: 'Apply', hint: 'The button that applies the discount code typed.' },
      {
        key: 'cartDiscountRemove',
        label: 'Remove a discount code',
        hint: 'The name screen readers give the button that takes a discount code off.',
        fills: ['code']
      },
      { key: 'cartDiscountApplied', label: 'Discount applied', hint: 'Said when the store takes a discount code.', fills: ['code'] },
      {
        key: 'cartDiscountRefused',
        label: 'Discount not applied',
        hint: 'Said when the store does not take a discount code for the cart.',
        fills: ['code']
      },
      { key: 'cartSubtotal', label: 'Subtotal', hint: 'The cart’s total before discounts, as the store works it out.' },
      { key: 'cartTotal', label: 'Total', hint: 'The cart’s total, as the store works it out.' },
      { key: 'cartEstimated', label: 'Estimated', hint: 'Shown beside a total the store gives as an estimate.' },
      { key: 'cartTaxNote', label: 'Shipping and taxes', hint: 'Shown under the totals.' },
      { key: 'cartCheckout', label: 'Checkout', hint: 'The button that takes the buyer to the store’s checkout.' },
      { key: 'cartDemoCheckout', label: 'Demo checkout', hint: 'The checkout button of a Mock.shop demo store.' },
      {
        key: 'cartDemoNote',
        label: 'Demo store',
        hint: 'Shown in the cart of a Mock.shop demo store, and when its checkout button is pressed.'
      },
      {
        key: 'cartPreviewNote',
        label: 'Checkout in the preview',
        hint: 'Shown when the checkout button is pressed in the editor’s preview.'
      },
      { key: 'cartAdded', label: 'Added', hint: 'Announced when an item is added to the cart.' },
      { key: 'cartUpdated', label: 'Updated', hint: 'Announced when the cart changes.' },
      { key: 'cartRemoved', label: 'Removed', hint: 'Announced when an item is taken out of the cart.' },
      { key: 'cartExpired', label: 'New cart', hint: 'Said when the buyer’s last cart expired or was checked out.' },
      { key: 'cartFailed', label: 'Could not change', hint: 'Said when a change to the cart could not be made.' },
      {
        key: 'cartUnconfirmed',
        label: 'Could not confirm',
        hint: 'Said when the store’s answer to a change never came, so the change may or may not have been made.'
      },
      { key: 'cartIncomplete', label: 'Some items missing', hint: 'Said when some items in a large cart could not be shown.' },
      { key: 'cartCheckoutFailed', label: 'Could not check out', hint: 'Said when the store’s checkout could not be opened.' },
      { key: 'cartRetry', label: 'Try again', hint: 'The button that loads the cart again after it could not load.' },
      {
        key: 'cartMarketCurrency',
        label: 'Cart in a new currency',
        hint: 'Said when the buyer’s new country prices the cart in another currency.',
        fills: ['currency']
      },
      {
        key: 'cartMarketUnavailable',
        label: 'Not sold in the new country',
        hint: 'Said of each item in the cart that can’t be bought in the buyer’s new country.',
        fills: ['item']
      },
      {
        key: 'cartMarketRepriced',
        label: 'Price changed in the new country',
        hint: 'Said of each item in the cart whose price changed in the buyer’s new country.',
        fills: ['item']
      },
      {
        key: 'cartUnavailableNote',
        label: 'Items that can’t be bought',
        hint: 'Shown above the items in the cart the store can no longer sell (sold out, or not sold in the buyer’s country), while there are any. The buyer can remove them, and still check out the rest.'
      },
      { key: 'cartSoldOut', label: 'Sold out', hint: 'Said of an item in the cart the store has sold out of.' },
      {
        key: 'cartNotSoldIn',
        label: 'Not sold in the buyer’s country',
        hint: 'Said of an item in the cart the store doesn’t sell in the country the buyer moved their cart to.',
        fills: ['country']
      }
    ]
  },
  {
    label: 'Shop',
    fields: [
      {
        key: 'shopAdd',
        label: 'Add to cart',
        hint: 'The button that adds a product to the cart, when its component has no words of its own.'
      },
      { key: 'shopAdding', label: 'Adding', hint: 'Announced while a product is being added.' },
      { key: 'shopAdded', label: 'Added', hint: 'Announced when a product has been added.' },
      { key: 'shopAddFailed', label: 'Could not add', hint: 'Shown when a product could not be added.' },
      { key: 'shopNoCart', label: 'No cart', hint: 'Shown when a visitor adds a product on a site that has no cart.' },
      { key: 'shopInStock', label: 'In stock', hint: 'The stock of a choice that can be bought.' },
      { key: 'shopSoldOut', label: 'Sold out', hint: 'The badge, option and button of what is sold out.' },
      {
        key: 'shopUnavailable',
        label: 'Unavailable option',
        hint: 'Beside an option the product does not come in with the others chosen.'
      },
      { key: 'shopNoChoice', label: 'Unavailable combination', hint: 'Shown when the product does not come in the options chosen.' },
      { key: 'shopSubscription', label: 'Subscription only', hint: 'Shown for a product Shopify sells only as a subscription.' },
      { key: 'shopSale', label: 'Sale', hint: 'The badge of a product whose price is reduced.' },
      { key: 'shopWas', label: 'Regular price', hint: 'Read by screen readers before the price struck through.' },
      { key: 'shopFrom', label: 'Lowest price', hint: 'The price of a product whose choices cost different amounts.', fills: ['price'] },
      { key: 'shopQuantity', label: 'Quantity', hint: 'The label of how many to buy.' },
      { key: 'shopLess', label: 'Decrease quantity', hint: 'The button that lowers the quantity.' },
      { key: 'shopMore', label: 'Increase quantity', hint: 'The button that raises the quantity.' },
      { key: 'shopImage', label: 'Product image', hint: 'The name of each thumbnail in a product gallery.', fills: ['index', 'count'] },
      { key: 'shopApply', label: 'Apply', hint: 'The button that applies a price range.' },
      { key: 'shopSortFeatured', label: 'Featured', hint: 'Sorting by the collection’s own order.' },
      { key: 'shopSortBest', label: 'Best selling', hint: 'Sorting by sales.' },
      { key: 'shopSortNewest', label: 'Newest first', hint: 'Sorting by date added.' },
      { key: 'shopSortPriceUp', label: 'Price, low to high', hint: 'Sorting by price, cheapest first.' },
      { key: 'shopSortPriceDown', label: 'Price, high to low', hint: 'Sorting by price, dearest first.' },
      { key: 'shopPrice', label: 'Price', hint: 'The label of a product’s price, and of the price range filter.' },
      { key: 'shopProduct', label: 'Product', hint: 'Marks a search suggestion that leads to a product.' },
      { key: 'shopCollection', label: 'Collection', hint: 'Marks a search suggestion that leads to a collection.' },
      {
        key: 'shopPriceInvalid',
        label: 'Price not a number',
        hint: 'Shown when a price filter field holds something that is not a number.'
      }
    ]
  },
  {
    label: 'Privacy',
    fields: [
      {
        key: 'consentTitle',
        label: 'Consent heading',
        hint: 'The heading of the banner that asks visitors before analytics, marketing and other companies’ resources load, on a site that asks (Site settings > Integrations and code > Integrations).'
      },
      {
        key: 'consentMessage',
        label: 'Consent question',
        hint: 'What the banner asks. Name the services and what they are for, and say where your privacy policy is.'
      },
      { key: 'consentAccept', label: 'Accept', hint: 'The banner’s button that lets what waits load.' },
      { key: 'consentReject', label: 'Reject', hint: 'The banner’s button that keeps them from loading. It looks the same as Accept.' },
      {
        key: 'consentSettings',
        label: 'Privacy settings button',
        hint: 'The button after the footer that opens the banner again, to change the choice.'
      },
      {
        key: 'consentClose',
        label: 'Close',
        hint: 'The banner’s button, shown when it is opened again from Privacy settings, that closes it and keeps the choice made.'
      },
      {
        key: 'consentAnalytics',
        label: 'Analytics choice',
        hint: 'The banner’s checkbox for visit counts and the other services that are not advertising, on a site with an advertising service.'
      },
      { key: 'consentAnalyticsInfo', label: 'Analytics description', hint: 'What the banner says under Analytics.' },
      {
        key: 'consentMarketing',
        label: 'Marketing choice',
        hint: 'The banner’s checkbox for advertising services, on a site with one (such as Google Ads, the Meta Pixel, the Pinterest Tag, the TikTok Pixel or the LinkedIn Insight Tag).'
      },
      { key: 'consentMarketingInfo', label: 'Marketing description', hint: 'What the banner says under Marketing.' },
      {
        key: 'consentAcceptAll',
        label: 'Accept all',
        hint: 'The button that agrees to Analytics and Marketing at once, on a banner with both.'
      },
      {
        key: 'consentRejectAll',
        label: 'Reject all',
        hint: 'The button that refuses Analytics and Marketing at once. It looks the same as Accept all.'
      },
      { key: 'consentSave', label: 'Save choices', hint: 'The button that keeps the boxes as they are ticked.' }
    ]
  }
];

const EN: VisitorText = {
  skipLink: 'Skip to content',
  menu: 'Menu',
  mainNav: 'Main',
  submenu: '{link} submenu',
  home: 'Home',
  searchLink: 'Search this site',
  breadcrumb: 'Breadcrumb',
  themeToggle: 'Dark mode',
  languages: 'Language',
  formSubmit: 'Send message',
  formSending: 'Sending…',
  formSendingStatus: 'Sending your message…',
  formSent: 'Thank you. Your message has been sent.',
  formFailed: 'Sorry, your message could not be sent. Please try again or contact us directly.',
  formUnconfirmed: 'Your message may not have been sent. What you entered is still here, so you can send it again.',
  formNotConnected: 'This form is not connected to a form service yet, so it cannot be sent.',
  formDuplicateNames: 'Two fields of this form have the same name, so it cannot be sent.',
  formNoChoices: 'A question in this form has no answers to choose from yet, so it cannot be sent.',
  formChoose: 'Choose an answer',
  formChooseSome: 'Choose at least one answer.',
  formHoneypot: 'Leave this field empty',
  formCheck: 'A security check appears here before you can send. It needs JavaScript.',
  formCheckNeeded: 'Complete the security check, then send again.',
  formCheckConsent:
    'This form needs a security check from Cloudflare before it can send. To use it, accept optional services in the privacy settings.',
  formCheckFailed:
    'The security check did not load or finish, so this form cannot be sent yet. Check your connection or content blocker, then try again.',
  formCheckRetry: 'Try again',
  formField: 'Field {number}',
  formQuestion: 'Question {number}',
  formTypeEmail: 'Email',
  formTypePhone: 'Phone',
  formTypeUrl: 'Web address',
  formTypeNumber: 'Number',
  formTypeDate: 'Date',
  formTypeTime: 'Time',
  formTypeFile: 'File',
  formConsentUnstated: 'This consent box has no wording to agree to, so the form cannot be sent.',
  formNeedsScript: 'This form needs JavaScript to check your answers before it can be sent.',
  searchLandmark: 'Site search',
  searchLabel: 'Search for',
  searchButton: 'Search',
  searchClear: 'Clear search',
  searchEmpty: 'Type a word or phrase to search for.',
  searchSearching: 'Searching…',
  searchFailed: 'The search could not load. Reload the page and try again.',
  searchUnavailable: 'Searching this site needs JavaScript. Turn it on in your browser and reload the page.',
  searchNone: 'No pages match “{query}”.',
  searchAdvice: 'Try fewer or different words.',
  searchShort: 'Type at least two characters to search.',
  searchOne: '1 page matches “{query}”.',
  searchMany: '{count} pages match “{query}”.',
  searchLimited: '{count} pages match “{query}”. The first {shown} are shown; add words to narrow the search.',
  searchResults: 'Pages matching {query}',
  imageOpen: 'View full image',
  imageDialog: 'Full image',
  imageClose: 'Close',
  imagePrevious: 'Previous image',
  imageNext: 'Next image',
  imageCount: '{index} of {count}',
  carouselLabel: 'Slides',
  carouselPrevious: 'Previous',
  carouselNext: 'Next',
  carouselOne: 'Slide {index} of {count}',
  carouselMany: 'Slides {first}–{last} of {count}',
  actionCopied: 'Copied to the clipboard.',
  actionCopyFailed: 'Couldn’t copy to the clipboard.',
  actionWorking: 'Working…',
  actionDone: 'Done.',
  actionFailed: 'Something went wrong. Please try again.',
  filterLabel: 'Filter by category',
  filterAll: 'All',
  filterOne: '1 item showing',
  filterMany: '{count} items showing',
  videoPlay: 'Play video',
  videoPause: 'Pause video',
  tickerPause: 'Pause logos',
  tickerPlay: 'Play logos',
  videoFrom: 'Video from {host}',
  videoLoads: 'Loads the player from {host}',
  audioLabel: 'Audio recording',
  audioKicker: 'Listen',
  audioPlay: 'Play recording',
  audioPause: 'Pause recording',
  audioSeek: 'Position in recording',
  mapShow: 'Show map',
  mapOf: 'Map of {place}',
  mapLoads: 'Loads the map from {host}',
  mapDirections: 'Get directions',
  embedShow: 'Show content',
  embedFrom: 'Content from {host}',
  embedLoads: 'Loads from {host}',
  embedOpen: 'Open on {host}',
  embedConsent: 'This content loads from {host}. To see it, accept optional services in the privacy settings.',
  tableRegion: 'Table',
  tableScroll: 'Scroll for more columns',
  redirect: 'This page has moved. Continue to its new address.',
  readingTime: '{count} min read',
  entryNav: 'Previous and next',
  entryPrevious: 'Previous: {title}',
  entryNext: 'Next: {title}',
  commentsTitle: 'Comments',
  commentsLoad: 'Load comments',
  commentsFrom: 'Comments are provided by {provider}.',
  commentsConsent: 'Comments are provided by {provider}. To see them, accept optional services in the privacy settings.',
  archiveNav: 'Pages',
  archivePrevious: 'Previous page',
  archiveNext: 'Next page',
  archivePage: 'Page {page}',
  archivePageOf: 'Page {page} of {count}',
  archiveCategory: 'Category',
  archiveTag: 'Tag',
  archiveAuthor: 'Author',
  archiveEmpty: 'Nothing has been published here yet.',
  archiveReadMore: 'Read more',
  archiveDescription: '{collection} from {site}.',
  archiveCategoryTitle: '{collection} filed under {category}',
  archiveCategoryDescription: '{collection} filed under {category}, from {site}.',
  browseLabel: 'Browse {collection}',
  browseSearch: 'Search',
  browseSort: 'Sort by',
  browseSortDefault: 'Default order',
  browseAscending: 'A to Z',
  browseDescending: 'Z to A',
  browseLowest: 'Lowest first',
  browseHighest: 'Highest first',
  browseOldest: 'Oldest first',
  browseNewest: 'Newest first',
  browseSortOption: '{field}: {order}',
  browseTitle: 'Title',
  browseDate: 'Date',
  browseAny: 'Any',
  browseYes: 'Yes',
  browseNo: 'No',
  browseMin: 'Minimum',
  browseMax: 'Maximum',
  browseRange: 'The minimum must be at or below the maximum.',
  browseUnavailable: 'This link includes options that are no longer available.',
  browseClear: 'Clear all',
  browseLoading: 'Loading…',
  browseFailed: 'The list could not load.',
  browseRetry: 'Try again',
  browseNone: 'Nothing matches.',
  browseOne: '1 match',
  browseMany: '{count} matches',
  browseMore: 'Show more',
  browsePrinted: '{shown} of {count} matches shown',
  shopAdd: 'Add to cart',
  shopAdding: 'Adding…',
  shopAdded: 'Added to cart.',
  shopAddFailed: 'This could not be added to the cart. Please try again.',
  shopNoCart: 'The cart is not available here yet.',
  shopInStock: 'In stock',
  shopSoldOut: 'Sold out',
  shopUnavailable: 'Unavailable',
  shopNoChoice: 'This combination is not available.',
  shopSubscription: 'This product is sold by subscription only.',
  shopSale: 'Sale',
  shopWas: 'Regular price',
  shopFrom: 'From {price}',
  shopQuantity: 'Quantity',
  shopLess: 'Decrease quantity',
  shopMore: 'Increase quantity',
  shopImage: 'Show image {index} of {count}',
  shopApply: 'Apply',
  shopSortFeatured: 'Featured',
  shopSortBest: 'Best selling',
  shopSortNewest: 'Newest first',
  shopSortPriceUp: 'Price, low to high',
  shopSortPriceDown: 'Price, high to low',
  shopPrice: 'Price',
  shopProduct: 'Product',
  shopCollection: 'Collection',
  shopPriceInvalid: 'Enter a price as a number.',
  archiveTagTitle: '{collection} tagged {tag}',
  archiveTagDescription: '{collection} tagged {tag}, from {site}.',
  archiveTermTitle: '{collection} in {term} ({grouping})',
  archiveTermDescription: '{collection} in {term} ({grouping}), from {site}.',
  archiveAuthorTitle: '{collection} by {author}',
  archiveAuthorDescription: '{collection} by {author}, from {site}.',
  notFoundHeading: 'Page not found',
  notFoundMessage: 'Sorry, there is no page at this address. It may have moved, or the address may be mistyped.',
  notFoundLinkLabel: 'Go to the home page',
  consentTitle: 'Privacy choices',
  consentMessage:
    'May we use optional services from other companies, such as analytics, marketing and fonts? Some may store cookies. You can change your choice at any time.',
  consentAccept: 'Accept',
  consentReject: 'Reject',
  consentSettings: 'Privacy settings',
  storeShop: 'Shop',
  storeCollections: 'Collections',
  storeInStock: 'In stock',
  storeSoldOut: 'Sold out',
  storeFrom: 'From {price}',
  storeWas: 'Was {price}',
  storeEmpty: 'There are no products to show yet.',
  storeNone: 'No products match “{query}”.',
  storeFailed: 'The store could not be reached. Try again in a moment.',
  storeMore: 'Show more products',
  storeMarket: 'Country and language',
  storeMarketCountry: 'Country or region',
  storeMarketLanguage: 'Language',
  storeMarketApply: 'Update',
  storeMarketFailed: 'Your country or language couldn’t be changed. Try again.',
  consentClose: 'Close',
  consentAnalytics: 'Analytics',
  consentAnalyticsInfo:
    'Counts visits and how the site is used, and loads services such as fonts, embedded content and security checks on forms.',
  consentMarketing: 'Marketing',
  consentMarketingInfo: 'Lets advertisers measure their ads, and may track your visits on other websites.',
  consentAcceptAll: 'Accept all',
  consentRejectAll: 'Reject all',
  consentSave: 'Save choices',
  cart: 'Cart',
  cartItemsOne: '1 item',
  cartItemsMany: '{count} items',
  cartClose: 'Close cart',
  cartViewCart: 'View cart',
  cartLoading: 'Loading your cart…',
  cartEmpty: 'Your cart is empty.',
  cartQuantity: 'Quantity of {item}',
  cartIncrease: 'Add one more {item}',
  cartDecrease: 'Remove one {item}',
  cartRemove: 'Remove {item}',
  cartDiscountLabel: 'Discount code',
  cartDiscountApply: 'Apply',
  cartDiscountRemove: 'Remove discount code {code}',
  cartDiscountApplied: 'Discount code {code} applied.',
  cartDiscountRefused: 'Discount code {code} can’t be used with this cart.',
  cartSubtotal: 'Subtotal',
  cartTotal: 'Total',
  cartEstimated: 'estimated',
  cartTaxNote: 'Shipping and taxes are worked out at checkout.',
  cartCheckout: 'Check out',
  cartDemoCheckout: 'Demo checkout',
  cartDemoNote: 'This is a demo store: checkout is simulated, and no order is placed.',
  cartPreviewNote: 'Checkout is turned off in the preview.',
  cartAdded: 'Added to your cart.',
  cartUpdated: 'Your cart was updated.',
  cartRemoved: 'Removed from your cart.',
  cartExpired: 'Your last cart expired or was checked out, so a new cart has started.',
  cartFailed: 'Your cart couldn’t be changed. Try again.',
  cartUnconfirmed: 'Your last change couldn’t be confirmed. Check your cart before you check out.',
  cartIncomplete: 'Some items in your cart couldn’t be shown. Try again before you check out.',
  cartCheckoutFailed: 'Checkout couldn’t be opened. Try again.',
  cartRetry: 'Try again',
  cartMarketCurrency: 'Your cart is now priced in {currency}.',
  cartMarketUnavailable: '{item} can’t be bought in your new country.',
  cartMarketRepriced: 'The price of {item} changed.',
  cartUnavailableNote: 'These items can’t be bought right now.',
  cartSoldOut: 'Sold out',
  cartNotSoldIn: 'Not sold in {country}'
};

const AR: VisitorText = {
  skipLink: 'انتقل إلى المحتوى',
  menu: 'القائمة',
  mainNav: 'القائمة الرئيسية',
  submenu: 'قائمة {link} الفرعية',
  home: 'الصفحة الرئيسية',
  searchLink: 'ابحث في الموقع',
  breadcrumb: 'مسار التنقل',
  themeToggle: 'الوضع الداكن',
  languages: 'اللغة',
  formSubmit: 'إرسال الرسالة',
  formSending: 'جارٍ الإرسال…',
  formSendingStatus: 'جارٍ إرسال رسالتك…',
  formSent: 'شكرًا لك. تم إرسال رسالتك.',
  formFailed: 'عذرًا، تعذّر إرسال رسالتك. يُرجى المحاولة مرة أخرى أو التواصل معنا مباشرة.',
  formUnconfirmed: 'ربما لم تُرسَل رسالتك. ما أدخلته ما زال هنا، ويمكنك إرسالها مرة أخرى.',
  formNotConnected: 'هذا النموذج غير متصل بخدمة نماذج بعد، لذا لا يمكن إرساله.',
  formDuplicateNames: 'في هذا النموذج حقلان بالاسم نفسه، لذا لا يمكن إرساله.',
  formNoChoices: 'في هذا النموذج سؤال ليست له إجابات للاختيار منها بعد، لذا لا يمكن إرساله.',
  formChoose: 'اختر إجابة',
  formChooseSome: 'اختر إجابة واحدة على الأقل.',
  formHoneypot: 'اترك هذا الحقل فارغًا',
  formCheck: 'يظهر هنا فحص أمان قبل أن تتمكن من الإرسال. يتطلب ذلك JavaScript.',
  formCheckNeeded: 'أكمل فحص الأمان، ثم أرسل مرة أخرى.',
  formCheckConsent: 'يحتاج هذا النموذج إلى فحص أمان من Cloudflare قبل إرساله. لاستخدامه، اقبل الخدمات الاختيارية في إعدادات الخصوصية.',
  formCheckFailed:
    'لم يُحمَّل فحص الأمان أو لم يكتمل، لذلك لا يمكن إرسال هذا النموذج بعد. تحقق من اتصالك أو من أداة حظر المحتوى، ثم حاول مرة أخرى.',
  formCheckRetry: 'حاول مرة أخرى',
  formField: 'الحقل {number}',
  formQuestion: 'السؤال {number}',
  formTypeEmail: 'البريد الإلكتروني',
  formTypePhone: 'الهاتف',
  formTypeUrl: 'عنوان الويب',
  formTypeNumber: 'الرقم',
  formTypeDate: 'التاريخ',
  formTypeTime: 'الوقت',
  formTypeFile: 'الملف',
  formConsentUnstated: 'مربع الموافقة هذا بلا نص للموافقة عليه، لذا لا يمكن إرسال النموذج.',
  formNeedsScript: 'يحتاج هذا النموذج إلى JavaScript للتحقق من إجاباتك قبل إرساله.',
  searchLandmark: 'البحث في الموقع',
  searchLabel: 'ابحث عن',
  searchButton: 'بحث',
  searchClear: 'مسح البحث',
  searchEmpty: 'اكتب كلمة أو عبارة للبحث عنها.',
  searchSearching: 'جارٍ البحث…',
  searchFailed: 'تعذّر تحميل البحث. أعد تحميل الصفحة وحاول مرة أخرى.',
  searchUnavailable: 'يحتاج البحث في هذا الموقع إلى JavaScript. فعّله في متصفحك ثم أعد تحميل الصفحة.',
  searchNone: 'لا توجد صفحات تطابق «{query}».',
  searchAdvice: 'جرّب كلمات أقل أو مختلفة.',
  searchShort: 'اكتب حرفين على الأقل للبحث.',
  searchOne: 'صفحة واحدة تطابق «{query}».',
  searchMany: 'عدد الصفحات التي تطابق «{query}»: {count}.',
  searchLimited: 'عدد الصفحات التي تطابق «{query}»: {count}. تظهر أول {shown} منها؛ أضف كلمات لتضييق البحث.',
  searchResults: 'نتائج البحث عن {query}',
  imageOpen: 'عرض الصورة كاملة',
  imageDialog: 'الصورة كاملة',
  imageClose: 'إغلاق',
  imagePrevious: 'الصورة السابقة',
  imageNext: 'الصورة التالية',
  imageCount: '{index} من {count}',
  carouselLabel: 'الشرائح',
  carouselPrevious: 'السابق',
  carouselNext: 'التالي',
  carouselOne: 'الشريحة {index} من {count}',
  carouselMany: 'الشرائح {first}–{last} من {count}',
  actionCopied: 'تم النسخ إلى الحافظة.',
  actionCopyFailed: 'تعذّر النسخ إلى الحافظة.',
  actionWorking: 'جارٍ التنفيذ…',
  actionDone: 'تم.',
  actionFailed: 'حدث خطأ ما. يُرجى المحاولة مرة أخرى.',
  filterLabel: 'التصفية حسب التصنيف',
  filterAll: 'الكل',
  filterOne: 'يظهر عنصر واحد',
  filterMany: 'عدد العناصر الظاهرة: {count}',
  videoPlay: 'تشغيل الفيديو',
  videoPause: 'إيقاف الفيديو مؤقتًا',
  tickerPause: 'إيقاف حركة الشعارات مؤقتًا',
  tickerPlay: 'استئناف حركة الشعارات',
  videoFrom: 'فيديو من {host}',
  videoLoads: 'يُحمَّل المشغّل من {host}',
  audioLabel: 'تسجيل صوتي',
  audioKicker: 'استمع',
  audioPlay: 'تشغيل التسجيل',
  audioPause: 'إيقاف التسجيل مؤقتًا',
  audioSeek: 'الموضع في التسجيل',
  mapShow: 'عرض الخريطة',
  mapOf: 'خريطة {place}',
  mapLoads: 'تُحمَّل الخريطة من {host}',
  mapDirections: 'الاتجاهات',
  embedShow: 'عرض المحتوى',
  embedFrom: 'محتوى من {host}',
  embedLoads: 'يُحمَّل من {host}',
  embedOpen: 'فتح على {host}',
  embedConsent: 'يُحمَّل هذا المحتوى من {host}. لعرضه، اقبل الخدمات الاختيارية في إعدادات الخصوصية.',
  tableRegion: 'جدول',
  tableScroll: 'مرّر لعرض المزيد من الأعمدة',
  redirect: 'نُقلت هذه الصفحة. تابع إلى عنوانها الجديد.',
  readingTime: 'وقت القراءة: {count} دقيقة',
  entryNav: 'السابق والتالي',
  entryPrevious: 'السابق: {title}',
  entryNext: 'التالي: {title}',
  commentsTitle: 'التعليقات',
  commentsLoad: 'تحميل التعليقات',
  commentsFrom: 'تُقدَّم التعليقات من {provider}.',
  commentsConsent: 'تُقدَّم التعليقات من {provider}. لعرضها، اقبل الخدمات الاختيارية في إعدادات الخصوصية.',
  archiveNav: 'الصفحات',
  archivePrevious: 'الصفحة السابقة',
  archiveNext: 'الصفحة التالية',
  archivePage: 'الصفحة {page}',
  archivePageOf: 'الصفحة {page} من {count}',
  archiveCategory: 'التصنيف',
  archiveTag: 'الوسم',
  archiveAuthor: 'الكاتب',
  archiveEmpty: 'لم يُنشر شيء هنا بعد.',
  archiveReadMore: 'اقرأ المزيد',
  archiveDescription: '{collection} من {site}.',
  archiveCategoryTitle: '{collection} في تصنيف {category}',
  archiveCategoryDescription: '{collection} في تصنيف {category}، من {site}.',
  browseLabel: 'تصفّح {collection}',
  browseSearch: 'بحث',
  browseSort: 'الترتيب حسب',
  browseSortDefault: 'الترتيب الافتراضي',
  browseAscending: 'من أ إلى ي',
  browseDescending: 'من ي إلى أ',
  browseLowest: 'الأقل أولًا',
  browseHighest: 'الأعلى أولًا',
  browseOldest: 'الأقدم أولًا',
  browseNewest: 'الأحدث أولًا',
  browseSortOption: '{field}: {order}',
  browseTitle: 'العنوان',
  browseDate: 'التاريخ',
  browseAny: 'الكل',
  browseYes: 'نعم',
  browseNo: 'لا',
  browseMin: 'الحد الأدنى',
  browseMax: 'الحد الأقصى',
  browseRange: 'يجب ألا يتجاوز الحد الأدنى الحد الأقصى.',
  browseUnavailable: 'يتضمن هذا الرابط خيارات لم تعد متاحة.',
  browseClear: 'مسح الكل',
  browseLoading: 'جارٍ التحميل…',
  browseFailed: 'تعذّر تحميل القائمة.',
  browseRetry: 'إعادة المحاولة',
  browseNone: 'لا توجد نتائج مطابقة.',
  browseOne: 'نتيجة واحدة مطابقة',
  browseMany: 'عدد النتائج المطابقة: {count}',
  browseMore: 'عرض المزيد',
  browsePrinted: 'النتائج المعروضة: {shown} من {count}',
  shopAdd: 'أضف إلى السلة',
  shopAdding: 'جارٍ الإضافة…',
  shopAdded: 'تمت الإضافة إلى السلة.',
  shopAddFailed: 'تعذرت الإضافة إلى السلة. يرجى المحاولة مرة أخرى.',
  shopNoCart: 'السلة غير متاحة هنا بعد.',
  shopInStock: 'متوفر',
  shopSoldOut: 'نفدت الكمية',
  shopUnavailable: 'غير متاح',
  shopNoChoice: 'هذه المجموعة من الخيارات غير متاحة.',
  shopSubscription: 'يُباع هذا المنتج بالاشتراك فقط.',
  shopSale: 'تخفيض',
  shopWas: 'السعر العادي',
  shopFrom: 'من {price}',
  shopQuantity: 'الكمية',
  shopLess: 'تقليل الكمية',
  shopMore: 'زيادة الكمية',
  shopImage: 'عرض الصورة {index} من {count}',
  shopApply: 'تطبيق',
  shopSortFeatured: 'مميز',
  shopSortBest: 'الأكثر مبيعًا',
  shopSortNewest: 'الأحدث أولاً',
  shopSortPriceUp: 'السعر من الأقل إلى الأعلى',
  shopSortPriceDown: 'السعر من الأعلى إلى الأقل',
  shopPrice: 'السعر',
  shopProduct: 'المنتج',
  shopCollection: 'المجموعة',
  shopPriceInvalid: 'أدخل السعر رقمًا.',
  archiveTagTitle: '{collection} بالوسم {tag}',
  archiveTagDescription: '{collection} بالوسم {tag}، من {site}.',
  archiveTermTitle: '{collection} في {term} ({grouping})',
  archiveTermDescription: '{collection} في {term} ({grouping})، من {site}.',
  archiveAuthorTitle: '{collection} بقلم {author}',
  archiveAuthorDescription: '{collection} بقلم {author}، من {site}.',
  notFoundHeading: 'الصفحة غير موجودة',
  notFoundMessage: 'عذرًا، لا توجد صفحة على هذا العنوان. ربما نُقلت، أو ربما كُتب العنوان بشكل خاطئ.',
  notFoundLinkLabel: 'الانتقال إلى الصفحة الرئيسية',
  consentTitle: 'خيارات الخصوصية',
  consentMessage:
    'هل تسمح لنا باستخدام خدمات اختيارية من شركات أخرى، مثل التحليلات والتسويق والخطوط؟ قد يحفظ بعضها ملفات تعريف الارتباط. يمكنك تغيير اختيارك في أي وقت.',
  consentAccept: 'قبول',
  consentReject: 'رفض',
  consentSettings: 'إعدادات الخصوصية',
  storeShop: 'المتجر',
  storeCollections: 'المجموعات',
  storeInStock: 'متوفر',
  storeSoldOut: 'نفدت الكمية',
  storeFrom: 'ابتداءً من {price}',
  storeWas: 'السعر السابق {price}',
  storeEmpty: 'لا توجد منتجات لعرضها بعد.',
  storeNone: 'لا توجد منتجات تطابق «{query}».',
  storeFailed: 'تعذّر الوصول إلى المتجر. حاول مرة أخرى بعد قليل.',
  storeMore: 'عرض المزيد من المنتجات',
  storeMarket: 'البلد واللغة',
  storeMarketCountry: 'البلد أو المنطقة',
  storeMarketLanguage: 'اللغة',
  storeMarketApply: 'تحديث',
  storeMarketFailed: 'تعذّر تغيير البلد أو اللغة. حاول مرة أخرى.',
  consentClose: 'إغلاق',
  consentAnalytics: 'التحليلات',
  consentAnalyticsInfo: 'تحسب الزيارات وطريقة استخدام الموقع، وتحمّل خدمات مثل الخطوط والمحتوى المضمّن وفحوص الأمان في النماذج.',
  consentMarketing: 'التسويق',
  consentMarketingInfo: 'تتيح للمعلنين قياس أداء إعلاناتهم، وقد تتتبّع زياراتك على مواقع أخرى.',
  consentAcceptAll: 'قبول الكل',
  consentRejectAll: 'رفض الكل',
  consentSave: 'حفظ الاختيارات',
  cart: 'السلة',
  cartItemsOne: 'منتج واحد',
  cartItemsMany: '{count} منتجات',
  cartClose: 'إغلاق السلة',
  cartViewCart: 'عرض السلة',
  cartLoading: 'جارٍ تحميل سلتك…',
  cartEmpty: 'سلتك فارغة.',
  cartQuantity: 'كمية {item}',
  cartIncrease: 'إضافة قطعة أخرى من {item}',
  cartDecrease: 'إزالة قطعة من {item}',
  cartRemove: 'إزالة {item}',
  cartDiscountLabel: 'رمز الخصم',
  cartDiscountApply: 'تطبيق',
  cartDiscountRemove: 'إزالة رمز الخصم {code}',
  cartDiscountApplied: 'تم تطبيق رمز الخصم {code}.',
  cartDiscountRefused: 'لا يمكن استخدام رمز الخصم {code} مع هذه السلة.',
  cartSubtotal: 'المجموع الفرعي',
  cartTotal: 'الإجمالي',
  cartEstimated: 'تقديري',
  cartTaxNote: 'تُحتسب رسوم الشحن والضرائب عند الدفع.',
  cartCheckout: 'الدفع',
  cartDemoCheckout: 'دفع تجريبي',
  cartDemoNote: 'هذا متجر تجريبي: الدفع محاكاة فقط، ولا يُنشأ أي طلب.',
  cartPreviewNote: 'الدفع متوقف في المعاينة.',
  cartAdded: 'تمت الإضافة إلى سلتك.',
  cartUpdated: 'تم تحديث سلتك.',
  cartRemoved: 'تمت الإزالة من سلتك.',
  cartExpired: 'انتهت صلاحية سلتك السابقة أو تم الدفع لها، لذا بدأت سلة جديدة.',
  cartFailed: 'تعذّر تغيير سلتك. حاول مرة أخرى.',
  cartUnconfirmed: 'تعذّر تأكيد آخر تغيير. راجع سلتك قبل الدفع.',
  cartIncomplete: 'تعذّر عرض بعض المنتجات في سلتك. حاول مرة أخرى قبل الدفع.',
  cartCheckoutFailed: 'تعذّر فتح صفحة الدفع. حاول مرة أخرى.',
  cartRetry: 'إعادة المحاولة',
  cartMarketCurrency: 'أصبحت أسعار سلتك الآن بعملة {currency}.',
  cartMarketUnavailable: 'لا يمكن شراء {item} في بلدك الجديد.',
  cartMarketRepriced: 'تغيّر سعر {item}.',
  cartUnavailableNote: 'لا يمكن شراء هذه المنتجات حاليًا.',
  cartSoldOut: 'نفدت الكمية',
  cartNotSoldIn: 'غير متاح في {country}'
};

const HE: VisitorText = {
  skipLink: 'דילוג לתוכן',
  menu: 'תפריט',
  mainNav: 'תפריט ראשי',
  submenu: 'תפריט המשנה של {link}',
  home: 'דף הבית',
  searchLink: 'חיפוש באתר',
  breadcrumb: 'פירורי לחם',
  themeToggle: 'מצב כהה',
  languages: 'שפה',
  formSubmit: 'שליחת ההודעה',
  formSending: 'בשליחה…',
  formSendingStatus: 'ההודעה שלך נשלחת…',
  formSent: 'תודה. ההודעה שלך נשלחה.',
  formFailed: 'מצטערים, לא ניתן היה לשלוח את ההודעה. אפשר לנסות שוב או לפנות אלינו ישירות.',
  formUnconfirmed: 'ייתכן שההודעה לא נשלחה. מה שהזנת עדיין כאן, ואפשר לשלוח אותה שוב.',
  formNotConnected: 'הטופס הזה עדיין לא מחובר לשירות טפסים, ולכן אי אפשר לשלוח אותו.',
  formDuplicateNames: 'לשני שדות בטופס הזה יש אותו שם, ולכן אי אפשר לשלוח אותו.',
  formNoChoices: 'לשאלה בטופס הזה עדיין אין תשובות לבחירה, ולכן אי אפשר לשלוח אותו.',
  formChoose: 'בחירת תשובה',
  formChooseSome: 'יש לבחור תשובה אחת לפחות.',
  formHoneypot: 'יש להשאיר את השדה הזה ריק',
  formCheck: 'בדיקת אבטחה מופיעה כאן לפני השליחה. נדרש JavaScript.',
  formCheckNeeded: 'יש להשלים את בדיקת האבטחה ואז לשלוח שוב.',
  formCheckConsent: 'לפני השליחה, הטופס הזה דורש בדיקת אבטחה של Cloudflare. כדי להשתמש בו, יש לאשר שירותים אופציונליים בהגדרות הפרטיות.',
  formCheckFailed: 'בדיקת האבטחה לא נטענה או לא הושלמה, ולכן עדיין אי אפשר לשלוח את הטופס. יש לבדוק את החיבור או את חוסם התוכן ולנסות שוב.',
  formCheckRetry: 'ניסיון נוסף',
  formField: 'שדה {number}',
  formQuestion: 'שאלה {number}',
  formTypeEmail: 'אימייל',
  formTypePhone: 'טלפון',
  formTypeUrl: 'כתובת אתר',
  formTypeNumber: 'מספר',
  formTypeDate: 'תאריך',
  formTypeTime: 'שעה',
  formTypeFile: 'קובץ',
  formConsentUnstated: 'בתיבת ההסכמה הזו אין נוסח להסכמה, ולכן אי אפשר לשלוח את הטופס.',
  formNeedsScript: 'הטופס הזה זקוק ל-JavaScript כדי לבדוק את התשובות לפני השליחה.',
  searchLandmark: 'חיפוש באתר',
  searchLabel: 'חיפוש',
  searchButton: 'חיפוש',
  searchClear: 'ניקוי החיפוש',
  searchEmpty: 'יש להקליד מילה או ביטוי לחיפוש.',
  searchSearching: 'החיפוש מתבצע…',
  searchFailed: 'לא ניתן היה לטעון את החיפוש. יש לטעון מחדש את הדף ולנסות שוב.',
  searchUnavailable: 'החיפוש באתר הזה דורש JavaScript. יש להפעיל אותו בדפדפן ולטעון מחדש את הדף.',
  searchNone: 'אין דפים שתואמים ל"{query}".',
  searchAdvice: 'כדאי לנסות פחות מילים או מילים אחרות.',
  searchShort: 'יש להקליד לפחות שני תווים כדי לחפש.',
  searchOne: 'דף אחד תואם ל"{query}".',
  searchMany: 'דפים שתואמים ל"{query}": {count}.',
  searchLimited: 'דפים שתואמים ל"{query}": {count}. מוצגים {shown} הראשונים; אפשר להוסיף מילים כדי לצמצם את החיפוש.',
  searchResults: 'תוצאות החיפוש עבור {query}',
  imageOpen: 'הצגת התמונה המלאה',
  imageDialog: 'תמונה מלאה',
  imageClose: 'סגירה',
  imagePrevious: 'התמונה הקודמת',
  imageNext: 'התמונה הבאה',
  imageCount: '{index} מתוך {count}',
  carouselLabel: 'שקופיות',
  carouselPrevious: 'הקודם',
  carouselNext: 'הבא',
  carouselOne: 'שקופית {index} מתוך {count}',
  carouselMany: 'שקופיות {first}–{last} מתוך {count}',
  actionCopied: 'הועתק ללוח.',
  actionCopyFailed: 'לא ניתן היה להעתיק ללוח.',
  actionWorking: 'מתבצע…',
  actionDone: 'בוצע.',
  actionFailed: 'משהו השתבש. נסו שוב.',
  filterLabel: 'סינון לפי קטגוריה',
  filterAll: 'הכול',
  filterOne: 'מוצג פריט אחד',
  filterMany: 'פריטים מוצגים: {count}',
  videoPlay: 'הפעלת הסרטון',
  videoPause: 'השהיית הסרטון',
  tickerPause: 'השהיית תנועת הלוגואים',
  tickerPlay: 'חידוש תנועת הלוגואים',
  videoFrom: 'סרטון מ-{host}',
  videoLoads: 'הנגן נטען מ-{host}',
  audioLabel: 'הקלטת שמע',
  audioKicker: 'האזנה',
  audioPlay: 'הפעלת ההקלטה',
  audioPause: 'השהיית ההקלטה',
  audioSeek: 'מיקום בהקלטה',
  mapShow: 'הצגת המפה',
  mapOf: 'מפה של {place}',
  mapLoads: 'המפה נטענת מ-{host}',
  mapDirections: 'הוראות הגעה',
  embedShow: 'הצגת התוכן',
  embedFrom: 'תוכן מ-{host}',
  embedLoads: 'נטען מ-{host}',
  embedOpen: 'פתיחה ב-{host}',
  embedConsent: 'התוכן הזה נטען מ-{host}. כדי לראות אותו, יש לאשר שירותים אופציונליים בהגדרות הפרטיות.',
  tableRegion: 'טבלה',
  tableScroll: 'יש לגלול כדי לראות עוד עמודות',
  redirect: 'הדף הזה הועבר. אפשר להמשיך לכתובת החדשה שלו.',
  readingTime: '{count} דק׳ קריאה',
  entryNav: 'הקודם והבא',
  entryPrevious: 'הקודם: {title}',
  entryNext: 'הבא: {title}',
  commentsTitle: 'תגובות',
  commentsLoad: 'טעינת התגובות',
  commentsFrom: 'התגובות מסופקות על ידי {provider}.',
  commentsConsent: 'התגובות מסופקות על ידי {provider}. כדי לראות אותן, יש לאשר שירותים אופציונליים בהגדרות הפרטיות.',
  archiveNav: 'עמודים',
  archivePrevious: 'העמוד הקודם',
  archiveNext: 'העמוד הבא',
  archivePage: 'עמוד {page}',
  archivePageOf: 'עמוד {page} מתוך {count}',
  archiveCategory: 'קטגוריה',
  archiveTag: 'תגית',
  archiveAuthor: 'כותב',
  archiveEmpty: 'עדיין לא פורסם כאן דבר.',
  archiveReadMore: 'להמשך קריאה',
  archiveDescription: '{collection} מאת {site}.',
  archiveCategoryTitle: '{collection} בקטגוריה {category}',
  archiveCategoryDescription: '{collection} בקטגוריה {category}, מאת {site}.',
  browseLabel: 'עיון ב-{collection}',
  browseSearch: 'חיפוש',
  browseSort: 'מיון לפי',
  browseSortDefault: 'סדר ברירת המחדל',
  browseAscending: 'א עד ת',
  browseDescending: 'ת עד א',
  browseLowest: 'מהנמוך לגבוה',
  browseHighest: 'מהגבוה לנמוך',
  browseOldest: 'מהישן לחדש',
  browseNewest: 'מהחדש לישן',
  browseSortOption: '{field}: {order}',
  browseTitle: 'כותרת',
  browseDate: 'תאריך',
  browseAny: 'הכול',
  browseYes: 'כן',
  browseNo: 'לא',
  browseMin: 'מינימום',
  browseMax: 'מקסימום',
  browseRange: 'המינימום חייב להיות קטן מהמקסימום או שווה לו.',
  browseUnavailable: 'הקישור הזה כולל אפשרויות שכבר אינן זמינות.',
  browseClear: 'ניקוי הכול',
  browseLoading: 'בטעינה…',
  browseFailed: 'לא ניתן היה לטעון את הרשימה.',
  browseRetry: 'ניסיון חוזר',
  browseNone: 'אין התאמות.',
  browseOne: 'התאמה אחת',
  browseMany: 'התאמות: {count}',
  browseMore: 'הצגת עוד',
  browsePrinted: 'תוצאות מוצגות: {shown} מתוך {count}',
  shopAdd: 'הוספה לסל',
  shopAdding: 'מתבצעת הוספה…',
  shopAdded: 'נוסף לסל.',
  shopAddFailed: 'לא ניתן היה להוסיף לסל. נסו שוב.',
  shopNoCart: 'הסל עדיין אינו זמין כאן.',
  shopInStock: 'במלאי',
  shopSoldOut: 'אזל מהמלאי',
  shopUnavailable: 'לא זמין',
  shopNoChoice: 'השילוב הזה אינו זמין.',
  shopSubscription: 'המוצר נמכר במינוי בלבד.',
  shopSale: 'מבצע',
  shopWas: 'מחיר רגיל',
  shopFrom: 'החל מ-{price}',
  shopQuantity: 'כמות',
  shopLess: 'הפחתת הכמות',
  shopMore: 'הגדלת הכמות',
  shopImage: 'הצגת תמונה {index} מתוך {count}',
  shopApply: 'החלה',
  shopSortFeatured: 'מומלצים',
  shopSortBest: 'הנמכרים ביותר',
  shopSortNewest: 'החדשים תחילה',
  shopSortPriceUp: 'מחיר, מהנמוך לגבוה',
  shopSortPriceDown: 'מחיר, מהגבוה לנמוך',
  shopPrice: 'מחיר',
  shopProduct: 'מוצר',
  shopCollection: 'קולקציה',
  shopPriceInvalid: 'יש להזין מחיר כמספר.',
  archiveTagTitle: '{collection} עם התגית {tag}',
  archiveTagDescription: '{collection} עם התגית {tag}, מאת {site}.',
  archiveTermTitle: '{collection} תחת {term} ({grouping})',
  archiveTermDescription: '{collection} תחת {term} ({grouping}), מאת {site}.',
  archiveAuthorTitle: '{collection} מאת {author}',
  archiveAuthorDescription: '{collection} מאת {author}, באתר {site}.',
  notFoundHeading: 'הדף לא נמצא',
  notFoundMessage: 'מצטערים, אין דף בכתובת הזו. ייתכן שהוא הועבר, או שהכתובת הוקלדה בטעות.',
  notFoundLinkLabel: 'מעבר לדף הבית',
  consentTitle: 'אפשרויות פרטיות',
  consentMessage:
    'האם אפשר להשתמש בשירותים אופציונליים של חברות אחרות, כמו ניתוח, שיווק וגופנים? חלקם עשויים לשמור קובצי Cookie. אפשר לשנות את הבחירה בכל עת.',
  consentAccept: 'אישור',
  consentReject: 'דחייה',
  consentSettings: 'הגדרות פרטיות',
  storeShop: 'חנות',
  storeCollections: 'קולקציות',
  storeInStock: 'במלאי',
  storeSoldOut: 'אזל מהמלאי',
  storeFrom: 'החל מ-{price}',
  storeWas: 'מחיר קודם {price}',
  storeEmpty: 'אין עדיין מוצרים להצגה.',
  storeNone: 'אין מוצרים שמתאימים ל„{query}”.',
  storeFailed: 'לא ניתן להגיע לחנות. אפשר לנסות שוב בעוד רגע.',
  storeMore: 'הצגת מוצרים נוספים',
  storeMarket: 'מדינה ושפה',
  storeMarketCountry: 'מדינה או אזור',
  storeMarketLanguage: 'שפה',
  storeMarketApply: 'עדכון',
  storeMarketFailed: 'לא ניתן היה לשנות את המדינה או השפה. כדאי לנסות שוב.',
  consentClose: 'סגירה',
  consentAnalytics: 'ניתוח',
  consentAnalyticsInfo: 'סופר ביקורים ואת אופן השימוש באתר, וטוען שירותים כמו גופנים, תוכן מוטמע ובדיקות אבטחה בטפסים.',
  consentMarketing: 'שיווק',
  consentMarketingInfo: 'מאפשר למפרסמים למדוד את המודעות שלהם, ועשוי לעקוב אחר הביקורים שלך באתרים אחרים.',
  consentAcceptAll: 'אישור הכול',
  consentRejectAll: 'דחיית הכול',
  consentSave: 'שמירת הבחירות',
  cart: 'עגלה',
  cartItemsOne: 'פריט אחד',
  cartItemsMany: '{count} פריטים',
  cartClose: 'סגירת העגלה',
  cartViewCart: 'צפייה בעגלה',
  cartLoading: 'העגלה נטענת…',
  cartEmpty: 'העגלה ריקה.',
  cartQuantity: 'כמות של {item}',
  cartIncrease: 'הוספת עוד יחידה של {item}',
  cartDecrease: 'הסרת יחידה אחת של {item}',
  cartRemove: 'הסרת {item}',
  cartDiscountLabel: 'קוד הנחה',
  cartDiscountApply: 'החלה',
  cartDiscountRemove: 'הסרת קוד ההנחה {code}',
  cartDiscountApplied: 'קוד ההנחה {code} הוחל.',
  cartDiscountRefused: 'לא ניתן להשתמש בקוד ההנחה {code} בעגלה הזו.',
  cartSubtotal: 'סכום ביניים',
  cartTotal: 'סה״כ',
  cartEstimated: 'משוער',
  cartTaxNote: 'המשלוח והמסים מחושבים בתשלום.',
  cartCheckout: 'לתשלום',
  cartDemoCheckout: 'תשלום לדוגמה',
  cartDemoNote: 'זו חנות לדוגמה: התשלום מדומה, ולא נוצרת הזמנה.',
  cartPreviewNote: 'התשלום מושבת בתצוגה המקדימה.',
  cartAdded: 'נוסף לעגלה.',
  cartUpdated: 'העגלה עודכנה.',
  cartRemoved: 'הוסר מהעגלה.',
  cartExpired: 'העגלה הקודמת פגה או ששולמה, ולכן נפתחה עגלה חדשה.',
  cartFailed: 'לא ניתן היה לשנות את העגלה. אפשר לנסות שוב.',
  cartUnconfirmed: 'לא ניתן היה לאשר את השינוי האחרון. כדאי לבדוק את העגלה לפני התשלום.',
  cartIncomplete: 'לא ניתן היה להציג חלק מהפריטים בעגלה. אפשר לנסות שוב לפני התשלום.',
  cartCheckoutFailed: 'לא ניתן היה לפתוח את התשלום. אפשר לנסות שוב.',
  cartRetry: 'ניסיון חוזר',
  cartMarketCurrency: 'המחירים בעגלה שלך מוצגים עכשיו ב-{currency}.',
  cartMarketUnavailable: 'לא ניתן לקנות את {item} במדינה החדשה שלך.',
  cartMarketRepriced: 'המחיר של {item} השתנה.',
  cartUnavailableNote: 'לא ניתן לקנות את הפריטים האלה כרגע.',
  cartSoldOut: 'אזל מהמלאי',
  cartNotSoldIn: 'לא נמכר ב{country}'
};

/** Built-in wording by language (built-in-language.ts says which a code reads). Hebrew is also known by its old code. */
const BUILT_IN: Record<BuiltInLanguage, VisitorText> = {
  en: EN,
  ar: AR,
  he: HE,
  es: ES,
  fr: FR,
  de: DE,
  pt: PT,
  it: IT,
  nl: NL,
  ja: JA,
  zh: ZH,
  'zh-Hant': ZH_HANT,
  ko: KO
};

/** The languages with built-in wording, as Site settings names them. */
export const VISITOR_TEXT_LANGUAGES: readonly string[] = BUILT_IN_LANGUAGES;

/** A language code as visitor text is kept under it: lower case, so "ar-EG" and "ar-eg" share their wording. */
export const visitorTextLanguage = (code: string): string => code.toLowerCase();

/** Characters that show nothing: spaces, and the zero-width and other invisible formatting characters. */
const INVISIBLE = /^[\s\p{Cf}ᅟᅠ⠀ㅤﾠ]*$/u;

/** The author's wording for a piece as it is used: trimmed and within the piece's limit, or empty when it shows nothing. */
export function ownVisitorText(value: unknown, key?: string): string {
  const text = typeof value === 'string' ? clipText(value.trim(), key ? visitorTextLimit(key) : VISITOR_TEXT_LIMIT).trim() : '';
  return INVISIBLE.test(text) ? '' : text;
}

/** The built-in wording for a language: its own when there is some, English otherwise. */
export function builtInVisitorText(language: string): VisitorText {
  const built = builtInLanguage(language);
  return built ? BUILT_IN[built] : EN;
}

/** The author's dictionaries in the order they are read. site.json may have been edited by hand. */
function ownFor(site: Pick<SiteDoc, 'visitorText'>, language: string): Record<string, string>[] {
  const all = site.visitorText;
  if (!all || typeof all !== 'object' || Array.isArray(all)) return [];
  // The lower-case code first, then keys written by hand in other cases in a fixed order.
  return Object.keys(all)
    .filter((k) => visitorTextLanguage(k) === language)
    .sort((a, b) => (a === language ? -1 : b === language ? 1 : a < b ? -1 : a > b ? 1 : 0))
    .map((k) => all[k])
    .filter((own) => own && typeof own === 'object' && !Array.isArray(own));
}

function withPrimary(site: Pick<SiteDoc, 'visitorText'>, code: string): Record<string, string>[] {
  const primary = code.split('-')[0];
  const own = ownFor(site, code);
  if (primary !== code) own.push(...ownFor(site, primary));
  return own;
}

function firstWording(dictionaries: Record<string, string>[], key: VisitorTextKey): string {
  for (const own of dictionaries) {
    if (!Object.hasOwn(own, key)) continue;
    const text = ownVisitorText(own[key], key);
    if (text) return text;
  }
  return '';
}

/** The same fallback as visitorTextFor for a single piece, e.g. a link label on every post. */
export function visitorTextPiece(site: Pick<SiteDoc, 'visitorText'>, language: string, key: VisitorTextKey): string {
  const code = visitorTextLanguage(language);
  return firstWording(withPrimary(site, code), key) || builtInVisitorText(code)[key];
}

/** The author's wording for one language as the site uses it: each piece that says something, within the limit. */
export function ownVisitorTextFor(site: Pick<SiteDoc, 'visitorText'>, language: string): Partial<Record<VisitorTextKey, string>> {
  const own = ownFor(site, visitorTextLanguage(language));
  const out: Partial<Record<VisitorTextKey, string>> = {};
  for (const key of VISITOR_TEXT_KEYS) {
    const text = firstWording(own, key);
    if (text) out[key] = text;
  }
  return out;
}

/**
 * Everything a page in `language` says on its own. Each piece is the author's wording for that exact language, then
 * for its primary language ("ar" for "ar-EG"), then the built-in wording.
 */
export function visitorTextFor(site: Pick<SiteDoc, 'visitorText'>, language: string): VisitorText {
  return resolveVisitorText(site, language).words;
}

/**
 * Everything a page in `language` says on its own (visitorTextFor), with the pieces that fell back to the built-in
 * English wording on a page in another language: the site marks those as English, so software that reads the page
 * aloud can say them as English (WCAG's Language of Parts). The author's own wording, and the built-in wording of a
 * language that has some ("ar" for "ar-MA"), are in the page's language and are not listed.
 */
export function resolveVisitorText(
  site: Pick<SiteDoc, 'visitorText'>,
  language: string
): { words: VisitorText; english: VisitorTextKey[] } {
  const code = visitorTextLanguage(language);
  const dictionaries = withPrimary(site, code);
  const builtIn = builtInVisitorText(code);
  const fallsBackToEnglish = !builtInLanguage(code);
  const words = {} as VisitorText;
  const english: VisitorTextKey[] = [];
  for (const key of VISITOR_TEXT_KEYS) {
    const own = firstWording(dictionaries, key);
    words[key] = own || builtIn[key];
    if (!own && fallsBackToEnglish) english.push(key);
  }
  return { words, english };
}

/** The wording a page in the site's language uses. */
export const siteVisitorText = (site: Pick<SiteDoc, 'language' | 'visitorText'>): VisitorText => visitorTextFor(site, siteLanguage(site));

/** Whether a value names a piece of visitor text. */
export const isVisitorTextKey = (key: unknown): key is VisitorTextKey =>
  typeof key === 'string' && (VISITOR_TEXT_KEYS as readonly string[]).includes(key);
