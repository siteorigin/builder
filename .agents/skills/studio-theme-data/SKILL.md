---
name: studio-theme-data
description: Inspect, refresh, retire and verify the private SiteOrigin Studio Theme-authoring training corpus from builder-themes, including component references, site kits, pages, posts, collections, Markdown folders and offline Studio tool replays. Use for a catalogue update or a training handoff.
---

# Studio theme training data

Use the separate `teacher-data` procedure for recording live Studio sessions. This procedure builds a private derivative of the theme authors' work. Keep it out of Git. The public worktree contains this guide alone.

1. Locate the training root specified by the owner. A local Studio checkout may record it in `.tmp/teacher-storage`. Use the **Theme-authoring** directory inside it. Read its README and the sibling Training-handoff guide. Preserve the entire tree, including the private `.state` receipts. Use the matching clean builder-themes checkout, pinned Studio submodule, and clean Studio checkout with dependencies installed. Never read user projects, open a window, change the source themes or hand-edit recorded outcomes.
2. Set `THEMES` to the absolute builder-themes path and `STUDIO` to the absolute Studio worktree path. Run from Theme-authoring. Verify the prior snapshot first, if present. For an authorized retirement use `policy.json` and stable IDs from the inventory. A removed upstream registration disappears at the next full publication. Keep the held-out themes in `evaluation.json` consistent between experiments.
3. Inspect coverage and re-run the offline build, validation and real tool dispatch.

```sh
python3 -B tools/corpus.py verify
python3 -B tools/corpus.py status --source "$THEMES"
python3 -B tools/test_corpus.py --source "$THEMES"
python3 -B tools/bridge.py replay --source "$THEMES" --studio "$STUDIO"
python3 -B tools/corpus.py status --source "$THEMES" --studio "$STUDIO"
```

Read `reports/status.csv`, including dependency removals and unmatched policy IDs. A partial retirement suppresses editor replays that can see that theme's catalogue. Inspect the survivors and their references. If a changed validator or API causes new failures, investigate and test it before publication. Keep restrictions on project code intact.

4. Use an authorized cumulative dollar ceiling, including past usage in this folder. The preview is free. The paid CLI requires the same preview again after any queue, script, cost or source change. DeepSeek writes the natural customer requests and reviews them. Leave the writing, reviews and any corrective attempts to the pipeline. Never provide target wording or edit an approval. Use only the Fireworks key in the environment. Keep its value out of files and logs.

```sh
python3 -B tools/generate.py --source "$THEMES" --studio "$STUDIO" --track all --rounds 7 --jobs 8 --total-usd "$CEILING"
```

Inspect the counts and `.state/plan.json`. For authorized paid work with outstanding items, repeat the **identical** command with `--live` appended. A preview with zero selected items may mean a retry ceiling. Recheck status before publishing. Inspect unresolved issues and adjust the general evidence or guide when needed. Never rerun an unchanged accepted item.

5. Check actual requests, supplied facts and results for each changed task family. Verify references favor installed, placed and customized siblings, folder pages have their own copy, images and links, and archive and detail bindings read the right collection. Confirm tool names, arguments, returned IDs, prompts and losses match the current student. Run the repeat check for a changed replay implementation.

```sh
python3 -B tools/bridge.py repeat --source "$THEMES" --studio "$STUDIO"
python3 -B tools/corpus.py publish --source "$THEMES" --studio "$STUDIO"
python3 -B tools/corpus.py verify
python3 -B tools/corpus.py status --source "$THEMES" --studio "$STUDIO"
python3 -B tools/stream.py --lane editor --split train --check-only
python3 -B tools/stream.py --lane authoring --split eval --check-only
```

6. Check `current/exceptions.jsonl`, validation warnings, no pending IDs, the new release fingerprint, counts and spend. Refresh the handoff report and token audit. The trainer reads only the active releases using their supplied loaders. Loss belongs on the final assistant response in each expanded example. Keep source authoring separate from editor dispatch and Welcome. Exclude raw receipts, rejected responses, reasons, proof and metadata from model inputs.

7. If needed, run `python3 -B tools/bridge.py clean --keep-current --source "$THEMES" --studio "$STUDIO"` to remove obsolete build caches after verification. Omit `--keep-current` only to rebuild the entire cache. To permanently remove private receipts of retired IDs, first run `corpus.py prune` with both checkout paths before cleaning, inspect `.state/retire-plan.json`, and only if authorized repeat the same preview with `--apply`. Ordinary refreshes need no receipt deletion. Record changes in the training folder. Commit only application code, tests and this skill in Studio.
