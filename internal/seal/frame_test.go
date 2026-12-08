package seal

import (
	"bytes"
	"errors"
	"fmt"
	"testing"
)

func frameOf(version byte, ch Channel, kind Kind, seq uint64, payload ...byte) []byte {
	b := Header{Channel: ch, Kind: kind, Seq: seq}.Append(nil)
	b[0] = version
	return append(b, payload...)
}

func TestParseFrame(t *testing.T) {
	tag := make([]byte, TagSize)
	valid := []struct {
		name  string
		frame []byte
		want  Header
	}{
		{"hello", frameOf(2, ChannelNode, KindHello, 0, 1), Header{ChannelNode, KindHello, 0}},
		{"reply", frameOf(2, ChannelHub, KindReply, 0, 3), Header{ChannelHub, KindReply, 0}},
		{"data", frameOf(2, ChannelStream, KindData, 1<<40-1, tag...), Header{ChannelStream, KindData, 1<<40 - 1}},
		{"alert", frameOf(2, ChannelControl, KindAlert, 0, byte(AlertBusy)), Header{ChannelControl, KindAlert, 0}},
	}
	for _, tc := range valid {
		h, payload, err := ParseFrame(tc.frame)
		if err != nil || h != tc.want || !bytes.Equal(payload, tc.frame[HeaderSize:]) {
			t.Errorf("%s: got %+v, %v", tc.name, h, err)
		}
	}

	invalid := []struct {
		name  string
		frame []byte
	}{
		{"empty", nil},
		{"short", frameOf(2, ChannelNode, KindHello, 0)[:HeaderSize-1]},
		{"channel", frameOf(2, 4, KindHello, 0, 1)},
		{"kind zero", frameOf(2, ChannelNode, 0, 0, 1)},
		{"kind five", frameOf(2, ChannelNode, 5, 0, 1)},
		{"hello seq", frameOf(2, ChannelNode, KindHello, 1, 1)},
		{"alert seq", frameOf(2, ChannelNode, KindAlert, 7, 1)},
		{"empty hello", frameOf(2, ChannelNode, KindHello, 0)},
		{"empty reply", frameOf(2, ChannelNode, KindReply, 0)},
		{"alert empty", frameOf(2, ChannelNode, KindAlert, 0)},
		{"alert long", frameOf(2, ChannelNode, KindAlert, 0, 1, 1)},
		{"alert zero", frameOf(2, ChannelNode, KindAlert, 0, 0)},
		{"alert nine", frameOf(2, ChannelNode, KindAlert, 0, 9)},
		{"short data", frameOf(2, ChannelNode, KindData, 0, tag[1:]...)},
		{"too large", frameOf(2, ChannelNode, KindData, 0, make([]byte, MaxFrameSize-HeaderSize+1)...)},
	}
	for _, tc := range invalid {
		_, _, err := ParseFrame(tc.frame)
		if !errors.Is(err, ErrFrame) {
			t.Errorf("%s: got %v, want ErrFrame", tc.name, err)
		}
		if a, ok := AlertFor(err); ok {
			t.Errorf("%s: carries alert %s", tc.name, a)
		}
	}

	for _, v := range []byte{0, 1, 3, 255} {
		_, _, err := ParseFrame(frameOf(v, ChannelNode, KindHello, 0, 1))
		if !errors.Is(err, ErrFrame) {
			t.Errorf("version %d: %v", v, err)
		}
		wantAlert(t, err, AlertVersion)
	}
}

func TestAlertFrame(t *testing.T) {
	for a := AlertVersion; a <= AlertBusy; a++ {
		f := AlertFrame(ChannelHub, a)
		if len(f) != HeaderSize+1 {
			t.Fatalf("alert frame is %d bytes", len(f))
		}
		h, payload, err := ParseFrame(f)
		if err != nil || h.Kind != KindAlert || h.Channel != ChannelHub || Alert(payload[0]) != a {
			t.Fatalf("alert %s: %+v %v", a, h, err)
		}
		if got, ok := AlertFor(fmtWrap(a)); !ok || got != a {
			t.Fatalf("alert %s lost through wrapping", a)
		}
	}
}

func fmtWrap(err error) error { return fmt.Errorf("handshake: %w", err) }

func TestAlertWrapping(t *testing.T) {
	err := withAlert(AlertHandshake, ErrFrame)
	wantAlert(t, err, AlertHandshake)
	if !errors.Is(err, ErrFrame) || !errors.Is(err, AlertHandshake) {
		t.Fatal("wrapped error lost a cause")
	}
	if again := withAlert(AlertAuth, err); again != err {
		t.Fatal("withAlert replaced an existing alert")
	}
	if _, ok := AlertFor(ErrConfirm); ok {
		t.Fatal("plain error carries an alert")
	}
}

func FuzzParseFrame(f *testing.F) {
	f.Add(frameOf(2, ChannelNode, KindHello, 0, 1, 2, 3))
	f.Add(frameOf(2, ChannelHub, KindData, 65536, make([]byte, 40)...))
	f.Add(frameOf(2, ChannelControl, KindAlert, 0, 7))
	f.Add(frameOf(1, ChannelNode, KindReply, 0, 2))
	f.Add([]byte{})
	f.Fuzz(func(t *testing.T, frame []byte) {
		h, payload, err := ParseFrame(frame)
		if err != nil {
			if !errors.Is(err, ErrFrame) {
				t.Fatalf("error without ErrFrame: %v", err)
			}
			return
		}
		// A valid frame encodes back to the same bytes.
		again := append(h.Append(nil), payload...)
		if !bytes.Equal(again, frame) {
			t.Fatalf("round trip %x != %x", again, frame)
		}
		if h.Kind != KindData && h.Seq != 0 {
			t.Fatal("seq on a non-data frame")
		}
		if h.Kind == KindAlert && (len(payload) != 1 || !Alert(payload[0]).valid()) {
			t.Fatal("bad alert accepted")
		}
	})
}

// FuzzReadHello feeds arbitrary hellos to every responder. They must fail
// with an alert and never panic.
func FuzzReadHello(f *testing.F) {
	node, hub := detKeySeed("fuzz node").key(f), detKeySeed("fuzz hub").key(f)
	psk := detBytes("fuzz psk", 32)
	device := detKeySeed("fuzz device").key(f)
	for _, mode := range []Mode{ModeDevice, ModePair, ModeHub, ModeControl} {
		var i *Initiator
		var err error
		switch mode {
		case ModeDevice:
			i, err = NewDeviceInitiator(device, node.PublicKey())
		case ModePair:
			i, err = newInitiator(ModePair, systemEntropy{}, nil, nil, psk, "ABCD")
		case ModeHub:
			i, err = NewHubInitiator(psk)
		case ModeControl:
			i, err = NewControlInitiator(hub.PublicKey())
		}
		if err != nil {
			f.Fatal(err)
		}
		f.Add(i.Hello())
	}
	f.Fuzz(func(t *testing.T, hello []byte) {
		responders := []func() (*Responder, error){
			func() (*Responder, error) {
				return NewNodeResponder(NodeConfig{
					Key:          node,
					Devices:      1,
					LookupDevice: func(string) (*PublicKey, bool) { return device.PublicKey(), true },
					LookupCode:   func(string) ([]byte, error) { return psk, nil },
				})
			},
			func() (*Responder, error) { return NewHubResponder(psk) },
			func() (*Responder, error) { return NewControlResponder(hub) },
		}
		for _, newResponder := range responders {
			r, err := newResponder()
			if err != nil {
				t.Fatal(err)
			}
			reply, err := r.ReadHello(hello)
			if err != nil {
				if _, ok := AlertFor(err); !ok {
					t.Fatalf("hello error without alert: %v", err)
				}
				continue
			}
			if _, _, err := ParseFrame(reply); err != nil {
				t.Fatalf("invalid reply: %v", err)
			}
		}
	})
}
