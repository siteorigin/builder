/** Types for build/starter-toolchain.cjs, which the packaging hook and the unit tests share. */
type Locked = {
  version?: string;
  os?: string[] | string;
  cpu?: string[] | string;
  libc?: string[] | string;
  optional?: boolean;
  devOptional?: boolean;
  link?: boolean;
};
type Lock = { packages?: Record<string, Locked> };
export const TOOLCHAIN_DIR: string;
export const LINUX_LIBC: string;
export function cpusFor(arch: string): string[];
export function installArgs(opts: { platform: string; cpu: string; cache: string }): string[];
export function allows(list: string[] | string | undefined, value: string): boolean;
export function fits(pkg: Locked, platform: string, cpu: string): boolean;
export function nativesFor(lock: Lock, platform: string, cpus: string[]): string[];
export function hasNativeFile(dir: string): boolean;
export function treeProblems(dir: string, lock: Lock, platform: string, cpus: string[]): string[];
export function mergeTree(from: string, into: string): string[];
export function treeSize(dir: string): { bytes: number; files: number };
export function installToolchain(opts: {
  npmCli: string;
  starter: string;
  dest: string;
  platform: string;
  arch: string;
  run?: (args: string[], cwd: string) => void;
}): { packages: string[]; size: { bytes: number; files: number } };
