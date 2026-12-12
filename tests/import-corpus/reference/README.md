# Reference content

The content every platform's seed export is made from (#5558): Hillside Notes, the newsletter of a made-up community garden. It is rebuilt by hand on each platform (WordPress, Squarespace, Webflow, Ghost, Notion and the rest) and exported, so each import can be compared with the same content. Everything in it was written and drawn for these tests. No one's real site goes in.

`manifest.json` lists it: the site's title, its authors and categories, each post and page with its status, terms and pictures, and what each post is there to test (`covers`).

## What it covers

- Formatting: headings, lists and nested lists, a table, a quote, code, footnotes, strikethrough, a gallery, and YouTube, Vimeo and map embeds.
- Text: right-to-left Arabic and Hebrew, Japanese, Greek, Cyrillic, Chinese and Korean, emoji, letters written with combining accents, a very long title and an empty post.
- Status: 12 published posts, a draft, a post scheduled for 2027 and a private post.
- Structure: three authors and a post by two of them, nested categories (Vegetables under Growing), tags, and pages three levels deep (About, then The team, then Volunteers).
- Pictures: JPEG, PNG with transparency, WebP, SVG and HEIC, featured pictures, and one picture that is missing on purpose. A very large picture is made at test time and never committed.
- Addresses: links between posts, and a slug with spaces, accents and capitals (`Été en Fête 2026`).

## The files

- `posts/` holds the posts as Markdown with frontmatter, and their pictures in `posts/pictures/`. It is also the Markdown seed: the import corpus imports it through the Markdown route (`tests/import-corpus/manifest.json`).
- `pages/` holds the pages. A page's `parent` names its parent page's slug, and `order` its place among its siblings.
- `posts/pictures/make.mjs` draws the pictures. Run `node tests/import-corpus/reference/posts/pictures/make.mjs` from the repository to draw them again; the HEIC copy needs macOS.

## Making a platform's seed from it

1. Make a new site on a test account, never a real one, named Hillside Notes.
2. Add the authors, categories and tags, then each page and post from `manifest.json`, with its title, slug, date, status, authors, terms and pictures. Copy each body as closely as the platform's editor allows, using its own blocks: its gallery block for the gallery, and its embed blocks for the videos and the map.
3. Where the platform can't do something (a private post, nested categories, HEIC, footnotes), leave it out and write that down.
4. Export the site the way its users would, and commit the export as `tests/import-corpus/<platform>/`, under 1 MB a file.
5. Beside it, write the seed's manifest entry: how and when it was made, on which platform version, what was left out in step 3, and what the import should bring.
