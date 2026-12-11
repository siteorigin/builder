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
import { useRef } from 'react';
import { ArchiveRestore } from 'lucide-react';
import { briefText } from '@shared/brief';
import { TEXT_LIMITS } from '@shared/text-limits';
import { applyOps, setState, useStore } from '../store';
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

/** The way back to the project as it was handed over (#2405), while a saved version of that is kept. */
function Recovery() {
  const handover = useStore((s) => s.snapshot?.versions?.list.find((v) => v.handover)?.id);
  const opening = useStore((s) => s.snapshot?.workspaceKey);
  if (!handover) return null;
  return (
    <div className="brief-recovery">
      <button
        type="button"
        className="link-btn"
        onClick={() => setState({ modal: { kind: 'history', tab: 'versions', versionId: handover, opening } })}
      >
        <ArchiveRestore aria-hidden="true" /> Restore original handover…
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
      {/* The note for whoever the project is handed to (#2406): unlike the brief, it travels with the project. */}
      <HandoverField locked={locked} held={held} />
      {/* How the project opens for editing (#2403): turned on before it is handed to a client. */}
      <div
        className="ssv-card brief-content-mode"
        id="project-content-mode-row"
        tabIndex={-1}
        role="group"
        aria-labelledby="project-design-lock-title"
      >
        <h3 className="ssv-card-title" id="project-design-lock-title">
          Design lock
        </h3>
        <ContentModeSetting id="project-content-mode" label="Lock design (Content mode)" hint={CONTENT_MODE_HINT} />
      </div>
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

const HANDOVER_HINT =
  'Shown once to whoever opens this project on another computer, and in editable project exports. Never on the website.';

/**
 * The client handover note (#2406): what to edit, how to connect AI, how to publish, for whoever the project is handed
 * to. Their copy greets them with it once, as a welcome card; here it can be read again, and shown as that card.
 */
function HandoverField({ locked, held }: { locked: boolean; held: string | undefined }) {
  const doc = useStore((s) => s.snapshot?.state.handover);
  const note = handoverNote(doc);
  const opening = useStore((s) => s.snapshot?.workspaceKey);
  return (
    <section className="ssv-card brief-fields brief-handover" aria-labelledby="project-handover-title">
      <h3 className="ssv-card-title" id="project-handover-title">
        Client handover
      </h3>
      <Field label="Handover note" hint={HANDOVER_HINT}>
        {locked ? (
          <textarea id="project-handover" className="textarea" readOnly rows={4} value={note} aria-describedby={held} />
        ) : (
          <DraftInput
            id="project-handover"
            multiline
            rows={4}
            quietCount
            placeholder="A welcome for your client: what to edit, how to connect AI, how to publish"
            limit={TEXT_LIMITS.handoverNote}
            keep="handover:note"
            value={note}
            aria-describedby={held}
            onCommit={(v) => {
              // Written here, so never shown here as a welcome: the card is for the computer it is handed to.
              markHandoverDocSeen({ schemaVersion: doc?.schemaVersion ?? 0, ...doc, note: v });
              void applyOps([{ type: 'handover.update', note: v }], 'Edit handover note');
            }}
          />
        )}
      </Field>
      {(note.trim() || handoverPublication(doc)) && opening && (
        <button
          type="button"
          className="btn btn-ghost btn-sm brief-handover-show"
          onClick={() => setState({ modal: { kind: 'handover', opening } })}
        >
          Show welcome card
        </button>
      )}
      <Recovery />
    </section>
  );
}
