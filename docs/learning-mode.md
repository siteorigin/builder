# Learning mode

Learning mode records every AI chat, step by step, to JSONL files on your own computer. It exists to audit chats
afterwards (what was asked, what the model was sent, how it answered, which tools it called and what came back) and to
build training data from real SiteOrigin Studio chats.

**It is off by default.** Nothing in the app turns it on: there is no setting, menu item or default for it. Only an
environment variable set when the app is launched does, and an automated test run ignores that variable unless its own
command line asks for [teacher mode](#teacher-mode) with a folder of its own. The files stay
on your computer: they are written to a folder outside every project, so they never reach a project's `siteorigin/` or
`src/` folder, an export, a git commit or a live session, and nothing is uploaded.

## Turning it on

Set the variables when you launch the app:

| Variable                     | Meaning                                                                                                                                                                                                                              |
| ---------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `SITEORIGIN_LEARNING`        | `1` (or `true`, `yes`, `on`) turns learning mode on. Anything else, or unset, leaves it off.                                                                                                                                         |
| `SITEORIGIN_LEARNING_DIR`    | The folder the files go to. Unset, it is `learning` in the app's user data folder. Name a folder outside every project: a folder inside a SiteOrigin Studio project is never written to, and nothing is recorded while one is named. |
| `SITEORIGIN_LEARNING_LABELS` | Labels for every chat recorded in this launch, as comma-separated `key=value` pairs, such as `experiment=sol-baseline,prompt=v3,source=manual`. A part that is not a `key=value` pair is left out and reported in the log.           |

For example, on macOS:

```sh
SITEORIGIN_LEARNING=1 SITEORIGIN_LEARNING_LABELS=experiment=sol-baseline,prompt=v3 \
  "/Applications/SiteOrigin Studio.app/Contents/MacOS/SiteOrigin Studio"
```

The main log (Help > Show Log File) says at launch that learning mode is on and where it is writing.

## Teacher mode

Teacher mode records an open-weight model solving tasks with the tools and context that a chosen student
will receive. Pick a target for each recording run. All three use the same edit pipeline as the editor.

Only open models supply editor targets. DeepSeek V4.1 Flash 1214 writes requests, teaches and retries every situation, and judges recordings in a separate call.
GPT-6.3 Astra can answer an explicitly budgeted tool call as input to the editor. It never generates a
target, scores an example or decides what goes into the training set.
The teacher runs on a host that serves the open weights through an OpenAI-compatible API. Each mode has a host of its
own, so a launch needs that host's key:

| Mode             | Teacher                    | Host and key                   | For                                                                 |
| ---------------- | -------------------------- | ------------------------------ | ------------------------------------------------------------------- |
| `fast` (default) | DeepSeek V4.1 Flash (1214) | Fireworks, `FIREWORKS_API_KEY` | All situations, including design, plus retries, writing and judging |
| `strong`         | Kimi K3.1 Pro              | Fireworks, `FIREWORKS_API_KEY` | Historical recordings and explicit comparisons                      |

A launch picks its mode with `SITEORIGIN_TEACHER_MODE`. `SITEORIGIN_TEACHER_BASE_URL` names another listed
host instead, which then teaches with its own model for the mode:

| Host      | `SITEORIGIN_TEACHER_BASE_URL`           | Key                 | Teachers                                                                                                                  |
| --------- | --------------------------------------- | ------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| Together  | `https://api.together.xyz/v1`           | `TOGETHER_API_KEY`  | `moonshotai/Kimi-K3.1-Pro` (strong)                                                                                       |
| DeepSeek  | `https://api.deepseek.com/v1`           | `DEEPSEEK_API_KEY`  | `deepseek-flash` (fast; whichever Flash release DeepSeek serves, 1214 since 2026-12-14)                                   |
| Fireworks | `https://api.fireworks.ai/inference/v1` | `FIREWORKS_API_KEY` | `accounts/fireworks/models/kimi-k3p1-pro` (strong), `accounts/fireworks/models/deepseek-v4p1-flash-1214` (fast), `…-1017` |

Either way the judge filters what it recorded afterwards (below), and each exported trajectory names its `teacher` and
`teacherMode`. A script that drives the app picks the mode task by task (`teacher.mode` on a driver session).
`SITEORIGIN_TEACHER_MODEL` names a model outright instead, and `SITEORIGIN_TEACHER_API_KEY` overrides the host's key.

The operator can choose a mode and budget. Decisions about the quality of individual runs belong to the
open judge and the exporter. The accepted teacher and judge endpoints are the hosts and
models in `src/shared/teacher-endpoints.ts` are accepted: Moonshot's own API is not one, since its terms forbid
training a competing model, while the open weights run by another host carry no such limit. The teacher thinks at high
effort, and its reasoning is sent back with each tool-call turn as these models require. A teacher launch sends every
chat to its teacher whatever Settings or the composer name, and refuses a conversation another model has already
answered, a chat that delegates to another model, the startup brief and a code fix. The Welcome chat requires a
dedicated automated discovery session. Editor sessions cannot record it. A launch with no key, or a host or model not on the list, sends nothing and says why.
The [assistant audit](ai-audit.md) describes how to attach the local runtime and compare its requests with the exported examples.

| Target       | Student                    | Context tokens | Reply allowance | Tools       |
| ------------ | -------------------------- | -------------: | --------------: | ----------- |
| `siteorigin` | `siteorigin-qwen4-35b-a3b` |      1,048,576 |         131,072 | Progressive |
| `local-0.8b` | `siteorigin-qwen3.5-0.8b`  |        262,144 |          32,768 | Compact     |
| `local-2b`   | `siteorigin-qwen3.5-2b`    |        262,144 |          32,768 | Compact     |

The recording profile uses the student's native window. In the app SiteOrigin Studio's loader can supply a smaller
allocated window. The reply allowances are planning ceilings. The remaining space and the actual provider's
limits can reduce them. See the model cards for [Qwen3.5 0.8B](https://huggingface.co/Qwen/Qwen3.5-0.8B),
[Qwen3.5 2B](https://huggingface.co/Qwen/Qwen3.5-2B) and
[Qwen4 35B A3B](https://huggingface.co/Qwen/Qwen4-35B-A3B).

Choose `--learning-teacher=<target>` on the command line. Set `SITEORIGIN_LEARNING=1` and give
`SITEORIGIN_LEARNING_DIR` a separate folder outside all projects and the default recordings folder.

```sh
SITEORIGIN_LEARNING=1 SITEORIGIN_LEARNING_DIR=/data/teacher/run-1 SITEORIGIN_LEARNING_LABELS=experiment=teacher-v1 \
  "/Applications/SiteOrigin Studio.app/Contents/MacOS/SiteOrigin Studio" --learning-teacher=siteorigin
```

It works the same in an automated launch (a Playwright run, or `SITEORIGIN_HEADLESS=1`), which is otherwise never
recorded, whatever learning variables the environment it inherits sets. The request is a command-line switch rather than
a variable for that reason: a test started from a shell that exports the variables inherits them, never the switch. A
teacher setting that can't be used (an unknown model, a teacher host, model or key that can't be used, no folder named, a folder inside a project or a default folder, the
profile's own or the one a test launch's `SITEORIGIN_USER_DATA` names, or `SITEORIGIN_LEARNING` not on) leaves learning
mode off, and the log says why: chats are never recorded some other way instead. An automated launch logs only into the
profile it was given (`SITEORIGIN_USER_DATA`). The switch is read as the app starts, so launch it as the only copy of
the app running with that profile: a second copy hands its window over to the one already open, whose learning mode
stays as it started.

### Frontier access

The hosted model will sometimes have a stronger frontier model to ask, and usually not: SiteOrigin's AI backend will
answer the call for an author with AI credits, and most free authors have none. A student must work well both ways, so
recordings for the `siteorigin` target are made both ways, mostly without it.

`SITEORIGIN_TEACHER_FRONTIER=low` or `=high` records a launch with frontier access at that budget, as an author's AI
credits will set it. Each Edit run is offered `consult_frontier`, and its system message says its budget and when to
ask (`CONSULT_GUIDANCE` in `src/agent/frontier-consult.ts`):

| Budget | When the run asks                                                                                                                                                                          | Questions a request |
| ------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------: |
| `low`  | Before designing a new custom component (code or reusable), composing or redesigning a whole page of several sections, or a site-wide restyle, when the author leaves the design to it.    |                   1 |
| `high` | Those, and a section redesign left open, linked pages or a collection and its layouts, a measured layout problem that survives a fix, or a code problem that survives two different fixes. |                   3 |

At either budget it never asks about a simple edit, a design already specified, facts only the author has, or how to
use a tool. A question is one self-contained `question` and the project `files` the answer depends on, by project path
(`siteorigin/pages/<pageId>.json` and the like; a code component's `.svelte` source in Developer mode alone, and only
the run's own post when it is limited to one); the answer is advice in words, which changes nothing. Without the
variable, the tool and its guidance are not sent at all. Only the `siteorigin` target has it: a launch that asks for it
with a local target, or names another value, is refused.

A live batch with a budget needs `OPENAI_API_KEY` alongside `FIREWORKS_API_KEY`. Only the sessions with frontier
access receive the separate adviser credential as `SITEORIGIN_FRONTIER_API_KEY`. They use the OpenAI Responses
API with `gpt-6.3-astra`, no storage, no tools, no replay state and no fallback model. A missing or mixed-up
key fails before the batch spends anything. The open teacher still writes the call and implements the result.
The budget and tool instructions stay with the teacher. The adviser receives the question and named files in
one user message, with this system message:

> You advise another capable model building a SvelteKit site with Svelte 5. Focus on the hardest part of its question. Recommend one approach, explain the key trade-off and suggest one check. Leave implementation and final copy to the other model. Use at most 120 words.

Both records of the call carry `consultRole: "adviser"`. The framework-only control in the experiment has
no role. The exporter requires the exact prompt for each condition and matching request and response roles.

Astra uses low verbosity. The caller asks for up to 120 words with one recommendation, key constraints and one
check. The word count is guidance. For a new component whose design is open, look at similar components
and their style tokens first. Search favors close matches in actual use, particularly project-owned designs.
Pass the result's `placement` to `read_component` with `structure: true` for the choices made at that placement.
With access, the read lists relevant `referenceFiles`. A `catalogueOnly` design has no project file to attach.
Summarize relevant theme details in the question. At either budget, ask for the initial responsive design, then
build it, inspect desktop and phone widths and refine locally. Each question has a
five-minute ceiling within the remaining run time and at most 16,000 output tokens including reasoning. Partial answers
are never used. In a batch result, `consulted` counts questions sent and `consultAnswers` counts answers delivered.
The student learns when a question is worth asking at its budget, what to send with it, and to act on the answer. The
header records `frontierAccess`, `frontierLevel` and the adviser's public `frontierModel`. Each teacher request
records the tool offer and budget again. The adviser has its own `call: "frontier_consult"` request and response,
both marked `contextOnly: true`. The export validates the provider, model, one-question envelope, originating tool
call, budget and exact result serialization. Earlier open-model stand-ins are identified by `frontierStandIn`.
A run cannot mix advisers.

The trajectory records both line numbers, parent request index and call ID in `meta.source.consultations`.
Its assistant turns can include the teacher's question, edits and verification. The answer is only a tool result.
If the teacher copies the whole reply or a new passage of eight consecutive words from Astra into an editor
message or tool argument, the exporter marks the turn `frontier_copy` and keeps it as context at zero weight.
It exempts wording already supplied to the adviser, including project copy. This literal check cannot detect
paraphrases. The judge reviews whether the teacher made good use of the consultation against the budget.

### Welcome theme discovery

The Welcome screen searches for themes before there is a project. It has its own assistant and tools. Use
`learning:tasks -- --fixture welcome --situations theme-discovery`, then run those tasks by reference. Only an
automated teacher session marked with both labels can open this path. It uses the hosted student, the pinned
open teacher and no frontier access. It cannot fall through to the model in Settings, open a personal project or
delegate to a bundled model. A normal Welcome launch does not record for training.

The `welcome` fixture uses the complete test gallery. The `welcome-sample` fixture varies which two to seven
gallery themes are on offer, in addition to installed designs. A hash of the request selects the sample before
signing the catalogue, so the same request sees the same inventory when retried. The writer sees no theme names
for either fixture. The driver loads the signed catalogue in an isolated profile and sends the request through the
Welcome composer. It compares rendered theme and kit IDs, titles and order with the recommendations. The attempt’s `projects/` file
contains a catalogue inventory, the recommended themes and kits and any author brief. No site is created.
A complete answer has status `no-changes`. An interrupted answer cannot train. Treat the gallery as a fixture,
not a measurement of the current public catalogue.

The recorded student request includes the startup instructions, the actual tool menu and prior search and detail
results. Both reviews assess fit, use of the results, the order and rationale of the cards, and fidelity to the
author’s brief. Code checks each recommended theme and kit together against an earlier successful search. The
same tool turn cannot supply its own evidence. Masking must leave the search and final choice teachable.
Welcome produces examples and trajectories with `meta.toolMode` set to `welcome`, without editor router labels.
Measure transfer on a separate catalogue with unseen themes before making claims about a trained model.

### Through the test driver

A script that drives the app with the test driver (`tests/driver/session.ts`) asks for teacher mode in the session's
options, `new Session({ teacher: { dir, target: 'local-2b', labels } })`: the session launches its app with the switch, learning mode on and
`dir` for the recordings, in its own isolated profile, and labels every chat with `driver-session` (the session's ID),
`fixture`, `provider` and, when one is named, `model`, beside the caller's own labels. `dir` must be absolute, and outside
the session's run folder and artifacts, which closing the session removes; closing quits the app, which writes its last
records before it exits. No request to the driver (and so no MCP client) can ask for it, and a session without it is
never recorded, whatever learning variables the driver's own environment sets. `teacher.frontier: 'low'` or `'high'` records the session with frontier access at that budget (above), for the `siteorigin` target alone; the driver's
own environment never turns it on.

`npm run test:teacher-smoke` (`scripts/teacher-smoke.mjs`, after `npm run build`) runs one short teacher chat that way
and checks the file it leaves: its `header`, the run's `request` lines with their `student` and `teacher` blocks, and
the run's `outcome` last. It uses the teacher (`SITEORIGIN_DRIVER_LIVE=1` and `FIREWORKS_API_KEY`, with `--mode fast` for the fast teacher, or another host's variables from the tables
above), which costs money; `--scripted` runs it free with no key, and checks that the launch then sends nothing and
records no request. A driver session passes the teacher's variables and key to its app only with
`SITEORIGIN_DRIVER_LIVE=1` and `teacher` set, and treats the key as a secret it keeps out of every reply. A session's
`teacher.note` is the launch's teacher note (below).

Add `--target local-2b` or `--target local-0.8b` after `--` for either on-device student. The driver and
the smoke default to `siteorigin`. The teacher can generate examples before the student weights exist.

A teacher chat starts with the student's scope, editor context, tools and groups. All students currently
take text only. Images that must be seen are refused, and `describe_image` stays closed. Compact selection
edits name one field or style at a time. The model can ask for other groups with `request_tools`. During
teaching we skip automatic group hints from the author's words so examples demonstrate this action explicitly.
Groups opened by the editor view and mentions of design branches are still available.

Before a recorded turn changes the project, SiteOrigin Studio checks what each first-menu choice would add or widen on its
own in that view. The router example uses those names, so a whole-site style edit can point to `apply_operations`
while the same group in Component Studio can point to `style_definition_element`. The model never receives
this extra recording data.

SiteOrigin Studio fits each request to the student's window, then checks the teacher's window with its longer instructions.
The teacher sees parameter descriptions and an explanation of each group. The recording saves the student's shorter
system message and schemas alongside the actual request. A provider's shorter reply budget can limit the teacher.
`SITEORIGIN_TEACHER_NOTE` gives the teacher a note at launch, added to its system message and never to the student's,
so it is never in the training data: the hint the judge gives when it sends a run back to be tried again (below). The
note goes with every chat of the launch, so give each rerun a launch (or driver session) of its own.
A paid attempt can retry two responses cut off at the generation limit. A third cutoff ends the attempt
even if the model completed reads in between. Each generation still counts toward spend.

### Private model reasoning

For each open teacher stream, the recorder writes a `teacher_reasoning` row alongside its request. The
`requestIndex` and `generation` distinguish repeated generations, including partial streams. `trace.text`
holds the redacted reasoning the provider actually returned in `reasoning_content`, `reasoning` or a leading
`<think>` block. `trace.tokens` is the provider's reasoning count when available. Counts can be positive with
no returned text. They are part of completion usage and must never be added to it again.

The batch keeps the judge's traces in `judge-reasoning.jsonl`. The request writer keeps its own in
`<tasks-file>.reasoning.jsonl` beside the generated requests. Keep those files private with the original
recordings. `summary.json` reports teacher and judge coverage under `reasoning`. The writer reports its
coverage separately. No reasoning trace is a training example, a judge input, a hint or a student target.
Frontier advice is context only. The recorder does not ask for hidden frontier reasoning.

### Recording a batch

Use the requests written by `learning:tasks`. Print each plan without `--live` first. The live command uses the
same options, plus `--live`, with `SITEORIGIN_DRIVER_LIVE=1` set for that command only. Build the app first.
The teacher, request writer and judge use `FIREWORKS_API_KEY`. A frontier budget also needs `OPENAI_API_KEY`.

```sh
npm run learning:batch -- --from "$written" --task simple-edit-1 --task question-1 --name pilot --stop-after-usd 2
npm run learning:batch -- --append "$collection" --from "$written" --task design-page-1 --id design-high --frontier high
npm run learning:batch -- --append "$collection" "$collection/retry-tasks.json"
npm run learning:batch -- --append "$collection" --retry design-high
npm run learning:batch -- --append "$collection" --finalize --archive pilot
```

`--task` takes one ID each time and keeps the order given. `--mode` and `--frontier` apply to every reference.
`--id` renames one goal. `--id-prefix` gives a group distinct names, useful when comparing teachers or budgets
and when adding another writer file. Each goal keeps its original request, fixture and Ask mode.
The runner also accepts task arrays and the single-goal flags shown in its usage. Operators collecting training
data never supply text or answers. The only allowed notes are the judge's latest hints in the collection's
`retry-tasks.json`. A question awaiting the author ends the attempt with status `input`.
Use either the whole retry file or `--retry <goal>` for one pending goal. Repeat the flag to name several.
Named retries are checked against the latest queue under the collection lock and accept no task overrides.

By default, `.tmp/` below is in this checkout and archives go under `~/SiteOrigin/Studio/training`.
To put both on a larger drive, create a private folder on the mounted drive. Put its absolute path on one
line in the checkout's `.tmp/teacher-storage` file. Keep this local file when clearing scratch work.
The writer and batch runner then use `<folder>/.tmp/teacher-tasks/` and `<folder>/.tmp/teacher-runs/`
for new work, and `<folder>/<label>/` for archives. Plans stop if the configured folder is missing.
Existing local collections can finish in place and local writer files remain valid. Use the full paths
printed by each command. A verified copy on the same drive protects against later edits, not a disk failure.

A collection lives in `.tmp/teacher-runs/<time>-<name>-<random>/`. One command at a time holds `collection.lock`.
The runner records each attempt in `runs.json` before it starts a fresh headless session. Each `RESULT` line names
the attempt, reply, changes, questions, consultations, saved project summary in `projects/`, cost estimate and
judgment. Teacher summaries show section headings and component IDs in page order, explicit placement
variants, item counts, saved header links and collection fields and layout counts. They omit external link
addresses and report incomplete collection reads. No screenshots are taken.
For large collections the exporter makes two passes. It indexes all conversations first so even a duplicate in
the last file can veto an ambiguous run in the first. It then checks each recording's hash and writes one file's
examples at a time to a private staging folder. A recording changed between reads stops the export.
The collection keeps every recording in `recordings/`, the latest goal settings in `tasks.json` and the open judge's
verdict history in `verdicts.jsonl`. It rebuilds `candidates/` and `judged/` from the recordings, replacing each
export only after the new one is complete. Use `judged/` for training.

#### Cost and recovery

- `--workers 1` is the default. Use `--workers 2` through `4` to run independent headless sessions concurrently
  inside one command. Every session has its own profile, fixture and recording. The parent reserves attempts in
  plan order, waits for all sessions to close, then exports and judges. It still takes an exclusive collection
  lock. A permanent host refusal stops new requests in sibling apps. Already submitted requests can finish.
  `summary.json` reports elapsed queue seconds and the sum of session seconds, excluding export and judging.
- `--stop-total-usd <amount>` sets an estimated threshold for the collection and persists it in `collection.json`.
  Appending, resuming and judging inherit the threshold. Setting it explicitly changes it. Each live command
  calculates the prior spend from recordings and judge usage under the lock. An incomplete history prevents
  setting a threshold. Leave headroom for already running sessions, provider price differences and unreported usage.
- `--min-free-gib <amount>` checks free space on the collection volume before starting each session
  or review in this command. It pauses new paid work below that floor. Leave room for active workers,
  staged exports and an independent archive. Archive copies request copy-on-write where supported.
- `--stop-after-usd <amount>` pauses before more paid work when the estimate reaches the threshold or a reply
  cannot be priced. It applies to the current batch command only, including consultations and judging. The current
  sessions or judge reply can take it over the threshold. The first threshold reached pauses the queue.
  With a threshold the judge runs serially unless you choose more workers. The same worker count then
  limits concurrent judgments. They begin after all editor sessions close. An interrupted
  command may have further charges the provider never reported. Writer costs are separate in each written task file.
- `summary.json` gives `commandUsage` and `collectionUsage` by role and model. These use the recorded token counts,
  cached input, rates in `scripts/learning/usage.ts` and the append-only `judge-usage.jsonl`. Check `unpriced` and
  `verdictsWithoutUsage`. The estimates do not replace a provider invoice. A change of rubric or digest can require
  fresh judgments for old candidates. The plan shows pending judgments on the existing export before rebuilding.
- `compatibility` rechecks every positive-weight tool call in judged data using today's argument parser.
  It lists unknown tools and groups, invalid arguments and ignored fields by run and request. The runner saves
  `toolContract`, a hash of the fixed argument schemas and group membership, on each new attempt. The plan
  warns about earlier attempts with a different hash. Unstamped attempts are counted separately. Descriptions,
  runtime menus and project state can all change independently. This check never executes or selects examples.
- `themeDiscovery` lists distinct kits found and inspected per Welcome candidate. It links each final card in
  display order to the first earlier search and detail steps for that exact theme and kit. A null detail step means the
  model did not open that kit before choosing it. A missing search is a veto. The counts do not select examples.
- `componentDesigns` traces new managed designs in candidate runs. It reports structure reads before the first
  design consultation or build, matching definition and page attachments, tokens, answers, created IDs and
  inspections. A simultaneous call cannot use a sibling's result. The judge assesses whether the advice helped.
  A reference’s `placement` is the exact placement read with `read_component`.
  `pagesRead` lists the instances and overrides observed separately with `read_page` before the design decision.
  When a placement was requested, `pageSent` refers to its own page. Otherwise it tests the matching pages read.
- The summary's `coverage` counts requests, attempts, candidates, kept runs, trainable examples, masked turns and
  consultations across teachers, situations, fixtures and budgets. One request is the same text, fixture and Ask mode
  across retries and budget comparisons. A single request may appear in several groups.
- `consultations` reports how many kept runs had access and how many made no call. Per adviser, `questionTargets`
  counts trainable questions, `answersInInput` counts replies visible to a later positive-weight editor turn and
  `paired` counts calls with both. One answer seen over many turns counts once.
- `stepReview` reconciles the steps in kept runs with the two reviews. It counts `targets`, `excluded`,
  `alreadyExcluded` at export, extra exclusions by `taskOnly`, `evidenceOnly` or `both`, and the number of
  site edits on each side. A step that makes several changes counts once. Compare the two `wastedSteps`
  lists and the verdict's `mask` with the matching trajectory to see individual decisions.
- `recovery` counts successful, positive-weight tool responses immediately following a masked call whose
  error was visible in the student prompt. It distinguishes returning to the same tool, including explicit
  `repair: true` calls, from using another tool. A later step with an old error in its context does not
  count again. These are observations of tool use, independent of retries in fresh projects.
- A stopped queue reports the unstarted goals in `remaining`. A pause or unfinished judgment exits with code 3.
  If a host refuses credit or rate, stop using it until the problem is resolved. A temporary connection failure
  or service outage gets bounded retries. If the teacher host stays unavailable, the attempt is an infrastructure
  error and the queue pauses. If the judge host stays unavailable, pending reviews wait for the next command.
  On a session error or forced close, inspect the log and the session work folder. Never change the recordings to recover.
- To continue a queue, pass its original references with `--append "$collection" --resume`. This skips unchanged
  attempts even under a different ID and can try an infrastructure error again. The attempt number still advances.
  A new attempt otherwise changes the teacher, frontier budget or judge hint. Each goal gets at most three attempts
  excluding errors. The judge can send an older attempt back even if a later one succeeded. Only a latest eligible
  rerun appears in `retry-tasks.json`. Each retry starts in a fresh project with the original request, fixture,
  Ask mode and frontier budget. Retries use Flash, including when another model made the first attempt.
  Only the latest hint goes to the teacher. An empty hint or a retry that would repeat a previous attempt goes
  into `summary.unchangedRetries` instead. The original trace and verdict remain intact. Printing the retry plan
  costs nothing, and the next attempt still needs a separate `--live` command and its own judgment.
- `--append "$collection" --finalize` starts no teacher. It rebuilds the exports and judges pending candidates.
  Add `--archive <label>` for a verified private copy of the whole collection in
  `<archive root>/<label>/collection`. It requires an empty session work folder, copies no lock,
  refuses links and existing archive files, and checks every file against its SHA-256 digest. From the label folder,
  `shasum -a 256 -c collection.sha256` verifies the copy. Keep using the original collection for later appends.

### Writing the requests

A task's request and answers become the author's turns a student is trained on, so an open model writes them, never
OpenAI's or Anthropic's. `npm run learning:tasks -- --situations <name,…> --count <n> --live` has DeepSeek V4.1 Flash 1214 on
Fireworks write `n` requests for each situation in `scripts/learning/situations.ts` (a page designed, a section
redesigned, a reusable component, a simple edit and so on), grounded in what the fixture holds, into a task file in
`.tmp/teacher-tasks/`: each with its situation's teacher mode and no frontier access, for the operator to allocate.
Choose `--fixture business-v1` (the default), `--fixture blank-v1` (an empty Home page, header and footer),
`--fixture studio-v1` (a five-page portfolio),
`--fixture journal-v1` (a publication with posts) or `--fixture custom-v1` (Business with its Home services grid
customized through the editor). The open writer sees a description of that site. Every attempt opens a fresh
copy with sample images off. For `blank-v1` the writer varies the organization and supplies its own facts.
Use it for new pages, components and collections. On `custom-v1` the `reusable-component` situation requests a new design related to
the project's grid. The fixture edit makes the composer start on Home alone. Before this situation the runner
selects Whole site in the scope menu, matching a fresh starter. An in-run question still ends at `input`.
Pass `--archive <label>` to `learning:tasks` to also copy its writer file and private reasoning into
`<archive root>/<label>/`. Use the same label on each writer call and then on the batch's
final `--archive`. The writer verifies both copies and keeps the originals under `.tmp/teacher-tasks/`.
Continue to point `--from` and `--avoid-from` at the originals. The collection archive itself covers the
recordings, judge and exports. It cannot recover writer traces from a task reference alone.

The default request writer is Flash (`--writer fast`). Each file records the actual writer and its token usage.
By reference, all requests default to Flash even when an earlier writer recommended another teacher. Choosing a
writer does not change a task's default teacher or the judge. A matched comparison can pass the same
`--from` file and `--task` to both `--mode fast` and `--mode strong`, using distinct IDs and the same budget.
Compare costs per successful request, recovered failures and the sites each attempt saved. A second
model's assessment for a comparison belongs outside the collection. Never point it at `verdicts.jsonl`.

For further requests on that fixture, pass `--avoid-from <writer-file>` once per earlier file in
`.tmp/teacher-tasks/`. The writer sees recent requests for the same situation (up to 12,000 characters) and
is asked to vary the work. The writer checks its new messages against all of those requests for repeats
after normalizing case, Unicode and spacing. Different wording can still ask for the same work.
This operates before any run starts. It leaves the earlier files and both exports alone.

The operator's procedure, for an AI model driving all of this, is the `teacher-data` skill
(`.agents/skills/teacher-data/`): it chooses goals, teachers and budgets and tries again when a goal fails, and never
writes request text or decides which runs are kept.

## What a file holds

Each conversation has one file, named with the time it was first recorded and the conversation's ID
(`20261128T101530123Z-c_k3j9x2ab.jsonl`), so files sort by time. Every later step of that conversation is added to the
same file, in the same launch or after the app is quit and opened again. A code fix from the code editor, which is in no
chat, gets a file of its own (`…-fix_….jsonl`).

Each line is one JSON record, in the order the steps happened. Every record has `type`, `conversationId` and `time`;
the records of a request also name its `runId`, and those of a request a live session guest sent carry `guest`.

| `type`               | What it records                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `header`             | Written each time a launch first adds to the file: the labels, the app's name, version and commit, the time, and `continued` when the file was already there. In teacher mode, `teacher` names the model it teaches for.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `user`               | The author's message whole, with the images it attached (by their library IDs and names: the pictures themselves are never sent to a model), its context and the project folder.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `request`            | A request to the model as SiteOrigin Studio sent it to the provider: `provider`, `model`, and the `request` with its system prompt, items, tool definitions and output budget, before the provider's adapter put it in that provider's own wire format (the header's commit names the adapter that did). `call` is `turn` for a chat's own turns, `fixer` for the code fixer's, and `frontier_code` for a request a hosted run hands to the frontier model to write a component's code (`write_component_code`, #4923); `requestIndex` counts a run's requests from 1, `step` says which of its turns the request is for, and `attempt` which retry of it. A `frontier_code` request and its response also carry `parentRequestIndex`, the hosted request whose tool call asked for it, and `toolCallId`, that call's ID. |
| `resend`             | The provider adapter sent the request again, changed: a correction after a reply it could not use (with that reply), a fallback the server needed, or a smaller output budget.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `teacher_reasoning`  | The open teacher's private stream trace, including its request index, generation, finish reason and any returned text or reasoning count. The exporter ignores these rows.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `response`           | The model's answer to a request: its `reply` (text, tool calls, stop reason, token usage) or its `error` (including one that was retried). A request that ended without a reply, stopped or cut off, keeps what had arrived as `partial`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `tool_result`        | A tool call and its result: the item the model was sent, the error whole when it failed, and the edits a change applied.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `question`, `answer` | A question the assistant or the app asked the author, and the answer.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `stop`               | The author stopped the request.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `outcome`            | How the request ended: its status, and the turn as the chat keeps it, with its result, changes and checks. For a code fix, its result.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `undo`, `redo`       | A request's changes were taken back, or brought back, from the chat, the toolbar or History (`via` says which).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |

### A teacher's request

In teacher mode each `request` of a chat has two more fields. `request.system` is what the
teacher was sent, and `request.tools` the tools it was offered; `student` is what the chosen student would
have been sent instead, made from the same project state, tools, scope and brief at the moment the request went out.

| Field                       | What it holds                                                                                                                                                                                                                                                                                                                               |
| --------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `student.system`            | The chosen student's system message for the request.                                                                                                                                                                                                                                                                                        |
| `student.stableSystem`      | How many of its characters, from the start, stay the same while the run works (as `request.stableSystem` says of the teacher's).                                                                                                                                                                                                            |
| `student.tools`             | The chosen student's tools for the request: the same tools as `request.tools`, in the same order and with the same short descriptions, except that their parameters carry no descriptions (the teacher's do), and its `request_tools`, in a shorter description, names the groups it offers without saying what they are for.               |
| `student.toolsDigest`       | The digest of `student.tools`, made as `teacher.toolsDigest` is.                                                                                                                                                                                                                                                                            |
| `teacher.v`                 | The version of this block, `6`: raised whenever its fields, or what they mean, change.                                                                                                                                                                                                                                                      |
| `teacher.endpoint`          | The open model that taught: `host` (`fireworks`, `together` or `deepseek`) and `model`. Never its key. The header's `teacherEndpoint` names it too.                                                                                                                                                                                         |
| `teacher.noted`             | `true` when the teacher was given a note (`SITEORIGIN_TEACHER_NOTE`).                                                                                                                                                                                                                                                                       |
| `teacher.target`            | The target name from the table above.                                                                                                                                                                                                                                                                                                       |
| `teacher.studentModel`      | The corresponding student ID.                                                                                                                                                                                                                                                                                                               |
| `teacher.toolMode`          | The run's tool mode: `page`, `site`, `selection`, `ask`, `layout`, `entry`, `source`, `definition` or `general`.                                                                                                                                                                                                                            |
| `teacher.focused`           | Whether only the small tool set was offered.                                                                                                                                                                                                                                                                                                |
| `teacher.frontierAccess`    | Whether the request offered `consult_frontier` (Frontier access, above).                                                                                                                                                                                                                                                                    |
| `teacher.frontierLevel`     | The budget its student's system message named, `low` or `high`, or null without access.                                                                                                                                                                                                                                                     |
| `teacher.groups`            | The tool groups open for the request, sorted, whatever opened them.                                                                                                                                                                                                                                                                         |
| `teacher.operationGroups`   | When operations are grouped, the group that opens each optional operation type in this scope. This is recording metadata. The model sees only the schemas it can use.                                                                                                                                                                       |
| `teacher.wordsOpenedGroups` | Of those, the ones the request's words opened, sorted: none in teacher mode.                                                                                                                                                                                                                                                                |
| `teacher.branchGroups`      | The ones the design branches the request names opened (an `@` mention of a branch), sorted.                                                                                                                                                                                                                                                 |
| `teacher.viewGroups`        | The ones the editor view a whole-site request comes from opened, sorted: `seo` from the SEO view, `collection_entries` with a post open, `collection_layouts` with a collection layout open.                                                                                                                                                |
| `teacher.requestedGroups`   | The ones the run's `request_tools` calls opened, with the groups they bring, sorted.                                                                                                                                                                                                                                                        |
| `teacher.initialMenu`       | The groups `request_tools` offered on the run's first recorded request, in its order: what the run could choose from (empty when it offered none).                                                                                                                                                                                          |
| `teacher.initialGroupTools` | The tool names each group on that first menu would add or change, including the effects of any groups it opens with it.                                                                                                                                                                                                                     |
| `teacher.toolsDigest`       | `sha256:` and the SHA-256 of the canonical JSON (object keys sorted) of each offered tool's `[name, description, parameters]`, in the order `request.tools` (the teacher's tools) lists them: the tools as SiteOrigin Studio made the request, before a provider's adapter wrote them in its own form, and before the line's key redaction. |

A request refused for its pictures is recorded too, with both system messages, though nothing reached the teacher: its `response` carries the refusal as its `error`. Every other line, and every request of a run without teacher
mode, is as described above.

API keys never appear in a file. The requests carry no keys or headers, and every line has anything that looks like a
provider key removed. Text you type yourself is recorded as you typed it, so do not paste other secrets into
a chat you are recording.

## Keeping the files

The app never rotates, truncates, overwrites or deletes a learning file; remove them yourself when you no longer want
them. A file that cannot be written (a folder without permission, a full disk) is reported in the main log once, and the
chat carries on unrecorded. A line cut off part way (a disk that filled) stays as it is, and the next record starts a
line of its own.

A conversation's file is looked for in the folder learning mode writes to, so a conversation continued after the folder
is changed starts a new file in the new folder, and an undo of a request recorded only in the old folder is not
recorded. Point one app profile at a folder at a time: two profiles continuing the
same conversation into one folder at the same moment can start two files for it.

## Exporting teacher recordings

Run the exporter offline. Its `--target` must match the student recorded for that run, and defaults to
`siteorigin`. A mismatch is rejected. The student and exporter share the message and tool conversion in
`src/agent/student-wire.ts`. The hosted service uses shared schema definitions. The on-device loader gets
inline schemas and the originating function name with each tool result.

Train with `messages` and `tools` from the same judged example. Its sole target is at
`meta.targetMessageIndex`. Mask the full prefix, including all earlier assistant turns and tool results.
A trainer that automatically supervises every assistant message would also train on mistakes in the history.
In the training data and the native loader's
input, each `tool_calls[].function.arguments` is an object. The templates for
[Qwen3.5 0.8B](https://huggingface.co/Qwen/Qwen3.5-0.8B/blob/main/chat_template.jinja),
[2B](https://huggingface.co/Qwen/Qwen3.5-2B/blob/main/chat_template.jinja) and
[Qwen4 35B](https://huggingface.co/Qwen/Qwen4-35B-A3B/blob/main/tokenizer-compat/chat_template.jinja)
iterate over its fields. A recorder or Chat Completions transport carries the outer object as JSON text.
SiteOrigin Studio decodes that layer once for training. Tool results stay text.

Before a training run, render each example twice using the target runtime's template, tokenizer, tools and
reasoning settings. First omit the final assistant message and include the generation prompt. Then render
the full example with no generation prompt. The first token sequence must be a strict prefix of the second
to mask the prompt by its length. A mismatch means the training and inference paths need checking before
sampling. For Qwen4, follow the [tokenizer notes](https://huggingface.co/Qwen/Qwen4-35B-A3B/blob/main/README-tokenizer.md)
when checking token IDs. Count the tools and the generation prefix against the loaded context window.

For example, with the target tokenizer loaded and thinking off, check each line of `examples.jsonl`
before batching it. Use the same template settings in the loader.

```python
def check_example(tokenizer, example, window_tokens):
    messages = example["messages"]
    if example["meta"]["targetMessageIndex"] != len(messages) - 1 or messages[-1]["role"] != "assistant":
        raise ValueError("Missing or ambiguous teacher target")
    options = dict(tools=example["tools"], enable_thinking=False, tokenize=True, return_dict=False)
    prompt = tokenizer.apply_chat_template(messages[:-1], add_generation_prompt=True, **options)
    complete = tokenizer.apply_chat_template(messages, add_generation_prompt=False, **options)
    if len(prompt) >= len(complete) or complete[:len(prompt)] != prompt:
        raise ValueError("Training and inference prefixes differ")
    labels = [-100] * len(prompt) + complete[len(prompt):]
    return complete, labels, len(complete) <= window_tokens
```

Check the **complete** example against the training window and each planned device allocation separately.
A long reading task can fit the native training window while needing shorter history on a device.
For a shorter training window, keep overlength steps in a separate set and replay those tasks at that
allocation. Truncating the end can remove the target call. Dropping messages from the start can separate
the request from its tool results or the context that identified the edit.

```sh
npm run learning:export -- --target siteorigin --out /data/teacher/export-1 /data/teacher/run-1
npm run learning:export -- --target local-2b --out /data/teacher/export-2b /data/teacher/run-2b
```

Name recordings or folders of them (the `.jsonl` files directly in each folder are read, not those in its folders) and a
new or empty folder for the export, outside the recordings' folders. On macOS and Linux it and its files are readable
only by you; on Windows they take the folder's own permissions, so choose one other accounts can't read. The recordings
are only read, never changed, so they can be exported again as the prompts or the format change.

| File                    | What it holds                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| ----------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `examples.jsonl`        | One example per teacher request kept: `messages` (the request's `student.system` in place of the teacher's, its items, and the reply as the last assistant message), `tools` (the request's `student.tools`, in order) and `meta` (where it came from, the run's tool mode, its groups and where they came from with the first menu, the student's and the teacher's tool digests, how it ended, and `repaired` with `repairReasons`).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `router-examples.jsonl` | One record per clean run, for a small model that picks tool groups before the first step: `input` (the author's message, the first request's `<editor_context>`, the tool mode, the groups already open, the first request's tools by name and the groups its `request_tools` offered with each group's tools) and `labels`: `toolsUsed` (every tool the run called that succeeded, `request_tools` aside), `groupsNeeded` (the fewest groups of that first menu that provide them, as the steps show: a call the first request's own tool already takes needs none, and the groups open on a step that had the tool as the call needed it, and that bring it, gave it the tool; `groupsNeededMinimal` is false when a call only ever had it with more than one such group open, or more than 16 groups could help and a quicker cover was taken, so fewer may have done) and `groupsOpened` (what the run's `request_tools` calls opened, used or not). |
| `trajectories.jsonl`    | One record per clean run as a single conversation: `messages` (every message once, from the first step's student system message), `turns` (the assistant messages the run's own steps wrote, each with its step, its repair reasons, its system message and tools as indexes into `systems` and `toolSets`, the earlier messages it was sent in other words in `overrides`, and `lossWeight`), so a pipeline trains the listed turns alone without repeating each step's history. A turn with `lossWeight` 0 is a mistake the run recovered from: keep it in the context, and train only on the turns weighted 1.                                                                                                                                                                                                                                                                                                                                        |
| `reruns.jsonl`          | With `--verdicts`: one line per run the judge sent back, with its request and the hint to try it again with.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `summary.json`          | The counts, the rejected requests by reason, the repaired examples by reason, and each finding with its file and line.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `summary.txt`           | The same, in words.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |

A request is left out, with the reason in the summary, when its teacher block is not one the script reads, its tools or
its student's are not the ones their digests name, or the two name other tools or `request_tools` groups; when its reply failed, was cut off or was empty, or the app sent it back with a
message of its own (it claimed a change it never made, say), or the run kept another answer than its last; when it
called a tool the student would not have been offered or with arguments its schema refuses, has a call with no result or one that
failed, or patched a component's source and then reported build errors (even errors that were there before the run,
since the recording doesn't say which were) or whose result was cut short; when it showed pictures, which were never
recorded; and when its run has no outcome, did not end `completed` or `no-changes`, ended with work still missing or
saying it changed the site when it had not, was stopped, was handed to another model, took its own edits back, was
undone (and not redone), or left a source patch that does not build. A request kept after a provider retry, an adapter
resend, a repeated step, a failed tool call, a source patch that did not build or a message the app added has `repaired:
true`, and `repairReasons` says which, so a training pipeline can include, weight or leave out those turns on purpose.

A request answered by anything but one approved open model, the same for every request of the run and the one its
`provider` and `model` say it was sent to, is left out (`unapproved_teacher`), and so is its run.

A run is clean, and gets a router example and a trajectory, when none of the reasons above left out the run or any of
its teacher requests, except a provider error a later request of the same step retried, which left nothing in the
conversation, and a tool call that failed when a later step recovered from it: that step is no example of its own,
and the trajectory keeps it with `lossWeight` 0 (the run then gets no router example, `masked_turns`). The steps of a
run that is not clean are still exported one by one where they pass. A clean run still gets no router example when the
author sent it more words while it worked, its first request does not hold its message as the app wraps it, or it used a
tool that neither its first tools nor a group of its first menu provides; and no trajectory when a later request does
not carry the conversation before it as it was, but for the words of a message the app wrote (its editor context, a
result it shortened): a reply changed, or an earlier chat folded into a summary. The summary counts both, and the runs left out of each by reason.

An undo or redo asked of the assistant in a later chat, rather than from the toolbar or History, is not recorded against
the run it undid, so a recording can show a run as kept that a later chat took back.

## Judging an export

An export without verdicts holds candidates. Rubric 15 asks for two separate reviews of each candidate.
Both calls see the same request, scope, editor context, complete changes, page and layout information,
component and collection evidence, inspection results, preview validation for every measured page,
consultations and final reply. Other tool results are clipped at 2,500 characters. The first review checks
the work against the request. The second uses an expanded checklist to cross-check the evidence, including
sourced facts, the last relevant edit and claims about verification. Neither sees the other's answer.
Trace a disputed claim to its source. A corrected starter value shown in a read differs from an unsupported
claim the assistant wrote. A contact address is evidence for the purpose supplied, not for a new service.
Skipping a required design consultation calls for another attempt even when the result looks good.
The two calls use the same model, so they can still share blind spots.

Each review returns `keep`, `rerun` with a hint, or `drop`. Whenever advice was available both reviews
must assess how the teacher used it or why it worked alone. The verdict stores the two opinions in `model`
and `verification`, including `frontierReview`. Only two approvals can keep a run. A drop takes precedence,
then a rerun. A model rejection passes one rejecting hint verbatim to the retry.

One step is one numbered assistant message, including all its calls. Either review can exclude it through
`wasted_steps` or a numbered issue with that code. Such a step has no standalone example and gets zero
loss in the trajectory. Its calls and results stay in later prompts so the next step can learn a recovery.
A mixed response cannot lose just one call. If the student would learn a bad habit alongside a necessary
edit, the reviewer should request a fresh attempt. A run with no targets left is dropped.
The export marks steps that changed the site with `changedSite`, based on the editor's recorded results.
Task-only housekeeping does not count. If the combined exclusions leave targets but hide every actual
edit, the coded judge returns a rerun with an explanation. Read-only work has no edit requirement.
Coded checks still apply, including a veto for
changing supplied copy without permission. `summary.reviews` counts completed pairs, raw disagreements and
approvals before the coded checks.

Batches checkpoint the first review in `judge-first.jsonl`. If interrupted they can finish a matching
pair without buying the first review again. A checkpoint alone cannot admit a run. Both review calls count
toward the spend limit. The standalone judge stores a separate set beside each verdict file. For
`--out reviews.jsonl` it checkpoints in `reviews.jsonl.first.jsonl`, logs charges in `reviews.jsonl.usage.jsonl`
and saves the returned open-model traces privately in `reviews.jsonl.reasoning.jsonl`. Only the verdict
file goes to `learning:export`.

A standalone review prints a plan without creating or repairing files. Add `--live` to run that plan.
The optional `--stop-after-usd` uses the spend of this invocation. Calls already in flight can exceed it.
A reply cut off at the token limit never supplies a task or a verdict, even when the JSON parses. The
judge can increase the limit once, from 16,000 to 24,000 tokens. Another cutoff leaves that review pending.

```sh
npm run learning:judge -- --out /data/teacher/verdicts-1.jsonl /data/teacher/export-1/trajectories.jsonl
SITEORIGIN_DRIVER_LIVE=1 npm run learning:judge -- --out /data/teacher/verdicts-1.jsonl /data/teacher/export-1/trajectories.jsonl --live
npm run learning:export -- --target siteorigin --verdicts /data/teacher/verdicts-1.jsonl --out /data/teacher/export-1-judged /data/teacher/run-1
```

The judge defaults to DeepSeek V4.1 Flash 1214 on Fireworks. The variables `SITEORIGIN_JUDGE_BASE_URL`,
`SITEORIGIN_JUDGE_MODEL` and `SITEORIGIN_JUDGE_API_KEY` can name a different approved judge.
Batches preserve existing verdicts from any approved judge when the digest and rubric match.
A change in rubric or digest needs a new judgment. Finish and archive the previous collection before
starting a new rubric. The standalone judge also requires the same judge to skip an existing verdict.
An interrupted run resumes where it stopped. An exhausted judgment stays pending and the command
exits 3. `--concurrency` sets how many runs are judged at once (4 by default).

A teacher launch also refuses a request that names another conversation with `@`, whose answers would come with it;
one the composer meant for the bundled model or a local server; a message added to a running request; and variations
and design directions, which fork the conversation. It describes no pictures and writes no alt text. Only a verdict
from an approved open model counts in the export. A `keep` that names an issue the rubric rules out (an invented fact, an ignored instruction,
scope creep, copy changed, a misleading reply, an unfinished run) counts as `rerun`. The export decides each run again
from both opinions and the checks made in code. It does not trust the stored final decision.

In a judged export, `summary.json` gives the candidate counts in `totals`, the counts actually written in `training`,
and the reasons for leaving candidate runs out in `exclusions`. The text summary includes both counts and names
the runs left out. The recording findings explain earlier rejections.

An export with `--verdicts` keeps only the runs judged `keep` whose trajectory is the one judged, masks the steps the
reviews called wasted with `lossWeight` 0, and writes `reruns.jsonl`. Try each rerun again in teacher mode with its hint
as the launch's teacher note: the hint shapes the teacher's new attempt and never reaches the student.
