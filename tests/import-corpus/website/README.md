# Another website

The seed for **Another website** (#5596): the reference content in `../reference/` as a plain static site, the way a small blog built by a generator is published. It comes in both ways the route takes: the site's folder (or a ZIP file of it), and a page by its address.

## How it was made

`make.mjs` builds it with Eleventy 3.1.8 and markdown-it-footnote 4.0.0, both pinned, installed into `.tmp/website-make/` (so it needs the network), and packs the ZIP file with the `zip` command (macOS and Linux have it). What those two depend on is resolved on the day, so a later build may differ in its markup: the committed site is the seed. Run it from the repository to build it again:

```sh
node tests/import-corpus/website/make.mjs
```

`generator/` is the Eleventy project: its configuration, Nunjucks layouts and stylesheet. The reference posts and pages are copied in beside it at build time, so the content stays in one place. The build:

- writes each published post at `/notes/<slug>/`, its slug made the way Eleventy's `slugify` makes one (`Été en Fête 2026` is `/notes/ete-en-fete-2026/`), and leaves out the draft, the private post and the post scheduled for 2027;
- writes each page at its parents' address and its own (`/about/team/volunteers/`), with breadcrumbs, and lists a page's own pages under its text;
- adds what a generator adds around them: a home page with the latest notes, a list of every note at `/notes/`, a page for each category, a `404.html`, an Atom feed at `/feed.xml`, and one stylesheet at `/css/site.css` that declares the site's colors and fonts;
- serves the pictures from `/notes/pictures/`, the missing `polytunnel.jpg` still named where the post shows it;
- turns a YouTube or Vimeo address alone on a line into a player, as an embed plugin does, and footnotes into markdown-it-footnote's list.

## What it holds

- `site/hillside-notes.example.com/`: the built site. It is read two ways:
  - as **a website's folder**, given to Import whole (`file` in the manifest);
  - as **the files a plain host serves** for `https://hillside-notes.example.com/`, by the `web-address` entries, which name `site/` as their folder: the host serves the folder as it is, so its pages are saved with their stylesheet and pictures under the addresses they came from.
- `hillside-notes.zip`: the same site packed the way an author zips a folder to send it, one folder named `hillside-notes/` at the top, every member's time set to the build's day.

The platform has no limits of its own to write down: a static site holds whatever the generator writes. Eleventy has no nested categories, so Vegetables is a category beside Growing, and nothing private or scheduled is published.

## What its import brings

- **The folder and the ZIP file**: 24 pages, the home page among them (each post, page, list, category and the 404 page is a page of its own), no posts, 17 pictures and 5 missing (the one missing picture, on the four pages that show it), and `feed.xml` named as a file no page shows.
- **A page by its address**: the page, its pictures (on the home page, the missing one counted as missing), and its stylesheet named as left out. The four entries are the home page, a post with a table and pictures, the post with the gallery's WebP and HEIC pictures, and a page three levels deep. Importing a page by its address again finds the page it brought (#5617), so each runs every check.
