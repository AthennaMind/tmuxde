# TmuxDE Security Model

TmuxDE seals every message between your browser and a machine in its own layer, inside the WebSocket and independent of TLS. Reverse proxies, TLS terminators and logs carry ciphertext only. This page covers keys, channels, pairing, revocation and recovery. Byte layouts, labels and limits live in [PROTOCOL.md, Wire encryption](../ui/src/protocol/PROTOCOL.md#wire-encryption).

The design has not had an independent review yet.

## What it protects

- Traffic between browser and machine, against anyone who reads it on the way: proxies, TLS terminators, packet recorders and logs. Every key exchange mixes X25519 and ML-KEM-768, so recorded traffic stays safe from a later quantum computer too.
- Remote machines against a passive look into the server: its disk, memory, logs and backups. The server never holds channel N keys of a remote machine, so it cannot read its terminals, files or Git. It does hold the keys of its own links to agents: the control link, update streams and file streams. Those carry no N secret, and file streams carry only sealed chunks.
- Machines against a stolen `AUTH_TOKEN` alone. The token opens the server, not a machine. A machine also needs a device key paired with the server.
- Machines against a stolen agent token alone. The server pins each agent's node key, so the holder cannot pose as that machine to browsers. See [Agent node keys](#agent-node-keys).

## What it does not protect

- **A compromised server.** Browsers pair with the server only, and every agent trusts the devices the server lists. Whoever controls the server controls every machine. See [Trust in the server](#trust-in-the-server).
- **The UI itself.** The server serves the browser UI. Whoever controls the server, or the proxy in front of it, can serve changed JavaScript that reads everything the page sees. The desktop app loads the same UI.
- **The server's own machine.** Its node runs inside the server process. Proxies and logs see ciphertext, but that process sees the plaintext of the local machine.
- **Dictation.** The server decrypts audio and hands it to the speech service by design.
- **Server data.** Settings, keybindings, the machine list and update state belong to the server. They are sealed on the wire, and the server reads and stores them.
- **Metadata.** The server sees which machine a browser opens, timing and sizes of messages, file IDs and file sizes, client addresses, and the machine list with names, hostnames, platforms and versions.
- **A device in someone else's hands.** Its key opens every machine of the server until you revoke it.

## Trust in the server

A browser pairs once, with the server. The server then vouches for both sides:

- For browsers to agents. The server sends each agent the devices paired with it, over the sealed control link. The agent trusts those devices and no others. It keeps the list in memory only and drops it when the link ends.
- For agents to browsers. The server pins each agent's node key on its first connect. A paired browser reads those keys from the server on channel N and pins them. That answer is sealed with the server's pinned node key and the browser's device key, so `AUTH_TOKEN` alone cannot fake it.

Channel N stays end to end between device key and node key. For remote machines the server still copies N frames it cannot read.

Still protected:

- Proxies, TLS terminators and logs see ciphertext only.
- A passive look into the server finds no N key of a remote machine. It cannot read remote terminals, files or Git.
- A stolen `AUTH_TOKEN` alone opens no machine. A device key paired with the server is needed.
- A stolen agent token alone cannot pose as that machine to browsers. The server refuses any node key but the pinned one.

Accepted, in exchange for one pairing:

- Whoever can change the server's `devices.json`, or run code as the server, can add a device that every agent accepts.
- Whoever can change the server's `machines.json`, or run code as the server, can give browsers another node key for an agent. The server relays every agent's N frames, so it can then stand between browser and agent.
- Whoever holds the hub key and can redirect agent connections, TLS included, can send those agents a device list of their choice.

A compromised server compromises every machine. That was already so, since the server serves the UI.

With `TMUXDE_LOCAL_NODE=false` the server still runs its own sealed endpoint, machine ID `local`. Browsers pair with it, manage devices on it and read agent node keys from it. It serves no terminal, file or repository, and the machine list hides it.

## Keys

| Key | Where it lives | What it proves |
| --- | --- | --- |
| Node key | `node-key` in `TMUXDE_CONFIG_DIR` on the server and on each agent | A machine to devices. Browsers pin the server's at pairing and each agent's from the server. The server pins each agent's in `machines.json` |
| Device key | IndexedDB of each browser profile or desktop app, per server address | A device to the server, and through the server's device list to every agent |
| Hub key | `hub-key` in `TMUXDE_CONFIG_DIR` on the server | The server to its agents. Each agent credential pins it. Device lists travel on the links it proves |
| `AUTH_TOKEN` | Server environment and browser storage | Browser and server to each other. Never sent, see [Sign in token](#sign-in-token) |
| Agent token | Server registry as a hash, agent credential file | An agent to the server, sent only inside the sealed link |

- Every long-term and one-time key is a hybrid of X25519 and ML-KEM-768, combined as in X-Wing.
- Messages use AES-256-GCM with keys from HKDF-SHA256. Keys move forward every 65536 messages.
- Key files have mode 0600. A key file that group or others can read is refused, and a damaged one is never replaced.
- Every trust file must be a regular file owned by the user that runs the process. A symbolic link is refused, a dangling one too. `devices.json` and `pairing.json` must not be writable by group or others. A refused file fails loudly and stays as it is. These checks run on Unix systems.
- A config folder that group or others can write, or that another user owns, gives a warning at start but does not stop it. So run `tmuxde` commands as the user that runs the server or agent, not as root through `sudo`.
- The browser keeps the X25519 half of its device key as a CryptoKey that scripts cannot export. The ML-KEM half is wrapped with another key of that kind. This stops a script from reading the key. It does not stop a copy of the whole browser profile.
- The browser asks for persistent storage once, when it stores a new device key, so storage pressure does not evict it. Without IndexedDB the key lives in page memory only and a reload loses it. The machine trust screen and Settings, then Devices, warn about that.
- The server keeps `devices.json` with the ID, name, public key and creator of each paired device, and `pairing.json` with live codes. `pairing.json` holds a key derived from each code, never the code. That key still pairs a device until the code expires, so the file is as secret as the code. Agents keep neither file. They hold the server's device list in memory.
- The server's `machines.json` holds each agent's token hash and pinned node key.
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
| N | Paired device and machine | Node key, device key and a one-time key | Terminals, sessions, files, repositories. On the server also device management and agent node keys |
| C | Agent and server | Hub key and a one-time key | Agent sign in and node key, device lists, stream invitations |
| Update and file streams | Agent and server | The control link and a single use ticket | Update packages, sealed file chunks |

- The server copies N frames between browser and agent as they are. It has no N keys of an agent, so it can neither open nor forge them. A browser also closes a socket that gets a server message on N.
- Every frame is binary and numbered. A text frame, a gap, a repeat or a bad tag closes the socket. Nothing replays after a reconnect.
- Browsers need HTTPS or `localhost`. A plain HTTP address on a network shows "HTTPS or localhost required".

### Files

- Opening a file over N gives a random file key and file ID. The server serves the sealed 64 KiB chunks at `/file` by ID. No URL names the path. The browser decrypts, a service worker decrypts for media, and the desktop app decrypts its downloads.
- `/file` needs a ticket from the server, asked for on H. A ticket opens one file ID on one machine, for 10 minutes. It rides in the query string, since media elements cannot send headers. It yields only ciphertext, but it is a bearer: do not log query strings in a proxy in front of the server.
- Each chunk is bound to the file ID, its index, the last chunk flag and the file size. A machine refuses to read a file whose size, modification time or identity changed since the open. So every chunk of one file ID comes from the file as it was then, and the server cannot mix older chunks into a newer read. An edit that keeps the size and lands within the file system's time resolution can still pass.
- The service worker fetches only this origin's `/file`, and takes messages only from this origin's pages. It keeps image, audio, video and PDF types, SVG excluded, and serves any other type as `application/octet-stream`. Every answer has `X-Content-Type-Options: nosniff`, and every answer but a PDF runs under `Content-Security-Policy: sandbox`.

## Pairing

Each browser pairs once, with the server. Every agent of that server then accepts it. Agents do not pair.

1. On the server host, as the user that runs the server, run `tmuxde pair`. In Docker, run `docker exec <container> tmuxde pair`. Without `hub-key` in the config folder it refuses with "No hub key in <dir>. Devices pair with the server. Run this on the server host, as the user that runs it, after tmuxde serve started once with this config dir." Only a server has `hub-key`, and it makes it on first start. So the command refuses on an agent host, and on a server that never started.
2. In the browser, choose Pair with the server and enter the code. The notice above the machine list, the overview, Settings, then Devices, and the trust screen of the open machine offer it.
3. Compare the fingerprint the dialog shows with the `Fingerprint:` line. The dialog also shows the name the server sends, and warns when it differs from the server's name in the machine list. Choose It matches only when the fingerprints are equal. Only then does the browser save the key and connect.
4. If they differ, choose It does not match. The browser saves nothing and connects to nothing, and shows its own device ID. The server may still list that device, since it stored it before the compare. On the server host, run `tmuxde devices list` and revoke every device you do not recognize.

During the compare the dialog closes only through those two buttons. Closing the tab there pins nothing, but the server keeps the new device entry, as after It does not match.

After It matches the browser asks the server for the node keys of its agents and pins them, see [Agent node keys](#agent-node-keys). The server sends every agent the new device list at once. The browser tries an agent that still refuses it again after 1, 3 and 8 seconds. Only then does it say that the server has not shared this browser with it yet, and offer Try again.

A code is 30 base32 characters: a 4 character ID and a 128 bit secret. It works once, for 10 minutes. Five failed attempts burn it. The server holds at most 10 live codes and makes at most 20 codes in 10 minutes. Codes that paired devices make through Add device stop one short of each limit. So a paired device cannot use up the last code that `tmuxde pair` needs.

The server answers every code ID the same way, live or not. A code ID that is not live gets a decoy reply and fails at the confirm, like a wrong secret. So nobody can probe for live code IDs, and attempts on unknown IDs count nowhere. No server-wide failure limit exists, so a flood of guesses cannot block a real code. An agent gives every pair attempt the decoy reply, so pairing with an agent always fails like a wrong code.

The pair handshake mixes a key derived from the code. Proxies on the way see only the code ID, so without the code they can neither pair nor swap keys. The browser pins the server's node key under machine ID `local` and refuses one node key under two machine IDs.

## Agent node keys

The server pins each agent's node key in `machines.json` when the agent first connects, before it answers. Each later connect must send the same key.

- Another key closes the link with "Node key changed. Run tmuxde machine forget-key <id> on the server". The agent logs it and waits 30 seconds before the next try.
- A key that the server's own endpoint or another enabled machine holds closes the link with "Node key in use by another machine". Give each agent its own config folder.
- `tmuxde machine forget-key <id>` forgets the pin. A connected agent loses its link within about 2 seconds, with "Node key pin changed on the server", and connects again. The next agent that connects with that machine's credential pins its key. `tmuxde machine rotate <id>` forgets the pin too.
- At most 256 machines can be enabled, the most one `node-key:listed` carries. `machine add`, and `machine rotate` of a revoked machine, refuse past that.
- `tmuxde machine list` shows the fingerprint of each pinned key, or `unpinned`. The agent logs its own as `node key` at start. Compare the two after a first connect or a forget-key, since until then the credential pins whatever key comes first.

So a stolen agent token alone cannot pose as that machine to browsers. Another key is refused, and the pinned key works only for whoever holds its private half.

A paired browser reads the pinned keys from the server and pins each one under its machine ID. It forgets the pin of an agent the server no longer lists. The server's own pin comes from pairing only, and the list never changes it. The browser asks again after a pairing, when an online agent has no pin, and when an agent has no paired device yet or did not prove its key. Each agent asks at most once every 30 seconds. A key that this browser already pins for another machine is not saved, and that agent shows Key check failed.

## Devices and revocation

- Settings, then Devices, lists the devices paired with the server. Rename and Revoke act on that list. Add device makes a pairing code for another browser and shows the server fingerprint to compare.
- On the server host: `tmuxde devices list`, `tmuxde devices rename <id> <name>` and `tmuxde devices revoke <id>`. On an agent host these refuse, as `tmuxde pair` does.
- A revoke from Settings closes the device's sockets on the server at once, and the server sends every agent the new list at once. A revoke on the command line closes them within about 2 seconds, since the server reads `devices.json` about every 2 seconds. Each agent checks its open sockets against its list about every 2 seconds. Pairing and rename from the browser reach agents at once too.
- Revoke removes the entry. The device must pair again to come back.
- All paired devices are equal. Any of them can rename or revoke any other device, the last one included. Any of them can make pairing codes, so it can add devices without a step on the host.
- Revoke does not cascade. Devices that a revoked device added stay paired. `tmuxde devices list` shows who added each device. Revoke those by hand when needed.
- While devices are connected, the server reads `devices.json` about every 2 seconds. One failed read keeps the sockets open. Two failed reads in a row close every device socket, since the server then trusts no device. The list agents get follows the same rule. One failed read sends nothing. Two in a row send an empty list, so agents trust no device until a read works again.
- A `devices.json` with more than 256 devices counts as a failed read for agents, and the log names the cause. The server itself keeps reading it, so `tmuxde devices revoke` still works.
- An agent checks each list it gets: every key parses, every ID matches its key, no ID repeats, and at most 256 devices. A bad list ends the link. When the link ends the agent forgets the list. The next link sends a fresh one before any browser socket reaches the agent.
- Device names have 1 to 64 characters, with no control characters and no bidirectional text controls, such as U+202E. So a name cannot reorder itself to look like another one. Right to left letters are fine.

## Key change

The browser pins the server's node key at pairing, and each agent's node key from the server. A machine that does not prove its pinned key stops the browser.

### Server key

The server's own machine shows Key changed for the server with the pinned fingerprint. Settings, then Devices, says the server did not prove its key. Agents keep the pins they have, but the browser cannot ask the server for new ones. The warning itself is not authenticated, so it names both causes and shows no new key.

1. On the server host, run `tmuxde pair` and compare its `Fingerprint:` line with the pinned one.
2. Same fingerprint: the key did not change and something interfered. Do not pair again. Check the network and any proxy.
3. Different fingerprint, and you know why, such as a reinstall or a new config folder: choose Forget pinned key and pair again.

### Agent key

The machine shows Key check failed, with the key the server shared, and the browser asks the server again. When the server still lists the same key, the agent's key did not change, and something between browser and agent interfered. Check the network and any proxy. The browser has no forget button for agents, since their keys come from the server.

When an agent's key changes on purpose, such as after a reinstall or a new config folder, the server refuses the agent first, and the agent log names the fix. Check the new `node key` fingerprint in the agent log, then run `tmuxde machine forget-key <id>` on the server. The agent's next connect pins the new key, and browsers take it from the server when they ask again.

Agents pin the hub key too. An agent whose server shows another hub key logs the mismatch and waits.

## Recovery

### Lost or stolen device

From another paired browser, revoke it under Settings, then Devices. Or on the server host run `tmuxde devices list`, then `tmuxde devices revoke <id>`. The server and every agent drop it within seconds. That browser also holds `AUTH_TOKEN`. Change it in the server settings and restart the server.

### Forget this device

Settings, then Connection, then Forget this device, asks the server to revoke this browser, deletes its device key and pins, and signs out. The server then sends every agent the shorter list. When the server could not revoke it, it keeps an entry that no key can use. The dialog says so and names the device ID for `tmuxde devices revoke`.

Sign out alone keeps the device key and pins.

### Damaged device key

When the browser cannot read its own device key, machines show Device key damaged. Reset this device key makes a new key. Then pair with the server again, with a code from `tmuxde pair` or from Add device on another browser.

### Lost node key

A machine makes a new node key on start when the file is missing, for example after a new config folder or a container recreated without its volume.

- On the server, its paired devices are usually gone with it. Browsers then show Key changed, or ask to pair with the server. Check the fingerprint on the server host, forget the pinned key and pair again. Agents trust no device until a browser pairs again.
- On an agent, the server refuses the new key, see [Agent key](#agent-key). An agent keeps no devices, so nothing else is lost.

A key file that exists but does not read stops the start, so a damaged key never replaces itself. Restore it from a backup, or remove it to make a new key. Then pair again for the server, or run `tmuxde machine forget-key <id>` for an agent.

Keep the server's config folder with your backups. It holds the node key, hub key, paired devices and the machine registry with the pinned agent keys. An agent's config folder holds its node key and credential.

### Lost or exposed hub key

A new hub key needs a new credential on every agent. `tmuxde machine hub-key rotate` makes one:

1. On the server, run `tmuxde machine hub-key rotate`. It prints the old and new fingerprints and lists the machines to reissue.
2. Restart the server. A running server keeps the old key until then.
3. For each listed machine, run `tmuxde machine rotate <id>`, install the new credential line on that agent and restart it.

A new hub key does not void agent tokens. Each old token works until its own `machine rotate`. Whoever holds the old hub key and can redirect an agent, TLS included, can still collect that agent's token and connect as that machine. While in the middle, it can also send that agent a device list of its choice. So run `tmuxde machine rotate` for every listed machine right after the restart, not later. `machine rotate` also forgets the pinned node key, and the agent's next connect pins it again.

A stolen agent token lets its holder take over that machine's link and its metadata. It never opens channel N and cannot pose as that machine to browsers, since the holder lacks the private half of the pinned node key.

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
| `tmuxde pair` | Server host | Prints a pairing code, its expiry and the server's node key fingerprint. Refuses a config folder without `hub-key`, such as an agent's |
| `tmuxde devices list` | Server host | Lists the devices paired with the server: ID, time added, name, who added it |
| `tmuxde devices rename <id> <name>` | Server host | Renames a paired device |
| `tmuxde devices revoke <id>` | Server host | Unpairs a device. The server and every agent close its sockets within seconds |
| `tmuxde machine add <name>` | Server | Creates a machine and prints its credential line once |
| `tmuxde machine list` | Server | Lists machines without credentials: ID, status, name, pinned node key fingerprint or `unpinned` |
| `tmuxde machine rotate <id>` | Server | Replaces a machine credential and prints the new line once. Also forgets the pinned node key |
| `tmuxde machine revoke <id>` | Server | Disconnects a machine and disables its credential |
| `tmuxde machine forget-key <id>` | Server | Forgets the pinned node key. A connected agent reconnects. The next agent that connects with this credential pins its key |
| `tmuxde machine hub-key rotate` | Server | Makes a new hub key. Restart the server, then reissue every agent credential |

A credential line is `tmuxde1.<agent token>.<hub public key>`. It works as the content of `TMUXDE_AGENT_TOKEN_FILE` or as `TMUXDE_AGENT_TOKEN`.
