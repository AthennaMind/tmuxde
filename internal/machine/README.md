# Remote machines

One tmuxde server hosts UI and browser authentication. Agents connect outbound
through HTTPS. Each agent owns its tmux server, files, repositories and path
guards. Central server can run alongside local tmux or without it.

## Central server

Existing `tmuxde serve` keeps local machine enabled. Set `TMUXDE_LOCAL_NODE=false`
for central-only mode. Browser `AUTH_TOKEN`, `CORS_ORIGINS` and listener settings
still apply. Central-only mode requires neither tmux nor `ALLOWED_PATHS`.

Keep central server behind existing Caddy private network policy. Agents must
reach its private HTTPS address and trust its certificate. Agents need no inbound
ports. Across networks, provide private VPN connectivity first.

Create one credential per machine on central server, using its state directory:

```sh
umask 077
tmuxde machine add workstation > agent-token
tmuxde machine list
```

`add` prints machine ID, name and the hub key fingerprint to stderr, and one
credential line to stdout:

```text
tmuxde1.<agent token>.<hub public key, base64url>
```

The hub key lives in `TMUXDE_CONFIG_DIR/hub-key`, mode 0600. `add` creates it
when missing, and the server creates it on start. The agent pins it and checks
it before it sends its token. Transfer the line through a trusted channel into
agent machine's `~/.config/tmuxde/agent-token`, mode 0600. Remove temporary
transfer copy after installation. Registry lives in
`TMUXDE_CONFIG_DIR/machines.json`, with hashes instead of plaintext tokens.
Never use browser AUTH_TOKEN as agent token. A bare token from an older release
is refused at start with a message to reissue it.

## Agent

Use same tmuxde release version on central server and agents, with native archive
for each machine's OS and CPU. Agent machine needs
tmux and git in PATH. Set up existing binary under `~/.local/bin/tmuxde`, then run:

```sh
TMUXDE_SERVER_URL=https://tmuxde.example \
TMUXDE_AGENT_TOKEN_FILE="$HOME/.config/tmuxde/agent-token" \
ALLOWED_PATHS="$HOME/projects" \
~/.local/bin/tmuxde agent
```

`TMUXDE_AGENT_TOKEN` can supply the credential line instead of a file.
Credentials are removed from process environment before spawning local tools.
Credential files must live inside `TMUXDE_CONFIG_DIR`, which file access guards
deny.

For private Caddy CA, copy its public root certificate to agent machine. Either
install it in system trust or set `TMUXDE_CA_FILE=/absolute/path/to/root.crt`.
Certificate verification stays enabled. Server URL must be HTTPS origin without
path, credentials or query. Dev Compose enables `TMUXDE_DEV_ALLOW_HTTP=true`
for direct HTTP connections between containers; no certificates are needed locally.

Agent also supports `TMUX_SOCKET`, `TMUX_DEFAULT_SHELL`, `TMUXDE_CONFIG_DIR`,
`TMUXDE_TMUX_LAUNCHER`, `TMUXDE_REPO_SCAN_EXCLUDE` and `TMUXDE_REPO_SCAN_DEPTH`.
It ignores hub settings such as browser token, listener, origins and dictation
socket.

Nested repository discovery and file search skip dependency, build and cache
folders. Defaults cover common ones such as `node_modules`, `.venv`, `target`,
`Pods` and `.cache`. `TMUXDE_REPO_SCAN_EXCLUDE` adds comma separated folder
names, and a `!name` entry scans a default folder again, for example
`TMUXDE_REPO_SCAN_EXCLUDE=vendor,deps,!target`. `TMUXDE_REPO_SCAN_DEPTH` sets
how many folder levels discovery reads, 1 to 32, default 6. The server reads
both for its local machine too.

## Pairing

Browsers reach every machine through sealed frames, end to end. The server
copies them and cannot read them. Each browser pairs once, with the server.
On the server host, as the user that runs the server, run:

```sh
tmuxde pair
```

Enter the code in the pairing dialog within 10 minutes. Check that the dialog
shows the same fingerprint. `tmuxde devices list` shows paired devices.
`tmuxde devices revoke <id>` removes one and closes its connections on the
server and every agent within seconds. `pair` and `devices` refuse a config
dir without `hub-key`, such as an agent's. In Docker, run
`docker exec <container> tmuxde pair`.

Agents do not pair. The server sends each agent the devices paired with it
over the sealed control link, and the agent trusts those and no others. It
keeps them in memory only. A pairing, rename or revoke in the browser reaches
agents at once. One on the command line waits for the next read of
`devices.json`, about 2 seconds. The server pins each agent's node key in
`machines.json` on its first connect and gives it to paired browsers. A
changed node key is refused until `tmuxde machine forget-key MACHINE_ID`.
`tmuxde machine rotate MACHINE_ID` forgets the pin too. A connected agent
whose pin is forgotten is disconnected within seconds, then reconnects and
pins its key again. At most 256 machines can be enabled, since browsers
learn at most 256 node keys. With
`TMUXDE_LOCAL_NODE=false` the server still runs its local endpoint for
pairing, hidden from the machine list. A compromised server compromises
every machine. See [security model](../../docs/SECURITY-MODEL.md) for key
changes and recovery.

Server and agents must use the same protocol version. The server refuses an
older agent with a close reason in the agent log. This release changes the
wire: upgrade server and agents together by hand, then reissue each agent
credential with `tmuxde machine rotate MACHINE_ID`. In-app update refuses it.

## Control link

Upgrades on `/_agent` and `/_agent/stream` carry no bearer. The agent runs the
control handshake on channel C with the pinned hub key, then sends its token,
node key and hello in the first sealed frame. The hub checks the token, pins
or checks the node key and answers with the welcome, then the device list.
Stream invitations and later device lists are sealed too. A stream upgrade
carries only its single use ticket. Node streams carry channel N frames as
they are. Update streams are sealed with keys from the control link and the
ticket. See `ui/src/protocol/PROTOCOL.md`, Agent protocol version 2.

The agent log names why a server refused it: hub key mismatch, rejected
token, changed or shared node key, other protocol or busy hub. After a
refusal it waits 30 seconds before the next try. The handshake must finish within 3 seconds from the upgrade, on
both ends. At most 64 handshakes wait at once. One more gets HTTP 503 before
the upgrade, and the agent tries again later. A failed handshake gives back
its slot before the close. No limit keys on the agent address, so one client
can still fill all 64 slots. A server on the internet needs a rate limiting
proxy in front of `/_agent`, see
[availability](../../docs/SECURITY-MODEL.md#availability-and-public-servers).

A link whose token checks out replaces the live link of the same machine.
The old agent gets 1008 "Replaced by a newer link for this machine", and the
server logs "agent link replaced by a newer one" with both addresses. After a
half open drop the real agent gets back in at once. When the warning repeats,
two agents share one credential or a stolen one is in use: rotate that
machine's credential.

## User service

On macOS, follow [launchd agent setup](../../docs/MACOS.md). On BSD, use
native service manager and `TMUXDE_TMUX_LAUNCHER=none`. Settings below are Linux
systemd only.

Create `~/.config/systemd/user/tmuxde-agent.service` on agent machine:

```ini
[Unit]
Description=tmuxde remote machine agent
After=default.target

[Service]
Type=exec
ExecStart=%h/.local/bin/tmuxde agent
EnvironmentFile=%h/.config/tmuxde/agent.env
Environment=TMUXDE_TMUX_LAUNCHER=systemd-run
Restart=on-failure
RestartSec=2
KillSignal=SIGTERM
TimeoutStopSec=15
KillMode=control-group
UMask=0077

[Install]
WantedBy=default.target
```

Create
`~/.config/tmuxde/agent.env`, mode 0600, with absolute paths:

```ini
TMUXDE_SERVER_URL=https://tmuxde.example
TMUXDE_AGENT_TOKEN_FILE=/home/user/.config/tmuxde/agent-token
ALLOWED_PATHS=/home/user/projects
TMUXDE_CA_FILE=/home/user/.config/tmuxde/root.crt
```

Omit CA setting when system trust already covers server certificate. Add PATH to
service environment if tmux or git live outside default user service PATH.

```sh
systemctl --user daemon-reload
systemctl --user enable --now tmuxde-agent.service
journalctl --user -u tmuxde-agent.service -f
```

Service requires tmux server to start in separate systemd scope. Agent restarts
close attach clients and watches while tmux sessions continue. Existing tmux
servers started outside service also remain independent. User service persistence
across logout depends on host's user manager and linger configuration.

## Browser

Login once at central server. Sessions sidebar lists every registered machine
with online status and live session, window and pane trees. Inventory connections
never attach terminals. Remote deep links use `/m/<machine-id>/s/<session-name>`.
Existing local routes keep working.

Tab strip is global. Each machine/session pair opens one terminal tab. Files,
diffs, commits and graphs keep their original machine, session and pane context.
Switching terminals keeps those tabs in place. Matching paths and commit hashes on
different machines remain separate. Selecting a saved file or repository tab
reconnects to its original context before issuing requests.

Workspace transitions unmount old consumers before replacing active socket and
machine-scoped state. Unsaved editor changes ask before leaving. Machine sessions
continue in tmux. An offline agent keeps its place in sidebar. Mutations are not
replayed after connection loss. Sign-out disconnects every browser socket.

Dictation stays on central server. Machine changes cancel recording so late
transcription cannot target another machine.

## Credentials and recovery

```sh
tmuxde machine rotate MACHINE_ID > replacement-credential
tmuxde machine revoke MACHINE_ID
tmuxde machine hub-key rotate
```

Rotation and revocation disconnect existing agent within roughly two seconds plus
an in-flight heartbeat timeout. Rotate preserves machine ID and saved browser
state. Install the replacement credential line and restart agent to reconnect.
Revocation blocks reconnect until credential is rotated. Restarting central
server preserves registry; agents reconnect with bounded backoff. Keep registry
and `hub-key` with central server backups. A new hub key needs a new credential
on every agent.

`hub-key rotate` replaces a lost or exposed hub key. It keeps the old key as
`hub-key.old` until the new one is written, prints both fingerprints and lists
the machines to reissue. A running server keeps the old key, so restart it,
then run `machine rotate` for each listed machine and install the new lines.
Do it for every agent at once: a new hub key leaves old agent tokens valid
until their own `machine rotate`. A holder of the old hub key who can redirect
an agent could collect its token meanwhile.

Agent update archives arrive in the update directory `.<binary>-update` next
to the agent binary, mode 0700, never in the system temporary folder. The
agent hashes the archive while it writes and checks it against the signed
checksums before staging. One stage runs at a time.

A newer registration with the same credential replaces the older one. Each machine may
have at most 64 pending or active data streams. Browser and file streams have
independent sockets and bounded frames, so large downloads do not occupy terminal
stream. File streams are sealed and name a file by its random ID only. The
browser opened it on N, so the hub never sees its path, name, key or content.
No hosted broker, public discovery or browser connections to agents exist.

## Development and checks

Dev agents connect to `http://server-dev:24200` directly with
`TMUXDE_DEV_ALLOW_HTTP=true`. Keep existing server-dev network isolation.
Dev Compose writes each agent credential on start. A missing file or a bare
token from an older release is replaced: the bootstrap rotates the machine of
the same name, so its ID stays.

`internal/machine/integration_test.go` starts two local nodes with dedicated tmux
sockets and a TLS test hub. Tests cover duplicate session/pane IDs,
remote range reads, path guards, credentials and reconnect with session survival.
`control_integration_test.go` records the control link and update streams
through a proxy and finds no token, hostname or archive bytes in clear.
Run natively with `go test -tags=integration -run '^TestIntegration' -count=1 ./internal/machine`.
Default `go test ./internal/machine` runs unit tests without tmux.
