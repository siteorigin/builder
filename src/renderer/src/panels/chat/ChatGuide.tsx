import { useId, useState, type ReactNode } from 'react';
import {
  AtSign,
  BookOpen,
  Columns3,
  CornerLeftUp,
  GitBranch,
  Globe,
  History,
  MessageCircleQuestionMark,
  MousePointerClick,
  NotebookPen,
  Paperclip,
  Plus,
  Settings,
  Shuffle
} from 'lucide-react';
import { contentModeOn } from '@shared/content-mode';
import { AI_ATTACHMENT_FACTS } from '../../lib/ai-privacy';
import { Modal, Segmented } from '../../components/ui';
import { Tooltip } from '../../components/Tooltip';
import { useStore } from '../../store';

/** Stays in reach after the starters have gone, including before the first model is connected. */
export function ChatGuide() {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Tooltip label="Chat guide" state="What the AI can change, how to give it context and when to branch">
        <button
          type="button"
          className="btn btn-sm btn-ghost chat-guide-trigger"
          aria-label="Chat guide"
          aria-haspopup="dialog"
          onClick={() => setOpen(true)}
        >
          <BookOpen aria-hidden="true" /> <span>Chat guide</span>
        </button>
      </Tooltip>
      {open && <ChatGuideDialog onClose={() => setOpen(false)} />}
    </>
  );
}

function Tip({ icon, title, children, more }: { icon: ReactNode; title: string; children: ReactNode; more?: ReactNode }) {
  return (
    <section className="chat-guide-tip">
      <span aria-hidden="true">{icon}</span>
      <div>
        <h3>{title}</h3>
        <p>{children}</p>
        {more}
      </div>
    </section>
  );
}

/** What leaves the computer with an attachment (#6137): one fact a line, as App settings says them in its note. */
function AttachmentFacts() {
  return (
    <ul className="chat-guide-facts" aria-label="What happens to files and images">
      {AI_ATTACHMENT_FACTS.map((f) => (
        <li key={f.what}>
          <strong>{f.what}</strong> {f.sent}
        </li>
      ))}
    </ul>
  );
}

/** `topic` opens the guide at one of its topics: Attach files' own question opens it at Context. */
export function ChatGuideDialog({
  onClose,
  topic: first = 'editing'
}: {
  onClose: () => void;
  topic?: 'editing' | 'context' | 'branches';
}) {
  const id = useId();
  const [topic, setTopic] = useState<string>(first);
  const contentOnly = useStore((s) => contentModeOn(s.snapshot?.state));
  const readOnly = useStore((s) => s.snapshot?.readOnly);
  if (readOnly) {
    return (
      <Modal title="Chat guide" icon={<BookOpen />} onClose={onClose}>
        <div className="chat-guide-read-only">
          <Tip icon={<Globe />} title="This project is read-only here">
            {readOnly.reason}
          </Tip>
          {readOnly.canUnlock ? (
            <Tip icon={<MessageCircleQuestionMark />} title="You can still ask questions">
              Try “Where do I change the navigation?” or type <strong>@</strong> to ask about a page. Copy any replies you want to keep. New
              messages won’t be saved when you close the project.
            </Tip>
          ) : (
            <Tip icon={<History />} title="AI requests unavailable">
              You can still read previous conversations.
            </Tip>
          )}
          {/* Asked from Attach files, the one question it opens on is answered here too. */}
          {readOnly.canUnlock && first === 'context' && (
            <Tip icon={<Paperclip />} title="What happens to files and images" more={<AttachmentFacts />}>
              Attachments go with your question to the model this chat uses.
            </Tip>
          )}
          <Tip icon={<GitBranch />} title="Read a branch without switching designs">
            Open the conversation title to see previous chats and branches. Choosing one shows its messages and leaves the canvas as it is.
            Creating a branch requires edit access.
          </Tip>
        </div>
      </Modal>
    );
  }
  const topics = [
    { value: 'editing', label: 'Editing', controls: `${id}-editing` },
    { value: 'context', label: 'Context', controls: `${id}-context` },
    { value: 'branches', label: 'Chats and branches', controls: `${id}-branches` }
  ];
  return (
    <Modal title="Chat guide" icon={<BookOpen />} onClose={onClose}>
      <Segmented tabs full label="Chat guide topics" value={topic} options={topics} onChange={setTopic} />
      <div className="chat-guide-topics">
        <div role="tabpanel" id={`${id}-editing`} aria-labelledby={`${id}-editing-tab`} hidden={topic !== 'editing'} tabIndex={0}>
          <Tip icon={<MessageCircleQuestionMark />} title="Ask a question first">
            Choose <strong>Ask</strong> in the message box for a read-only answer. Try “Where do I change the navigation?” or “What could I
            improve on this page?”
          </Tip>
          <Tip icon={<MousePointerClick />} title="Choose what Edit can change">
            Select an element on the canvas, then check the target beside <strong>Edit</strong>. Choose the selection, the page or the whole
            site. Shared headers and footers change across pages.
          </Tip>
          {contentOnly ? (
            <Tip icon={<Globe />} title="Content mode protects this design">
              Update text, images, links, search details and entries. Unlock design editing to change the layout, styles or page structure.
            </Tip>
          ) : (
            <Tip icon={<Globe />} title="Edit a page or the whole site">
              Rearrange sections or edit search details on one page. Choose <strong>Whole site</strong> to add pages, change menus and
              styles or work with collections. Developer mode also supports project code.
            </Tip>
          )}
          <Tip icon={<History />} title="Review changes before publishing">
            Edits appear in your project. Check the changes under the reply or undo recent edits in <strong>History</strong>. You decide
            when to publish.
          </Tip>
        </div>
        <div role="tabpanel" id={`${id}-context`} aria-labelledby={`${id}-context-tab`} hidden={topic !== 'context'} tabIndex={0}>
          <Tip icon={<AtSign />} title="Point to something specific">
            Type <strong>@</strong> and part of a name to mention a page, section, image or another conversation. Mentions give the AI
            context. The target beside Edit still limits what it can change.
          </Tip>
          <Tip icon={<Paperclip />} title="Show the AI what you mean" more={<AttachmentFacts />}>
            Drag a folder onto the message or choose <strong>Page folder</strong> under the paperclip. Put one Markdown file per page in the
            folder and pictures alongside them or in <strong>images</strong>. Check the attachments before sending. For a WordPress export,
            choose <strong>File › Import…</strong>. The camera captures the canvas.
          </Tip>
          <Tip icon={<NotebookPen />} title="Keep instructions across chats">
            Open <strong>Working notes</strong> above the conversation to save the tone, audience or project rules the AI should read with
            every request.
          </Tip>
          <Tip icon={<Settings />} title="Choose a model for this chat">
            Connect a provider in <strong>AI settings</strong>. Use the model name below your message to choose where this conversation’s
            requests go.
          </Tip>
        </div>
        <div role="tabpanel" id={`${id}-branches`} aria-labelledby={`${id}-branches-tab`} hidden={topic !== 'branches'} tabIndex={0}>
          <Tip icon={<Plus />} title="Start fresh on the same design">
            Choose <strong>New</strong> to start with no messages. Open the conversation title to switch chats or return to a draft. Type{' '}
            <strong>/</strong> for commands such as <strong>/find</strong> and <strong>/export</strong>.
          </Tip>
          <Tip icon={<GitBranch />} title="Try a separate design">
            Choose <strong>Branch</strong> under a reply to copy the chat up to that point. Branch from the latest reply to include recent
            manual edits, or an earlier reply to try the design as it was then. To return, click the parent name after <strong>From</strong>
            .
          </Tip>
          {!contentOnly && (
            <Tip icon={<Shuffle />} title="Ask for alternatives">
              In Edit, use <strong>Try variations</strong> beside Send for two or three takes on the same request. Each uses one AI request.
              If a reply offers design directions, each one you try edits a separate copy of the whole site.
            </Tip>
          )}
          <Tip icon={<Columns3 />} title="Compare before choosing">
            {contentOnly ? 'Unlock design editing to switch designs.' : 'Switching branches also switches designs.'} Open{' '}
            <strong>Compare designs</strong> to see them side by side.{' '}
            {!contentOnly && (
              <>
                <strong>Use</strong> applies all or part of a design to the canvas. In a branch’s <strong>More actions</strong> menu,{' '}
                <strong>Promote</strong> replaces the original design.
              </>
            )}
          </Tip>
          <Tip icon={<CornerLeftUp />} title="Pass an idea to the parent chat">
            <strong>Hand off</strong> mentions the branch in its parent’s draft, or in a new chat if the parent was deleted. Tell the AI
            what to bring over. The designs stay separate.
          </Tip>
        </div>
      </div>
    </Modal>
  );
}
