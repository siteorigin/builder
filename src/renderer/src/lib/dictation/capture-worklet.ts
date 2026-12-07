/**
 * The microphone's audio for on-device dictation (#4535), on the audio thread: mixed to mono, brought to 16 kHz when the
 * audio context runs at another rate, and posted in batches of 2,048 samples (128 ms) with their level, so the editor
 * never handles the audio sample by sample. Built as one of the editor's worker scripts (shared/editor-workers.ts),
 * which a worklet module is to the build, and served from the editor's origin under its policy.
 */

// A module, so the audio worklet's own globals declared here stay its own.
export {};

// The audio worklet's own scope, which the DOM's types leave out.
declare const sampleRate: number;
declare class AudioWorkletProcessor {
  readonly port: MessagePort;
}
declare function registerProcessor(name: string, processor: new () => AudioWorkletProcessor): void;

const TARGET_RATE = 16_000;
const BATCH = 2048;

class DictationCapture extends AudioWorkletProcessor {
  private batch = new Float32Array(BATCH);
  private filled = 0;
  /** Input samples to each output sample, and the averaging that brings the rate down (none at 16 kHz). */
  private readonly step = sampleRate / TARGET_RATE;
  private phase = 0;
  private sum = 0;
  private count = 0;

  constructor() {
    super();
    // Stopping: what is held is sent now, marked as the last.
    this.port.onmessage = () => this.send(true);
  }

  process(inputs: Float32Array[][]): boolean {
    const channels = inputs[0];
    if (!channels?.length) return true;
    const frames = channels[0]!.length;
    for (let i = 0; i < frames; i++) {
      let v = 0;
      for (const c of channels) v += c[i]!;
      v /= channels.length;
      if (this.step === 1) this.push(v);
      else {
        this.sum += v;
        this.count++;
        if (++this.phase >= this.step) {
          this.phase -= this.step;
          this.push(this.sum / this.count);
          this.sum = 0;
          this.count = 0;
        }
      }
    }
    return true;
  }

  private push(v: number) {
    this.batch[this.filled++] = v;
    if (this.filled === BATCH) this.send(false);
  }

  private send(last: boolean) {
    const samples = this.batch.slice(0, this.filled);
    let sum = 0;
    for (const v of samples) sum += v * v;
    const level = samples.length ? Math.sqrt(sum / samples.length) : 0;
    this.port.postMessage({ samples, level, last }, [samples.buffer]);
    this.filled = 0;
  }
}

registerProcessor('dictation-capture', DictationCapture);
