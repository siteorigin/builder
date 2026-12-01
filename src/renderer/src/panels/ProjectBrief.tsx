import './ProjectBrief.css';
/**
 * The Project tab (#518): the project's private brief, a description and working notes that say what the site is
 * for, and its to-do list (#1927, ProjectTasks). They belong to the project, are kept in its folder and edited like everything else (undo, History), and
 * never reach visitors: the website leaves them out, as the editable project does unless its author asks for them (#2194). The AI reads them as background on every request
 * (agent/brief.ts), the description whole and only the start of long notes. Site details' description is the
 * visitor-facing one, and stays where it is.
 */
import { useRef } from 'react';
import { ArchiveRestore, NotebookPen } from 'lucide-react';
import { briefText } from '@shared/brief';
import { TEXT_LIMITS } from '@shared/text-limits';
import { applyOps, setState, useStore } from '../store';
import { BlockedNote, BlockedStatus, readOnlyBlock } from '../components/BlockedNote';
import { DraftInput, Field } from '../components/ui';
import { ProjectTasks } from './ProjectTasks';
import { ContentModeSetting } from './ContentModeSetting';
import { handoverNote, handoverPublication } from '@shared/handover-note';
import { markHandoverDocSeen } from '../lib/handover-seen';

/** One line under each field: where the description shows, and the one rule for notes worth knowing before writing them. */
const HINTS = {
  description: 'Shown in Recent projects',
  notes: 'The AI reads only the start of long notes.'
};
/** What to write, as each empty field's placeholder. */
const PLACEHOLDERS = {
  description: 'What the site is and who it’s for',
  notes: 'Client, audience and goals'
};
const LOCKED_HINTS = HINTS;
const HELD_NOTE = 'brief-held';

export function ProjectBrief() {
  const opening = useStore((s) => s.snapshot?.workspaceKey);
  if (opening === undefined) return null;
  // Keyed by the project's opening: text typed in one project never shows in the next.
  return <BriefFields key={opening} />;
}

/** The way back (#2405): to the project as it was handed over when there is that, otherwise to its saved versions. */
function Recovery() {
  const handover = useStore((s) => s.snapshot?.versions?.list.find((v) => v.handover)?.id);
  const opening = useStore((s) => s.snapshot?.workspaceKey);
  return (
    <div className="brief-recovery">
      <button type="button" className="link-btn" onClick={() => setState({ modal: { kind: 'history', tab: 'versions', ...(handover ? { versionId: handover, opening } : {}) } })}>
        <ArchiveRestore aria-hidden="true" /> {handover ? 'Restore original handover…' : 'Saved versions…'}
      </button>
    </div>
  );
}

function BriefFields() {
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
  // While the project is read-only each field is described by the note that says why, as a held button is, and its
  // hint says only what the field is for: a field still being typed after a takeover is not coached on writing more.
  const held = block ? HELD_NOTE : undefined;
  const hints = block ? LOCKED_HINTS : HINTS;
  return (
    <div className="panel-body brief">
      <div className="brief-head">
        <div className="insp-id">
          <span className="insp-kind" aria-hidden="true">
            <NotebookPen />
          </span>
          <div className="insp-name">
            <h3>Project brief</h3>
            <span className="insp-kind-label">Guides every AI request · private, not in website</span>
          </div>
        </div>
        <BlockedStatus block={block} lifted="You can edit the brief again." />
        {/* Said before anything is typed, so nothing typed here is lost to a save that cannot happen. */}
        {block && <BlockedNote block={block} id={HELD_NOTE} live={false} />}
      </div>
      {/* How the project opens for editing (#2403): turned on before it is handed to a client. */}
      <div className="brief-content-mode">
        <ContentModeSetting />
      </div>
      <Recovery />
      <div className="brief-fields">
        {locked ? (
          // Read-only fields stay focusable, so the brief can still be read, selected and copied.
          <>
            <Field label="Description" hint={LOCKED_HINTS.description}>
              <textarea className="textarea" readOnly rows={3} value={description} aria-describedby={held} />
            </Field>
            <Field label="Working notes" hint={LOCKED_HINTS.notes}>
              <textarea className="textarea brief-notes" readOnly value={notes} aria-describedby={held} />
            </Field>
          </>
        ) : (
          <>
            <Field label="Description" hint={hints.description}>
              <DraftInput multiline rows={3} placeholder={PLACEHOLDERS.description} limit={TEXT_LIMITS.projectDescription} keep="brief:description" value={description} aria-describedby={held} onCommit={(v) => void applyOps([{ type: 'brief.update', description: v }], 'Edit project description')} />
            </Field>
            <Field label="Working notes" hint={hints.notes}>
              <DraftInput multiline quietCount placeholder={PLACEHOLDERS.notes} className="textarea brief-notes" limit={TEXT_LIMITS.projectNotes} keep="brief:notes" value={notes} aria-describedby={held} onCommit={(v) => void applyOps([{ type: 'brief.update', notes: v }], 'Edit project notes')} />
            </Field>
          </>
        )}
      </div>
      {/* The note for whoever the project is handed to (#2406): unlike the brief, it travels with the project. */}
      <HandoverField locked={locked} held={held} />
      {/* The project's to-do list (#1927), as private as the brief. */}
      <ProjectTasks />
    </div>
  );
}

const HANDOVER_HINT = 'Shown once to whoever opens this project on another computer, and in editable project exports. Never on the website.';

/**
 * The client handover note (#2406): what to edit, how to connect AI, how to publish, for whoever the project is handed
 * to. Their copy greets them with it once, as a welcome card; here it can be read again, and shown as that card.
 */
function HandoverField({ locked, held }: { locked: boolean; held: string | undefined }) {
  const doc = useStore((s) => s.snapshot?.state.handover);
  const note = handoverNote(doc);
  const opening = useStore((s) => s.snapshot?.workspaceKey);
  return (
    <div className="brief-fields brief-handover">
      <Field label="Handover note" hint={HANDOVER_HINT}>
        {locked ? (
          <textarea className="textarea" readOnly rows={4} value={note} aria-describedby={held} />
        ) : (
          <DraftInput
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
        <button type="button" className="btn btn-ghost btn-sm brief-handover-show" onClick={() => setState({ modal: { kind: 'handover', opening } })}>
          Show welcome card
        </button>
      )}
    </div>
  );
}
