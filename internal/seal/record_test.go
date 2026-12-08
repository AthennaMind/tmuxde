package seal

import (
	"bytes"
	"errors"
	"fmt"
	"sync"
	"testing"
)

// sessionPair builds both ends of a session from fixed traffic secrets.
func sessionPair(mode Mode) (initiator, responder *Session) {
	tsI, tsR := detBytes(mode.String()+" tsI", 32), detBytes(mode.String()+" tsR", 32)
	return newSession(mode, true, tsI, tsR), newSession(mode, false, tsI, tsR)
}

func mustSeal(t testing.TB, s *Session, plaintext []byte) []byte {
	t.Helper()
	frame, err := s.Seal(plaintext)
	if err != nil {
		t.Fatal(err)
	}
	return frame
}

func mustOpen(t testing.TB, s *Session, frame []byte) []byte {
	t.Helper()
	plaintext, err := s.Open(frame)
	if err != nil {
		t.Fatal(err)
	}
	return plaintext
}

func TestRecordRoundTrip(t *testing.T) {
	ini, resp := sessionPair(ModeDevice)
	for i := range 5 {
		msg := fmt.Appendf(nil, `{"type":"ping","n":%d}`, i)
		frame := mustSeal(t, ini, msg)
		if len(frame) != len(msg)+Overhead {
			t.Fatalf("frame is %d bytes, want %d", len(frame), len(msg)+Overhead)
		}
		h, _, err := ParseFrame(frame)
		if err != nil || h != (Header{ChannelNode, KindData, uint64(i)}) {
			t.Fatalf("header %+v %v", h, err)
		}
		if got := mustOpen(t, resp, frame); !bytes.Equal(got, msg) {
			t.Fatalf("got %q", got)
		}
		back := mustOpen(t, ini, mustSeal(t, resp, msg))
		if !bytes.Equal(back, msg) {
			t.Fatalf("got %q back", back)
		}
	}
	// The two directions use different keys.
	frame := mustSeal(t, ini, []byte("x"))
	if _, err := ini.Open(frame); err == nil {
		t.Fatal("own frame opened")
	}
}

func TestRecordPaddingStripped(t *testing.T) {
	ini, resp := sessionPair(ModeHub)
	got := mustOpen(t, resp, mustSeal(t, ini, []byte("{\"type\":\"ping\"}\x00\x00\x00")))
	if string(got) != `{"type":"ping"}` {
		t.Fatalf("got %q", got)
	}
	if got := mustOpen(t, resp, mustSeal(t, ini, []byte{0, 0})); len(got) != 0 {
		t.Fatalf("all zero plaintext gave %q", got)
	}
	// Confirms compare raw bytes, so a tag ending in zero still matches.
	ini, resp = sessionPair(ModeHub)
	raw, err := resp.recv.open(mustSeal(t, ini, []byte{1, 0}))
	if err != nil || !bytes.Equal(raw, []byte{1, 0}) {
		t.Fatalf("raw open %x %v", raw, err)
	}
}

func TestRecordRejects(t *testing.T) {
	cases := []struct {
		name   string
		mutate func(t *testing.T, ini *Session, frames [][]byte) []byte
		want   error
	}{
		{"replay", func(t *testing.T, ini *Session, f [][]byte) []byte { return f[0] }, ErrSequence},
		{"gap", func(t *testing.T, ini *Session, f [][]byte) []byte { return f[2] }, ErrSequence},
		{"truncated tag", func(t *testing.T, ini *Session, f [][]byte) []byte { return f[1][:len(f[1])-1] }, ErrDecrypt},
		{"truncated body", func(t *testing.T, ini *Session, f [][]byte) []byte {
			return append(bytes.Clone(f[1][:HeaderSize]), f[1][HeaderSize+1:]...)
		}, ErrDecrypt},
		{"header only", func(t *testing.T, ini *Session, f [][]byte) []byte { return f[1][:HeaderSize] }, ErrFrame},
		{"seq rewritten", func(t *testing.T, ini *Session, f [][]byte) []byte {
			b := bytes.Clone(f[2])
			b[HeaderSize-1] = 1
			return b
		}, ErrDecrypt},
		{"channel rewritten", func(t *testing.T, ini *Session, f [][]byte) []byte {
			b := bytes.Clone(f[1])
			b[1] = byte(ChannelHub)
			return b
		}, ErrFrame},
		{"alert after keys", func(t *testing.T, ini *Session, f [][]byte) []byte { return AlertFrame(ChannelNode, AlertAuth) }, ErrFrame},
		{"hello after keys", func(t *testing.T, ini *Session, f [][]byte) []byte { return frameOf(2, ChannelNode, KindHello, 0, 1) }, ErrFrame},
		{"version", func(t *testing.T, ini *Session, f [][]byte) []byte {
			b := bytes.Clone(f[1])
			b[0] = 3
			return b
		}, ErrFrame},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			ini, resp := sessionPair(ModeDevice)
			frames := [][]byte{mustSeal(t, ini, []byte("zero")), mustSeal(t, ini, []byte("one")), mustSeal(t, ini, []byte("two"))}
			mustOpen(t, resp, frames[0])
			_, err := resp.Open(tc.mutate(t, ini, frames))
			if !errors.Is(err, tc.want) {
				t.Fatalf("got %v, want %v", err, tc.want)
			}
			// A failure is final, even for the frame that was next.
			if _, err := resp.Open(frames[1]); err == nil {
				t.Fatal("opener recovered after a failure")
			}
		})
	}
}

func TestRecordTamperEveryByte(t *testing.T) {
	ini, _ := sessionPair(ModeDevice)
	frame := mustSeal(t, ini, []byte(`{"type":"terminal:input","data":"ls\r"}`))
	for i := range frame {
		_, resp := sessionPair(ModeDevice)
		bad := bytes.Clone(frame)
		bad[i] ^= 0x01
		if _, err := resp.Open(bad); err == nil {
			t.Fatalf("flip at byte %d opened", i)
		}
	}
}

func TestRecordReorder(t *testing.T) {
	ini, resp := sessionPair(ModeDevice)
	first, second := mustSeal(t, ini, []byte("a")), mustSeal(t, ini, []byte("b"))
	if _, err := resp.Open(second); !errors.Is(err, ErrSequence) {
		t.Fatalf("got %v", err)
	}
	if _, err := resp.Open(first); err == nil {
		t.Fatal("opened after a reorder")
	}
}

func TestRecordCrossChannel(t *testing.T) {
	// Same traffic secrets on two channels. The header binds the channel.
	tsI, tsR := detBytes("cross tsI", 32), detBytes("cross tsR", 32)
	hub := newSession(ModeHub, true, tsI, tsR)
	frame := mustSeal(t, hub, []byte("x"))
	node := newSession(ModeDevice, false, tsI, tsR)
	if _, err := node.Open(frame); !errors.Is(err, ErrFrame) {
		t.Fatalf("hub frame on node session: %v", err)
	}
	node = newSession(ModeDevice, false, tsI, tsR)
	frame[1] = byte(ChannelNode)
	if _, err := node.Open(frame); !errors.Is(err, ErrDecrypt) {
		t.Fatalf("relabeled hub frame: %v", err)
	}
}

func TestRecordKeyUpdate(t *testing.T) {
	ini, resp := sessionPair(ModeDevice)
	jumpIni, _ := sessionPair(ModeDevice)
	marks := map[uint64]bool{65535: true, 65536: true, 65537: true, 131071: true, 131072: true}
	for seq := uint64(0); seq <= 131072; seq++ {
		msg := []byte("tick")
		if marks[seq] {
			msg = fmt.Appendf(nil, "mark %d", seq)
		}
		frame := mustSeal(t, ini, msg)
		if got := mustOpen(t, resp, frame); !bytes.Equal(got, msg) {
			t.Fatalf("seq %d: got %q", seq, got)
		}
		if marks[seq] {
			// A direction that jumps over epochs derives the same keys.
			jumpIni.send.skipTo(seq)
			if jumped := mustSeal(t, jumpIni, msg); !bytes.Equal(jumped, frame) {
				t.Fatalf("seq %d: stepped and jumped frames differ", seq)
			}
		}
	}
	if ini.send.epoch != 2 || resp.recv.epoch != 2 {
		t.Fatalf("epochs %d and %d", ini.send.epoch, resp.recv.epoch)
	}
	// Keys change at the epoch boundary.
	if bytes.Equal(ini.send.secret, detBytes("device tsI", 32)) {
		t.Fatal("traffic secret never advanced")
	}
}

func TestRecordSeqLimit(t *testing.T) {
	ini, resp := sessionPair(ModeDevice)
	ini.send.jumpTo(SeqLimit - 1)
	resp.recv.jumpTo(SeqLimit - 1)
	frame := mustSeal(t, ini, []byte("last"))
	mustOpen(t, resp, frame)
	if _, err := ini.Seal([]byte("over")); !errors.Is(err, ErrExhausted) {
		t.Fatalf("seal past limit: %v", err)
	}
	over := frameOf(2, ChannelNode, KindData, SeqLimit, make([]byte, TagSize)...)
	if _, err := resp.Open(over); !errors.Is(err, ErrExhausted) {
		t.Fatalf("open past limit: %v", err)
	}
}

func TestRecordLimits(t *testing.T) {
	ini, resp := sessionPair(ModeDevice)
	if _, err := ini.Seal(make([]byte, MaxC2SPlaintext+1)); !errors.Is(err, ErrTooLarge) {
		t.Fatalf("c2s over limit: %v", err)
	}
	// A refused plaintext uses no sequence number.
	mustOpen(t, resp, mustSeal(t, ini, make([]byte, MaxC2SPlaintext)))
	mustOpen(t, ini, mustSeal(t, resp, make([]byte, MaxS2CPlaintext)))
	if _, err := resp.Seal(make([]byte, MaxS2CPlaintext+1)); !errors.Is(err, ErrTooLarge) {
		t.Fatalf("s2c over limit: %v", err)
	}
	// An initiator frame above 1 MiB fails to open even with valid keys.
	big := newDirection(ChannelNode, detBytes("device tsI", 32), MaxS2CPlaintext)
	big.skipTo(1)
	frame, err := big.seal(make([]byte, MaxC2SPlaintext+1))
	if err != nil {
		t.Fatal(err)
	}
	if _, err := resp.Open(frame); !errors.Is(err, ErrTooLarge) {
		t.Fatalf("open over limit: %v", err)
	}
}

func TestSealToKeepsOrder(t *testing.T) {
	ini, resp := sessionPair(ModeDevice)
	var mu sync.Mutex
	var wire [][]byte
	var wg sync.WaitGroup
	for w := range 8 {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for i := range 50 {
				err := ini.SealTo(fmt.Appendf(nil, "%d/%d", w, i), func(frame []byte) error {
					mu.Lock()
					wire = append(wire, frame)
					mu.Unlock()
					return nil
				})
				if err != nil {
					t.Error(err)
				}
			}
		}()
	}
	wg.Wait()
	for _, frame := range wire {
		mustOpen(t, resp, frame)
	}
	if len(wire) != 400 {
		t.Fatalf("got %d frames", len(wire))
	}
}

func TestSealToSendError(t *testing.T) {
	ini, _ := sessionPair(ModeDevice)
	boom := errors.New("socket gone")
	if err := ini.SealTo([]byte("x"), func([]byte) error { return boom }); !errors.Is(err, boom) {
		t.Fatalf("got %v", err)
	}
	if _, err := ini.Seal([]byte("y")); err == nil {
		t.Fatal("sealed after a lost frame")
	}
}

func TestSessionClose(t *testing.T) {
	ini, resp := sessionPair(ModeDevice)
	frame := mustSeal(t, ini, []byte("x"))
	ini.Close()
	resp.Close()
	if _, err := ini.Seal([]byte("x")); !errors.Is(err, ErrClosed) {
		t.Fatalf("seal after close: %v", err)
	}
	if _, err := resp.Open(frame); !errors.Is(err, ErrClosed) {
		t.Fatalf("open after close: %v", err)
	}
}

func TestStreamSession(t *testing.T) {
	ini, resp := sessionPair(ModeControl)
	exp := detBytes("exporter", 32)
	ini.exporter, resp.exporter = bytes.Clone(exp), bytes.Clone(exp)
	agent, err := ini.StreamSession("ticket-1")
	if err != nil {
		t.Fatal(err)
	}
	hub, err := resp.StreamSession("ticket-1")
	if err != nil {
		t.Fatal(err)
	}
	other, err := resp.StreamSession("ticket-2")
	if err != nil {
		t.Fatal(err)
	}
	if agent.Channel() != ChannelStream || !agent.Initiator() || hub.Initiator() || agent.Mode() != 0 {
		t.Fatalf("stream session %s %v", agent.Channel(), agent.Initiator())
	}
	frame := mustSeal(t, agent, []byte(`{"operation":"check"}`))
	if h, _, _ := ParseFrame(frame); h.Seq != 0 || h.Channel != ChannelStream {
		t.Fatalf("first stream frame %+v", h)
	}
	if _, err := other.Open(frame); err == nil {
		t.Fatal("another ticket opened the frame")
	}
	mustOpen(t, hub, frame)
	mustOpen(t, agent, mustSeal(t, hub, make([]byte, 64<<10)))

	if _, err := ini.StreamSession(""); err == nil {
		t.Fatal("empty ticket accepted")
	}
	device, _ := sessionPair(ModeDevice)
	if _, err := device.StreamSession("t"); err == nil {
		t.Fatal("device session made stream keys")
	}
	ini.Close()
	if _, err := ini.StreamSession("t"); !errors.Is(err, ErrClosed) {
		t.Fatalf("stream after close: %v", err)
	}
}
