/** Types for build/fuses.cjs, which the packaging hook, the release checks and the tests share. */
export type FuseName =
  | 'RunAsNode'
  | 'EnableCookieEncryption'
  | 'EnableNodeOptionsEnvironmentVariable'
  | 'EnableNodeCliInspectArguments'
  | 'EnableEmbeddedAsarIntegrityValidation'
  | 'OnlyLoadAppFromAsar'
  | 'LoadBrowserProcessSpecificV8Snapshot'
  | 'GrantFileProtocolExtraPrivileges';
export type Fuses = Partial<Record<FuseName, boolean>>;
/** A fuse wire as @electron/fuses' getCurrentFuseWire reads it: the version, then each fuse's byte by its index. */
export type FuseWire = { version: string } & Record<number, number>;
export declare const FUSES: Fuses;
export declare function fuseConfig(fuses?: Fuses): { version: string } & Record<number, boolean>;
export declare function fuseMismatches(wire: FuseWire, fuses?: Fuses): string[];
export declare function asarHeaderHash(archive: string): string;
export declare function packagedProblems(
  binary: string,
  platform: NodeJS.Platform,
  options?: { fuses?: Fuses; integrity?: boolean }
): Promise<string[]>;
