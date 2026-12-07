package main

import (
	"context"
	"encoding/json"
	"maps"

	"tmuxde/internal/hub/filehttp"
	"tmuxde/internal/hub/settings"
	"tmuxde/internal/hub/updates"
	"tmuxde/internal/hub/ws"
	"tmuxde/internal/machine"
	"tmuxde/internal/protocol"
	"tmuxde/internal/protocol/client"
	"tmuxde/internal/protocol/server"
)

// hubOps are the hub:request operations serve answers on channel H. Each
// package adds its own. A new operation goes in its package's Ops, or here
// when it has no package.
func hubOps(machines *machine.Hub, documents *settings.Requests, updater *updates.Requests, files *filehttp.Handler) map[string]ws.Op {
	ops := map[string]ws.Op{
		protocol.HubOpMachinesList: {Run: listMachines(machines)},
	}
	maps.Copy(ops, documents.Ops())
	maps.Copy(ops, updater.Ops())
	maps.Copy(ops, files.Ops())
	return ops
}

// listMachines answers machines:list with the inventory. Offline machines
// keep their ID and name. No credential is part of it.
func listMachines(machines *machine.Hub) func(context.Context, *client.HubRequest) (*server.HubOutcome, error) {
	return func(context.Context, *client.HubRequest) (*server.HubOutcome, error) {
		infos, err := machines.List()
		if err != nil {
			return nil, server.NewHubError(server.HubCodeUnavailable, "Machine registry unavailable")
		}
		raw, err := json.Marshal(infos)
		if err != nil {
			return nil, err
		}
		return &server.HubOutcome{Op: protocol.HubOpMachinesList, Machines: raw}, nil
	}
}
