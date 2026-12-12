# Learning mode

Learning mode records every AI chat, step by step, to JSONL files on your own computer. It exists to audit chats
afterwards (what was asked, what the model was sent, how it answered, which tools it called and what came back) and to
build training data from real Builder chats.

**It is off by default.** Nothing in the app turns it on: there is no setting, menu item or default for it. Only an
environment variable set when the app is launched does, and an automated test run ignores that variable unless its own
command line asks for [teacher mode](#teacher-mode) with a folder of its own. The files stay
on your computer: they are written to a folder outside every project, so they never reach a project's `siteorigin/` or
`src/` folder, an export, a git commit or a live session, and nothing is uploaded.

## Turning it on

Set the variables when you launch the app:

| Variable                     | Meaning                                                                                                                                                                                                                    |
| ---------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `SITEORIGIN_LEARNING`        | `1` (or `true`, `yes`, `on`) turns learning mode on. Anything else, or unset, leaves it off.                                                                                                                               |
| `SITEORIGIN_LEARNING_DIR`    | The folder the files go to. Unset, it is `learning` in the app's user data folder. Name a folder outside every project: a folder inside a Builder project is never written to, and nothing is recorded while one is named. |
| `SITEORIGIN_LEARNING_LABELS` | Labels for every chat recorded in this launch, as comma-separated `key=value` pairs, such as `experiment=sol-baseline,prompt=v3,source=manual`. A part that is not a `key=value` pair is left out and reported in the log. |

For example, on macOS:

```sh
SITEORIGIN_LEARNING=1 SITEORIGIN_LEARNING_LABELS=experiment=sol-baseline,prompt=v3 \
  "/Applications/SiteOrigin Builder.app/Contents/MacOS/SiteOrigin Builder"
```

The main log (Help > Show Log File) says at launch that learning mode is on and where it is writing.

## Teacher mode

Teacher mode records OpenAI or Anthropic solving tasks with the tools and context that a chosen student
will receive. Pick a target for each recording run. All three use the same edit pipeline as the editor.
The [assistant audit](ai-audit.md) describes how to attach the local runtime and compare its requests with the exported examples.

| Target | Student | Context tokens | Reply allowance | Tools |
| --- | --- | ---: | ---: | --- |
| `siteorigin` | `siteorigin-qwen4-35b-a3b` | 1,048,576 | 131,072 | Progressive |
| `local-0.8b` | `siteorigin-qwen3.5-0.8b` | 262,144 | 32,768 | Compact |
| `local-2b` | `siteorigin-qwen3.5-2b` | 262,144 | 32,768 | Compact |

The recording profile uses the student's native window. In the app Builder's loader can supply a smaller
allocated window. The reply allowances are planning ceilings. The remaining space and the actual provider's
limits can reduce them. See the model cards for [Qwen3.5 0.8B](https://huggingface.co/Qwen/Qwen3.5-0.8B),
[Qwen3.5 2B](https://huggingface.co/Qwen/Qwen3.5-2B) and
[Qwen4 35B A3B](https://huggingface.co/Qwen/Qwen4-35B-A3B).

Choose `--learning-teacher=<target>` on the command line. Set `SITEORIGIN_LEARNING=1` and give
`SITEORIGIN_LEARNING_DIR` a separate folder outside all projects and the default recordings folder.

```sh
SITEORIGIN_LEARNING=1 SITEORIGIN_LEARNING_DIR=/data/teacher/run-1 SITEORIGIN_LEARNING_LABELS=experiment=teacher-v1 \
  "/Applications/SiteOrigin Builder.app/Contents/MacOS/SiteOrigin Builder" --learning-teacher=siteorigin
```

It works the same in an automated launch (a Playwright run, or `SITEORIGIN_HEADLESS=1`), which is otherwise never
recorded, whatever learning variables the environment it inherits sets. The request is a command-line switch rather than
a variable for that reason: a test started from a shell that exports the variables inherits them, never the switch. A
teacher setting that can't be used (an unknown model, no folder named, a folder inside a project or a default folder, the
profile's own or the one a test launch's `SITEORIGIN_USER_DATA` names, or `SITEORIGIN_LEARNING` not on) leaves learning
mode off, and the log says why: chats are never recorded some other way instead. An automated launch logs only into the
profile it was given (`SITEORIGIN_USER_DATA`). The switch is read as the app starts, so launch it as the only copy of
the app running with that profile: a second copy hands its window over to the one already open, whose learning mode
stays as it started.

### Through the test driver

A script that drives the app with the test driver (`tests/driver/session.ts`) asks for teacher mode in the session's
options, `new Session({ teacher: { dir, target: 'local-2b', labels } })`: the session launches its app with the switch, learning mode on and
`dir` for the recordings, in its own isolated profile, and labels every chat with `driver-session` (the session's ID),
`fixture`, `provider` and, when one is named, `model`, beside the caller's own labels. `dir` must be absolute, and outside
the session's run folder and artifacts, which closing the session removes; closing quits the app, which writes its last
records before it exits. No request to the driver (and so no MCP client) can ask for it, and a session without it is
never recorded, whatever learning variables the driver's own environment sets.

`npm run test:teacher-smoke` (`scripts/teacher-smoke.mjs`, after `npm run build`) runs one short teacher chat that way
and checks the file it leaves: its `header`, the run's `request` lines with their `student` and `teacher` blocks, and
the run's `outcome` last. It uses a real provider (`SITEORIGIN_DRIVER_LIVE=1` and `OPENAI_API_KEY`, or
`--provider anthropic` with `ANTHROPIC_API_KEY`), which costs money; `--scripted` runs it free against the driver's
scripted local model, whose requests are recorded without the teacher blocks.

Add `--target local-2b` or `--target local-0.8b` after `--` for either on-device student. The driver and
the smoke default to `siteorigin`. A scripted smoke checks the recording setup. Only a frontier run produces
teacher examples. The teacher can generate examples before the student weights exist.

A teacher chat starts with the student's scope, editor context, tools and groups. All students currently
take text only. Images that must be seen are refused, and `describe_image` stays closed. Compact selection
edits name one field or style at a time. The model can ask for other groups with `request_tools`. During
teaching we skip automatic group hints from the author's words so examples demonstrate this action explicitly.
Groups opened by the editor view and mentions of design branches are still available.

Before a recorded turn changes the project, Builder checks what each first-menu choice would add or widen on its
own in that view. The router example uses those names, so a whole-site style edit can point to `apply_operations`
while the same group in Component Studio can point to `style_definition_element`. The model never receives
this extra recording data.

Builder fits each request to the student's window, then checks the teacher's window with its longer instructions.
The teacher sees parameter descriptions and an explanation of each group. The recording saves the student's shorter
system message and schemas alongside the actual request. A provider's shorter reply budget can limit the teacher.
A chat sent to the SiteOrigin AI tier itself or to a local model, a request automatic routing handed on to
the frontier model after the SiteOrigin AI tier could not do it, and a code fix are recorded as usual.

## What a file holds

Each conversation has one file, named with the time it was first recorded and the conversation's ID
(`20261128T101530123Z-c_k3j9x2ab.jsonl`), so files sort by time. Every later step of that conversation is added to the
same file, in the same launch or after the app is quit and opened again. A code fix from the code editor, which is in no
chat, gets a file of its own (`…-fix_….jsonl`).

Each line is one JSON record, in the order the steps happened. Every record has `type`, `conversationId` and `time`;
the records of a request also name its `runId`, and those of a request a live session guest sent carry `guest`.

| `type`               | What it records                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| -------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `header`             | Written each time a launch first adds to the file: the labels, the app's name, version and commit, the time, and `continued` when the file was already there. In teacher mode, `teacher` names the model it teaches for.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `user`               | The author's message whole, with the images it attached (by their library IDs and names: the pictures themselves are never sent to a model), its context and the project folder.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `request`            | A request to the model as Builder sent it to the provider: `provider`, `model`, and the `request` with its system prompt, items, tool definitions and output budget, before the provider's adapter put it in that provider's own wire format (the header's commit names the adapter that did). `call` is `turn` for a chat's own turns, `fixer` for the code fixer's, and `frontier_code` for a request a hosted run hands to the frontier model to write a component's code (`write_component_code`, #4923); `requestIndex` counts a run's requests from 1, `step` says which of its turns the request is for, and `attempt` which retry of it. A `frontier_code` request and its response also carry `parentRequestIndex`, the hosted request whose tool call asked for it, and `toolCallId`, that call's ID. |
| `resend`             | The provider adapter sent the request again, changed: a correction after a reply it could not use (with that reply), a fallback the server needed, or a smaller output budget.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `response`           | The model's answer to a request: its `reply` (text, tool calls, stop reason, token usage) or its `error` (including one that was retried). A request that ended without a reply, stopped or cut off, keeps what had arrived as `partial`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `tool_result`        | A tool call and its result: the item the model was sent, the error whole when it failed, and the edits a change applied.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `question`, `answer` | A question the assistant or the app asked the author, and the answer.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `stop`               | The author stopped the request.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `outcome`            | How the request ended: its status, and the turn as the chat keeps it, with its result, changes and checks. For a code fix, its result.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `undo`, `redo`       | A request's changes were taken back, or brought back, from the chat, the toolbar or History (`via` says which).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |

### A teacher's request

In teacher mode each `request` of a chat sent to a frontier model has two more fields. `request.system` is what the
frontier model was sent, and `request.tools` the tools it was offered; `student` is what the chosen student would
have been sent instead, made from the same project state, tools, scope and brief at the moment the request went out.

| Field                       | What it holds                                                                                                                                                                                                                                                                                                                     |
| --------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `student.system`            | The chosen student's system message for the request.                                                                                                                                                                                                                                                                         |
| `student.stableSystem`      | How many of its characters, from the start, stay the same while the run works (as `request.stableSystem` says of the teacher's).                                                                                                                                                                                                  |
| `student.tools`             | The chosen student's tools for the request: the same tools as `request.tools`, in the same order and with the same short descriptions, except that their parameters carry no descriptions (the teacher's do), and its `request_tools`, in a shorter description, names the groups it offers without saying what they are for.                                                                                                                               |
| `student.toolsDigest`       | The digest of `student.tools`, made as `teacher.toolsDigest` is.                                                                                                                                                                                                                                                                  |
| `teacher.v`                 | The version of this block, `3`: raised whenever its fields, or what they mean, change.                                                                                                                                                                                                                                            |
| `teacher.target`            | The target name from the table above.                                                                                                                                                                                                                                                                                      |
| `teacher.studentModel`      | The corresponding student ID.                                                                                                                                                                                                                                                        |
| `teacher.toolMode`          | The run's tool mode: `page`, `site`, `selection`, `ask`, `layout`, `entry`, `source`, `definition` or `general`.                                                                                                                                                                                                                  |
| `teacher.focused`           | Whether only the small tool set was offered.                                                                                                                                                                                                                                                                                      |
| `teacher.groups`            | The tool groups open for the request, sorted, whatever opened them.                                                                                                                                                                                                                                                               |
| `teacher.operationGroups` | When operations are grouped, the group that opens each optional operation type in this scope. This is recording metadata. The model sees only the schemas it can use. |
| `teacher.wordsOpenedGroups` | Of those, the ones the request's words opened, sorted: none in teacher mode.                                                                                                                                                                                                                                                      |
| `teacher.branchGroups`      | The ones the design branches the request names opened (an `@` mention of a branch), sorted.                                                                                                                                                                                                                                       |
| `teacher.viewGroups`        | The ones the editor view a whole-site request comes from opened, sorted: `seo` from the SEO view, `collection_entries` with a post open, `collection_layouts` with a collection layout open.                                                                                                                                      |
| `teacher.requestedGroups`   | The ones the run's `request_tools` calls opened, with the groups they bring, sorted.                                                                                                                                                                                                                                              |
| `teacher.initialMenu`       | The groups `request_tools` offered on the run's first recorded request, in its order: what the run could choose from (empty when it offered none).                                                                                                                                                                                |
| `teacher.initialGroupTools` | The tool names each group on that first menu would add or change, including the effects of any groups it opens with it. |
| `teacher.toolsDigest`       | `sha256:` and the SHA-256 of the canonical JSON (object keys sorted) of each offered tool's `[name, description, parameters]`, in the order `request.tools` (the teacher's tools) lists them: the tools as Builder made the request, before a provider's adapter wrote them in its own form, and before the line's key redaction. |

A request refused for its pictures is recorded too, with both system messages, though nothing reached the frontier
model: its `response` carries the refusal as its `error`. Every other line, and every request of a run without teacher
mode, is as described above.

API keys never appear in a file. The requests carry no keys or headers, and every line has anything that looks like an
OpenAI or Anthropic key removed. Text you type yourself is recorded as you typed it, so do not paste other secrets into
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
Builder decodes that layer once for training. Tool results stay text.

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
| `trajectories.jsonl`    | One record per clean run as a single conversation: `messages` (every message once, from the first step's student system message), `turns` (the assistant messages the run's own steps wrote, each with its step, its repair reasons, its system message and tools as indexes into `systems` and `toolSets`, and the earlier messages it was sent in other words in `overrides`), so a pipeline trains the listed turns alone without repeating each step's history.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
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

A run is clean, and gets a router example and a trajectory, when none of the reasons above left out the run or any of
its teacher requests, except a provider error a later request of the same step retried, which left nothing in the
conversation. The steps of a
run that is not clean are still exported one by one where they pass. A clean run still gets no router example when the
author sent it more words while it worked, its first request does not hold its message as the app wraps it, or it used a
tool that neither its first tools nor a group of its first menu provides; and no trajectory when a later request does
not carry the conversation before it as it was, but for the words of a message the app wrote (its editor context, a
result it shortened): a reply changed, or an earlier chat folded into a summary. The summary counts both, and the runs left out of each by reason.

An undo or redo asked of the assistant in a later chat, rather than from the toolbar or History, is not recorded against
the run it undid, so a recording can show a run as kept that a later chat took back.
