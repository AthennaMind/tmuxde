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

Prints a code that pairs one browser or desktop app with this machine.
The code works once and expires in 10 minutes. Enter it in the pairing
dialog. Check that the dialog shows the same fingerprint.

Works without a running server or agent. Run it as the user that runs
them. Uses TMUXDE_CONFIG_DIR, default ~/.config/tmuxde.
`

// pairCreator marks codes made on the command line. The node keeps one
// code slot free for it.
const pairCreator = trust.CLICreator

func runPair(args []string, stdout, stderr io.Writer) int {
	if code, ok := parseFlags("pair", pairUsage, args, stderr); !ok {
		return code
	}
	store, ok := trustStore(stderr)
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

// trustStore opens the trust store in the config dir. The dir is resolved
// as runMachine resolves it. On failure it reports to stderr.
func trustStore(stderr io.Writer) (*trust.Store, bool) {
	dir := os.Getenv("TMUXDE_CONFIG_DIR")
	if dir == "" {
		home, err := os.UserHomeDir()
		if err != nil {
			fmt.Fprintln(stderr, "Cannot find home directory")
			return nil, false
		}
		dir = filepath.Join(home, ".config", "tmuxde")
	}
	if !filepath.IsAbs(dir) {
		fmt.Fprintln(stderr, "TMUXDE_CONFIG_DIR must be an absolute path")
		return nil, false
	}
	store, err := trust.New(dir, trust.WithLogger(cliLogger(stderr)))
	if err != nil {
		fmt.Fprintln(stderr, err)
		return nil, false
	}
	return store, true
}

// cliLogger writes warnings of command line tools, such as a config dir
// that other users may change, to stderr.
func cliLogger(stderr io.Writer) *slog.Logger {
	return slog.New(slog.NewTextHandler(stderr, nil))
}
