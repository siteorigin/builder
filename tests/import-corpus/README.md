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

## Fuzzing

`tests/unit/import-fuzz-slow.test.ts` imports every seed of the corpus again, changed by the seeded mutator in `tests/unit/helpers/import-mutator.ts`: cut short, bytes flipped or spliced in, re-encoded as Latin-1 or UTF-16, a stray BOM, nesting broken, a post or row repeated with its ID, a field oversized, elements nested thousands deep. Each whole file gets six mutants and each case of a suite one. It also builds a website's ZIP file, a WordPress export in a ZIP file, a Duplicator backup and DupArchive, an All-in-One WP Migration backup and a database dump, and imports a dozen mutants of each through `identifyImport` and the reader it picks (`tests/unit/helpers/import-harness-files.ts`), the ZIP files rebuilt with a damaged central directory, hostile or colliding names, links, high-ratio members or sizes that lie.

A mutant passes checks 1 to 3, and check 6 for a file given to Import whole: a refusal is fine when it says why. The run's seed is fixed (`IMPORT_FUZZ_SEED`, 5558), and each mutant's comes from it and the mutant's ID, so every run makes the same mutants. A failure names the mutant, its seed and mutation, keeps its input under `.tmp/import-fuzz/<seed>/<run>/`, and prints the command that runs it alone (`IMPORT_FUZZ_ONLY=<id>`). A reader that never returns stops the run without a failure to report: `reading.txt` in that folder names the mutant it was reading and the same command.

The pure readers have property tests in the unit suite, run by fast-check at a fixed seed and a low count of runs (`tests/unit/import-properties-*.test.ts`): WordPress's XML, database dumps, frontmatter, a page's bytes, `srcset`, CSV and JSON records, a CSV source's sheet, a Webflow paste, Portable Text and Notion's blocks. `IMPORT_PROPERTY_RUNS=5000` runs many more cases of each, and `IMPORT_PROPERTY_SEED` replays another seed.

## Scale

`tests/unit/import-scale-slow.test.ts` grows the WordPress seed to the import's limits at test time, with the generator in `tests/unit/helpers/import-scale.ts`, and imports what it makes through the harness. The export, dump and backup get 1,101 posts and 212 pages, past the 1,000 and 200 one import brings (#3652), so each is imported a second time for the rest. The backup also holds 1,200 small pictures, a JPEG 8,000 pixels wide under the 25 MB limit and one over it, both after a member of more than 2 GiB written sparse. Nothing is committed: each run writes to `.tmp/import-scale/` and removes it. `npx tsx --tsconfig tsconfig.base.json tests/unit/helpers/import-scale.ts` makes them by hand, into `.tmp/import-scale/by-hand/`.

## Reference content

Where no published suite covers a platform, its seed is made by hand from the reference content in `reference/`: the same posts, pages and pictures on every platform, so their imports can be compared. `reference/README.md` says what it covers and how a platform's seed is made from it. Its posts are also the Markdown seed, imported as `reference/posts` in `manifest.json`.

Each platform's seed is in a folder of its own, with a README on how it was made and what the platform couldn't hold:

- `squarespace/`: Squarespace's WordPress export.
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
