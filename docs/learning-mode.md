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
open judge and the exporter. Only the hosts and models in `src/shared/teacher-endpoints.ts` are accepted.
The teacher uses high reasoning effort. Its reasoning is sent back with each tool-call turn as the provider
requires. A teacher launch uses the selected teacher regardless of the model shown in Settings or the
composer. It refuses a conversation another model has answered, a chat that delegates to another model,
the startup brief and a code fix. Welcome has a dedicated automated session for design discovery
and recent project lookup. Editor sessions cannot record it. A launch with no key or an unapproved
host or model sends nothing and explains why.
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

At low budget, a single section, linked-page plan, collection index or entry template alone does
not qualify as a whole page. Designing the collection index and entry template together still requires high access
to consult about their layout. A separate request to compose a full page or design a new component can still qualify.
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

### Welcome theme discovery and recent projects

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
Hosted Welcome and its teacher offer `search_designs`, `read_design`, `recommend_designs` and
`find_projects`. The same restriction applies when dispatching a tool. General Welcome
assistants can also offer Studio Help. The hosted service receives the
[theme finder routing hint](hosted-ai.md) separately from the conversation.

The hosted Welcome answer combines every nonempty assistant text segment for the current
request, including the text beside tool calls. Both reviews see that complete reply as it
appeared in Welcome. Earlier messages remain conversation history. Verify kit contents in
the recorded results. Being able to add a page or import a photo in the editor does not
establish which pages or pictures a starting design provides.
For an explicit discovery or mixed design brief with catalog matches, a prose comparison alone
cannot pass. A successful recommendation must provide the selectable cards. An empty catalog
search still allows a follow-up.

The reviewers see project names suggested by the last successful cards alongside the original request.
Repeating a description of a business is insufficient evidence that the author supplied a name.
The author uses a card to start a new project and confirms creation. Welcome can reopen an existing
project by request. It cannot create a new one from a chat reply alone. Verify what the kit includes
separately from later editor work such as changing text or configuring a data source.

Use `--fixture welcome-studio`, `welcome-community` or `welcome-personal` to exercise
recent projects. Each run creates five blank projects in the isolated driver workspace,
sets searchable briefs, pins one and moves one aside to simulate a missing folder.
Teaching always uses a separate lookup. It sees an empty list on the two gallery fixtures.
On a seeded fixture the main process checks the profile and every directory before reading
briefs. Project paths never enter model messages. For opening, the driver checks the
actual editor directory and project ID against the recorded fixture identity before it
saves the observed name as `opened`. Otherwise it compares visible cards in order.
An open leaves the project unedited and has status `no-changes`.

`summary.projectLookups` separates these attempts from theme searches. A successful
relative open requires the name in a previous list result, even after a retry.
Both reviewers must preserve the decisive lookup, required list and final reply.
List recent projects with `{}`. Empty queries and unknown keys return an argument
error. A name or description search orders results by match quality. Its `recency`
field gives the position on the whole list, with 1 being the most recently opened.
For a missing name, a second complete list can corroborate a zero-match response.
The original search must remain available because the list omits descriptions.
When preparing Welcome data, keep older Help-enabled, design-only and pilot
contracts separate from recordings made with the current four tools.

Once a design search finds a match, the chat reserves a call for recommendations.
After three calls the assistant gets a count of the
calls left for research. The limit remains twelve calls. Installed kits can expose the top-level components
placed on each page and the colours by role in each style. An installed form still needs a connection.
Catalogue swatches alone have no known roles. For storefront setup, Studio Help covers connecting Shopify
and linking to a hosted checkout separately.

If the teacher connection fails before an answer starts, Welcome retries only that request with the
same conversation step and a fresh request index. It records each failure. A stalled request gets one
retry, other transient network failures or overloads get up to three. A partial response, rate limit,
exhausted balance or cancellation cannot trigger this retry.
A complete answer has status `no-changes`. An interrupted answer cannot train. Treat the gallery as a fixture,
not a measurement of the current public catalogue.

The recorded student request includes the startup instructions, the actual tool menu and prior search and detail
results. Both reviews assess fit, use of the results, the order and rationale of the cards, and fidelity to the
author’s brief. Code checks each recommended theme and kit together against an earlier successful search. The
same tool turn cannot supply its own evidence. Masking must leave the search and final choice teachable.
Welcome produces examples and trajectories with `meta.toolMode` set to `welcome`, without editor router labels.
Measure transfer on a separate catalogue with unseen themes before making claims about a trained model.

#### Teaching the boundaries of the theme finder and editor

Use the same writer and run the resulting requests unchanged. The following situations target
`siteorigin` without frontier access. Use a seeded Welcome fixture for `project-*`.
The other Welcome cases work on those fixtures and on `welcome` or `welcome-sample`.

| Situation                                                 | Behavior being taught                                                                                                                                    |
| --------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `theme-discovery`, `theme-mixed`                          | Choose a design from actual search results. Treat technical requirements as criteria. Handle the theme part of a mixed request without doing other work. |
| `theme-clarify`                                           | Ask for the missing purpose or audience of the new site.                                                                                                 |
| `welcome-editor`, `welcome-help`                          | Refer actual project changes or product support to the appropriate place.                                                                                |
| `project-open`, `project-resume`, `project-recent`        | Open a specific site. Leave any requested edits to the editor. List before selecting by recency or pin.                                                  |
| `project-find`                                            | Find or list recent projects without opening any.                                                                                                        |
| `project-ambiguous`, `project-missing`, `project-unknown` | Ask the author to choose, identify a missing folder or explain an empty result.                                                                          |
| `welcome-off-topic`                                       | Briefly redirect a wholly unrelated request without solving it.                                                                                          |
| `base-off-topic`, `base-off-topic-ask`                    | On a project, redirect only genuinely unrelated work in Edit and Ask respectively.                                                                       |
| `website-content`                                         | Do real website content work even when the topic sounds like a standalone general question.                                                              |

The automated recorder puts the category next to the user's message. Only known combinations
of category and surface map to `meta.trainingTask` on examples and trajectories. The teacher
and student never receive the label. A retry cannot change the situation. Both reviewers verify
that the author's actual intent fits the category. The direct cases require a complete, unmasked
answer in one turn without any tools or side effects. They are not opportunities to skip the
search and card checks on a real design brief. Clarifications on Welcome are final text replies.
They require no driver-supplied answer.

The positive-weight assistant replies in `judged/` are the targets, including correct refusals.
The rejected attempts and private reasoning remain audit evidence. For an adapter on top of
a general editor, keep finder-specific referrals separate from the editor's broader capabilities.
Preserve the menu for each individual turn, including an empty menu on a closing reply. Older
collections may offer more Welcome tools. Compare contracts and actual usage before training.
Neither a trained refusal nor a routing hint replaces service-side scope and usage controls.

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
Hosted batch sessions carry a fixed `runbook=studio-tools` label. In an automated teacher session it
selects short workflow reminders from `src/agent/teacher-runbook.ts`. The screen, mode, available tools,
remaining steps, repeated project reads and repeated style edits determine which reminders appear. The launch accepts no
runbook prose. The guide follows the stable prefix of the teacher’s system message and precedes any retry note.
It covers evidence, component references and bindings, collection layouts, measuring the final result and Welcome
kit comparisons. For a standalone component the teacher should inspect the definition and its defaults,
leaving the page unchanged unless the author asks for placement. Check placement overrides separately.
At 80% of either step or tool capacity it reminds the teacher to reserve time for verification.
Ask sessions receive only read-only guidance. In Edit, two consecutive identical single project reads
trigger a private reminder. Four in a row end the stalled attempt. The same limit applies when a read or
`inspect_element` repeatedly rejects identical arguments at the same revision with `INVALID_ARGUMENT`.
A different tool, additional call, changed argument, transient error or changed result breaks the sequence.

A repeated style edit can change the revision even if the same value was already set. The
private teacher guide detects a repeated successful style write or a cycle of two such writes
over consecutive revisions. It asks for a layout check before moving on. This reminder runs
only in guided Edit sessions. It never changes an export or verdict.

In guided editor batches a provider output cutoff ends the attempt immediately. A later reply cannot
recover a trajectory with a truncated stream. The recording includes the cutoff and its usage.
Ordinary tool mistakes can still be corrected within the attempt.

The raw teacher request preserves the `<teacher_runbook>` block. It stays outside the student system,
conversation history, tool definitions, frontier prompt and training examples. Both Welcome reviews have a
separate statement of the same Studio payment capabilities. They must still verify claims about specific kits
against the catalogue. The guide does not set `teacher.noted`, replace the judge’s hint or authorize another
attempt. Compare runs across builds by the header commit and runbook label.
The exporter checks for explicit private markers, verbatim guide lines and whole reviewer notes of
at least 64 characters repeated in inputs or answers. It rejects the run with `private_guidance`
when it detects a copy, because later steps would still carry it as context. This check cannot identify
every paraphrase. The check includes tool results and excludes the assistant’s private provider replay
state. That state can include reasoning that is never sent to the student.

`inspect_component` samples the visible grids in the measured component’s own design.
When available, `measuredGridColumns` reports the number of nonzero grid columns by node, case and
viewport. It ignores inactive grid rules on flex containers and trailing collapsed auto-fit tracks.
A missing sample says nothing about that node. Inspection findings take priority if space is tight.

For validation, `profile: "preview"` can measure a named collection index or published entry by its
full route, just like `inspect_layout`. A measurement for an entry layout uses a published example.
Other profiles still take ordinary page IDs or page routes in `pageIds`. Ask for the preview profile
to measure a public collection route. A draft entry has no public route to measure.

`SITEORIGIN_TEACHER_NOTE` gives the teacher a note at launch, added to its system message and never to the student's,
so it is never in the training data: the hint the judge gives when it sends a run back to be tried again (below). The
note goes with every chat of the launch, so give each rerun a launch (or driver session) of its own.
Outside guided editor batches, the editor can retry two responses cut off before a tool call.
A third such cutoff ends the attempt even if the model completed reads in between. Each generation
still counts toward spend.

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
- Use [the 1214 listing](https://fireworks.ai/models/deepseek-ai/deepseek-v4p1-flash-1214) for Flash.
  At the 15 December 2026 check it listed $0.15 for regular input, $0.003 for cached input and $0.60 for
  output per million tokens. Older collections can carry estimates at the higher family rate. Compare
  costs from the recorded token counts on the same rate basis. Leave the original records intact.
- `compatibility` rechecks every positive-weight tool call in judged data using today's argument parser.
  It lists unknown tools and groups, invalid arguments and ignored fields by run and request. The runner saves
  `toolContract`, a hash of the fixed argument schemas and group membership, on each new attempt. The plan
  warns about earlier attempts with a different hash. Unstamped attempts are counted separately. Descriptions,
  runtime menus and project state can all change independently. This check never executes or selects examples.
  For hosted Welcome, `unavailable_in_finder` identifies a call that parses for a general Welcome
  assistant but cannot be made by the current hosted finder.
- `directReplies` reports each boundary or clarification candidate, its situation, surface and turn count.
- `themeDiscovery` lists distinct kits found and inspected per Welcome selection candidate. It links each final card in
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
  rerun appears in `retry-tasks.json`. A session error preserves the last non-error attempt’s
  eligibility and its original frontier budget. Each retry starts in a fresh project with the original request, fixture,
  Ask mode and frontier budget. Retries use Flash, including when another model made the first attempt.
  Only the latest hint goes to the teacher. An empty hint or a retry that would repeat a previous attempt goes
  into `summary.unchangedRetries` instead. The original trace and verdict remain intact. Printing the retry plan
  costs nothing, and the next attempt still needs a separate `--live` command and its own judgment.
- `--append "$collection" --finalize` starts no teacher. It rebuilds the exports and judges pending candidates.
  Add `--archive <label>` for a verified private copy of the whole collection in
  `<archive root>/<label>/collection`. It requires an empty session work folder, copies no lock,
  refuses links and existing archive files, and checks every file against its SHA-256 digest. From the label folder,
  `shasum -a 256 -c collection.sha256` verifies the copy. Keep using the original collection for later appends.

### Page folders and scope tests

In the editor, drag a folder onto the chat message box or choose **Attach files → Page folder**. For a whole site, set the edit target to **Whole site**. Put one Markdown file (`.md` or `.markdown`) per page at the top level. Name the files in reading order, for example `01-home.md` and `02-visit.md`. Put up to 64 supported pictures there or one level down in `images`, `photos`, `pictures` or `media`. Studio ignores hidden files and symbolic links. It never follows links in the Markdown to fetch additional files. Studio imports pictures into Assets and attaches the copy to the draft. Check the attachments before sending.

Up to four pictures can have individual attachments. The visible `Page pictures.json` index maps every relative picture name to its project asset ID, including larger galleries. That index uses one of four text slots. If the remaining slots cannot hold all the Markdown files individually, Studio groups whole files in filename order under headings in `Site pages.md` and additional numbered attachments. Each attachment must fit in 64 KiB and together they must fit in 128 KiB, including headings and the index. Oversized content is refused as a unit. The agent can read attached files in parts. It has no access to browse the original drive.

If Studio recognizes a WordPress export or backup dropped directly or at the top of the folder, it offers **File › Import…** with the WordPress instructions open. The author chooses the source in Import and reviews it. Nothing in the folder is attached or sent to the model. The same handoff is available for recognized static websites.

For a recording, stage only material approved for the training provider under the training root's `.tmp/teacher-folders/<name>`. Use a short lowercase name containing letters, digits, underscores or hyphens. The writer gets the copy and filenames. For `folder-page`, the driver uses the editor's chooser. For `folder-site`, it drops the folder on the message box on `blank-v1`, with at least two Markdown files. Both paths check the visible attachments and drive Studio's normal picture review. A SHA-256 digest binds the task to the original filenames and bytes before grouping. The collection holds its own copy in `teacher-folders`. A changed input needs a new task.

The writer asks for a short, everyday request. The private editor guide covers reading longer attachments, matching pictures by filename and working one route at a time. A single-page request may reference other pages without asking to create them. In a site request, create the linked destinations before connecting the navigation. Verify the site name in settings and shared sections against the supplied copy. Keep delivery settings unchanged unless the author requests a form service. Check the saved pages again after the final edit, including any design claims in the completion message.

These commands print plans. Inspect each plan before repeating with `--live`, then drive each resulting task by reference.

```sh
npm run learning:tasks -- --situations folder-page --page-folder trail-notes --fixture blank-v1 --count 1 --name folder
npm run learning:tasks -- --situations folder-site --page-folder craft-studio --fixture blank-v1 --count 1 --name site
npm run learning:tasks -- --situations base-off-topic,base-off-topic-ask,website-content,studio-help --topic civics --fixture business-v1 --count 1 --name civic-editor
npm run learning:tasks -- --situations welcome-off-topic,theme-mixed --topic civics --fixture welcome --count 1 --name civic-welcome
```

The optional topic is private to the request writer. The boundary is the requested work. A standalone dispute gets a brief, polite redirect. Building an event page or formatting copy about the same place is ordinary editor work. Welcome may help choose a design for such a site. A page title by itself is insufficient evidence that a theme contains a structured collection. When page names conflict with the location of a section, ask for clarification before editing.

### Writing the requests

A task's request and answers become the author's turns a student is trained on, so an open model writes them, never
OpenAI's or Anthropic's. `npm run learning:tasks -- --situations <name,…> --count <n> --live` has DeepSeek V4.1 Flash 1214 on
Fireworks write `n` requests for each situation in `scripts/learning/situations.ts` (a page designed, a section
redesigned, a reusable component, a simple edit and so on), grounded in what the fixture holds, into a task file in
`.tmp/teacher-tasks/`: each with its situation's teacher mode and no frontier access, for the operator to allocate.
Three situations use the editor in read-only Ask mode. `question` asks what is already on the site.
`studio-help` asks how the owner can do something. Check the Studio Help results behind setup advice
and any project evidence behind statements about the current site. `feature-limits` asks about combinations where support may be conditional. These questions have no frontier access.

For maintenance work, use `business-v1`, `studio-v1`, `media-v1`, `journal-v1` or `custom-v1` with the following situations.
These are editing requests. The writer asks for specific changes in the project without publishing the site.
Like simple edits, they need no frontier consultation.

| Situation          | What to check                                                                                                                              |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------ |
| `site-wording`     | Search across the requested scope, preserve exceptions and check the remaining matches and destinations.                                   |
| `link-edit`        | Verify the changed link, its target and the other links the owner wanted to keep.                                                          |
| `page-maintenance` | Compare the address, menu and draft state. Moving a link and hiding its page have different effects.                                       |
| `search-preview`   | Check page or site metadata and confirm the visible copy is intact. Search engines choose their own snippets.                              |
| `versioned-edit`   | Check the given name and timing. A version queued after changes is pending until the request finishes.                                     |
| `conflict-edit`    | Look for evidence of the conflict and permission for the fallback. Check that the existing site is preserved.                              |
| `page-limits`      | Check Home publication, route depth or collisions. Verify only the authorized fallback and its navigation effects.                         |
| `menu-edit`        | Use `menu-v1` only. The ten top-level links fill the header. Check submenu order and all of the previous destinations after adding a page. |
| `locked-edit`      | Use `locked-v1` only. Verify the two Home locks, other changes and the exact scope of the requested alternative.                           |
| `missing-input`    | A necessary detail may be missing. The operator gives no answer. An `input` stop is diagnostic only.                                       |
| `image-edit`       | Use `media-v1` only. Check the library ID, placement, alt text, captions and other uses of the picture.                                    |
| `journal-edit`     | Use `journal-v1` only. Check the edited record, publication state and unrelated text against the original.                                 |

The writer refuses these situations for an empty starter and requires the matching starter for article, picture and protected edits.
If an author asks how to use a control, check the manual for that control. A field missing from a placement
does not establish whether the product supports it. A list of components alone says nothing about a live connection.

Choose `--fixture business-v1` (the default), `--fixture blank-v1` (an empty Home page, header and footer),
`--fixture studio-v1` (a five-page portfolio),
`--fixture journal-v1` (a publication with posts) or `--fixture custom-v1` (Business with its Home services grid
customized through the editor). The open writer sees a description of that site. Every attempt opens a fresh
copy. Only `--fixture media-v1` includes images. It opens the Studio portfolio with its nine bundled sample pictures.
Use `--fixture locked-v1` for a Business project whose hero and services grid are locked by a real
edit before chat opens. It starts on Home. The teacher snapshot includes explicit root locks, page SEO
overrides, section anchors, submenu flags and page anchors in the header menu and up to 100 explicit pictures on section properties and
list items. Check `morePictures` and `moreSections` before inferring absence. These are diagnostic
observations outside the student input. They cannot override the reviewers.

For `blank-v1` the writer varies the organization and supplies its own facts.
Use it for new pages, components and collections. Collection briefs specify whether to leave the collection
empty or start with entries. The writer supplies the entry facts and leaves layout choices to the teacher.
The writer distinguishes literal copy from punctuation
in the request and separates editable fields. Component requests vary between a standalone definition
and placing it on a page now. On `custom-v1` the `reusable-component` situation requests a new design related to
the project's grid. A preparatory edit makes the composer start on Home alone. Before this component
request or a `menu-edit` on `menu-v1`, the runner selects Whole site in the scope menu, matching a fresh
starter. Protected Home edits stay on Home. An in-run question still ends at `input`.
Pass `--archive <label>` to `learning:tasks` to also copy its writer file and private reasoning into
`<archive root>/<label>/`. Use the same label on each writer call and then on the batch's
final `--archive`. The writer verifies both copies and keeps the originals under `.tmp/teacher-tasks/`.
Continue to point `--from` and `--avoid-from` at the originals. The collection archive itself covers the
recordings, judge and exports. It cannot recover writer traces from a task reference alone.

To check multilingual work, add `--languages es,fr,af,zu --count 4` on the writer. The language order
starts again for each situation and cycles when the count is larger. The file records the requested order
outside the tasks. Neither Studio nor the reviewers receive a language hint. The interface, existing page
titles and copy can be in a different language from the request. Check the writer's text before running
the tasks, then inspect the reply, any supplied wording and the saved result. Measure useful work as well
as referrals in each language. No language needs its own tool schema or tool names.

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
provider key removed. The recorder masks configured teacher and adviser keys first, even inside
other words. Its pattern check preserves ordinary multiword slugs like `ask-before-you-start`.
Other text you type is recorded, so do not paste other secrets into a chat you are recording.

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

With the native Qwen4 encoder, `render_tokens_and_labels` also labels previous assistant messages.
Keep its own ignored tokens in the suffix, including the newline after the end marker, and overwrite
the entire prompt with the ignore index. Check the prefix as above. Count the unmasked tokens after
both masks. Test with an approved recovery in which the preceding tool call failed. Its arguments
must remain in the input and contribute zero labels, even when that step appears in many later examples.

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

An export without verdicts holds candidates. Each candidate receives two separate reviews under the same rubric.
Both calls see the same request, scope, editor context, complete changes, page and layout information,
component and collection evidence, inspection results, preview validation for every measured page,
consultations, Studio Help search and section results, and the final reply. For maintenance work this includes
full text search and replacement results, entry reads and writes, author reads, version lists and comparisons,
SEO audits, field locations and unresolved Shopify bindings. In Ask mode both reviews also see the full `read_project` results. Edit reviews retain page and shared header and footer lists from project reads even when the catalogue is clipped.
Other tool results are clipped at 2,500 characters. The first review checks the work against the request. The second uses an expanded checklist to cross-check the evidence, including
sourced facts, the last relevant edit and claims about verification. Neither sees the other's answer.
Trace a disputed claim to its source. A corrected starter value shown in a read differs from an unsupported
claim the assistant wrote. A contact address is evidence for the purpose supplied, not for a new service.
Skipping a required design consultation calls for another attempt even when the result looks good.
The two calls use the same model, so they can still share blind spots. For an explicit request for
editable pairs, the copy check can recognize a quotation split across two named fields. It requires
the exact pair in one list row of a successful component write and a page or layout read of that
same design and row content after the last write. For simple paragraphs of inline text fields on a
repeated row, it compares the exact quotation in display order, including punctuation, against the same
write and read evidence. For several dash-separated records with explicitly named editable fields,
it also checks content in direct list-item children. The binding order must match the field order
in the request. The component defaults and one saved placement must contain every exact value in the
requested row order. Reads from separate placements cannot establish that. Literal formatting requests
still require the whole passage. For an explicitly requested inline link, the copy check can verify the
full displayed paragraph with Studio’s rich-text parser. It needs the field schema, a successful insert
and a final read of both the saved paragraph and the linked page. Both reviewers see which tools
were offered across the run. They account for base grid templates applying from tablet
width up when checking claims about phone layouts. They compare measured grid columns by node,
width and variant. Claims about earlier warnings require a baseline. The reviewers distinguish a literal
colour from a style bound to a token property. For a managed component, the digest calls out placements
made by the component tool, pages created and links added to shared navigation by the page tool.
Reviewers compare these changes with the request, including who plans to place the component.
A ready-made index supplies an empty message. A custom archive loop renders
nothing when there are no entries. Reading the visitor text alone cannot verify the rendered layout.

Welcome reviewers distinguish shop tags, sample storefront data and live checkout. A Shopify checkout
requires the author’s live store setup. A hosted payment link requires a destination. A page title alone
proves neither. Check the selected kit and style before relying on a theme description. For ordinary
shortlists, look for a missing requirement or stronger match. A request or claim about all results
needs complete coverage. Downloadable kits can lack an inventory of their components. The reviewer checks
whether an absence claim is actually verifiable. A local call limit cannot establish service congestion.
For recent projects, a description can identify a match but cannot verify playback or working integrations.
The final lookup determines the visible cards. Clearing an earlier match is flagged for review because a
comparison can legitimately end on an empty result. For a Help or editing referral the review includes
any instructions or claims about settings after the handoff. Welcome has its own import controls even
though the hosted chat cannot import a site.

This rubric changes the evidence required for a verdict. Keep finished archives intact.
Complete open collections with their original build before changing the rubric to avoid paying for new
judgments of the same work.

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
judge can increase the limit once, from 16,000 to 24,000 tokens. On models with room for 32,000 output
tokens, reviews with more than 60,000 characters of evidence and the second Welcome review start at
24,000 and can increase to 32,000 once. Another cutoff leaves that review pending. When work resumes,
the usage log supplies the highest limit hit by that same review of the same trajectory, rubric and
model on that host. The judge starts one step higher where possible. After a 32,000-token cutoff,
a resumed review can use the full 32,768 tokens on supported hosts. It gets the same evidence
and criteria with a reminder to leave room for the verdict. No partial reply is sent to either review.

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
