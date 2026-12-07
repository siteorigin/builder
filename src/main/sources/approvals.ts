/**
 * Which settings of a source the user has approved to sign in with their secrets: what Save in Connect external source
 * tested and saved, kept in a file of the user's own (`userData/source-approvals.json`), never the project's. A
 * source's settings travel with the project and can be changed outside the app (a collaborator's commit, a hand edit):
 * settings no one approved here, an address that takes the user's secret somewhere else, never sign in with it.
 *
 * What is approved is what decides where and how a secret is sent: the kind of source, its settings and its converter.
 * Its name, mapping and removal policy may change outside the app without asking again.
 *
 * Kept by project and by the folder it is in, as its secrets are (secrets.ts): settings approved in a copy of the
 * project in another folder never sign in with the original's secrets (#1543).
 */
import { promises as fs } from 'node:fs';
import { isAbsolute } from 'node:path';
import type { SourceDoc } from '@shared/types';
import { sourceFingerprint, writeSecretName } from '@shared/sources';
import { atomicWrite } from '../project/fsutil';

/** Approved fingerprints by project ID, then the project's folder (canonical), then source ID, newest first. */
type ApprovalFile = Record<string, Record<string, Record<string, string[]>>>;

/** How many approved versions of a source's settings are kept, so an undo of a change to them still signs in. */
const KEPT = 20;

/** The part of a source's settings that decides where and how its secrets are sent. */
export function sendingFingerprint(source: SourceDoc): string {
  return sourceFingerprint({
    adapter: source.adapter,
    config: source.config,
    converter: source.converter?.code ?? null
  } as unknown as SourceDoc);
}

/**
 * The part of a source's settings that decides what editing its drafts (#4651) changes, and where: what decides where
 * its secrets are sent, and which collection's details its mapping reads from which of a document's fields. A mapping
 * changed outside the app (`title` read from `internalNotes`) would point a field the author edits at another one.
 */
export function writingFingerprint(source: SourceDoc): string {
  return `write:${sourceFingerprint({
    adapter: source.adapter,
    config: source.config,
    converter: source.converter?.code ?? null,
    mapping: source.mapping ?? null,
    collectionId: source.collectionId
  } as unknown as SourceDoc)}`;
}

/**
 * What an approval covers: signing in to read (`read`), or also editing drafts (`write`, #4651), which only the author's
 * own Save approves.
 */
export interface ApprovalScope {
  write?: boolean;
}

/** The approvals of the projects in one folder. */
export interface ApprovalStore {
  /**
   * Approve `source`'s settings, as they are, for project `projectId` in this folder: to read, and with `write` to edit
   * drafts too, which also keeps the secret it edits them with as one no read sends (writeSecrets).
   */
  approve(projectId: string, source: SourceDoc, scope?: ApprovalScope): Promise<void>;
  /** Whether `source`'s settings, as they are, were approved for project `projectId` in this folder: to read, or with `write` to edit drafts. */
  approved(projectId: string, source: SourceDoc, scope?: ApprovalScope): Promise<boolean>;
  /**
   * The secrets project `projectId` in this folder was ever approved to edit drafts with (#4651), by name: no read of any
   * of its sources sends one, even once no source edits with it any more, so a token that can change documents is never
   * turned into one that reads by naming it elsewhere.
   */
  writeSecrets(projectId: string): Promise<string[]>;
}

/** The user's approval file: the approvals of the projects in folder `dir` (canonical, as the project was opened). */
export interface ApprovalFileStore {
  in(dir: string): ApprovalStore;
}

const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

/** Where a folder's approvals keep the secrets it edits drafts with: a key no source's ID can be (they are lowercase names). */
const WRITE_SECRETS = '$writeSecrets';

/** The most secrets kept as ones that edit drafts. */
const KEPT_WRITE_SECRETS = 50;

export function createApprovalStore(file: () => string): ApprovalFileStore {
  let writes: Promise<unknown> = Promise.resolve();
  /** The file as stored; one that cannot be read or is damaged approves nothing, and is written afresh by the next approval. */
  const read = async (): Promise<ApprovalFile> => {
    try {
      const parsed = JSON.parse(await fs.readFile(file(), 'utf8')) as unknown;
      const folder = (f: unknown) =>
        isRecord(f) && Object.values(f).every((l) => Array.isArray(l) && l.every((fp) => typeof fp === 'string'));
      if (
        isRecord(parsed) &&
        Object.entries(parsed).every(
          ([id, p]) => id !== '' && isRecord(p) && Object.entries(p).every(([dir, f]) => isAbsolute(dir) && folder(f))
        )
      )
        return parsed as ApprovalFile;
    } catch {
      // None.
    }
    return {};
  };
  const of = (all: ApprovalFile, projectId: string, dir: string): Record<string, string[]> => {
    const folders = Object.hasOwn(all, projectId) ? all[projectId] : {};
    return Object.hasOwn(folders, dir) ? folders[dir] : {};
  };
  return {
    in(dir) {
      return {
        approve(projectId, source, scope = {}) {
          if (!projectId || !isAbsolute(dir)) return Promise.reject(new Error('An approval belongs to a project’s folder.'));
          const fps = [...(scope.write ? [writingFingerprint(source)] : []), sendingFingerprint(source)];
          const secret = scope.write ? writeSecretName(source) : null;
          const write = writes.then(async () => {
            const all = await read();
            const mine = of(all, projectId, dir);
            const had = Object.hasOwn(mine, source.id) ? mine[source.id] : [];
            const marked = Object.hasOwn(mine, WRITE_SECRETS) ? mine[WRITE_SECRETS] : [];
            all[projectId] = {
              ...(Object.hasOwn(all, projectId) ? all[projectId] : {}),
              [dir]: {
                ...mine,
                [source.id]: [...fps, ...had.filter((f) => !fps.includes(f))].slice(0, KEPT),
                ...(secret !== null
                  ? { [WRITE_SECRETS]: [secret, ...marked.filter((n) => n !== secret)].slice(0, KEPT_WRITE_SECRETS) }
                  : {})
              }
            };
            await atomicWrite(file(), JSON.stringify(all), { mode: 0o600 });
          });
          writes = write.catch(() => undefined);
          return write;
        },
        async approved(projectId, source, scope = {}) {
          await writes.catch(() => undefined);
          const mine = of(await read(), projectId, dir);
          return (Object.hasOwn(mine, source.id) ? mine[source.id] : []).includes(
            scope.write ? writingFingerprint(source) : sendingFingerprint(source)
          );
        },
        async writeSecrets(projectId) {
          await writes.catch(() => undefined);
          const mine = of(await read(), projectId, dir);
          return Object.hasOwn(mine, WRITE_SECRETS) ? [...mine[WRITE_SECRETS]] : [];
        }
      };
    }
  };
}
