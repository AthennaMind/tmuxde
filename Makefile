# Local tooling runs in started dev containers. CI uses direct commands.
SHELL := /bin/bash
GO_EXEC := docker compose exec -T -w /workspace server-dev
UI_EXEC := docker compose exec -T -w /workspace/ui ui
GO_TEST_ARGS ?= ./...
UI_TEST_ARGS ?=
VERSION ?= dev

.DEFAULT_GOAL := help
.PHONY: help setup deps vet lint go-lint ui-lint ui-format test go-test ui-test integration race typecheck check ui ui-build build dev-pair desktop-check desktop-mac

help: ## List targets
	@awk 'BEGIN { FS = ":.*## " } /^[a-z-]+:.*## / { printf "  %-15s %s\n", $$1, $$2 }' $(MAKEFILE_LIST)

setup: ## Create dev settings once, preserving existing settings
	@if [ ! -f .env ]; then \
		umask 077; \
		printf 'AUTH_TOKEN=%s\nDEV_UID=%s\nDEV_GID=%s\nLOCAL_DOMAIN=localhost\n' \
			"$$(openssl rand -hex 32)" "$$(id -u)" "$$(id -g)" > .env; \
	fi
	@echo 'Dev settings: .env.'
	@echo 'Start with docker compose up -d --build --wait.'

deps: ## Install UI dependencies in running ui container
	$(UI_EXEC) pnpm install --frozen-lockfile --ignore-scripts
	$(UI_EXEC) pnpm --offline --config.trustLockfile=true rebuild --pending

vet: ## Go vet in server-dev
	$(GO_EXEC) go vet ./...

go-lint: ## Go lint including integration tests in server-dev
	$(GO_EXEC) golangci-lint run --build-tags=integration --timeout=5m ./...

ui-lint: ## UI lint, format check and knip in ui
	$(UI_EXEC) pnpm lint
	$(UI_EXEC) pnpm format:check
	$(UI_EXEC) pnpm knip

ui-format: ## Format UI sources with oxfmt in ui
	$(UI_EXEC) pnpm format

lint: go-lint ui-lint ## Go and UI lint

go-test: ## Go unit tests in server-dev; override GO_TEST_ARGS to select tests
	$(GO_EXEC) go test $(GO_TEST_ARGS)

ui-test: ## UI tests in ui; override UI_TEST_ARGS to select tests
	$(UI_EXEC) pnpm test $(UI_TEST_ARGS)

test: go-test ui-test ## Go unit and UI tests

integration: ## Integration tests with container tmux, Git and shell tools
	$(GO_EXEC) go test -tags=integration -run '^TestIntegration' -count=1 -timeout=10m $(GO_TEST_ARGS)

race: ## Go unit tests with race detector in server-dev
	$(GO_EXEC) env CGO_ENABLED=1 go test -race $(GO_TEST_ARGS)

typecheck: ## UI TypeScript checks in ui
	$(UI_EXEC) pnpm typecheck

ui-build: ## Build UI and copy assets to web/dist inside ui
	$(UI_EXEC) pnpm build
	$(UI_EXEC) sh -ec 'mkdir -p ../web/dist; find ../web/dist -mindepth 1 ! -name .gitkeep -delete; cp -a dist/. ../web/dist/'

ui: typecheck ui-build ## UI typecheck and embedded production assets

check: vet lint test typecheck ## Vet, lint, unit tests and typecheck without builds

build: ui ## Build Linux tmuxde with embedded UI in server-dev
	$(GO_EXEC) mkdir -p dist
	$(GO_EXEC) env CGO_ENABLED=0 go build -trimpath -ldflags '-s -w -buildid= -X main.version=$(VERSION)' -o dist/tmuxde ./cmd/tmuxde

# Each service pairs with its own TMUXDE_CONFIG_DIR from docker-compose.yml.
dev-pair: ## Pairing codes for the dev server and both dev agents
	@for service in server-dev agent-alpha agent-beta; do \
		echo "$$service:"; \
		docker compose exec -T -w /workspace $$service go run ./cmd/tmuxde pair || exit 1; \
	done

# Desktop app. desktop-check runs in server-dev and builds macOS code without
# cgo. desktop-mac is the one target that runs on the host: a Mac with Go and
# Xcode command line tools. DESKTOP_SIGN names a codesign identity; the
# default - signs ad hoc for this Mac only. The project identity is
# "TmuxDE Code Signing"; see docs/DESKTOP.md. Only Developer ID signatures
# get a secure timestamp.
DESKTOP_EXEC := docker compose exec -T -w /workspace/desktop server-dev
DESKTOP_DARWIN := env GOOS=darwin GOARCH=arm64 CGO_ENABLED=0
DESKTOP_APP := dist/desktop/TmuxDE.app
DESKTOP_SIGN ?= -
DESKTOP_TAGS ?= production
DESKTOP_VERSION := $(or $(shell printf '%s' '$(VERSION)' | sed -nE 's/^v?([0-9]+\.[0-9]+\.[0-9]+).*/\1/p'),0.0.0)

desktop-check: ## Desktop app vet, lint and unit tests in server-dev
	$(DESKTOP_EXEC) $(DESKTOP_DARWIN) go vet -tags purego,production ./...
	$(DESKTOP_EXEC) $(DESKTOP_DARWIN) golangci-lint run --build-tags=purego,production --timeout=5m ./...
	$(DESKTOP_EXEC) go test ./internal/...

desktop-mac: ## Desktop app bundle on a Mac host, see docs/DESKTOP.md
	@test "$$(uname -s)" = Darwin || { echo 'desktop-mac runs on macOS. Use desktop-check elsewhere.'; exit 1; }
	rm -rf dist/desktop
	mkdir -p $(DESKTOP_APP)/Contents/MacOS $(DESKTOP_APP)/Contents/Resources dist/desktop/icon.iconset
	cd desktop && CGO_ENABLED=1 MACOSX_DEPLOYMENT_TARGET=13.0 go build -tags '$(DESKTOP_TAGS)' -trimpath \
		-ldflags '-s -w -X main.version=$(VERSION) -extldflags=-mmacosx-version-min=13.0' -o ../$(DESKTOP_APP)/Contents/MacOS/tmuxde-desktop .
	sed 's/__VERSION__/$(DESKTOP_VERSION)/g' desktop/build/darwin/Info.plist > $(DESKTOP_APP)/Contents/Info.plist
	for size in 16 32 128 256 512; do \
		sips -z $$size $$size ui/public/icon-512.png --out dist/desktop/icon.iconset/icon_$${size}x$${size}.png >/dev/null; \
		sips -z $$((size * 2)) $$((size * 2)) ui/public/icon-512.png --out dist/desktop/icon.iconset/icon_$${size}x$${size}@2x.png >/dev/null; \
	done
	iconutil -c icns dist/desktop/icon.iconset -o $(DESKTOP_APP)/Contents/Resources/icon.icns
	codesign --force --options runtime $(if $(findstring Developer ID,$(DESKTOP_SIGN)),--timestamp) \
		--entitlements desktop/build/darwin/entitlements.plist --sign '$(DESKTOP_SIGN)' $(DESKTOP_APP)
	codesign --verify --strict --verbose=2 $(DESKTOP_APP)
	@echo 'Built $(DESKTOP_APP). Open it with: open $(DESKTOP_APP)'
