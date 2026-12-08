package main

import (
	"errors"
	"fmt"
	"io"
	"log/slog"
	"os"
	"path/filepath"
	"time"

	"tmuxde/internal/trust"
)

const pairUsage = `Usage: tmuxde pair

Prints a code that pairs one browser or desktop app with the server.
Every agent of the server then trusts it. The code works once and
expires in 10 minutes. Enter it in the pairing dialog. Check that the
dialog shows the same fingerprint.

Run it on the server host, as the user that runs the server. The server
must have started once with this config dir, so it holds the hub key.
It need not run now. Uses TMUXDE_CONFIG_DIR, default ~/.config/tmuxde.
`

// pairCreator marks codes made on the command line. The node keeps one
// code slot free for it.
const pairCreator = trust.CLICreator

func runPair(args []string, stdout, stderr io.Writer) int {
	if code, ok := parseFlags("pair", pairUsage, args, stderr); !ok {
		return code
	}
	store, ok := serverStore(stderr)
	if !ok {
		return 1
	}
	key, err := store.NodeKey()
	if err != nil {
		fmt.Fprintln(stderr, err)
		return 1
	}
	code, err := store.CreatePairing(pairCreator)
	if errors.Is(err, trust.ErrBusy) {
		fmt.Fprintln(stderr, "Too many pairing codes. Try again in a few minutes.")
		return 1
	}
	if err != nil {
		fmt.Fprintln(stderr, err)
		return 1
	}
	minutes := int(time.Until(code.Expires).Round(time.Minute) / time.Minute)
	fmt.Fprintf(stdout, "Code:        %s\n", code.Text)
	fmt.Fprintf(stdout, "Expires:     %s, in %d minutes\n", code.Expires.Local().Format("2006-01-02 15:04:05 MST"), minutes)
	fmt.Fprintf(stdout, "Fingerprint: %s\n", key.PublicKey().DisplayFingerprint())
	return 0
}

// trustStore opens the trust store in the config dir and returns it with
// the dir. The dir is resolved as runMachine resolves it. On failure it
// reports to stderr.
func trustStore(stderr io.Writer) (*trust.Store, string, bool) {
	dir := os.Getenv("TMUXDE_CONFIG_DIR")
	if dir == "" {
		home, err := os.UserHomeDir()
		if err != nil {
			fmt.Fprintln(stderr, "Cannot find home directory")
			return nil, "", false
		}
		dir = filepath.Join(home, ".config", "tmuxde")
	}
	if !filepath.IsAbs(dir) {
		fmt.Fprintln(stderr, "TMUXDE_CONFIG_DIR must be an absolute path")
		return nil, "", false
	}
	store, err := trust.New(dir, trust.WithLogger(cliLogger(stderr)))
	if err != nil {
		fmt.Fprintln(stderr, err)
		return nil, "", false
	}
	return store, dir, true
}

// notServer is the refusal of pair and devices in a config dir without a
// hub key. It names the dir. An agent's config dir has none, and neither
// has a server's before tmuxde serve or tmuxde machine add ran once.
func notServer(dir string) string {
	return "No hub key in " + dir + ". Devices pair with the server. " +
		"Run this on the server host, as the user that runs it, after tmuxde serve started once with this config dir."
}

// serverStore opens the trust store as trustStore does and refuses a
// config dir without a hub key. Only a server has one: agents trust the
// devices of their server and keep none of their own.
func serverStore(stderr io.Writer) (*trust.Store, bool) {
	store, dir, ok := trustStore(stderr)
	if !ok {
		return nil, false
	}
	server, err := store.HasHubKey()
	if err != nil {
		fmt.Fprintln(stderr, err)
		return nil, false
	}
	if !server {
		fmt.Fprintln(stderr, notServer(dir))
		return nil, false
	}
	return store, true
}

// cliLogger writes warnings of command line tools, such as a config dir
// that other users may change, to stderr.
func cliLogger(stderr io.Writer) *slog.Logger {
	return slog.New(slog.NewTextHandler(stderr, nil))
}
