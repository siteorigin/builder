/** BuilderApi's `ai` namespace. Part of `@shared/api`. */
import type { ChatScreenshot, FrameKeepRequest, ScreenshotCaptureRequest, ScreenshotRect } from '../../chat-screenshots';
import type { ConversationOrganization } from '../../conversation-organization';
import type { BundledModelStatus, PersonalizeRequest, PersonalizeResult } from '../../personalize';
import type { StartupChatSendRequest, StartupChatSendResult, StartupChatState } from '../../startup-chat';
import type { Recipient } from '../../turn-model';
import type { SourceManifest } from '../sources';
import type { BranchDirectionsResult, ChatContext, GeneratedFileSaveResult, RunStatus, SteerResult } from '../chat';
import type {
  CompactedConversation,
  Conversation,
  ConversationForkPoints,
  ConversationState,
  ConversationSummary,
  ForkConversationOptions,
  StopMode,
  TryVariationsResult
} from '../conversations';
import type {
  DescribeImageRequest,
  DescribeImageResult,
  DescriberChoice,
  KeyProviderId,
  ProviderConnectResult,
  ProviderId,
  ProviderStatus,
  ProviderTestResult
} from '../settings';

/** `window.builder.ai`. */
export type BuilderAiApi = {
  providers(): Promise<ProviderStatus[]>;
  setKey(provider: KeyProviderId, key: string | null): Promise<ProviderStatus[]>;
  /**
   * Connect a hosted provider (#3387): check the typed key by sending the model (the typed one when given) one short
   * message, and save the key only if that passes. Nothing is saved on a failure.
   */
  connect(provider: 'openai' | 'anthropic', key: string, model?: string): Promise<ProviderConnectResult>;
  /** Test a key and model; the typed (unsaved) key and model are used when given. */
  /** `stage`, for a local server: whether reaching it and finding the model failed, or the chat request. */
  testProvider(provider: ProviderId, key?: string, model?: string): Promise<ProviderTestResult>;
  /** Models the saved local server reports. */
  /** `server`: the saved address that was asked, which the list belongs to. */
  localModels(): Promise<{ ok: boolean; models: string[]; message?: string; server?: string }>;
  /** The context size the saved local server reports for a model, or null. `server`: the saved address asked. */
  localContext(model: string): Promise<{ server: string; reportedWindow: number | null }>;
  /**
   * The open conversation, every saved one newest first, and how the author organized them (#4546). `opts.design`:
   * each fork's design at a glance too (ConversationSummary.design, #5171).
   */
  conversations(opts?: { design?: boolean }): Promise<{
    active: Conversation;
    list: ConversationSummary[];
    organization: ConversationOrganization;
    revision: number;
    /** The open conversation was picked as the project opened, without being asked for: the editor may restore another. */
    picked?: true;
  }>;
  newConversation(): Promise<Conversation>;
  /**
   * Open conversation `id`, its design with it (#5170): the site takes the design the conversation's own changes left
   * it with (Conversation.checkout says what happened). `adopt`: the conversation open when the project was last used,
   * restored as it opens, takes the site as it is instead. `keepSite` (#5403): an edit made on the site is not saved
   * yet, so the site keeps its design and its saves keep going to the branch they go to; any other conversation is
   * opened to be read, one with a design of its own to put there with it left off (checkout 'blocked', saying why).
   */
  openConversation(id: string, opts?: { adopt?: boolean; keepSite?: boolean }): Promise<Conversation>;
  /**
   * Read a conversation of the opening `workspaceKey` without opening it (see ConversationState): main's open thread
   * stays as it is. Refused once that opening has closed.
   */
  readConversation(id: string, workspaceKey: string): Promise<ConversationState>;
  /**
   * The conversation main shows in the opening `workspaceKey`, once its moves between conversations under way are
   * done: what the chat shows when History put a conversation's design on the site (#5397). Refused once that opening
   * has closed.
   */
  shownConversation(workspaceKey: string): Promise<Conversation>;
  /**
   * Name a stored conversation (or the open one). `workspaceKey` is the opening of the project it was renamed in;
   * main refuses any other. Resolves with its new title.
   */
  renameConversation(id: string, title: string, workspaceKey: string): Promise<{ id: string; title: string }>;
  /**
   * Save how the author organized the conversations (#4546): sections, order, pins and archive, whole. `revision` is
   * the one `conversations()` (or the last save) gave: main refuses an organization made from an older list, as it
   * does one from another opening than `workspaceKey`. Resolves with the organization as saved and its revision.
   */
  organizeConversations(
    organization: ConversationOrganization,
    revision: number,
    workspaceKey: string
  ): Promise<{ organization: ConversationOrganization; revision: number }>;
  /**
   * Delete one stored conversation; the open one is replaced by a new conversation. Resolves with the open one.
   * `designKept`: its question said its own design stays (designsLost didn't name it, #5429); main refuses the delete
   * if that design would go now.
   */
  deleteConversation(id: string, workspaceKey: string, designKept?: boolean): Promise<Conversation>;
  /**
   * What deleting conversation `id` (null: clearing the history) would lose of the designs (#5429), asked as its
   * confirmation is: the IDs of the conversations whose own design is not on the site and no other conversation keeps,
   * which can't be reopened once they go. Only in the opening `workspaceKey`.
   */
  designsLost(id: string | null, workspaceKey: string): Promise<string[]>;
  /**
   * Fork a conversation (#5166): a new one, saved at once, holding its messages up to a settled reply (the latest
   * without `throughMessageId`) exactly, with their compactions, the files they made and where it came from. A
   * request running in it, or anywhere, goes on: its turn is not taken. Nothing is opened. Only in the opening
   * `workspaceKey`, and never in a project open read-only. Resolves with the new conversation.
   */
  forkConversation(id: string, workspaceKey: string, options?: ForkConversationOptions): Promise<Conversation>;
  /**
   * Which settled replies of conversation `id` can be forked from with their design (#5173), read without opening it.
   * Only in the opening `workspaceKey`.
   */
  forkPoints(id: string, workspaceKey: string): Promise<ConversationForkPoints>;
  /**
   * `workspaceKey` is the opening of the project the user confirmed this in; main refuses any other. `designsTold`: the
   * conversations its question said lose their own designs (#5429); main refuses if another's would go now too.
   */
  clearHistory(workspaceKey?: string, designsTold?: string[]): Promise<Conversation>;
  /**
   * Compact the open conversation (#4543): its messages before the newest exchange reach the model through the summary
   * from then on. Refused while a request runs, and when it would leave nothing shorter.
   */
  compactConversation(id: string, workspaceKey: string): Promise<CompactedConversation>;
  /**
   * `conversationId` is the conversation the message was written in; main refuses it if another one is open.
   * `recipient` is the model the composer named for it: a run that would go to another one sends nothing.
   */
  send(
    text: string,
    context: ChatContext,
    conversationId?: string,
    recipient?: Recipient
  ): Promise<{ ok: boolean; runId?: string; message?: string }>;
  /**
   * Try variations (#5176): `count` variations of request `text`, each tried in a conversation of its own forked from
   * the open one (`conversationId`), on a draft of the design it has now, while the site stays as it is. Resolves with
   * the open conversation as it now is (the request and a reply saying where the variations are), and each variation's
   * conversation and request; `message` says what could not be made or started.
   */
  tryVariations(
    text: string,
    context: ChatContext,
    count: 2 | 3,
    conversationId?: string,
    recipient?: Recipient
  ): Promise<TryVariationsResult>;
  /**
   * Branch design directions (#5179): for each card `directionIds` of reply `messageId` in the open conversation
   * `conversationId`, its branch: one made before and still there, or one made now as a fork of that reply, named
   * after the direction and sent its brief as a variation, on a draft of its own design while the site stays as it
   * is. Only in the opening `workspaceKey`. `message` says what could not be made or started.
   */
  branchDirections(
    conversationId: string,
    workspaceKey: string,
    messageId: string,
    directionIds: string[],
    recipient?: Recipient
  ): Promise<BranchDirectionsResult>;
  /**
   * Choose text files to attach to a message (#1925): Markdown, text, CSV, TSV or JSON, each read and checked once.
   * `files` are those that can be attached (without IDs: the message gives them theirs); `refused` says why each
   * other one can't be. Null when nothing was chosen.
   */
  chooseTextFiles(): Promise<{ files: Array<{ name: string; text: string }>; refused: string[] } | null>;
  /** The author drops a folder in Chat or chooses one in the native dialog. */
  choosePageFolder(dropped?: File): Promise<import('../../page-folder').PageFolderChoice | null>;
  /**
   * Capture a region of the editor window for an AI message (#4538): the picture is taken as the window shows it now,
   * kept in the project's private chat folder under a new ID, and described by what the editor says it shows.
   * `workspaceKey` is the opening it is for; main refuses any other, and a project open read-only.
   */
  captureScreenshot(
    request: ScreenshotCaptureRequest,
    workspaceKey: string
  ): Promise<{ ok: true; screenshot: ChatScreenshot } | { ok: false; message: string }>;
  /**
   * A frame of a recording of a region of the editor window (#4539): `rect` (in its CSS pixels) as the window shows it
   * now, as a JPEG, and a small one for the picker's timeline. Nothing is kept: the editor holds the recording.
   * Refused outside the opening `workspaceKey` names, and in a project open read-only.
   */
  captureFrame(
    rect: ScreenshotRect,
    workspaceKey: string
  ): Promise<{ ok: true; data: Uint8Array; thumb: Uint8Array; width: number; height: number } | { ok: false; message: string }>;
  /**
   * Keep the frames picked from a recording (#4539) in the project's private chat folder, as screenshots that say
   * which frame each is and when it was taken: all of them or none.
   */
  keepFrames(
    request: FrameKeepRequest,
    workspaceKey: string
  ): Promise<{ ok: true; screenshots: ChatScreenshot[] } | { ok: false; message: string }>;
  /** A screenshot's picture as a data URL, for its chip and preview; null when its file is gone. */
  screenshot(screenshot: Pick<ChatScreenshot, 'id' | 'mediaType'>, workspaceKey: string): Promise<string | null>;
  /**
   * Save a copy of file `fileId`, which a turn of conversation `conversationId` made (#1926), where the author
   * chooses: the chooser offers its name in Documents. `workspaceKey` is the opening of the project it was made in;
   * main refuses any other.
   */
  saveGeneratedFile(conversationId: string, fileId: string, workspaceKey: string): Promise<GeneratedFileSaveResult>;
  /**
   * Stop the AI's request `runId`: resolves once it has ended and its changes are rolled back or, with `how` `keep`
   * (#6943), checked and kept; `stopped` is false when it had already ended (or another request is running).
   */
  stop(runId: string, how?: StopMode): Promise<{ stopped: boolean; status?: RunStatus }>;
  /**
   * Answer the run's waiting question with text, or with one of the images it offered; false when that question is
   * no longer waiting, the answer is blank, or the image was not offered or is no longer in the project.
   */
  answer(runId: string, questionId: string, answer: string | { assetId: string }): Promise<boolean>;
  /**
   * Send `text` into the running request `runId` (#4540): the model hears it at its next step, and what the request has
   * done so far stays. Refused once the request is ending, while it waits on a question, or for a collaborator's.
   */
  steer(runId: string, text: string): Promise<SteerResult>;
  undoTurn(runId: string): Promise<{ ok: boolean; message?: string }>;
  /** Each proposed repair is checked against the same draft fields as the code editor. */
  fixCode(
    source: string,
    manifest?: SourceManifest
  ): Promise<{ ok: boolean; source?: string; explanation?: string; message?: string; cancelled?: boolean }>;
  /** Cancel an in-flight fixCode request. */
  cancelFix(): Promise<void>;
  /**
   * Describe a library image for its alt text with a lightweight vision model (#4262), changing nothing: the caller
   * writes what it keeps through the usual edits, and only offers a decorative verdict.
   */
  describeImage(request: DescribeImageRequest): Promise<DescribeImageResult>;
  /** Cancel the describeImage request with this ID; false when it is not under way. */
  cancelDescribeImage(requestId: string): Promise<boolean>;
  /** The model and provider that would describe a library image now (#4266), sending nothing; or why none would. */
  describerChoice(): Promise<DescriberChoice>;
  /**
   * The model bundled with the app (#128), as it is now: Personalize with AI (#4996) runs on it or the offline editor,
   * never on a provider set up in Settings. Its changes come as `ai:bundledModel`.
   */
  bundledModel(): Promise<BundledModelStatus>;
  /**
   * Draft the home page's lead section from the author's quick brief (#4996) with the bundled model, changing
   * nothing: the editor writes the draft as one edit against the revision the request names.
   */
  personalize(request: PersonalizeRequest): Promise<PersonalizeResult>;
  /** Stop the personalize request with this ID; false when it is not under way. */
  cancelPersonalize(requestId: string): Promise<boolean>;
  /**
   * Send the author's message to the startup chat (#5337), the Welcome screen's assistant for choosing a design to
   * start from, with no project open: answered once its run has started, whose events come as `ai:startupChat`, or
   * with why it was refused. `model` chooses the model for the startup chat alone, never changing Settings.
   */
  startupChatSend(request: StartupChatSendRequest): Promise<StartupChatSendResult>;
  /** Stop the startup chat's run under way (`runId`: only that one); false when none is. */
  startupChatStop(runId?: string): Promise<boolean>;
  /** Start the startup chat again with an empty conversation, stopping any run under way. */
  startupChatReset(): Promise<StartupChatState>;
  /** The startup chat as it is now: its answered exchanges and the run under way. */
  startupChatState(): Promise<StartupChatState>;
};
