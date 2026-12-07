declare module '*.css';
declare module '*.webp' {
  const src: string;
  export default src;
}
/** A module built as one of the editor's worker scripts, by its address (an audio worklet's module, lib/dictation). */
declare module '*?worker&url' {
  const url: string;
  export default url;
}
