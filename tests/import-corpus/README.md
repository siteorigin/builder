# Import corpus

The files every import route is tested against, and what importing each should bring (#5558). `manifest.json` lists them, and `tests/unit/import-corpus-slow.test.ts` imports each one through the harness in `tests/unit/helpers/import-harness.ts`, which checks what every import must do:

1. The reader ends with a result, or refuses the file with one of its own errors.
2. Reading and planning finish within a time limit.
3. The import adds no diagnostic that blocks saving.
4. Importing the same file again with **Skip them** changes nothing, and **Update them** makes no duplicates.
5. Undo returns the project exactly as it was, and Redo brings the import back.
6. The reader writes nothing beside the file it reads.

Then the test compares what came in (counts, and the review's lines on what it left out) with the file's `expect`.

A suite of many small cases (`cases` in the manifest) is checked lighter: each case is read, planned and applied in memory, with checks 1 to 3, and the test compares how many there are and how many were refused with `expect`. A refusal is fine when it says why; a crash never is. The cases come as html5lib's `.dat` blocks, read as a web page, or as a folder of files, each read by its `reader`:

- **csv** and **json**: as a file of records, through the same read as Import, into a collection made for it with a text field for each column. Importing the file again with **Skip them** adds each record again, since only a slug column names an entry already there (`src/pipeline/record-import.ts`).
- **feed**: as a feed source's sync, served from a local server so it goes through the sync's own fetch and decoding, with each picture standing in as a library image. A second sync of the same feed plans nothing.

A whole file can also be one of Webflow's, read the way it reaches a project rather than as a file of posts (#5609):

- **webflow-csv**: a Webflow CMS collection's CSV export, imported as Import would import it, into a new collection with a field for each of the collection's own columns that can take what it holds (formatted text for HTML, a picture for a picture's address, a yes or no for true and false, text otherwise), mapped as Import's review suggests, so Webflow's draft and archived flags, rich text and pictures go the way they go in the app. Its pictures point at Webflow's CDN, so each stands in as a library image of its own and is counted, never downloaded. Importing it again with **Skip them** adds back only the records with no slug. Its `expect` counts the entries, published and drafts, the entries with formatted text, and the pictures.
- **webflow-paste**: a section copied in Webflow's Designer, as the system clipboard holds it: its JSON as plain text (a `.json` file), or the web custom data entry Chromium keeps it in (any other file). It is read by the clipboard reader ⌘V uses and the paste's own, then inserted on the home page, its pictures standing in as library images, with checks 1 to 3. Its `expect` counts the nodes it adds, its pictures, and what it says it left out. The corpus holds one section saved both ways, which import the same.

Their mutants in the fuzzer go to the same readers: a Webflow export's to Import's records, into a collection with the fields made for the export itself, so a damaged cell meets its field's own check rather than turning its column into text, and a paste's to the clipboard.

The records, feed and Webflow CSV checks are in `tests/unit/helpers/import-harness-sources.ts`, and the paste's in `tests/unit/helpers/import-harness-paste.ts`. The test also checks that every csv-spectrum file reads as the suite's own JSON says it does.

## Pages read by their address

A page published on the web is read the way **Import a page by its address** reads it (#5608): a `web-address` entry names the page's original `address` and, as its `path`, a folder of the files saved from its site, its HTML, stylesheets and pictures, each under the address it came from: `<host>/<path>`, over HTTPS. A file named `index.html` answers its folder's address too (`harbour-bakery.example.com/about/index.html` is `https://harbour-bakery.example.com/about/`), and a file's name is its address's last part as `encodeURIComponent` writes it, so a query is kept in it (`lake.jpg%3Fscale-down-to%3D512`). Each file is sent with the type its extension names. The harness (`tests/unit/helpers/import-harness-address.ts`) serves the folder from a local server through the app's own safeFetch, every name resolving as a public one, and reads the page through the app's fetch, which takes the stylesheets it links to, then downloads its pictures as the review does, wherever they are hosted. An address with no saved file answers 404, as a missing file does on the web: a page that isn't saved is refused as Import refuses it, and a picture that isn't saved is counted in `missingPictures`. No read reaches a real address.

An address that layout can't hold is named in the folder's `addresses.json`, by the whole address: a page with no extension (`https://site.framer.app/about`, answered by `site.framer.app/about.html`) beside the files under `about/`, an `http://` original, a query with a slash in it, or a picture whose server sends a type its name doesn't say. Each is answered by a file in the folder, `{ "file": "<path in the folder>", "type": "<its type, when its extension doesn't say>" }`, or redirects, `{ "redirect": "<address>", "status": 301 }`; a file it names (a file, never a link) answers only the addresses that name it, and a redirect is sent as written, with a status safeFetch follows. The fuzzer follows a seed's redirects to the page it replaces.

Hosts need only pass the app's address policy, since the harness resolves every name itself: `example.com` and its subdomains, or the site's own, never `.example`, `.test` or `.local`, which the app refuses as names of this computer or a private network, as it should. Two pages of one site are two entries naming the same folder. `saved-pages/harbour-bakery/` is a hand-made two-page site with a stylesheet that hides its phone layout on a large screen and pictures on a second host, one of them not saved. `website/site/` is the reference content's website as a plain host serves it (`website/README.md`). Importing a page by its address again finds the page it brought (#5617), so each entry runs every check.

Its fuzzer mutants are the page's HTML, changed in a copy of the folder and read by the same address.

## A website's folder or ZIP file

A plain website given to Import whole, its folder or a ZIP file of it, is read with the `file` reader, as a dump or a backup is: told apart as Import tells it, a ZIP file extracted first and known by its own path, as Import knows one, with what its extraction left out said first. `website/` holds the reference content's website, built by Eleventy (`website/README.md`), as a folder and as a ZIP file. In the fuzzer, a folder's mutants are one of its pages changed in a copy of the folder, and the site's files are also a ZIP seed (below).

## Connected sources

A connected source (a feed, Ghost, WordPress, Notion, a CMS) is tested from its recorded replies (`replays` in the manifest, #5606). Each set is a folder, `<adapter>/<set>/`, that a local replay serves (`tests/unit/helpers/import-replay.ts`), and the app's own sync reads it through the adapter, its paging and its checks, its pictures included, so no test calls a live service. The harness (`tests/unit/helpers/import-harness-replay.ts`) syncs it into a new project and checks:

1. The sync ends with records, or fails saying why: never the bare "could not be read", never a crash.
2. It finishes within a time limit, and what it writes adds no diagnostic that blocks saving and lands in one batch.
3. Syncing the same replies again, asked again with the hashes the project saved, plans nothing and fetches no picture again.
4. Syncing `changed.json`, where one record changed, changes that record's entry, what the website shows of it included, and no other, in one operation.
5. With each fault the replay adds to the last request a sync of `changed.json` makes (a 429 with `Retry-After`, a 500, a reply that never comes, a body cut off part way), the sync asks again and recovers as in check 4, or fails saying why. The fault goes to the last page of records, never to a picture: put the changed record on an earlier page, so a fault there would show a half-written sync.
6. Each variant does what its `expect` says.

A sync that fails leaves the project exactly as it was. A capture holds every request its sync makes, pictures included: a sync fetches a record's pictures only when the record is new or changed, so `changed.json` holds the changed record's pictures and no other. Each sync must finish well within the harness's time limit, and a set's unit cases within the unit suite's 30 seconds a test, so keep a paced source's capture (Notion waits 340 ms between requests) to a few requests. `tests/unit/import-corpus-replay.test.ts` runs checks 1 to 4 and the cut-off body for every set, and the slow suite runs every fault and variant.

A set holds a capture file for each sync, `baseline.json` and `changed.json` always, and the bodies they answer with, each a file beside them. A capture lists the requests the sync made, in order, with what each was answered:

```json
{
  "exchanges": [
    {
      "request": {
        "method": "GET",
        "path": "/ghost/api/content/posts/",
        "query": { "page": "1", "limit": "100", "key": "${secret:ghost-key}" },
        "headers": { "accept-version": "v5.0" }
      },
      "response": { "status": 200, "headers": { "content-type": "application/json" }, "body": "bodies/posts-1.json" }
    }
  ]
}
```

A request is matched by its method, its path as sent, its query (in any order; a repeated parameter as a list, in the order sent) and, for a POST, its JSON body (keys in any order). It may also name its `origin` (`https://www.example.com`), for a source read from more than one host, and the `headers` that decide its reply (`accept-version`, `notion-version`), which a request must then send as given. The same request asked more than once is answered by its exchanges in the order they are listed, then by the last again. A secret is never in a capture: wherever a request or a reply holds one (Ghost's `key`, Notion's `authorization`, a link that echoes it), the capture writes `${secret:<name>}`, by the name the source's settings give it. The test signs in with a stand-in made from each name, and the replay fills each placeholder in with it: a request is matched as sent against the capture filled in, and answered with it in the placeholder's place. A response keeps the headers a reader reads (`content-type`, `x-wp-totalpages`, `location`), never its framing or compression (`content-length`, `transfer-encoding`, `content-encoding`), which the replay leaves out if a capture has them, and its body as the bytes a reader is given, a picture's included. A request no exchange matches fails the case, as a missing reply, never as a refusal.

The manifest entry names the set's `path`, `adapter`, the source's `config` (each secret as `{ "$secret": "<name>" }`, its address as the service's own), and optionally its `mapping`, its `removal`, and the custom `fields` of the collection it syncs into, for a mapping that fills them. `expect` gives how many entries the baseline makes and the external ID of the record `changed.json` changes. `variants` gives, for each of `repeat` (a page sent again, or a cursor that loops back), `empty` (an empty page), `field-type` (a field whose type changed since the last sync) and `deleted` (a record deleted at the source), the capture that shows it in the source's own shape and what syncing it after the baseline does: `{ "refused": "<words its reason holds>", "code": "<its code>" }`, or the external IDs it changes by how (`created`, `updated`, `unpublished`, `removed`, and `kept` for one it keeps although the source no longer has it; `{}` changes nothing). A source that has no such shape says why instead: `{ "skip": "<why>" }`. Adding a source's replies is a manifest entry and its folder, never a new checker.

### Recording a source's replies

A set is recorded from the platform itself, once, by hand (#5607): from a test account, or a local install (Ghost runs locally with no account). `scripts/import-corpus/record.ts` syncs the source the way the app does, once for each capture, and keeps every request the sync made and what it was answered, its pictures included:

```sh
GHOST_KEY=… npx tsx --tsconfig tsconfig.node.json scripts/import-corpus/record.ts \
  --adapter ghost --set blog \
  --config '{"url":"http://127.0.0.1:2368","credentials":{"token":{"$secret":"ghost-key"}}}' \
  --secret ghost-key=GHOST_KEY \
  --replace http://127.0.0.1:2368=https://blog.example.com \
  --captures baseline,changed
```

The baseline syncs a new project; before each capture after it, the script waits for the source to be changed to show it (one record changed for `changed`, a record deleted for `deleted`), then syncs the project the baseline made. It writes the set only once it is safe to commit and still syncs as the live source did:

- Each secret, wherever a request or a reply holds it and however it is written, is its placeholder. A request keeps the headers that name the API's version it was read at (`accept-version`, `notion-version`) and a credential's as its placeholder; a reply keeps only the headers a reader reads.
- The recording account's own values are numbered stand-ins of the same shape: every email address but those at `example.com`, `example.org` and `example.net` (which the planted content uses), Notion's users, a workspace's name, and anything named with `--personal`. `--replace` writes other text over (the source's address as the service's stand-in, as the manifest's settings name it).
- A picture's address signed for a while is written as one that is not, in the reply and in the request that fetched it, and the picture's bytes are saved, so the replay answers it in every later run: S3's without its signature, and Notion's uploads (whose replies say when they expire) and Airtable's attachments (signed in their path, the same stand-in for an attachment however often Airtable signs it anew) on `signed-files.example.com`.
- The set is refused if it still holds a secret, an address that expires, an email address or a user that is no stand-in, or an address, request or redirect that carries a parameter or header named for a credential (`token`, `secret`, `session`, `x-vercel-protection-bypass`) as anything but a placeholder, read in every file, a PNG's metadata included, with its escapes and character references read as often as they are written (`replySetProblems` in `scripts/import-corpus/scrub.ts`, which also checks every committed set); or if replaying it does not sync as the live source did: each exchange asked once, with the same outcome. Pass such a value with `--secret` (four characters at least) so it is written as a placeholder.
- It guards against what a test account's replies give away by accident: through what the adapters read, in the usual encodings and metadata, and the addresses a platform says expire. A value hidden on purpose, or a person the content names who is not the account's, is beyond what it can find: record test accounts with made-up content, and read the set before committing it.

It prints a draft of the set's manifest entry. Check each variant's outcome before adding it. No test suite runs the script: `tests/unit/import-recorder.test.ts` records a stand-in for Ghost on this computer through the same code.

## Fuzzing

`tests/unit/import-fuzz-slow.test.ts` imports every seed of the corpus again, changed by the seeded mutator in `tests/unit/helpers/import-mutator.ts`: cut short, bytes flipped or spliced in, re-encoded as Latin-1 or UTF-16, a stray BOM, nesting broken, a post or row repeated with its ID, a field oversized, elements nested thousands deep. Each whole file gets six mutants and each case of a suite one. It also builds a website's ZIP file (a small bakery's, and the reference website's from `website/`), a WordPress export in a ZIP file, a Duplicator backup and DupArchive, an All-in-One WP Migration backup and a database dump, and imports a dozen mutants of each through `identifyImport` and the reader it picks (`tests/unit/helpers/import-harness-files.ts`), the ZIP files rebuilt with a damaged central directory, hostile or colliding names, links, high-ratio members or sizes that lie.

A mutant passes checks 1 to 3, and check 6 for a file given to Import whole: a refusal is fine when it says why. The run's seed is fixed (`IMPORT_FUZZ_SEED`, 5558), and each mutant's comes from it and the mutant's ID, so every run makes the same mutants. A failure names the mutant, its seed and mutation, keeps its input under `.tmp/import-fuzz/<seed>/<run>/`, and prints the command that runs it alone (`IMPORT_FUZZ_ONLY=<id>`). A reader that never returns stops the run without a failure to report: `reading.txt` in that folder names the mutant it was reading and the same command.

The pure readers have property tests in the unit suite, run by fast-check at a fixed seed and a low count of runs (`tests/unit/import-properties-*.test.ts`): WordPress's XML, database dumps, frontmatter, a page's bytes, `srcset`, CSV and JSON records, a CSV source's sheet, a Webflow paste, Portable Text and Notion's blocks. `IMPORT_PROPERTY_RUNS=5000` runs many more cases of each, and `IMPORT_PROPERTY_SEED` replays another seed.

## Reference content

Where no published suite covers a platform, its seed is made by hand from the reference content in `reference/`: the same posts, pages and pictures on every platform, so their imports can be compared. `reference/README.md` says what it covers and how a platform's seed is made from it. Its posts are also the Markdown seed, imported as `reference/posts` in `manifest.json`.

Each platform's seed is in a folder of its own, with a README on how it was made and what the platform couldn't hold:

- `squarespace/`: Squarespace's WordPress export.
- `website/`: a plain static site built by Eleventy, as a folder, as a ZIP file, and as the files its host serves for four of its pages.
- `wordpress/`: WordPress's export, a database dump and an All-in-One WP Migration backup of one site, with planted secrets that `import-corpus-scrub.test.ts` keeps from being committed anywhere else and the corpus test keeps from reaching an imported project. A file given to Import as a whole, a dump or a backup, is read with the `file` reader, which tells it apart as Import does.

## Suites and their licenses

This repository is Apache-2.0. A published suite whose license allows it is copied in with its license file (`"use": "copy"`). A suite with no license, or under the GPL, is never committed (`"use": "download"`): the test downloads each of its files from GitHub at the pinned commit, checks it against its `sha256`, and keeps it in `.tmp/import-corpus/`, so only the first run needs the network.

| Suite | License | Use |
|---|---|---|
| [WordPress/theme-test-data](https://github.com/WordPress/theme-test-data) | None | Download |
| [wpaccessibility/a11y-theme-unit-test](https://github.com/wpaccessibility/a11y-theme-unit-test) | None | Download |
| [poststatus/wptest](https://github.com/poststatus/wptest) | GPL-3.0 | Download |
| [jekyll/jekyll](https://github.com/jekyll/jekyll) (`docs/_posts`) | MIT | Copy |
| [11ty/eleventy-base-blog](https://github.com/11ty/eleventy-base-blog) (`content`) | MIT | Copy |
| [withastro/astro](https://github.com/withastro/astro) (`examples/blog/src/content`) | MIT | Copy |
| [gohugoio/hugoBasicExample](https://github.com/gohugoio/hugoBasicExample) (`content`, at the last commit before the repository was emptied) | MIT | Copy |
| [html5lib/html5lib-tests](https://github.com/html5lib/html5lib-tests) (`tree-construction`, at the last commit before those tests moved to WPT) | MIT | Copy |
| [max-mapper/csv-spectrum](https://github.com/max-mapper/csv-spectrum) (`csvs`, `json`) | BSD-2-Clause, as its `package.json` says (it has no license file, so `NOTICE` records it) | Copy |
| [nst/JSONTestSuite](https://github.com/nst/JSONTestSuite) (`test_parsing`) | MIT | Copy |
| [kurtmckee/feedparser](https://github.com/kurtmckee/feedparser) (`tests/wellformed`, `tests/illformed`) | BSD-2-Clause | Copy |

A copied suite keeps only the folders the corpus reads and its license, at the paths it has in its own repository, under `tests/import-corpus/<suite>/`. Prettier and oxlint leave the folder alone, so its files stay exactly as published.

## Adding a file

1. Add it to `files`, with its `suite` and `sha256` if it is downloaded, its `reader`, and an empty `expect`.
2. Run `npx vitest run --project slow tests/unit/import-corpus-slow.test.ts`, check that what it reports matches the file, and put that in `expect`.
3. A file that shows a bug gets its own issue. Record it under `known` with the issue's number, so whoever fixes it knows which expectation changes. For a suite of cases, `known.refusals` names the bug behind some of its refusals.
