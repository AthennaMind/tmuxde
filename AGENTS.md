# tmuxde

## Project

Self-hosted browser IDE backed by tmux, forked from [mtmux/mtmux](https://github.com/mtmux/mtmux). Repository: [AthennaMind/tmuxde](https://github.com/AthennaMind/tmuxde).

Selected machine, session and pane define workspace context: folder, files, repository and changes. Preserve that context across tabs and reconnects.

`tmuxde` is one Go binary with `serve`, `agent`, `machine`, `pair`, `devices` and `version` commands. Server serves UI and manages local tmux by default. Agents connect remote machines with their own tmux, files and Git. `TMUXDE_LOCAL_NODE=false` disables server's local node.

`desktop` is a separate Go module, binary `tmuxde-desktop`. It shows a server's UI in a native webview through Wails v3, macOS first. UI stays on the server. Links, downloads and saves cross a small message bridge that answers only the chosen server's main frame and the bundled start page. See [docs/DESKTOP.md](docs/DESKTOP.md).

Wire version 2 seals every frame, see [docs/SECURITY-MODEL.md](docs/SECURITY-MODEL.md). Browser login proves `AUTH_TOKEN` through the sealed hub handshake on channel H; the token never crosses the wire. Every node, the local one included, serves only a paired device on channel N, end to end between device key and node key; the hub copies N frames unread. Browsers pair once, with the server's own endpoint `local`; it runs even with `TMUXDE_LOCAL_NODE=false`. Agents never pair: the hub sends them the server's device list on C, and they keep it in memory. The hub pins each agent node key in `machines.json`, and paired browsers read those keys from `local` with `node-key:list`. A compromised server compromises every machine; that is accepted. Agents use `tmuxde1.` credential lines that pin the hub key, on sealed channel C. Hosted broker with its pairing, accounts, billing and Node relay are gone. Remote machine support is active.

Closing browser or signing out leaves tmux running. Stopping or recreating dev containers ends their tmux processes. Agent workspaces inside containers are disposable.

## Code map

| Path | Responsibility |
| --- | --- |
| `cmd/tmuxde` | Server, agent, machine credential, `pair` and `devices` commands |
| `internal/hub` | Hub handshake, WebSockets, hub requests on H, sealed `/file` and dictation |
| `internal/machine` | Agent connections, registry, remote nodes and inventory |
| `internal/node` | Local tmux, PTY, files, repositories and watchers |
| `internal/node/sealed` | Sealed endpoint in front of every node: N handshakes, pairing and device management on the server, read only devices on agents, `node-key:list`, sealed files |
| `internal/seal` | Wire crypto: X25519 plus ML-KEM-768, handshakes, records, file chunks |
| `internal/trust` | Node key, hub key, `devices.json`, `pairing.json`, the in-memory agent device set and credential lines |
| `internal/config` | Server and agent environment validation |
| `internal/protocol` | Go wire types, registries and contract tests |
| `ui/src/protocol` | Zod schemas, fixtures and `PROTOCOL.md` |
| `ui/src/protocol/fixtures/seal` | Cross language seal vectors. Go writes them, both sides check them |
| `ui/src/features/e2ee` | Browser crypto, keystore and pins, server pairing, agent node key sync, devices and trust screens |
| `ui` | React, Vite, React Router, xterm.js and Zustand |
| `ui/src/shared/ui/kit` | UI kit on Base UI: primitives, overlay recipe, `toast()`, README |
| `ui/src/theme` | Design tokens (`tokens.css`), theme provider and theme setting |
| `ui/src/features/theming` | Theme engine: token registry, compile, palette and color tools, built in themes, store, device choices, Theming tab, terminal color importers |
| `ui/src/features/themeBuilder` | Theme builder: main tab and phone view, store with drafts, pairs and history, preview scene and inspector, panels |
| `ui/src/features/fonts` | Font picker, fonts uploaded on this device and the Fonts section. Bundled font catalog in `ui/src/shared/fontCatalog.ts` |
| `web` | Embeds production UI from `web/dist` |
| `cmd/tmuxde-stt`, `internal/stt` | Optional speech binary and engine |
| `cmd/tmuxde-stt/internal/bundle` | Command-owned model embedding and extraction |
| `desktop` | Desktop app module: Wails window, menu, bridge, updates and start page |
| `desktop/internal/shell` | Desktop logic without a window: server address, settings, bridge messages, downloads |
| `desktop/build/darwin` | macOS `Info.plist`, entitlements and public signing certificate |
| `ui/src/shared/desktop.ts` | UI side of desktop bridge and app detection |

UI layout: `ui/src/main.tsx` bootstraps React. `ui/src` holds `app` (router, routes, layouts and providers), `features` (one flat folder per feature with its components, stores, hooks, helpers and tests), `shared` (cross-cutting helpers, with the UI kit in `shared/ui/kit`), `theme` (tokens and theme provider) and `protocol`. Features import each other directly and never import `app`. `shared` and `protocol` never import features or `app`. `theme` imports only `theme`. `protocol` imports only zod. Only `shared/ui/kit` imports `@base-ui/react`; features build UI from kit primitives and pass layout classes only, see `ui/src/shared/ui/kit/README.md`. oxlint enforces these layers. Component files use PascalCase, hooks `useX`, other modules and tests camelCase; oxlint allows only camelCase and PascalCase file names in `ui/src`. In `ui/src` only `ui/src/features/files/fileUrl.ts` calls `fetch`, for sealed `/file` reads and the service worker probe. `ui/public/sw.js` fetches sealed ranges for media.

UI routes live in `ui/src/app/router.tsx`; remote sessions use `/m/:machineId/s/:sessionId`. Machine state and WebSocket handling live in `ui/src/features/connection`: `machineStore.ts`, `wsClient.ts` and `useWebsocket.ts`. Machine switching lives in `ui/src/features/workspace/MachineWorkspace.tsx`.

Sign out lives in `ui/src/features/connection/signOut.ts`. It clears the browser token and connections, not tmux sessions. Device key and pins stay; Forget this device in settings removes them.

Speech uses Parakeet and Silero through sherpa-onnx. Default Go checks use stub engine. Dev STT uses `sherpa`; releases also use `stt_bundle`. Shared `internal/stt` must not contain embedded model payloads.

## Local development

Follow [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md). Host needs Git, Docker Compose, Make and OpenSSL. Run local Go, Node, pnpm, lint, tests and builds inside dev containers. Do not install host development toolchains or host `node_modules`. One exception: `make desktop-mac` builds the desktop app on a Mac host with Go and Xcode command line tools, because macOS bundles need native tools.

Root `docker-compose.yml` is development only, under project `tmuxde-dev`:

| Service | Role |
| --- | --- |
| `ui` | Vite with HMR |
| `server-dev` | Go server with Air and local dev tmux |
| `stt` | Speech service with Air, shared Unix socket and no network |
| `agent-alpha`, `agent-beta` | Remote agents with Air and separate tmux servers |

Open `http://localhost:24200`. Agents connect to `http://server-dev:24200` with `TMUXDE_DEV_ALLOW_HTTP=true`. Local setup needs no certificates or reverse proxy. Agent configuration requires HTTPS unless that dev option is explicitly enabled.

Keep Compose flat: no includes, profiles, extra tooling services, per-file source binds or volume subpaths. Each service mounts `.:/workspace` read/write. Never mount host tmux or production sockets.

UI dependencies use anonymous `node_modules` volume. Go cache, dev home and speech socket use named volumes. Hub registry, node and hub keys, paired devices and agent credentials live under ignored `.local/dev`. `make dev-pair` prints one pairing code for `server-dev`; both dev agents trust devices paired there. Root `.env` holds token, host UID/GID and optional proxy hostname.

`dev.Dockerfile` owns development toolchains, including golangci-lint. `Dockerfile` owns production builds. Do not recreate `.docker` or setup scripts.

## Commands

Start stack before Make tooling targets; they use `docker compose exec`.

```sh
make setup
docker compose up -d --build --wait
make check
make integration
make race
```

| Command | Runs |
| --- | --- |
| `make check` | Vet, lint, Go unit tests, UI tests and typecheck |
| `make vet`, `make go-lint` | Go checks in `server-dev` |
| `make lint` | Go and UI lint |
| `make ui-lint` | oxlint, oxfmt check and knip in `ui` |
| `make ui-format` | UI formatting with oxfmt |
| `make test` | Go and UI unit tests |
| `make go-test`, `make ui-test` | Selected test suite |
| `make typecheck` | UI TypeScript check |
| `make integration` | External-process Go tests |
| `make race` | Go unit tests with race detector |
| `make deps` | Frozen UI install and approved offline rebuilds |
| `make ui-build` | UI build copied into `web/dist` |
| `make ui` | UI typecheck and asset build |
| `make build` | Linux `dist/tmuxde` with embedded UI |
| `make desktop-check` | Desktop vet, lint and unit tests for macOS without cgo |
| `make desktop-mac` | Desktop app bundle on a Mac host, ad hoc signed by default |
| `make dev-pair` | Pairing code for `server-dev`, trusted by both dev agents |

`make check` does not build UI, run integration tests or check `desktop`. Use `GO_TEST_ARGS` or `UI_TEST_ARGS` to select tests:

```sh
make go-test GO_TEST_ARGS='./internal/stt/...'
make ui-test UI_TEST_ARGS='src/protocol/fixtures.test.ts'
```

Dependency changes run inside containers. Keep pnpm's five-day release delay, disabled install scripts and approved offline rebuilds. Keep Go dependencies vendored and normal builds offline. `desktop` vendors its own dependencies. Rebuild dev images after toolchain changes; renew UI dependency volume after package changes.

## Change rules

- Protocol edits need Zod schemas, Go types and registries, valid/invalid fixtures, handlers and `ui/src/protocol/PROTOCOL.md` updates. Check both Go and UI contracts.
- Update Go routing in `internal/node/local` and browser handling in `ui/src/features/connection/useWebsocket.ts`; update machine forwarding when affected.
- File access goes through guards in `internal/node/files`. Tmux operations go through `internal/node/tmux`.
- Keep remote file, repository and terminal operations scoped to their machine. Do not replay mutations after connection loss.
- Preserve authentication, origin checks and credential redaction. Browser tokens and agent tokens are separate.
- Wire: no plaintext or text frames, no fallback, no downgrade. Hub owned types travel on H and are listed on both sides; everything else travels on N. The hub never decodes channel N.
- Device trust: devices pair with the server's `local` endpoint only. Agents keep no device list on disk and answer device messages with `INVALID_MESSAGE`. A browser learns agent node keys only from `node-key:listed` on `local`, never from H or the machine list.
- Crypto lives in `internal/seal` and `ui/src/features/e2ee` only. A handshake, label, record or file chunk change updates `PROTOCOL.md`, both sides and the vectors together. Regenerate vectors with `TMUXDE_SEAL_VECTORS=write go test ./internal/seal -run TestVectors`, then run both suites.
- Hub data travels as `hub:request` operations on H, not new HTTP routes. No URL carries a path, file name or token. `/file` carries only a short-lived ticket bound to one machine and one file ID. Trust files go through `internal/trust`; a damaged key file is never replaced.
- Validate Go settings in `internal/config` or `internal/stt/config.go`; use Zod for TypeScript environment settings.
- Use semantic color classes and existing `@/` imports. UI tooling stays in `ui/package.json`. UI uses oxlint for lint, oxfmt for formatting and knip for unused code. Go formatting uses gofmt.
- Browser assets stay local. No telemetry, hosted accounts, cloud dictation or automatic public runtime requests. Desktop update checks reach GitHub only on request or after the user turns on automatic checks.

## Verification

Default Go suite contains unit tests. Tests needing tmux, Git or shell processes use `//go:build integration` and `TestIntegration` names. Use private test sockets and temporary repositories. Lint includes integration source.

Run checks relevant to changes. Do not automatically rebuild images or rerun full suites after every edit. Documentation changes need link and whitespace checks, not application builds. Report checks not run.

Browser checks target local dev at `http://localhost:24200`, or configured dev HTTPS from local notes. Never type test commands into active user tmux sessions. Production checks are read only: health, login and session list.

## CI and releases

`.github/workflows/checks.yml` runs on PRs against main, main pushes and reusable calls. A plan job fingerprints the Git blob ids of the files each job reads, plus `checks.yml` and the record-pass action. A job runs only when no same-repository run recorded a pass for its fingerprint, and each passing job uploads a `ci-pass-<job>-<fingerprint>` artifact through `.github/actions/record-pass`. A PR merge ref, its squash commit and the release tag usually share fingerprints, so main pushes and releases skip work the PR already did. Markers expire after 90 days. Desktop jobs vet, lint and test on Ubuntu through the Wails purego backend, then build a universal app on a macOS runner. That job signs it with a throwaway certificate through the release signing steps, checks the update archive against codesign and uploads it as an artifact. Go fingerprints include UI protocol fixtures and `.goreleaser.yaml`; desktop fingerprints include the UI icon and seal vectors. UI checks lint, format, knip, typecheck and test without building.

Require `All checks passed` for PR protection. It always runs, accepts skipped jobs and fails on failed or cancelled jobs.

Gitleaks scans checked-out history on every check run with redacted output, since findings depend on commits rather than files. Its CLI download is pinned, cached and checksum verified. Integration jobs test latest two stable tmux releases, currently 3.7c and 3.8. The list lives in the plan job's `TMUX_MATRIX`, which feeds the matrix.

`.github/workflows/release.yml` calls checks with `skip-binary-builds: true` on `v*` tags. Jobs whose fingerprints passed on main skip; others still run tests and configuration validation. The Go job records no pass there, since it skips cross-builds, and the checks macOS job does not run, since the release desktop job builds the app. Cross-builds stay in PR and main checks; release builds run in the binaries job. GoReleaser then creates a draft release with grouped changelog, archives and a cosign signed `checksums.txt`. Images build after binaries and are signed by digest. A desktop job on a macOS runner builds a universal app, signs it with the self-signed project certificate, packs a disk image and an update archive, signs `TmuxDE_macos_checksums.txt` with cosign and attaches them to the draft. A final publish job renders `.github/release-notes.md` with the changelog, image digests and verify commands, then publishes the release. Cosign signing is keyless through GitHub OIDC. The only signing secrets are `MACOS_SIGN_P12` and `MACOS_SIGN_PASSWORD`, the desktop code signing certificate. Its public half, `desktop/build/darwin/codesign.crt`, is what installed apps require on updates, so replacing it needs a release that trusts both. Developer ID signing and notarization wait for an Apple Developer account.

CI uses direct native commands and official setup, golangci-lint, GoReleaser and Docker actions. Keep commands visible in YAML; no repository scripts or Make wrappers. The one local composite action, `.github/actions/record-pass`, only writes and uploads a pass marker. Actions read Go version from `go.mod`.

Preserve caches for Go, pnpm, tmux, Gitleaks and verified speech downloads. Main warms speech assets. Image builds use per-image GHCR `buildcache` tags across releases.

GoReleaser publishes stripped `tmuxde` archives for Linux, macOS, FreeBSD, OpenBSD and NetBSD on amd64/arm64, plus DragonFly BSD on amd64. Go checks compile every `tmuxde` release target through GoReleaser. Native macOS and BSD runtime checks are not yet in CI. `tmuxde-stt` archives remain Linux amd64/arm64 only. Build UI into `web/dist` before compiling server. Speech libraries and model hashes come from `cmd/tmuxde-stt/assets.json`; released speech binary includes its models. macOS agent launchd setup lives in `docs/MACOS.md`.

Production Dockerfile builds from source without external build artifacts. Default `tmuxde` target includes UI, tmux, Git and Bash on Alpine. `tmuxde-stt` target contains static bundled speech binary on distroless. Both images support amd64/arm64. Server and agent use same image.

## Local state and writing

Read ignored `AGENTS.local.md` when present. Host-specific URLs, addresses, service paths and certificate details belong there. Local native production is separate from dev Compose. Preserve its sessions, uploads and certificate keys; keep machine values and secrets out of tracked files and Docker build context.

Use short sentences, no emojis or long dashes. Preserve user's documentation style. README prose uses TmuxDE; executable names, paths and module remain `tmuxde`. Use conventional commits.

## Plans and reviews

Plans and backlogs belong in `.agents/plans/`; reviews belong in `.agents/reviews/`. These directories are ignored and must not be committed. Use kebab-case filenames.

Create `.agents/plans/backlogs/{name}-backlog.md` for work spanning phases, sessions or more than 5-10 files. Include phase status table, resume instructions, task checklists and dated session notes. Use `[ ]`, `[~]`, `[x]` and `[!]` for pending, active, done and blocked work.

Check existing backlogs before resuming work. Update them after meaningful changes. Give each multi-phase plan a companion backlog. Plans describe intended work; backlogs track progress. Use absolute dates in notes.

Save requested reviews with verified findings, file/function/line details and concrete fixes. Reply with same review content. Do not invent findings.
