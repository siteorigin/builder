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

The records and feed checks are in `tests/unit/helpers/import-harness-sources.ts`. The test also checks that every csv-spectrum file reads as the suite's own JSON says it does.

## The fuzzer

`tests/unit/import-fuzz-slow.test.ts` reads broken copies of corpus files through each reader, with the lighter checks: a broken file may be refused with a reason, and must never crash a reader or bring in anything that blocks saving. The mutator, `tests/unit/helpers/mutate.ts`, cuts files short, flips and inserts bytes, re-encodes them (Latin-1, UTF-16, a stray byte order mark) and changes line endings. It also breaks what each format's reader leans on: XML and HTML nesting, entities and oversized text; JSON nesting, repeated keys and odd values; CSV quoting and size limits; and Markdown front matter, YAML aliases among them.

Every run uses a fixed seed, so it makes the same cases each time, 40 a seed by default. A failure names the seed, the case, its mutations and the file it wrote, which stays in `.tmp/import-fuzz/` to read. To run more cases, or other ones:

```bash
IMPORT_FUZZ_RUNS=500 IMPORT_FUZZ_SEED=7 npx vitest run --project slow tests/unit/import-fuzz-slow.test.ts
```

`fuzz-seeds/` holds the seeds no published suite has: a saved web page and a feed, written for the fuzzer.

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
