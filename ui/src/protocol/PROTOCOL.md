# Protocol Reference

Every message between the browser and the tmuxde server, as defined in
`ui/src/protocol`, imported as `@/protocol`.

`clientMessages.ts` and `serverMessages.ts` hold Zod discriminated unions,
one JSON object per message on `/_relay`. Each message travels sealed in one
binary WebSocket frame, see [Wire encryption](#wire-encryption). `codec.ts`
validates both directions. **73** client types and **41** server types, the
`repo:*` types from `repository.ts` included. The Go server has a hand written
type for each one in `internal/protocol/client` and `internal/protocol/server`.
`fixtures/` holds a sample of every type plus invalid cases, and both the
Vitest fixture test (`fixtures.test.ts`) and the Go contract test
(`internal/protocol/contract_test.go`) check them.

---

## Client → server

### Authentication and keep-alive

No message carries the token. The browser proves `AUTH_TOKEN` with the hub
handshake on channel H, within 3 seconds of the upgrade. `auth` is an
unknown type and gets `INVALID_MESSAGE`.

| Type | Fields | Description |
| --- | --- | --- |
| `ping` | `timestamp: number` | Latency measurement. Travels on H |

### Hub requests

| Type | Fields | Description |
| --- | --- | --- |
| `hub:request` | `requestId`, `op`, fields of the operation | Asks the hub for its own data. Travels on H. See [Hub requests on H](#hub-requests-on-h) |

### Sessions

| Type | Fields | Description |
| --- | --- | --- |
| `session:list` | None | List all tmux sessions |
| `session:create` | `name?`, `cwd?`, `command?` | Create a session |
| `session:attach` | `name`, `size?`, `capture?`, `attachId?` | Attach to a session |
| `session:detach` | None | Detach from the current session |
| `session:kill` | `name` | Kill a session |
| `session:rename` | `oldName`, `newName` | Rename a session |
| `session:windows` | `name` | Windows and panes for a session |

`attachId` is an attach epoch, echoed back on `session:attached` so a client can
reject the acknowledgement of a superseded attach instead of letting a stale one
corrupt its state machine. Optional, so older clients stay compatible.

### Terminal I/O

| Type | Fields | Description |
| --- | --- | --- |
| `terminal:input` | `data: string` | Keystrokes to the PTY |
| `terminal:resize` | `size: { cols, rows }` | Resize the terminal |
| `terminal:focus` | None | Terminal is in front again. Requires `terminal:focus` in machine features |

`cols` is 1 to 1000, `rows` 1 to 500.

tmux sizes a window to the client that was active last, the `latest` value of
its `window-size` option. Another browser, device or reconnecting tab attached
to the same session can take the window size away. `terminal:focus` gives it
back: the node sends `SIGWINCH` to the connection's tmux client, which reports
its unchanged size and becomes the latest client. A same-size
`terminal:resize` cannot do this, since the node drops repeats and the kernel
sends no signal for an unchanged size. The browser sends it when its window
gains focus or its tab becomes visible, only while a session is attached.
Without an attach the node ignores it and replies nothing. Older agents end
their stream on an unknown type, so the browser checks the selected machine's
features first.

### Panes

| Type | Fields | Description |
| --- | --- | --- |
| `pane:list` | None | Panes in the active window |
| `pane:split` | `direction: "h" \| "v"` | Split the active pane. New pane starts in its folder |
| `pane:select` | `id` | Focus a pane and show its window |
| `pane:step` | `delta: integer` | Focus the next pane of the current window, or the previous one when `delta` is negative |
| `pane:zoom` | `id?`, `zoomed?` | Zoom a pane, the active one without `id`. Without `zoomed` it toggles |
| `pane:resize` | `id`, `direction: "U"\|"D"\|"L"\|"R"`, `amount` | Resize a pane |
| `pane:swap` | `id`, `direction?: "U"\|"D"\|"L"\|"R"`, `target?` | Swap a pane with its neighbour toward `direction`, or with pane `target`. Exactly one of the two |
| `pane:join` | `id`, `windowId`, `direction: "h" \| "v"` | Move a pane into window `windowId`, beside its active pane for `h` or below it for `v` |
| `pane:break` | `id` | Move a pane out into a new window |
| `pane:kill` | `id` | Kill a pane |
| `pane:paste:status` | `requestId` | Read the correlated delivery result in the attached session. A running request answers when checked after completion. Nodes retain up to 1024 receipts in memory. |
| `pane:paste` | `id`, `command`, `text`, optional `submit`, `requestId` | Paste into selected pane in attached session if foreground command matches. Send Enter only when submit is true. |
| `pane:capture` | `id` | Capture a pane's contents as text |

Every pane and window id in these messages must belong to the attached session.
The server answers `PANE_NOT_FOUND` or `WINDOW_NOT_FOUND` for the first one that
does not, and runs nothing. A swap with `target` runs `swap-pane -s id -t target`.
The panes may sit in different windows, and each window activates the pane it
received. A join makes the moved pane active and shows its window. A window left
without panes closes. A join into the pane's own window fails with the tmux
error while the pane is the active pane there, since tmux splits that pane. A
break opens the new window at the first free index of the attached session and
shows it. On the only pane of a window, tmux moves that window to a new index.
None of the three has a reply of its own. `window:changed` and `pane:changed`
follow, as for every layout change.

### Windows

| Type | Fields | Description |
| --- | --- | --- |
| `window:list` | None | Windows in the active session |
| `window:create` | `name?` | Create a window |
| `window:select` | `id` | Focus a window |
| `window:step` | `delta: integer` | Next window, or the previous one when `delta` is negative. Wraps |
| `window:rename` | `id`, `name` | Rename a window |
| `window:kill` | `id` | Kill a window |
| `window:layout` | `preset` | Apply a tmux layout |
| `layout:rotate` | None | Rotate the current layout |

`preset` is one of `even-horizontal`, `even-vertical`, `main-horizontal`,
`main-vertical`, `tiled`.

### tmux control

| Type | Fields | Description |
| --- | --- | --- |
| `tmux:prefix` | None | Send the tmux prefix key |
| `tmux:copy-mode` | None | Enter copy mode |
| `tmux:scroll` | `lines: number` | Scroll active pane up for positive values, down for negative values. Range: -500 to 500 |
| `tmux:scroll-to` | `position: number` | Jump to position in tmux history, measured in lines above live output |
| `tmux:scroll-state` | No fields | Request current history position and copy-mode state |
| `tmux:exit-copy-mode` | No fields | Leave copy mode |

Relative scrolling sends mouse wheel events to apps with mouse reporting enabled.
Alternate-screen apps without mouse support receive arrow keys. Normal shell
output uses tmux history. Explicit copy mode keeps history scrolling until exited.
Mouse events target center of active pane. Scrollbar history size is zero while
app handles scrolling, so shell history rail stays hidden during TUI use.

### Commands

| Type | Fields | Description |
| --- | --- | --- |
| `command:send` | `command: string` | Send a command, appending Enter |
| `command:interrupt` | None | Ctrl+C |
| `command:eof` | None | Ctrl+D |
| `command:clear` | None | Clear the screen |
| `command:suspend` | None | Ctrl+Z |

### Files

| Type | Fields | Description |
| --- | --- | --- |
| `file:list` | `path` | List a directory |
| `file:read` | `path` | Read a file (truncated above 100 KB) |
| `file:stat` | `path` | File metadata |
| `file:write` | `path`, `content` | Overwrite a file (max 1 MB). The browser sends a save of 64 KiB or more, `file:edit:save` included, on a socket of its own, so the frame never sits ahead of terminal input |
| `file:create` | `path`, `content?` | Create a file |
| `file:mkdir` | `path` | Create a directory |
| `file:delete` | `path` | Delete a file or directory |
| `file:rename` | `oldPath`, `newPath`, `noReplace?` | Rename or move |
| `file:upload` | `path`, `content` (base64), `final`, `ack?` | Chunked upload (max 1 GiB with `file:upload:1gib` in machine features, otherwise 10 MiB). With `ack: true`, each chunk returns `file:op:result` with `final` echoed after write completes. Wait for acknowledgement before sending next chunk. Requires `file:upload:ack` in `auth:success.features`. General file transfers use a dedicated machine-bound socket. Closing it discards partial files; final acknowledgement confirms atomic replacement. Transfers do not resume after disconnect. |
| `file:watch` | `path` | Watch a directory (`depth: 0`) |
| `file:unwatch` | `path` | Stop watching |
| `file:open` | `path` | Open a file for a sealed download. See [Sealed file downloads](#sealed-file-downloads) |
| `file:close` | `fileId` | Release a file ID early. An unknown ID is ignored. No reply |

Every one of these passes the `ALLOWED_PATHS` guard before touching the disk.
They run in arrival order among themselves, beside terminal messages, see
[Node message order](#node-message-order). `file:open` and `file:close` are
answered by the sealed endpoint in arrival order.

### Devices

Devices pair with the server only. Its sealed endpoint, machine `local`,
answers these itself, on a device mode socket only. An agent answers each
with `INVALID_MESSAGE`. See [Device management](#device-management).

| Type | Fields | Description |
| --- | --- | --- |
| `device:list` | None | Devices paired with the server |
| `device:rename` | `id`, `name` | Rename a paired device |
| `device:revoke` | `id` | Unpair a device and close its sockets on the server and every agent |
| `pair:create` | None | Make a pairing code on the server |
| `node-key:list` | None | Node keys of the agents. Only the server, machine `local`, answers. Agents answer `INVALID_MESSAGE` |

### Repository viewer

Requires `repo:request` in `auth:success.features`, file read access, and a pane
inside attached session. Each request receives `repo:result` with matching
`requestId`, including permission denials and errors.

```ts
{
  type: "repo:request";
  requestId: string;
  id: string; // Target pane ID. Required for every action.
  action: "context" | "roots" | "workspace" | "list" | "read" | "status" | "diff" | "log" | "show" | "search" | "stage" | "unstage" | "discard";
  path?: string;
  file?: string;
  scope?: "unstaged" | "staged" | "untracked";
  skip?: number; // log: commits to pass over. Integer, 0 to 1,000,000.
  all?: boolean; // log: every branch, tag and remote branch, not only HEAD.
  commit?: string; // show: 7 to 64 lowercase hex characters.
}
```

`context` resolves current pane directory from tmux. If Git metadata fails after locating a guarded work tree, the error includes a `context` object with pane path, work tree root and null branch. Clients can still browse files and discover child repositories. `list` defaults to that
directory. `read` requires `path`. `status` and `diff` accept captured context
in `path` so changing pane directory does not silently switch repositories.
`diff` requires `file`, relative to repository root, and `scope`.
Untracked nested work trees appear in `roots`. Request their status separately
to get their changed files. Parent status omits the untracked directory marker.

`roots` requires `repo:roots`. It finds work trees under `path` or the pane
directory, including the directory itself. Discovery skips symlinks, denied
paths and Git internals. It also skips dependency, build and cache folders
such as `node_modules`, `.venv`, `target` and `.cache`, and stops 6 folder
levels below the start. Machines set both with `TMUXDE_REPO_SCAN_EXCLUDE` and
`TMUXDE_REPO_SCAN_DEPTH`. Stopping at the depth limit is not truncation. A
partial scan sets `truncated`. The default limits are 5 seconds, 100,000
entries and 128 roots. Use each returned path for its own history and commit
requests.

`workspace` requires `repo:workspace`. It runs the same discovery as `roots`
and adds a short status for each work tree: `branch`, `changes`, the number of
changed entries, and `truncated`. Clients can show counts for every repository
without one `status` request each. The requested directory itself gets no
summary, since the pane status covers it. Summaries share one 5 second
deadline and stop after 64 roots. A root past either limit has no `summary`.
A root whose status failed has `error` instead. Request `status` for a root
to get its entries.

Reads and searches may answer out of order: `context`, `roots`,
`workspace`, `list`, `read`, `baseline`, `status`, `diff`, `log`, `show`,
`search` and `content-search` run beside the connection's other messages, 4
at a time. Mutations keep message order, with each other and with file
messages. A read or search sent after a mutation starts after that mutation
answers. A newer `search` or `content-search` from the same connection
cancels the older one, which answers kind `error` with "Request canceled".
See [Node message order](#node-message-order).

`log` and `show` require `repo:history` in `auth:success.features`. `log`
pages history from `HEAD`, 100 commits per page, starting after `skip`
commits. With `all: true`, which requires `repo:graph` in
`auth:success.features`, `log` walks every local branch, tag and remote
branch as well as `HEAD`. Both walks use Git's default order, newest commit
date first, so the first page streams without a walk of the whole history.
When commit dates disagree a parent can come before one of its children, so
a client that draws lanes orders the loaded commits itself. Pages continue
the same order. Other actions ignore `all`. `show`
requires `commit` and answers its metadata and whole patch. A merge is compared with its first parent. A root commit is compared with an
empty tree. Files whose path file policy denies are left out and counted in
`hidden`. History reads also disable signature verification, mailmap and
notes, so a repository setting never runs a GPG program.

All paths pass server file policy. Git roots, worktree metadata, and common Git
directories must remain inside allowed paths. Git configuration includes,
configured filters, object alternates, and metadata symlinks are refused. Git
reads disable hooks, external diffs, text conversion, filesystem monitors,
optional index writes, and network protocols. Each Git command has a 5 second
timeout and a 512 KiB output limit. Text reads stop at 100 KiB. Directory and
status results stop at 2,000 entries and report truncation. Binary content is
flagged. Repository actions never stage, commit, restore, or write files.

### Repository watch

Requires `repo:watch` in `auth:success.features`. The server pushes
`repo:changed` while the repository of a pane changes, so the client does not
have to poll.

| Type | Fields | Description |
| --- | --- | --- |
| `repo:watch` | `id`, `path?` | Watch the repository of pane `id`. Answered by `repo:watch:result` |
| `repo:unwatch` | `root` | Stop the watch of `root`, as `repo:watch:result` named it. No reply |

`id` follows the ownership rule of `repo:request`: the pane must belong to the
attached session, and its folder comes from tmux. `path` is the captured
context folder, absolute, checked against allowed paths. An empty or relative
`path` is refused. A second watch of a watched root answers `ok` again and
changes nothing. A connection holds at most 4 repository watches. All end when
the connection closes, so a client sends `repo:watch` again after it
reconnects. Watches start beside the connection's other messages, in order
with `repo:unwatch`, so a slow start never holds up typing.

The server watches the Git directory, and the common directory of a linked
work tree, for `HEAD`, `ORIG_HEAD`, `MERGE_HEAD`, `CHERRY_PICK_HEAD`,
`REBASE_HEAD`, `REVERT_HEAD`, `index`, `packed-refs` and everything under
`refs`. Lock files are ignored. It watches the work tree one directory at a
time, at most 4,096 directories and 5 seconds of walking. It never follows
symlinks, skips `.git` entries, paths the file policy denies and directories
Git ignores, and drops editor temp files. Events are coalesced: a batch goes
out 250 ms after the last event, and at most 1 second after the first.

### Dictation

Requires `dictation` in `auth:success.features`, which the server sends only
while the optional speech service answers its health check. Starting and
feeding audio need write access. Stop and cancel only end what this
connection started.

| Type | Fields | Description |
| --- | --- | --- |
| `dictation:start` | `id` | Open a speech session. A second start cancels the first |
| `dictation:audio` | `id`, `pcm` | Audio frame: 16 kHz mono PCM16 little endian, base64, at most 64 KiB |
| `dictation:stop` | `id` | Done talking. The rest is transcribed, then `dictation:done` |
| `dictation:cancel` | `id` | Drop the session. Text not yet sent is discarded |

`id` is 1 to 64 characters, chosen by the client, so a late reply for a
cancelled dictation can be ignored. Frames of 100 to 250 ms work well. The
client holds audio until `dictation:ready`. The server queues at most 1 MiB
toward the speech service before answering `OVERLOADED`, and ends any
session after 15 minutes. The service stops taking audio at 10 minutes.
None of these messages are queued across a reconnect.

## Server → client

### Authentication, keep-alive, errors

| Type | Fields | Description |
| --- | --- | --- |
| `auth:success` | `serverVersion` | First message on H after the hub confirm |
| `pong` | `timestamp` | Reply to `ping` |
| `error` | `code`, `message` | Error response, e.g. `RATE_LIMITED` |
| `server:info` | `hostname`, `platform`, `uptime` | Sent right after `auth:success` |
| `hub:result` | `requestId`, `ok`, `result` or `error` | Answers one `hub:request`. Travels on H |

A wrong token gets the plaintext alert `auth` instead of a message, then the
socket closes. No `auth:failure` type exists. `error` travels on H when the
hub sends it and on N when the node sends it. Hub codes are
`MACHINE_OFFLINE`, `MACHINE_REQUIRED`, `WRONG_CHANNEL`, `RATE_LIMITED` and
`INVALID_MESSAGE`. A node message that fails on the node gets
`HANDLER_ERROR` on N.

### Sessions

| Type | Fields | Description |
| --- | --- | --- |
| `session:list` | `sessions: SessionInfo[]` | Full session list. Answers `session:list`, follows a rename, and the Go server also pushes it unasked when its session poll sees a name, id, window count or attached flag change. Clients match sessions by `id`, so a rename arrives as the same id under a new name |
| `session:created` | `session: SessionInfo` | A session was created |
| `session:killed` | `name` | A session was killed |
| `session:activity` | `name`, `activity` | Activity timestamp updated |
| `session:exited` | `name`, `exitCode?` | The session's process exited, or the attached tmux client ended. The web drops the active session on it |
| `session:attached` | `name`, `attachId?` | Attach acknowledged |
| `session:windows` | `name`, `windows[]`, `panes[]` | Response to `session:windows` |

### Terminal

| Type | Fields | Description |
| --- | --- | --- |
| `terminal:output` | `data: string` | PTY output |
| `tmux:scroll-state` | `position`, `historySize`, `paneHeight`, `inMode` | History position and copy-mode state after scrolling or polling |

### Panes and windows

| Type | Fields | Description |
| --- | --- | --- |
| `pane:list` | `panes: PaneInfo[]`, `windowId` | Response to `pane:list` |
| `pane:changed` | `panes: PaneInfo[]`, `windowId` | Pane layout changed |
| `pane:paste:result` | `requestId`, `success`, optional `error` | Confirms the tmux paste operation for a correlated request. |
| `pane:captured` | `id`, `content` | Response to `pane:capture` |
| `window:list` | `windows: WindowInfo[]`, `sessionName` | Response to `window:list` |
| `window:changed` | `windows: WindowInfo[]`, `sessionName` | Window set changed |

### Files

| Type | Fields | Description |
| --- | --- | --- |
| `file:list` | `path`, `entries: FileEntry[]` | Directory listing |
| `file:content` | `path`, `content`, `truncated` | File contents |
| `file:stat` | `stat: FileStat` | File metadata |
| `file:changed` | `path`, `event` | Filesystem change event |
| `file:write:result` | `path`, `success`, `error?`, `size?` | Result of `file:write` |
| `file:op:result` | `op`, `path`, `success`, `error?` | Result of create/mkdir/delete/rename/upload |
| `file:opened` | `path`, `fileId`, `key`, `size`, `chunkSize` | Answers `file:open`. See [Sealed file downloads](#sealed-file-downloads) |

### Devices

| Type | Fields | Description |
| --- | --- | --- |
| `device:listed` | `devices: DeviceInfo[]` | Answers `device:list`, `device:rename` and `device:revoke` |
| `pair:created` | `code`, `expires` | Answers `pair:create` |
| `node-key:listed` | `keys: { machineId, name, publicKey }[]` | Answers `node-key:list`. One entry per agent whose node key the hub pinned, by machine ID, at most 256. `publicKey` is pk_A in standard base64, 1216 bytes. `local` is not listed. See [Agent node keys](#agent-node-keys) |

### Repository results

`repo:result` contains `requestId` and `result`. `result.kind` selects one shape:

| Kind | Fields |
| --- | --- |
| `context` | `path`, `root: string \| null`, `branch: string \| null` |
| `roots` | `roots: string[]`, `truncated` |
| `workspace` | `roots: { root, summary?: { branch: string \| null, changes, truncated }, error? }[]`, `truncated` |
| `list` | `path`, `entries: FileEntry[]`, `truncated` |
| `read` | `path`, `content`, `truncated`, `binary` |
| `status` | `root`, `branch`, `entries: { path, originalPath?, index, worktree }[]`, `truncated` |
| `diff` | `path`, `scope`, `content`, `truncated`, `binary` |
| `log` | `root: string \| null`, `branch: string \| null`, `skip`, `commits: Commit[]`, `more` |
| `show` | `root`, `commit: Commit & { email, committer, committerDate, body }`, `files: CommitFile[]`, `hidden`, `truncated` |
| `error` | `message` |

`Commit` is `{ hash, parents: string[], author, date, subject, refs: string[] }`.
`date` is the author date in ISO 8601. `refs` are decorations as Git prints
them, such as `HEAD -> main` or `tag: v1`. `more` is true when older commits
exist past the page.

`CommitFile` is `{ path, originalPath?, status, additions, deletions, binary,
patch }`. `status` is the Git raw status letter (`A`, `M`, `D`, `R`, `C`,
`T`). `originalPath` is set for renames and copies. Counts are null for binary
files. `patch` is this file's section of the patch from its `diff --git` line,
and is empty when output reached the size limit before it. `truncated` marks a
patch cut at the output limit or a commit with more than 2,000 files.

Status paths are relative to repository root. `index` and `worktree` preserve
Git porcelain status characters, including spaces and `?` for untracked files.
Renames include `originalPath`. Outside Git repositories, context and status
return null root and branch. Detached HEAD returns null branch. Staged diffs
also work before first commit.

### Repository watch events

| Type | Fields | Description |
| --- | --- | --- |
| `repo:watch:result` | `root: string \| null`, `ok`, `partial`, `message?` | Answer to `repo:watch`. Sent again when the watch turns partial |
| `repo:changed` | `root`, `git`, `refs`, `paths: string[]`, `truncated` | Something changed in a watched repository |

`ok` false means no events come. `message` says why: not attached, pane not
found, not a repository, access denied, too many repository watchers, or a
watch that failed to start. Refusals never come as `error`, so a client falls
back to polling without a toast. `root` is null when no repository was found.
`partial` is true when the directory or time cap stopped the first walk, so
part of the work tree is not watched and the client keeps its regular poll.
Folders made later, and folders a changed ignore rule uncovers, are walked
too. When such a walk hits a cap, the server sends `repo:watch:result` for
the watched root once more, with `ok` and `partial` true.

`paths` are work tree paths relative to `root` with forward slashes, deduped
and sorted, at most 64. Ignored paths never appear, and a batch of only
ignored paths sends nothing. `truncated` is true when more paths changed,
events were lost or a `.gitignore` or `info/exclude` changed, and the client
should treat everything as changed. `git` is true when HEAD, the index or
refs changed. `refs` is true when `HEAD`, `packed-refs` or anything under
`refs` changed, so history and the commit graph may differ. An index only
change, such as `git add` or the index refresh of `git status`, sets `git`
without `refs`. Lost events set both. Git directory paths never appear in
`paths`.

### Dictation

| Type | Fields | Description |
| --- | --- | --- |
| `dictation:ready` | `id` | Speech service is listening |
| `dictation:text` | `id`, `text` | Transcribed text for one utterance, in order |
| `dictation:done` | `id` | Everything after stop is transcribed. Last message |
| `dictation:error` | `id`, `code`, `message` | Session ended without finishing. Last message |

Text arrives while the user is still talking: the service decodes each
utterance once the speaker pauses. Pieces carry no separator, the client
decides spacing. `code` is `UNAVAILABLE`, `BUSY`, `OVERLOADED`, `NOT_FOUND`
or `FAILED`. `message` is safe to show.

### Settings

| Type | Fields | Description |
| --- | --- | --- |
| `settings:changed` | `name`, `etag` | A user document was saved on the hub |

`name` is `settings`, `keybindings` or `themes`. `etag` is the new ETag of the
document, 1 to 80 characters. The hub sends it to every authenticated
browser socket on every machine after a successful `document:put`, the
writer included. The browser applies it from its hub socket only. Machine
sockets get it too and ignore it, so it applies once. A client whose ETag
differs reads the document again. The type is hub owned and travels on H.
A browser closes a socket that gets it on N.


## Shared schemas

```typescript
type TerminalSize = { cols: number; rows: number };  // cols 1 to 1000, rows 1 to 500

type SessionInfo = {
  name: string;
  id: string;
  windows: number;
  attached: boolean;
  created: string;    // ISO timestamp
  activity: string;   // ISO timestamp
  dimensions?: TerminalSize;
};

type PaneInfo = {
  id: string;
  index: number;
  windowId: string;
  active: boolean;
  zoomed: boolean;
  dimensions: TerminalSize;
  position: { x: number; y: number };
  command?: string;
  path?: string;
};

type WindowInfo = {
  id: string;
  index: number;
  name: string;
  active: boolean;
  paneCount: number;
  layout: string;
  dimensions?: TerminalSize;
};

type FileEntry = {
  repository?: boolean; // Repository listing found a .git directory or worktree file.
  name: string;
  path: string;
  type: "file" | "directory" | "symlink" | "other";
  size: number;
  modified: string;   // ISO timestamp
};

type FileStat = FileEntry & {
  created: string;
  permissions: string;
  isReadable: boolean;
  isWritable: boolean;
};
```

---

## Speech service (internal)

Server (`internal/hub/dictation`) to the optional `stt` service, the Go
binary `tmuxde-stt` in `internal/stt`, over unix socket `stt/stt.sock` in the
run directory. The service has no TCP listener. Browsers never reach it. One
WebSocket per dictation on `/v1/stream`, plus `GET /health` answering
`{ ok, model, sessions }`.

Server sends binary frames of 16 kHz mono PCM16 little endian, and one text
frame `{"type":"stop"}`. Service sends JSON text frames:

| Type | Fields | Description |
| --- | --- | --- |
| `ready` | | Session open |
| `text` | `text` | One decoded utterance |
| `done` | | All audio decoded. Socket closes with 1000 |
| `error` | `code`, `message` | `BAD_AUDIO`, `BAD_MESSAGE`, `DECODE_FAILED` or `IDLE`. Socket closes with 1011 |

A service at its session limit closes with 1013, which the server reports as
`BUSY`. The server validates every service message before anything reaches a
browser.

## Adding a message

1. Add the Zod schema to the right file in `ui/src/protocol/`.
2. Add it to the discriminated union. A rule across fields of one client
   message goes in the refinement on `ClientMessage`, and its Go `Validate`
   reports the same field.
3. Add the Go type and its registry entry in `internal/protocol/client` or
   `internal/protocol/server`.
4. Add a fixture in `ui/src/protocol/fixtures`, plus invalid cases. The
   samples together set every field, and each optional field is left out by
   one of them.
5. Handle client messages in `internal/node/local/router.go`. They reach it
   sealed on N through `internal/node/sealed`. A hub owned type is handled
   in `internal/hub/ws` instead and travels on H. Add it to the channel
   ownership list below on both sides.
6. Handle server messages in `ui/src/features/connection/useWebsocket.ts`.

Hub data needs no new type. Add a hub request operation instead, see
[Adding a hub operation](#adding-a-hub-operation).

## Wire encryption

Every message on `/_relay` travels sealed in a binary WebSocket frame. A text
frame closes the socket. TLS terminators, proxies and logs see ciphertext
only. This is version 2 of the wire. `internal/seal` implements it in Go and
`ui/src/features/e2ee` in TypeScript. Cross-language vectors live in
`fixtures/seal/`, and both test suites check them.

Integers are big endian. `fp(pk) = SHA-256(pk)` and `kid(pk) = fp(pk)[0:8]`.
`‖` joins byte strings.

### Frame

| Offset | Size | Field |
| --- | --- | --- |
| 0 | 1 | version, 2 |
| 1 | 1 | channel |
| 2 | 1 | kind: 1 hello, 2 reply, 3 data, 4 alert |
| 3 | 8 | seq, 0 unless kind is data |

| Channel | Name | Ends | Carries |
| --- | --- | --- | --- |
| 0 | H | browser and hub | hub owned messages |
| 1 | N | paired device and node | every other message |
| 2 | C | agent and hub | control link, see Agent protocol version 2 |
| 3 | update stream | agent and hub | update streams, see Manual binary updates |

An unknown version, channel or kind closes the socket. A frame with the wrong
version gets the alert `version` first while H has no keys.

### Channel ownership

Hub owned types travel on H only. Client: `ping`, `dictation:*` and
`hub:request`. Server: `auth:success`, `server:info`, `pong`, `dictation:*`,
`settings:changed`, `hub:result` and `error` messages the hub makes.
Everything else travels on N. The hub answers any other client message on H
with `WRONG_CHANNEL`, or `MACHINE_REQUIRED` on a socket without a machine,
and never passes it on. The browser closes the socket when a hub owned type
arrives on N, so a machine can never fake one. The hub never decodes N. Its
logs name channel, kind and size, never content. A hub owned client type
that reaches a node on N, `hub:request` included, answers `INVALID_MESSAGE`
there and never touches hub data.

Browser rules, in `ui/src/features/e2ee/sessionDriver.ts`:

- Every frame is binary. A text frame ends the socket.
- H runs first. An H frame before the hello, or an N frame before the hub
  confirm, ends the socket. An alert counts only before that channel has
  keys. Any frame other than data after the keys ends the socket.
- A `machine=hub` socket runs H only and sends no node message.
- Client messages go out on the channel of their type, as listed above.
- A server type on the wrong channel ends the socket. `error` is allowed on
  both.
- A message that is not JSON or fails its Zod schema is dropped. The socket
  stays.
- `auth:success` and what follows it wait until both channels are ready.
  The socket counts as connected only then.
- A pairing socket carries only the pair messages on N, see
  [Pairing](#pairing).

### Socket order

1. The browser sends the hub hello on H.
2. The hub replies. The browser sends its confirm, H data seq 0. A wrong
   token gets the alert `auth`, then the socket closes. Failed attempts are
   not counted per address.
3. The hub sends its confirm, H data seq 0, then `auth:success` and
   `server:info` at seq 1 and 2.
4. From then on the hub takes N frames and copies each one as it is to the
   selected machine's sealed endpoint, in arrival order. It copies the
   endpoint's frames back the same way. An N frame before the hub confirm
   closes the socket.
5. The browser runs device or pair mode on N. It counts as connected once
   both channels are ready.

The 3 second auth timeout covers the whole hub handshake. The rate limit
counts every frame, handshake frames included. An H message past the limit
is opened, so the sequence holds, then dropped with `RATE_LIMITED`. An N frame
past the limit is never dropped, since that would break the sequence the node
expects. The hub holds it until the next window and stops reading meanwhile, so
a burst of terminal input slows down instead of closing the socket. Any other
frame past the limit closes the socket.

At most 64 sockets wait in the hub handshake at once, and at most 256 are
open. Admission runs before the upgrade. Over the handshake cap the request
gets HTTP 503 with the body `Too many connections waiting to sign in`, over
the connection cap 503 `Server at capacity`. Neither is upgraded or
registered. The browser sees a failed WebSocket, close 1006 without a
reason, and reconnects as before.

A socket that fails before the hub confirm, through a bad hello, a wrong
token, the auth timeout, an unknown machine or a peer that left, gives back
its handshake slot and its connection slot before the close handshake. The
peer then gets 250 ms to answer the close, then the connection drops. A
peer that never answers holds no slot.

No limit keys on the client address, since many clients share one behind
NAT or a proxy. So one client can still fill all 64 handshake slots, each
for at most 3 seconds, and everyone else gets 503 until they free up. Open
sockets keep working. A public server needs a reverse proxy in front that
limits connections per client address on `/_relay`.

The token itself must resist guessing. The server refuses to start with
fewer than 32 characters. Use `openssl rand -hex 32`. The browser confirm is
an offline check value of the token for anyone who answers the hello, such as
a TLS terminating proxy, see [Sign in token](../../../docs/SECURITY-MODEL.md#sign-in-token).

| Close | Reason | When |
| --- | --- | --- |
| 1002 | `Protocol error` | Malformed frame, or an H frame that does not open |
| 1003 | `Binary frames only` | Text frame |
| 1008 | `Handshake failed` | After an alert |
| 1008 | `Authentication timeout` | No hub confirm within 3 seconds |
| 1008 | `Protocol error` | N before the hub confirm, N on `machine=hub`, channel 2 or 3 |
| 1008 | `Too many messages` | Rate limit, as above |
| 1009 | | Frame above the size limit, see [Limits](#limits) |
| 1013 | `Machine offline` | After the `MACHINE_OFFLINE` error, see [Machine routing](#machine-routing) |
| 1013 | `Machine connection ended` | The sealed endpoint closed N, or the machine link ended |

### Alerts

An alert payload is one byte. Its header seq is 0.

| Value | Alert | Meaning |
| --- | --- | --- |
| 1 | `version` | Frame version not supported. Reload at most once per 60 s |
| 2 | `unpaired` | The node has no paired device. An agent has none until the hub sends a list that is not empty |
| 3 | `unknown-device` | Device ID unknown or sealed ID did not open |
| 4 | `bad-code` | Pairing code unknown, expired, used or wrong. Sent only after the initiator confirm. Every pair attempt on an agent ends with it |
| 5 | `auth` | Hub confirm failed: wrong `AUTH_TOKEN` |
| 6 | `node-key` | Hello names another node key: changed or interfered |
| 7 | `handshake` | Malformed hello, decrypt failure or unknown mode |
| 8 | `busy` | Rate limited, try later. Reserved: no hub, node or agent sends it today |

Alerts are valid only before keys exist on that channel. They are not
authenticated. A receiver treats them as hints and never deletes keys or pins
because of one.

### Hybrid KEM

Every long-term and one-time key is X25519 plus ML-KEM-768. A public key is
`pk_M ‖ pk_X`, 1216 bytes. A ciphertext is `ct_M ‖ ct_X`, 1120 bytes. The
shared secret is 32 bytes, the X-Wing combiner:
`SHA3-256(ss_M ‖ ss_X ‖ ct_X ‖ pk_X ‖ 5c2e2f2f5e5c)`. An all-zero X25519
output is refused. Stored private keys are the X25519 secret, 32 bytes, plus
the ML-KEM seed, 64 bytes. Fingerprints show the first 16 bytes of `fp`, hex,
grouped by 4.

### Handshakes

| Mode | Channel | Initiator, responder | Hello payload | Reply payload |
| --- | --- | --- | --- | --- |
| 1 device | N | browser, node | `01 ‖ node_kid(8) ‖ pk_E(1216) ‖ ct_A(1120) ‖ sealed_id(32)` | `01 ‖ ct_D(1120) ‖ ct_E(1120) ‖ tag_r(32)` |
| 2 pair | N | browser, node | `02 ‖ code_id(4 ASCII) ‖ pk_E(1216)` | `02 ‖ ct_E(1120)` |
| 3 hub | H | browser, hub | `03 ‖ pk_E(1216)` | `03 ‖ ct_E(1120)` |
| 4 control | C | agent, hub | `04 ‖ hub_kid(8) ‖ pk_E(1216) ‖ ct_H(1120)` | `04 ‖ ct_E(1120) ‖ tag_r(32)` |

E is a one-time key of the initiator. A is the node key, D the device key and
H the hub key. `ct_X` encapsulates to key X and gives `ss_X`.

- Static binding S: device `fp(pk_A) ‖ fp(pk_D)`, control `fp(pk_H)`, pair and
  hub empty.
- Transcript: `T = "tmuxde-seal-v2" ‖ hello ‖ reply_without_tag_r ‖ S`, with
  whole frames, headers included. `th = SHA-256(T)`.
- IKM, in this order: device `ss_A ‖ ss_D ‖ ss_E`, pair `ss_E ‖ psk_pair`,
  hub `ss_E ‖ psk_hub`, control `ss_H ‖ ss_E`.
- `psk_hub = HKDF(ikm = UTF8(AUTH_TOKEN), salt = "tmuxde v2 hub psk", info = "", 32)`.
- `psk_pair = HKDF(ikm = secret, salt = "tmuxde v2 pair psk", info = code_id, 32)`.

Device ID: `device_id = SHA-256("tmuxde-v2 device" ‖ pk_D)[0:16]`, shown as
hex. The hello seals it so the hub never learns it. Let `P` be the hello
frame from offset 0 through the end of `ct_A`.
`k_id = Expand(Extract(salt = SHA-256("tmuxde-seal-v2" ‖ P ‖ fp(pk_A)), ikm = ss_A), "tmuxde v2 device id", 32)`
and `sealed_id = AES-256-GCM(k_id, nonce = 0^12, aad = P, device_id)`.

A device mode responder checks in this order: `node_kid` is not its own key,
alert `node-key`. No paired device, alert `unpaired`. `sealed_id` does not open
or names an unknown device, alert `unknown-device`. Anything else, alert
`handshake`.

Confirm order:

- Device and control: `tag_r` is in the reply. The initiator checks it, then
  sends data seq 0 with plaintext exactly `tag_i`.
- Pair and hub: the reply carries nothing derived from the PSK. The initiator
  sends data seq 0 with `tag_i`. The responder checks it. On a mismatch it
  answers with an alert, and a pair responder counts a failure against a
  live code. Otherwise it sends data seq 0 with `tag_r`.
- In hub mode the hub proves no key of its own. So whoever answers the
  hello learns `th` and gets `tag_i`, an offline check value of
  `AUTH_TOKEN`. Pair mode has the same shape, but its 128 bit secret makes
  that harmless.
- Application data then starts at seq 1 on each side that sent a confirm.
- The first initiator data frame must be seq 0 with exactly `tag_i`. Anything
  else closes the socket. E, `prk`, the confirm keys and every `ss` are wiped
  after the confirm.

### Key schedule

All steps are HKDF with HMAC-SHA256.

- `prk = Extract(salt = th, ikm)`
- `ts_i = Expand(prk, "tmuxde v2 c2s", 32)`, initiator to responder
- `ts_r = Expand(prk, "tmuxde v2 s2c", 32)`
- `kc_i = Expand(prk, "tmuxde v2 confirm i", 32)`, `kc_r` with `confirm r`
- `exp = Expand(prk, "tmuxde v2 exporter", 32)`, control mode only
- `tag_i = HMAC(kc_i, th)`, `tag_r = HMAC(kc_r, th)`, compared in constant time

An update stream takes `ss_t = Expand(exp, "tmuxde v2 stream " ‖ ticket, 32)`
as `prk` and expands `ts_i` and `ts_r` with the same labels. It has no
confirm. The agent is the initiator.

### Records

A data payload is `AES-256-GCM(key_e, iv_e XOR (0^4 ‖ u64(seq)), aad = header, plaintext)`,
ciphertext and 16 byte tag. The plaintext is the JSON message, optionally
followed by zero bytes. Receivers strip trailing `0x00` before decoding.
Senders add none for now. They are reserved for padding.

- Each direction of each channel counts its own seq from 0. A relay socket
  has four counters: H and N, each direction.
- A receiver takes exactly the next seq. A gap, a repeat or a bad tag closes
  the socket. Nothing resumes: a new socket runs a new handshake, and no
  mutation replays.
- A direction closes at seq 2^40.
- A sender seals and writes in one order. The hub seals H in its single
  writer, so sequence order is wire order.

Key update needs no message. Epoch `e = seq >> 16`. `ts_0` is `ts_i` or `ts_r`.

- `key_e = Expand(ts_e, "tmuxde v2 key", 32)`
- `iv_e = Expand(ts_e, "tmuxde v2 iv", 12)`
- `ts_{e+1} = Expand(ts_e, "tmuxde v2 ku", 32)`. The old secret is wiped.

### Pairing

Devices pair with the server only, machine `local`. Every agent trusts the
devices paired there, see [Agent protocol version 2](#agent-protocol-version-2).

`tmuxde pair` on the server host prints a code: `ID(4) ‖ secret(26)` in RFC 4648
base32, upper case, without padding, shown in groups of five. Input accepts
lower case, spaces and hyphens. The 2 trailing bits of the secret must be 0.
The code lives 10 minutes and works once. The node stores the code ID,
`psk_pair`, expiry and creator in `pairing.json`, never the secret. Five
hellos without a valid confirm burn the code. `tmuxde pair` and
`tmuxde devices` refuse a config dir without `hub-key`: an agent's, or a
server's before its first start.

A hello whose code ID is unknown, expired or burned gets a decoy reply: the
same reply under a random PSK. The confirm then fails with alert `bad-code`,
as for a wrong secret, so no frame tells a live code ID from another. Decoy
attempts count nowhere. No node-wide failure limit exists, so unknown IDs
never block a live code. An agent holds no codes and gives every pair hello
the decoy reply, so pairing with an agent always ends with `bad-code`.

After both pair mode confirms, JSON messages inside N, from seq 1:

1. Node: `{"type":"pair:node","publicKey":"<base64 of pk_A>","name":"<machine name>"}`
2. Browser: `{"type":"pair:device","publicKey":"<base64 of pk_D>","name":"<device name>"}`
3. Node stores D, burns the code, sends `{"type":"pair:done","deviceId":"<hex>"}`
   and closes.
4. The browser shows the fingerprint of pk_A and the name from `pair:node`.
   It pins A and reconnects in device mode only after the user confirms
   that the fingerprint matches the one `tmuxde pair` printed.

| Type | From | Fields | Rules |
| --- | --- | --- | --- |
| `pair:node` | node | `publicKey`, `name` | `publicKey` is standard base64 of pk_A, 1216 bytes. `name` is the machine name, at most 256 characters. The browser refuses a key pinned under another machine before it answers. It shows `name` beside the fingerprint, without control and format characters, and warns when it differs from the hub's label after trim and case fold |
| `pair:device` | browser | `publicKey`, `name` | `publicKey` is standard base64 of pk_D, 1216 bytes. The browser trims `name` to 64 characters, `Browser` when blank. The node names a blank one `Device`, then needs 1 to 64 characters without control characters or bidi controls, see [Device management](#device-management) |
| `pair:done` | node | `deviceId` | 32 lower case hex characters, `SHA-256("tmuxde-v2 device" ‖ pk_D)[0:16]`. The browser checks it is its own ID, then waits for the fingerprint compare |

The compare step closes only through It matches or It does not match.
It matches checks for a pin conflict again, pins pk_A and reconnects the
server's sockets. The browser then syncs the agent node keys, see
[Agent node keys](#agent-node-keys). It does not match pins nothing and
sends nothing to the node. The node still lists the new device, so the
browser shows its own device ID and tells the user to run
`tmuxde devices list` and `tmuxde devices revoke <id>` on the server host.

The node burns the code before it stores the device, so a code pairs one
device at most. A `pair:device` that does not parse, or names an invalid
key or name, closes the socket and stores nothing. The browser gives the
whole pairing 30 seconds. A sealed `error` from the node, a hub `error`,
any other message or an early close ends the attempt. These messages are
not part of `ClientMessage` or `ServerMessage`. They exist only on a
pairing socket. `ui/src/features/e2ee/pairing.ts` and
`internal/node/sealed` define them.

Machine IDs are in no AAD or label. Node identity is `fp(pk_A)`. A browser
refuses one `fp(pk_A)` pinned under two machine IDs. A server key that
changes is a hard stop until the device pairs again. An agent pin changes
only through `node-key:listed` from the server.

### File chunks

`GET /file` carries files in this format, see
[Sealed file downloads](#sealed-file-downloads). `fileKey` is 32 random
bytes and `fileId` 16 random bytes. Chunk i is
`nonce12 ‖ AES-256-GCM(fileKey, nonce12, aad = "tmuxde v2 file" ‖ fileId ‖ u64(i) ‖ u8(last) ‖ u64(size), plain)`,
with a random nonce per chunk and at most 65536 plaintext bytes.
`n = max(1, ceil(size / 65536))` and the ciphertext is `size + 28n` bytes.
An empty file is one chunk with `last = 1`. Every chunk but the last is
65564 sealed bytes, so chunk i starts at `65564 * i`.

### Limits

- Client to server plaintext at most 1 MiB, server to client 2 MiB. Sealing
  adds 27 bytes: 11 header and 16 tag. The browser takes frames up to 2 MiB
  plus 27 bytes.
- Until the hub confirm verifies, the hub reads browser frames of at most a
  hub hello plus 256 bytes: 1484 bytes. A bigger frame closes with 1009 and
  frees both slots. Once the confirm verifies, the limit rises to 1 MiB plus
  27 bytes.
- Agent sockets have their own limits, see
  [Agent protocol version 2](#agent-protocol-version-2).
- Browsers need a secure context. Plain HTTP on a LAN address gets an
  "HTTPS or localhost required" screen.

## Hub requests on H

The browser reads and changes the hub's own data with `hub:request` on
channel H, and gets one `hub:result` with the same `requestId`. No browser
request carries `AUTH_TOKEN` over HTTP: the socket proved it in the hub
handshake, and the hub checked the origin at the upgrade. A socket only
reaches an operation after its hub confirm verified. The HTTP routes
`GET /machines`, `GET` and `PUT /user/{name}`, `GET /updates`,
`POST /updates/check`, `POST /updates/jobs`, `GET /updates/jobs/{id}`,
`POST /updates/jobs/{id}/cancel` and `POST /file/ticket` are gone, with
their bearer checks. No hub route serves those paths any more. They reach
the web app like any other page path. `/health`, static assets and
`GET /file` stay HTTP. The `file:ticket` operation replaces the ticket
route.

The browser keeps one lasting socket for this, `/_relay?machine=hub`,
opened on first use while a token exists. It reconnects with backoff and
stays open until sign out. An `auth` alert or a failed hub confirm stops
every socket and does a full navigation to the login page, as on every
socket. Neither is authenticated, so the browser keeps the stored token.
The login page says the server refused the saved token and offers Try the
saved token again. The form stores a token only after it signs in. Only
Disconnect or Forget this device removes the token. Nothing on the login
page connects by itself, so a wrong token cannot loop.
`ui/src/features/connection/tokenRefused.ts` holds this.
`ui/src/features/connection/hubSocket.ts`
holds it and `hubRequest`. `hub.ts` holds the shared schemas. Go mirrors
them in `internal/protocol/hub.go`, `client/hub.go` and `server/hub.go`.

`hub:request` fields: `requestId`, 1 to 128 characters, unique per socket,
and `op` with the fields of that operation.

| `op` | Request fields | Result body | Lane |
| --- | --- | --- | --- |
| `machines:list` | | `machines`: the inventory of `machines.ts` | quick |
| `document:get` | `name` | `name`, `text`, `etag` | quick |
| `document:put` | `name`, `ifMatch` (1 to 256 characters), `text` | `name`, `etag` | quick |
| `updates:status` | | `status`: `UpdateStatus` of `updates.ts` | slow |
| `updates:check` | | `status` after the release lookup | slow |
| `updates:start` | `id`, `snapshot`, `targets` (1 to 64, unique) | `job`: `UpdateJob` | slow |
| `updates:job` | `id` | `job`, the current job | slow |
| `updates:cancel` | `id` | `status` after the cancel | slow |
| `file:ticket` | `machine`, `fileId` (32 lower case hex) | `ticket`, `expires` in Unix milliseconds | quick |

`hub:result` is `{requestId, ok: true, result}` or
`{requestId, ok: false, error: {code, message}}`. `result.op` repeats the
operation. `message` is safe to show and never holds a secret. A failure
without its own code answers `INTERNAL` with a fixed text, and the detail
stays in the hub log.

| Code | When |
| --- | --- |
| `INVALID_REQUEST` | The request does not decode but names a usable `requestId`, or `ifMatch` is blank. The message names fields, never values |
| `UNSUPPORTED` | The hub serves no such operation |
| `BUSY` | The slow lane is full, or the request came past the rate limit |
| `INTERNAL` | Anything else. Fixed text |
| `TOO_LARGE` | A document above 256 KiB, or a result above the 2 MiB frame limit |
| `UNAVAILABLE` | The hub could not read or write its state |
| `STALE` | `document:put` with an `ifMatch` that no longer matches |
| `INVALID_DOCUMENT` | `document:put` text that is not a valid document |
| `NOT_FOUND` | `updates:job` for a job that is not current, or an unknown document |
| `REFUSED` | The update manager refused a start or cancel. Its message says why |
| `CHECK_FAILED` | The release lookup failed. Its message says why |

A request without a usable `requestId` gets `error` with `INVALID_MESSAGE`,
as any H message that does not decode.

Order and lanes: quick operations run in the connection queue with ping
and dictation, in arrival order, so a save and a read from one socket keep
their order. Slow operations wait on other processes or the network. They
run one at a time in a second lane per socket, so a release check never
holds up ping. The lane holds 8 waiting requests. One more answers `BUSY`.
Closing the socket cancels the running one.

Browser rules for `hubRequest`:

- Every request has a timeout: 15 seconds for inventory, documents and
  file tickets, 30
  for update status, job and cancel, 60 for check and start. It then
  rejects with `TIMEOUT`, and a late answer is dropped.
- Reads (`machines:list`, `document:get`, `updates:status`, `updates:job`,
  `file:ticket`)
  wait for a connection, and go out again on the next socket when the
  socket drops before the answer.
- Changes go out at most once. `document:put` waits for a connection
  before its first send. Update actions fail at once with `DISCONNECTED`
  while not connected. A change in flight when the socket drops rejects
  with `DISCONNECTED`, and its outcome is unknown. Nothing sends it again.
- Sign out rejects every waiting request with `SIGNED_OUT`.

The inventory is read with `machines:list` every five seconds, also while
every agent is offline. Settings changes are saved after a 400 ms pause.
On page hide a waiting change is saved at once as best effort. A WebSocket
cannot outlive the page as a keepalive fetch could, so the remaining loss
window is a change made in the last pause before the page goes, when the
hub socket is down or the page dies before the frame is sealed and
written.

### Adding a hub operation

1. Add the name to `HUB_OPS` and a result body to `HubResultBody` in
   `hub.ts`, the request member to `HubRequestMessage` in
   `clientMessages.ts`, and its policy to `POLICIES` in `hubSocket.ts`.
2. Add the constant to `HubOps` in `internal/protocol/hub.go`, request
   fields and a `Validate` case to `client.HubRequest`, and result fields
   and a `Validate` case to `server.HubOutcome`.
3. Add samples to `fixtures/client/hub.request.json` and
   `fixtures/server/hub.result.json`, plus invalid cases.
4. Return the operation from the owning package as a `ws.Op` and merge it
   in `hubOps` in `cmd/tmuxde/hubops.go`. Mark it `Slow` when it waits on
   the network or another process.
5. Add a row to the tables above.

## Machine routing

Browser WebSocket `/_relay?machine=<id>` binds to one machine after the hub
handshake. Omitted machine selects `local`. Unknown or offline machine returns
`error` with code `MACHINE_OFFLINE` on H and closes with 1013. It never falls
back to local machine. Node messages keep their schemas and travel sealed on
N, end to end between the paired device and the machine, the local machine
included. The hub copies N frames and cannot read them. `server:info` and node
features describe selected machine, except `uptime`, which is the hub process
uptime for every machine. Dictation remains hub service. Login uses reserved
`machine=hub` connection, which carries H only and opens no node. Node
requests on H there return `MACHINE_REQUIRED`. An N frame there closes the
socket.

The `machines:list` hub request returns the inventory, validated by
`machines.ts`: id, name, online, hostname, platform, defaultPath, version,
features and, for agents that can update, `update`. Offline entries keep
their ID and display name. No credentials appear in it. The UI reads it on
the hub socket independently of the selected machine socket, also while
every agent is offline.

With `TMUXDE_LOCAL_NODE=false` the hub still runs the `local` endpoint for
pairing, device management and `node-key:list`. `machines:list` leaves it
out, and `machine=local` still reaches it. Its features list is empty, and
every other node message there answers `HANDLER_ERROR`. The UI opens no
workspace there. Once the list loads without `local`, it moves to the first
online machine. While none is online, it opens no workspace socket and says
that no machine is online.

Downloads name their machine the same way, `local` included. See
[Sealed file downloads](#sealed-file-downloads).

### Node message order

A node takes the N messages of one socket in arrival order. Terminal,
session, window, pane, command and tmux messages run in that order and
answer in it. Slow messages run in ordered lanes beside them, so typing and
terminal output never wait for a scan, a large listing, a save or a delete:

- File messages and `repo:request` share one lane. They keep their order
  among themselves, so a read sent after a save sees the save. Repository
  reads and searches leave the lane in turn and may answer out of order,
  see [Repository viewer](#repository-viewer).
- `repo:watch` and `repo:unwatch` share a second lane.
- `terminal:search` has a third lane.

The order between a terminal message and a lane message is not fixed. A lane
message that needs the attached session reads it on arrival. Each socket
holds at most 64 waiting lane messages, then the node stops reading that
socket until one ends. A lane message that fails gets `HANDLER_ERROR` on N.

Broadcasts that one browser's action causes for others, such as
`window:changed` or `session:created`, wait in a queue per socket. A slow
socket delays only itself. A socket that falls 256 broadcasts behind is
closed, and the browser connects again and reads the state afresh.

## Sealed file downloads

The hub serves file bytes over HTTP but never learns which file. It sees
a random file ID and sealed chunks, never the path, the name, the key or
plaintext. `internal/node/sealed` keeps the open files,
`internal/hub/filehttp` serves them and `fileOpen.ts` holds the shared
schemas.

1. The browser sends `file:open {path}` on N. The node checks the path with
   the guards of `file:read`, opens the file and answers
   `file:opened {path, fileId, key, size, chunkSize}`. `fileId` is 32 lower
   case hex characters, 16 random bytes. `key` is standard base64 of 32
   random bytes. `size` is the plaintext size in bytes. `chunkSize` is
   always 65536. Each open makes a new ID and key.
2. A refusal comes as `error` on N, as for `file:read`: `ACCESS_DENIED`
   "Path outside allowed directories", or `HANDLER_ERROR` with "Not a file",
   "No such file or directory" or "Open failed". No text holds the path.
3. The browser asks the hub for a ticket with the `file:ticket` hub request
   on H, fields `machine` and `fileId` from `file:opened`. The ticket is an
   HMAC over its expiry, the machine ID and the file ID, each ID with its
   length first. It opens only that file ID on that machine, for any
   number of requests within 10 minutes, since media seeking makes many
   range requests. `expires` is the expiry in Unix milliseconds by the hub
   clock. Tickets are signed with a key drawn at hub start, so a restart
   voids them. The ticket rides in the query string, since a media element
   cannot send headers. It yields only ciphertext, but proxies in front of
   the hub should not log query strings.
4. The browser fetches `GET /file?machine=<id>&id=<fileId>&ticket=<ticket>`
   and decrypts the [file chunks](#file-chunks) with the key.

The browser never compares `expires` with its own clock, since the two
clocks may differ. It asks for a ticket once `file:opened` names the file
ID, one per open, and keeps none across opens. It counts a ticket valid
for 8 minutes from the moment the answer arrived and renews it for the
same file ID a minute before the end for media that plays longer. A
failed read, a 403 included, opens the file once more and reads with the
new file ID and its own ticket. `ui/src/features/files/sealedFile.ts`
holds these rules.

A file ID belongs to the socket that opened it. It ends with that socket,
with `file:close` and when the socket opens more than 64 files: the one
used least recently closes then. A file whose size, modification time or
identity (device and inode) changed since `file:open` fails, so every chunk
of one file ID comes from the file as it was at the open. The hub cannot mix
older chunks into a newer read, and a same size edit during a read fails
instead of tearing. An edit within the file system's time resolution that
keeps size and inode can still pass. The browser then opens it again and
gets a new ID.

`GET /file` takes exactly the three query parameters. No bearer header,
no token query, no path and no download flag. It answers in this order:

| Status | Body | When |
| --- | --- | --- |
| 404 | `Not found` | Not GET, or not exactly `/file` |
| 403 | `Forbidden` | Ticket, machine or file ID missing. Ticket wrong, expired, or for another machine or file ID. No ticket names a malformed file ID |
| 400 | `Invalid request` | Another or a repeated parameter |
| 503 | `Machine offline` | The machine is offline or unknown |
| 404 | `File not found` | No live socket holds the file ID |
| 409 | `File changed` | The file size, modification time or identity changed since `file:open` |
| 416 | | The range starts past the end. `Content-Range: bytes */<sealed size>` |
| 206 | sealed bytes | A `Range` header with one range |
| 200 | sealed bytes | Otherwise |

Every answer has `Cache-Control: no-store`. Sealed bytes are
`application/octet-stream` with `Accept-Ranges: bytes`, whatever the file
is. The hub derives nothing from a file name and sets no
`Content-Disposition`. Ranges count sealed bytes, `size + 28n` in all.
Forms are `bytes=a-b`, `bytes=a-` and `bytes=-n`. Another unit, a list of
ranges or bad syntax is ignored and gets 200. A read error after the
headers ends the body early.

Every read seals its chunks again with fresh random nonces. One response
never mixes two sealings of a chunk, but bytes of one chunk from two
responses do not fit together. Ask for whole chunks: start at
`65564 * i` and end at a chunk end. The hub logs no ticket, file ID,
query or path.

A service worker, `ui/public/sw.js`, serves media elements and PDF frames:

- The page sends the worker `sealed:put` with the file ID, key, size,
  content type and sealed `/file` URL, then points the element at the
  same origin `/_sealed/<fileId>/file.<ext>`. The last part is `file`
  plus the lower case extension of the name, or just `file`. The real
  name never appears in the URL, so a request that skips the worker
  shows the hub nothing more than the file ID and the extension.
- The worker takes messages only from window clients of its own origin.
  It fetches only `/file` on `self.location.origin`, and only for the same
  file ID. A `sealed:renew` to another origin or file ID is refused.
- The worker maps each plaintext range to whole sealed chunks, fetches
  them from `/file`, opens them and answers 200 or 206. It refuses a chunk
  that does not open.
- The page names the content type, but the worker keeps only `image/*`,
  `audio/*` and `video/*` without parameters, `image/svg+xml` excluded, and
  `application/pdf`. Any other type goes out as
  `application/octet-stream`. Every answer has
  `X-Content-Type-Options: nosniff`. Every answer but a PDF has
  `Content-Security-Policy: sandbox`. A PDF goes without it, since
  Chromium does not render a PDF in a sandboxed document.
- Keys live in worker memory. The page sends `sealed:renew` with a new
  URL before the ticket runs out and `sealed:drop` when the viewer
  closes. A restarted worker asks its pages for the key with
  `sealed:key-request` and answers 404 without one.
- Navigation preload is off while the worker holds any key, so a PDF
  frame never sends its `/_sealed/` navigation to the hub as well.
- The page probes the URL with `Range: bytes=0-0` first. Without a secure
  context, a controlling worker or a good probe it decrypts the whole
  file into a blob instead, up to 512 MiB.

The hub answers `/_sealed/` with 404 when no service worker is in the
way, and never sends the web app there.

The desktop app has no downloads in its webview. The page hands it the
sealed URL and the key over its bridge, and the app opens the chunks
itself, see [Downloads](../../../docs/DESKTOP.md#downloads).

For a remote machine the hub opens an agent file stream per request, see
[Agent protocol version 2](#agent-protocol-version-2).

## User documents

Three JSON documents live on the hub in `TMUXDE_CONFIG_DIR`, beside
`machines.json`. Agents never see them. `userDocuments.ts` and `themes.ts`
hold their Zod schemas, and `internal/hub/settings` applies the same rules
in Go. Shared fixtures are `fixtures/http/user-settings.json`,
`user-keybindings.json`, `user-themes.json` and their `.invalid.json`
variants. Both sides parse them in their tests. The `http` folder name is
historic: these are document payloads.

| Name | File | Shape | Empty value |
| --- | --- | --- | --- |
| `settings` | `settings.json` | object with dotted keys, overrides only | `{}` |
| `keybindings` | `keybindings.json` | array of binding entries, overrides only | `[]` |
| `themes` | `themes.json` | object with user themes and device choices | `{}` |

The `document:get` and `document:put` hub requests read and write them on
channel H, see [Hub requests on H](#hub-requests-on-h).

- `document:get` answers the stored text and its `etag`. A missing file
  answers its empty value with the ETag of that text. A file edited by hand
  is served as it is, even when it does not validate. Bytes that are not
  UTF-8 become U+FFFD in `text`. `etag` stays the one of the stored bytes.
- `document:put` needs `ifMatch` with the current ETag, a list of them, or
  `*`. `text` is the new document, at most 256 KiB of UTF-8. The hub
  validates it, stores the bytes unchanged and answers the new `etag`. Then
  it broadcasts `settings:changed`.
- `etag` is the quoted lower case hex SHA-256 of the document bytes.

| Code | When |
| --- | --- |
| `INVALID_REQUEST` | `ifMatch` is blank |
| `TOO_LARGE` | `text` is larger than 256 KiB |
| `INVALID_DOCUMENT` | `text` is not JSON or not a valid document |
| `STALE` | `ifMatch` is neither `*` nor the current ETag. A weak tag never matches |
| `UNAVAILABLE` | The hub could not read or write the file |

Checks run in that order: `ifMatch`, size, validation, then the ETag
compare. Writes hold a lock across the compare and the rename. Once one
writer changed the document, a second writer with the old ETag gets
`STALE`. The browser refuses a document above the limit before it sends
it.

`settings` is an object of at most 512 keys. Each key matches
`^[a-z][a-zA-Z0-9]*(\.[a-z][a-zA-Z0-9]*)+$`. Values are any JSON.

`keybindings` is an array of at most 512 entries. Each entry is an object
with only these fields:

| Field | Rule |
| --- | --- |
| `key` | chord, 1 to 64 characters. Required unless `mac` is set |
| `mac` | chord used on Mac instead of `key`. Required unless `key` is set |
| `command` | matches `^-?[a-z][a-zA-Z0-9]*(\.[a-z][a-zA-Z0-9]*)+$`. Leading `-` removes a default binding |
| `scope` | optional, `global`, `app` or `terminal` |
| `args` | optional, any JSON |

A chord is lower case tokens joined by `+` with no spaces. Every token but
the last is a modifier, each at most once: `ctrl`, `shift`, `alt`, `cmd`,
`meta`, `super`, `win`, `mod`. The last is a key name: `a` to `z`, `0` to
`9`, `f1` to `f12`, `enter`, `escape`, `space`, `tab`, `backspace`,
`delete`, `up`, `down`, `left`, `right`, `home`, `end`, `pageup`,
`pagedown`, or one of `-` `=` `[` `]` `` ` `` `/` `\` `,` `.` `;` `'`.

### Themes document

`themes` is an object with two optional keys, `themes` and `devices`. The
top level and every object below it are strict: an unknown field makes the
document invalid. A theme lists only what differs from the theme it
extends. A device entry is the appearance one browser chose, so other
browsers can adopt it.

```json
{
  "themes": [
    {
      "id": "deepSea",
      "name": "Deep Sea",
      "scheme": "dark",
      "extends": "tmuxdeDark",
      "pair": "paper",
      "palette": { "bg": "#0b1220", "fg": "#d6deeb", "accent": "#5ec8ff" },
      "seeds": { "background": "$bg", "foreground": "$fg", "accent": "$accent" },
      "colors": { "surface.panel": "#111a2b", "brand.subtle": "$accent/15" },
      "terminal": { "background": "$bg", "red": "#ff6b6b" },
      "monaco": {
        "colors": { "editor.lineHighlightBackground": "#14203a" },
        "rules": [{ "token": "comment", "foreground": "#637777", "fontStyle": "italic" }]
      },
      "fonts": {
        "chrome": { "family": "\"IBM Plex Sans\", sans-serif", "weight": 500 },
        "code": {
          "family": "\"Cascadia Code\", monospace",
          "weight": 500,
          "size": 13,
          "lineHeight": 1.6,
          "ligatures": true,
          "features": ["ss01", "cv02=3"]
        },
        "terminal": { "weight": 500, "boldWeight": 800, "lineHeight": 1.2 }
      },
      "layout": { "density": "default", "uiScale": 1, "radius": 1.6, "borderWidth": 1, "focusWidth": 2 },
      "shadows": {
        "float": [{ "x": 0, "y": 24, "blur": 60, "spread": -24, "color": "#00000080" }]
      }
    }
  ],
  "devices": {
    "3f9a0c1d2e4b5a69": {
      "name": "MacBook Safari",
      "mode": "system",
      "darkTheme": "deepSea",
      "lightTheme": "tmuxdeLight",
      "terminalTheme": "tmuxde",
      "updatedAt": "2026-12-08T21:00:00Z"
    }
  }
}
```

| Path | Rule |
| --- | --- |
| `themes` | Array of at most 64 themes |
| `themes[].id` | Required. Matches `^[a-z][a-zA-Z0-9]{0,47}$`, unique in the array |
| `themes[].name` | Required. 1 to 64 characters |
| `themes[].scheme` | Required. `dark` or `light` |
| `themes[].extends` | Optional theme id, same pattern as `id` |
| `themes[].pair` | Optional theme id, same pattern as `id`: the theme of the other scheme that goes with this one |
| `themes[].palette` | Optional object of at most 32 colors. Keys match `^[a-z][a-zA-Z0-9]{0,31}$` |
| `themes[].seeds` | Optional object with optional `background`, `foreground`, `accent` colors |
| `themes[].colors` | Optional object of at most 200 colors. Keys are at most 128 characters and match `^[a-z][a-zA-Z0-9]*(\.[a-z][a-zA-Z0-9]*)*$` |
| `themes[].terminal` | Optional object of colors with the keys of a terminal palette: `foreground`, `background`, `cursor`, `cursorAccent`, `selectionBackground`, `selectionForeground`, `black`, `red`, `green`, `yellow`, `blue`, `magenta`, `cyan`, `white` and the same eight with a `bright` prefix, such as `brightRed` |
| `themes[].monaco` | Optional object with `colors` and `rules` |
| `themes[].monaco.colors` | Optional object of at most 300 colors. Keys are at most 128 characters and match `^[a-zA-Z][a-zA-Z0-9]*([.-][a-zA-Z0-9]+)*$` |
| `themes[].monaco.rules` | Optional array of at most 200 `{ token, foreground?, background?, fontStyle? }`. `token` matches `^[a-zA-Z0-9.-]{0,64}$`. `fontStyle` is empty or words from `italic`, `bold`, `underline`, `strikethrough` joined by one space |
| `themes[].fonts` | Optional object with optional `chrome`, `sans`, `code` and `terminal` font objects |
| `themes[].fonts.chrome`, `themes[].fonts.sans` | Optional fields `family`, `weight`, `letterSpacing`, `ligatures`, `features` |
| `themes[].fonts.code` | Optional fields `family`, `weight`, `size`, `lineHeight`, `letterSpacing`, `ligatures`, `features` |
| `themes[].fonts.terminal` | Optional fields `family`, `weight`, `boldWeight`, `size`, `lineHeight`, `letterSpacing` |
| Font fields | `family`: a font family list of at most 256 bytes. `weight`, `boldWeight`: 100 to 900 in steps of 100. `size`: a number from 9 to 28, in px. `lineHeight`: a number from 1 to 2. `letterSpacing`: a number from -0.05 to 0.2, in em. `ligatures`: `true` or `false`. `features`: an array of at most 16 strings that match `^[a-z0-9]{4}(=(0\|[1-9][0-9]?))?$`, such as `ss01` or `cv02=3` |
| `themes[].layout` | Optional. `density`: `compact`, `default` or `comfortable`. `uiScale`: a number from 0.85 to 1.3. `radius`: a number from 0 to 2. `borderWidth`: 1 or 2. `focusWidth`: an integer from 1 to 4 |
| `themes[].shadows` | Optional. `ambient`, `float`: arrays of at most 4 layers `{ x, y, blur, spread, color }`, all required. `x`, `y`, `spread` are integers from -64 to 64, `blur` an integer from 0 to 128 |
| `devices` | Object of at most 32 entries. Keys are 16 lower case hex characters |
| `devices.*` | `{ name, mode, darkTheme, lightTheme, terminalTheme?, updatedAt }`. `name` is 1 to 64 characters. `mode` is `light`, `dark` or `system`. `darkTheme` and `lightTheme` match the id pattern. `terminalTheme` is 1 to 64 characters of `[a-zA-Z0-9]`. `updatedAt` is an RFC 3339 time of at most 40 characters. `T` and `Z` are upper case, as `Date.toISOString` writes them. A numeric offset such as `+02:00` also passes |

Characters count as JavaScript counts them, in UTF-16 code units. Every
string value is at most 128 bytes of UTF-8, font family lists 256. No
string value may contain `;`, `{`, `}`, `<`, `>`, a backslash, or `url(` in
any case. Object keys are bound by their patterns instead, so a
`__proto__` key is refused in `palette`, `colors`, `monaco.colors` and
`devices` too. Keys of `colors` and `monaco.colors` are also at most 128
characters.

A color is any string within these limits. The hub does not parse colors
or fonts. The browser checks their grammar when it applies a theme and
falls back per value with an issue, and it never writes a user string into
CSS. The hub rules are defense in depth.

A color value in `seeds`, `colors`, `terminal`, `monaco.colors`, a Monaco
rule's `foreground` and `background`, and a shadow layer's `color` may be
a palette reference: `$key`, or `$key/NN` with NN a whole percent alpha
from 0 to 100. The browser resolves it against the palette of the theme
and its parents, the child's keys first. To the hub it is a color string
like any other. A palette value is a color, not a reference.

`pair` links a dark and a light theme. The browser counts a pair only when
both themes name each other and their schemes differ. Anything else is a
warning, never a hub error.

The browser reads a stored themes document that breaks a rule part by
part: it drops an unknown top level field, a theme without a valid `id`,
`name` or `scheme`, an unknown field or invalid block of a theme, a
duplicate id, themes past 64, and invalid device entries, each with an
issue, and applies the rest. A theme save, delete or import that the user
confirms writes the document without them. Device choices are not
published while such parts remain, and the file stays as it is. Import
merges themes by id and leaves device choices out.

## Agent protocol version 2

An agent credential is one line, `tmuxde1.<agent token>.<base64url of pk_H>`
without padding. The agent token is 64 lower case hex characters. `pk_H` is the
hub key from `TMUXDE_CONFIG_DIR/hub-key`, which the agent pins. A bare token
from an older release is refused at agent start.

Agents connect outbound to `/_agent` with no credential in the upgrade. Browser
Origin headers are rejected with 401. Every frame on the control link is a
binary seal frame on channel C:

1. The agent sends the control hello with `kid(pk_H)`. The hub answers with
   the reply and `tag_r`. The agent checks it, so it proves the pinned hub key,
   and sends its confirm, data seq 0.
2. The agent sends data seq 1:
   `{"token":"<agent token>","nodeKey":"<base64 of pk_A>","protocol":2,"info":{...}}`.
   `nodeKey` is the agent's node key in standard base64, 1216 bytes. Info
   carries hostname, platform, defaultPath, version and features.
3. The hub checks the token hash against the registry, then the hello and
   the node key pin, see [Node key pin](#node-key-pin). It assigns ID and
   name from the registry and sends the welcome, data seq 0, as
   `{"protocol":2,"info":{...}}`.
4. The hub sends the first device list, data seq 1, before it registers the
   link, so it precedes every invitation. Invitations and later device
   lists follow as sealed data, see [Device lists](#device-lists). Only
   WebSocket ping/pong comes from the agent after the hello. The hub probes
   liveness and revocation.

Until the token checks out the hub reads frames of at most 16 KiB plus 27
bytes, and the whole exchange must finish within 3 seconds from the
upgrade. The same bound holds on the agent side until the welcome. At most
64 sockets wait in the handshake. One more gets HTTP 503
`Too many agent handshakes waiting` before the upgrade. A handshake that
fails gives back its slot before the close, and the agent gets 250 ms to
answer the close. No limit keys on the client address, so one client can
still fill all 64 slots. A public server needs a reverse proxy in front that
limits connections per client address on `/_agent`. Alerts come only before
keys exist.

| Close or alert | When |
| --- | --- |
| alert `node-key`, then 1008 `Handshake failed` | Hello names another hub key |
| alert `version` or `handshake`, then 1008 `Handshake failed` | Other frame version, malformed hello |
| 1008 `Handshake failed` | Confirm or first data frame does not open |
| 1008 `Machine credential rejected` | Unknown, rotated or revoked token, also when the record was rotated or revoked during the handshake |
| 1008 `Agent protocol N is not supported...` | JSON text hello of an older agent, or another protocol in the sealed hello |
| 1003 `Binary frames only` | Other text frame |
| 1008 `Invalid agent hello` | Hello info out of bounds, or a `nodeKey` that is not strict standard base64 of a valid node key |
| 1008 `Node key changed. Run tmuxde machine forget-key <id> on the server` | The registry pins another node key for this machine |
| 1008 `Node key in use by another machine` | The node key is the hub's own local endpoint key, or another machine that is not revoked pins it |
| 1011 `Machine registry unavailable` | `machines.json` or the local node key cannot be read, or the pin cannot be written |
| 1011 `Paired devices unavailable` | The device watch could not start |
| 1008 `Replaced by a newer link for this machine` | Sent to the old link when a newer link for the same machine passed the token check |
| 1001 `Hub shutting down` | The link finished its handshake or registered while the hub shuts down |
| 1013 `Node key pin changed on the server` | A live link whose record now pins another key or none, after `forget-key` or a pin by another link. Not a refusal: the agent reconnects with its usual backoff |

A newer link whose token checks out replaces the live one of its machine in
one step: the welcome goes out first, then the old link's context ends and
the new link takes its place, so the machine never has two links and never
none. The old link's streams end. Browser sockets on it close with 1013
`Machine connection ended` and reconnect to the new link. Nothing is
replayed. The hub logs the warning `agent link replaced by a newer one` with
machine, name and both client addresses. After a half open drop the real
agent gets back in at once. When the warning repeats, two agents share one
credential or a stolen one is in use: run `tmuxde machine rotate` for that
machine.

The agent logs the cause and backs off. After a hub key, token, protocol or
node key refusal it waits 30 seconds.

Hub requests dedicated outbound stream with a sealed invitation
`{"ticket":"<64 hex characters>","kind":"node"}`, or kind `file` or `update`.
Agent connects `/_agent/stream` with the `X-Tmuxde-Ticket` header and no other
credential. The hub finds the stream by ticket alone. A ticket is 32 random
bytes, belongs to one machine control connection and can be consumed once. A
missing, malformed, unknown or used ticket gets 403. New control connection has
fresh pending tickets. Credentials never appear in query strings.

Node stream carries channel N frames of one browser socket as they are, one per
binary frame, in both directions. The agent runs the same sealed endpoint in
front of its node as the hub runs for the local machine, with its own node key
from its config dir and the devices from the last device list, see
[Device lists](#device-lists). It never pairs, and it answers device
management messages and `node-key:list` with `INVALID_MESSAGE`. Hub owned
types never travel there, and a browser closes a socket that gets one on N.
Closing stream releases its local node context without killing tmux sessions.
Every browser gets separate context and attach client.

File streams are sealed on channel 3 like update streams, with keys from
the control exporter and the stream ticket. The agent is the initiator, so
both directions start at seq 0. The hub sends `{"fileId":"<32 hex>"}`. The
agent looks the ID up in its sealed endpoint and answers `{"size":<sealed
size>}`, or `{"error":"not-found"}` or `{"error":"changed"}`. Then the hub
sends `{"offset":<n>,"length":<n>}` over sealed bytes, whole chunks, at
most 983460 bytes, which is 15 chunks. Each reply is one frame, opened raw:
a status byte, then exactly `length` sealed bytes when the status is 0.
Status 1 is not found, 2 changed and 3 failed. The agent closes the stream
after any status but 0, or after a request out of range. No path, name,
key or plaintext crosses the agent link. Stream close releases the
reader, not the file ID. The hub never buffers a whole file.

The hub reads control frames of at most 16 KiB plus 27 bytes for the whole
link. The agent reads that much until the welcome, then up to 2 MiB plus 27
bytes, so a list of 256 devices fits. Stream frame limit is 2 MiB plus 27
bytes. Each machine has 64 pending/active streams. Write and stream
establishment timeouts are 15 seconds. Agent reconnects with bounded
backoff and jitter. Input and mutations are never
replayed. Link failure closes all data streams and browser attachment sockets;
UI reconnects with fresh session inventory and attachment.

### Node key pin

`Record` in `machines.json` has `nodeKey`, the agent's pk_A in standard
base64, left out when empty. The hub checks the hello's `nodeKey` after the
token and before the welcome, under the same `machines.lock` flock and
atomic rename that `tmuxde machine` uses:

- A record rotated or revoked since the token check refuses with
  `Machine credential rejected`.
- A pin that differs refuses with `Node key changed. Run tmuxde machine forget-key <id> on the server`.
- A key equal to the hub's own local endpoint key, or to the pin of another
  record that is not revoked, refuses with `Node key in use by another machine`.
  A revoked record never links again, and rotate, the only way back, clears
  its pin.
- A record without a pin pins the key. The same key passes.

The agent treats both node key closes as refusals: an error log and the
30 second wait. `tmuxde machine forget-key <id>` clears only the pin.
`tmuxde machine rotate <id>` clears it too. The token check compares ID,
revoked state and token hash only. The link check every 2 seconds also
compares the record's pin with the key the link pinned. A difference ends
the link with 1013 `Node key pin changed on the server`, and the reconnect
pins again. `tmuxde machine list` prints the pin's fingerprint, `unpinned`
or `invalid`. At most 256 machines can be enabled, the most one
`node-key:listed` carries. `machine add`, and `machine rotate` of a revoked
machine, refuse past that.

The hub lists the pins for paired browsers through `node-key:list` on its
local endpoint, see [Agent node keys](#agent-node-keys).

### Device lists

Every agent trusts the devices paired with the server and no others. After
the welcome, a hub message is either an invitation or a device list:

```json
{"ticket":"<64 hex characters>","kind":"node"}
{"kind":"devices","devices":[{"id":"<32 lower hex>","publicKey":"<base64 of pk_D>"}]}
```

- The hub reads `devices.json` of its config dir. The watch starts with the
  first link, reads once right away, then every 2 seconds until the hub
  closes. A pairing, rename or revoke on the local endpoint makes it read at
  once, so browser changes reach agents without the wait. Command line
  changes wait for the poll. A changed list goes to every link. A list
  carries ID and key only, so a rename sends nothing.
- A `devices.json` with more than 256 devices counts as a failed read here.
  The local endpoint keeps reading it, so `tmuxde devices revoke` still
  works.
- One failed read sends nothing. Two failed reads in a row send an empty
  list, so agents trust no device until a read works. A first read that
  fails starts with an empty list.
- The first list goes out right after the welcome, before the link is
  registered. A change during that step still reaches the link: each link
  keeps the version it sent and compares it when its push starts.
- The agent checks each list: `devices` is an array, not null, with no
  `ticket` beside it and at most 256 entries. Each `publicKey` is strict
  standard base64 of a 1216 byte key that parses, and each `id` equals
  `device_id(pk_D)`. No ID repeats. A bad list ends the link.
- An invitation with `devices` ends the link too.
- The agent's sealed endpoint trusts exactly the last list. Its handshakes,
  its device check at the confirm and its revocation sweep read it. A
  device dropped from the list loses its sockets at the next sweep, within
  about 2 seconds.
- The agent keeps the list in memory only. It empties the list when the
  link ends, after every stream stopped. The next link gets a fresh list
  before any invitation.

### Global terminal history search

Feature `terminal:search` enables machine-wide, read-only history search without
attaching a session. Browser fans requests out over authenticated inventory
connections and keeps machine IDs separate when pane IDs overlap.

Client `terminal:search` fields: `requestId` (1 to 128 characters), `query`
(nonblank, single-line literal text, 1 to 256 characters, no NUL) and
`caseSensitive` (boolean). Query is literal, including regex punctuation.
Case-insensitive matching uses Unicode simple case folding.

Server `terminal:search:result` echoes `requestId` and includes `matches`,
`searchedPanes`, `skippedPanes`, `partial`, and optional `error`. Each match has
`sessionName`, `windowId`, `paneId`, `command`, `path`, `line`, `text`, `before`
and `after`. `line` is one-based within captured logical lines. Soft wraps are
joined. Excerpts are plain text. Results use session listing order and newest
matching lines first within each pane. Linked panes are searched once.

Search reads full history retained by tmux plus visible screen. Closed panes and
hidden sessions are omitted. Current output is a snapshot, not a durable archive.
No history is written or persisted. Query text and excerpts are redacted from
message logs. Browser clears results and pending requests on sign-out.

One search runs per node, with a 10-second deadline, up to 256 panes, 100 matching
lines, and a 64 MiB capture budget checked before each pane. Each capture uses the
tmux client's output cap (16 MiB by default), so budget may exceed 64 MiB by one
capture. `partial` reports capture, result, pane or time limits and failed pane
reads. Partial results must never be presented as a complete no-match result.
Offline and older machines are reported separately by UI. Busy or failed requests
return `error` with matching `requestId`. Searches are never queued for reconnect.
A search runs beside the connection's other messages, one at a time per
connection.

Results open their source through existing machine/session/pane navigation.
Opening a result selects its pane at current terminal position. Snippets preserve
matched text even if output has since moved. No historical scroll offset is implied.

### Live terminal previews

Feature `terminal:preview` enables read-only visible-screen previews on inventory connections.

- Client `terminal:preview`: `requestId` (1 to 128 characters), `targets` (up to 32 `{session, paneId}` pairs), `once` (boolean). Session names are 1 to 256 characters and pane IDs match `%` followed by digits. Replaces the connection's previous subscription. Empty targets stop it. `once: true` returns one snapshot. UI previews use continuous subscriptions with `once: false`.
- Server `terminal:preview:frame`: matching `requestId`, `frames` (up to 32 `{paneId, cols, rows, content, unavailable}` records). Content contains ANSI SGR visible-screen output, no history. Dimensions use terminal limits (1 to 1000 columns, 1 to 500 rows). An unavailable pane has empty content. Only changed frames are sent.
- Captures repeat after 150 ms. Each pass has a two-second timeout, a 128 KiB per-screen cap and a 1 MiB aggregate budget. Subscriptions expire after 35 seconds; visible live clients renew every 20 seconds. Disconnect, replacement or empty targets cancels capture and waits for the previous sender to stop.
- Every pass verifies session membership and rejects hidden sessions and their linked panes. Reads never attach a PTY, select a pane, resize tmux or send input. Preview content is omitted from logs.
- UI continuously watches visible cards and open hover previews, including when reduced motion is enabled. Hidden documents and closed Overview tabs stop their subscriptions. Sign-out discards frames. Frames are memory-only and separate from copy captures. Sidebar hover previews share screen subscriptions with Overview. Each hover owner stops on close, keeps subscriptions alive independently of Overview, and receives live updates while open.

### Workspace filename search

`repo:search` in machine features enables `repo:request` action `search`.
`query` is an optional string of 1 to 256 characters on the wire, required and
nonblank for search. `path` selects workspace root, otherwise pane folder is
used. Attached-session pane ownership, file capabilities and allowed/denied
path guards apply exactly as for other repository reads. Existing machine
forwarding and correlated `repo:result` handling carry this action unchanged.

Result is `{ kind: "search", path: string, files: string[], truncated: boolean }`.
`path` is canonical searched directory. `files` contains at most 100 relative
regular-file paths, each at most 4096 characters. Results prefer exact basename,
prefix, substring, path and then ordered-character matches. Space-separated
query terms are case-insensitive and all must match. File contents are not read.

Search skips `.git` and the folders `roots` discovery skips, such as
`node_modules`, `.venv`, `target` and `.cache`. Machines change that list with
`TMUXDE_REPO_SCAN_EXCLUDE`. Directory symlinks are never traversed. File symlinks must resolve
inside searched root and pass path guards. Hidden and Git-ignored files remain
searchable unless policy denies them. Root-confined filesystem access prevents
symlink swaps from escaping workspace.

One search runs per machine repository service. Scans stop at 100,000 entries,
64 levels or three seconds; returned path text is capped at 128 KiB. Extra
matches, scan limits or unreadable subdirectories set `truncated`. Callers must
show partial results and offer a narrower query. A newer filename or content
search from the same connection cancels the older one, which answers kind
`error` with "Request canceled" before the newer one starts. A search while
another connection's search runs receives correlated error with retry
guidance. Disconnect cancels work. Search requests are not replayed after
reconnect. Browser sends the newest query at once and discards stale
query/context replies.

### Repository content search

`repo:content-search` enables `repo:request` action `content-search`. Attached
pane ownership and file read capabilities apply. `path` selects repository
context; absent path uses pane directory. Search always covers discovered
repository root on selected machine. Outside Git repositories it returns error.

`query` is required by handler: one nonblank line, up to 256 UTF-16 units, no NUL.
Matching is literal. Optional `caseSensitive` defaults to false and uses Unicode
simple case folding. Optional `include` and `exclude` are comma-separated patterns,
up to 512 UTF-16 units and 16 patterns each. `*` matches within one path component,
`**` crosses folders, `**/` includes zero folders and `?` matches one character.
Other characters are literal. Patterns without slashes match basenames at any
depth. Patterns with slashes start at repository root. Filters are case-sensitive.
Empty include selects all files. Exclude wins over include.

Git enumerates tracked files and untracked files outside ignore rules. Tracked
files remain searchable even if later ignored. File guards apply before reading
current disk content. Symlinks, binary and non-UTF-8 files are skipped. Unsaved
browser drafts and index-only content are not searched. No Git hooks or filters run.

Result is `{kind: "content-search", root, matches, truncated}`. Each match has
`path` relative to root, one-based `line`, one-based UTF-16 `column` and exclusive
`endColumn`, plain-text `preview`, and zero-based UTF-16 `matchStart` and exclusive
`matchEnd` within preview. One result per matching line highlights first match.
Results sort by path and line. Preview retains up to 60 Unicode code points on
each side of matched text. Position is from disk snapshot; later edits may move it.

Filename and content searches share one scan slot per repository service. A
newer one from the same connection cancels the older one, as for filename
search. Git
listing uses existing Git timeout and output limit. Content scan stops after
three seconds, 100,000 candidate paths, 32 MiB read, 200 matching lines or 256 KiB
of JSON-encoded match objects. Files larger than 1 MiB are skipped. `truncated`
reports limits, oversized files and failed reads. Partial no-match results must
be labelled partial. Policy-denied and binary files are intentionally excluded.
Disconnect cancels work. Existing machine forwarding and request correlation
carry new payload unchanged. Browser drops superseded query and context results.
Reconnect starts a fresh read under current workspace context. Queries and
previews stay in memory. Query text, filters and previews are omitted from logs.

Code mode lives in existing palette. `palette.code` can receive custom shortcut;
terminal search keeps its existing shortcut. Opening result selects editor range,
keeps existing draft and consumes navigation so later tab switches retain view state.

### Versioned file editing

`file:edit:read` accepts `requestId` (1 to 128 characters) and `path`.
`file:edit:save` also requires `content` and `revision` (64 lowercase SHA-256 hex
characters). Revisions describe exact UTF-8 file bytes. Editing is limited to
complete text files up to 1 MiB. JSON-encoded content must also fit within the
connection frame limit. Binary and oversized files keep their previews.

Both answer `file:edit:result` with matching `requestId`, `path` and `result`.
Result is `{status: "ok", document}` or `{status: "conflict", document}`, where
document contains `content`, `revision` and `writable`. Failures return
`{status: "error", error}`. Conflict returns current disk text without writing.

Clients keep drafts scoped to machine and path. Disconnected writes are never
queued or replayed. Reconnect reads disk again before saving. An explicit conflict
resolution still uses the latest observed revision, never an unconditional write.
Older agents do not support these messages; editors must not fall back to
`file:write`. Service writes are serialized, but external programs do not share
that lock. Revision checking is not a filesystem-wide atomic compare-and-swap.

### Guarded file moves

Machines advertising `file:rename:no-replace` accept `noReplace: true` on
`file:rename`. Existing destination files, folders and symlinks are refused.
Reply remains `file:op:result` with `op: "rename"` and destination `path`.
Legacy requests without this option retain replacement behavior. Clients must
require advertised support and never retry or fall back to an unguarded rename.
Moves remain scoped to one machine and one filesystem and use existing path guards.
Linux uses atomic rename with RENAME_NOREPLACE. Other systems check destination
before rename under service mutex; external writers can race that portable check.

### Manual binary updates

Updates use hub requests on channel H, separate from node messages, see
[Hub requests on H](#hub-requests-on-h). `updates.ts` owns browser schemas.
`internal/update` owns Go types and validation, and `internal/hub/updates`
answers the requests. Shared payload fixtures live in
`fixtures/http/updates.json` and `update-requests.json`.

| `op` | Effect |
| --- | --- |
| `updates:status` | Read inventory, last check and current job |
| `updates:check` | Explicit latest stable GitHub release lookup |
| `updates:start` | Start selected components from checked snapshot |
| `updates:job` | Read current job |
| `updates:cancel` | Cancel preparation or clean interrupted staging |

Start fields are `{id, snapshot, targets}`. IDs contain 1 to 80 ASCII letters,
digits, underscores or hyphens. Targets must be unique, with 1 to 64 entries.
Snapshot expires after one hour. Caller cannot supply URLs, commands or paths.
Same current request ID returns same job. Previously consumed IDs cannot start
another job. Browser never retries a lost install request automatically.

Status has `components`, nullable `snapshot` and nullable `job`. Each component
reports identity, kind, version, OS, architecture, online status, eligibility,
reason, available version and download size. Kinds are server, agent and speech.
Jobs include pinned snapshot, target version, creation time, active flag and
per-component transactions. Phases are pending, downloading, verifying, staged,
starting, installing, restarting, rolling-back, awaiting-reconnect, updated,
failed, rolled-back, rollback-failed, cancelled and interrupted.

Settings mount, status polling and reconnect never perform release discovery.
Only explicit check reads public metadata. Only explicit install downloads assets.
Agent `update-v1` capability adds optional `update` inventory and dedicated
authenticated `update` stream. Existing node messages and terminal streams are
unchanged. Older agents stay visible with manual bootstrap reason. An agent of
wire protocol 1 cannot connect to this server. Its offline entry has the reason
"Agent is older than this server and cannot connect. Upgrade it by hand and
reissue its credential".

Every update stream frame is a seal frame on channel 3, both ways. Keys come
from the control link: `ss_t = Expand(exp, "tmuxde v2 stream " ‖ ticket, 32)`,
then `ts_i` and `ts_r` as in Key schedule. The agent is the initiator. There
is no handshake and no confirm, so both directions start at seq 0. A request
holds at most 2 MiB, a reply at most 1 MiB.

Update stream starts with JSON `{operation, id, package}`. Operations are stage,
apply, status and cancel. Package carries tag, asset, checksums and Sigstore bundle.
Byte fields use JSON base64. Agent verifies metadata
before acknowledging stage, then receives archive in sealed frames of up to
64 KiB plaintext each. Archive bytes are data, so the agent keeps trailing zero
bytes there instead of stripping them as padding.
Archive is capped at 1 GiB. The agent checks size and metadata before the
first byte, then writes the archive to a `.receive-*` file in its update
directory, `.<binary>-update` next to its binary, mode 0700, never in the
system temporary folder. It hashes while writing and keeps the file only
when the SHA-256 matches the signed checksums line. A mismatch answers
`update archive checksum mismatch`. The file goes on every failure and after
staging. One stage runs at a time. Another answers
`another update is staging`.
Agent independently verifies archive and executable.
After verification, candidate `version --json` must report matching release version,
communication protocol and updater protocol from `internal/buildinfo/info.go`.
All selected components pass staging before any component restarts.
Replies are `{error, result, notFound?}`. No command or host path crosses stream.
Apply dispatches once. Lost replies are reconciled through status, never replayed.

Native application exits with code 75 only for supervisor update signal.
Supervisor requires matching persisted authorization before installing. Normal
process failures never apply staged files. Parent stays alive across update and
retains original launch settings. No systemd or launchd API is called. Speech
health adds `version`, `binary`, `pid` and `updateControl` on private Unix socket.
Those fields identify native installation; public browser inventory omits paths.

### Inline editor diff

Machines advertising `repo:baseline` accept `repo:request` action `baseline`.
Supply the open file in `path`. The node resolves it through the file guard
and finds the Git repository containing it. The result is
`{kind: "baseline", root, content}`. Tracked files return stage zero index
text. Untracked files return an empty string. Files outside Git return null
for both fields. Ignored files, unresolved merges, binary blobs and blobs
over the Git output limit return null content. Tracked files with active
`ident`, `filter` or `working-tree-encoding` attributes also return null content.
Agents omit baseline content if the encoded reply exceeds the stream limit.
The editor compares this text
with its live buffer. Index changes refresh the baseline.

### Changed file mutations

`repo:mutate` in machine features enables `repo:request` actions `stage`,
`unstage` and `discard`. Each requires `file`, relative to repository root,
and `scope`. Mutations must start at the exact repository root. Supply it in `path`, or omit `path` when the pane is at that root. A missing or moved root cannot redirect a write to an ancestor. Attached-session pane ownership
and file path guards apply. Existing machine forwarding carries requests
and correlated results unchanged. Full authenticated machine access is required.

`stage` accepts unstaged or untracked files. `unstage` accepts staged files
and preserves worktree content, including before first commit. Both handle
rename source and destination together. `discard` accepts unstaged or untracked
files. Unstaged discard restores worktree from index and preserves staged work.
Untracked discard deletes exactly selected file. Staged discard is refused.
Initialized submodules report changed commit pointers in parent status with `submodule: true`. Their file edits appear in child status. Stage and unstage accept these verified Git links. Other directories, symlink paths, Git metadata, merge conflicts and files outside
current change group are refused. Success returns fresh `status`; failure
returns `error`. Browser confirms discard and protects unsaved drafts.

Folder menus send listed descendant files one at a time, stop at first
failure and report progress. Requests are bound to original machine and
connection. They are never queued or replayed after disconnect. Refresh after
uncertain results. Partial folder operations are possible.

## Device management

Devices pair with the server only. A paired device manages the server's
devices with four client messages on channel N, and reads the node keys of
the agents with a fifth. The server's sealed endpoint, machine `local`, in
`internal/node/sealed`, answers them itself. They never reach the inner
node, since they act on the trust store, the machine registry and the
identity of the calling device. They work only on a device mode socket.
Schemas: `devices.ts` and the unions. Go: `internal/protocol/device.go`,
`client/device.go` and `server/device.go`.

| Type | From | Fields | Answer |
| --- | --- | --- | --- |
| `device:list` | browser | None | `device:listed` |
| `device:rename` | browser | `id`, `name` | `device:listed` |
| `device:revoke` | browser | `id` | `device:listed`, then the revoked device's sockets close |
| `pair:create` | browser | None | `pair:created` |
| `node-key:list` | browser | None | `node-key:listed` |
| `device:listed` | node | `devices: DeviceInfo[]`, at most 256 | |
| `pair:created` | node | `code`, `expires` | |
| `node-key:listed` | node | `keys: NodeKeyInfo[]`, at most 256 | |

```typescript
type DeviceInfo = {
  id: string;      // 32 lower case hex characters
  name: string;    // 1 to 128 UTF-16 units: 64 characters
  added: string;   // RFC 3339
  addedBy: string; // at most 256, such as "code AB2C by cli"
  current: boolean; // the device that asked
};

type NodeKeyInfo = {
  machineId: string; // a machine ID, never "local"
  name: string;      // 1 to 128 UTF-16 units, the registry name
  publicKey: string; // pk_A in standard base64, 1624 characters
};
```

- `id` is a device ID. `name` in `device:rename` is 1 to 64 characters
  of valid UTF-8 without control characters and without the bidi controls
  U+061C, U+200E, U+200F, U+202A to U+202E and U+2066 to U+2069. Right to
  left letters are allowed. The node trims it and refuses a blank one. The
  same rule holds for `pair:device`, and the browser checks it before it
  opens a socket.
- `code` is a full pairing code as `tmuxde pair` prints it, six groups of
  five. It holds the secret. Go logs leave it out. `expires` is RFC 3339.
- `publicKey` in `NodeKeyInfo` decodes to 1216 bytes, so it ends in `A`,
  `Q`, `g` or `w` and then `==`. No `machineId` repeats in one answer.

Rules:

- The answer to `device:revoke` goes out before any socket closes. The
  server then closes every socket of the revoked device at once, not at
  the next device poll. Work the node took from those sockets but has not
  started never runs. A device may revoke itself. Its own socket closes
  right after the answer. Agents drop the device with the next device
  list, see [Device lists](#device-lists).
- `pair:create` stores a normal code with creator `device <id>`. A device
  paired with it gets `addedBy` `code <codeId> by device <id>`.
- Codes count against the node limits of `tmuxde pair`: 10 live codes and
  20 new codes in 10 minutes. Codes from devices stop one short of each,
  at 9 live codes and 19 new codes, so `tmuxde pair` can always make a
  code. Past that the answer is `BUSY`.
- All paired devices are equal. Any device may rename or revoke any other,
  the last one included, and make codes. A revoke does not cascade:
  devices added by the revoked one stay paired. `addedBy` records the
  chain.
- The node log names the acting device for every rename, revoke and code.
- An agent's endpoint answers `device:list`, `device:rename`,
  `device:revoke` and `pair:create` with `INVALID_MESSAGE` and the text
  "Devices pair with the server. This machine trusts the devices paired
  there." It answers `node-key:list` with `INVALID_MESSAGE` too. Only the
  server's endpoint reads the pinned keys.

Errors come as `error` on N:

| Code | When |
| --- | --- |
| `DEVICE_NOT_FOUND` | Rename or revoke of an ID the server does not list |
| `INVALID_NAME` | Rename to a blank name |
| `BUSY` | A code past the node limits |
| `HANDLER_ERROR` | The trust store or the machine registry could not be read or written. Fixed text |
| `INVALID_MESSAGE` | The message fails its schema, or an agent got one of these messages |

`error` has no request ID. The browser runs device management on its own
socket, `ui/src/features/e2ee/deviceLink.ts`, apart from the workspace
sockets, and sends one request at a time. Every flow opens it to `local`.
The next answer or error belongs to the request in flight. A request whose
socket drops rejects and never goes out again. A timeout drops the socket,
so a late answer reaches no later request. The next request opens a new
socket.

### Agent node keys

`node-key:listed` holds the node key the hub pinned for each registered
agent that is not revoked, see [Node key pin](#node-key-pin), ordered by
machine ID. It leaves out `local`, an entry that would fail the wire
checks, such as one edited by hand, and any machine ID that appears twice
in `machines.json`. The answer travels on N in device mode, so it is as
trusted as the server's pinned node key and this device's key.
`AUTH_TOKEN` alone cannot fake it.

`ui/src/features/e2ee/nodeKeySync.ts` copies it into the browser's pins:

- It needs a pin for `local`. Without one it asks nothing.
- It opens a device link to `local`, sends `node-key:list` and closes the
  link. When the server cannot be asked, no pin changes.
- Pins of agents the server no longer lists go first.
- A new agent gets its key pinned. An agent whose pin holds another key
  gets the old pin forgotten and the new key pinned, only after the
  conflict check passes. The same key changes nothing.
- A key another machine's pin holds is skipped. That agent keeps its old
  pin and is marked `key-changed`. Skipped keys try again while other pins
  land in the same sync, so a key that moved from one agent to another
  still lands.
- The pin of `local` comes from pairing only. The sync never changes it.
- Each changed pin reconnects that machine's sockets.
- Single flight: calls while a sync runs share one more sync after it,
  since the running one may have read the list before the change that
  asked.

`ui/src/features/e2ee/serverTrust.ts` decides when to sync:

- A confirmed server pairing always syncs, then reconnects agents stopped
  as `unpaired` or `unknown-device`.
- An online agent in the machine list without a pin, and an agent that
  reports `unpaired`, `unknown-device` or `key-changed`, sync at most once
  per 30 seconds per machine. A pin change or a retry the browser made
  itself is not a report. The sync opens a socket to `local`, so it also
  learns whether the server still knows this browser. That matters while
  the machine list hides `local`.
- The server shares a new device with its agents a moment after pairing.
  While the server is paired, an agent that reports `unpaired` or
  `unknown-device` is retried with the same pin after 1, 3 and 8 seconds,
  at most one series per agent per 30 seconds. Trust stays as it is while
  a retry runs. After the series the agent shows that the server has not
  shared this browser yet, with Try again. Try again syncs, then
  reconnects.

An agent `key-changed` after a sync that returned the same key means path
interference. The trust screen says so and shows the pinned key. It has no
forget button: agent keys change only through the server. Only a sync
asked for after the report counts. The report takes back what earlier
syncs said about that agent.

### Forget this device

Sign out keeps the device key and pins. "Forget this device" in settings
asks the server once to revoke this device with `device:revoke` and its own
ID, then deletes the device key and every pin, then signs out. The server
tells every agent with its next device list. A server that does not know
the device, `DEVICE_NOT_FOUND` or the alerts `unpaired` and
`unknown-device`, counts as removed. The keys go even when the revoke
failed. The server then keeps an entry no key can use, and the browser
names the device ID for `tmuxde devices revoke` before it signs out.
