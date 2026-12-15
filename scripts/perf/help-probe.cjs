/**
 * Counts each read of a Help file in the isolate it is loaded in (help-child.ts, its `checks` run): `--require`d by a
 * task thread, with the shared counters as its `workerData`, or by the main isolate, which calls `count` itself. The
 * app reads Help with `readFile` of `node:fs/promises` alone.
 */
const fs = require('node:fs/promises');
const { syncBuiltinESMExports } = require('node:module');
const { basename } = require('node:path');
const { isMainThread, workerData } = require('node:worker_threads');

function count(reads, files) {
  const { readFile } = fs;
  fs.readFile = (path, ...rest) => {
    const at = files.indexOf(basename(String(path)));
    if (at >= 0) Atomics.add(reads, at, 1);
    return readFile(path, ...rest);
  };
  syncBuiltinESMExports();
}

if (!isMainThread) count(new Int32Array(workerData.reads), workerData.files);
module.exports = { count };
