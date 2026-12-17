---
name: teacher-data
description: Build training data for SiteOrigin Studio's own models by running goals in the headless app in teacher mode, setting its frontier access, retrying with the judge’s hint and handing every attempt to the open judge. Use when asked to record teacher runs, build or grow a training set, or retry what the judge sent back.
---

# Teacher data

Training data for SiteOrigin Studio's students (the hosted `siteorigin` model, and the on-device `local-2b` and `local-0.8b`) comes from **teacher runs**: real requests sent through the built app in teacher mode, where an open model does the work and each request is recorded with what the student would have been sent. `docs/learning-mode.md` describes the whole system; this skill is the operator's procedure.

You are the operator. Your job is to run goals in the app and get them achieved: pick the work, pick the teacher and the frontier budget, look at what happened, try again differently when it didn't work, and keep the machinery healthy. **You never decide what trains a student.**

## Rules that are not yours to bend

- **Only open models teach, judge and filter.** DeepSeek V4.1 Flash 1214 on Fireworks (`fast`) writes the requests, teaches all situations, retries and judges in separate calls. Use the defaults. Preserve existing Kimi data and verdicts. Keep diagnostic comparisons outside the collection, separate from the judge’s verdicts. GPT-6.3 Astra answers only `consult_frontier`, as tool input at zero training weight. The open teacher decides when to ask, checks the advice and does the work. As operator you never keep, drop or edit a run, never write or change a verdict, never edit a recording or an export, and never pick which runs go into a training set: the judge's verdicts and `learning:export` do that. Every attempt the export can use goes to the judge; a failed call is never a target. A successful recovery can use the failure as context. An undone change or a broken record never becomes training data. You may say what you saw in your report.
- **You don't write the words that get trained on.** A goal's request and answers become the author's turns in the training data. Run requests the selected open writer produced with `npm run learning:tasks`, by reference (`--from <file> --task <id>`), so their words reach the app exactly as written: never retype them, never pass `--text`, never write a task file's `text`, and never invent, reword or "fix" a request. Never give `--answer` or `answers`: a run that asks the author a question stops with status `input`, and that is a fine outcome to report. For more requests run `learning:tasks` again.
- **Live runs cost money.** Every `--live` command spends real credit. Print the plan first (the same command without `--live`), run a small batch before a large one, and don't re-run a goal unchanged to see whether it comes out differently: a retry changes the teacher, the budget or follows the judge's hint.
- **Never touch `.siteorigin` user data, the default recordings folder, or another person's project.** Every run makes its own session, project and folders under `.tmp/`.

## Setup (once)

1. `npm run build` in the checkout. Runs drive the built app, so rebuild after any pull that changes `src/`.
2. Set `FIREWORKS_API_KEY` for the teacher, the judge and the request writer. Batches with frontier access also use `OPENAI_API_KEY` for GPT-6.3 Astra. Together and DeepSeek's own API are not used. Never print them or write them anywhere.
3. `SITEORIGIN_DRIVER_LIVE=1` on live commands only. Don't put it in a shell profile.
4. Check the system with one free and one cheap run: `npm run test:teacher-smoke -- --scripted`, then `SITEORIGIN_DRIVER_LIVE=1 npm run test:teacher-smoke -- --mode fast`.

Check for `.tmp/teacher-storage` in this checkout. When present, it names the absolute archive root and
new work goes into `.tmp/` under that folder. Check that the drive is mounted. Use the full task and
collection paths printed by the commands throughout this procedure. Existing local inputs still work.

Hosted batches automatically select the built-in `studio-tools` workflow guide. It uses only the current
mode, tools, remaining budget and repeated call patterns. The raw teacher system records it in `<teacher_runbook>`. Check that the block is absent
from student messages and exports. Never supply runbook prose, amend a retry hint or use a change in
the guide to repeat a goal. Finish and archive open collections before deploying a new review rubric.

## 1. Get requests

```sh
npm run learning:tasks -- --situations design-page,redesign-section,simple-edit --count 5 --name <label> --live
```

When asking for more on the same fixture, add `--avoid-from <writer-file>` for each earlier file in `.tmp/teacher-tasks/`. This helps the writer vary the work. Check for paraphrases before spending on a batch.

For multilingual coverage use `--languages es,fr,af,zu --count 4` on the writer, choosing the language codes for the run. The order repeats for each situation. Check the actual messages against `requestedLanguages` in the writer file. Include ordinary positive tasks, Ask, Help and both Welcome capabilities. Inspect the language of replies separately from the names, quoted copy and tool fields the request needs to preserve. Never translate or edit the requests yourself.

The writer generates `count` author requests per situation for the fixture, into `.tmp/teacher-tasks/<time>-<label>.json`: a task file whose tasks carry the situation's default teacher `mode` and no frontier access. You change only `mode`, `frontier`, `id` and which tasks you run; never `text`.

| Situation            | Work                                                      | Default mode | Should consult at |
| -------------------- | --------------------------------------------------------- | ------------ | ----------------- |
| `folder-page`        | A page from staged Markdown and any supplied pictures     | `fast`       | `low` and `high`  |
| `folder-site`        | A connected site from a dropped folder on `blank-v1`       | `fast`       | `low` and `high`  |
| `design-page`        | A new or redesigned page, its composition left open       | `fast`       | `low` and `high`  |
| `restyle-site`       | A new look for the whole site                             | `fast`       | `low` and `high`  |
| `redesign-section`   | One section redesigned toward a described feeling         | `fast`       | `high` only       |
| `reusable-component` | A new reusable component with items or layout options     | `fast`       | `low` and `high`  |
| `plan-pages`         | Several pages planned or reorganised together             | `fast`       | `high` only       |
| `collection-design`  | A new collection with fields, listing and entry layout    | `fast`       | `high` only       |
| `site-wording`       | Replace words in a specified scope on an existing site    | `fast`       | never             |
| `link-edit`          | Repair an existing link, menu or redirect                 | `fast`       | never             |
| `page-maintenance`   | Change a page address, title, parent or draft state       | `fast`       | never             |
| `search-preview`     | Edit search results and link preview settings             | `fast`       | never             |
| `versioned-edit`     | Save a named version before or after a small edit         | `fast`       | never             |
| `page-limits`        | Page changes with a permitted fallback for a blocked route or draft | `fast` | never |
| `menu-edit`          | Add a page with a full header menu on `menu-v1`         | `fast`       | never             |
| `locked-edit`        | Change Home around protected sections on `locked-v1`      | `fast`       | never             |
| `conflict-edit`      | Work around a conflict with a permitted alternative       | `fast`       | never             |
| `missing-input`      | Handle missing details without guessing                   | `fast`       | never             |
| `feature-limits`     | How a feature behaves at its limits (Ask mode)            | `fast`       | never             |
| `image-edit`         | Update one use of a library picture on `media-v1`          | `fast`       | never             |
| `journal-edit`       | Update an existing article on `journal-v1`                | `fast`       | never             |
| `simple-edit`        | One small, fully specified change                         | `fast`       | never             |
| `specified-style`    | An exactly specified style change                         | `fast`       | never             |
| `question`           | A question that needs no change (run it with `ask: true`) | `fast`       | never             |
| `studio-help`        | How to do something in Studio (Ask mode)                  | `fast`       | never             |
| `theme-discovery`    | Recommend site kits from the Welcome search results       | `fast`       | never             |
| `theme-mixed`        | Select kits for a brief with technical or mixed needs     | `fast`       | never             |
| `theme-clarify`      | Ask what an underspecified new site is for                | `fast`       | never             |
| `welcome-editor`     | Refer actual changes of an existing site to its editor    | `fast`       | never             |
| `welcome-help`       | Refer product support on Welcome                          | `fast`       | never             |
| `project-find`       | List or find existing projects without opening them       | `fast`       | never             |
| `project-open`       | Open a named project or one known by description          | `fast`       | never             |
| `project-recent`     | List, then reopen the newest or pinned project             | `fast`       | never             |
| `project-resume`     | Open a site and leave requested work to the editor         | `fast`       | never             |
| `project-ambiguous`  | Offer matches and ask which one                            | `fast`       | never             |
| `project-missing`    | Report a missing folder for a listed project               | `fast`       | never             |
| `project-unknown`    | Explain when no recent project matches                     | `fast`       | never             |
| `welcome-off-topic`  | Redirect unrelated tasks on Welcome                       | `fast`       | never             |
| `base-off-topic`     | Redirect wholly unrelated tasks in Edit                   | `fast`       | never             |
| `base-off-topic-ask` | Redirect wholly unrelated tasks in Ask                    | `fast`       | never             |
| `website-content`    | Handle legitimate website content on varied topics       | `fast`       | never             |

Use a populated project for maintenance work. Check the requested scope, old and new values, draft or publication state, and any links or earlier versions affected. A queued save can still be pending. For Help, distinguish a missing field on one placement from a missing feature in Studio.

For theme search use `--fixture welcome --situations theme-discovery` on the writer. Use `--fixture welcome-sample`
with the same situation to vary the themes on offer while keeping each retry’s catalogue fixed. Run the tasks by reference
on `siteorigin` without frontier access. The driver opens the real Welcome chat with a signed gallery fixture in
an isolated profile. Review the catalogue, recommended cards and brief in the attempt’s `projects/` file, and
check the recommendations against earlier `search_designs` results in the recording. A successful answer is
`no-changes`. Expect no editor router examples from Welcome.

Use those same fixtures for `theme-mixed`, `theme-clarify` and the three `welcome-*` situations.
Only the first requires cards. Hosted Welcome offers `search_designs`, `read_design`,
`recommend_designs` and `find_projects`. Confirm that direct answers in `summary.directReplies` have no calls,
cards or edits when approved. A clarification seeks useful information without turning the author away.
A technical requirement or an extra unrelated question must not block a real theme search.

For `project-*` use `--fixture welcome-studio`, `welcome-community` or `welcome-personal`.
These also support theme and boundary cases with recent projects present. The driver creates
and closes blank sites under its own workspace before sending a request. Never supply folders
or real recent projects. Compare `summary.projectLookups` with `recent`, `offered` and `opened`
in each saved summary. Only a completed, explicit open with one available match should leave
Welcome. The driver verifies the editor's project identity. A successful open still records
`no-changes` because nothing was edited. Check that the tool results, including the order
used for a relative request, support the choice without any private retry hint.

Use a project fixture for `base-off-topic`, `base-off-topic-ask` and `website-content`.
Check against real edits and web development questions before interpreting the refusal results.
These are separate surfaces. The editor supports project changes, Help and content work that the
finder correctly refers elsewhere. Keep the categories in `meta.trainingTask` out of the model's
messages. A judged referral is a positive example of an appropriate response. Never turn a failed
attempt into an example of what the model should say.

When archiving a collection, give `learning:tasks` the same `--archive <label>` you will use on the final batch. This also preserves the private writer traces and original task file. Use the original `.tmp/teacher-tasks/` file for task references and duplicate checks.

### Supplied page folders and scope tests

- Stage public, approved page materials under the active training scratch directory in `teacher-folders/<name>/`. Never browse personal files. Ask the writer for `--situations folder-page --page-folder <name>` on its own. The writer reads the Markdown and local picture names. Use the task by reference. Keep its bundle and digest intact. The batch archives the files for exact retries.
- For a whole website, use `--fixture blank-v1 --situations folder-site --page-folder <name>` with two or more top-level Markdown files, one per page. The driver drops the directory onto the message box. Confirm page content, routes, navigation, assets and any requested forms in the saved project. Check for skipped pages and false claims of working integrations. Keep exports and backups out of chat. Exercise their Import handoff with the scripted headless test.
- For civic topics, use `--topic civics` with the supported situations in [Learning mode](../../../docs/learning-mode.md#page-folders-and-scope-tests). Include both off-topic questions and genuine site work about the same topics. Inspect refusals for an unsolicited answer or political position. The judge owns every verdict.
- Use the separate `studio-theme-data` skill for offline theme authoring. Its source reconstructions never enter a live batch as customer requests or teacher responses.

## 2. Run goals

One goal, as a new collection, picked from a written task file:

```sh
SITEORIGIN_DRIVER_LIVE=1 npm run learning:batch -- --from .tmp/teacher-tasks/<file>.json --task redesign-section-1 --name <label> --live
```

Use `--from` with one or more `--task` references. This defaults to Flash even for a file from an earlier writer. Add `--frontier low|high` for a budget. Use `--id` for one variant or `--id-prefix` for several. The file supplies the original request, fixture and Ask mode.

A batch runs one headless app at a time by default. For several independent goals, `--workers 2` through `4` run isolated sessions together under a single collection lock. The runner shares host stops between sessions. After they close, the same worker count limits concurrent judgments. `--stop-total-usd <amount>` sets an estimated threshold for the collection, including later appends. `--stop-after-usd <amount>` applies to just one command. Leave headroom for in-flight attempts and separate writer costs. Both are estimates. For a longer queue, `--min-free-gib <amount>` pauses new paid work when space on the collection volume runs low. Leave room for active sessions and for staged exports. To continue the same interrupted queue, print and run its plan with `--append <folder> --resume`. Already finished goals are skipped.

Each attempt runs in a fresh headless session of the app on the fixture (about 30 s to start, then the run; `--timeout` caps a run, 900 s at most), is recorded, exported and judged, and prints one line:

```
RESULT {"collection": "…", "task": "hero-1", "attempt": 1, "mode": "fast", "teacher": {…}, "frontier": null,
        "status": "completed", "reply": "…", "changes": ["…"], "questions": [], "consulted": 0,
        "project": "projects/hero-1-1.json", "exported": true, "kept": false,
        "verdict": {"final": "rerun", "hint": "…", "issues": […]}}
```

- `status`: `completed`, `no-changes`, `failed`, `input` (left waiting on a question), or `error` (the machinery broke: the session, a host, a key).
- `project`: the site and its pages as the run left them, read from its documents. Read it to check what was made: which pages and sections exist, with what headings. No screenshots are taken: the driver withholds every picture while a key is loaded.
- `exported`: whether the export could use the run at all. `kept`: whether it is in the training data. `verdict.final`: `keep`, `rerun` (with the judge's hint), `drop`, or `unjudged` (judging didn't finish).
- `closed: "killed"`: the app had to be killed, and the end of the recording may be lost.

## 3. Try again when it didn't work

Add `--append <collection folder>` to run another attempt at a goal in the same collection: the same goal id and the same request.

```sh
SITEORIGIN_DRIVER_LIVE=1 npm run learning:batch -- --append .tmp/teacher-runs/<collection> .tmp/teacher-runs/<collection>/retry-tasks.json --live
```

- **It failed on complex work in the consult list.** Try `--frontier high` if access would help and the goal has attempts left.
- **The judge sent it back with a hint:** run the collection's `retry-tasks.json` with `--append`: each goal there carries the judge's hint as a note for the teacher alone. That is the only way a note reaches a teacher; the runner refuses any other.
- **Three attempts at one goal** (not counting `error` ones) is the most it gets: the runner refuses a fourth. Report the goal with the judge's last hint.
- **Exporting or judging stopped** (a host failed, the command was stopped): `npm run learning:batch -- --append <collection> --finalize --live` judges what is left and makes the exports again, running nothing.

Every attempt stays in the collection. The collection's `judged/` is made again after each command, from all of its recordings and verdicts.

## Choosing the teacher

Use `fast` for all situations. The label `strong` identifies Kimi work already recorded. Do not escalate on failure. Flash retries with the fresh judge hint. A repeated or empty hint can leave a goal in `unchangedRetries`. Report it. For an explicitly requested comparison, use separate goals with the same writer request and budget, changing only the teacher and ID.

## Frontier access

Most authors on the hosted model will have no AI credits, so the student must work well without a frontier model and use one as its budget allows when it has one. Keep frontier-access runs a minority of each `siteorigin` collection, roughly one in five to one in ten. A run with access asks with `consult_frontier`, sending a question and the project files that matter; GPT-6.3 Astra answers with design guidance and no tools. The teacher checks and refines the implementation. Its system message says its budget:

- **`low`** (one question): before designing a new custom component (code or reusable), composing or redesigning a whole page of several sections, or choosing a new look for the whole site, when the author leaves the design to it.
- **`high`** (up to three): those, plus redesigning a section whose look the author leaves open, planning linked pages or a collection and its layouts, a measured layout problem that survives a fix, or a code problem that survives two different fixes.
- At either budget, never for a simple edit, a specified design, facts only the author has, or how to use a tool.

What makes good data:

- **The same request at both budgets, and without access.** `high`-only situations are the most valuable: the same request should consult at `high` and not at `low`.
- **New components.** Check for similar components in use first, especially customized placements or project definitions. Look for a structure read and relevant definition, page or design details in the consultation. Check phone and desktop results and any follow-up repairs.
- Use `--fixture blank-v1` with `learning:tasks` for sites outside the starter examples. The writer supplies the facts for a fresh site with only a header, empty Home page and footer.
- For `menu-edit`, use `--fixture menu-v1`. Check where the new link sits, the saved page address and the original destinations. The runner selects Whole site before submitting the request.
- For `locked-edit`, use `--fixture locked-v1`. Check both protected Home sections. For conditional edits look for evidence that the obstacle exists and the owner allowed the alternative. Report unanswered clarifications separately from successful recoveries.
- For `image-edit`, use `--fixture media-v1`. Compare the chosen library ID and alt text on the saved placement and check other uses. Only this fixture includes sample pictures.
- Use `--fixture custom-v1` with `learning:tasks` and `reusable-component` for a project design and a catalogue option with the same name. The batch selects Whole site before composing these project-wide edits. Check the actual reference files and the answer. The adviser is told to focus on the hardest decision for another capable model. The caller requests up to 120 words of guidance, then implements and checks it.
- **Design work first.** New page layouts, new components and restyles are where a second opinion pays.
- **Some simple requests with access.** The student should learn that access doesn't mean asking.
- Whether a run asked, and how well it used the answer, is part of the judge's verdict (`consulted` in the result says how often it asked).

## Reading a collection

- `runs.json`: every attempt, as its `RESULT` line says. `tasks.json`: every goal, as last run.
- `recordings/`: the raw JSONL, one file per conversation. Read, never edit.
- `projects/`: each attempt's project as it ended (`project.summary`).
- `collection.json`: what marks the folder as a collection, and its target. `collection.lock`: present while a command works in it.
- `candidates/`: the export before judging. `summary.txt` says why any run was left out and which steps failed. A failed step can stay in context if a later step recovers.
- `verdicts.jsonl` stores a task review and an evidence review. Both must approve, and the coded checks still apply. `summary.reviews` counts pairs and disagreements. An interrupted pair can resume from `judge-first.jsonl`.
- Either reviewer can remove a whole numbered response from the targets. Check `mask` against `turns` and `lossWeight` in the trajectories. The response stays in later prompts. If a run changed the site but the combined exclusions hide every edit, the judge sends it back when other targets remain. Never trim or rewrite history by hand.
- Keep the private `teacher_reasoning` rows, `judge-reasoning.jsonl` and `<tasks-file>.reasoning.jsonl` with their originals. Report coverage from `summary.reasoning` and the writer's summary. Never turn reasoning into requests, notes or training targets. Its tokens already count toward completion usage.
- `judged/`: **the training data**: only the runs the judge kept.
- Check `themeDiscovery` against the Welcome catalogue and the ordered cards. Each exact theme and kit must occur in a prior search. Check that card claims about pages and features have evidence in the results. A shop tag, sample storefront data and a live payment setup are different. A Shopify checkout needs live setup, and a hosted payment link needs the provider’s address.
- `summary.json` reports coverage, usage, recovery, consultations and `componentDesigns`, including which placements were read and attached. Check `compatibility` for calls whose arguments today's editor refuses or ignores. These diagnostics never select examples.

An `error` status is the machinery failing (a session that didn't start, a host down, a key missing): find the cause in the command's output and fix the environment, then run the goal again with `--append`. Never edit the recordings to fix it. Don't move, merge or delete collections: training sets are assembled from the `judged/` folders by the person training.

## When a host is down or out of credit

An exhausted connection or service outage pauses the queue. Check the host before resuming with the original task references. Use `--append <collection> --resume` to skip finished attempts and finish pending reviews.

A run that fails with a host's credit or rate error (`402`, `Credit limit exceeded`, `429`) is the environment, not the goal: stop sending to that host, report it, and don't count the attempt against the goal. Fireworks handles the teacher, the judge and the request writer. A stop there pauses all paid collection. A stop at OpenAI pauses frontier work. Never silently substitute another adviser.

## Not yet recordable

- **Code components.** The fixture opens with Developer mode off, so a request for a code component can't be done as one; ask for a reusable component instead.

## Checking the machinery

- The judge reads complete page, layout, component, collection, inspection, validation, Studio Help and consultation evidence. It also sees complete site text search and replacement, entry, author read, version list and review, SEO audit, field location and unresolved Shopify binding results. In Ask mode both reviews also see the full `read_project` results. Edit reviews retain page and shared header and footer lists from project reads even when the catalogue is clipped. Other tool results are clipped at 2,500 characters.
- `npm run eval:agent` benchmarks a teacher model against the 23 cases without recording anything; never train on those cases.
