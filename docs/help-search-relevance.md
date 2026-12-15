# Measuring Help search

`npm run help:relevance` asks Help search a fixed set of questions and reports how often the right section is in the first ten results (#5786). It exists to show whether a change to the ranking finds more than it loses. It is how combining keyword search with [Shimmer](help-search-shimmer.md) was judged (#5808, [below](#the-hybrid-ranking)). It runs offline on this checkout, with no service or user data. The hybrid ranking compiles the articles with the Shimmer model in the repository, as a build does.

```sh
npm run help:relevance                       # the keyword ranking's report, and what changed from its recorded baseline
npm run help:relevance -- --ranking hybrid   # the ranking the app uses, against the same baseline
npm run help:relevance -- --tuning           # only the tuning questions, while adjusting a ranking
npm run help:relevance -- --check            # also fail unless the baseline is reproduced exactly
npm run help:relevance -- --record           # write the keyword ranking's results as the new baseline
```

It exits with 1 when a question that must pass fails, whatever the totals are.

## What is measured

Everything is in `tests/unit/fixtures/help-relevance/`:

- `questions.yaml`: the questions, and the sections that answer each. Its opening comment explains every field.
- `en/`: sample articles that compete with the real ones. Their IDs start with `sample.`. They are not a description of Studio and never ship: the app's Help is built from `documentation/` alone.
- `keyword-baseline.json`: the recorded keyword results, with hashes of the articles and questions they came from.

The questions are asked of the English articles in `documentation/en/` and the sample ones together, 64 sections when the baseline was recorded. With only the ten published sections, returning all of them would look perfect.

A section counts only by its whole reference, so the right article at the wrong heading is a miss. The report gives counts with percentages:

- **Correct section in the first ten**: any section that answers the question, or any part of it, with the place of the first one.
- **Everything needed**: every part of a question with several. Each missed part is named.
- **Unsupported** questions, which Help has no answer to, and **empty** ones, which have no words, are counted apart. Finding something for an unsupported question is reported, since a keyword can match by chance. Finding anything for an empty one fails.

The headline is the `held-out` questions alone. Adjust a ranking with `--tuning`, which shows nothing of the others: once a held-out question has shaped a ranking, it no longer measures it, so move it to `tuning` and write another. `exact` questions are control names and file types typed as they are, which any ranking has to keep.

## Results

Recorded on 2026-12-14, for held-out questions. Keyword is the recorded baseline, and hybrid is what the app uses:

| Measure                                        |          Keyword |            Hybrid |
| ---------------------------------------------- | ---------------: | ----------------: |
| Correct section in the first ten               | 10 of 32 (31.3%) |  24 of 32 (75.0%) |
| Everything needed in the first ten             | 10 of 32 (31.3%) |  23 of 32 (71.9%) |
| First correct section in first place           |  7 of 32 (21.9%) |  14 of 32 (43.8%) |
| First correct section in second or third place |   3 of 32 (9.4%) |   7 of 32 (21.9%) |
| First correct section lower down               |   0 of 32 (0.0%) |    3 of 32 (9.4%) |
| WordPress                                      |  7 of 15 (46.7%) | 15 of 15 (100.0%) |
| History                                        |   1 of 7 (14.3%) |    4 of 7 (57.1%) |
| Sample articles                                |  2 of 10 (20.0%) |   5 of 10 (50.0%) |
| Unsupported questions that found something     |   1 of 6 (16.7%) |    1 of 6 (16.7%) |
| Empty questions that found something           |    0 of 3 (0.0%) |     0 of 3 (0.0%) |

Exact names and file types are found for 10 of 10 by both, in the same places.

Most keyword misses are whole sentences: unless a question is exactly a heading, alias or control name, keyword search needs two thirds of its distinct words (joining words like `how` aside) in one section, and people use other words than the article does. The sample is small, so one question is worth about three points. Finding a correct section for 98% is a longer-term goal that needs a larger manual and more questions, not a target for this set.

## The hybrid ranking

`src/shared/help-docs/hybrid.ts` combines the keyword ranking with Shimmer's by section reference (#5808). Both assistants, the Help window and `npm run help:check -- --search` get this one order.

- **Exact names first.** A section whose whole label the query is, or that has a file type the query names (`.sql.gz`), comes above the rest, in keyword order, however long the question is.
- **The rest by reciprocal rank fusion**: a section counts 1 / (60 + its place) for each ranking that has it in its first ten. Equal sections keep their keyword order.
- **Evidence.** A section's vector holds its own tokens and related ones, and Shimmer scores every section with any token of the query. One found by meaning counts only when it has at least a third of the query's weight, and a fifth by how much the section is about it. It also has to rest on two words: the second has to count for at least two fifths of what the first does, so "backup quarterback" finds nothing by "backup" alone. All three are shares of the query's own weights, so they don't move as articles are added.
- **Languages.** The model reads English. A query with a letter outside the Latin script, or of only one distinct word (joining words aside), is searched by keyword alone, in any locale, and translated titles and aliases are found that way. Other languages of the Latin script aren't told apart: they are held to the same evidence, which they can have only in words, or parts of words, that they share with English. "importer un blog WordPress" finds the import sections, and "cambiar los colores de mi sitio" finds nothing.

The three limits were chosen on the tuning questions alone. Hybrid finds 16 of those 23 against keyword's 6, and something for 1 of the 11 unsupported ones against none.

The held-out questions have been asked of two versions. The first had no two-word rule, and found 27 of 32, with something for 2 of the 6 unsupported ones. Review showed that it let one word fill the list, so the rule was added, its limit was chosen on the tuning questions, and the held-out ones were asked again: the 24 above. The rule stopped "merge two projects into one", which Help doesn't cover, from finding three WordPress sections. It lost "change the layout only on mobile", "undo what the AI just did" and "if I press New do my edits still touch the same site". The last is about a published section, New chat, whose evidence is just under the limit (0.39 against 0.4), so that question now finds Branch and not New chat. Neither the rule nor its limit was changed back for those, since that would be tuning on the held-out questions. Whether the rule is worth what it misses is a question for new ones.

**What improved** on held-out questions, among 14 found that were not and 2 that moved up: "bring across my old blog" (second place), "will the photos from my old site come over too" (second), "keep writing in WordPress and have new posts show up in Studio" (first) and "how can I save a version before a big change" (first).

**What got worse.** No question with an answer lost one or moved down. "import my Wix site", which Help doesn't cover, still finds five WordPress sections, as it does by keyword. Eight held-out questions are still missed, such as "undo what the AI just did" and "alt text for blind visitors", and "publish my site and connect my domain" finds only its second half.

**What it costs**, measured on 2026-12-14:

- **Package**: nothing more in data. The semantic files, 705,924 bytes, have been in every package since #5804, and search now reads them (`npm run help:check` prints their sizes).
- **Code**: the search thread's task, `src/main/thread-tasks/help-search.ts` bundled and minified with esbuild, goes from 12,386 to 35,532 bytes. About half of that growth is the tokenizer and its character classes.
- **Time**: the first query that can use meaning took 160 to 390 ms, loading included, in Node on an M1 Max busy with other work. That is once for each search thread. Later searches took under 1 ms.
- **Memory**: about 2 MB in the search thread, until it ends.

The last two come from timing `loadHelpEngine` on a build's files, with the heap and array buffers read after a forced collection. `npm run perf:help` measures both in Electron, with the whole search thread's memory and what is left once it ends ([results](../scripts/perf/README.md#help-search)).

When the semantic files are missing, damaged or from other Help, or a search with them fails, the thread answers from the keyword ranking until it ends, without trying them again.

## Extending it

- **A question**: add it to `questions.yaml`, worded before looking at what search returns. No code changes. The report names any that repeat an article's own words.
- **A competing article**: add a Markdown file under `en/`, in the format of [documentation/README.md](../documentation/README.md), with an ID starting `sample.`.
- **A ranking**: add it to `RANKINGS` in `scripts/help-search/relevance.ts`, a function from the articles, parsed and compiled, to one that returns references, best first. `npm run help:relevance -- --ranking <name>` then measures it on the same inputs and lists every question that got better or worse than the keyword baseline.

Editing a question, a sample article or a published article changes the inputs, so the report says the baseline no longer applies rather than comparing unlike runs. Record it again in the same change when the ranking is being worked on. An article edit alone doesn't have to. A change to keyword ranking should record it too: the unit tests (`tests/unit/help-relevance.test.ts`) check the scoring and the questions that must pass, never the exact baseline, which only `--check` does.
