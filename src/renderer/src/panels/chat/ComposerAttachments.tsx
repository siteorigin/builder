import { api, getState, setState } from '../../store';
import { imagesFor, screenshotsFor, textFilesFor, withImages, withScreenshots, withTextFiles } from '../../lib/chatDrafts';
import { ScreenshotChips } from '../../components/ScreenshotChips';
import { withAttachedCopy } from '../../lib/chatCopiedComponent';
import { confirmedComponentCopy } from '../../lib/clipboard';
import { AttachCopyOffer, CopiedComponentChip, ImageChips, StartupBriefChip, TextFileChips } from '../../components/ChatImages';
import { attachingCopyEnded, attachingCopyStarted } from './putBack';
import type { ChatState } from './useChatState';
import type { ChatRun } from './useChatRun';
import type { AnswersAndFiles } from './answersAndFiles';

/** What goes with the message, under its text. */
export function ComposerAttachments(chat: { state: ChatState; run: ChatRun; files: AnswersAndFiles }) {
  const { conversation, images, textFiles, shots, attachedCopy, offerCopyId, offerCopyLabel, setAnnounce, focusComposer } = chat.state;
  const { asking, startupBrief } = chat.run;
  const { chipRef } = chat.files;

  return (
    <>
      {/* What goes with the message, under it: what it applies to, then its images. While a question waits, the
          composer only answers it, and both come back afterwards. */}
      {/* What goes with the message, under its text: its images and documents, then its text files. */}
      {!asking &&
        (images.length > 0 ||
          textFiles.length > 0 ||
          shots.length > 0 ||
          !!attachedCopy ||
          (!!offerCopyId && !!conversation) ||
          !!startupBrief) && (
          <div className="composer-attachments">
            {startupBrief && (
              <StartupBriefChip
                brief={startupBrief}
                onRemove={() => {
                  const opening = getState().snapshot?.workspaceKey;
                  focusComposer();
                  if (!opening) return;
                  // Said as main answers: a request sent a moment before may have taken it already.
                  void api.project.dismissStartupBrief(opening).then(
                    (removed) =>
                      setAnnounce(
                        removed ? 'The site brief will not go with your message.' : 'The site brief was already sent, or is no longer kept.'
                      ),
                    () => setAnnounce('The site brief could not be removed.')
                  );
                }}
              />
            )}
            <ImageChips
              images={images.map(chipRef)}
              label="Images and documents in your next message"
              onRemove={(id) => {
                if (!conversation) return;
                setState({
                  chatImages: withImages(
                    getState().chatImages,
                    conversation.id,
                    imagesFor(getState().chatImages, conversation.id).filter((x) => x !== id)
                  )
                });
                focusComposer();
              }}
            />
            <TextFileChips
              files={textFiles}
              label="Text files in your next message"
              onRemove={(id) => {
                if (!conversation) return;
                setState({
                  chatTextFiles: withTextFiles(
                    getState().chatTextFiles,
                    conversation.id,
                    textFilesFor(getState().chatTextFiles, conversation.id).filter((f) => f.id !== id)
                  )
                });
                focusComposer();
              }}
            />
            {/* Regions of the canvas captured for the AI (#4538), their pictures kept with the conversation. */}
            <ScreenshotChips
              shots={shots}
              label="Screenshots in your next message"
              onRemove={(id) => {
                if (!conversation) return;
                setState({
                  chatScreenshots: withScreenshots(
                    getState().chatScreenshots,
                    conversation.id,
                    screenshotsFor(getState().chatScreenshots, conversation.id).filter((x) => x.id !== id)
                  )
                });
                focusComposer();
              }}
            />
            {/* The copied component, attached (#3476), or offered while Copy component holds one of this project's. */}
            {attachedCopy ? (
              <CopiedComponentChip
                copy={attachedCopy}
                onRemove={() => {
                  if (!conversation) return;
                  setState({ chatCopiedComponent: withAttachedCopy(getState().chatCopiedComponent, conversation.id, null) });
                  setAnnounce(`${attachedCopy.label} is no longer attached to your message.`);
                  focusComposer();
                }}
              />
            ) : (
              offerCopyId &&
              conversation && (
                <AttachCopyOffer
                  label={offerCopyLabel}
                  onAttach={() => {
                    const offered = offerCopyId;
                    const opening = getState().snapshot?.workspaceKey;
                    // Only a copy the app has taken is attached, and only the one offered: a Copy refused meanwhile, or
                    // replaced by another, attaches nothing.
                    attachingCopyStarted();
                    void confirmedComponentCopy()
                      .finally(attachingCopyEnded)
                      .then(
                        (copy) => {
                          // Nor into a conversation left while the Copy was being taken (a message waits for it to settle).
                          if (
                            !copy ||
                            copy.definitionId !== offered ||
                            getState().snapshot?.workspaceKey !== opening ||
                            getState().conversation?.id !== conversation.id
                          )
                            return;
                          setState({ chatCopiedComponent: withAttachedCopy(getState().chatCopiedComponent, conversation.id, copy) });
                          setAnnounce(`${copy.label} is attached to your message.`);
                        },
                        () => undefined
                      );
                    focusComposer();
                  }}
                />
              )
            )}
          </div>
        )}
    </>
  );
}
