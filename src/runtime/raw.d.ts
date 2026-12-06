declare module '*?raw' {
  const s: string;
  export default s;
}
/** A browser script bundled with every module it imports, as one ES module's text (scripts/browser-bundle.ts). */
declare module '*?bundle' {
  const s: string;
  export default s;
}
