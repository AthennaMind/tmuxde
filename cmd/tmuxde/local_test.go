package main

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"io"
	"log/slog"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"tmuxde/internal/config"
	"tmuxde/internal/hub/ws/wstest"
	"tmuxde/internal/machine"
	"tmuxde/internal/node"
	"tmuxde/internal/protocol/server"
	"tmuxde/internal/seal"
	"tmuxde/internal/trust"
)

// A server without a local machine still runs its sealed endpoint, machine
// ID local, so devices pair with it. The machine list hides it. A device
// paired in the config dir reaches it, reads the node keys the hub pinned
// and gets a sealed error for every node message, never silence.
func TestServerWithoutLocalMachine(t *testing.T) {
	dir := t.TempDir()
	cfg := config.Config{
		DisableLocal: true,
		AuthToken:    wiringToken,
		ConfigDir:    filepath.Join(dir, "config"),
		Home:         dir,
	}
	a, err := newApp(cfg, nil, slog.New(slog.NewTextHandler(io.Discard, nil)), time.Now())
	if err != nil {
		t.Fatal(err)
	}
	if a.node != nil {
		t.Fatal("local node built with TMUXDE_LOCAL_NODE=false")
	}
	if err := a.startNode(t.Context(), slog.New(slog.DiscardHandler)); err != nil {
		t.Fatal(err)
	}
	hs := httptest.NewServer(a.handler)
	t.Cleanup(func() {
		ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		_ = a.relay.Shutdown(ctx)
		a.machines.Close()
		a.updater.Close()
		hs.Close()
	})
	if infos, err := a.machines.List(); err != nil || len(infos) != 0 {
		t.Fatalf("machine list = %+v, %v", infos, err)
	}

	store, err := trust.New(cfg.ConfigDir)
	if err != nil {
		t.Fatal(err)
	}
	device, err := seal.GenerateKey()
	if err != nil {
		t.Fatal(err)
	}
	if _, err := store.AddDevice(device.PublicKey(), "browser", "test"); err != nil {
		t.Fatal(err)
	}
	nodeKey, err := a.sealed.PublicKey()
	if err != nil {
		t.Fatal(err)
	}
	// One agent whose node key the hub pinned.
	if _, _, err := machine.Edit(cfg.ConfigDir, "add", "alpha"); err != nil {
		t.Fatal(err)
	}
	records, err := machine.Records(cfg.ConfigDir)
	if err != nil {
		t.Fatal(err)
	}
	agentKey, err := seal.GenerateKey()
	if err != nil {
		t.Fatal(err)
	}
	records[0].NodeKey = base64.StdEncoding.EncodeToString(agentKey.PublicKey().Bytes())
	raw, err := json.Marshal(records)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(cfg.ConfigDir, "machines.json"), raw, 0o600); err != nil {
		t.Fatal(err)
	}

	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	t.Cleanup(cancel)
	c, err := wstest.Dial(ctx, "ws"+strings.TrimPrefix(hs.URL, "http")+"/_relay?machine=local", nil)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(c.Close)
	if err := c.Login(ctx, wiringToken); err != nil {
		t.Fatal(err)
	}
	if err := c.OpenNode(ctx, device, nodeKey); err != nil {
		t.Fatal(err)
	}
	nodeMessages := make(chan []byte, 16)
	go func() {
		for {
			ch, msg, err := c.Read(ctx)
			if err != nil {
				close(nodeMessages)
				return
			}
			if ch == seal.ChannelNode {
				nodeMessages <- msg
			}
		}
	}()
	next := func() server.Message {
		t.Helper()
		select {
		case b, ok := <-nodeMessages:
			if !ok {
				t.Fatal("socket closed")
			}
			msg, err := server.Decode(b)
			if err != nil {
				t.Fatal(err)
			}
			return msg
		case <-ctx.Done():
			t.Fatal("no message on N")
		}
		return nil
	}
	select {
	case <-c.NodeReady():
	case <-ctx.Done():
		t.Fatal("device handshake with the local endpoint did not finish")
	}

	if err := c.Send(ctx, seal.ChannelNode, []byte(`{"type":"node-key:list"}`)); err != nil {
		t.Fatal(err)
	}
	listed, ok := next().(*server.NodeKeyListed)
	if !ok || len(listed.Keys) != 1 || listed.Keys[0].MachineID != records[0].ID || listed.Keys[0].Name != "alpha" || listed.Keys[0].PublicKey != records[0].NodeKey {
		t.Fatalf("node-key:list answered %+v", listed)
	}
	if err := c.Send(ctx, seal.ChannelNode, []byte(`{"type":"session:list"}`)); err != nil {
		t.Fatal(err)
	}
	e, ok := next().(*server.Error)
	if !ok || e.Code != "HANDLER_ERROR" || e.Message != node.ErrDisabled.Error() {
		t.Fatalf("session:list answered %+v", e)
	}
	// The endpoint answers file:open itself. Without a node that opens
	// files it fails too, and the socket stays open for the next message.
	if err := c.Send(ctx, seal.ChannelNode, []byte(`{"type":"file:open","path":"/etc/hostname"}`)); err != nil {
		t.Fatal(err)
	}
	if e, ok := next().(*server.Error); !ok || e.Code != "HANDLER_ERROR" {
		t.Fatalf("file:open answered %+v", e)
	}
	if err := c.Send(ctx, seal.ChannelNode, []byte(`{"type":"terminal:input","data":"ls\r"}`)); err != nil {
		t.Fatal(err)
	}
	if e, ok := next().(*server.Error); !ok || e.Code != "HANDLER_ERROR" || e.Message != node.ErrDisabled.Error() {
		t.Fatalf("terminal:input answered %+v", e)
	}
}
