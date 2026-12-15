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

Only open models teach. OpenAI's and Anthropic's terms forbid using their output, or their selection, filtering or
scoring of data, to train a model like the students, so a frontier model never writes, judges or filters training data.
The teacher runs on a host that serves the open weights through an OpenAI-compatible API. Each mode has a host of its
own, so a launch needs that host's key:

| Mode               | Teacher                    | Host and key                   | For                                                                                  |
| ------------------ | -------------------------- | ------------------------------ | ------------------------------------------------------------------------------------ |
| `strong` (default) | Kimi K3.1 Pro              | Fireworks, `FIREWORKS_API_KEY` | Complex tasks: several pages, layout and design work, anything that takes judgment   |
| `fast`             | DeepSeek V4.1 Flash (1214) | Fireworks, `FIREWORKS_API_KEY` | Simpler tasks: a text change, a setting, a single section, at a fraction of the cost |

A launch picks its mode with `SITEORIGIN_TEACHER_MODE`. DeepSeek halves its prices off-peak (outside 01:00 to 04:00 and
06:00 to 10:00 UTC on weekdays), so large fast runs belong there. `SITEORIGIN_TEACHER_BASE_URL` names another listed
host instead, which then teaches with its own model for the mode:

| Host      | `SITEORIGIN_TEACHER_BASE_URL`           | Key                 | Teachers                                                                                                                  |
| --------- | --------------------------------------- | ------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| Together  | `https://api.together.xyz/v1`           | `TOGETHER_API_KEY`  | `moonshotai/Kimi-K3.1-Pro` (strong)                                                                                       |
| DeepSeek  | `https://api.deepseek.com/v1`           | `DEEPSEEK_API_KEY`  | `deepseek-flash` (fast; whichever Flash release DeepSeek serves, 1214 since 2026-12-14)                                   |
| Fireworks | `https://api.fireworks.ai/inference/v1` | `FIREWORKS_API_KEY` | `accounts/fireworks/models/kimi-k3p1-pro` (strong), `accounts/fireworks/models/deepseek-v4p1-flash-1214` (fast), `…-1017` |

Either way the judge filters what it recorded afterwards (below), and each exported trajectory names its `teacher` and
`teacherMode`. A script that drives the app picks the mode task by task (`teacher.mode` on a driver session).
`SITEORIGIN_TEACHER_MODEL` names a model outright instead, and `SITEORIGIN_TEACHER_API_KEY` overrides the host's key.

Only an open model may decide what trains a student. A script driven by an AI model can choose the mode, but if it is
OpenAI's or Anthropic's model its judgment of which runs to keep is the selection of training data their terms
forbid: leave that to the judge. Only the hosts and
models in `src/shared/teacher-endpoints.ts` are accepted: Moonshot's own API is not one, since its terms forbid
training a competing model, while the open weights run by another host carry no such limit. The teacher thinks at high
effort, and its reasoning is sent back with each tool-call turn as these models require. A teacher launch sends every
chat to its teacher whatever Settings or the composer name, and refuses a conversation another model has already
answered, a chat that delegates to another model, the startup brief, the Welcome chat and a code fix, so a recording
holds the teacher's work alone. A launch with no key, or a host or model not on the list, sends nothing and says why.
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

| Budget | When the run asks                                                                                                                                                                                                        | Questions a request |
| ------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------: |
| `low`  | Before designing a new code component, composing or redesigning a whole page of several sections, or a site-wide restyle, when the author leaves the design to it.                                                       |                   1 |
| `high` | Those, and a section redesign left open, a complex reusable component, linked pages or a collection and its layouts, a measured layout problem that survives a fix, or a code problem that survives two different fixes. |                   3 |

At either budget it never asks about a simple edit, a design already specified, facts only the author has, or how to
use a tool. A question is one self-contained `question` and the project `files` the answer depends on, by project path
(`siteorigin/pages/<pageId>.json` and the like; a code component's `.svelte` source in Developer mode alone, and only
the run's own post when it is limited to one); the answer is advice in words, which changes nothing. Without the
variable, the tool and its guidance are not sent at all. Only the `siteorigin` target has it: a launch that asks for it
with a local target, or names another value, is refused.

No frontier model answers in a recording: OpenAI's and Anthropic's terms forbid training a competing model on their
output, and the answer becomes part of the run the student is trained on. Kimi K3.1 Pro on Fireworks stands in for the
frontier model whatever model teaches the launch, so the launch needs `FIREWORKS_API_KEY` as well as its teacher's key.
The student learns when a question is worth asking at its budget, what to send with it, and to act on the answer. The
header says `frontierAccess` and `frontierLevel` and names the model that stood in (`frontierStandIn`); each teacher
request's `teacher.frontierAccess` says whether it offered the tool and `teacher.frontierLevel` which budget its
student's system message named; and each question is recorded as a request of its own (`call: "frontier_consult"`,
with `standIn`, `parentRequestIndex` and `toolCallId`), the question and files as its one user message. The export
keeps it out of the trained turns, refuses a run whose answers came from anywhere but a listed open model or have no
record of the call they answer, refuses a flag or budget other than what the request offered, and gives every example,
router example and trajectory `frontierAccess` and `frontierLevel` to condition training on. The judge reviews each
run's consultations against its budget.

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

### Recording a batch

`npm run learning:batch` records goals in teacher mode, each in its own driver session, and takes them through export
and judging. It takes a task file (a JSON array) or one goal on the command line (`--id`, `--text`, `--mode`, and
optionally `--frontier`, `--situation`, `--ask`, `--answer`). Each task gives an `id`, the author's `text`, the `mode`
that picks its teacher (`fast` or `strong`), and optionally `target`, `frontier` (`low` or `high`), `situation`, `ask`
(Ask mode), `answers` (what the author says, in order, to each question the run asks: an answer that matches one of the
question's choices clicks it) and `fixture` (`business-v1`). Without `--live` it prints which open model teaches each
task, the judge and the frontier stand-in, and sends nothing; with `--live`, after `npm run build`, with
`SITEORIGIN_DRIVER_LIVE=1` and each host's key, it runs the tasks one at a time, exports the recordings, has the judge
review every run not judged yet, and exports again with the verdicts.

The runs go in a collection, `.tmp/teacher-runs/<time>-<name>-<random>/`, marked by its `collection.json` (its
target) and worked on by one command at a time (`collection.lock`). `--append <collection>` adds to one made before, as
another attempt at a goal it holds (another teacher, another budget, or the judge's hint from its `retry-tasks.json`,
the only notes it accepts; at most three attempts a goal, not counting the machinery's failures) or as new goals.
`--from <file> --task <id>` runs a request `learning:tasks` wrote, by reference, so its words are never retyped.
`--append <collection> --finalize` runs nothing: it judges what is left and makes the exports again, after a stopped
command or a host that failed. Each attempt prints a `RESULT` line: its outcome, the run's reply and changes, its
questions, how often it consulted the frontier model, the project as it left it (`project.summary`, saved in
`projects/`: no screenshots are taken while a key is loaded), whether the export could use it, whether it was kept,
and the verdict as the export applied it, with the judge's hint. The collection holds `tasks.json`, `runs.json` (every
attempt, written before each starts), `recordings/`, `projects/`, `candidates/` and `judged/` (made again from all the
recordings each time, and swapped in only once whole), `verdicts.jsonl`, `retry-tasks.json` and `summary.json`. A
shell's `SITEORIGIN_TEACHER_MODE`, `SITEORIGIN_TEACHER_BASE_URL` or `SITEORIGIN_TEACHER_MODEL` is refused or ignored,
since each task names its own mode.

### Writing the requests

A task's request and answers become the author's turns a student is trained on, so an open model writes them, never
OpenAI's or Anthropic's. `npm run learning:tasks -- --situations <name,…> --count <n> --live` has Kimi K3.1 Pro on
Fireworks write `n` requests for each situation in `scripts/learning/situations.ts` (a page designed, a section
redesigned, a reusable component, a simple edit and so on), grounded in what the fixture holds, into a task file in
`.tmp/teacher-tasks/`: each with its situation's teacher mode and no frontier access, for the operator to allocate.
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

Train with `messages` and `tools` from the same example. In the training data and the native loader's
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
    options = dict(tools=example["tools"], enable_thinking=False, tokenize=True, return_dict=False)
    prompt = tokenizer.apply_chat_template(messages[:-1], add_generation_prompt=True, **options)
    complete = tokenizer.apply_chat_template(messages, add_generation_prompt=False, **options)
    if len(prompt) >= len(complete) or complete[:len(prompt)] != prompt:
        raise ValueError("Training and inference prefixes differ")
    return len(prompt), len(complete) - len(prompt), len(complete) <= window_tokens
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
are only read, never changed, so they can be exported again as the prompts or the format change. The export folder gets
five files:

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

An export without verdicts holds candidates. `npm run learning:judge` reads its `trajectories.jsonl` and asks an open
model to judge each run in hindsight, with the whole run in view: the request, its scope and editor context, each step's
tool calls and results (clipped), and the final reply, against a fixed rubric. Checks made in code go with it: a run that changed copy the author supplied, when the request names no rewrite at
all, is vetoed whatever the model says; a draft published or a post left a draft against the request's wording, copy
changed where the request names a rewrite, and each failed call are noted for the judge to weigh. The judge sees
every change a run made whole; only what it read is clipped. Each verdict is `keep`, `rerun` (with a hint for the next
attempt) or `drop`, with any steps that were wasted, and is written to a verdicts file as it comes back:

```sh
npm run learning:judge -- --out /data/teacher/verdicts-1.jsonl /data/teacher/export-1/trajectories.jsonl
npm run learning:export -- --target siteorigin --verdicts /data/teacher/verdicts-1.jsonl --out /data/teacher/export-1-judged /data/teacher/run-1
```

The judge is Kimi K3.1 Pro on Fireworks unless `SITEORIGIN_JUDGE_BASE_URL`, `SITEORIGIN_JUDGE_MODEL` and
`SITEORIGIN_JUDGE_API_KEY` name another of the listed hosts and models (DeepSeek's `deepseek-v4-pro` caught the most
known failures in trials). Judging again skips every run already judged with the same digest, rubric and judge, so an
interrupted run picks up where it stopped; a run that still fails after its retries is left pending, and the command
exits 3. `--concurrency` sets how many runs are judged at once (4 by default).

A teacher launch also refuses a request that names another conversation with `@`, whose answers would come with it;
one the composer meant for the bundled model or a local server; a message added to a running request; and variations
and design directions, which fork the conversation. It describes no pictures and writes no alt text. Only a verdict
from an approved open model counts in the export. A `keep` that names an issue the rubric rules out (an invented fact, an ignored instruction,
scope creep, copy changed, a misleading reply, an unfinished run) counts as `rerun`. The export decides each run again
from the judge's answer and the checks made in code, rather than trusting the verdict file's decision.

An export with `--verdicts` keeps only the runs judged `keep` whose trajectory is the one judged, masks the steps the
judge called wasted with `lossWeight` 0, and writes `reruns.jsonl`. Try each rerun again in teacher mode with its hint
as the launch's teacher note: the hint shapes the teacher's new attempt and never reaches the student.
