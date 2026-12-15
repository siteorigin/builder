import type { Collection, ElementRef, EntryDoc, NodeTree, OwnerRef, ProjectState } from '@shared/types';
import { childLists, displayName, pageShell } from '@engine/tree';
import { entryRoute, findEntry, hasArchivePages, hasDetailPages } from '@shared/collections';
import { pageShowing } from '@shared/page-shell';
import { normalizeRoute } from '@shared/routes';

/**
 * Going somewhere in the editor from Chat (#1357, #1406): the words that ask for it, and finding what was asked for.
 * Nothing here changes the site.
 */

// "Open" is going somewhere, but not a link that opens in a new tab or on a click; "show" and "display" are going
// there when they are "show me", or say a page within a few words ("show the About page", never "show the phone
// number on the Contact page").
export const GO_TO =
  /\b(?:take|bring|get)\s+me\b|\b(?:go|navigate|jump|switch|head|move|skip|return)\s+(?:back\s+|over\s+|straight\s+)?(?:to|into)\b|\bgo\s+(?:back\s+)?home\b|\bopen\b(?!\s+(?:in\s+(?:a\s+)?new|a\s+new|on\s+(?:a\s+)?(?:click|hover|tap))\b)|\bshow\s+me\b|\b(?:show|display)\s+(?:the\s+)?(?:[\p{L}\p{N}/'’-]+\s+){0,2}?page\b|\b(?:view|visit)\b|\b(?:bring|pull)\s+up\b/iu;

/** Folded for comparing, ignoring case; anything not text (a damaged document's) is nothing. */
const fold = (v: unknown) => (typeof v === 'string' ? v.normalize('NFKC').trim().toLowerCase() : '');

/**
 * Whether `text` names `name` as a whole word or phrase (ignoring case). One Latin letter is a word of the request
 * ("a"), never a name in it; a name in another script is found wherever it is, as those are not written with spaces.
 */
export function namedIn(text: string): (name: unknown) => boolean {
  const words = fold(text);
  return (raw) => {
    const n = fold(raw);
    if (!n || !words.includes(n)) return false;
    if (!/^[\p{Script=Latin}\p{N}\s\p{P}]+$/u.test(n)) return true;
    if (n.length < 2) return false;
    return new RegExp(`(^|[^\\p{L}\\p{N}])${n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}($|[^\\p{L}\\p{N}])`, 'u').test(words);
  };
}

/**
 * The editor's views by the names the author calls them (the rail's, the toolbar's and the dialogs' own words), and
 * the places #1937 added: the outline's headings, Find and replace, Insert, Redirects, Client review pages, the code
 * workspace, Component Studio and a collection's layouts. Insert, find and layout alone are edits ("insert a hero",
 * "find the phone number and replace it", "change the layout of the hero"), never a place.
 */
const VIEW_NAMES =
  /\b(?:site\s+styles?|site\s+settings|styles\s+panel|theme\s+settings|seo(?:\s+(?:view|panel|mode))?|search\s+(?:&|and)\s+sharing|content\s+(?:panel|tab|list)|pages\s+(?:panel|list|tab)|layers?(?:\s+panel)?|(?:page\s+)?outline|headings?(?:\s+(?:tab|view|list|outline))?|find\s+(?:&|and)\s+replace|insert\s+(?:panel|tab|sidebar|list)|redirects(?:\s+(?:panel|section|list|settings))?|redirect\s+(?:panel|section|list|settings)|api\s+endpoints?(?:\s+(?:panel|section|list|settings))?|deployment\s+(?:(?:and|&)\s+api\s+endpoints|settings)|environment\s+variables?|env\s+vars?|client\s+review(?:\s+pages?)?|code\s+workspace|component\s+studio|(?:entry|entries|post|posts|detail|archive|index|collection|item)\s+layouts?|assets?(?:\s+(?:panel|library))?|media\s+library|image\s+library|settings|preferences|project\s+health|health\s+check|history|versions?(?:\s+(?:list|panel|tab))?|saved\s+versions|project\s+(?:brief|summary)|brief|(?:external\s+)?source\s+settings|connect\s+external\s+source|export(?:\s+(?:dialog|panel|window))?|publish(?:\s+(?:dialog|panel|window))?|share(?:\s+(?:menu|popover|panel|button))?|live\s+session)\b/iu;
/** "Show the headings on About": a page's outline asked for with the page it is of (#1937). */
const SHOW_OUTLINE = /\b(?:show|display|list)\s+(?:me\s+)?(?:the\s+)?(?:page(?:'s|’s)?\s+)?(?:outline|headings)\s+(?:on|for|of)\b/iu;
/** "Open Insert": the panel, named alone right after opening it. */
const OPEN_INSERT = /\b(?:open|show)\s+(?:me\s+)?(?:the\s+)?insert\s*(?:$|[.,!?;:])/iu;
/** Words for one of the project's own components, named with them ("open the Pricing table component"). */
const COMPONENT_WORDS = /\bcomponents?\b/iu;
/** "Export my website" and "share this site" are asking for those dialogs, without a word for opening one. */
const EXPORT_OR_SHARE =
  /\b(?:export|publish|download)\s+(?:my|the|this|our)\s+(?:web\s*)?site\b|\bshare\s+(?:my|the|this|our)\s+(?:web\s*)?(?:site|project)\b|\bstart\s+a\s+live\s+session\b/iu;
/**
 * Importing posts or pages from a WordPress export or a folder of Markdown posts (#1964), or records from a spreadsheet
 * or JSON file (#3695), or a backup named by its file (`.wpress`, #3703; `.daf`, #3707), asked for in so many words: Import opens for the author to choose the file. Importing a
 * component, a font or pictures is something else.
 */
const IMPORT_POSTS =
  /\bimport(?:ing)?\b[^.?!\n]{0,60}?(?:\b(?:posts?|blog|articles?|wordpress|markdown|wxr|wpress|spreadsheet|csv|json|records|sql|(?:database\s+)?dumps?)\b|\.(?:wpress|daf)\b)/iu;
/** "Open Import": the dialog, named alone right after opening it. */
const OPEN_IMPORT = /\b(?:open|show)\s+(?:me\s+)?(?:the\s+)?import(?:\s+dialog)?\s*(?:$|[.,!?;:])/iu;
/** Importing as what something asked for does ("add a button to import a CSV"): something to build, not a file to bring. */
const IMPORT_AS_FEATURE =
  /\b(?:buttons?|links?|forms?|sections?|widgets?|features?|components?|tools?|options?|ways?)\s+(?:that\s+(?:lets?\s+\w+\s+)?|to\s+(?:let\s+\w+\s+)?|for\s+)import/iu;
/** Importing a database dump by its file's name ("import backup.sql.gz"), whose dots end no sentence (#3701). */
const IMPORT_DUMP_FILE = /\bimport(?:ing)?\s+(?:\S+\s+){0,4}?\S*\.sql(?:\.gz)?(?=$|[\s,;:!?)]|\.(?:\s|$))/iu;
const importAsked = (text: string) =>
  !IMPORT_AS_FEATURE.test(text) && (IMPORT_POSTS.test(text) || IMPORT_DUMP_FILE.test(text) || OPEN_IMPORT.test(text));
/**
 * Whether a request asks to import content (IMPORT_POSTS) or to open Import, in any of its clauses ("add a button to
 * import a CSV, then open Import"): open_in_editor is offered with its view (#1964).
 */
export const asksToImportPosts = (text: string): boolean => !HOW_TO.test(text) && stepsOf(text).some(importAsked);
/** Importing posts, or importing them again, in either order ("re-import my WordPress export", "a second Markdown import"). */
const IMPORT_WORD = String.raw`\b(?:re-?)?import(?:s|ed|ing)?\b`;
const POSTS_WORD = String.raw`(?:\b(?:posts?|blog|articles?|wordpress|markdown|wxr|wpress|exports?|folders?|sql|(?:database\s+)?dumps?)\b|\.wpress\b)`;
const ABOUT_IMPORT = new RegExp(String.raw`${IMPORT_WORD}[^.?!\n]{0,60}?${POSTS_WORD}|${POSTS_WORD}[^.?!\n]{0,60}?${IMPORT_WORD}`, 'iu');
/**
 * Whether a request is about importing posts from a WordPress export or a folder of Markdown posts at all, a question
 * about how it works included (#2796): the run is told what importing again does with what it brought before.
 */
export const asksAboutImportingPosts = (text: string): boolean => ABOUT_IMPORT.test(text);
/** The site's API endpoints and the variables they read, named anywhere in a request that asks to be taken somewhere. */
const ENDPOINT_PLACE = /\bapi\s+endpoints?\b|\benvironment\s+variables?\b|\benv\s+vars?\b|\.env\b/iu;
/**
 * A greeting or polite lead-in before a question (#5776): "Hey,", "Hi there!", "Please,", "Quick question:", "OK so".
 * Several may stand together ("Hi, quick question:").
 */
const LEAD_IN = String.raw`(?:(?:hey|hi|hiya|hello|howdy|yo|ok(?:ay)?|so|um+|well|sorry|excuse\s+me|thanks|thank\s+you|please|good\s+(?:morning|afternoon|evening|day)|(?:a\s+)?quick\s+question|question)(?:\s+(?:there|all|team|everyone))?(?:\s*[,!.:;\u2013\u2014-]+\s*|\s+))*`;
/** A modal after "how" or "where": "how do I", "where can I". */
const MODAL = String.raw`(?:do|does|can|would|should|could|might|will|may)`;
/** Asking whoever answers. */
const YOU = String.raw`(?:(?:can|could|would|will)\s+you\s+(?:please\s+)?)?`;
/** Asking to be told how ("could you tell me how I", "can you explain how you", "I was wondering how we"). */
const TELL_ME = String.raw`${YOU}(?:(?:tell|remind)\s+me|explain(?:\s+to\s+me)?)\s+|i\s+(?:was\s+)?wonder(?:ing)?\s+|i['\u2019]?d\s+like\s+to\s+know\s+|do\s+you\s+know\s+`;
/** Asking to be shown how to do it ("show me how to", "show me how I can"), never how something looks or where it is. */
const SHOW_ME = String.raw`${YOU}show\s+me\s+`;
/**
 * A question about how or where to do something asks for directions, not to be taken there: "how do I import my posts",
 * "where can I find Redirects", "how to import a CSV", after a greeting or a polite lead-in too (#5776), and asked to be
 * told ("could you tell me how to import"). Being shown how something looks ("show me how the hero looks") is not one.
 */
const HOW_TO = new RegExp(
  String.raw`^\s*${LEAD_IN}(?:(?:how|where)\s+${MODAL}\s+(?:i|we|you|one)\b|how\s+to\b|(?:${TELL_ME})(?:how|where)\s+(?:(?:${MODAL}\s+)?(?:i|we|you|one)\b|to\b)|(?:${SHOW_ME})(?:how|where)\s+(?:${MODAL}\s+(?:i|we|you|one)\b|(?:i|we|you|one)\s+${MODAL}\b|to\b))`,
  'iu'
);
/** A greeting or a polite lead-in before a Chinese question: "你好，", "请问", "想问一下", "请告诉我". */
const ZH_LEAD = String.raw`(?:(?:你好|您好|嗨|哈[喽囉]|[请請][问問]|[问問]一下|我?想[问問](?:一下)?|我?想知道|(?:[请請]|能|可以)?告[诉訴]我)[\s,，、!！:：。.]*)*`;
/**
 * The same question in the editor's other languages (#5810), after a greeting or a polite lead-in too, which offers Help
 * (asksForInstructions): "请问怎么导入我的
 * WordPress 网站？", "如何添加页面", "请告诉我在哪里找到重定向", "請問我該去哪裡設定", "كيف أستورد موقعي؟", "وأين أجد الإعدادات؟".
 * "怎么又…" and "怎么改都行" complain or concede ("why again", "however it is changed is fine"), and ask nothing.
 */
const HOW_TO_ZH = new RegExp(
  String.raw`^\s*${ZH_LEAD}(?:(?:我[们們]?|咱[们們])\s*)?(?:(?:要|[该該]|[应應][该該]|可以|能(?:[够夠])?)\s*)?(?:如何|怎[么麼样樣](?!又|回事|[^，。,.!！?？\n]{1,2}都)|(?:[在到去])?哪[里裏裡儿兒])`,
  'u'
);
/** A greeting or a polite lead-in before an Arabic question. */
const AR_LEAD = String.raw`(?:(?:مرحبا|[أا]هلا|السلام عليكم|من فضلك|لو سمحت|سؤال)[\s،,!.:؛؟]*)*`;
/** An Arabic how or where after a greeting, with "and" or "so" before it (وكيف, فأين); read without its vowel marks and tatweel. */
const HOW_TO_AR = new RegExp(String.raw`^\s*${AR_LEAD}[وف]?\s*(?:كيف(?:ية)?|[أا]ين)(?![\p{L}\p{M}])`, 'u');
/** Text as HOW_TO_AR reads it: compatibility forms folded, and the tatweel and the vowel marks a word may carry taken out. */
const plainArabic = (text: string) => text.normalize('NFKC').replace(/\u0640|\p{Mn}/gu, '');
/**
 * Asking how something works or is done (#5810), in its first clause: "How does importing WordPress posts work?", "How
 * does Studio import WordPress posts?". It offers Help (asksForInstructions), and gates nothing.
 */
const HOW_IT_WORKS = new RegExp(String.raw`^\s*${LEAD_IN}how\s+(?:does|do)\b[^.?!,;\n]{1,80}?(?:\bwork\b|\?)`, 'iu');
/**
 * Whether a request asks how or where to do something (#5776): it is answered in words and opens nothing, a step after
 * the question included ("How do I import my posts? Open Import."), as a request that starts with a question always has.
 */
export const asksHowTo = (text: string): boolean => HOW_TO.test(text);
/**
 * Whether a request asks how to do something (#5810): develop's how-to question (asksHowTo), "How does … work?", or a
 * how/where question in Chinese or Arabic. Its run is offered Studio Help beside the tools it has: this gates nothing,
 * so a request it misreads loses nothing but Help.
 */
export const asksForInstructions = (text: string): boolean =>
  HOW_TO.test(text) || HOW_IT_WORKS.test(text) || HOW_TO_ZH.test(text) || HOW_TO_AR.test(plainArabic(text));
/** Words for a placed section, and for being brought to one ("scroll to the testimonials", "select the hero section"). */
const SECTION_WORDS = /\bsections?\b/iu;
const SECTION_VERBS = /\b(?:scroll|jump|skip)\s+(?:down\s+|up\s+|back\s+)?to\b|\b(?:select|highlight|focus\s+on|find)\b/iu;
/** A request that starts by asking to be brought to something ("Select Testimonials", "Scroll to pricing"). */
const LEADING_NAV = /^\s*(?:please\s+)?(?:select|highlight|scroll\s+(?:down\s+|up\s+|back\s+)?to|jump\s+to)\b/iu;
/** What a link or button does for visitors ("make the footer link scroll to Pricing") is an edit, not going there. */
const VISITOR_BEHAVIOUR = /\b(?:links?|buttons?|anchors?|menu\s+items?|ctas?|clicks?|visitors?)\b/iu;
/** "show Site styles" and "display the SEO view": a view named right after showing it. */
const SHOW_VIEW = new RegExp(
  `\\b(?:show|display)\\s+(?:me\\s+)?(?:the\\s+)?${VIEW_NAMES.source}(?=\\s*(?:$|[.,!?;:]|(?:and|then|please|now|too)\\b))`,
  'iu'
);
/** An edit that says what something does for visitors: "make the button jump to the contact section". */
const EDIT_LEAD = /^\s*(?:please\s+)?(?:make|set|change|add|let|have|link|point)\b/iu;
/** An entry named by its ID. */
const ENTRY_ID = /\ben_[a-z0-9]{4,32}\b/u;
/** Words for an entry, when its collection is not named ("open the blog post about pricing"). */
const ENTRY_WORDS = /\b(?:posts?|blog\s+posts?|articles?|entr(?:y|ies)|collections?|content)\b/iu;

/**
 * Whether a request typed into the chat asks to open an entry, a section or one of the editor's views (#1406): a word
 * for going there with one of them named, a section asked to be scrolled to or selected, or Export or Share asked for.
 */
export function asksToOpenInEditor(text: string, state?: ProjectState): boolean {
  if (HOW_TO.test(text)) return false;
  // Each clause on its own: an edit to a button in one ("make the button blue") says nothing of going somewhere in the
  // next ("then scroll to the testimonials section").
  if (clausesOf(text).some(clauseAsks) || asksToImportPosts(text)) return true;
  if (!GO_TO.test(text)) return false;
  const named = namedIn(text);
  for (const c of Object.values(state?.collections ?? {})) {
    if (!c?.settings) continue;
    if (named(c.settings.name) || named(c.settings.singularName)) return true;
    for (const e of Object.values(c.entries ?? {})) if (named(e?.title)) return true;
  }
  // Where the endpoints' variables get their values, asked to be taken there after an endpoint step ("declare CRM_KEY
  // as an environment variable, then take me there", #3062).
  if (ENDPOINT_PLACE.test(text)) return true;
  // One of the project's own components, named as a component (#1937): it opens in Component Studio.
  if (COMPONENT_WORDS.test(text))
    for (const d of Object.values(state?.components ?? {})) if (d?.owner === 'project' && named(d.name)) return true;
  return false;
}

/** A request's steps, split where a sentence ends or another step starts ("…, then …", "…, and …"), never at a comma within one. */
const stepsOf = (text: string) =>
  text
    .split(/[;!?\n]+|\.(?:\s+|$)|,\s*and\s+|\b(?:and\s+)?then\b/iu)
    .map((c) => c.trim())
    .filter(Boolean);

/** A request's clauses, split where a sentence or a step ends ("…, then …"). */
const clausesOf = (text: string) =>
  text
    .split(/[,;.!?\n]+|\b(?:and\s+)?then\b/iu)
    .map((c) => c.trim())
    .filter(Boolean);

/** Whether one clause of a request asks to open a view, a section, an entry by its ID, or Export or Share. */
function clauseAsks(clause: string): boolean {
  if (
    EXPORT_OR_SHARE.test(clause) ||
    importAsked(clause) ||
    LEADING_NAV.test(clause) ||
    SHOW_VIEW.test(clause) ||
    SHOW_OUTLINE.test(clause) ||
    OPEN_INSERT.test(clause)
  )
    return true;
  const visitorEdit = EDIT_LEAD.test(clause) && VISITOR_BEHAVIOUR.test(clause);
  if (
    !visitorEdit &&
    ((SECTION_VERBS.test(clause) && SECTION_WORDS.test(clause)) || /\b(?:scroll|jump)\s+(?:down\s+|up\s+|back\s+)?to\b/iu.test(clause))
  )
    return true;
  if (!GO_TO.test(clause)) return false;
  return VIEW_NAMES.test(clause) || ENTRY_WORDS.test(clause) || (!visitorEdit && SECTION_WORDS.test(clause)) || ENTRY_ID.test(clause);
}

/**
 * Whether a request asks to save a version of the site (#1406): "save a version called …", "take a snapshot". A version
 * of one part of the site ("make a version of the hero in blue") is an edit, not a saved version.
 */
export function asksToSaveVersion(text: string): boolean {
  if (HOW_TO.test(text)) return false;
  // A client's sign-off snapshot is a review edition (#1984), never a version of the site.
  text = text.replace(new RegExp(REVIEW_EDITION.source, 'giu'), ' ');
  // A snapshot is always the site's; a version is when it is saved or kept ("save a version"), or named as the site's
  // ("create a version of the website"). Making a version of something else ("a mobile version") is an edit.
  // "Of" something other than the site is a copy of that part ("a backup of the hero"), never a saved version.
  const site = String.raw`(?:(?=\s+of\s+(?:the\s+|my\s+|this\s+|our\s+)?(?:whole\s+|entire\s+)?(?:web\s*)?(?:site|project)\b)|(?!\s+of\b))`;
  return (
    new RegExp(
      String.raw`\b(?:save|create|take|make|keep|add)\b[^.?!\n]{0,40}?\b(?:snapshots?|checkpoints?|restore\s+points?|backups?)\b` + site,
      'iu'
    ).test(text) ||
    new RegExp(String.raw`\b(?:save|keep|take)\b[^.?!\n]{0,40}?\bversions?\b` + site, 'iu').test(text) ||
    // Made, a version is the site's when nothing describes it ("create a version called Launch", never "a mobile version").
    new RegExp(
      String.raw`\b(?:create|make|add)\s+(?:(?:a|an|another|one)\s+)?(?:(?:new|named|saved|fresh|quick)\s+){0,2}versions?\b` + site,
      'iu'
    ).test(text)
  );
}

/** Words for a saved version of the site (#1947). */
const VERSION_WORDS = /\b(?:versions?|snapshots?|checkpoints?|restore\s+points?|backups?)\b/iu;
/** Asking what changed since something was saved, or how the site differs from it: "What changed since Before Rebrand?". */
const SINCE_SAVED = /\b(?:changed|changes|different|differs?)\s+(?:since|from|compared\s+(?:to|with))\b|\bcompare\b|\bdiff\b/iu;
/** Asking to take the site back to how it was saved: "restore Before Rebrand", "roll back to v2". */
const RESTORE_WORDS = /\b(?:restore|roll(?:\s+|-)?back|revert)\b/iu;
/** Going back to a saved version, named as one: "go back to the saved version Launch". */
const GO_BACK_TO_VERSION =
  /\bgo\s+back\s+to\s+(?:the\s+|my\s+|our\s+|an?\s+)?(?:(?:saved|earlier|previous|last|old)\s+)?(?:versions?|snapshots?|backups?|checkpoints?|restore\s+points?)\b/iu;
/** The request without the client review editions it names (#1984), which are never versions of the site. */
const withoutEditions = (text: string) => text.replace(new RegExp(REVIEW_EDITION.source, 'giu'), ' ');

/**
 * Whether a request asks about the project's saved versions (#1947): which there are, what changed since one, or to
 * restore one. Only reads are offered for it, so a loose match costs a tool and nothing more; a "mobile version" says
 * nothing of saved ones, but listing them changes nothing either.
 */
export function asksAboutVersions(text: string): boolean {
  const t = withoutEditions(text);
  return VERSION_WORDS.test(t) || SINCE_SAVED.test(t) || RESTORE_WORDS.test(t);
}

/** Version names (or IDs) as a request names them: whole words, ignoring case and Unicode spelling. */
const namesVersion = (text: string, names: readonly string[]) =>
  names.some(
    (n) =>
      n.trim().length > 0 &&
      new RegExp(
        `(?:^|[^\\p{L}\\p{N}])${n
          .normalize('NFC')
          .trim()
          .replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
          .replace(/\s+/g, '\\s+')}(?![\\p{L}\\p{N}])`,
        'iu'
      ).test(text.normalize('NFC'))
  );

/**
 * Whether a request asks to restore a saved version of the site (#1947): a word for restoring with a version named,
 * as a version ("roll back to the version from Monday") or by the name of one of `names`, the project's saved
 * versions ("restore Before Rebrand"), or going back to one named as a version. Restoring something else ("revert the
 * button colour") is an edit. Asking how to is a question, answered in words. The restore itself asks the author first.
 */
export function asksToRestoreVersion(text: string, names: readonly string[] = []): boolean {
  if (HOW_TO.test(text)) return false;
  const t = withoutEditions(text);
  return GO_BACK_TO_VERSION.test(t) || (RESTORE_WORDS.test(t) && (VERSION_WORDS.test(t) || namesVersion(t, names)));
}

/** The library, as a request names it: "my library", "the component library", "my personal library". */
const LIBRARY = String.raw`(?:the\s+|my\s+|our\s+|your\s+)?(?:(?:personal|own|component|components|saved)\s+){0,2}librar(?:y|ies)\b`;

/**
 * A client review edition named (#1984): "a review edition", "the client review snapshots", "sign-off screenshots",
 * "screenshots for the client". Pictures of pages for a client to approve, kept in the project. The words naming it sit
 * together, so a client named elsewhere in the sentence ("update the client logo, then save a snapshot") names none.
 */
const GAP_WORD = String.raw`\s+(?!(?:a|an|the|and|then|save|keep|take|make|capture|create|prepare)\b)[\p{L}\p{N}'’-]+`;
const REVIEW_EDITION = new RegExp(
  String.raw`\breview\s+(?:editions?|sheets?|snapshots?|screenshots?)\b|\b(?:client|sign[\s-]?off|approval)(?:${GAP_WORD}){0,2}?\s+(?:review\s+)?(?:editions?|snapshots?|screenshots?|captures?)\b|\b(?:snapshots?|screenshots?)(?:[\s,]+[\p{L}\p{N}'’-]+){0,8}?[\s,]+(?:for|to)\s+(?:the\s+|my\s+|our\s+|a\s+)?client\b`,
  'iu'
);
/** A request to make one, before the edition it names: capture, take, prepare or save it. */
const MAKE_EDITION = /\b(?:capture|take|make|create|prepare|produce|generate|shoot|snap|photograph|save|keep)\b/iu;
/** Words that ask for it not to be made ("don't capture a new one"). */
const NOT_MADE = /\b(?:don['’]?t|do\s+not|never|no\s+need|without)\b/iu;

/**
 * Whether a request asks about the project's client review editions (#1984): to list those it has ("which review
 * editions do I have?") or to capture one (asksToCaptureReviewEdition). Asking how to make one is a question, answered
 * in words.
 */
export function asksForReviewEdition(text: string): boolean {
  return !HOW_TO.test(text) && REVIEW_EDITION.test(text);
}

/**
 * Whether a request asks to capture a client review edition (#1984): "capture a client review edition of Home at
 * desktop and mobile", "prepare client sign-off snapshots". Only such a request may make one; asking which there are
 * lists them.
 */
export function asksToCaptureReviewEdition(text: string): boolean {
  if (!asksForReviewEdition(text)) return false;
  // Clause by clause, the making word before the edition it names: "list the editions, then take me to About" makes none.
  return text.split(/[.?!\n;]+|\bthen\b/iu).some((clause) => {
    const named = clause.search(REVIEW_EDITION);
    const made = clause.search(MAKE_EDITION);
    return named >= 0 && made >= 0 && made < named + 40 && !NOT_MADE.test(clause.slice(0, Math.max(named, made)));
  });
}

/**
 * Whether a request asks to save a component to the author's personal component library (#1970), kept on this computer
 * for every project: "save it to my library for other projects", "add the pricing card to my component library". Only
 * then is the tool that writes to it offered.
 */
export function asksToSaveToLibrary(text: string): boolean {
  // Asking how to save one is a question, never a request to save it.
  if (HOW_TO.test(text)) return false;
  return new RegExp(String.raw`\b(?:save|add|put|keep|store|copy)\b[^.?!\n]{0,60}?\b(?:to|in|into)\s+` + LIBRARY, 'iu').test(text);
}

/**
 * Whether a request is about using a component from the author's personal library (#1970): "insert the estimator from
 * my component library", "my saved pricing card", "the components I saved". Only then is the tool that inserts one
 * offered; any request's component search lists what the library holds.
 */
export function asksToUseLibrary(text: string): boolean {
  return (
    /\b(?:my|personal|component|components)\s+librar(?:y|ies)\b|\bsaved\s+components?\b|\b(?:my|our)\s+saved\s+(?!versions?\b|snapshots?\b)\w|\bcomponents?\s+(?:i|we)(?:'ve|\s+have)?\s+saved\b/iu.test(
      text
    ) || new RegExp(String.raw`\b(?:from|in)\s+` + LIBRARY, 'iu').test(text)
  );
}

/**
 * Whether a request is about images on the web (#3272): one named by its address, or a site named by its address to take
 * images from or to rebuild. Only then is the tool that imports them offered from the first step.
 */
export function asksToImportImages(text: string): boolean {
  if (/https?:\/\/\S+\.(?:png|jpe?g|webp|gif|avif|svg)\b/i.test(text)) return true;
  return (
    /https?:\/\/\S|\bwww\.\S/i.test(text) &&
    /\b(?:images?|pictures?|photos?|logos?|icons?|graphics?|screenshots?|thumbnails?|rebuild(?:ing)?|recreat(?:e|ing)|migrat(?:e|ing)|replicat(?:e|ing)|clon(?:e|ing)|copy(?:ing)?|redesign(?:ing)?)\b/i.test(
      text
    )
  );
}

/** The addresses a request gives whole, as they would be asked for: without a fragment or the punctuation after them. */
export function addressesIn(text: string): string[] {
  return [...text.matchAll(/https?:\/\/[^\s<>"'`“”]+/gi)].flatMap((m) => {
    let a = m[0];
    // The tool takes none longer than 2048 characters: what closes the sentence may be more.
    if (a.length > 2100) return [];
    const before = text[m.index - 1];
    const after = text[m.index + a.length];
    // Between marks of its own it is whole; otherwise without what closes the sentence, or brackets it did not open.
    const marked =
      (before === '<' && after === '>') ||
      (before === '“' && after === '”') ||
      (before !== undefined && '"\'`'.includes(before) && after === before);
    let open = marked ? 0 : a.split('(').length - a.split(')').length;
    while (!marked && (/[.,;:!?*\]}]$/.test(a) || (a.endsWith(')') && open < 0))) {
      if (a.endsWith(')')) open++;
      a = a.slice(0, -1);
    }
    return URL.canParse(a) ? [withoutFragment(a)] : [];
  });
}

/** An address as a server is asked for it: in URL's own spelling, without its fragment. */
export function withoutFragment(address: string): string {
  const u = new URL(address);
  u.hash = '';
  return u.href;
}

/** "On this page", "here": a section the author asks for is on the page they are on, and only there (#1406). */
export function asksForThisPage(text: string): boolean {
  return /\b(?:this|the\s+current|my\s+current)\s+page\b|\bon\s+here\b/iu.test(text) || /\bhere[.?!]?$/iu.test(text.trimEnd());
}

type Found<T> = { ok: true; value: T } | { ok: false; message: string };

const list = <T>(items: T[], label: (t: T) => string, max = 20) =>
  items.slice(0, max).map(label).join(', ') + (items.length > max ? `, and ${items.length - max} more` : '');

/** A collection named by its ID, its name or what one entry is called, ignoring case. */
function collectionsNamed(state: ProjectState, ref: string): Collection[] {
  const wanted = fold(ref);
  const all = Object.values(state.collections ?? {}).filter((c) => !!c?.settings);
  const exact = all.filter((c) => c.settings.id === ref);
  if (exact.length) return exact;
  return all.filter((c) => [c.settings.id, c.settings.name, c.settings.singularName].some((n) => fold(n) !== '' && fold(n) === wanted));
}

/**
 * The entry the author named to open: by its ID, by its address when it is written as one, by its title (ignoring
 * case), and last by its slug. `collection` narrows it to one collection. A title more than one entry has names none
 * of them: the model is told each, with its collection and address, to ask which.
 */
export function findEntryToOpen(state: ProjectState, ref: string, collection?: string): Found<{ collectionId: string; entryId: string }> {
  const collections = Object.values(state.collections ?? {}).filter((c) => !!c?.settings);
  if (!collections.length)
    return { ok: false, message: 'This site has no collections, so it has no entries to open. Nothing was opened: tell the author so.' };
  const within = collection ? collectionsNamed(state, collection) : collections;
  if (collection && !within.length)
    return {
      ok: false,
      message: `No collection is called "${collection.trim()}". The site's collections are ${list(collections, (c) => `"${c.settings.name}" (${c.settings.id})`)}. Nothing was opened.`
    };
  const found = findEntry(state, ref);
  if (found && within.includes(found.collection))
    return { ok: true, value: { collectionId: found.collection.settings.id, entryId: found.entry.id } };
  const entries = within.flatMap((c) =>
    Object.values(c.entries ?? {})
      .filter((e): e is EntryDoc => !!e && typeof e === 'object')
      .map((entry) => ({ c, entry }))
  );
  const wanted = fold(ref);
  const pick = (hits: typeof entries) =>
    hits.length === 1 ? { ok: true as const, value: { collectionId: hits[0].c.settings.id, entryId: hits[0].entry.id } } : null;
  const describe = (h: (typeof entries)[number]) => {
    const route = entryRoute(h.c, h.entry);
    return `"${h.entry.title}" in ${h.c.settings.name} (${route ?? h.entry.id})`;
  };
  if (ref.includes('/')) {
    const route = normalizeRoute(ref);
    const hit = pick(entries.filter((h) => entryRoute(h.c, h.entry) === route));
    if (hit) return hit;
  }
  const several = (hits: typeof entries, what: string) => ({
    ok: false as const,
    message: `More than one entry has the ${what} "${ref.trim()}": ${list(hits, describe)}. Nothing was opened. Ask the author which one they meant, then open it by its ID.`
  });
  const titled = entries.filter((h) => fold(h.entry.title) === wanted);
  if (titled.length > 1) return several(titled, 'title');
  const slugged = titled.length ? [] : entries.filter((h) => fold(h.entry.slug) === wanted);
  if (slugged.length > 1) return several(slugged, 'slug');
  const hit = pick(titled) ?? pick(slugged);
  if (hit) return hit;
  const where = collection ? `in ${within.map((c) => c.settings.name).join(', ')}` : 'in any collection';
  return {
    ok: false,
    message: `No entry ${where} has the ID, address, title or slug "${ref.trim()}". Nothing was opened. Tell the author so; list_collection_entries lists what each collection has.`
  };
}

/**
 * The collection whose layout the author named to open (#1937), by its ID, its name or what one entry is called: its
 * entry layout while its entries have pages, its index layout only while it has one of its own and an index to show it
 * on. Opening one never starts a layout.
 */
export function findLayoutToOpen(state: ProjectState, ref: string, archive: boolean): Found<{ collectionId: string }> {
  const collections = Object.values(state.collections ?? {}).filter((c) => !!c?.settings);
  if (!collections.length)
    return { ok: false, message: 'This site has no collections, so it has no layouts to open. Nothing was opened: tell the author so.' };
  const hits = collectionsNamed(state, ref);
  if (!hits.length)
    return {
      ok: false,
      message: `No collection is called "${ref.trim()}". The site's collections are ${list(collections, (c) => `"${c.settings.name}" (${c.settings.id})`)}. Nothing was opened.`
    };
  if (hits.length > 1)
    return {
      ok: false,
      message: `More than one collection fits "${ref.trim()}": ${list(hits, (c) => `"${c.settings.name}" (${c.settings.id})`)}. Nothing was opened. Ask the author which one they meant, then open it by its ID.`
    };
  const settings = hits[0].settings;
  if (!hasDetailPages(settings))
    return {
      ok: false,
      message: `${settings.name}'s entries have no pages, so it has no ${archive ? 'index' : 'entry'} layout to open. Nothing was opened: tell the author they can turn its pages on in its collection settings.`
    };
  if (archive && !hasArchivePages(settings))
    return {
      ok: false,
      message: `${settings.name} has no index page, so it has no index layout to open. Nothing was opened: tell the author they can turn its index on in its collection settings.`
    };
  if (archive && !settings.archiveTemplate)
    return {
      ok: false,
      message: `${settings.name}'s index still shows the ready-made cards: it has no index layout of its own to open. Nothing was opened. Tell the author they can design one from its index in the editor; never start one for them from here.`
    };
  return { ok: true, value: { collectionId: settings.id } };
}

/** The collection the author named, by its ID or name, whose Connect external source opens (#1964). */
export function findCollectionToOpen(state: ProjectState, ref: string): Found<{ collectionId: string }> {
  const collections = Object.values(state.collections ?? {}).filter((c) => !!c?.settings);
  if (!collections.length)
    return { ok: false, message: 'This site has no collections, so none has a source to open. Nothing was opened: tell the author so.' };
  const hits = collectionsNamed(state, ref);
  if (!hits.length)
    return {
      ok: false,
      message: `No collection is called "${ref.trim()}". The site's collections are ${list(collections, (c) => `"${c.settings.name}" (${c.settings.id})`)}. Nothing was opened.`
    };
  if (hits.length > 1)
    return {
      ok: false,
      message: `More than one collection fits "${ref.trim()}": ${list(hits, (c) => `"${c.settings.name}" (${c.settings.id})`)}. Nothing was opened. Ask the author which one they meant, then open it by its ID.`
    };
  return { ok: true, value: { collectionId: hits[0].settings.id } };
}

/**
 * The project's own component the author named to open in Component Studio (#1937): by its ID, else by its name
 * (ignoring case, "the" and a trailing "component"). A code component opens only with Developer mode on (`code`), as
 * the command menu lists them; a built-in component has no Studio of its own here.
 */
export function findComponentToOpen(state: ProjectState, ref: string, code: boolean): Found<{ definitionId: string }> {
  const own = Object.values(state.components ?? {}).filter((d) => !!d && d.owner === 'project');
  const open = own.filter((d) => code || d.kind !== 'code');
  // Its whole name first ("Pricing component" is a name too), then without "the" and a trailing "component".
  const whole = fold(ref).replace(/^the\s+/, '');
  const bare = whole.replace(/\s+component$/, '');
  const byId = own.find((d) => d.id === ref.trim());
  const named = (n: string) => own.filter((d) => fold(d.name) === n);
  const hits = byId ? [byId] : named(whole).length ? named(whole) : named(bare);
  const names = () => list(open, (d) => `"${d.name}" (${d.id})`) || 'none';
  if (!hits.length)
    return {
      ok: false,
      message: `No component of the project's own is called "${ref.trim()}". Those Component Studio opens are ${names()}. Nothing was opened.`
    };
  const allowed = hits.filter((d) => code || d.kind !== 'code');
  if (!allowed.length)
    return {
      ok: false,
      message: `"${hits[0].name}" is a code component, which opens in Component Studio only with Developer mode on. Nothing was opened: tell the author they can turn it on in Settings > General (you cannot).`
    };
  if (allowed.length > 1)
    return {
      ok: false,
      message: `More than one component is called "${ref.trim()}": ${list(allowed, (d) => `"${d.name}" (${d.id})`)}. Nothing was opened. Ask the author which one they meant, then open it by its ID.`
    };
  return { ok: true, value: { definitionId: allowed[0].id } };
}

interface PlacedSection {
  ref: ElementRef;
  /** The page it opens on. */
  pageId: string;
  name: string;
  component: string;
  where: string;
}

/** The sections placed on `pageId` (its own, and the header and footer when it shows them), as the command menu lists them. */
function sectionsOn(state: ProjectState, pageId: string): PlacedSection[] {
  const out: PlacedSection[] = [];
  const add = (owner: OwnerRef, tree: NodeTree, where: string) => {
    const seen = new Set<string>();
    const visit = (id: string, top: boolean) => {
      const n = Object.hasOwn(tree.nodes, id) ? tree.nodes[id] : undefined;
      if (!n || seen.has(id)) return;
      seen.add(id);
      if (top || n.kind === 'instance') {
        const component = n.kind === 'instance' ? (state.components[n.definitionId]?.name ?? '') : '';
        out.push({ ref: { owner, instancePath: [], nodeId: id }, pageId, name: displayName(state, n), component, where });
      }
      for (const cl of childLists(n)) for (const c of cl.ids) visit(c, false);
    };
    for (const id of tree.rootIds) visit(id, true);
  };
  const page = state.pages[pageId];
  if (!page) return out;
  add({ kind: 'page', id: pageId }, page, `the ${page.title} page`);
  // The header and footer in the page's language (src/shared/shell-languages.ts).
  for (const part of ['header', 'footer'] as const)
    if (pageShowing(state, part, pageId) === pageId) add({ kind: 'shell', id: part }, pageShell(state, page, part), `the ${part}`);
  return out;
}

/**
 * The placed section the author named to go to (#1406): by its node ID, by its name or its component's name (ignoring
 * case, and a trailing "section"), then by every word of what was named. Looked for on `page` when the model names
 * one, else on the page the author was on and, when that has none (and they did not ask for that page alone,
 * `onlyShown`), on every page (header and footer on the first page that shows them). Several that fit name none of them: the model is told each, with where it is, to ask which.
 */
export function findSectionToOpen(
  state: ProjectState,
  ref: string,
  shownPageId: string,
  page?: { pageId: string },
  onlyShown = false
): Found<{ pageId: string; ref: ElementRef }> {
  const order = (state.site.pageOrder ?? []).filter((id) => Object.hasOwn(state.pages, id));
  const shown = Object.hasOwn(state.pages, shownPageId) ? shownPageId : state.site.homePageId;
  const wanted = fold(ref)
    .replace(/^the\s+/, '')
    .replace(/\s+section$/, '');
  const match = (all: PlacedSection[]) => {
    const byId = all.filter((s) => s.ref.nodeId === ref.trim());
    if (byId.length) return byId.slice(0, 1);
    const exact = all.filter((s) => fold(s.name) === wanted || (s.component && fold(s.component) === wanted));
    if (exact.length) return exact;
    const words = wanted.split(/\s+/).filter(Boolean);
    // A shared part is also known by where it is ("footer contact links"); a page's own, never by its page's title.
    return words.length
      ? all.filter((s) =>
          words.every((w) => `${fold(s.name)} ${fold(s.component)} ${s.ref.owner.kind === 'shell' ? fold(s.where) : ''}`.includes(w))
        )
      : [];
  };
  const pick = (hits: PlacedSection[]): Found<{ pageId: string; ref: ElementRef }> | null => {
    // The header or footer found on several pages is one section: it opens on the first of them.
    const one = hits.filter(
      (h, i) =>
        hits.findIndex(
          (o) => o.ref.owner.kind === h.ref.owner.kind && o.ref.owner.id === h.ref.owner.id && o.ref.nodeId === h.ref.nodeId
        ) === i
    );
    if (one.length === 1) return { ok: true, value: { pageId: one[0].pageId, ref: one[0].ref } };
    if (one.length > 1)
      return {
        ok: false,
        message: `More than one section fits "${ref.trim()}": ${list(one, (s) => `"${s.name}" (${s.ref.nodeId}) on ${s.where}`)}. Nothing was opened. Ask the author which one they meant, then open it by its ID.`
      };
    return null;
  };
  if (page) {
    const all = sectionsOn(state, page.pageId);
    return (
      pick(match(all)) ?? {
        ok: false,
        message: `No section on ${state.pages[page.pageId]?.title ?? 'that'} page fits "${ref.trim()}". Its sections are ${list(all, (s) => `"${s.name}" (${s.ref.nodeId})`)}. Nothing was opened.`
      }
    );
  }
  const here = sectionsOn(state, shown);
  const local = pick(match(here));
  if (local) return local;
  // Asked for on this page: one elsewhere is not what was asked for.
  if (onlyShown)
    return {
      ok: false,
      message: `No section on the page the author is on, ${state.pages[shown]?.title ?? 'Home'}, fits "${ref.trim()}". Its sections are ${list(here, (s) => `"${s.name}" (${s.ref.nodeId})`) || 'none'}. Nothing was opened: tell the author so.`
    };
  const everywhere = pick(match(order.flatMap((id) => sectionsOn(state, id))));
  if (everywhere) return everywhere;
  return {
    ok: false,
    message: `No section in the site fits "${ref.trim()}". The page the author is on, ${state.pages[shown]?.title ?? 'Home'}, has ${list(here, (s) => `"${s.name}" (${s.ref.nodeId})`) || 'no sections'}. Nothing was opened: tell the author so.`
  };
}
