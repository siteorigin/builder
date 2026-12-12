# SiteOrigin Builder usability audit

Desktop editor, 12 December 2026

In several workflows the editor lost track of what I was working on. I picked **People** and saw **Home** after leaving Preview. I chose a page that used a component and still saw the catalogue’s example. When I updated an API handler, the test panel still showed a success response from the previous version.

This branch keeps authors on the right page, takes keyboard focus to the next field, makes tools easier to find and simplifies backup setup. I found **13 issues that remain open**. I would start with the import destination and stale API responses. Both can leave an author confident in the wrong result.

Jump to [changes in this branch](#what-changed), [open findings](#open-findings) or [coverage and limits](#coverage-and-limits).

## What changed

### Edit a collection index where it appears in Pages

In Pages, selecting People opened [Preview at /people/][old-people]. The editor still had Home selected underneath, so Back to editing [returned to Home][old-back]. The index row looked like an ordinary page but acted like a link to the published site.

Now choose the index from Pages, the toolbar, Layers or the command menu in an editable project. A [ready-made index][people-fixed] opens in Edit with its layout controls in the Inspector. Use **Index settings** for order, filters and search details. Use **Design index** for a custom layout. **Manage entries** edits the records the page lists. Opening an index alone creates no design and writes nothing to the project.

A [custom index][edit-layer] opens its own layers. I renamed the list, entered Preview, returned to editing, visited another page and reopened the index. [The new name was still there][index-layer-real]. Undoing the first design change returns to the ready-made controls. [Dark appearance][people-dark] uses the same navigation.

- If a [custom index has no published entries][empty-designed], the canvas can be empty. The Inspector now explains why and points to Layers. The regression test renames a layer on an empty index.
- **Edit header menu** used to switch away from People to an ordinary page. It now [keeps the index on screen][index-header-after] when it shows the requested header. The [shared part test](../tests/unit/component-open.test.ts) also covers a collection with its own translated header.
- Content offers **Edit index** separately from the layout of a single entry. The search appearance editor can also open a ready-made index directly.
- **Preview** from an index returns to that index. I also chose **View page** for Services while editing People. **Back to editing** returned to People. From Home, it returned to Home.
- Content mode, read-only projects and guests retain their access limits. A collection without an index gains no page.

[Page selection](../src/renderer/src/panels/collection-preview.ts) and [regression coverage](../tests/e2e/page-switchers.mjs)

### See the page a component is used on

On About, preview the dark Split hero in Components, then choose Home under its uses. [The toolbar changed but the sample stayed on screen][placement-home]. Choosing a page now dismisses the sample and [reveals the actual instance and Inspector][placement-fixed]. The Components sidebar stays available. The same rule applies to the toolbar page switcher.

[Page action](../src/renderer/src/lib/actions.ts) and [tests](../tests/unit/component-open.test.ts)

### Reach the intended tool by name

I tried common editing and project-management phrases in the command menu with a multi-collection project and inspected the leading results. These were particularly misleading when using Enter to accept the first result.

| Search                   | Previous result         | Destination now                  |
| ------------------------ | ----------------------- | -------------------------------- |
| Export files             | Import from Squarespace | Export files tab                 |
| Backup                   | Bring in from WordPress | Backup settings for this project |
| Restore version          | Save version            | Version history                  |
| Review before publishing | No result               | Project health                   |
| Edit People index        | No direct editing route | People in Edit                   |
| New collection           | Go to News              | Choose a starter in Content      |

The menu also recognises terms such as “Image library”, “Manage entries” and “New section”. Plain “Publish” still opens publishing. [Command menu](../src/renderer/src/panels/CommandMenu.tsx)

**New collection** uses the existing chooser. Pending entry edits save before the writer closes. Cancel creates nothing.

### Show authors what they can change in Content mode

I could select a starter and [get a refusal after choosing][locked-rejected]. I could also rename News and [find out at Save][locked-collection-save] that its settings were protected. The failed save left the original name intact.

[Protected Content][locked-settled] now offers the collections that authors can work on. It leaves out creation and design actions, including changing fields, connecting a new source and opening the layout editor. Authors can still add a first entry and view an index. I filed an existing draft under Glaze. Typing a new tag explained how to unlock design editing before I could try to create it.

[Collection checks](../tests/e2e/collection-jumps.mjs) and [categories and tags](../tests/e2e/post-taxonomy.mjs)

### Reach a new section by keyboard

In a simulated 920 × 640 viewport I inserted Testimonials on the Studio starter’s Work page with Enter. The Inspector replaced the sidebar, but [focus stayed on Insert][inserted-review-stable]. It took 30 Tab presses to reach the Inspector and 35 to reach the first text field, including stops inside the canvas.

Now, when the Inspector replaces Insert, [the new section’s first field receives focus][keyboard-insert-after]. I repeated the check at the minimum 1100 × 700 window with [the interface enlarged to 120%][zoom-insert]. Focus landed in the first text field. At 1440 × 900 and normal zoom, the open search keeps focus for another insertion. If someone has moved elsewhere while the change saves, their new focus takes precedence. [Insertion focus](../src/renderer/src/lib/insert-focus.ts) and [both window sizes](../tests/e2e/first-edit.mjs)

### Set up a local backup

Following **Set up backups** to the destination offered [another Set up backups button][backup-setup]. The destination now starts with [Choose folder][backups-fixed]. The status describes whether there is a backup in ordinary language and keeps Git details where a remote exists. Choosing a local folder produced an automatic ZIP. **Back up now** produced a second one. The warning about using the same disk remained visible.

[Backup settings](../src/renderer/src/panels/BackupSettings.tsx) and [version and backup checks](../tests/e2e/versions.mjs)

## Open findings

Priority reflects the consequence and the available recovery in these walks. **High** means a credible risk of choosing the wrong target, relying on a stale result or facing a substantial access barrier. **Medium** means losing progress, context or confidence in the result. **Low** means a confusing detour with an easy recovery. These are proposed changes, with a way to check each one.

### High

#### 1. Choose where imported posts belong

From File, open Import on a site with News and Case studies but no Posts collection. The import offered [Case studies][menu-Import] even when the intended destination was News. After looking for the internal ID `posts`, [the default](../src/shared/collections.ts) takes the first eligible ID alphabetically. The opening step had no destination chooser. Starting from the target collection's own options avoids this. There is still a review before applying the import.

**Check** that choosing News in the global importer shows News again at review and writes only to News. Explain ineligible collections and retain the choice when going back to change the source.

#### 2. Identify which request produced an API response

Send GET to `/api/stock` and receive 5. Edit the handler to return 8 and save. The newer code is ready, but [200 OK and 5 remain][endpoint-old]. [Sending again returns 8][endpoint-new]. The [request panel](../src/renderer/src/panels/EndpointTools.tsx) identifies a result by method and path, which were unchanged.

**Check** that editing the handler or request inputs marks the last result as belonging to an earlier request. Clear that label only when the corresponding request completes. Never resend a request automatically.

### Medium

#### 3. Keep the project name when reconsidering a starter

From Welcome, preview Business, start with it and [enter a site name][name-before]. Go Back, then start with Business again. [The name is blank][name-return]. The equivalent Back step inside New project preserved the name with the Studio starter. No project files had been created.

**Check** that both [entry points](../src/renderer/src/components/ProjectDialogs.tsx) retain the name and compatible options through Back. Cancelling and starting a separate project should start fresh.

#### 4. Give similar images distinct accessible names

In Review alt text, two image links each had the accessible name “Open Image on Home” and had identically named edit fields. [The visible rows][alt-labels] also rely on thumbnails to tell them apart. Opening an image on About correctly focused its field.

**Check** the accessibility tree for unique link and field names using the section or position on the page. Verify that each opens the corresponding image. [Alt text list](../src/renderer/src/panels/AltTextList.tsx)

#### 5. Explain what happens to selected assets across filters

Select Portrait 3 and search for “dining”. [The counter shows 0 of 1][asset-filter-picked]. Clearing the filter brings the selection back. Select Dining room before clearing instead, and [only Dining room remains selected][asset-cleared]. A selection disappears as a side effect of the next pick.

**Check** that the [asset picker](../src/renderer/src/panels/AssetsPanel.tsx) either retains a visible count of hidden selections or explicitly clears the selection when filtering. Confirm exactly which items a batch action will affect before making changes.

#### 6. Return to the publishing checklist after fixing an issue

From About, open Project health and review three outstanding contact details. Use **Replace everywhere** for the sample email. [The replacement succeeded in five places][replace-result], but closing returned to About. Reopening Project health showed two remaining items.

**Check** that someone arriving from [Project health](../src/renderer/src/panels/health/HealthModal.tsx) can finish a [replacement](../src/renderer/src/panels/FindReplace.tsx) and continue the refreshed checklist at the next item. Keep ordinary Find and Replace independent.

#### 7. Inspect a collection page before restoring a version

Save a version while editing News on a project containing Home, About, Contact, News, People and individual entries. View the saved version. [The picker opens Home with three choices][version-preview-news]. Neither index can be selected there. This finding concerns preview coverage only. It does not establish that any data is missing from the saved version.

**Check** that [Saved versions](../src/renderer/src/panels/SavedVersionView.tsx) can show an index at its saved address with its saved content, even after the current project changes. Explain any unsupported page types before someone restores the version.

#### 8. Start a client review on the page being reviewed

Open Client review pages from the published News index. [Home is preselected][baseline-index-review], the first of nine choices. The [dialog](../src/renderer/src/panels/ClientReview.tsx) favours the root route. Manually selecting News and People at desktop and phone widths produced [four captures][review-captured]. The saved review included both routes and omitted the unchecked draft.

**Check** that opening from an eligible published page initially selects it. Respect an explicit selection after that. Never preselect private or draft content.

#### 9. Account for collection pages in Export files

The website summary named Home, About and Contact as three pages and counted the News and People entries. It did not say whether the two index pages listed in Pages were included. A count of entries cannot answer that question.

**Check** that the [export summary](../src/renderer/src/panels/ExportModal.tsx) explicitly lists published indexes or accounts for them separately. Compare the summary with the generated routes, including a collection without an index and one with drafts.

#### 10. Explain the demo store restriction before export

With the Shopify demo store connected, [the Node.js website export appeared ready][demo-export]. Choosing it [stopped the export][demo-checked] and explained where to change the store. No website was exported. Getting there required dismissing the dialog and finding the settings separately.

**Check** that the [website card](../src/renderer/src/panels/ExportModal.tsx) names the demo store restriction and links to Shopify settings before the action. Keep the export guard and make clear which handoff options remain available.

#### 11. Separate the width and padding handles on a heading

On a Business site at 1440 × 900, select [a single-line heading in Layers][handles-settled] with the Inspector closed. The width and right padding controls each had a 24 × 32 pixel target. They shared a 24 × 12.5 pixel strip, about 39% of each target. A pointer in the middle of the overlap hit Width. Both centres still worked independently. The overlap remained after the canvas settled.

**Check** that the [canvas handles](../src/renderer/src/panels/SpacingHandles.tsx) have separate targets as a heading gets shorter and the preview scale changes. Drag each from its edge as well as its centre and verify that only the intended value changes.

### Low

#### 12. Offer indexes as redirect targets

In Site settings, add a redirect. **A page** offered Home, About and Contact. **An entry** offered individual entries. Neither offered News or People. Using **An address** worked for [the redirect from /our-staff/ to /people/][redirect-result].

**Check** that the [destination picker](../src/renderer/src/panels/RedirectsManager.tsx) offers eligible indexes, excludes collections without one and makes clear what happens when the destination address changes.

#### 13. Explain a match hidden in a recent project's path

Searching for “archive” returned every project in a common parent folder containing that word. The distinguishing folder was clipped from the cards. Moving the same test projects to a neutral parent made the search behave as expected. The [filter](../src/renderer/src/lib/recent-places.ts) intentionally searches full paths and descriptions.

**Check** that a match outside the visible text shows the matching path segment or description. Retain the ability to find a project by its parent folder.

## Coverage and limits

I walked the built Electron app on macOS using temporary projects and headless desktop controls. I used the [interaction inventory](../tests/coverage/interactions.ts) to cross-check the app’s workflows. AI features and chat were excluded throughout the usability review. The baseline was `9813fe978c`. I repeated changed paths on this branch. Projects included Business and Studio starters, a fresh install without themes, and a site with five collections spanning published indexes, detail pages, list-only content, drafts and an empty collection. Screenshots use sample data.

| Goal                          | Tasks exercised                                                                                                                                                                                      |
| ----------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Start and reopen a project    | Browse, preview and install themes, compare starters, name a site, duplicate it, open a ZIP, find and pin recent projects, resume editing, locate moved projects and open read-only.                 |
| Organise a site               | Change Home, rename the site, edit a shared header, nest and move pages, follow redirects, try Japanese addresses and use a submenu by keyboard and touch at phone width.                            |
| Build and navigate            | Switch pages, locales, entries and layouts, insert sections, target empty slots, group layers, copy and paste, undo, use keyboard commands, navigate Preview and compare widths.                     |
| Style and manage media        | Check saved styles, hover states, fonts, theme changes, contrast and responsive layout warnings. Drag and rotate images, undo, filter assets and edit alt text.                                      |
| Manage content                | Create and filter entries, use the table and writer, file drafts under tags, follow category links, import posts, check invalid source input and edit search appearance.                             |
| Configure the site and editor | Check site details, redirects, form destinations, visibility, search, visitor text, project settings, integrations and a demo store. Change appearance, reduced motion and editor language.          |
| Coordinate work               | Pin a note to About and reopen the right section from Contact, manage tasks, capture a client review, share pages and exercise viewer and collaborator roles on a local relay.                       |
| Recover                       | Recover after a crash and a preview error. Save, inspect and restore versions with and without Git snapshots, undo a restore and create backup ZIPs.                                                 |
| Deliver a site                | Follow warnings to the affected field, simulate publishing, recover from an export error and check the exported site under a subpath.                                                                |
| Extend a site                 | Open the code editor, insert content into slots, style a marked part, verify the editor markers stay out of exports, keep endpoint drafts, test a local handler, edit it and send the request again. |

I sampled **33 interface states at three sizes**. These were Welcome, the editor panels, eight Site settings groups, two collection indexes with Layers and Inspector, and eight dialogs. I checked 1440 × 900, the minimum window of 1100 × 700 and a compact viewport of 920 × 640. I found no duplicate visible IDs, missing label or description references, or horizontal overflow in the main containers sampled. Chromium’s accessibility tree gave names to the common interactive controls sampled. The two indistinguishable image links in finding 4 show why checking for a name alone falls short.

The walks combined direct interactions with **65 targeted [Electron scripts](../tests/e2e)**. Of those, **61 completed successfully** including reruns. All the scripts changed in this branch passed. Four other scripts stopped early.

- [Fresh install](../tests/e2e/no-themes.mjs) waited for a Themes dialog where Welcome now renders an embedded [Themes view](../src/renderer/src/components/ThemesView.tsx). The [catalogue walkthrough](../tests/e2e/themes-view.mjs) passed. I separately browsed themes, returned Home, installed a theme from a file and reached the project choices.
- [Spelling](../tests/e2e/spelling.mjs) passed the Inspector correction and undo steps. Twice, the native menu returned an empty word for “recieve” in a heading on the canvas. Later steps were not reached.
- [Canvas resizing](../tests/e2e/size-handles.mjs) stopped twice at the handle overlap in finding 11. The later resizing checks remain unverified.
- [Domain setup](../tests/e2e/publish-domains.mjs) tried to open a hidden section after the first simulated publish. In a separate walkthrough, **Add a domain** revealed the section and focused its heading. One Tab reached the field. Entering a test address reached the two setup options. I did not verify the later DNS steps.

This was a task-based inspection with no recruited participants. Tab counts describe one page. The accessibility checks did not include a screen reader study. I used simulated publishing services and sample content. I excluded live deployments, purchases, external account sign-in, packaged installers and native interaction on Windows and Linux.

[people-fixed]: https://pub-423baa1e74ff457f9b976d8f9d801dc4.r2.dev/2026-12-12/app-usability-9813fe9/people-fixed.png
[old-people]: https://pub-423baa1e74ff457f9b976d8f9d801dc4.r2.dev/2026-12-12/app-usability-9813fe9/old-people.png
[old-back]: https://pub-423baa1e74ff457f9b976d8f9d801dc4.r2.dev/2026-12-12/app-usability-9813fe9/old-back.png
[edit-layer]: https://pub-423baa1e74ff457f9b976d8f9d801dc4.r2.dev/2026-12-12/app-usability-9813fe9/edit-layer.png
[placement-home]: https://pub-423baa1e74ff457f9b976d8f9d801dc4.r2.dev/2026-12-12/app-usability-9813fe9/placement-home.png
[placement-fixed]: https://pub-423baa1e74ff457f9b976d8f9d801dc4.r2.dev/2026-12-12/app-usability-9813fe9/placement-fixed.png
[menu-Import]: https://pub-423baa1e74ff457f9b976d8f9d801dc4.r2.dev/2026-12-12/app-usability-9813fe9/menu-Import.png
[baseline-index-review]: https://pub-423baa1e74ff457f9b976d8f9d801dc4.r2.dev/2026-12-12/app-usability-9813fe9/baseline-index-review.png
[name-before]: https://pub-423baa1e74ff457f9b976d8f9d801dc4.r2.dev/2026-12-12/app-usability-9813fe9/name-before.png
[name-return]: https://pub-423baa1e74ff457f9b976d8f9d801dc4.r2.dev/2026-12-12/app-usability-9813fe9/name-return.png
[alt-labels]: https://pub-423baa1e74ff457f9b976d8f9d801dc4.r2.dev/2026-12-12/app-usability-9813fe9/alt-labels.png
[asset-filter-picked]: https://pub-423baa1e74ff457f9b976d8f9d801dc4.r2.dev/2026-12-12/app-usability-9813fe9/asset-filter-picked.png
[asset-cleared]: https://pub-423baa1e74ff457f9b976d8f9d801dc4.r2.dev/2026-12-12/app-usability-9813fe9/asset-cleared.png
[version-preview-news]: https://pub-423baa1e74ff457f9b976d8f9d801dc4.r2.dev/2026-12-12/app-usability-9813fe9/version-preview-news.png
[backup-setup]: https://pub-423baa1e74ff457f9b976d8f9d801dc4.r2.dev/2026-12-12/app-usability-9813fe9/backup-setup.png
[endpoint-old]: https://pub-423baa1e74ff457f9b976d8f9d801dc4.r2.dev/2026-12-12/app-usability-9813fe9/endpoint-old.png
[endpoint-new]: https://pub-423baa1e74ff457f9b976d8f9d801dc4.r2.dev/2026-12-12/app-usability-9813fe9/endpoint-new.png
[demo-export]: https://pub-423baa1e74ff457f9b976d8f9d801dc4.r2.dev/2026-12-12/app-usability-9813fe9/demo-export.png
[demo-checked]: https://pub-423baa1e74ff457f9b976d8f9d801dc4.r2.dev/2026-12-12/app-usability-9813fe9/demo-checked.png
[replace-result]: https://pub-423baa1e74ff457f9b976d8f9d801dc4.r2.dev/2026-12-12/app-usability-9813fe9/replace-result.png
[redirect-result]: https://pub-423baa1e74ff457f9b976d8f9d801dc4.r2.dev/2026-12-12/app-usability-9813fe9/redirect-result.png
[backups-fixed]: https://pub-423baa1e74ff457f9b976d8f9d801dc4.r2.dev/2026-12-12/app-usability-9813fe9/backups-fixed.png
[inserted-review-stable]: https://pub-423baa1e74ff457f9b976d8f9d801dc4.r2.dev/2026-12-12/app-usability-9813fe9/inserted-review-stable.png
[index-layer-real]: https://pub-423baa1e74ff457f9b976d8f9d801dc4.r2.dev/2026-12-12/app-usability-9813fe9/index-layer-real.png
[review-captured]: https://pub-423baa1e74ff457f9b976d8f9d801dc4.r2.dev/2026-12-12/app-usability-9813fe9/review-captured.png
[empty-designed]: https://pub-423baa1e74ff457f9b976d8f9d801dc4.r2.dev/2026-12-12/app-usability-9813fe9/empty-designed.png
[people-dark]: https://pub-423baa1e74ff457f9b976d8f9d801dc4.r2.dev/2026-12-12/app-usability-9813fe9/people-dark.png
[index-header-after]: https://pub-423baa1e74ff457f9b976d8f9d801dc4.r2.dev/2026-12-12/app-usability-9813fe9/index-header-after.png
[keyboard-insert-after]: https://pub-423baa1e74ff457f9b976d8f9d801dc4.r2.dev/2026-12-12/app-usability-9813fe9/keyboard-insert-after.png
[locked-rejected]: https://pub-423baa1e74ff457f9b976d8f9d801dc4.r2.dev/2026-12-12/app-usability-9813fe9/locked-rejected.png
[locked-collection-save]: https://pub-423baa1e74ff457f9b976d8f9d801dc4.r2.dev/2026-12-12/app-usability-9813fe9/locked-collection-save.png
[locked-settled]: https://pub-423baa1e74ff457f9b976d8f9d801dc4.r2.dev/2026-12-12/app-usability-9813fe9/locked-settled.png
[zoom-insert]: https://pub-423baa1e74ff457f9b976d8f9d801dc4.r2.dev/2026-12-12/app-usability-9813fe9/zoom-insert.png
[handles-settled]: https://pub-423baa1e74ff457f9b976d8f9d801dc4.r2.dev/2026-12-12/app-usability-9813fe9/handles-settled.png
