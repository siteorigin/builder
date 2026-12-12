# WordPress seed

WordPress's own copies of the reference content (`../reference/`), the seed for its import routes (#5590): a WordPress export, a database dump and an All-in-One WP Migration backup of one throwaway site.

## How it was made

- **When:** 12 December 2026, on WordPress 7.2 with its default theme, PHP 8.3 and MySQL 8.0.40, at `http://localhost/hillside-seed`.
- **How:** the site was installed with WP-CLI. A script turned each reference post and page into block markup (paragraphs, headings, lists, a table, a quote, code, images, a gallery, YouTube and Vimeo embeds, the map as a Custom HTML block, footnotes) and created it with its author, date, status, categories, tags, excerpt and featured picture. The pictures were uploaded to the media library first. The three authors are users with the Author role, and Vegetables is a category under Growing.
- **Planted secrets:** the site holds values that must never reach a project it is imported into (#3712). The admin's email is `leak-check@example.com`. The key `sk-leakcheck-123` is in an option, in the settings of a stand-in plugin (Hillside Newsletter, with the admin's email as its reply-to address), and in the admin's user meta. The wp-config salts are `planted-<name>-hillside-seed`. None of these files holds wp-config, so the salts are there for a backup that does. `manifest.json` lists every planted value with the four users' password hashes, and `tests/unit/import-corpus-scrub.test.ts` fails if any other secret, or one of these outside this folder, is committed.

## The files

- `hillsidenotes.WordPress.2026-12-12.xml`: **Tools › Export › All content**, made by the same function the screen calls.
- `hillside_seed.sql`: the whole database, from `wp db export` (mysqldump 8.4).
- `localhost-hillside-seed-20261212-145047-dlzi0v8benj1.wpress`: All-in-One WP Migration 7.114, exported to a file with themes, plugins and must-use plugins left out. It was made after the backup plugins were installed, so its database also holds their tables and settings, and a session for the admin.

A Duplicator backup was made too (Duplicator 5.3.0, database and uploads only). It isn't committed: Duplicator always packs its installer into the backup, which made it 3.9 MB, against 150 KB of the site's own files.

## What WordPress couldn't hold

- **SVG:** the media library refuses SVG uploads, so `logo.svg` isn't there. The logo post and the About page still link to it, and the link is broken.
- **Addresses:** the address `Été en Fête 2026` became `ete-en-fete-2026`.

HEIC uploads are taken. Everything else in the reference content is there: private, scheduled and draft posts, the post by two authors under its first author only, since WordPress has one author a post.

## What the import should bring

15 posts and 5 pages from each file. Each also has the theme's navigation menu ("Main"), which the import leaves out.

- **The export and the dump** link to their pictures by the site's address, which no longer serves them, so all 13 are missing.
- **The backup** holds the uploads: 6 pictures come in, and 4 are missing. These are the logo in two places, the polytunnel picture missing on purpose, and the HEIC packet, which the import refuses although the picture library converts HEIC (#5603).
