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
  'filterLabel',
  'filterAll',
  'filterOne',
  'filterMany',
  'videoPlay',
  'videoPause',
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
  'tableRegion',
  'redirect',
  'readingTime',
  'entryNav',
  'entryPrevious',
  'entryNext',
  'archiveNav',
  'archivePrevious',
  'archiveNext',
  'archivePage',
  'archivePageOf',
  'archiveCategory',
  'archiveTag',
  'archiveEmpty',
  'archiveReadMore',
  'archiveDescription',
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
  'browseClear',
  'browseLoading',
  'browseFailed',
  'browseRetry',
  'browseNone',
  'browseOne',
  'browseMany',
  'browseMore',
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
  'archiveTagDescription',
  'archiveTermDescription',
  'notFoundHeading',
  'notFoundMessage',
  'notFoundLinkLabel',
  'consentTitle',
  'consentMessage',
  'consentAccept',
  'consentReject',
  'consentSettings',
  'consentClose'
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
      { key: 'home', label: 'Home link', hint: 'The name of the logo’s link on a header without a site name, whose logo has no alternative text.' },
      { key: 'searchLink', label: 'Search link', hint: 'The name of the header’s search link, on a header set to show search.' },
      { key: 'breadcrumb', label: 'Breadcrumb', hint: 'The name screen readers give the trail of links back to Home, on a page introduction set to show it.' },
      { key: 'themeToggle', label: 'Light and dark switch', hint: 'The header’s button that switches between the light and dark colors, on a site whose visitors can switch (Site styles > Colors).' },
      { key: 'languages', label: 'Language selector', hint: 'The name screen readers give the links to the page in other languages, on a site set to show them (Site details > Language and direction).' }
    ]
  },
  {
    label: 'Contact form',
    fields: [
      { key: 'formSubmit', label: 'Send button', hint: 'The send button of a form whose own label is empty.' },
      { key: 'formSending', label: 'Sending button', hint: 'The send button while a message is on its way.' },
      { key: 'formSendingStatus', label: 'Sending message', hint: 'Announced while a message is on its way.' },
      { key: 'formSent', label: 'Sent', hint: 'Announced once a message is sent, on a form without a message of its own, and on a form the visitor left while it was sending and came back to with Back once it had gone.' },
      { key: 'formFailed', label: 'Not sent', hint: 'Announced when a message could not be sent, on a form without a message of its own, and on a form the visitor left while it was sending and came back to with Back: their answers are back in the form.' },
      { key: 'formUnconfirmed', label: 'Not known to be sent', hint: 'Announced when a visitor comes back with Back to a form they left while it was sending, after the page has loaded again, so nothing can say how the message went: their answers are back in the form.' },
      { key: 'formNotConnected', label: 'Not connected', hint: 'Shown on a form that has no form service yet.' },
      { key: 'formDuplicateNames', label: 'Fields share a name', hint: 'Shown on a form with two fields of the same name.' },
      { key: 'formNoChoices', label: 'Question without answers', hint: 'Shown on a form with a choice question that has no answers.' },
      { key: 'formChoose', label: 'Dropdown prompt', hint: 'What a dropdown shows until the visitor picks an answer, on a dropdown without a placeholder of its own.' },
      { key: 'formChooseSome', label: 'No answer ticked', hint: 'Shown under a required group of checkboxes when the visitor sends the form without ticking any.' },
      { key: 'formHoneypot', label: 'Spam trap label', hint: 'The label of the hidden field that catches spam robots, on Contact and Signup forms. Visitors never see it, but software that fills in forms can read it, so it asks to leave the field empty.' }
    ]
  },
  {
    label: 'Site search',
    fields: [
      { key: 'searchLandmark', label: 'Search area', hint: 'The name screen readers give a search box without a heading.' },
      { key: 'searchLabel', label: 'Search box', hint: 'The search box’s label when its own is empty.' },
      { key: 'searchButton', label: 'Search button', hint: 'The search button when its own label is empty.' },
      { key: 'searchClear', label: 'Clear search button', hint: 'What screen readers call the button that empties the search box, when its own name is empty.' },
      { key: 'searchEmpty', label: 'Empty search', hint: 'Shown when the visitor searches for nothing, on a search box without a message of its own.' },
      { key: 'searchSearching', label: 'Searching', hint: 'Announced while the search runs.' },
      { key: 'searchFailed', label: 'Search failed', hint: 'Shown when the search cannot load.' },
      { key: 'searchUnavailable', label: 'Search needs JavaScript', hint: 'Shown in place of the search box where the browser runs no scripts, so the search cannot work.' },
      { key: 'searchNone', label: 'No results', hint: 'Shown when nothing matches, before the advice.', fills: ['query'] },
      { key: 'searchAdvice', label: 'No-results advice', hint: 'Shown after the no-results message, on a search box without advice of its own.' },
      { key: 'searchOne', label: 'One result', hint: 'Shown when one page matches.', fills: ['query'] },
      { key: 'searchMany', label: 'Several results', hint: 'Shown when several pages match.', fills: ['count', 'query'] },
      { key: 'searchLimited', label: 'Too many results', hint: 'Shown when more pages match than the list shows.', fills: ['count', 'query', 'shown'] },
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
      { key: 'carouselLabel', label: 'Slides', hint: 'The name screen readers give a carousel’s slides when it has no heading or name of its own.' },
      { key: 'carouselPrevious', label: 'Previous slide', hint: 'The carousel’s button for the slide before.' },
      { key: 'carouselNext', label: 'Next slide', hint: 'The carousel’s button for the slide after.' },
      { key: 'carouselOne', label: 'One slide showing', hint: 'Beside the buttons, and announced, when one slide shows.', fills: ['index', 'count'] },
      { key: 'carouselMany', label: 'Several slides showing', hint: 'Beside the buttons, and announced, when several slides show at once.', fills: ['first', 'last', 'count'] }
    ]
  },
  {
    label: 'Category filters',
    fields: [
      { key: 'filterLabel', label: 'Filters', hint: 'The name screen readers give a list’s row of category buttons.' },
      { key: 'filterAll', label: 'All', hint: 'The button that shows every item again.' },
      { key: 'filterOne', label: 'One item showing', hint: 'Announced when a category leaves one item showing.' },
      { key: 'filterMany', label: 'Several items showing', hint: 'Announced when a category leaves several items showing.', fills: ['count'] }
    ]
  },
  {
    label: 'Video, tables and moved pages',
    fields: [
      { key: 'videoPlay', label: 'Play video', hint: 'The video’s play button.' },
      { key: 'videoPause', label: 'Pause video', hint: 'The button that pauses a looping video file.' },
      { key: 'videoFrom', label: 'Untitled video', hint: 'The name of a video without a title.', fills: ['host'] },
      { key: 'videoLoads', label: 'Player note', hint: 'Under the play button, saying where the player comes from.', fills: ['host'] },
      { key: 'tableRegion', label: 'Table', hint: 'The name screen readers give a table without a caption or heading.' },
      { key: 'redirect', label: 'Moved page', hint: 'The link on an old address, for browsers that do not go on by themselves.' }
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
      { key: 'embedLoads', label: 'Content note', hint: 'Under the Show content button, saying where the content comes from.', fills: ['host'] },
      { key: 'embedOpen', label: 'Open on its site', hint: 'The link under embedded content to the same content on its own site.', fills: ['host'] }
    ]
  },
  {
    label: 'Posts',
    fields: [
      { key: 'readingTime', label: 'Reading time', hint: 'In a post’s layout, how long its text takes to read.', fills: ['count'] },
      { key: 'entryNav', label: 'Links between posts', hint: 'The name screen readers give a post’s links to the posts beside it.' },
      { key: 'entryPrevious', label: 'Previous post', hint: 'A post’s link to the one listed before it.', fills: ['title'], optionalFills: ['title'] },
      { key: 'entryNext', label: 'Next post', hint: 'A post’s link to the one listed after it.', fills: ['title'], optionalFills: ['title'] },
      { key: 'archiveNav', label: 'Page links', hint: 'The name screen readers give the links between the pages of a blog’s index or of a category’s or tag’s archive.' },
      { key: 'archivePrevious', label: 'Previous page', hint: 'The link to the page of newer posts before it.' },
      { key: 'archiveNext', label: 'Next page', hint: 'The link to the page of older posts after it.' },
      { key: 'archivePage', label: 'Page link', hint: 'Read out on the link to one numbered page.', fills: ['page'] },
      { key: 'archivePageOf', label: 'Page number', hint: 'Under the heading of every page after the first.', fills: ['page', 'count'] },
      { key: 'archiveCategory', label: 'Category', hint: 'Above the category’s name on its archive page.' },
      { key: 'archiveTag', label: 'Tag', hint: 'Above the tag’s name on its archive page.' },
      { key: 'archiveEmpty', label: 'Nothing published', hint: 'On a blog’s index before anything is published.' },
      { key: 'archiveReadMore', label: 'Read more', hint: 'Under each post on a blog’s index whose layout shows it. The post’s title is its link.' },
      { key: 'archiveDescription', label: 'Index description', hint: 'What a blog’s index says of itself to search engines and link previews, when neither it nor the site has a description.', fills: ['collection', 'site'] },
      { key: 'archiveCategoryDescription', label: 'Category description', hint: 'What a category’s archive says of itself to search engines and link previews, when the category has no description.', fills: ['collection', 'category', 'site'] },
      { key: 'archiveTagDescription', label: 'Tag description', hint: 'What a tag’s archive says of itself to search engines and link previews, when the tag has no description.', fills: ['collection', 'tag', 'site'] },
      { key: 'archiveTermDescription', label: 'Term description', hint: 'What the archive of a term of another grouping says of itself to search engines and link previews, when the term has no description.', fills: ['collection', 'term', 'grouping', 'site'] }
    ]
  },
  {
    label: 'Collection browsing',
    fields: [
      { key: 'browseLabel', label: 'Browse controls', hint: 'The name screen readers give the search, filters and sorting on a collection’s index.', fills: ['collection'] },
      { key: 'browseSearch', label: 'Search box', hint: 'The label of the box that searches a collection’s index.' },
      { key: 'browseSort', label: 'Sort', hint: 'The label of the list that sorts a collection’s index.' },
      { key: 'browseSortDefault', label: 'Default order', hint: 'The sort that lists entries as the index does.' },
      { key: 'browseAscending', label: 'A to Z', hint: 'Sorting by a text field, first to last letter.' },
      { key: 'browseDescending', label: 'Z to A', hint: 'Sorting by a text field, last to first letter.' },
      { key: 'browseLowest', label: 'Lowest first', hint: 'Sorting by a number field, smallest first.' },
      { key: 'browseHighest', label: 'Highest first', hint: 'Sorting by a number field, largest first.' },
      { key: 'browseOldest', label: 'Oldest first', hint: 'Sorting by a date, earliest first.' },
      { key: 'browseNewest', label: 'Newest first', hint: 'Sorting by a date, latest first.' },
      { key: 'browseSortOption', label: 'Sort choice', hint: 'One choice of the sort list: the field and its direction.', fills: ['field', 'order'] },
      { key: 'browseTitle', label: 'Title', hint: 'The entries’ titles, as the sort list names them.' },
      { key: 'browseDate', label: 'Date', hint: 'The entries’ publication dates, as the sort list names them.' },
      { key: 'browseAny', label: 'Any', hint: 'The choice of a yes/no filter that shows every entry.' },
      { key: 'browseYes', label: 'Yes', hint: 'The choice of a yes/no filter that shows the entries that are.' },
      { key: 'browseNo', label: 'No', hint: 'The choice of a yes/no filter that shows the entries that are not.' },
      { key: 'browseMin', label: 'Minimum', hint: 'The lowest number a number filter lets through.' },
      { key: 'browseMax', label: 'Maximum', hint: 'The highest number a number filter lets through.' },
      { key: 'browseRange', label: 'Reversed range', hint: 'Shown on a number filter whose minimum is above its maximum.' },
      { key: 'browseClear', label: 'Clear all', hint: 'The button that clears the search, filters and sorting.' },
      { key: 'browseLoading', label: 'Loading', hint: 'Announced while the entries load, the first time a visitor searches, filters or sorts.' },
      { key: 'browseFailed', label: 'Could not load', hint: 'Shown when the entries could not load.' },
      { key: 'browseRetry', label: 'Try again', hint: 'The button that loads the entries again after they could not load.' },
      { key: 'browseNone', label: 'Nothing matches', hint: 'Shown when no entry matches.' },
      { key: 'browseOne', label: 'One match', hint: 'Announced when one entry matches.' },
      { key: 'browseMany', label: 'Several matches', hint: 'Announced when several entries match.', fills: ['count'] },
      { key: 'browseMore', label: 'Show more', hint: 'The button under the matches that shows the next ones.' }
    ]
  },
  {
    label: 'Shop',
    fields: [
      { key: 'shopAdd', label: 'Add to cart', hint: 'The button that adds a product to the cart, when its component has no words of its own.' },
      { key: 'shopAdding', label: 'Adding', hint: 'Announced while a product is being added.' },
      { key: 'shopAdded', label: 'Added', hint: 'Announced when a product has been added.' },
      { key: 'shopAddFailed', label: 'Could not add', hint: 'Shown when a product could not be added.' },
      { key: 'shopNoCart', label: 'No cart', hint: 'Shown when a visitor adds a product on a site that has no cart.' },
      { key: 'shopInStock', label: 'In stock', hint: 'The stock of a choice that can be bought.' },
      { key: 'shopSoldOut', label: 'Sold out', hint: 'The badge, option and button of what is sold out.' },
      { key: 'shopUnavailable', label: 'Unavailable option', hint: 'Beside an option the product does not come in with the others chosen.' },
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
      { key: 'shopSortPriceDown', label: 'Price, high to low', hint: 'Sorting by price, dearest first.' }
    ]
  },
  {
    label: 'Privacy',
    fields: [
      { key: 'consentTitle', label: 'Consent heading', hint: 'The heading of the banner that asks visitors before analytics, marketing and other companies’ resources load, on a site that asks (Site settings > Integrations and code > Integrations).' },
      { key: 'consentMessage', label: 'Consent question', hint: 'What the banner asks. Name the services and what they are for, and say where your privacy policy is.' },
      { key: 'consentAccept', label: 'Accept', hint: 'The banner’s button that lets what waits load.' },
      { key: 'consentReject', label: 'Reject', hint: 'The banner’s button that keeps them from loading. It looks the same as Accept.' },
      { key: 'consentSettings', label: 'Privacy settings button', hint: 'The button after the footer that opens the banner again, to change the choice.' },
      { key: 'consentClose', label: 'Close', hint: 'The banner’s button, shown when it is opened again from Privacy settings, that closes it and keeps the choice made.' }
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
  filterLabel: 'Filter by category',
  filterAll: 'All',
  filterOne: '1 item showing',
  filterMany: '{count} items showing',
  videoPlay: 'Play video',
  videoPause: 'Pause video',
  videoFrom: 'Video from {host}',
  videoLoads: 'Loads the player from {host}',
  mapShow: 'Show map',
  mapOf: 'Map of {place}',
  mapLoads: 'Loads the map from {host}',
  mapDirections: 'Get directions',
  embedShow: 'Show content',
  embedFrom: 'Content from {host}',
  embedLoads: 'Loads from {host}',
  embedOpen: 'Open on {host}',
  tableRegion: 'Table',
  redirect: 'This page has moved. Continue to its new address.',
  readingTime: '{count} min read',
  entryNav: 'Previous and next',
  entryPrevious: 'Previous: {title}',
  entryNext: 'Next: {title}',
  archiveNav: 'Pages',
  archivePrevious: 'Previous page',
  archiveNext: 'Next page',
  archivePage: 'Page {page}',
  archivePageOf: 'Page {page} of {count}',
  archiveCategory: 'Category',
  archiveTag: 'Tag',
  archiveEmpty: 'Nothing has been published here yet.',
  archiveReadMore: 'Read more',
  archiveDescription: '{collection} from {site}.',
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
  browseClear: 'Clear all',
  browseLoading: 'Loading…',
  browseFailed: 'The list could not load.',
  browseRetry: 'Try again',
  browseNone: 'Nothing matches.',
  browseOne: '1 match',
  browseMany: '{count} matches',
  browseMore: 'Show more',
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
  archiveTagDescription: '{collection} tagged {tag}, from {site}.',
  archiveTermDescription: '{collection} in {term} ({grouping}), from {site}.',
  notFoundHeading: 'Page not found',
  notFoundMessage: 'Sorry, there is no page at this address. It may have moved, or the address may be mistyped.',
  notFoundLinkLabel: 'Go to the home page',
  consentTitle: 'Privacy choices',
  consentMessage: 'May we use optional services from other companies, such as analytics, marketing and fonts? Some may store cookies. You can change your choice at any time.',
  consentAccept: 'Accept',
  consentReject: 'Reject',
  consentSettings: 'Privacy settings',
  consentClose: 'Close'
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
  filterLabel: 'التصفية حسب التصنيف',
  filterAll: 'الكل',
  filterOne: 'يظهر عنصر واحد',
  filterMany: 'عدد العناصر الظاهرة: {count}',
  videoPlay: 'تشغيل الفيديو',
  videoPause: 'إيقاف الفيديو مؤقتًا',
  videoFrom: 'فيديو من {host}',
  videoLoads: 'يُحمَّل المشغّل من {host}',
  mapShow: 'عرض الخريطة',
  mapOf: 'خريطة {place}',
  mapLoads: 'تُحمَّل الخريطة من {host}',
  mapDirections: 'الاتجاهات',
  embedShow: 'عرض المحتوى',
  embedFrom: 'محتوى من {host}',
  embedLoads: 'يُحمَّل من {host}',
  embedOpen: 'فتح على {host}',
  tableRegion: 'جدول',
  redirect: 'نُقلت هذه الصفحة. تابع إلى عنوانها الجديد.',
  readingTime: 'وقت القراءة: {count} دقيقة',
  entryNav: 'السابق والتالي',
  entryPrevious: 'السابق: {title}',
  entryNext: 'التالي: {title}',
  archiveNav: 'الصفحات',
  archivePrevious: 'الصفحة السابقة',
  archiveNext: 'الصفحة التالية',
  archivePage: 'الصفحة {page}',
  archivePageOf: 'الصفحة {page} من {count}',
  archiveCategory: 'التصنيف',
  archiveTag: 'الوسم',
  archiveEmpty: 'لم يُنشر شيء هنا بعد.',
  archiveReadMore: 'اقرأ المزيد',
  archiveDescription: '{collection} من {site}.',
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
  browseClear: 'مسح الكل',
  browseLoading: 'جارٍ التحميل…',
  browseFailed: 'تعذّر تحميل القائمة.',
  browseRetry: 'إعادة المحاولة',
  browseNone: 'لا توجد نتائج مطابقة.',
  browseOne: 'نتيجة واحدة مطابقة',
  browseMany: 'عدد النتائج المطابقة: {count}',
  browseMore: 'عرض المزيد',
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
  archiveTagDescription: '{collection} بالوسم {tag}، من {site}.',
  archiveTermDescription: '{collection} في {term} ({grouping})، من {site}.',
  notFoundHeading: 'الصفحة غير موجودة',
  notFoundMessage: 'عذرًا، لا توجد صفحة على هذا العنوان. ربما نُقلت، أو ربما كُتب العنوان بشكل خاطئ.',
  notFoundLinkLabel: 'الانتقال إلى الصفحة الرئيسية',
  consentTitle: 'خيارات الخصوصية',
  consentMessage: 'هل تسمح لنا باستخدام خدمات اختيارية من شركات أخرى، مثل التحليلات والتسويق والخطوط؟ قد يحفظ بعضها ملفات تعريف الارتباط. يمكنك تغيير اختيارك في أي وقت.',
  consentAccept: 'قبول',
  consentReject: 'رفض',
  consentSettings: 'إعدادات الخصوصية',
  consentClose: 'إغلاق'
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
  filterLabel: 'סינון לפי קטגוריה',
  filterAll: 'הכול',
  filterOne: 'מוצג פריט אחד',
  filterMany: 'פריטים מוצגים: {count}',
  videoPlay: 'הפעלת הסרטון',
  videoPause: 'השהיית הסרטון',
  videoFrom: 'סרטון מ-{host}',
  videoLoads: 'הנגן נטען מ-{host}',
  mapShow: 'הצגת המפה',
  mapOf: 'מפה של {place}',
  mapLoads: 'המפה נטענת מ-{host}',
  mapDirections: 'הוראות הגעה',
  embedShow: 'הצגת התוכן',
  embedFrom: 'תוכן מ-{host}',
  embedLoads: 'נטען מ-{host}',
  embedOpen: 'פתיחה ב-{host}',
  tableRegion: 'טבלה',
  redirect: 'הדף הזה הועבר. אפשר להמשיך לכתובת החדשה שלו.',
  readingTime: '{count} דק׳ קריאה',
  entryNav: 'הקודם והבא',
  entryPrevious: 'הקודם: {title}',
  entryNext: 'הבא: {title}',
  archiveNav: 'עמודים',
  archivePrevious: 'העמוד הקודם',
  archiveNext: 'העמוד הבא',
  archivePage: 'עמוד {page}',
  archivePageOf: 'עמוד {page} מתוך {count}',
  archiveCategory: 'קטגוריה',
  archiveTag: 'תגית',
  archiveEmpty: 'עדיין לא פורסם כאן דבר.',
  archiveReadMore: 'להמשך קריאה',
  archiveDescription: '{collection} מאת {site}.',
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
  browseClear: 'ניקוי הכול',
  browseLoading: 'בטעינה…',
  browseFailed: 'לא ניתן היה לטעון את הרשימה.',
  browseRetry: 'ניסיון חוזר',
  browseNone: 'אין התאמות.',
  browseOne: 'התאמה אחת',
  browseMany: 'התאמות: {count}',
  browseMore: 'הצגת עוד',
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
  archiveTagDescription: '{collection} עם התגית {tag}, מאת {site}.',
  archiveTermDescription: '{collection} תחת {term} ({grouping}), מאת {site}.',
  notFoundHeading: 'הדף לא נמצא',
  notFoundMessage: 'מצטערים, אין דף בכתובת הזו. ייתכן שהוא הועבר, או שהכתובת הוקלדה בטעות.',
  notFoundLinkLabel: 'מעבר לדף הבית',
  consentTitle: 'אפשרויות פרטיות',
  consentMessage: 'האם אפשר להשתמש בשירותים אופציונליים של חברות אחרות, כמו ניתוח, שיווק וגופנים? חלקם עשויים לשמור קובצי Cookie. אפשר לשנות את הבחירה בכל עת.',
  consentAccept: 'אישור',
  consentReject: 'דחייה',
  consentSettings: 'הגדרות פרטיות',
  consentClose: 'סגירה'
};

/** Built-in wording by language (built-in-language.ts says which a code reads). Hebrew is also known by its old code. */
const BUILT_IN: Record<BuiltInLanguage, VisitorText> = { en: EN, ar: AR, he: HE, es: ES, fr: FR, de: DE, pt: PT, it: IT, nl: NL, ja: JA, zh: ZH, 'zh-Hant': ZH_HANT, ko: KO };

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

/** The author's wording for one language, read defensively: site.json may have been edited by hand. */
function ownFor(site: Pick<SiteDoc, 'visitorText'>, language: string): Partial<Record<VisitorTextKey, unknown>> {
  const all = site.visitorText;
  if (!all || typeof all !== 'object' || Array.isArray(all)) return {};
  // Kept under the lower-case code. Keys written by hand in other cases count too, after it and in a fixed order:
  // each piece comes from the first of them that says something.
  const keys = Object.keys(all)
    .filter((k) => visitorTextLanguage(k) === language)
    .sort((a, b) => (a === language ? -1 : b === language ? 1 : a < b ? -1 : a > b ? 1 : 0));
  const out: Partial<Record<VisitorTextKey, unknown>> = {};
  for (const k of keys) {
    const own = all[k];
    if (!own || typeof own !== 'object' || Array.isArray(own)) continue;
    for (const piece of VISITOR_TEXT_KEYS) if (Object.hasOwn(own, piece) && !ownVisitorText(out[piece], piece) && ownVisitorText(own[piece], piece)) out[piece] = own[piece];
  }
  return out;
}

/** The author's wording for one language as the site uses it: each piece that says something, within the limit. */
export function ownVisitorTextFor(site: Pick<SiteDoc, 'visitorText'>, language: string): Partial<Record<VisitorTextKey, string>> {
  const own = ownFor(site, visitorTextLanguage(language));
  const out: Partial<Record<VisitorTextKey, string>> = {};
  for (const key of VISITOR_TEXT_KEYS) {
    const text = ownVisitorText(own[key], key);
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
export function resolveVisitorText(site: Pick<SiteDoc, 'visitorText'>, language: string): { words: VisitorText; english: VisitorTextKey[] } {
  const code = visitorTextLanguage(language);
  const primary = code.split('-')[0];
  const exact = ownFor(site, code);
  const general = primary === code ? {} : ownFor(site, primary);
  const builtIn = builtInVisitorText(code);
  const fallsBackToEnglish = !builtInLanguage(code);
  const words = {} as VisitorText;
  const english: VisitorTextKey[] = [];
  for (const key of VISITOR_TEXT_KEYS) {
    const own = ownVisitorText(exact[key], key) || ownVisitorText(general[key], key);
    words[key] = own || builtIn[key];
    if (!own && fallsBackToEnglish) english.push(key);
  }
  return { words, english };
}

/** The wording a page in the site's language uses. */
export const siteVisitorText = (site: Pick<SiteDoc, 'language' | 'visitorText'>): VisitorText => visitorTextFor(site, siteLanguage(site));

/** Whether a value names a piece of visitor text. */
export const isVisitorTextKey = (key: unknown): key is VisitorTextKey => typeof key === 'string' && (VISITOR_TEXT_KEYS as readonly string[]).includes(key);
