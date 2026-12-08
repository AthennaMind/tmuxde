package main

import (
	"errors"
	"fmt"
	"io"
	"strings"
	"time"

	"tmuxde/internal/trust"
)

const devicesUsage = `Usage: tmuxde devices <operation> [value]

Operations:
  list                 list paired devices: ID, time added, name, added by.
  rename <id> <name>   rename a paired device.
  revoke <id>          unpair a device. The server and every agent close
                       its connections within seconds.

Devices pair with the server, and every agent trusts them. Run it on the
server host, as the user that runs the server. The server must have
started once with this config dir, so it holds the hub key. It need not
run now. Uses TMUXDE_CONFIG_DIR, default ~/.config/tmuxde.
`

func runDevices(args []string, stdout, stderr io.Writer) int {
	switch {
	case len(args) == 1 && (args[0] == "help" || args[0] == "-h" || args[0] == "-help" || args[0] == "--help"):
		fmt.Fprint(stdout, devicesUsage)
		return 0
	case len(args) == 1 && args[0] == "list",
		len(args) == 2 && args[0] == "revoke",
		len(args) == 3 && args[0] == "rename":
	default:
		fmt.Fprint(stderr, devicesUsage)
		return 2
	}
	store, ok := serverStore(stderr)
	if !ok {
		return 1
	}
	if args[0] == "list" {
		list, err := store.Devices()
		if err != nil {
			fmt.Fprintln(stderr, err)
			return 1
		}
		if len(list) == 0 {
			fmt.Fprintln(stderr, "No paired devices. Pair one with tmuxde pair.")
			return 0
		}
		for _, d := range list {
			fmt.Fprintf(stdout, "%s\t%s\t%s\t%s\n", d.ID, d.Added.UTC().Format(time.RFC3339), d.Name, d.AddedBy)
		}
		return 0
	}
	id := strings.ToLower(strings.TrimSpace(args[1]))
	var d trust.Device
	var err error
	if args[0] == "revoke" {
		d, err = store.RevokeDevice(id)
	} else {
		d, err = store.RenameDevice(id, args[2])
	}
	if errors.Is(err, trust.ErrUnknownDevice) {
		fmt.Fprintf(stderr, "No paired device has ID %s. See tmuxde devices list.\n", id)
		return 1
	}
	if err != nil {
		fmt.Fprintln(stderr, err)
		return 1
	}
	if args[0] == "revoke" {
		fmt.Fprintf(stdout, "Revoked device %s: %s\n", d.ID, d.Name)
	} else {
		fmt.Fprintf(stdout, "Renamed device %s: %s\n", d.ID, d.Name)
	}
	return 0
}
