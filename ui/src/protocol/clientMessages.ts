import { FileRevision } from "./fileEdit";
import { FileId, MachineId } from "./fileOpen";
import { z } from "zod";
import { RepoRequest, RepoUnwatchMessage, RepoWatchMessage } from "./repository";
import { TerminalSizeSchema } from "./types";
import { HubRequestId } from "./hub";
import { UPDATE_TARGETS_MAX, UpdateIDSchema } from "./updates";
import { UserDocumentName } from "./userDocuments";
import { DeviceId, DeviceName, InvitePsk, PairCodeId } from "./devices";

import { PreviewTarget } from "./terminalPreview";

export const TerminalPreviewMessage = z.object({
  type: z.literal("terminal:preview"),
  requestId: z.string().min(1).max(128),
  targets: z.array(PreviewTarget).max(32),
  once: z.boolean(),
});

export const TerminalSearchMessage = z.object({
  type: z.literal("terminal:search"),
  requestId: z.string().min(1).max(128),
  query: z
    .string()
    .min(1)
    .max(256)
    .regex(/[^\s]/)
    // oxlint-disable-next-line no-control-regex -- NUL is rejected on purpose, the server refuses it too.
    .regex(/^[^\r\n\x00]*$/),
  caseSensitive: z.boolean(),
});

export const PingMessage = z.object({
  type: z.literal("ping"),
  timestamp: z.number(),
});

export const TerminalInputMessage = z.object({
  type: z.literal("terminal:input"),
  data: z.string(),
});

export const TerminalResizeMessage = z.object({
  type: z.literal("terminal:resize"),
  size: TerminalSizeSchema,
});

/**
 * The terminal is in front again after another window, tab or app. tmux sizes
 * a window to the client that was active last, so the node makes this
 * connection's tmux client the latest one. Requires `terminal:focus` in the
 * machine features.
 */
export const TerminalFocusMessage = z.object({
  type: z.literal("terminal:focus"),
});

export const SessionListMessage = z.object({
  type: z.literal("session:list"),
});

export const SessionCreateMessage = z.object({
  type: z.literal("session:create"),
  name: z.string().optional(),
  cwd: z.string().optional(),
  command: z.string().optional(),
});

export const SessionAttachMessage = z.object({
  type: z.literal("session:attach"),
  name: z.string(),
  size: TerminalSizeSchema.optional(),
  capture: z.boolean().optional(),
  // Attach epoch. Echoed back on `session:attached` so the client can reject
  // acks from a superseded attach instead of letting a stale one corrupt its
  // state machine. Optional so older clients/relays stay compatible.
  attachId: z.string().optional(),
});

export const SessionDetachMessage = z.object({
  type: z.literal("session:detach"),
});

export const SessionKillMessage = z.object({
  type: z.literal("session:kill"),
  name: z.string(),
});

export const SessionRenameMessage = z.object({
  type: z.literal("session:rename"),
  oldName: z.string(),
  newName: z.string(),
});

export const FileListMessage = z.object({
  type: z.literal("file:list"),
  path: z.string(),
});

export const FileReadMessage = z.object({
  type: z.literal("file:read"),
  path: z.string(),
});

export const FileStatMessage = z.object({
  type: z.literal("file:stat"),
  path: z.string(),
});

export const FileWatchMessage = z.object({
  type: z.literal("file:watch"),
  path: z.string(),
});

export const FileUnwatchMessage = z.object({
  type: z.literal("file:unwatch"),
  path: z.string(),
});

/**
 * Open a file for a sealed download. The node checks the path and answers
 * `file:opened` with a file ID and key, or `error`. See fileOpen.ts.
 */
export const FileOpenMessage = z.object({
  type: z.literal("file:open"),
  path: z.string(),
});

/** Release a file ID before the socket ends. An unknown ID is ignored. */
export const FileCloseMessage = z.object({
  type: z.literal("file:close"),
  fileId: FileId,
});

export const CommandSendMessage = z.object({
  type: z.literal("command:send"),
  command: z.string(),
});

export const CommandInterruptMessage = z.object({
  type: z.literal("command:interrupt"),
});

export const CommandEofMessage = z.object({
  type: z.literal("command:eof"),
});

export const CommandClearMessage = z.object({
  type: z.literal("command:clear"),
});

export const CommandSuspendMessage = z.object({
  type: z.literal("command:suspend"),
});

export const FileEditReadMessage = z.object({
  type: z.literal("file:edit:read"),
  requestId: z.string().min(1).max(128),
  path: z.string(),
});

export const FileEditSaveMessage = z.object({
  type: z.literal("file:edit:save"),
  requestId: z.string().min(1).max(128),
  path: z.string(),
  content: z.string(),
  revision: FileRevision,
});

// File write/management messages
export const FileWriteMessage = z.object({
  type: z.literal("file:write"),
  path: z.string(),
  content: z.string(),
});

export const FileCreateMessage = z.object({
  type: z.literal("file:create"),
  path: z.string(),
  content: z.string().optional(),
});

export const FileMkdirMessage = z.object({
  type: z.literal("file:mkdir"),
  path: z.string(),
});

export const FileDeleteMessage = z.object({
  type: z.literal("file:delete"),
  path: z.string(),
});

export const FileRenameMessage = z.object({
  type: z.literal("file:rename"),
  oldPath: z.string(),
  newPath: z.string(),
  noReplace: z.boolean().optional(),
});

export const FileUploadMessage = z.object({
  type: z.literal("file:upload"),
  path: z.string(),
  content: z.string(), // base64
  final: z.boolean(),
  ack: z.boolean().optional(),
});

// Pane messages
export const PaneListMessage = z.object({
  type: z.literal("pane:list"),
});

export const PaneSplitMessage = z.object({
  type: z.literal("pane:split"),
  direction: z.enum(["h", "v"]),
});

export const PaneSelectMessage = z.object({
  type: z.literal("pane:select"),
  id: z.string(),
});

/**
 * Zoom a pane, or unzoom the window.
 *
 * Both fields are optional, and both are new. The message used to be a bare
 * toggle against whatever pane tmux happened to consider active, which is two
 * bugs wearing one coat:
 *
 *   - **It raced itself.** Two taps before the `pane:list` announcement landed
 *     applied two toggles and left the button showing the opposite of the
 *     truth. "Sometimes zoom doesn't work" is this: it worked twice.
 *   - **It could zoom the wrong pane.** `resize-pane -t <session>` resolves to
 *     the session's *current* active pane, so a tap on a pane that another
 *     client had just moved away from zoomed something else.
 *
 * `id` says which pane, so the request cannot be re-targeted underneath the
 * user. `zoomed` says the state wanted rather than "change it", which makes
 * the operation idempotent — the same rule `pane:select` already follows by
 * naming a pane instead of stepping. Omitting both keeps the old toggle, so an
 * older web client against a newer relay behaves exactly as it did.
 */
export const PaneZoomMessage = z.object({
  type: z.literal("pane:zoom"),
  id: z.string().optional(),
  zoomed: z.boolean().optional(),
});

/**
 * Move to the next/previous pane of the *current* window.
 *
 * Relative rather than by id on purpose: the client's pane list can be a
 * moment stale, and tmux's own `:.+` / `:.-` targets cannot miss.
 */
export const PaneStepMessage = z.object({
  type: z.literal("pane:step"),
  delta: z.number().int(),
});

export const PaneResizeMessage = z.object({
  type: z.literal("pane:resize"),
  id: z.string(),
  direction: z.enum(["U", "D", "L", "R"]),
  amount: z.number().int().min(1),
});

export const PaneKillMessage = z.object({
  type: z.literal("pane:kill"),
  id: z.string(),
});

// Window messages
export const WindowListMessage = z.object({
  type: z.literal("window:list"),
});

export const WindowCreateMessage = z.object({
  type: z.literal("window:create"),
  name: z.string().optional(),
});

export const WindowSelectMessage = z.object({
  type: z.literal("window:select"),
  id: z.string(),
});

/** Move to the next/previous window, wrapping. See `PaneStepMessage`. */
export const WindowStepMessage = z.object({
  type: z.literal("window:step"),
  delta: z.number().int(),
});

export const WindowKillMessage = z.object({
  type: z.literal("window:kill"),
  id: z.string(),
});

/**
 * Swap two panes. `direction` swaps with the neighbour that way, as the
 * mobile controls do. `target` swaps with that pane, which may sit in another
 * window of the attached session, for a drag in the sidebar grid. Exactly one
 * of the two is set. The rule lives on `ClientMessage`, because a union member
 * must stay a plain object schema.
 */
export const PaneSwapMessage = z.object({
  type: z.literal("pane:swap"),
  id: z.string(),
  direction: z.enum(["U", "D", "L", "R"]).optional(),
  target: z.string().optional(),
});

/**
 * Move a pane into another window of the attached session. tmux splits the
 * active pane of `windowId`, beside it for `h` and below it for `v`. The moved
 * pane becomes active and its window the current one.
 */
export const PaneJoinMessage = z.object({
  type: z.literal("pane:join"),
  id: z.string(),
  windowId: z.string(),
  direction: z.enum(["h", "v"]),
});

/**
 * Move a pane out into a new window of the attached session. The new window
 * becomes the current one.
 */
export const PaneBreakMessage = z.object({
  type: z.literal("pane:break"),
  id: z.string(),
});

export const WindowRenameMessage = z.object({
  type: z.literal("window:rename"),
  id: z.string(),
  name: z.string(),
});

export const WindowLayoutMessage = z.object({
  type: z.literal("window:layout"),
  preset: z.enum(["even-horizontal", "even-vertical", "main-horizontal", "main-vertical", "tiled"]),
});

export const LayoutRotateMessage = z.object({
  type: z.literal("layout:rotate"),
});

export const TmuxPrefixMessage = z.object({
  type: z.literal("tmux:prefix"),
});

export const TmuxCopyModeMessage = z.object({
  type: z.literal("tmux:copy-mode"),
});

/**
 * Scroll the active application or shell history. Positive scrolls upward.
 * Mouse-aware apps receive wheel events. Alternate-screen apps without mouse
 * support receive arrow keys. Shell history and explicit copy mode use tmux.
 *
 * Bounded so one message cannot ask tmux to walk an unbounded history, and so
 * a client bug cannot turn a flick into a hang.
 */
export const TmuxScrollMessage = z.object({
  type: z.literal("tmux:scroll"),
  lines: z.number().int().min(-500).max(500),
});

/**
 * Jump the view to an absolute point in the pane's history.
 *
 * `position` counts lines back from the live output, matching tmux's
 * `scroll_position`, so 0 means the bottom. This is what a scrollbar thumb
 * needs: a drag names a place in the history, not a number of lines to travel,
 * and deriving the delta on the client would race every line of output that
 * arrives mid-drag. The relay reads the pane's current position and moves the
 * difference.
 */
export const TmuxScrollToMessage = z.object({
  type: z.literal("tmux:scroll-to"),
  position: z.number().int().min(0),
});

/** Ask for the attached pane's scroll position — see `tmux:scroll-state`. */
export const TmuxScrollStateRequest = z.object({
  type: z.literal("tmux:scroll-state"),
});

/**
 * Leave copy mode, returning the pane to live output.
 *
 * Explicit rather than inferred from a scroll back to the bottom: tmux stays
 * in copy mode at the bottom of the history, where keystrokes are copy-mode
 * commands rather than input, and a user who has finished scrolling expects to
 * be able to type.
 */
export const TmuxExitCopyModeMessage = z.object({
  type: z.literal("tmux:exit-copy-mode"),
});

const PanePasteStatus = z.object({
  type: z.literal("pane:paste:status"),
  requestId: z.string().min(1).max(128),
});

const PanePasteMessage = z.object({
  requestId: z.string().min(1).max(128).optional(),
  type: z.literal("pane:paste"),
  id: z.string().min(1),
  command: z.string().min(1),
  text: z.string().min(1).max(32768),
  submit: z.boolean().optional(),
});

export const PaneCaptureMessage = z.object({
  type: z.literal("pane:capture"),
  id: z.string(),
});

export const SessionWindowsMessage = z.object({
  type: z.literal("session:windows"),
  name: z.string(),
});

/**
 * One dictation, named by the client.
 *
 * The id lets the client tell a late reply for a dictation it already
 * cancelled from the one it is running now.
 */
const DictationId = z.string().min(1).max(64);

/**
 * Start a dictation. The relay opens a session on the optional speech
 * service and answers `dictation:ready`, or `dictation:error` when the
 * service is missing or full. Offered only when `auth:success.features`
 * has `dictation`. A second start cancels the first.
 */
export const DictationStartMessage = z.object({
  type: z.literal("dictation:start"),
  id: DictationId,
});

/**
 * Audio for a running dictation: 16 kHz mono PCM, signed 16-bit little
 * endian, base64. Frames of 100 to 250 ms keep latency low and stay far
 * under the cap.
 */
export const DictationAudioMessage = z.object({
  type: z.literal("dictation:audio"),
  id: DictationId,
  pcm: z
    .string()
    .max(64 * 1024)
    .regex(/^[A-Za-z0-9+/]*={0,2}$/),
});

/** Done talking. Remaining audio is transcribed, then `dictation:done`. */
export const DictationStopMessage = z.object({
  type: z.literal("dictation:stop"),
  id: DictationId,
});

/** Drop the dictation. Text not yet sent is discarded. */
export const DictationCancelMessage = z.object({
  type: z.literal("dictation:cancel"),
  id: DictationId,
});

const HubRequestBase = z.object({
  type: z.literal("hub:request"),
  requestId: HubRequestId,
});

/**
 * Ask the hub for its own data, on channel H. `op` picks the operation and
 * its fields. The hub answers with one `hub:result` carrying `requestId`.
 * See hub.ts. Targets of `updates:start` must not repeat, a rule on
 * `ClientMessage`.
 */
export const HubRequestMessage = z.discriminatedUnion("op", [
  HubRequestBase.extend({ op: z.literal("machines:list") }),
  HubRequestBase.extend({ op: z.literal("document:get"), name: UserDocumentName }),
  HubRequestBase.extend({
    op: z.literal("document:put"),
    name: UserDocumentName,
    ifMatch: z.string().min(1).max(256),
    text: z.string(),
  }),
  HubRequestBase.extend({ op: z.literal("updates:status") }),
  HubRequestBase.extend({ op: z.literal("updates:check") }),
  HubRequestBase.extend({
    op: z.literal("updates:start"),
    id: UpdateIDSchema,
    snapshot: UpdateIDSchema,
    targets: z.array(UpdateIDSchema).min(1).max(UPDATE_TARGETS_MAX),
  }),
  HubRequestBase.extend({ op: z.literal("updates:job"), id: UpdateIDSchema }),
  HubRequestBase.extend({ op: z.literal("updates:cancel"), id: UpdateIDSchema }),
  HubRequestBase.extend({ op: z.literal("file:ticket"), machine: MachineId, fileId: FileId }),
]);

/** List the paired devices of this machine. Answered by `device:listed`. */
export const DeviceListMessage = z.object({
  type: z.literal("device:list"),
});

/** Rename a paired device. Answered by `device:listed`. */
export const DeviceRenameMessage = z.object({
  type: z.literal("device:rename"),
  id: DeviceId,
  name: DeviceName,
});

/**
 * Remove a paired device and close its sockets. A device may revoke itself.
 * Answered by `device:listed` before any socket closes.
 */
export const DeviceRevokeMessage = z.object({
  type: z.literal("device:revoke"),
  id: DeviceId,
});

/**
 * Register an invite as a pairing code of this machine. `psk` is psk_pair
 * derived for this machine from the invite secret. Answered by
 * `device:invited`.
 */
export const DeviceInviteMessage = z.object({
  type: z.literal("device:invite"),
  codeId: PairCodeId,
  psk: InvitePsk,
});

/** Make a pairing code on this machine. Answered by `pair:created`. */
export const PairCreateMessage = z.object({
  type: z.literal("pair:create"),
});

const ClientMessageUnion = z.discriminatedUnion("type", [
  TerminalSearchMessage,
  TerminalPreviewMessage,
  RepoRequest,
  RepoWatchMessage,
  RepoUnwatchMessage,
  PingMessage,
  TerminalInputMessage,
  TerminalResizeMessage,
  TerminalFocusMessage,
  SessionListMessage,
  SessionCreateMessage,
  SessionAttachMessage,
  SessionDetachMessage,
  SessionKillMessage,
  SessionRenameMessage,
  FileListMessage,
  FileReadMessage,
  FileStatMessage,
  FileWatchMessage,
  FileUnwatchMessage,
  FileOpenMessage,
  FileCloseMessage,
  FileWriteMessage,
  FileEditReadMessage,
  FileEditSaveMessage,
  FileCreateMessage,
  FileMkdirMessage,
  FileDeleteMessage,
  FileRenameMessage,
  FileUploadMessage,
  CommandSendMessage,
  CommandInterruptMessage,
  CommandEofMessage,
  CommandClearMessage,
  CommandSuspendMessage,
  PaneListMessage,
  PaneSplitMessage,
  PaneSelectMessage,
  PaneZoomMessage,
  PaneStepMessage,
  PaneResizeMessage,
  PaneKillMessage,
  WindowListMessage,
  WindowCreateMessage,
  WindowSelectMessage,
  WindowStepMessage,
  WindowKillMessage,
  PaneSwapMessage,
  PaneJoinMessage,
  PaneBreakMessage,
  WindowRenameMessage,
  WindowLayoutMessage,
  LayoutRotateMessage,
  TmuxPrefixMessage,
  TmuxCopyModeMessage,
  TmuxScrollMessage,
  TmuxScrollToMessage,
  TmuxScrollStateRequest,
  TmuxExitCopyModeMessage,
  PanePasteMessage,
  PanePasteStatus,
  PaneCaptureMessage,
  SessionWindowsMessage,
  DictationStartMessage,
  DictationAudioMessage,
  DictationStopMessage,
  DictationCancelMessage,
  HubRequestMessage,
  DeviceListMessage,
  DeviceRenameMessage,
  DeviceRevokeMessage,
  DeviceInviteMessage,
  PairCreateMessage,
]);

/**
 * Every client message. Rules that span fields of one member run here,
 * after the member parsed. The Go `Validate` methods report the same fields.
 */
export const ClientMessage = ClientMessageUnion.superRefine((msg, ctx) => {
  if (msg.type === "hub:request" && msg.op === "updates:start") {
    if (new Set(msg.targets).size !== msg.targets.length) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["targets"],
        message: "Duplicate component selection",
      });
    }
    return;
  }
  if (msg.type !== "pane:swap") return;
  const hasDirection = msg.direction !== undefined;
  const hasTarget = msg.target !== undefined;
  if (hasDirection === hasTarget) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: [hasTarget ? "target" : "direction"],
      message: "Set exactly one of direction or target",
    });
  }
});

export type ClientMessage = z.infer<typeof ClientMessage>;
export type PingMessage = z.infer<typeof PingMessage>;
export type TerminalInputMessage = z.infer<typeof TerminalInputMessage>;
export type TerminalResizeMessage = z.infer<typeof TerminalResizeMessage>;
export type TerminalFocusMessage = z.infer<typeof TerminalFocusMessage>;
export type SessionListMessage = z.infer<typeof SessionListMessage>;
export type SessionCreateMessage = z.infer<typeof SessionCreateMessage>;
export type SessionAttachMessage = z.infer<typeof SessionAttachMessage>;
export type SessionDetachMessage = z.infer<typeof SessionDetachMessage>;
export type SessionKillMessage = z.infer<typeof SessionKillMessage>;
export type SessionRenameMessage = z.infer<typeof SessionRenameMessage>;
export type FileListMessage = z.infer<typeof FileListMessage>;
export type FileReadMessage = z.infer<typeof FileReadMessage>;
export type FileStatMessage = z.infer<typeof FileStatMessage>;
export type FileWatchMessage = z.infer<typeof FileWatchMessage>;
export type FileUnwatchMessage = z.infer<typeof FileUnwatchMessage>;
export type FileOpenMessage = z.infer<typeof FileOpenMessage>;
export type FileCloseMessage = z.infer<typeof FileCloseMessage>;
export type FileWriteMessage = z.infer<typeof FileWriteMessage>;
export type FileCreateMessage = z.infer<typeof FileCreateMessage>;
export type FileMkdirMessage = z.infer<typeof FileMkdirMessage>;
export type FileDeleteMessage = z.infer<typeof FileDeleteMessage>;
export type FileRenameMessage = z.infer<typeof FileRenameMessage>;
export type FileUploadMessage = z.infer<typeof FileUploadMessage>;
export type CommandSendMessage = z.infer<typeof CommandSendMessage>;
export type CommandInterruptMessage = z.infer<typeof CommandInterruptMessage>;
export type CommandEofMessage = z.infer<typeof CommandEofMessage>;
export type CommandClearMessage = z.infer<typeof CommandClearMessage>;
export type CommandSuspendMessage = z.infer<typeof CommandSuspendMessage>;
export type PaneListMessage = z.infer<typeof PaneListMessage>;
export type PaneSplitMessage = z.infer<typeof PaneSplitMessage>;
export type PaneSelectMessage = z.infer<typeof PaneSelectMessage>;
export type PaneZoomMessage = z.infer<typeof PaneZoomMessage>;
export type PaneStepMessage = z.infer<typeof PaneStepMessage>;
export type PaneResizeMessage = z.infer<typeof PaneResizeMessage>;
export type PaneKillMessage = z.infer<typeof PaneKillMessage>;
export type WindowListMessage = z.infer<typeof WindowListMessage>;
export type WindowCreateMessage = z.infer<typeof WindowCreateMessage>;
export type WindowSelectMessage = z.infer<typeof WindowSelectMessage>;
export type WindowStepMessage = z.infer<typeof WindowStepMessage>;
export type WindowKillMessage = z.infer<typeof WindowKillMessage>;
export type PaneSwapMessage = z.infer<typeof PaneSwapMessage>;
export type PaneJoinMessage = z.infer<typeof PaneJoinMessage>;
export type PaneBreakMessage = z.infer<typeof PaneBreakMessage>;
export type WindowRenameMessage = z.infer<typeof WindowRenameMessage>;
export type WindowLayoutMessage = z.infer<typeof WindowLayoutMessage>;
export type LayoutRotateMessage = z.infer<typeof LayoutRotateMessage>;
export type TmuxPrefixMessage = z.infer<typeof TmuxPrefixMessage>;
export type TmuxCopyModeMessage = z.infer<typeof TmuxCopyModeMessage>;
export type TmuxScrollMessage = z.infer<typeof TmuxScrollMessage>;
export type TmuxScrollToMessage = z.infer<typeof TmuxScrollToMessage>;
export type TmuxScrollStateRequest = z.infer<typeof TmuxScrollStateRequest>;
export type TmuxExitCopyModeMessage = z.infer<typeof TmuxExitCopyModeMessage>;
export type PaneCaptureMessage = z.infer<typeof PaneCaptureMessage>;
export type SessionWindowsMessage = z.infer<typeof SessionWindowsMessage>;
export type DictationStartMessage = z.infer<typeof DictationStartMessage>;
export type DictationAudioMessage = z.infer<typeof DictationAudioMessage>;
export type DictationStopMessage = z.infer<typeof DictationStopMessage>;
export type DictationCancelMessage = z.infer<typeof DictationCancelMessage>;
export type HubRequestMessage = z.infer<typeof HubRequestMessage>;
export type DeviceListMessage = z.infer<typeof DeviceListMessage>;
export type DeviceRenameMessage = z.infer<typeof DeviceRenameMessage>;
export type DeviceRevokeMessage = z.infer<typeof DeviceRevokeMessage>;
export type DeviceInviteMessage = z.infer<typeof DeviceInviteMessage>;
export type PairCreateMessage = z.infer<typeof PairCreateMessage>;
