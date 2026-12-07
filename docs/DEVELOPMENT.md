## TmuxDE Development Guide

Local development uses Docker, Make and OpenSSL, with hot reload and two remote agents.

## Start

- clone the repo

```bash
git clone git@github.com:AthennaMind/tmuxde.git
cd tmuxde
```

- create settings and start the stack

```bash
make setup
docker compose up -d --build --wait
```

Open `http://localhost:24200` and sign in with `AUTH_TOKEN` from `.env`; no certificates needed.

- watch logs

```bash
docker compose logs -f
```

## Pairing

Every browser pairs once with each dev machine: the server's own machine, Dev Alpha and Dev Beta. Print a code for each:

```bash
make dev-pair
```

Choose Pair this machine in the browser and enter the code of that machine. Each code works once, for 10 minutes. The fingerprint in the dialog must match the one beside the code.

Dev keys live in ignored `.local/dev`:

- `.local/dev/server`: node key, hub key, paired devices, pairing codes and machine registry of `server-dev`.
- `.local/dev/agents/alpha` and `.local/dev/agents/beta`: node key, paired devices, pairing codes and the credential line of each agent.
- The browser keeps its device key and machine pins in IndexedDB of `localhost:24200`.

Reset:

- One device: `docker compose exec -T server-dev go run ./cmd/tmuxde devices list`, then `devices revoke <id>`. Same in `agent-alpha` or `agent-beta`.
- One machine's keys: stop its service, delete `node-key`, `devices.json` and `pairing.json` in its folder, start it again. Browsers then show Key changed. Choose Forget pinned key and pair again.
- Agent credentials: delete `agent-token` in the agent folder and run `docker compose restart agent-alpha agent-beta`. Start up writes a new credential and keeps the machine ID. After a new server `hub-key`, restart `server-dev` first, then do this for both agents.
- The browser: Settings, then Connection, then Forget this device. Or clear the site data of `localhost:24200`.

## Linting and testing

Commands run inside the started containers.

```bash
make check        # vet, lint, unit tests and typecheck
make lint         # Go and UI lint
make go-lint      # Go lint
make ui-lint      # UI oxlint, format check and knip
make ui-format    # format UI with oxfmt
make test         # Go and UI unit tests
make typecheck    # UI typecheck
make integration  # tmux integration tests
make race         # Go race detector
```

- run specific tests

```bash
make go-test GO_TEST_ARGS='./internal/stt/...'
make ui-test UI_TEST_ARGS='src/protocol/fixtures.test.ts'
```

## Dependencies and builds

```bash
make deps         # install UI dependencies
make ui-build     # build UI assets
make build        # build binary with embedded UI
make help         # list commands
```

Rebuild images after toolchain changes; renew UI dependencies after package changes.

```bash
docker compose up -d --build --wait
docker compose up -d --build --renew-anon-volumes --wait ui
```

## UI layout

- `ui/src/main.tsx`: React bootstrap
- `ui/src/app`: router, routes, layouts and providers
- `ui/src/features`: one flat folder per feature, tests co-located
- `ui/src/shared`: cross-cutting helpers
- `ui/src/shared/ui/kit`: UI kit on Base UI, see its README
- `ui/src/theme`: design tokens and theme provider
- `ui/src/protocol`: Zod wire schemas shared with Go

Features import each other directly and never import `app`. `shared` and `protocol` never import features or `app`. `theme` imports only `theme`. `protocol` imports only zod. Only `shared/ui/kit` imports `@base-ui/react`. `make ui-lint` enforces these rules.
