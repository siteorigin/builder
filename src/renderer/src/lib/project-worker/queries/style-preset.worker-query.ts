import { previewStylePreset } from '@engine/style-preset';
import { answers } from '../protocol';
import { reviewStylePreset } from './style-preset';

export default answers(reviewStylePreset, function* ({ styles, update }, { state }) {
  // One piece of work the engine does whole; a change or a cancel that came first is taken before it starts.
  yield;
  return previewStylePreset(state, styles, update);
});
