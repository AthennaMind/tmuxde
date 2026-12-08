# TmuxDE Security Model

TmuxDE seals every message between your browser and a machine in its own layer, inside the WebSocket and independent of TLS. Reverse proxies, TLS terminators and logs carry ciphertext only. This page covers keys, channels, pairing, revocation and recovery. Byte layouts, labels and limits live in [PROTOCOL.md, Wire encryption](../ui/src/protocol/PROTOCOL.md#wire-encryption).

The design has not had an independent review yet.

## What it protects

- Traffic between browser and machine, against anyone who reads it on the way: proxies, TLS terminators, packet recorders and logs. Every key exchange mixes X25519 and ML-KEM-768, so recorded traffic stays safe from a later quantum computer too.
- Remote machines against a passive look into the server: its disk, memory, logs and backups. The server never holds channel N keys, so it cannot open terminals, files or Git of a remote machine. It does hold the keys of its own links to agents: the control link, update streams and file streams. Those carry no N secret, and file streams carry only sealed chunks.
- Machines against a stolen `AUTH_TOKEN` alone. The token opens the server, not a machine. A machine also needs a paired device key.

## What it does not protect

- **The UI itself.** The server serves the browser UI. Whoever controls the server, or the proxy in front of it, can serve changed JavaScript that reads everything the page sees. The desktop app loads the same UI.
- **The server's own machine.** Its node runs inside the server process. Proxies and logs see ciphertext, but that process sees the plaintext of the local machine.
- **Dictation.** The server decrypts audio and hands it to the speech service by design.
- **Server data.** Settings, keybindings, the machine list and update state belong to the server. They are sealed on the wire, and the server reads and stores them.
- **Metadata.** The server sees which machine a browser opens, timing and sizes of messages, file IDs and file sizes, client addresses, and the machine list with names, hostnames, platforms and versions.
- **A device in someone else's hands.** Its key opens every machine it is paired with until you revoke it.

## Keys

| Key | Where it lives | What it proves |
| --- | --- | --- |
| Node key | `node-key` in `TMUXDE_CONFIG_DIR` on the server and on each agent | A machine to its devices. Devices pin it |
| Device key | IndexedDB of each browser profile or desktop app, per server address | A device to its machines |
| Hub key | `hub-key` in `TMUXDE_CONFIG_DIR` on the server | The server to its agents. Each agent credential pins it |
| `AUTH_TOKEN` | Server environment and browser storage | Browser and server to each other. Never sent, see [Sign in token](#sign-in-token) |
| Agent token | Server registry as a hash, agent credential file | An agent to the server, sent only inside the sealed link |

- Every long-term and one-time key is a hybrid of X25519 and ML-KEM-768, combined as in X-Wing.
- Messages use AES-256-GCM with keys from HKDF-SHA256. Keys move forward every 65536 messages.
- Key files have mode 0600. A key file that group or others can read is refused, and a damaged one is never replaced.
- Every trust file must be a regular file owned by the user that runs the process. A symbolic link is refused, a dangling one too. `devices.json` and `pairing.json` must not be writable by group or others. A refused file fails loudly and stays as it is. These checks run on Unix systems.
- A config folder that group or others can write, or that another user owns, gives a warning at start but does not stop it. So run `tmuxde pair` and `tmuxde devices` as the user that runs the server or agent, not as root through `sudo`.
- The browser keeps the X25519 half of its device key as a CryptoKey that scripts cannot export. The ML-KEM half is wrapped with another key of that kind. This stops a script from reading the key. It does not stop a copy of the whole browser profile.
- The browser asks for persistent storage once, when it stores a new device key, so storage pressure does not evict it. Without IndexedDB the key lives in page memory only and a reload loses it. The machine trust screen and Settings, then Devices, warn about that.
- Each machine keeps `devices.json` with the ID, name, public key and creator of each paired device, and `pairing.json` with live codes. `pairing.json` holds a key derived from each code, never the code. That key still pairs a device until the code expires, so the file is as secret as the code.
- File access guards deny the config directory, so no file request reads these files.

## Sign in token

The browser proves `AUTH_TOKEN` inside the hub handshake on channel H. The token never crosses the wire.

The handshake does not prove the server to the browser. Anyone who answers the browser's hello gets the browser's confirm, which is an offline check value for the token. Examples: a TLS terminating proxy, a CDN, a tunnel, a bad certificate authority, or plain HTTP on a network. That party can then test token guesses offline at hash speed. A guessed token opens the server on H: settings, dictation, the machine list and file tickets. It does not open channel N.

So the token must be long and random. The server refuses to start with a token shorter than 32 characters. Make one with `openssl rand -hex 32`. Pinning a server key in the browser, or a PAKE, would close this. Both wait until the UI ships with the desktop app instead of from the server.

The browser keeps the stored token when the server refuses it. An alert is not authenticated, so an attacker on the path could fake one. The browser shows the sign in page with Try the saved token again. Only Disconnect or Forget this device deletes the token.

## Channels

| Channel | Ends | Keys from | Carries |
| --- | --- | --- | --- |
| H | Browser and server | `AUTH_TOKEN` and a one-time key | Sign in, ping, dictation, settings, machine list, updates, file tickets |
| N | Paired device and machine | Node key, device key and a one-time key | Terminals, sessions, files, repositories, device management |
| C | Agent and server | Hub key and a one-time key | Agent sign in, stream invitations |
| Update and file streams | Agent and server | The control link and a single use ticket | Update packages, sealed file chunks |

- The server copies N frames between browser and agent as they are. It has no N keys, so it can neither open nor forge them. A browser also closes a socket that gets a server message on N.
- Every frame is binary and numbered. A text frame, a gap, a repeat or a bad tag closes the socket. Nothing replays after a reconnect.
- Browsers need HTTPS or `localhost`. A plain HTTP address on a network shows "HTTPS or localhost required".

### Files

- Opening a file over N gives a random file key and file ID. The server serves the sealed 64 KiB chunks at `/file` by ID. No URL names the path. The browser decrypts, a service worker decrypts for media, and the desktop app decrypts its downloads.
- `/file` needs a ticket from the server, asked for on H. A ticket opens one file ID on one machine, for 10 minutes. It rides in the query string, since media elements cannot send headers. It yields only ciphertext, but it is a bearer: do not log query strings in a proxy in front of the server.
- Each chunk is bound to the file ID, its index, the last chunk flag and the file size. A machine refuses to read a file whose size, modification time or identity changed since the open. So every chunk of one file ID comes from the file as it was then, and the server cannot mix older chunks into a newer read. An edit that keeps the size and lands within the file system's time resolution can still pass.
- The service worker fetches only this origin's `/file`, and takes messages only from this origin's pages. It keeps image, audio, video and PDF types, SVG excluded, and serves any other type as `application/octet-stream`. Every answer has `X-Content-Type-Options: nosniff`, and every answer but a PDF runs under `Content-Security-Policy: sandbox`.

## Pairing

Each browser pairs once with each machine, the server's own machine included.

1. On the machine, as the user that runs the server or agent, run `tmuxde pair`. In Docker, run `docker exec <container> tmuxde pair`.
2. In the browser, choose Pair this machine and enter the code.
3. Compare the fingerprint the dialog shows with the `Fingerprint:` line. The dialog also shows the name the machine sends, and warns when it differs from the server's name for that machine. Choose It matches only when the fingerprints are equal. Only then does the browser save the key and connect.
4. If they differ, choose It does not match. The browser saves nothing and connects to nothing, and shows its own device ID. The machine may still list that device, since it stored it before the compare. On the machine, run `tmuxde devices list` and revoke every device you do not recognize.

During the compare the dialog closes only through those two buttons. Closing the tab there pins nothing, but the machine keeps the new device entry, as after It does not match.

A code is 30 base32 characters: a 4 character ID and a 128 bit secret. It works once, for 10 minutes. Five failed attempts burn it. A machine holds at most 10 live codes and makes at most 20 codes in 10 minutes. Codes that paired devices make, through Create pairing code or an invite, stop one short of each limit. So a paired device cannot use up the last code that `tmuxde pair` needs.

A machine answers every code ID the same way, live or not. A code ID that is not live gets a decoy reply and fails at the confirm, like a wrong secret. So nobody can probe for live code IDs, and attempts on unknown IDs count nowhere. No machine-wide failure limit exists, so a flood of guesses cannot block a real code.

The pair handshake mixes a key derived from the code. The server relays it and sees only the code ID, so without the code it can neither pair itself nor swap keys. The browser pins the node key under the machine ID and refuses one node key under two machine IDs.

## Devices and revocation

- Settings, then Devices, lists the devices of each paired machine. Rename and Revoke work per machine. Create pairing code makes a code for another browser.
- On the machine: `tmuxde devices list`, `tmuxde devices rename <id> <name>` and `tmuxde devices revoke <id>`.
- A revoke from Settings closes the device's sockets on that machine at once. A revoke on the command line closes them within about 2 seconds.
- Revoke removes the entry. The device must pair again to come back.
- All paired devices are equal. Any of them can rename or revoke any other device of that machine, the last one included. Any of them can make pairing codes and invites, so it can add devices without a step on the host.
- Revoke does not cascade. Devices that a revoked device added stay paired. `tmuxde devices list` shows who added each device. Revoke those by hand when needed.
- While devices are connected, the machine reads `devices.json` about every 2 seconds. One failed read keeps the sockets open. Two failed reads in a row close every device socket, since the machine then trusts no device.
- Device names have 1 to 64 characters, with no control characters and no bidirectional text controls, such as U+202E. So a name cannot reorder itself to look like another one. Right to left letters are fine.

## Device invites

Add device, under Settings, then Devices, pairs a new browser with every machine at once.

1. The trusted browser makes one invite code with a random secret. For each paired online machine it derives a separate share from that secret and the machine ID, and stores it there as a normal pairing code.
2. On the new browser, choose Pair this machine, then Use an invite code, and enter the code.
3. The new browser reads the machine list and pairs with each machine that holds a share.

The secret stays on the two browsers. Each machine learns only its own share, so it cannot pair a device with another machine. An invite works once per machine, for 10 minutes. Offline machines show a retry while it works.

## Key change

The browser pins each machine's node key. When a machine does not prove that key, the browser stops and shows Key changed with the pinned fingerprint. The warning itself is not authenticated, so it names both causes and shows no new key.

1. On the host, run `tmuxde pair` and compare its `Fingerprint:` line with the pinned one.
2. Same fingerprint: the key did not change and something interfered. Do not pair again. Check the network and any proxy.
3. Different fingerprint, and you know why, such as a reinstall or a new config folder: choose Forget pinned key and pair again.

Agents pin the hub key the same way. An agent whose server shows another hub key logs the mismatch and waits.

## Recovery

### Lost or stolen device

From another paired browser, revoke it under Settings, then Devices, on each machine. Or on each host run `tmuxde devices list`, then `tmuxde devices revoke <id>`. That browser also holds `AUTH_TOKEN`. Change it in the server settings and restart the server.

### Forget this device

Settings, then Connection, then Forget this device, revokes this browser on each online paired machine, deletes its device key and pins, and signs out. A machine that was offline keeps an entry that no key can use. The dialog names those machines and the device ID for `tmuxde devices revoke`.

Sign out alone keeps the device key and pins.

### Damaged device key

When the browser cannot read its own device key, machines show Device key damaged. Reset this device key makes a new key. Then pair each machine again, with codes or one invite.

### Lost node key

A machine makes a new node key on start when the file is missing, for example after a new config folder or a container recreated without its volume. Its paired devices are usually gone with it. Browsers then show Key changed or Not paired. Check the fingerprint on the host, forget the pinned key and pair again.

A key file that exists but does not read stops the start, so a damaged key never replaces itself. Restore it from a backup, or remove it to make a new key and pair again.

Keep the config folder with your backups. It holds the node key, hub key, paired devices and the machine registry.

### Lost or exposed hub key

A new hub key needs a new credential on every agent. `tmuxde machine hub-key rotate` makes one:

1. On the server, run `tmuxde machine hub-key rotate`. It prints the old and new fingerprints and lists the machines to reissue.
2. Restart the server. A running server keeps the old key until then.
3. For each listed machine, run `tmuxde machine rotate <id>`, install the new credential line on that agent and restart it.

A new hub key does not void agent tokens. Each old token works until its own `machine rotate`. Whoever holds the old hub key and can redirect an agent, TLS included, can still collect that agent's token and connect as that machine. So run `tmuxde machine rotate` for every listed machine right after the restart, not later. A stolen agent token lets its holder take over that machine's link and its metadata. It never opens channel N, since the holder has no node key.

A server that starts without a hub key makes a new one. Reissue every credential the same way.

### Agent link replaced

A link that proves an agent token replaces the live link of the same machine. The old link closes with "Replaced by a newer link for this machine". The server logs the warning "agent link replaced by a newer one" with both client addresses. After a dropped network this is the real agent coming back. When it repeats, two agents share one credential, or a stolen one is in use. Run `tmuxde machine rotate` for that machine.

## Availability and public servers

No limit keys on the client address, since many clients share one address behind NAT or a proxy. The server caps totals only:

- 256 open browser sockets.
- 64 browser sockets in the sign in handshake, each at most 3 seconds.
- 64 agent sockets in their handshake, each at most 3 seconds.
- 100 frames per second on one browser socket.

Over a cap the server answers HTTP 503 before the upgrade. A socket that fails before it signs in gives back its slots at once, and its peer gets 250 ms to answer the close. Open sockets keep working.

One client can still fill all handshake slots. Everyone else then gets 503 until those free up, agents included. A server reachable from the internet needs a reverse proxy in front that limits connections and requests per client address on `/_relay` and `/_agent`.

## Command reference

Every command reads `TMUXDE_CONFIG_DIR`, default `~/.config/tmuxde`. Run it as the user that runs the server or agent. None needs a running process.

| Command | Where | Does |
| --- | --- | --- |
| `tmuxde pair` | Server or agent host | Prints a pairing code, its expiry and the node key fingerprint |
| `tmuxde devices list` | Server or agent host | Lists paired devices: ID, time added, name, who added it |
| `tmuxde devices rename <id> <name>` | Server or agent host | Renames a paired device |
| `tmuxde devices revoke <id>` | Server or agent host | Unpairs a device. A running process closes its sockets within seconds |
| `tmuxde machine add <name>` | Server | Creates a machine and prints its credential line once |
| `tmuxde machine list` | Server | Lists machines without credentials |
| `tmuxde machine rotate <id>` | Server | Replaces a machine credential and prints the new line once |
| `tmuxde machine revoke <id>` | Server | Disconnects a machine and disables its credential |
| `tmuxde machine hub-key rotate` | Server | Makes a new hub key. Restart the server, then reissue every agent credential |

A credential line is `tmuxde1.<agent token>.<hub public key>`. It works as the content of `TMUXDE_AGENT_TOKEN_FILE` or as `TMUXDE_AGENT_TOKEN`.
