# Squarespace seed

Squarespace's export of the reference content (`../reference/`), the seed for its import route (#5591). Squarespace exports a site as a WordPress export, so Builder reads it with its WordPress reader.

## How it was made

- **When:** 12 December 2026, on Squarespace 7.1 with the Basic plan, billed monthly. A trial site can't export: its export runs and says it's complete, but every item in the file is empty.
- **How:** the reference posts and pages were rebuilt by hand in Squarespace's editor, on a site made from a template. The template's own pages, its podcast blog and its member site were deleted before the export. The site was published and set to Public, then exported from **Settings › Import & Export Content › Export › WordPress**, with Notes as the blog.
- **Changed after export:** the account's email, in the author block and each post's `dc:creator`, is replaced with `author@corpus.example`. Nothing else is changed, the mixed line endings included (510 of the file's 573 lines end in CRLF).

## What Squarespace couldn't hold

- **Authors:** one per site, so the three authors and the post by two of them aren't there.
- **Categories:** flat, so Vegetables isn't under Growing.
- **Private posts:** none. The members post is set to Needs Review instead, and exports as `pending`.
- **Pictures:** SVG and HEIC uploads are refused, so the logo post has no picture, the About page has no logo, and the gallery has 3 of its 4 packets. A picture that doesn't exist can't be added, so the polytunnel post ends in an empty paragraph.
- **Formatting:** no superscript or inline code, so footnote markers are plain numbers and `heap --turn` is plain text.
- **Titles and addresses:** a title is cut at 200 characters, so the long title ends "…with a po". Typing `Été en Fête 2026` as the address gave `tenfte2026`, since the editor drops accented letters and spaces as you type. The straight apostrophe in "Members' notes" became a curly one.
- **Pages:** no parent pages, so The team and Volunteers are top-level pages.

## What the export leaves out

- **Page bodies:** all five pages export as an empty `<article class="sections">`, though the live pages show their text. The template's pages, made the same way, exported in full before they were deleted.
- **Tables and the map:** the tables, in Code blocks on the spring planting post and the Volunteers page, and the map embed on the planting day post are missing. The YouTube and Vimeo embeds are there.
- **Site title:** the export says "Your Site Title", since the title couldn't be set in the header editor.

## What the export adds

- **Deleted posts:** the template's four demo posts, deleted from the blog before the export, still export as drafts dated 2019, with spaces and capitals in their slugs (`Blog Post Title One-3zaa9-…`) and a featured picture each. An import brings them back as drafts.
- **An empty category:** a category named `null - null` that no post uses.
- **Statuses:** the scheduled spring fair post exports as `pending`, like the members post. The draft exports too, though Squarespace's help says drafts don't.
- **Pictures by address:** every picture is a link to Squarespace's image server, as an `<img>` in the body or an attachment for a featured picture. An import that doesn't download them reports all 12 missing.

## What the import should bring

19 posts (the 15 reference posts and the 4 deleted ones), 5 pages with empty bodies, and 12 missing pictures, as `manifest.json` records.
