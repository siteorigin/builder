/**
 * The size baseline (#5053): the same controller with no motion at all, so a bundle with it holds the component and
 * Svelte's runtime and nothing that animates. An engine's marginal bytes are its bundle less this one.
 */
export function createSequence() {
  return { duration: 0, currentTime: 0, playing: false, play() {}, pause() {}, seek() {}, retarget() {}, cancel() {} };
}
