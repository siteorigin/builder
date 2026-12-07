/**
 * Code intelligence worker (Electron utility process, #4627): answers the code workspace's questions about a project's
 * own JavaScript and TypeScript with a TypeScript language service (service.ts), so building a project's graph and
 * checking its files never holds up the editor's main process. Started on demand by client.ts, one at a time.
 *
 * The TypeScript it runs is SiteOrigin Builder's own, imported here from the app's packages: nothing is ever loaded from
 * the project, whose folder is only read.
 */
import ts from 'typescript';
import type { CodeIntelRequest, CodeIntelWorkerReply } from './protocol';
import { createCodeIntelService } from './service';

const port = (
  process as unknown as {
    parentPort: {
      on: (e: 'message', cb: (ev: { data: CodeIntelRequest }) => void) => void;
      postMessage: (m: CodeIntelWorkerReply) => void;
    };
  }
).parentPort;

/** The request being answered: the one a graph being built is for. */
let answering = 0;

// A packaged app keeps TypeScript's standard library among its resources (process.ts): the archive leaves it out.
const service = createCodeIntelService(ts, {
  libDir: process.env.SITEORIGIN_TS_LIB || undefined,
  // Sent at once, while this process is still busy building: the main process gives the answer more time.
  onBuild: () => port.postMessage({ id: answering, building: true })
});

port.on('message', ({ data }) => {
  answering = data.id;
  let reply: CodeIntelWorkerReply;
  try {
    reply = { id: data.id, ok: true, answer: service.answer(data.project, data.query) };
  } catch (e) {
    // A language service that failed may be left in a state that fails again: the next question builds the graph afresh.
    service.invalidate();
    reply = { id: data.id, ok: false, message: e instanceof Error ? e.message : String(e) };
  }
  port.postMessage(reply);
});
