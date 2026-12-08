# TmuxDE Updates

You decide when TmuxDE checks for updates and what it installs. Open Settings, check for a newer release, then choose which components to update. Nothing checks GitHub on startup, login or a timer.

## Update from Settings

1. Open **Settings > Updates**.
2. Click **Check for updates**. TmuxDE checks the latest stable GitHub release and shows available versions.
3. Click **Update** beside a component, or select several and click **Update selected**.
4. Review your selection and confirm. Downloads start after confirmation.
5. After updating the server, click **Reload updated UI** to load its new browser files.

Server, remote agents and optional speech service appear separately. Speech is never selected for you. Finish any active dictation before updating it.

Opening Settings only reads local status. Checking for updates does not download binaries or install anything. Server contacts GitHub for checks and downloads. Remote agents receive their update through server and do not need GitHub access.

## What can update

Settings can update native release binaries. This works whether you start TmuxDE from a terminal, systemd, launchd or another service manager. No particular service manager is required.

Running user must own the binary and be able to write to its directory. Agents must be connected. If a component cannot update, Settings shows why.

Docker containers, custom builds and installations where several running instances share one binary need manual updates. Update containers through your container setup. Use [install guide](INSTALL.md#update) for manual binary updates.

Existing installations need one manual upgrade to a release that includes this updater. After that, compatible stable releases can update from Settings. Updater does not install prereleases or downgrade versions.

## What happens during an update

TmuxDE downloads and verifies every selected component before restarting anything. It checks release signatures, file checksums and binary compatibility. An incompatible release stops here and requires a coordinated manual upgrade.

Agents update one at a time, followed by speech if selected, then server last. Browser connections briefly disconnect as their server or agent restarts. Tmux sessions keep running. Your settings, workspaces and speech models stay in place.

Each installation keeps its previous binary. If the new process fails to start, updater attempts to restore that version. If a component fails, remaining components stop updating. Components already updated stay on their new version.

You can cancel while downloads are being prepared. Once installation starts, let it finish. Closing browser does not cancel an accepted update.

## If something goes wrong

Return to **Settings > Updates** to read progress. **Waiting for reconnect** means TmuxDE is waiting to hear from that component. Check its connection and process before starting another update.

**Previous version restored** means rollback succeeded. **Manual recovery required** means it did not. Check process logs and restore a verified release using your normal installation method.

If preparation was interrupted, use **Cancel update** to clear it before trying again. Remote agents must reconnect for their cleanup to finish.

Update records and previous binaries stay on disk for recovery. They do not schedule future checks or installs. [Implementation notes](../internal/update/README.md) cover their locations, verification and restart behavior.

## Upgrade notes

Read these before you upgrade across a release named here. Each one needs a manual upgrade.

### Wire version 2: end to end encryption

This release seals every message between browsers, server and agents, see [security model](SECURITY-MODEL.md). Nothing falls back to the old wire, so all parts move together.

- **In-app update refuses it.** The updater reads the protocol of the downloaded release and stops with "release changes communication protocol; coordinated manual upgrade required" before it restarts anything. Upgrade by hand as in the [install guide](INSTALL.md#update).
- **Server and every agent upgrade together.** The new server refuses old agents, and new agents cannot reach an old server.
- **Agents need a new credential.** The new format is one line, `tmuxde1.<agent token>.<hub key>`. It holds the server's hub key, which the agent checks before it sends its token. An agent with a bare token from an older release refuses to start and says so.
- **The desktop app must be updated too.** Old apps cannot save files from the new server, and the page asks for an app update. The new app cannot save files from an old server.
- **Every browser pairs once, with the server.** Agents do not pair. They trust the devices paired with the server, and the server pins each agent's node key on its first connect.
- **Browsers need HTTPS or `localhost`.** A plain HTTP address on your network shows "HTTPS or localhost required".
- **HTTP APIs are gone.** `/machines`, `/user/<name>`, `/updates`, `/file/ticket` and `/file?path=` no longer exist. Scripts that called them with `AUTH_TOKEN` stop working.
- **`AUTH_TOKEN` needs at least 32 characters.** It was 16. A server with a shorter token refuses to start with "AUTH_TOKEN must be at least 32 characters. Generate one with: openssl rand -hex 32". Check the length before you upgrade. A new token means every browser signs in again.
- **Trust files must belong to the process user.** The server and agents refuse `node-key`, `hub-key`, `devices.json` or `pairing.json` when another user owns them, when they are links, or when group or others may write them. Key files must give group and others no access. Look for files left by `sudo tmuxde ...` or a Docker volume made by another user.

Steps:

1. Check `AUTH_TOKEN` length, for example `printf %s "$AUTH_TOKEN" | wc -c`. Below 32, set a new one with `openssl rand -hex 32`.
2. Upgrade the server binary and restart it. It creates its node key and hub key on first start and logs both fingerprints. Docker setups need the home folder on a volume, see [Docker](INSTALL.md#docker).
3. On the server, run `tmuxde machine list`, then `tmuxde machine rotate <id>` for each machine. Each prints one new credential line.
4. On each agent host, install the new binary, replace the content of `agent-token` or `TMUXDE_AGENT_TOKEN` with the new line and restart the agent. On the server, `tmuxde machine list` then shows each agent's pinned node key fingerprint. It should match the `node key` line in that agent's log.
5. Update the desktop app from the server's release.
6. Sign in on each browser and pair it with the server, with a code from `tmuxde pair` on the server host. Choose It matches only when the fingerprint equals the `Fingerprint:` line. Every agent then opens too. Settings, Devices, Add device pairs further browsers with one code.

## When maintaining releases

Release version comes from Git tag through existing release build. There is no separate update manifest to generate or edit in CI.

Compatibility lives in [internal/buildinfo/info.go](../internal/buildinfo/info.go):

- Bump `ProtocolVersion` when server, agent or speech communication changes break compatibility. Compatible additions keep the same number.
- Change `UpdateProtocol` when update transport or restart contracts break. Those changes require manual install and full process restart.

Both binaries report these values through `version --json`. Updater reads them from verified download before installation. Changing a number does not make incompatible versions work together. Breaking releases need manual upgrade instructions covering affected components. Add them under [Upgrade notes](#upgrade-notes). Release notes link there.
