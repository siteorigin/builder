---
name: teacher-data
description: Build training data for SiteOrigin Studio's own models by running goals in the headless app in teacher mode, choosing which open model teaches each one and how much frontier access it has, trying a goal again with a stronger teacher or another budget when it fails, and handing every attempt to the open judge. Use when asked to record teacher runs, build or grow a training set, or retry what the judge sent back.
---

# Teacher data

Training data for SiteOrigin Studio's students (the hosted `siteorigin` model, and the on-device `local-2b` and `local-0.8b`) comes from **teacher runs**: real requests sent through the built app in teacher mode, where an open model does the work and each request is recorded with what the student would have been sent. `docs/learning-mode.md` describes the whole system; this skill is the operator's procedure.

You are the operator. Your job is to run goals in the app and get them achieved: pick the work, pick the teacher and the frontier budget, look at what happened, try again differently when it didn't work, and keep the machinery healthy. **You never decide what trains a student.**

## Rules that are not yours to bend

- **Only open models teach, judge and filter.** Kimi K3.1 Pro on Fireworks (`strong`) and DeepSeek V4.1 Flash 1214 on Fireworks (`fast`) teach; Kimi on Fireworks judges, writes requests and stands in for the frontier model. OpenAI's and Anthropic's terms forbid using their output, or their filtering or scoring, to train a competing model. So you never keep, drop or edit a run, never write or change a verdict, never edit a recording or an export, and never pick which runs go into a training set: the judge's verdicts and `learning:export` do that. Every attempt the export can use goes to the judge; one with a failed call, an undone change or a broken record never becomes training data. You may say what you saw in your report.
- **You don't write the words that get trained on.** A goal's request and answers become the author's turns in the training data. Run requests Kimi wrote with `npm run learning:tasks`, by reference (`--from <file> --task <id>`), so their words reach the app exactly as written: never retype them, never pass `--text`, never write a task file's `text`, and never invent, reword or "fix" a request. Never give `--answer` or `answers`: a run that asks the author a question stops with status `input`, and that is a fine outcome to report. If you need more requests, have Kimi write more.
- **Live runs cost money.** Every `--live` command spends real credit. Print the plan first (the same command without `--live`), run a small batch before a large one, and don't re-run a goal unchanged to see whether it comes out differently: a retry changes the teacher, the budget or follows the judge's hint.
- **Never touch `.siteorigin` user data, the default recordings folder, or another person's project.** Every run makes its own session, project and folders under `.tmp/`.

## Setup (once)

1. `npm run build` in the checkout. Runs drive the built app, so rebuild after any pull that changes `src/`.
2. Key in the environment: `FIREWORKS_API_KEY` (both teachers, the judge, the request writer and the frontier stand-in). Together and DeepSeek's own API are not used. Never print them or write them anywhere.
3. `SITEORIGIN_DRIVER_LIVE=1` on live commands only. Don't put it in a shell profile.
4. Check the system with one free and one cheap run: `npm run test:teacher-smoke -- --scripted`, then `SITEORIGIN_DRIVER_LIVE=1 npm run test:teacher-smoke -- --mode fast`.

## 1. Get requests

```sh
npm run learning:tasks -- --situations design-page,redesign-section,simple-edit --count 5 --name <label> --live
```

Kimi writes `count` author requests per situation for the fixture, into `.tmp/teacher-tasks/<time>-<label>.json`: a task file whose tasks carry the situation's default teacher `mode` and no frontier access. You change only `mode`, `frontier`, `id` and which tasks you run; never `text`.

| Situation            | Work                                                      | Default mode | Should consult at |
| -------------------- | --------------------------------------------------------- | ------------ | ----------------- |
| `design-page`        | A new or redesigned page, its composition left open       | `strong`     | `low` and `high`  |
| `restyle-site`       | A new look for the whole site                             | `strong`     | `low` and `high`  |
| `redesign-section`   | One section redesigned toward a described feeling         | `strong`     | `high` only       |
| `reusable-component` | A new reusable component with items or layout options     | `strong`     | `high` only       |
| `plan-pages`         | Several pages planned or reorganised together             | `strong`     | `high` only       |
| `collection-design`  | A new collection with fields, listing and entry layout    | `strong`     | `high` only       |
| `simple-edit`        | One small, fully specified change                         | `fast`       | never             |
| `specified-style`    | An exactly specified style change                         | `fast`       | never             |
| `question`           | A question that needs no change (run it with `ask: true`) | `fast`       | never             |

## 2. Run goals

One goal, as a new collection, picked from a written task file:

```sh
SITEORIGIN_DRIVER_LIVE=1 npm run learning:batch -- --from .tmp/teacher-tasks/<file>.json --task redesign-section-1 --name <label> --live
```

`--mode fast|strong` and `--frontier low|high` override the task's mode and add a budget; `--id` names the goal differently (to run the same request as a second goal, at another budget, in one collection). Several goals at once: a task file of your own whose tasks are copied whole from a written file, changing only `id`, `mode` and `frontier`, run as `npm run learning:batch -- tasks.json --name <label> --live`.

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
SITEORIGIN_DRIVER_LIVE=1 npm run learning:batch -- --append .tmp/teacher-runs/<collection> --from .tmp/teacher-tasks/<file>.json --task redesign-section-1 --mode strong --live
```

- **It failed or the judge sent it back on a `fast` run:** try `strong`.
- **It failed on `strong`, on work in the consult list:** try `--frontier high`, so the teacher can ask the frontier model.
- **The judge sent it back with a hint:** run the collection's `retry-tasks.json` with `--append`: each goal there carries the judge's hint as a note for the teacher alone. That is the only way a note reaches a teacher; the runner refuses any other.
- **Three attempts at one goal** (not counting `error` ones) is the most it gets: the runner refuses a fourth. Report the goal with the judge's last hint.
- **Exporting or judging stopped** (a host failed, the command was stopped): `npm run learning:batch -- --append <collection> --finalize --live` judges what is left and makes the exports again, running nothing.

Every attempt stays in the collection. The collection's `judged/` is made again after each command, from all of its recordings and verdicts.

## Choosing the teacher

DeepSeek V4.1 Flash 1214 is cheap and fast and does mechanical work well; Kimi is slower and dearer and does judgement well. On the 23-case benchmark (2026-12-15) Flash 1214 passed 21, Kimi all 23. Flash's misses were copy fidelity (keeping supplied text and figures exact) and placement rules.

- **`fast`**: one clear change: a heading, a link, a colour, a button label, a field value, deleting or moving a known section, simple Ask questions about the site.
- **`strong`**: anything with design judgement or several steps: new pages and sections, restyles, layouts, collections, components, copy the author supplied word for word, anything where the request is vague and the right move is to ask the author.
- Start with the situation's default. Escalate on failure, never the other way.

## Frontier access

Most authors on the hosted model will have no AI credits, so the student must work well without a frontier model and use one as its budget allows when it has one. Keep frontier-access runs a minority of each `siteorigin` collection, roughly one in five to one in ten. A run with access asks with `consult_frontier`, sending a question and the project files that matter; Kimi on Fireworks answers in the frontier model's place. Its system message says its budget:

- **`low`** (one question): before designing a new code component, composing or redesigning a whole page of several sections, or choosing a new look for the whole site, when the author leaves the design to it.
- **`high`** (up to three): those, plus redesigning a section whose look the author leaves open, designing a complex reusable component, planning linked pages or a collection and its layouts, a measured layout problem that survives a fix, or a code problem that survives two different fixes.
- At either budget, never for a simple edit, a specified design, facts only the author has, or how to use a tool.

What makes good data:

- **The same request at both budgets, and without access.** `high`-only situations are the most valuable: the same request should consult at `high` and not at `low`.
- **Design work first.** New page layouts, new components and restyles are where a second opinion pays.
- **Some simple requests with access.** The student should learn that access doesn't mean asking.
- Whether a run asked, and how well it used the answer, is part of the judge's verdict (`consulted` in the result says how often it asked).

## Reading a collection

- `runs.json`: every attempt, as its `RESULT` line says. `tasks.json`: every goal, as last run.
- `recordings/`: the raw JSONL, one file per conversation. Read, never edit.
- `projects/`: each attempt's project as it ended (`project.summary`).
- `collection.json`: what marks the folder as a collection, and its target. `collection.lock`: present while a command works in it.
- `candidates/`: the export before judging. `summary.txt` says why any run was left out (a run with a failed call, an undone change or a broken record is never training data).
- `verdicts.jsonl`: the judge's verdict on each run: `keep`, `rerun` (with a hint) or `drop`.
- `judged/`: **the training data**: only the runs the judge kept.
- `summary.json`: the counts.

An `error` status is the machinery failing (a session that didn't start, a host down, a key missing): find the cause in the command's output and fix the environment, then run the goal again with `--append`. Never edit the recordings to fix it. Don't move, merge or delete collections: training sets are assembled from the `judged/` folders by the person training.

## When a host is down or out of credit

A run that fails with a host's credit or rate error (`402`, `Credit limit exceeded`, `429`) is the environment, not the goal: stop sending to that host, report it, and don't count the attempt against the goal. Fireworks carries both teachers, the judge, the request writer and the frontier stand-in: while it is out, stop and report.

## Not yet recordable

- **Theme selection.** Choosing a theme happens in the Welcome screen's startup chat (`src/main/startup-chat.ts`), a separate engine from the editor's assistant, and teacher mode refuses it. Its training data needs that chat recorded in teacher mode first.
- **Code components.** The fixture opens with Developer mode off, so a request for a code component can't be done as one; ask for a reusable component instead.

## Checking the machinery

- The judge reads the whole of every `read_page` result and up to 2,500 characters of other tool results.
- `npm run eval:agent` benchmarks a teacher model against the 23 cases without recording anything; never train on those cases.
