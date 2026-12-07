/**
 * The dictation engine's utility process (#4535; process.ts starts it, engine.ts is the engine). It loads sherpa-onnx's
 * native module and says whether it could: `ready`, or `failed` with why, so a computer the engine cannot run on is
 * told so before anyone speaks. Audio and words stay in this process and the app's own: nothing is written or sent.
 */
import { DictationEngine, type EngineReply, type EngineRequest, type SherpaLike } from './engine';

const port = (
  process as unknown as {
    parentPort: { on: (e: 'message', cb: (ev: { data: EngineRequest }) => void) => void; postMessage: (m: EngineReply) => void };
  }
).parentPort;
const post = (m: EngineReply) => port.postMessage(m);

let engine: DictationEngine | null = null;
port.on('message', ({ data: m }) => {
  if (!engine) return;
  if (m.type === 'start') engine.start(m);
  else if (m.type === 'audio') engine.audio(m.session, m.samples);
  else if (m.type === 'finish') void engine.finish(m.session);
  else if (m.type === 'discard') engine.discard(m.session);
});

try {
  const sherpa = (await import('sherpa-onnx-node')).default as SherpaLike;
  engine = new DictationEngine(sherpa, (event) => post({ type: 'event', event }));
  post({ type: 'ready' });
} catch (e) {
  post({ type: 'failed', message: e instanceof Error ? e.message.split('\n')[0]! : String(e) });
}
