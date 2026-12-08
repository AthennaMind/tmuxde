package main

import (
	"context"
	"encoding/base64"
	"fmt"
	"io"
	"log/slog"
	"os"
	"path/filepath"
	"runtime"

	"tmuxde/internal/config"
	"tmuxde/internal/hub/ws"
	"tmuxde/internal/machine"
	"tmuxde/internal/node/local"
	"tmuxde/internal/node/sealed"
	"tmuxde/internal/seal"
	"tmuxde/internal/trust"
	"tmuxde/internal/update"
	"tmuxde/internal/update/ready"
)

const agentUsage = `Usage: tmuxde agent

Environment:
  TMUXDE_SERVER_URL       central server https origin. Required.
  TMUXDE_AGENT_TOKEN_FILE credential file inside TMUXDE_CONFIG_DIR, mode
                          0600. It holds the line from tmuxde machine add.
  TMUXDE_AGENT_TOKEN      credential line instead of a file.
  TMUXDE_CA_FILE          optional PEM certificate for the server CA.
  TMUXDE_CONFIG_DIR       state directory, holds the node key. Default
                          ~/.config/tmuxde. Devices pair with the server.
                          The agent trusts the devices the server sends.
  ALLOWED_PATHS          comma separated absolute paths. Required.
  TMUX_SOCKET            optional tmux socket path.
  TMUX_DEFAULT_SHELL     optional shell for new sessions.
  TMUXDE_TMUX_LAUNCHER   auto, systemd-run or none. Default auto.
  TMUXDE_REPO_SCAN_EXCLUDE
                         comma separated folder names nested repository
                         discovery and file search also skip. !name scans
                         a default again.
  TMUXDE_REPO_SCAN_DEPTH folder levels discovery reads, 1 to 32. Default 6.
`

func runAgent(args []string, stderr io.Writer) int {
	if code, ok := parseFlags("agent", agentUsage, args, stderr); !ok {
		return code
	}
	logger := slog.New(slog.NewJSONHandler(stderr, nil))
	cfg, err := config.LoadAgent(os.LookupEnv)
	if err != nil {
		logConfigError(logger, err)
		return 1
	}
	// No token reaches tmux, git or pane processes through the environment.
	for _, name := range []string{"AUTH_TOKEN", "TMUXDE_AGENT_TOKEN", "TMUXDE_AGENT_TOKEN_FILE"} {
		if err := os.Unsetenv(name); err != nil {
			logger.Error("clear credential environment", "variable", name)
			return 1
		}
	}
	ctx, stop := ready.Context(context.Background())
	defer stop()
	go func() {
		<-ctx.Done()
		stop()
	}()

	// Browsers reach this node only through channel N, with a device
	// paired with the server. The hub sends the server's devices over the
	// control link and copies N frames it cannot read. The node key stays
	// in the agent's config dir.
	store, err := trust.New(cfg.Node.ConfigDir, trust.WithLogger(logger))
	if err != nil {
		logger.Error("trust store unavailable", "error", err)
		return 1
	}
	devices := &trust.DeviceSet{}
	hostname, _ := os.Hostname()
	n := local.New(cfg.Node, logger)
	endpoint := sealed.New(n, store, sealed.WithName(hostname), sealed.WithLogger(logger), sealed.WithReadOnlyDevices(devices))
	key, err := endpoint.PublicKey()
	if err != nil {
		logger.Error("node key unavailable", "error", err)
		return 1
	}
	logger.Info("node key", "fingerprint", key.DisplayFingerprint())
	logger.Info("pinned hub key", "fingerprint", cfg.HubKey.DisplayFingerprint())
	if err := n.Start(ctx); err != nil {
		logger.Error("node start failed", "error", err)
		return 1
	}
	defer n.Stop()
	updater := update.NewHost("agent", hostname, "agent", version)
	updateInfo := updater.Info(ctx)
	agent := &machine.Agent{
		OnReady: func() {
			if err := ready.Mark(version); err != nil {
				logger.Warn("update startup receipt failed", "error", err)
			}
		},
		Updater: updater,
		URL:     cfg.URL,
		Token:   cfg.Token,
		HubKey:  cfg.HubKey,
		CAFile:  cfg.CAFile,
		Node:    endpoint,
		NodeKey: key,
		Devices: devices,
		Logger:  logger,
		Info: machine.Info{
			Update:      &updateInfo,
			Hostname:    hostname,
			Platform:    runtime.GOOS,
			DefaultPath: ws.DefaultPath(cfg.Node.AllowedPaths, cfg.Node.Home),
			Version:     version,
			Features:    append(ws.Features(false), update.Feature),
		},
	}
	if err := agent.Run(ctx); err != nil {
		logger.Error("agent failed", "error", err)
		return 1
	}
	return 0
}

const machineUsage = `Usage: tmuxde machine <operation> [value]

Operations:
  add <name>        create a machine and print its credential once.
  list              list registered machines without credentials: ID,
                    status, name, pinned node key fingerprint.
  rotate <id>       replace credential and print the new one once. Also
                    forgets the pinned node key.
  revoke <id>       disconnect machine and disable its credential.
  forget-key <id>   forget the pinned node key. The next agent that
                    connects with this machine's credential pins its key.
                    A connected agent reconnects within seconds and pins
                    its key again.
  hub-key rotate    replace the hub key. Every agent then needs a new
                    credential. A running server keeps the old key until
                    it restarts.

A credential is one line: the agent token and the hub public key. The
agent pins that key. add creates the hub key when it is missing. The
server pins each agent's node key on its first connect and refuses
another key until forget-key or rotate.

Uses TMUXDE_CONFIG_DIR, default ~/.config/tmuxde.
`

func runMachine(args []string, stdout, stderr io.Writer) int {
	if len(args) == 0 {
		fmt.Fprint(stderr, machineUsage)
		return 2
	}
	dir := os.Getenv("TMUXDE_CONFIG_DIR")
	if dir == "" {
		home, err := os.UserHomeDir()
		if err != nil {
			fmt.Fprintln(stderr, "Cannot find home directory")
			return 1
		}
		dir = filepath.Join(home, ".config", "tmuxde")
	}
	if !filepath.IsAbs(dir) {
		fmt.Fprintln(stderr, "TMUXDE_CONFIG_DIR must be an absolute path")
		return 1
	}
	if args[0] == "hub-key" {
		if len(args) != 2 || args[1] != "rotate" {
			fmt.Fprint(stderr, machineUsage)
			return 2
		}
		return rotateHubKey(dir, stdout, stderr)
	}
	if args[0] == "list" && len(args) == 1 {
		records, err := machine.Records(dir)
		if err != nil {
			fmt.Fprintln(stderr, err)
			return 1
		}
		for _, record := range records {
			status := "enabled"
			if record.Revoked {
				status = "revoked"
			}
			fmt.Fprintf(stdout, "%s\t%s\t%s\t%s\n", record.ID, status, record.Name, pinnedKey(record.NodeKey))
		}
		return 0
	}
	if len(args) != 2 || (args[0] != "add" && args[0] != "rotate" && args[0] != "revoke" && args[0] != "forget-key") {
		fmt.Fprint(stderr, machineUsage)
		return 2
	}
	// Load or create the hub key first, so no token is issued that the
	// credential line cannot carry.
	var hubKey *seal.PublicKey
	if args[0] == "add" || args[0] == "rotate" {
		store, err := trust.New(dir, trust.WithLogger(cliLogger(stderr)))
		if err != nil {
			fmt.Fprintln(stderr, err)
			return 1
		}
		key, err := store.HubKey()
		if err != nil {
			fmt.Fprintln(stderr, err)
			return 1
		}
		hubKey = key.PublicKey()
	}
	record, token, err := machine.Edit(dir, args[0], args[1])
	if err != nil {
		fmt.Fprintln(stderr, err)
		return 1
	}
	fmt.Fprintf(stderr, "Machine %s: %s\n", record.ID, record.Name)
	if args[0] == "forget-key" {
		fmt.Fprintln(stdout, "Node key forgotten. The next agent that connects with this machine's credential pins its key. A connected agent reconnects within seconds and pins its key again.")
	}
	if token != "" {
		fmt.Fprintf(stderr, "Hub key: %s\n", hubKey.DisplayFingerprint())
		// stdout can be redirected straight to a protected credential file.
		fmt.Fprintln(stdout, trust.FormatCredential(token, hubKey))
	}
	return 0
}

// pinnedKey shows a pinned node key by its fingerprint. A machine whose
// agent never connected has none.
func pinnedKey(text string) string {
	if text == "" {
		return "unpinned"
	}
	b, err := base64.StdEncoding.DecodeString(text)
	if err != nil {
		return "invalid"
	}
	pk, err := seal.ParsePublicKey(b)
	if err != nil {
		return "invalid"
	}
	return pk.DisplayFingerprint()
}

// rotateHubKey replaces the hub key in dir. The server reads the hub key
// once at start, so the new key takes effect only after a restart. Until
// then agents with old credentials still connect, and agents with new ones
// are refused. The output says both and lists the machines to reissue.
func rotateHubKey(dir string, stdout, stderr io.Writer) int {
	// Read the registry first, so a damaged one stops the rotation before
	// any key changes.
	records, err := machine.Records(dir)
	if err != nil {
		fmt.Fprintln(stderr, err)
		return 1
	}
	store, err := trust.New(dir, trust.WithLogger(cliLogger(stderr)))
	if err != nil {
		fmt.Fprintln(stderr, err)
		return 1
	}
	old, key, err := store.RotateHubKey()
	if err != nil {
		fmt.Fprintln(stderr, err)
		return 1
	}
	if old != nil {
		fmt.Fprintf(stdout, "Old hub key: %s\n", old.DisplayFingerprint())
	}
	fmt.Fprintf(stdout, "New hub key: %s\n", key.PublicKey().DisplayFingerprint())
	fmt.Fprintln(stdout, "Restart the server to use the new key. A running server keeps the old key until then.")
	fmt.Fprintln(stdout, "Every agent needs a new credential: run tmuxde machine rotate <id> for each machine, or tmuxde machine add for a new one.")
	enabled := 0
	for _, record := range records {
		if record.Revoked {
			continue
		}
		if enabled == 0 {
			fmt.Fprintln(stdout, "Machines to reissue:")
		}
		enabled++
		fmt.Fprintf(stdout, "  %s\t%s\n", record.ID, record.Name)
	}
	return 0
}
