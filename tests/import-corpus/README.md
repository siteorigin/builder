# Import corpus

The files every import route is tested against, and what importing each should bring (#5558). `manifest.json` lists them, and `tests/unit/import-corpus-slow.test.ts` imports each one through the harness in `tests/unit/helpers/import-harness.ts`, which checks what every import must do:

1. The reader ends with a result, or refuses the file with one of its own errors.
2. Reading and planning finish within a time limit.
3. The import adds no diagnostic that blocks saving.
4. Importing the same file again with **Skip them** changes nothing, and **Update them** makes no duplicates.
5. Undo returns the project exactly as it was, and Redo brings the import back.
6. The reader writes nothing beside the file it reads.

Then the test compares what came in (counts, and the review's lines on what it left out) with the file's `expect`.

## Suites and their licenses

This repository is Apache-2.0. A published suite whose license allows it is copied in with its license file (`"use": "copy"`). A suite with no license, or under the GPL, is never committed (`"use": "download"`): the test downloads each of its files from GitHub at the pinned commit, checks it against its `sha256`, and keeps it in `.tmp/import-corpus/`, so only the first run needs the network.

| Suite | License | Use |
|---|---|---|
| [WordPress/theme-test-data](https://github.com/WordPress/theme-test-data) | None | Download |

## Adding a file

1. Add it to `files`, with its `suite` and `sha256` if it is downloaded, its `reader`, and an empty `expect`.
2. Run `npx vitest run --project slow tests/unit/import-corpus-slow.test.ts`, check that what it reports matches the file, and put that in `expect`.
3. A file that shows a bug gets its own issue. Where the harness can step around the bug, record it under `known` with the issue's number, so the test notices when it's fixed.
