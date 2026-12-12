# Import corpus

The files every import route is tested against, and what importing each should bring (#5558). `manifest.json` lists them, and `tests/unit/import-corpus-slow.test.ts` imports each one through the harness in `tests/unit/helpers/import-harness.ts`, which checks what every import must do:

1. The reader ends with a result, or refuses the file with one of its own errors.
2. Reading and planning finish within a time limit.
3. The import adds no diagnostic that blocks saving.
4. Importing the same file again with **Skip them** changes nothing, and **Update them** makes no duplicates.
5. Undo returns the project exactly as it was, and Redo brings the import back.
6. The reader writes nothing beside the file it reads.

Then the test compares what came in (counts, and the review's lines on what it left out) with the file's `expect`.

A suite of many small cases (`cases` in the manifest, such as html5lib's HTML fragments) is checked lighter: each case is read, planned and applied in memory, with checks 1 to 3, and the test compares how many there are and how many the reader refused with `expect`. A refusal is fine when the reader says why; a crash never is.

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

A copied suite keeps only the folder the corpus reads and its `LICENSE`, at the paths it has in its own repository, under `tests/import-corpus/<suite>/`. Prettier and oxlint leave the folder alone, so its files stay exactly as published.

## Adding a file

1. Add it to `files`, with its `suite` and `sha256` if it is downloaded, its `reader`, and an empty `expect`.
2. Run `npx vitest run --project slow tests/unit/import-corpus-slow.test.ts`, check that what it reports matches the file, and put that in `expect`.
3. A file that shows a bug gets its own issue. Record it under `known` with the issue's number, so whoever fixes it knows which expectation changes.
