package sealed

import (
	"context"
	"path/filepath"
	"sync/atomic"
	"testing"

	"tmuxde/internal/node"
	"tmuxde/internal/protocol/client"
	"tmuxde/internal/seal"
	"tmuxde/internal/trust"
)

// discardNode is an inner node that takes every message and drops it.
type discardNode struct{}

func (discardNode) Open(context.Context, node.ConnID, node.Sink) error { return nil }

func (discardNode) Handle(context.Context, node.ConnID, client.Message) error { return nil }

func (discardNode) Close(node.ConnID) {}

// drainSink is a socket that drops every frame but the last one.
type drainSink struct {
	last   atomic.Pointer[[]byte]
	closed atomic.Bool
}

func (s *drainSink) SendFrame(_ context.Context, frame []byte) error {
	s.last.Store(&frame)
	return nil
}

func (s *drainSink) Close() { s.closed.Store(true) }

// FuzzHandleSealed feeds arbitrary bytes to the endpoint the way the hub
// does: as the first frame of a connection, as a data frame after a device
// handshake, and as the plaintext of a sealed message. The endpoint may
// refuse them and close, but it must never panic.
func FuzzHandleSealed(f *testing.F) {
	store, err := trust.New(filepath.Join(f.TempDir(), "config"))
	if err != nil {
		f.Fatal(err)
	}
	device, err := seal.GenerateKey()
	if err != nil {
		f.Fatal(err)
	}
	if _, err := store.AddDevice(device.PublicKey(), "Fuzz", "test"); err != nil {
		f.Fatal(err)
	}
	ep := New(discardNode{}, store)
	pk, err := ep.PublicKey()
	if err != nil {
		f.Fatal(err)
	}
	ini, err := seal.NewDeviceInitiator(device, pk)
	if err != nil {
		f.Fatal(err)
	}
	f.Add(byte(0), ini.Hello())
	ini.Close()
	f.Add(byte(0), seal.AlertFrame(seal.ChannelNode, seal.AlertAuth))
	f.Add(byte(1), seal.Header{Channel: seal.ChannelNode, Kind: seal.KindData, Seq: 1}.Append(make([]byte, 40)))
	f.Add(byte(2), []byte(`{"type":"session:list"}`))
	f.Add(byte(2), []byte(`{"type":"file:open","path":"/etc/passwd"}`))
	f.Add(byte(2), []byte(`{"type":"device:rename","id":"00","name":"x"}`))
	f.Add(byte(2), []byte(`{"type":"device:invite","codeId":"ABCD","psk":"AAAA"}`))
	f.Add(byte(2), []byte(`{"type":"pair:create"}`))
	f.Add(byte(2), []byte("\x00\x00"))

	var next atomic.Uint64
	f.Fuzz(func(t *testing.T, mode byte, data []byte) {
		ctx := context.Background()
		id := node.ConnID(next.Add(1))
		out := &drainSink{}
		if err := ep.OpenSealed(ctx, id, out); err != nil {
			t.Fatal(err)
		}
		defer ep.CloseSealed(id)
		if mode%3 == 0 {
			_ = ep.HandleSealed(ctx, id, data)
			return
		}
		ini, err := seal.NewDeviceInitiator(device, pk)
		if err != nil {
			t.Fatal(err)
		}
		defer ini.Close()
		if err := ep.HandleSealed(ctx, id, ini.Hello()); err != nil {
			// An earlier input revoked the device. Pair it again
			// for the next one.
			if _, err := store.AddDevice(device.PublicKey(), "Fuzz", "test"); err != nil {
				t.Fatal(err)
			}
			return
		}
		reply := out.last.Load()
		if reply == nil {
			t.Fatal("no reply")
		}
		confirm, sess, err := ini.ReadReply(*reply)
		if err != nil {
			t.Fatal(err)
		}
		defer sess.Close()
		if err := ep.HandleSealed(ctx, id, confirm); err != nil {
			t.Fatal(err)
		}
		frame := data
		if mode%3 == 2 {
			if frame, err = sess.Seal(data); err != nil {
				return
			}
		}
		_ = ep.HandleSealed(ctx, id, frame)
	})
}
