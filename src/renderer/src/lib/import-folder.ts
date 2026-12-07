const segments = (path: string) => (/^([A-Za-z]:)?\\|^\\\\/.test(path) ? path.split(/[\\/]/) : path.split('/')).filter(Boolean);
const folders = (path: string) => segments(path).slice(0, -1);
const fileName = (path: string) => (segments(path).pop() ?? '').toLowerCase();

/**
 * The folder each file comes from, as its last two folders ("Trips/Shoreline"), the thing that tells same-named, same-sized
 * photos apart (#1699). Files of the same name whose labels would read the same get more of their path until they
 * differ; files of different names, or in the same folder, keep two, so a batch from one folder never climbs to its root.
 */
export function fromFolders(paths: string[]): string[] {
  const parts = paths.map(folders);
  const names = paths.map(fileName);
  const depth = paths.map(() => 2);
  const label = (i: number) => parts[i].slice(-depth[i]).join('/');
  for (let round = 0; round < 64; round++) {
    let grown = false;
    const seen = new Map<string, number[]>();
    paths.forEach((_, i) => {
      const key = `${names[i]}\u0000${label(i)}`;
      seen.set(key, [...(seen.get(key) ?? []), i]);
    });
    for (const group of seen.values()) {
      // The same file chosen twice, or two in one folder, reads the same however much of the path is shown.
      if (group.length < 2 || new Set(group.map((i) => parts[i].join('/'))).size < 2) continue;
      for (const i of group)
        if (depth[i] < parts[i].length) {
          depth[i]++;
          grown = true;
        }
    }
    if (!grown) break;
  }
  return paths.map((_, i) => label(i));
}
