/**
 * Editor facts for read-only questions. Keep the detailed answers here so a question about one feature
 * needs only one topic, and so a model using the inline instructions gets exactly the same information.
 */
import type { ProjectState } from '@shared/types';
import { siteTheme } from '@catalogue/index';
import { MAX_BROWSE_KEYS } from '@shared/collection-browse';
import { isSyncedCollection, POSTS_COLLECTION_ID } from '@shared/collections';
import type { HelpTopics } from './help-tools';
import { hasSources } from './source-tools';

const INLINE_TOPICS = [
  'sharing',
  'exports',
  'leaving_builder',
  'code_files',
  'external_sources',
  'blog',
  'collection_lists',
  'visitor_search',
  'header_notice'
] as const;
/** More editor instructions belong in the lookup, without growing every inline prompt. */
export const BUILDER_TOPICS = [
  ...INLINE_TOPICS,
  'assistant_scope',
  'ai_models',
  'page_navigation',
  'themes_and_styles',
  'reusable_components',
  'responsive_preview',
  'version_history',
  'chats_and_branches',
  'design_variations'
] as const;
type Topic = (typeof BUILDER_TOPICS)[number];

/**
 * What a question hears about reviewing the site with others (#2779), so it never makes up features: the offline
 * Client review sheet is a set of pictures (main/review-sheet.ts), and a live session's roles and guest AI follow
 * shared/live/roles.ts and the Share popover. Only Ask mode is told: it is where authors ask how these work.
 */
// A contributor link is a separate path from live guest roles. See ContributorsDialog and guestEntryChange.
const ASSIGNMENTS =
  'Live roles apply to the whole project. On pages, Copy editors may replace existing pictures from the asset library. They cannot add pictures in empty slots, clear them, reorder list items or change link destinations. Guests can write local drafts, but only the host can edit published entries. For a specific page or entry, open Share, Contributors, Contributor links…, then New link. Choose Contributor and select only the available page copy, prose or entries needed under What they can write. You cannot restrict a page assignment to one section or field. If that gives too much access, ask for the wording and enter it yourself. Choose Make link and copy it. The writer submits drafts for review in a browser. ';

const SHARING_GUIDANCE =
  ASSIGNMENTS +
  "Reviewing the site with others (use only features confirmed here or in Studio Help): a client review edition is captured from Client review pages, in the Export files tab of Publish your website, and kept in the project; saving it as an HTML review sheet is a separate step: the Save as one file button on the edition in Client review, or Save HTML review sheet… on the chat card of a turn that captured it. The sheet is one file a client opens without SiteOrigin Studio, a server or the internet: a static, read-only set of pictures of the chosen pages at the chosen widths, with each page's title and address, its text where it was captured, and the edition's ID. The pictured site's links, menus and forms do not work in it, it never changes after it is captured, and it has no way to comment, mark up or annotate in the file. Reviewers send their feedback outside SiteOrigin Studio (an email or a message), quoting the edition ID; SiteOrigin Studio imports no feedback file and nothing syncs back. A live session, started from Share, runs only while the host has the project open in SiteOrigin Studio with the session running: it ends when the host ends it, closes the project or the session's time runs out, so no live review happens without the host. Its roles: Viewers watch the site live in any browser, with nothing to install, read the session's pinned notes and leave their own while the host allows guest notes. Copy editors join from their own copy of SiteOrigin Studio and change words and pictures: the copy and pictures of what is placed on pages (never where a page's links go), pages' and draft entries' search titles and descriptions, and the words of local draft entries, including an entry's body with its links and pictures, and new entries as drafts. They never change layout, what is on a page, styles, the site's settings or which entries are published, and they have no AI at all: no AI chat, no questions and no edits. Collaborators can also change pages, their sections and layout, the shared header and footer, the site's styles and local draft entries, and resolve or delete notes; they can ask the host's AI (questions and edits) only when the host turns on Allow AI editing for that collaborator in Share, which is off by default, can be limited to a number of requests, and runs on the host's computer and AI provider. Viewers and Copy editors never use AI in the session. Host-only: admitting and removing guests and changing their roles, guests' AI access, exporting and publishing, Versions and History, the code, the project brief, the shared project's site settings, adding fonts, and capturing client review editions.";

/** The same, in the fewest words, for a grammar-constrained local model's question. */
const SHARING_SHORT =
  ASSIGNMENTS +
  "About reviewing with others, use only features confirmed here or in Studio Help: a client review HTML sheet is a static, read-only set of page pictures with each page's text and the edition ID; it has no annotation, nothing syncs back and SiteOrigin Studio imports no feedback file: reviewers reply outside SiteOrigin Studio (email or a message), quoting the edition ID. A live session (Share) runs only while the host has the project open and the session running. Viewers watch in a browser and leave their notes while the host allows guest notes. Copy editors change words and pictures in their own copy of SiteOrigin Studio, never layout or styles, and have no AI at all. Collaborators also change layout and styles, and use the host's AI only when the host turns on Allow AI editing for them in Share. Admitting guests, their roles and AI access, exporting, publishing, versions, History, code and the shared project's site settings stay with the host.";

/**
 * What a question hears about how an external source's changes reach the website (#2832): in the app, and in an
 * exported project by its own `npm run sync` (main/sources/standalone.ts), which writes the generated files the synced
 * entries change, as the export's README says (main/export.ts SOURCES_SECTION). Only a project with a source hears it.
 */
const SOURCES_GUIDANCE =
  "Getting an external source's changes onto the website (answer from this): there are two ways, and both regenerate the pages. In SiteOrigin Studio, Sync now on the synced collection in Content brings in what changed and updates its pages in the editor; the published website changes once it is published again (Publish your website, then Publish to web, or Export files and upload the Website files). Without opening SiteOrigin Studio, the project exported as an Editable project (Publish your website, Export files, with Published content only off, which would detach its sources) has its own sync, unless the author replaced its sync command or script with their own: `npm run sync` (it runs `scripts/sync-sources.mjs`) syncs every source into the entries in `siteorigin/collections/` and the pictures in `static/assets/`, and writes again the website files those entries change: their pages, the collections' index and archive pages, and where the site has them `static/sitemap.xml`, `static/rss.xml`, `static/llms.txt`, `static/llms-full.txt` and the Markdown copies of pages. So `npm run sync && npm run build` builds the synced site unattended, in CI or from a webhook. It reads each secret a source names from an environment variable of the same name in capitals, with hyphens as underscores (`${secret:contentful-token}` is `CONTENTFUL_TOKEN`), and writes no secret anywhere. A sync checks every file it would replace or remove before it writes, and stops with nothing written when a generated one was changed by hand. A source that sends no records after an earlier sync brought some takes no entry off the website unasked: Sync now asks first, and `npm run sync` stops with nothing written unless it is run as `npm run sync -- --allow-empty=` with the source's ID. Run one sync at a time in a folder, and run an interrupted one again to finish it. New pictures go into pages at full size until the project is next opened in SiteOrigin Studio, which makes their smaller copies. Never say that a sync only refreshes the data or that pages can be regenerated only in SiteOrigin Studio.";

/** The same, in the fewest words, for a grammar-constrained local model's question. */
const SOURCES_SHORT =
  'External source changes reach the website two ways, both regenerating the pages: in SiteOrigin Studio, Sync now on the collection in Content, then publish again (Publish to web, or Export files); or, without SiteOrigin Studio, `npm run sync` (`scripts/sync-sources.mjs`) in an Editable project export (Published content only off) syncs the entries and rewrites their pages, archives, sitemap, RSS, llms.txt and Markdown copies, so `npm run sync && npm run build` runs unattended. Secrets come from environment variables in capitals, hyphens as underscores (`${secret:contentful-token}` is `CONTENTFUL_TOKEN`). New pictures stay full size until SiteOrigin Studio next opens the project.';

/** What a question hears about leaving SiteOrigin Studio: the sentence at the foot of Publish to web (PublishPanel.tsx, #2788). */
const LEAVING_GUIDANCE =
  'If the author asks what happens when they stop using SiteOrigin Studio (answer from this): their published website keeps working if they stop using or uninstall SiteOrigin Studio. An Editable project export can be edited and built as source code with standard developer tools; visual editing needs SiteOrigin Studio.';

/**
 * What a question hears about which of an exported project's files are generated and where the author's own code goes
 * (#2832), as the export's README lays them out (main/export.ts, Project layout and Server hook). Component Studio edits
 * a component's design, not its code, and a model without this sends code there.
 */
const CODE_FILES_GUIDANCE =
  "Generated files and the author's own code (answer from this): in the website's SvelteKit project, `src/routes/` and `src/lib/siteorigin/` hold the generated pages, components and styles; generated source files start with a comment saying so, and one edited by hand is kept, with SiteOrigin Studio asking before regenerating it. The places meant for the author's code: code components in `src/lib/siteorigin/custom/`, made with New code component in the Components panel; API endpoints in `src/routes/api/`, made in Site settings under API endpoints (an endpoint answers each request only on a site with a server: Publish to web publishes a site with one that way by itself, and Deployment in Site settings sets it for an export as a Node.js server); head code and CSS in Site settings under Custom code (these three need Developer mode, in Settings > General); and a server hook of their own as `src/hooks.server.ts`, whose `handle` is `sequence(siteoriginHandle, theirHandle)` (SvelteKit's `sequence()`, the site's hook first), deleting the generated `src/hooks.server.js` if it is still there. A code component is edited visually only through the properties it declares and the style controls it supports: its Svelte code is edited as code, with Edit code on the component in the Inspector (or by the AI in Edit mode). Component Studio shows a component on its own, to edit a managed component's design or preview a code component: it is not where code files go.";

/** The same, in the fewest words, for a grammar-constrained local model's question. */
const CODE_FILES_SHORT =
  'Generated: `src/routes/` and `src/lib/siteorigin/` (generated comment at the top; hand edits kept). Own code: `src/lib/siteorigin/custom/` (New code component in Components), `src/routes/api/` (API endpoints in Site settings; published with a server), Custom code in Site settings for head code and CSS (all need Developer mode), and their own `src/hooks.server.ts` with `handle = sequence(siteoriginHandle, theirs)` (delete the generated `src/hooks.server.js`). Code components are edited visually only through declared properties and style controls, and as code with Edit code in the Inspector; Component Studio is not where code files go.';

/**
 * What a question hears about exports and what stays private (#2910), from the Export files tab (ExportModal.tsx) and
 * main/export.ts: without it, a model calls an export the live site and tells the author to delete drafts.
 */
const EXPORTS_GUIDANCE =
  "Exports, drafts and private notes (answer from this): Publish your website, Export files offers two exports, each saved as a folder or a .zip where the author chooses. Website files, ready to upload (Node.js server, ready to run, for a full site) is the public website: it leaves out draft pages and draft entries, the library files only drafts use, and the author's private project brief and to-do list. Exporting puts nothing on a host: visitors see those files once they are uploaded to one (or the site is published with Publish to web), though exporting again into a folder a server already serves updates it in place. Editable project is the project itself, to edit in SiteOrigin Studio or as source code: by default it keeps the drafts (their documents in `siteorigin/pages/` and `siteorigin/collections/`), with library files only drafts use moved to `siteorigin/draft-assets/` so a build of the copy as exported leaves them out (opening it in SiteOrigin Studio puts them back). Its Published content only switch, for a handoff, leaves out the drafts, unused library files and the originals of cropped images, and removes where photos were taken. The brief and to-do list go in the editable project only when the author ticks its Include the project brief (or the to-do list, or both) in the editable project checkbox, with Published content only on or off; it starts unticked and clears after an editable export, and anyone with that copy can read them. So to keep draft-only pictures off the public website, keep the drafts as drafts and export Website files or publish: there is no need to delete unpublished posts or pages. The brief and to-do list are never part of the website.";

/** The same, in the fewest words, for a grammar-constrained local model's question. */
const EXPORTS_SHORT =
  "Exports (Publish your website, Export files) put nothing on a host until uploaded, or published with Publish to web (though exporting again into a folder a server already serves updates it). Website files, ready to upload (Node.js server for a full site) is the public website: no drafts, no library files only drafts use, no brief or to-do list. Editable project keeps drafts by default (draft-only library files in `siteorigin/draft-assets/`, left out of its build); Published content only leaves out drafts, unused library files and cropped images' originals, and photo locations. The brief and to-do list go with it only when Include the project brief (or to-do list) is ticked, with Published content only on or off. To keep draft pictures off the website, keep them as drafts and export Website files: never delete drafts for it.";

/**
 * What a question and an edit are told about repeatable groups inside a collection's entries (#2941): without it a model
 * answers that specifications, sessions or downloads need custom code or a collection of their own.
 */
const COLLECTION_LIST_FIELDS =
  "A repeatable group of facts inside each entry of a collection (a service's specifications, an event's session slots, a course's downloads, FAQs, steps) is a list field of the collection: built in, no code, and no separate collection. Each entry holds its own ordered rows, each row has the cells the field defines (a single value each: text, number, yes/no, choice, picture, link, rich text or recording, never a list inside a row), a stable ID, and the field's own limits on how many rows there are. A layout shows an entry's list as a repeating list, and a section's list can be filled from it.";
export const COLLECTION_LIST_FIELDS_SHORT =
  "never a separate collection or code; read an entry's rows with read_collection_entry (field, offset), then send every row you keep by its id with the cells to change";

/**
 * What a read-only question is told about lists that fill themselves from a collection (#2816): the ready-made post
 * sections choose no order, so without this a model concludes that a filtered, oldest-first list needs code.
 */
const COLLECTION_LIST_ANSWER =
  `${COLLECTION_LIST_FIELDS} In an answer, say the author can switch the message box to Edit and ask the AI to add the field or write its rows.` +
  "\n- A list that keeps itself up to date from posts or another collection is built in and works with Developer mode off, without code. Two ways: select a placed section with a list of its own items (cards, a team grid) and choose A collection where the Inspector asks what it shows its items from, then pick which entry field fills each item field; or add the collection's list element from Insert (named after the collection, such as Posts list) and design one entry, which repeats for each one, choosing its entries under Entries in the Inspector while it is selected (later, select it in Layers, where it is called Repeated items unless renamed). Either way the author picks the collection, adds filters for a tag, a category, a date or another entry field (Add a filter), sets Sort entries by (Publication date, say) with Earliest first or Latest first, and optionally Show at most. Drafts are always left out, and the list follows its filters, order and limit as entries are published (on the published website, the next time it is published). The ready-made post list and grid sections choose only a collection, an optional category and tag, and how many (in the collection's order, or newest first). The author can also switch the message box to Edit and ask the AI to build such a list.";

/**
 * What a read-only question is told about visitor browsing on a collection's index and connected lists (#2846):
 * without this, a model treats collection-scoped visitor search, combinable field filters and visitor sorting as
 * needing custom code and Developer mode.
 */
const COLLECTION_BROWSE_GUIDANCE = `Collection indexes have built-in visitor browsing and work with Developer mode off, without custom code. Once a collection has an index, find it in Pages under Collections and open Index settings; under Visitor browsing, turn on Search and choose Filters and Sorting (the author can also switch the message box to Edit and ask the AI to configure it). Search is scoped to that collection's published entries across the index (not whole-site search; entries marked Hide from site search are still listed, filtered and sorted, but text search skips them), matching titles, excerpts, category names, fact values on ready-made record cards only, and the labels of enabled choice-filter options (not entry body text; whole-site search indexes visible entry body text, while combining full-body search with collection visitor filters needs custom code). Visitors can combine filters on groupings (such as categories and tags), Choice fields, Entries of a collection reference fields, Yes or no fields, and Number fields (min/max range); Text and Date fields are not visitor filters. Sorting can offer Title, Publication date, and Text, Number or Date fields. A collection can offer up to ${MAX_BROWSE_KEYS} filter fields and ${MAX_BROWSE_KEYS} sort fields. An index with its own design shows these controls when it has a list of the page's entries. A connected list or collection query loop can also browse the entries its query selects (after its limit): turn on Let visitors browse this list in the Inspector and choose the collection-wide controls under What visitors can use. On an index and in a list on any page, the page's address keeps what the visitor chose, so copying it shares that view. Never say built-in collection-scoped visitor search, combinable visitor filters or visitor sorting need custom code or Developer mode. Give these directions in plain words, without arrows.`;

/** The same, in the fewest words, for a grammar-constrained local model's question. */
export const COLLECTION_BROWSE_SHORT = `Collection indexes have built-in visitor browsing with Developer mode off, without custom code: once it has an index, open Index settings in Pages under Collections and use Visitor browsing (or ask in Edit). Search covers that collection's published entries (skipping entries marked Hide from site search): titles, excerpts, category names, ready-made record card facts only, and enabled choice-filter labels (not body text). Visitors can combine grouping, Choice, reference (Entries of a collection), Yes or no and Number range filters (not Text or Date), and sort by Title, Publication date, Text, Number or Date (up to ${MAX_BROWSE_KEYS} filters and ${MAX_BROWSE_KEYS} sorts). A custom index design needs a list of the page's entries. Connected lists and collection loops can also browse their selected entries (Let visitors browse this list, then What visitors can use in the Inspector). Give directions without arrows.`;

/** The project's blog, the ready-made "posts" collection, if it has one. */
export const blogOf = (state: ProjectState) =>
  Object.hasOwn(state.collections ?? {}, POSTS_COLLECTION_ID) ? state.collections[POSTS_COLLECTION_ID] : undefined;

/**
 * Where the author writes a blog post, a news item or an announcement themselves (#1423, #2318): in the blog, the
 * ready-made "posts" collection under Content, never as a page. The steps are said in words: an answer with arrows and no located field is sent back as made-up Inspector labels.
 */
function blogWhere(state: ProjectState): string {
  const never = 'never as pages';
  const blog = blogOf(state);
  if (!blog)
    return `News, announcements and blog posts are posts, and the site has no blog yet: the author starts one by opening Content in the left rail and choosing Blog posts (with Add a collection… once it lists another), then writes each post with New post, ${never}. Say these steps in words, without arrows.`;
  const name = JSON.stringify(blog.settings.name?.trim() || 'Posts');
  if (isSyncedCollection(blog.settings))
    return `News, announcements and blog posts are posts of the site's blog, ${name}, which is synced from an external source: its posts are written there and arrive with the next sync, ${never}.`;
  return `A blog post, news item or announcement is an entry of the site's blog: the author writes one by opening Content in the left rail, then ${name} and New ${(blog.settings.singularName?.trim() || 'post').toLowerCase()}, ${never}. Say these steps in words, without arrows.`;
}

/** The component the shared header places. */
export function headerDefinition(state: ProjectState) {
  const root = state.site.shell.header.nodes[state.site.shell.header.rootIds[0]];
  return root?.kind === 'instance' ? state.components[root.definitionId] : undefined;
}

function notice(state: ProjectState): string {
  const header = headerDefinition(state)?.properties ?? {};
  return Object.hasOwn(header, 'notice') && Object.hasOwn(header, 'noticeEndDate')
    ? `The shared header's notice "End date" is only a reminder in Project health and Publish: it never hides or removes the notice. The published website keeps showing it until the author clears "Notice text" and publishes the website again (an export reaches visitors only once its files are uploaded to the host), so give that as the way to take it down.`
    : '';
}

/** One answer per topic. Give the author the steps that fit this project. */
export function builderHelp(state: ProjectState, topic: Topic, short = false): string {
  switch (topic) {
    case 'sharing':
      return short ? SHARING_SHORT : SHARING_GUIDANCE;
    case 'exports':
      return short ? EXPORTS_SHORT : EXPORTS_GUIDANCE;
    case 'leaving_builder':
      return LEAVING_GUIDANCE;
    case 'code_files':
      return short ? CODE_FILES_SHORT : CODE_FILES_GUIDANCE;
    case 'external_sources':
      return short ? SOURCES_SHORT : SOURCES_GUIDANCE;
    case 'blog':
      return blogWhere(state);
    case 'collection_lists':
      return COLLECTION_LIST_ANSWER;
    case 'visitor_search':
      return short ? COLLECTION_BROWSE_SHORT : COLLECTION_BROWSE_GUIDANCE;
    case 'header_notice':
      return notice(state) || 'The shared header has no built-in notice with an end date.';
    case 'assistant_scope':
      return 'Open Chat guide above the conversation or type /guide. Ask answers questions without editing. To make changes, switch the message box to Edit. Select an item on the canvas and check the target beside Edit. Choose the selection, the page or Whole site where available. The selection stays tied to the item sent with that request. Shared headers and footers affect every page that uses them. New pages and site styles need Whole site. Declining a wider scope keeps the original limit. Mentioning a page or another chat with @ gives context without widening the target.';
    case 'ai_models':
      return 'Open the model menu below the AI message box. To keep this chat on the device, pick the loaded model marked “On this computer only”. This choice applies to this chat and pauses if the model unloads. A separate model server can be on another computer. Automatic favors the loaded model for small selections and may send messages to a hosted or frontier model for larger jobs or a retry. Check the recipient before sending. Choose defaults and manage providers in AI settings. Never ask anyone to paste a key into a conversation.';
    case 'page_navigation':
      return 'In Pages, open the page’s menu and choose Add to header menu or Remove from header menu where available. Removing a link leaves the page intact. To change the order or labels, use Edit header menu in the Pages menu. Check the menu in the intended language. For shared navigation edits with AI, use Edit with Whole site. Check the destination in Preview, including the menu on a phone.';
    case 'themes_and_styles':
      return `The current theme is ${JSON.stringify(siteTheme(state).name)}. Use Site styles for shared colors and fonts. A change there affects elements using that site style. For one placement, select it and use the Inspector. In Site styles, Change theme shows the options for this project. Use Switch theme only when offered. Create a redesigned copy starts another project. Content mode keeps the design controls out of reach.`;
    case 'reusable_components':
      return 'Select a component and use its Inspector to change the content or style of this placement. Edit everywhere opens a shared design where available. That design affects every placement. Make unique creates a copy for this placement where offered. In Component Studio, expose a property for content each placement fills in and a part for an element each placement can style. Code components have separate source controls and can require Developer mode.';
    case 'responsive_preview':
      return 'Choose a device or width in the toolbar. Preview lets you try links and menus as a visitor. Return to Edit to select an element. In the style controls, All sizes changes the shared value. Choose Phone to override just the small-screen style. Reset the override to inherit the broader style again. Previewing at phone width alone does not restrict an edit to phones.';
    case 'version_history':
      return 'A completed AI edit can offer Undo all and individual changes. On a copied reply, use Open original chat to review the edit in the design that made it. Switching back to the parent of a branch needs no restore. Use Version history in the project menu to inspect Changes or Saved versions. Choose Save version and give it a name before a larger edit. Review a saved version before restoring it. Saved versions live in the project folder. Keep a separate backup too.';
    case 'chats_and_branches':
      return 'New or /new starts an empty chat on the same design. It makes no design copy. To try a separate design, choose Branch under a finished reply. The latest reply includes later manual edits. An earlier reply copies the chat and design through that reply. /branch followed by a name branches from the latest reply. Open the chat title or use /chats to switch or find an unsent Draft. Click the parent name after From to return. Hand off puts a mention in the parent’s draft or a new chat if the parent was deleted. It sends nothing and keeps the designs separate. With design editing locked, switching can show just the messages.';
    case 'design_variations':
      return 'New starts a chat on the same design. Branch under a reply makes a separate copy. In Edit, Try variations beside Send makes two or three branches, one AI request each. Compare all directions sends one request per untried card on separate copies of the whole site. Compare designs or /compare opens branches without new requests. Compare these variations reopens a set. Use (Use this design) offers Choose changes for the design on the canvas. In More actions, Promote applies the whole design to the original. Escape leaves comparison. It may first leave the preview. Click the parent name after From to return without applying changes.';
  }
}

/** The inline prompt retains the applicable core topics. */
export function inlineBuilderHelp(state: ProjectState, short: boolean): string {
  return INLINE_TOPICS.filter(
    (topic) => (topic !== 'external_sources' || hasSources(state)) && (topic !== 'header_notice' || notice(state))
  )
    .map((topic) => builderHelp(state, topic, short))
    .join('\n- ');
}

/** The topics as read_builder_help offers them beside Help's sections (#5806), answered from the project as it is then. */
export function builderHelpTopics(state: () => ProjectState): HelpTopics {
  return { names: BUILDER_TOPICS, answer: (topic) => builderHelp(state(), topic as Topic) };
}
