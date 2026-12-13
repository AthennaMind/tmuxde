<p align="center">
  <img src="ui/public/icon-512.png" width="112" alt="TmuxDE icon">
</p>

<h1 align="center">TmuxDE</h1>

<p align="center"><strong>A Development Environment with tmux as its backend.</strong></p>

TmuxDE (Tmux Development Environment) is a self-hosted DE built on top of tmux. tmux is the backend. It owns your sessions, windows, panes and every process running in them. TmuxDE is the IDE around it, in your browser, on a desktop or a phone.

## Table of Contents

- [Features](#features)
- [Why](#why)
- [Who it is for](#who-it-is-for)
- [Is this yet another slop?](#is-this-yet-another-slop)
- [Architecture](#architecture)
- [Security](#security)
- [Showcase](docs/SHOWCASE.md)
- [Install guide](docs/INSTALL.md)
- [Updates](docs/UPDATES.md)
- [Themes](docs/THEMES.md)
- [macOS agent setup](docs/MACOS.md)
- [Desktop app for macOS](docs/DESKTOP.md)
- [Development guide](docs/DEVELOPMENT.md)
- [Security model](docs/SECURITY-MODEL.md)
- [Credits](#credits)

## Features

- Your full tmux workflow, themes and configuration in the browser and mobile.
- Connect remote machines through TmuxDE agents, each with its own tmux, files and Git.
- You can hide all UI and features and just use your tmux in the browser
- Files and git integration at the current focused pane / window / split.
- Edit text files in tabs. Save with Ctrl/Cmd+S or optional autosave. Compare disk changes before replacing them.
- Create files and folders. Drag them onto folders to move them, or use Move to folder. Open drafts follow moved paths.
- One command palette with Ctrl/Cmd+K: open views, sessions, windows, panes, tmux actions, appearance, snippets and recent commands.
- Find files with Ctrl/Cmd+P and search retained terminal history across all machines with Ctrl/Cmd+Shift+F, in the same palette.
- Search repository text from Code in command palette. Filter files, match case and open results at matching lines.
- Optional speech to text at your tmux cursor.
- Update native server, agents and optional speech from Settings when you choose.
- No phone home, ever.
    - No telemetry, analytics or crash reporting.
    - No automatic update checks. GitHub is contacted only when you check for updates or install one.
    - No accounts or cloud services required.
    - No CDN assets. Fonts, syntax highlighting and the editor ship in the bundle.

## Why

> **DISCLAIMER: Personal opinion**

For good or, probably, for worse, coding agents changed the job. Most of the day is reading what a dozen processes produced across many repos and deciding what each does next. The traditional IDE was built for a different job and a different thought process. We also don't think that any of the "modern" and bloated new variants is a practical and usable answer to that problem.

tmux already runs the agents. It keeps them alive when the lid closes, it does not care whose agent sits in a pane, and it has been doing this on remote boxes long before any of this. The machine doing the work is not the one in your hands anymore anyway. What tmux never had is a way to see what all those panes did to the code. TmuxDE is that. Switch pane or `cd` and files, repo, branch and diff move with you. There is no workspace to set up and no state to lose.

## Who it is for

TmuxDE is for people who were in tmux long before agents showed up and see no reason to leave now. Nerds, hackers, engineers who want the process, the shell and the diff in plain sight and distrust anything that hides them. It is a tool, not a product. The people who built it were going to use it every day either way, and that is the only roadmap it has.

## Is this yet another slop?

Most of the code here is written by agents. What is not, these days...? That does not make it slop by default, and it does not make us any less engineers. Design, architecture, the security model and the process behind every change are ours.

This is also the most fun and the most stressful building software has been in years. A few people with a few agents in tmux panes ship what used to take a corporation, and they do it from a phone on a train if they want to. That is the workflow TmuxDE is built for. It is also the workflow it was built with.

## Architecture

```mermaid
flowchart LR
    browser["Browser or desktop app<br/>on your laptop or phone"]

    subgraph main["Server machine"]
        server["TmuxDE server<br/>serves the UI, signs you in"]
        local["tmux, files and Git"]
        stt["Speech service<br/>optional"]
    end

    subgraph remote["Each remote machine"]
        agent["TmuxDE agent"]
        rtmux["tmux, files and Git"]
    end

    browser <-->|HTTPS and WebSocket| server
    server --- local
    server -.->|dictation| stt
    server <-->|agent dials out| agent
    agent --- rtmux
```

TmuxDE has five components. The `tmuxde` binary covers the first three.

- The server, `tmuxde serve`, serves the UI, signs you in and runs that machine's own tmux, files and Git. `TMUXDE_LOCAL_NODE=false` runs it without local tmux.
- The agent, `tmuxde agent`, runs on every other machine with that machine's own tmux, files and Git. It dials out to the server, so the remote machine needs no open port. `tmuxde machine add` on the server prints its credential.
- The web UI ships inside the binary and runs in any browser, on a desktop or a phone. One tab reaches every machine. Terminals, files and Git travel sealed between your browser and each machine. The server only relays them for remote machines.
- The [desktop app](docs/DESKTOP.md) opens the same UI in the system webview on macOS. Cmd+W, Cmd+T and Cmd+N reach TmuxDE instead of a browser.
- The optional speech service, `tmuxde-stt`, turns dictation into text at your cursor. Its models run on your own hardware. The server reaches it over a Unix socket.

Native `tmuxde` archives target Linux, macOS, FreeBSD, OpenBSD and NetBSD on amd64 and arm64, plus DragonFly BSD on amd64. [Install guide](docs/INSTALL.md) covers platform setup. Bundled `tmuxde-stt` speech service and container images target Linux only.

## Security

TmuxDE seals every message between your browser and a machine itself, inside the WebSocket and independent of TLS. Proxies, TLS terminators and logs carry ciphertext only.

- Key exchange mixes X25519 and ML-KEM-768, so recorded traffic stays safe from a later quantum computer. Messages use AES-256-GCM.
- Each browser has its own device key and each machine its own node key. A browser pairs once, with the server, through a one time code from `tmuxde pair`, then checks the server's fingerprint. Every agent then trusts that browser, and the browser learns each agent's node key from the server. Revoke a lost browser once on the server, or add a new one with one code.
- Terminals, files and Git travel end to end between the paired browser and the machine. For remote machines the server copies those frames and cannot read them. File downloads are sealed too: the server sees a random file ID and ciphertext, never the path, name or content.
- The browser proves `AUTH_TOKEN` inside a handshake and never sends it. A stolen token opens the server, not a machine. The token needs at least 32 random characters, since whoever answers that handshake in the server's place can test guesses offline. Use `openssl rand -hex 32`.
- Agents check the server's key before they send their own token, and only inside a sealed link. The server pins each agent's node key, so a stolen agent token cannot pose as that machine to browsers.

The server still sees your settings, the machine list with hostnames and versions, which machine a browser opens, and the timing and sizes of messages and files.

Know the limits:

- The server serves the UI. Whoever controls the server, or the proxy in front of it, can serve changed JavaScript that reads what the page sees. The desktop app loads the same UI.
- Agents trust the devices paired with the server, and browsers trust the agent keys the server lists. A compromised server compromises every machine.
- The server's own machine runs inside the server process. That process sees its plaintext, even though proxies and logs do not.
- Dictation goes to the speech service through the server, which decrypts the audio by design.
- Metadata is not hidden.
- No limit keys on client addresses. One client can fill the sign in slots for a while. Put a rate limiting reverse proxy in front of a server on the internet.

## Credits

TmuxDE is a fork of [mtmux](https://github.com/mtmux/mtmux) by Gagandeep Singh. We kept the web client and the message protocol. The Node relay became a Go server, and the CLI, the hosted broker with its pairing, and accounts are gone.
