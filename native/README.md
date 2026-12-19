# Offline editor builds

The Studio editor can load three text-only Qwen3.5 previews. Each runs on the user's computer in a subprocess with a private pipe. The native helpers have no server, editor access or tool execution loop. Studio owns tokenization, the prompt, tool definitions, call validation, execution and Undo. Welcome, dictation, image descriptions and compatible model servers are separate.

The weights, native builds, tokens and release credentials stay out of Git. The desktop app ships a reviewed [file list](../src/main/editor-models/release.json) with full SHA-256 digests. A new file at the download origin cannot change which code Studio runs. Each cold start verifies the files and rejects extra libraries.

## Preview behavior

Studio recommends 4B with at least 24 GiB of total memory and 8 GiB available. The next recommendation is 2B with at least 11 GiB of total memory and 4 GiB available. Otherwise it recommends 0.8B with at least 6 GiB total and 2 GiB available. Below those thresholds it warns about memory pressure. The recommendation leaves the author's choice intact. The download size measures disk space. Generation also uses memory for the engine, token history and temporary buffers.

After a restart, the selected model stays on standby until the first request. **Free memory** releases it without removing its files or changing the selected size. Studio also releases an idle model after three minutes in Balanced or Fast, after one minute in Compact, or after 15 seconds when less than 2 GiB was available at the end of a request.

**Advanced model options** lets the author set a target for model memory. The target guides recommendations and the automatic buffer choice. It does not reserve memory, enforce a process limit or switch the active model. The estimate includes the weights and an allowance for runtime memory. In Automatic, a smaller buffer also takes effect below 11 GiB total or 4 GiB available. Each native engine keeps the 24,576-token context. The Compact, Balanced and Fast presets process prompts in chunks of 128, 256 or 2,048 tokens on Metal, or micro-batches of 128, 256 or 512 tokens for GGUF. A manual buffer choice overrides Automatic.

Use the selected text or style tools for a first test. Confirm the target on the canvas and try Undo. Then try a change on the whole page, for example moving one existing section. A successful model load does not prove a correct edit. Check the saved document as well as the answer. Local section and list item removals can leave an edit waiting for the author's confirmation.

For offline trials leave design advice off. A user who chooses a design adviser must still review an individual question and the proposed files before sending them. Never enable that path for an offline benchmark. A local model failing to start or running out of context does not authorize a hosted retry.

## Building helpers

Build from a clean copy of each source directory in a fresh scratch folder under `.tmp/`. Avoid local paths in binaries. Inspect the artifacts and dependencies, review the notices, and sign the final bytes before hashing. These builds are for development. A production release still needs its platform code signing, notarization where applicable and packaged testing.

### Apple silicon

Use Xcode with Swift 6.2 and Metal tools. Keep the package resolution in [editor-mlx](editor-mlx/Package.resolved). Run the following in the scratch copy of `editor-mlx`.

```sh
xcodebuild -scheme StudioEditor -configuration Release \
  -destination 'platform=macOS,arch=arm64' -jobs 3 \
  -clonedSourcePackagesDirPath "$PWD/packages" -derivedDataPath "$PWD/build" \
  CODE_SIGNING_ALLOWED=NO "OTHER_CPLUSPLUSFLAGS=\$(inherited) -ffile-prefix-map=$PWD=/studio" build
mkdir engine
cp build/Build/Products/Release/studio-mlx \
   build/Build/Products/Release/mlx-swift_Cmlx.bundle/Contents/Resources/default.metallib engine/
strip -S -x engine/studio-mlx
codesign --force --timestamp=none --sign - engine/studio-mlx
codesign --verify --strict engine/studio-mlx
otool -L engine/studio-mlx
```

Include both files. This helper uses the [MLX Swift language model library](https://github.com/ml-explore/mlx-swift-lm) with affine weights, 6-bit by default. Smaller variants may keep selected layers at a higher precision. Test the copied helper apart from Xcode's build tree. The above uses an ad hoc signature for development.

### Windows and Linux

Both helpers use the same GGUF files (Q6_K by default) and the same [llama.cpp b11429 sources](https://codeload.github.com/ggml-org/llama.cpp/tar.gz/d81235049384534c167caea52b85a694f6103d14) saved as `llama.cpp.tar.gz`. Each script checks the download before extracting. Run from a new scratch directory for each build.

* On x64 Windows, also save the matching [Vulkan archive](https://github.com/ggml-org/llama.cpp/releases/download/b11429/llama-b11429-bin-win-vulkan-x64.zip) as `win-vk.zip`. Run [build-windows.ps1](editor-gguf/build-windows.ps1) in an x64 Visual Studio developer shell and use `editor-build/engine`. Test both automatic GPU selection and `--cpu`. Vulkan prefers the discrete GPU with the most available memory and leaves a 1 GiB allowance for buffers and the desktop. If the weights exceed the remaining budget, it can put some layers on the GPU and keep the rest on the CPU. If the budget covers less than half the weights, Studio uses the CPU. A driver failure can retry the same inference once on CPU before any reply reaches Studio.
* On x64 Linux, run [build-linux.sh](editor-gguf/build-linux.sh) with Bash, CMake, GNU tools and a C++17 compiler. Use `engine/`. Build against the oldest supported glibc and libstdc++ and check each shared object with `readelf --version-info`. The preview targets a glibc 2.34 baseline. Test on a clean machine without any llama.cpp installation. This release uses CPU inference.

Each helper announces the backend and 24,576-token window, reads one JSON line with an integer request ID, prompt token IDs and a generation limit up to 1,024, and returns the same ID, output tokens and a stop reason. A stopped or malformed generation cannot yield an edit. The application releases idle model memory. A direct CPU tool call can leave its context in memory for the next request. Studio sends `toolContext` as `start` or `continue`, with continuation allowed only for the immediately preceding tool result with the matching call ID. The helper checks every token of the previous prompt and call, the following end marker and the current position before processing the new input. A mismatch starts a fresh context. Thinking, GPU calls and requests without tools always start fresh. Pending tool state shortens the idle timeout to at most 15 seconds. No cache is written to disk.

## Preparing a preview release

Make one new staging folder per release. Use conservative lowercase IDs and a unique release name. Set each capability only for weights taught and checked on the matching tool menu. The helper and tokenizer are pinned together with the model. The staging folder has the following layout.

```text
versions.json
shared/tokenizer.json
shared/NOTICES.txt
darwin-arm64/         files from the MLX build
win32-x64/            files from the Windows build
linux-x64/            files from the Linux build
local-0.8b/           config.json, model.safetensors, model.gguf
local-2b/             config.json, model.safetensors, model.gguf
local-4b/             config.json, model.safetensors, model.gguf
local-2b-q4/          config.json, model.safetensors (optional MLX)
local-2b-q5/          model.gguf (optional GGUF)
local-2b-q8/          config.json, model.safetensors, model.gguf (optional)
```

Use this structure for `versions.json`, with new release and model IDs. Each size needs the standard q6 files for both engines. List additional precision options only where the files have passed verification. Suffix the directory with the precision for those options. Studio checks and stores each download separately. The buffer setting never creates another copy.

```json
{
  "release": "qwen35-studio-example",
  "local-0.8b": {
    "version": "small-example",
    "sectionEdits": true,
    "sectionInserts": true,
    "pageEvidence": true,
    "precisions": {
      "mlx": [
        "q6"
      ],
      "gguf": [
        "q6"
      ]
    }
  },
  "local-2b": {
    "version": "medium-example",
    "sectionEdits": true,
    "sectionInserts": true,
    "pageEvidence": true,
    "precisions": {
      "mlx": [
        "q6",
        "q4",
        "q8"
      ],
      "gguf": [
        "q6",
        "q5",
        "q8"
      ]
    }
  },
  "local-4b": {
    "version": "large-example",
    "sectionEdits": true,
    "sectionInserts": true,
    "pageEvidence": true,
    "precisions": {
      "mlx": [
        "q6"
      ],
      "gguf": [
        "q6"
      ]
    }
  }
}
```

Set these flags from the chosen checkpoint's evaluated tool profile. In particular, `sectionInserts` needs `sectionEdits`. Use the same compact prompt for evaluation and inference. Verify the tokenizer matches all three models and the tokenizer digest in Studio. Use only the merged, text-only artifacts. Include the upstream [0.8B](https://huggingface.co/Qwen/Qwen3.5-0.8B), [2B](https://huggingface.co/Qwen/Qwen3.5-2B) and [4B](https://huggingface.co/Qwen/Qwen3.5-4B) notices, the changes to the weights, and the notices for all libraries and redistributables, including MLX, Swift Numerics, llama.cpp, JSON and LLVM OpenMP.

From the repository root, with `STAGE` pointing to the folder, run these steps one at a time. Review the manifest before uploading. Publication and verification require read access to the private preview. Only the publisher needs the Wrangler account with write access to the model bucket.

```sh
node scripts/models/release.mjs prepare "$STAGE"
node scripts/models/release.mjs publish "$STAGE"
node scripts/models/release.mjs verify "$STAGE"
cp "$STAGE/release.json" src/main/editor-models/release.json
```

The publisher checks the prepared file list on each invocation. It reuses existing content-addressed 64 MiB parts and writes the release manifest last. Use `stage "$STAGE" linux-x64` for a partial upload without publishing a manifest. Verification reads every byte through the download endpoint. R2 holds every version under `v1/releases/<id>.json` and `v1/blobs/<sha256>`. Retain the referenced parts for every version in use.

The [Worker](../scripts/models/download-worker.mjs) only serves GET and HEAD requests for those paths. It supports a single open-ended byte range for resume. Keep the bucket private. Set the Worker secret `MODEL_PREVIEW_KEY` using Wrangler's secret input. The publisher and an unpackaged development checkout read a matching random 32-byte lowercase hex grant from `.tmp/editor-preview-key` with mode 0600. A preview build can use `SITEORIGIN_MODEL_DOWNLOAD_KEY`. Never add the key to a package, command argument, renderer, repository or log. Existing downloads work without it.

## Verifying the app

Build Studio, open **Offline editor** on Welcome or in **App settings** under **AI assistant** or **Downloads**, download one size and choose **Use for new chats**. Select page text and ask for a change. Check the saved field and Undo. Existing conversations keep their model. Removing the default leaves those chats waiting until a model is chosen or installed again.

Run the real headless test in a scratch profile after `npm run build`. Choose one of the following. The first copies all three installed models. The second requires preview access, pauses and resumes real downloads, then tests an offline restart. Both require sufficient temporary disk space for two copies during setup.

```sh
SITEORIGIN_TEST_MODEL_ROOT="$INSTALL" node tests/e2e/editor-models.mjs
SITEORIGIN_TEST_MODEL_DOWNLOADS=1 node tests/e2e/editor-models.mjs
```

To exercise an upgrade, a damaged block and a complete reinstall, also set `SITEORIGIN_TEST_MODEL_RECOVERY=1` on the download test. It changes only the copies in its disposable profile and downloads the smaller model a second time. The update path verifies files against the new release, reuses matching files and removes the superseded revision after the new one passes verification.

The default test suite never fetches weights. Run the tokenizer vectors with `STUDIO_TEST_TOKENIZER_JSON="$STAGE/shared/tokenizer.json" npx vitest run tests/unit/qwen35-wire.test.ts`. Use the normal unit tests for corrupt files, interrupted transfers, CPU retry, prompt rendering and selection. A successful installation test measures that path through the app. Evaluate user outcomes on separate projects and requests before promoting a model.
