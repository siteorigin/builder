import './ProjectSettings.css';
/**
 * Site settings' Project group (#2897), once the right panel's Project tab (#518): what is the project's alone and never
 * reaches visitors. Its private brief, a summary and working notes that say what the site is for, is kept in its folder
 * and edited like everything else (undo, History); the website leaves it out, as the editable project does unless its
 * author asks for it (#2194). The AI reads it as background on every request (agent/brief.ts), the summary whole and
 * only the start of long notes. The handover note goes with the project to whoever it is handed to (#2406), and the
 * design lock (Content mode, #2403) protects the design before it is; publishing posts can update the live site at once
 * (#3069). Site details' default search description is the
 * visitor-facing one, and stays where it is.
 */
import { useCallback, useRef, useState } from 'react';
import { ArchiveRestore, Eye } from 'lucide-react';
import { Tooltip } from '../components/Tooltip';
import { briefText } from '@shared/brief';
import { TEXT_LIMITS } from '@shared/text-limits';
import { applyOps, getState, setState, useStore } from '../store';
import { BlockedNote, BlockedStatus, readOnlyBlock } from '../components/BlockedNote';
import { DraftInput, Field } from '../components/ui';
import { ContentModeSetting } from './ContentModeSetting';
import { PublishPostsLiveSetting } from './PublishPostsLiveSetting';
import { CONTENT_MODE_HINT } from '../lib/content-mode';
import { handoverNote, handoverPublication } from '@shared/handover-note';
import { markHandoverDocSeen } from '../lib/handover-seen';
import { TurnedOffRulesCard } from './health/HealthRules';
import { BackupSettingsCard } from './BackupSettings';
import { canRenameProject, PROJECT_NAME_HINT, renameProject } from '../lib/project-name';
import { MAX_COPY_NAME } from '@shared/project-name';

/** One line under each field: where the summary shows, and the one rule for notes worth knowing before writing them. */
const HINTS = {
  description: 'Shown in Recent projects. The AI reads it on every request.',
  notes: 'The AI reads these on every request, only the start of long notes.'
};
/** What to write, as each empty field's placeholder. */
const PLACEHOLDERS = {
  description: 'What the site is and who it’s for',
  notes: 'Client, audience and goals'
};
const HELD_NOTE = 'brief-held';

export function ProjectSettingsFields() {
  const opening = useStore((s) => s.snapshot?.workspaceKey);
  if (opening === undefined) return null;
  // Keyed by the project's opening: text typed in one project never shows in the next.
  return <ProjectFields key={opening} />;
}

/** The way back to the project as it was handed over (#2405) or recovered from a backup (#5898), while a saved version of that is kept. */
function Recovery() {
  const first = useStore((s) => s.snapshot?.versions?.list.find((v) => v.handover || v.recovered));
  const opening = useStore((s) => s.snapshot?.workspaceKey);
  if (!first) return null;
  return (
    <div className="brief-recovery">
      <button
        type="button"
        className="link-btn"
        onClick={() => setState({ modal: { kind: 'history', tab: 'versions', versionId: first.id, opening } })}
      >
        <ArchiveRestore aria-hidden="true" /> {first.recovered ? 'Restore recovered copy…' : 'Restore original handover…'}
      </button>
    </div>
  );
}

function ProjectFields() {
  const brief = useStore((s) => s.snapshot?.state.brief);
  const readOnly = useStore((s) => s.snapshot?.readOnly ?? null);
  // A project opened read-only shows its brief read-only. Fields that were editable stay so if the project becomes
  // read-only later (another app took it over), as every other field does: text being typed is never swapped out
  // from under the author, and the save it can't make says why.
  const editable = useRef(false);
  if (!readOnly) editable.current = true;
  const locked = !!readOnly && !editable.current;
  const block = readOnlyBlock({ readOnly });
  const description = briefText(brief, 'description');
  const notes = briefText(brief, 'notes');
  // While the project is read-only each field is described by the note that says why, as a held button is.
  const held = block ? HELD_NOTE : undefined;
  return (
    <div className="brief">
      <BlockedStatus block={block} lifted="You can edit the project’s settings again." />
      {/* Said before anything is typed, so nothing typed here is lost to a save that cannot happen. */}
      {block && <BlockedNote block={block} id={HELD_NOTE} live={false} />}
      {/* The project's own name (#4144): what the author calls it, never what visitors see. */}
      <ProjectNameField locked={locked} held={held} />
      <section className="ssv-card brief-fields" aria-labelledby="project-brief-title">
        <h3 className="ssv-card-title" id="project-brief-title">
          Brief
        </h3>
        {locked ? (
          // Read-only fields stay focusable, so the brief can still be read, selected and copied.
          <>
            <Field label="Project summary" hint={HINTS.description}>
              <textarea id="project-summary" className="textarea" readOnly rows={3} value={description} aria-describedby={held} />
            </Field>
            <Field label="AI working notes" hint={HINTS.notes}>
              <textarea id="project-notes" className="textarea brief-notes" readOnly value={notes} aria-describedby={held} />
            </Field>
          </>
        ) : (
          <>
            <Field label="Project summary" hint={HINTS.description}>
              <DraftInput
                id="project-summary"
                multiline
                rows={3}
                placeholder={PLACEHOLDERS.description}
                limit={TEXT_LIMITS.projectDescription}
                keep="brief:description"
                value={description}
                aria-describedby={held}
                onCommit={(v) => void applyOps([{ type: 'brief.update', description: v }], 'Edit project summary')}
              />
            </Field>
            <Field label="AI working notes" hint={HINTS.notes}>
              <DraftInput
                id="project-notes"
                multiline
                quietCount
                placeholder={PLACEHOLDERS.notes}
                className="textarea brief-notes"
                limit={TEXT_LIMITS.projectNotes}
                keep="brief:notes"
                value={notes}
                aria-describedby={held}
                onCommit={(v) => void applyOps([{ type: 'brief.update', notes: v }], 'Edit project notes')}
              />
            </Field>
          </>
        )}
      </section>
      {/* The handover (#2406, #5930): the note for whoever the project is handed to, which unlike the brief travels with
          the project, and the design lock it opens with, set up and checked together in one card. */}
      <HandoverField locked={locked} held={held} />
      {/* Whether the writer's Publish updates the live site (#3069): set up, like the design lock, before a handover. */}
      <div
        className="ssv-card brief-content-mode"
        id="project-publish-posts-live-row"
        tabIndex={-1}
        role="group"
        aria-labelledby="project-publishing-title"
      >
        <h3 className="ssv-card-title" id="project-publishing-title">
          Publishing posts
        </h3>
        <PublishPostsLiveSetting id="project-publish-posts-live" />
      </div>
      {/* Where this computer backs the project up to (#5514): this computer's setting, kept out of the project. */}
      <BackupSettingsCard />
      {/* The Project health checks this project has turned off (#4553), each turned on again here as in Project health. */}
      <TurnedOffRulesCard />
    </div>
  );
}

/**
 * The project's own name (#4144), as Recent projects, the toolbar and the window title show it: empty while the project
 * goes by its site's name, which the placeholder shows. Saving it never renames the site.
 */
function ProjectNameField({ locked, held }: { locked: boolean; held: string | undefined }) {
  const own = useStore((s) => s.snapshot?.state.manifest.workingCopyName ?? '');
  const siteName = useStore((s) => s.snapshot?.state.site.name ?? '');
  const shown = useStore((s) => canRenameProject(s.snapshot));
  // Held while the AI works, whose checkpoint holds the manifest as it was: the rename would only be refused.
  const aiBusy = useStore((s) => !!s.snapshot?.aiBusy);
  if (!shown) return null;
  return (
    <section className="ssv-card brief-fields" aria-labelledby="project-name-title">
      <h3 className="ssv-card-title" id="project-name-title">
        Project name
      </h3>
      <Field label="Name in Recent projects" hint={PROJECT_NAME_HINT}>
        {locked ? (
          <input id="project-name" className="input" readOnly value={own} placeholder={siteName} aria-describedby={held} />
        ) : (
          <DraftInput
            id="project-name"
            placeholder={siteName}
            limit={MAX_COPY_NAME}
            quietCount
            keep="project:name"
            value={own}
            readOnly={aiBusy}
            aria-describedby={held}
            onCommit={(v) => void renameProject(v)}
          />
        )}
      </Field>
    </section>
  );
}

const HANDOVER_HINT = 'This note goes with the editable project. It appears once on each computer that opens it, never on the website.';

/**
 * Whether opening `opening` has `text` saved as its welcome note, waiting a moment for a save on its way (a note just
 * typed and left). A note the field refused to save (too long, say) never arrives, and the field says why.
 */
function noteSaved(opening: string, text: string): Promise<boolean> {
  const has = () => {
    const snap = getState().snapshot;
    return snap?.workspaceKey === opening && handoverNote(snap.state.handover).trim() === text.trim();
  };
  if (has()) return Promise.resolve(true);
  return new Promise((resolve) => {
    const done = (v: boolean) => {
      stop();
      clearTimeout(timer);
      resolve(v);
    };
    const stop = useStore.subscribe(() => void (has() && done(true)));
    const timer = setTimeout(() => done(has()), 2000);
  });
}

/**
 * The client handover (#2406, #5930): the welcome note for whoever the project is handed to, a preview of the welcome
 * card it becomes, and the design lock (Content mode, #2403) the project opens with. Their copy greets them with the
 * card once; here it is written, previewed as they will see it, and can be restored as it was handed over.
 */
function HandoverField({ locked, held }: { locked: boolean; held: string | undefined }) {
  const doc = useStore((s) => s.snapshot?.state.handover);
  const note = handoverNote(doc);
  const opening = useStore((s) => s.snapshot?.workspaceKey);
  // The note in the field while it differs from the saved one (typed, or put back after a refused save or a restart):
  // Preview welcome is ready as soon as there is something to show, and previews that text, never the older note.
  const [typed, setTyped] = useState<string | null>(null);
  const latest = useRef<string | null>(null);
  const drafted = useCallback((dirty: boolean, draft: string) => {
    latest.current = dirty ? draft : null;
    setTyped(dirty ? draft : null);
  }, []);
  // The note's last save, which a preview waits for, so it shows what was just typed.
  const saving = useRef<Promise<unknown>>(Promise.resolve());
  const welcome = !!(typed ?? note).trim() || !!handoverPublication(doc);
  const preview = async () => {
    // The note as the author left it, saved or on its way: the card opens once the project has that note, never an
    // older one, and never for nothing to show.
    const want = latest.current ?? handoverNote(getState().snapshot?.state.handover);
    if (!opening || (!want.trim() && !handoverPublication(getState().snapshot?.state.handover))) return;
    await saving.current;
    if (await noteSaved(opening, want)) setState({ modal: { kind: 'handover', opening, via: 'preview' } });
  };
  return (
    <section className="ssv-card brief-fields brief-handover" aria-labelledby="project-handover-title">
      <div className="brief-handover-head">
        <h3 className="ssv-card-title" id="project-handover-title">
          Client handover
        </h3>
        {opening && (
          // Always here, so the author knows the welcome can be checked; it waits for something to show.
          <Tooltip state={welcome ? 'See the welcome card your client sees' : 'Write a welcome note to preview it'}>
            <button type="button" className="btn btn-sm brief-handover-show" aria-disabled={!welcome} onClick={() => void preview()}>
              <Eye aria-hidden="true" />
              Preview welcome
            </button>
          </Tooltip>
        )}
      </div>
      <Field label="Welcome note" hint={HANDOVER_HINT}>
        {locked ? (
          <textarea id="project-handover" className="textarea brief-handover-note" readOnly rows={4} value={note} aria-describedby={held} />
        ) : (
          <DraftInput
            id="project-handover"
            multiline
            rows={4}
            quietCount
            className="textarea brief-handover-note"
            placeholder="Which page should your client start with, and what should they change first?"
            limit={TEXT_LIMITS.handoverNote}
            keep="handover:note"
            value={note}
            aria-describedby={held}
            onDirty={drafted}
            onCommit={(v) => {
              // Written here, so never shown here as a welcome: the card is for the computer it is handed to.
              markHandoverDocSeen({ schemaVersion: doc?.schemaVersion ?? 0, ...doc, note: v });
              saving.current = applyOps([{ type: 'handover.update', note: v }], 'Edit welcome note');
              return saving.current;
            }}
          />
        )}
      </Field>
      {/* How the project opens for editing (#2403): turned on before it is handed to a client. */}
      <div className="brief-handover-lock" id="project-content-mode-row" tabIndex={-1} role="group" aria-label="Design lock">
        <ContentModeSetting id="project-content-mode" label="Lock design" hint={CONTENT_MODE_HINT} />
      </div>
      <Recovery />
    </section>
  );
}
