/**
 * The project CLI's commands (#4576), as data: each one's name, what it takes (a Zod object, so a caller other than the
 * terminal, such as the stdio MCP server in mcp.ts, can offer the same commands from this table), whether it writes, and what it
 * does. Every write goes through `edit`: planned on the project as read, checked by the app's own pipeline and save
 * gate, and written only with `apply`, as one transaction under the project's lock.
 */
import { resolve } from 'node:path';
import { z } from 'zod';
import type { ProjectState } from '@shared/types';
import type { Diagnostic } from '@shared/api';
import { OPERATION_SCHEMAS, type OperationType } from '@shared/ops';
import { validateState } from '@pipeline/validate';
import { CliError, EXIT, okEnvelope, type Envelope, type WriteResult } from './envelope';
import {
  appOnlyOperations,
  cliThemeProblem,
  parseOperations,
  planOperations,
  readSnapshot,
  removesSomething,
  requireProject,
  summarize,
  type FileChange
} from './plan';
import { withProjectLock } from './lock';
import { checkUnchanged, commit, planUndo, popEntry, pushEntry, recover, refuseAppPending, refusePending, sameUndo } from './transaction';
import { contentModeOn } from '@shared/content-mode';
import { missingCodeMessage } from '../project/missing-code';

const project = z.string().default('.').describe('The project folder (default: the current folder).');
const apply = z.boolean().default(false).describe('Write the change. Without it, the change is only planned.');
const yes = z.boolean().default(false).describe('Confirm a change that removes something.');
const writeArgs = { project, apply, yes };

export interface CommandSpec<S extends z.ZodObject = z.ZodObject> {
  /** Dotted, as the envelope names it: `pages.create`. Typed at the terminal with a space: `pages create`. */
  name: string;
  summary: string;
  access: 'read' | 'write';
  args: S;
  /** The arguments given by position at the terminal, in order. */
  positionals?: Array<keyof z.infer<S> & string>;
  run: (args: z.infer<S>) => Promise<Envelope>;
}

const command = <S extends z.ZodObject>(spec: CommandSpec<S>): CommandSpec => spec as unknown as CommandSpec;

/** A value as typed: JSON when it reads as JSON (`null`, `12`, `{"token":"color.primary"}`), otherwise the words as they are. */
function looseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

/** Only the fields given, so an operation sets nothing it was not asked to. */
const given = <T extends Record<string, unknown>>(o: T) =>
  Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as Partial<T>;

/** Plan `ops`, and with `apply`, write them as one transaction under the project's lock. */
async function edit(
  name: string,
  args: { project: string; apply: boolean; yes: boolean },
  ops: (state: ProjectState) => unknown[]
): Promise<Envelope> {
  const dir = resolve(args.project);
  // Before the project is read: a change cut short can leave it unreadable, and is to be put back first.
  refuseAppPending(dir);
  await refusePending(dir);
  const snapshot = await readSnapshot(dir);
  const plan = await planOperations(snapshot, parseOperations(ops(snapshot.state)));
  const result: WriteResult = {
    action: 'apply',
    status: plan.files.length ? 'planned' : 'unchanged',
    requiresYes: plan.requiresYes,
    operations: plan.ops.map((o) => o.type),
    results: plan.results,
    files: plan.files.map(summarize)
  };
  if (!args.apply || !plan.files.length) return okEnvelope(name, result, { dryRun: !args.apply });
  if (plan.requiresYes && !args.yes)
    throw new CliError('CONFIRMATION_REQUIRED', 'The change removes something: run it again with --yes as well as --apply to make it.', {
      result
    });
  await withProjectLock(dir, async (owned) => {
    refuseAppPending(dir);
    await refusePending(dir, { holding: true });
    await checkUnchanged(snapshot);
    await commit(
      dir,
      plan.files,
      'apply',
      pushEntry(
        { command: name, operations: result.operations, at: new Date().toISOString(), contentMode: contentModeOn(snapshot.state) },
        plan.files
      ),
      owned
    );
  });
  return okEnvelope(name, { ...result, status: 'applied' });
}

/**
 * Project code components whose file was not there when the project was read (#1540), as the app's Project health says
 * them: their pages can't be built until it is put back or the component is removed. An empty file is there.
 */
function missingCode(state: ProjectState, raw: ReadonlyMap<string, string>): Diagnostic[] {
  return Object.values(state.components).flatMap((def): Diagnostic[] =>
    def.kind === 'code' && def.owner === 'project' && def.sourcePath && !raw.has(def.sourcePath)
      ? [
          {
            severity: 'error',
            code: 'CODE_SOURCE_MISSING',
            owner: { kind: 'component', id: def.id },
            site: def.sourcePath,
            message: missingCodeMessage(def.name, def.sourcePath)
          }
        ]
      : []
  );
}

const sorted = <T>(rows: T[], key: (r: T) => string) => rows.sort((a, b) => (key(a) < key(b) ? -1 : key(a) > key(b) ? 1 : 0));

/** A read of the project: its state, read as the app reads it, never with a change of the CLI's part way. */
const reading =
  <S extends z.ZodObject<{ project: typeof project }>>(name: string, fn: (state: ProjectState, args: z.infer<S>) => unknown) =>
  async (args: z.infer<S>) => {
    const dir = resolve(args.project);
    await refusePending(dir);
    return okEnvelope(name, fn((await readSnapshot(dir)).state, args));
  };

const operationTypes = Object.keys(OPERATION_SCHEMAS).sort() as OperationType[];

export const COMMANDS: CommandSpec[] = [
  command({
    name: 'doctor',
    summary: "Check the project's documents as SiteOrigin Builder does. Exits 3 when any check finds an error.",
    access: 'read',
    args: z.object({ project }),
    run: async (args) => {
      const dir = resolve(args.project);
      // A change cut short says so first: the project may not read as one until its files are put back.
      await refusePending(dir);
      const { state, raw } = await readSnapshot(dir);
      const pin = cliThemeProblem(state);
      const diagnostics: Diagnostic[] = pin
        ? [{ severity: 'error', code: 'THEME_UNAVAILABLE', message: pin }]
        : [...validateState(state), ...missingCode(state, raw)];
      const counts = { error: 0, warning: 0, info: 0 };
      for (const d of diagnostics) counts[d.severity]++;
      return okEnvelope(
        'doctor',
        { projectId: state.manifest.projectId, name: state.site.name, themeId: state.site.themeId, counts },
        { diagnostics, exitCode: counts.error ? EXIT.INVALID_PROJECT : EXIT.OK }
      );
    }
  }),
  command({
    name: 'schema',
    summary: 'Describe the commands, and the operations `apply` takes (with a type, that operation as JSON Schema).',
    access: 'read',
    args: z.object({ operation: z.string().optional().describe('An operation type, such as page.create.') }),
    positionals: ['operation'],
    run: async ({ operation }) => {
      if (operation !== undefined) {
        if (!Object.hasOwn(OPERATION_SCHEMAS, operation))
          throw new CliError('USAGE', `Unknown operation type "${operation}". Run \`siteorigin schema\` for the list.`);
        const schema = OPERATION_SCHEMAS[operation as OperationType];
        return okEnvelope('schema', { operation, jsonSchema: z.toJSONSchema(schema, { io: 'input', unrepresentable: 'any' }) });
      }
      return okEnvelope('schema', {
        commands: COMMANDS.map((c) => ({
          name: c.name,
          summary: c.summary,
          access: c.access,
          positionals: c.positionals ?? [],
          args: z.toJSONSchema(c.args, { io: 'input', unrepresentable: 'any' })
        })),
        operations: operationTypes,
        appOnly: appOnlyOperations()
      });
    }
  }),
  command({
    name: 'list.pages',
    summary: "List the project's pages.",
    access: 'read',
    args: z.object({ project }),
    run: reading('list.pages', (state) => ({
      items: sorted(
        Object.values(state.pages).map((p) => ({ id: p.id, title: p.title, route: p.route, draft: !!p.draft })),
        (r) => r.route
      )
    }))
  }),
  command({
    name: 'list.components',
    summary: "List the project's components.",
    access: 'read',
    args: z.object({ project }),
    run: reading('list.components', (state) => ({
      items: sorted(
        Object.values(state.components).map((c) => ({ id: c.id, name: c.name, kind: c.kind, owner: c.owner })),
        (r) => r.id
      )
    }))
  }),
  command({
    name: 'list.collections',
    summary: "List the project's collections.",
    access: 'read',
    args: z.object({ project }),
    run: reading('list.collections', (state) => ({
      items: sorted(
        Object.entries(state.collections ?? {}).map(([id, c]) => ({ id, name: c.settings.name, entries: Object.keys(c.entries).length })),
        (r) => r.id
      )
    }))
  }),
  command({
    name: 'list.assets',
    summary: "List the project's library: images, documents, fonts, video and audio.",
    access: 'read',
    args: z.object({ project }),
    run: reading('list.assets', (state) => ({
      items: sorted(
        Object.values(state.assets.assets).map((a) => ({ id: a.id, name: a.name, kind: a.kind, file: a.file, bytes: a.bytes })),
        (r) => r.id
      )
    }))
  }),
  command({
    name: 'apply',
    summary: 'Plan a batch of edit operations (a JSON array; see `schema`), and with --apply make it.',
    access: 'write',
    args: z.object({ ...writeArgs, operations: z.array(z.unknown()).min(1).describe('The edit operations, in order.') }),
    run: (args) => edit('apply', args, () => args.operations)
  }),
  command({
    name: 'site.update',
    summary: "Change the site's settings: its name, language, description or address.",
    access: 'write',
    args: z.object({
      ...writeArgs,
      name: z.string().optional(),
      language: z.string().optional(),
      description: z.string().optional(),
      baseUrl: z.string().optional(),
      set: z.record(z.string(), z.unknown()).optional().describe('Any other fields of a site.update operation, as a JSON object.')
    }),
    run: (args) =>
      edit('site.update', args, () => [
        {
          ...args.set,
          ...given({ name: args.name, language: args.language, description: args.description, baseUrl: args.baseUrl }),
          type: 'site.update'
        }
      ])
  }),
  command({
    name: 'pages.create',
    summary: 'Add a page.',
    access: 'write',
    args: z.object({
      ...writeArgs,
      title: z.string(),
      route: z.string().optional().describe('Its address, such as /services/ (default: from the title).'),
      draft: z.boolean().optional(),
      layout: z.string().optional().describe("One of the theme's page layouts."),
      addToNavigation: z.boolean().optional()
    }),
    run: (args) =>
      edit('pages.create', args, () => [
        {
          type: 'page.create',
          title: args.title,
          ...given({ route: args.route, draft: args.draft, layoutId: args.layout, addToNavigation: args.addToNavigation })
        }
      ])
  }),
  command({
    name: 'pages.update',
    summary: "Change a page's title, address, description or draft state.",
    access: 'write',
    args: z.object({
      ...writeArgs,
      pageId: z.string(),
      title: z.string().optional(),
      route: z.string().optional(),
      description: z.string().optional(),
      draft: z.boolean().optional(),
      set: z.record(z.string(), z.unknown()).optional().describe('Any other fields of a page.update operation, as a JSON object.')
    }),
    positionals: ['pageId'],
    run: (args) =>
      edit('pages.update', args, () => [
        {
          ...args.set,
          ...given({ title: args.title, route: args.route, description: args.description, draft: args.draft }),
          type: 'page.update',
          pageId: args.pageId
        }
      ])
  }),
  command({
    name: 'pages.delete',
    summary: 'Remove a page. Needs --yes to apply.',
    access: 'write',
    args: z.object({
      ...writeArgs,
      pageId: z.string(),
      replacement: z.string().optional().describe('The page that links to the removed one go to instead.'),
      newHome: z.boolean().optional().describe('For the Home page: leave a new, empty Home page in its place.')
    }),
    positionals: ['pageId'],
    run: (args) =>
      edit('pages.delete', args, () => [
        {
          type: 'page.remove',
          pageId: args.pageId,
          ...given({ replacementPageId: args.replacement, newHome: args.newHome ? (true as const) : undefined })
        }
      ])
  }),
  command({
    name: 'tokens.set',
    summary: 'Set a style token: a value as JSON or words, {"token":"group.name"} to follow another, or null for the theme default.',
    access: 'write',
    args: z.object({
      ...writeArgs,
      tokenId: z.string(),
      value: z.string().describe('JSON (null, a number, an object) or plain words such as #1d4ed8.'),
      dark: z.boolean().optional().describe("Set the color in the site's dark palette.")
    }),
    positionals: ['tokenId', 'value'],
    run: (args) =>
      edit('tokens.set', args, () => [
        { type: 'token.set', tokenId: args.tokenId, value: looseJson(args.value), ...(args.dark ? { scheme: 'dark' } : {}) }
      ])
  }),
  command({
    name: 'components.create',
    summary: 'Add an empty project component.',
    access: 'write',
    args: z.object({ ...writeArgs, name: z.string(), description: z.string().optional() }),
    run: (args) =>
      edit('components.create', args, () => [{ type: 'component.create', name: args.name, ...given({ description: args.description }) }])
  }),
  command({
    name: 'components.rename',
    summary: 'Rename a project component.',
    access: 'write',
    args: z.object({ ...writeArgs, definitionId: z.string(), name: z.string(), description: z.string().optional() }),
    positionals: ['definitionId'],
    run: (args) =>
      edit('components.rename', args, () => [
        { type: 'component.rename', definitionId: args.definitionId, name: args.name, ...given({ description: args.description }) }
      ])
  }),
  command({
    name: 'components.delete',
    summary: 'Remove a project component that nothing places. Needs --yes to apply.',
    access: 'write',
    args: z.object({ ...writeArgs, definitionId: z.string() }),
    positionals: ['definitionId'],
    run: (args) => edit('components.delete', args, () => [{ type: 'component.remove', definitionId: args.definitionId }])
  }),
  command({
    name: 'undo',
    summary: 'Undo the last change the CLI made, while its files are as it left them (or put back a change that was cut short).',
    access: 'write',
    args: z.object(writeArgs),
    run: async (args) => {
      const dir = resolve(args.project);
      // A folder that is no project has nothing to undo because it is no project, which is said as such.
      requireProject(dir);
      const plan = await planUndo(dir);
      if (plan.kind === 'nothing')
        return okEnvelope(
          'undo',
          { action: 'undo', status: 'nothingToUndo', requiresYes: false, operations: [], results: [], files: [] } satisfies WriteResult,
          { dryRun: !args.apply }
        );
      const files: FileChange[] = plan.files;
      const result: WriteResult = {
        action: plan.kind,
        status: 'planned',
        requiresYes: removesSomething([], files),
        operations: plan.kind === 'undo' ? plan.entry.operations : [],
        results: [],
        files: files.map(summarize),
        ...(plan.kind === 'recover' && plan.leftAsIs.length ? { leftAsIs: plan.leftAsIs } : {})
      };
      if (!args.apply) return okEnvelope('undo', result, { dryRun: true });
      if (result.requiresYes && !args.yes)
        throw new CliError('CONFIRMATION_REQUIRED', 'Undoing this change removes files: run it again with --yes as well as --apply.', {
          result
        });
      await withProjectLock(dir, async (owned) => {
        refuseAppPending(dir);
        // Planned again under the lock, its checks with it (the save gate on the project as it is now): anything that
        // changed since the plan was shown (another change made, or completed, or the project edited) is a conflict.
        const again = await planUndo(dir).catch((e: unknown) => {
          // A document that stopped reading after the plan was shown was changed meanwhile: a conflict, as for an edit.
          if (e instanceof CliError && e.code === 'INVALID_PROJECT')
            throw new CliError('CONFLICT', `The project changed after the undo was planned: ${e.message} Nothing was undone.`, {
              paths: e.extra.paths
            });
          throw e;
        });
        if (!sameUndo(plan, again))
          throw new CliError(
            'CONFLICT',
            'The project or the CLI history changed after the undo was planned, so nothing was undone. Run it again.'
          );
        if (again.kind === 'recover') return recover(dir, again.pending, owned);
        if (again.kind === 'undo') await commit(dir, again.files, 'undo', popEntry, owned);
      });
      return okEnvelope('undo', { ...result, status: 'applied' });
    }
  })
];

export const commandNamed = (name: string) => COMMANDS.find((c) => c.name === name);

/** Run `name` with `args`, checked against its schema: the way in for any caller, the terminal included. */
export async function executeCommand(name: string, args: Record<string, unknown>): Promise<Envelope> {
  const spec = commandNamed(name);
  if (!spec) throw new CliError('USAGE', `Unknown command "${name}". Run \`siteorigin help\` for the commands.`);
  const parsed = spec.args.safeParse(args);
  if (!parsed.success)
    throw new CliError('USAGE', parsed.error.issues.map((i) => `${i.path.join('.') || 'arguments'}: ${i.message}`).join('; '));
  return spec.run(parsed.data);
}
