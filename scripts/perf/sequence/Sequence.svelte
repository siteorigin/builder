<!--
  The benchmark's code component (#5053): three cards brought in by one seekable sequence, with play, pause and a seek
  slider. The engine is a prop (waapi-sequence.js, anime-sequence.js or none-sequence.js), so both engines run in the
  same component. The sequence exists only while the visitor has not asked for reduced motion: asking for it mid-play
  ends the sequence and shows the cards as written, and asking to have motion back makes a new one. Unmounting ends it
  the same way and stops listening.
-->
<script>
  import { STEPS } from './timing.js';

  let { createSequence } = $props();
  let targets = $state([]);
  let sequence = $state(null);
  let position = $state(0);

  $effect(() => {
    const media = matchMedia('(prefers-reduced-motion: no-preference)');
    let current = null;
    const update = () => {
      current?.cancel();
      current = media.matches ? createSequence(targets, STEPS) : null;
      sequence = current;
      position = 0;
    };
    update();
    media.addEventListener('change', update);
    return () => {
      media.removeEventListener('change', update);
      current?.cancel();
      sequence = null;
    };
  });

  // The slider shows where a pause left the sequence, so a keyboard nudge moves on from there.
  const pause = () => {
    sequence?.pause();
    position = sequence?.currentTime ?? 0;
  };

  const seek = (event) => {
    position = Number(event.currentTarget.value);
    sequence?.pause();
    sequence?.seek(position);
  };
</script>

<div class="sequence">
  {#each STEPS as step, i (step.name)}
    <div class="card" data-step={step.name} bind:this={targets[i]}>{step.name}</div>
  {/each}
  <div class="controls">
    <button type="button" data-play disabled={!sequence} onclick={() => sequence?.play()}>Play</button>
    <button type="button" data-pause disabled={!sequence} onclick={pause}>Pause</button>
    <input type="range" data-seek min="0" max={sequence?.duration ?? 0} value={position} disabled={!sequence} oninput={seek} aria-label="Position" />
  </div>
</div>

<style>
  .sequence { display: flex; flex-wrap: wrap; gap: 16px; }
  .card { width: 120px; height: 80px; background: #2563eb; color: white; }
  .controls { flex-basis: 100%; }
</style>
