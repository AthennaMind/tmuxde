package seal

import (
	"bytes"
	"errors"
	"testing"
)

var allModes = []Mode{ModeDevice, ModePair, ModeHub, ModeControl}

// fixture holds the long-term secrets of one test world.
type fixture struct {
	node, device, hub *PrivateKey
	code              PairCode
	token             string
}

func newFixture(t testing.TB) *fixture {
	t.Helper()
	code, err := GeneratePairCode()
	if err != nil {
		t.Fatal(err)
	}
	return &fixture{node: mustKey(t), device: mustKey(t), hub: mustKey(t), code: code, token: "test-auth-token"}
}

func (f *fixture) hubPSK(t testing.TB) []byte {
	t.Helper()
	psk, err := HubPSK(f.token)
	if err != nil {
		t.Fatal(err)
	}
	return psk
}

func (f *fixture) initiator(t testing.TB, mode Mode) *Initiator {
	t.Helper()
	var i *Initiator
	var err error
	switch mode {
	case ModeDevice:
		i, err = NewDeviceInitiator(f.device, f.node.PublicKey())
	case ModePair:
		i, err = NewPairInitiator(f.code)
	case ModeHub:
		i, err = NewHubInitiator(f.hubPSK(t))
	case ModeControl:
		i, err = NewControlInitiator(f.hub.PublicKey())
	}
	if err != nil {
		t.Fatal(err)
	}
	return i
}

func (f *fixture) nodeConfig() NodeConfig {
	return NodeConfig{
		Key:     f.node,
		Devices: 1,
		LookupDevice: func(id string) (*PublicKey, bool) {
			if id == f.device.PublicKey().DeviceID() {
				return f.device.PublicKey(), true
			}
			return nil, false
		},
		LookupCode: func(id string) ([]byte, error) {
			if id == f.code.ID() {
				return f.code.PSK(), nil
			}
			return nil, errors.New("unknown code")
		},
	}
}

func (f *fixture) responder(t testing.TB, mode Mode) *Responder {
	t.Helper()
	var r *Responder
	var err error
	switch mode {
	case ModeDevice, ModePair:
		r, err = NewNodeResponder(f.nodeConfig())
	case ModeHub:
		r, err = NewHubResponder(f.hubPSK(t))
	case ModeControl:
		r, err = NewControlResponder(f.hub)
	}
	if err != nil {
		t.Fatal(err)
	}
	return r
}

// tamper changes frames on the way. Each func gets a copy.
type tamper struct {
	hello, reply, confirmI, confirmR func([]byte) []byte
}

func apply(fn func([]byte) []byte, frame []byte) []byte {
	if fn == nil || frame == nil {
		return frame
	}
	return fn(bytes.Clone(frame))
}

// run drives a full handshake and returns both sessions or the first
// error with the side that failed.
func run(ini *Initiator, resp *Responder, tp tamper) (si, sr *Session, side string, err error) {
	reply, err := resp.ReadHello(apply(tp.hello, ini.Hello()))
	if err != nil {
		return nil, nil, "responder hello", err
	}
	confirmI, si, err := ini.ReadReply(apply(tp.reply, reply))
	if err != nil {
		return nil, nil, "initiator reply", err
	}
	confirmR, sr, err := resp.ReadConfirm(apply(tp.confirmI, confirmI))
	if err != nil {
		return nil, nil, "responder confirm", err
	}
	if ini.Mode().psk() {
		if confirmR == nil {
			return nil, nil, "responder confirm", errors.New("no responder confirm in a PSK mode")
		}
		si, err = ini.ReadConfirm(apply(tp.confirmR, confirmR))
		if err != nil {
			return nil, nil, "initiator confirm", err
		}
	} else if confirmR != nil {
		return nil, nil, "responder confirm", errors.New("responder confirm outside a PSK mode")
	}
	return si, sr, "", nil
}

func TestHandshakeModes(t *testing.T) {
	f := newFixture(t)
	for _, mode := range allModes {
		t.Run(mode.String(), func(t *testing.T) {
			ini, resp := f.initiator(t, mode), f.responder(t, mode)
			hello := ini.Hello()
			if len(hello) != HeaderSize+helloSize(mode) {
				t.Fatalf("hello is %d bytes", len(hello))
			}
			if mode == ModeDevice && len(hello)-HeaderSize != 2377 {
				t.Fatalf("device hello payload is %d bytes, spec says 2377", len(hello)-HeaderSize)
			}
			si, sr, side, err := run(ini, resp, tamper{})
			if err != nil {
				t.Fatalf("%s: %v", side, err)
			}
			if si.Mode() != mode || sr.Mode() != mode || si.Channel() != mode.channel() {
				t.Fatalf("session mode %s channel %s", si.Mode(), si.Channel())
			}
			if resp.Mode() != mode {
				t.Fatalf("responder mode %s", resp.Mode())
			}
			// Initiator data starts at seq 1 after its confirm. Responder
			// data starts at 1 in PSK modes and at 0 otherwise.
			wantResp := uint64(0)
			if mode.psk() {
				wantResp = 1
			}
			up := mustSeal(t, si, []byte(`{"type":"ping"}`))
			down := mustSeal(t, sr, []byte(`{"type":"pong"}`))
			if h, _, _ := ParseFrame(up); h.Seq != 1 {
				t.Fatalf("first initiator data seq %d", h.Seq)
			}
			if h, _, _ := ParseFrame(down); h.Seq != wantResp {
				t.Fatalf("first responder data seq %d, want %d", h.Seq, wantResp)
			}
			if string(mustOpen(t, sr, up)) != `{"type":"ping"}` || string(mustOpen(t, si, down)) != `{"type":"pong"}` {
				t.Fatal("data did not round trip")
			}
			switch mode {
			case ModeDevice:
				id := f.device.PublicKey().DeviceID()
				if si.DeviceID() != id || sr.DeviceID() != id || resp.DeviceID() != id {
					t.Fatalf("device IDs %q %q", si.DeviceID(), sr.DeviceID())
				}
			case ModePair:
				if resp.CodeID() != f.code.ID() {
					t.Fatalf("code ID %q", resp.CodeID())
				}
			case ModeControl:
				a, err := si.StreamSession("ticket")
				if err != nil {
					t.Fatal(err)
				}
				b, err := sr.StreamSession("ticket")
				if err != nil {
					t.Fatal(err)
				}
				mustOpen(t, b, mustSeal(t, a, []byte("update")))
			}
		})
	}
}

func TestHandshakeSessionsDiffer(t *testing.T) {
	f := newFixture(t)
	a, _, _, err := run(f.initiator(t, ModeHub), f.responder(t, ModeHub), tamper{})
	if err != nil {
		t.Fatal(err)
	}
	_, b, _, err := run(f.initiator(t, ModeHub), f.responder(t, ModeHub), tamper{})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := b.Open(mustSeal(t, a, []byte("x"))); err == nil {
		t.Fatal("two handshakes share keys")
	}
}

func TestHandshakeTamper(t *testing.T) {
	f := newFixture(t)
	flip := func(i int) func([]byte) []byte {
		return func(b []byte) []byte {
			b[i%len(b)] ^= 0x01
			return b
		}
	}
	for _, mode := range allModes {
		t.Run(mode.String(), func(t *testing.T) {
			sizes := map[string]int{
				"hello":    HeaderSize + helloSize(mode),
				"reply":    HeaderSize + replySize(mode),
				"confirmI": Overhead + confirmSize,
			}
			if mode.psk() {
				sizes["confirmR"] = Overhead + confirmSize
			}
			for name, size := range sizes {
				// Every header and short frame byte, then a stride through
				// keys and ciphertexts, then the tail.
				var positions []int
				for i := 0; i < size; i++ {
					if i < 64 || i%37 == 0 || i >= size-40 {
						positions = append(positions, i)
					}
				}
				for _, i := range positions {
					var tp tamper
					switch name {
					case "hello":
						tp.hello = flip(i)
					case "reply":
						tp.reply = flip(i)
					case "confirmI":
						tp.confirmI = flip(i)
					case "confirmR":
						tp.confirmR = flip(i)
					}
					if _, _, _, err := run(f.initiator(t, mode), f.responder(t, mode), tp); err == nil {
						t.Fatalf("%s flip at byte %d completed the handshake", name, i)
					}
				}
			}
		})
	}
}

func TestDeviceAlerts(t *testing.T) {
	f := newFixture(t)
	t.Run("unpaired", func(t *testing.T) {
		cfg := f.nodeConfig()
		cfg.Devices = 0
		r, _ := NewNodeResponder(cfg)
		_, err := r.ReadHello(f.initiator(t, ModeDevice).Hello())
		wantAlert(t, err, AlertUnpaired)
	})
	t.Run("unknown device", func(t *testing.T) {
		other, err := NewDeviceInitiator(mustKey(t), f.node.PublicKey())
		if err != nil {
			t.Fatal(err)
		}
		r := f.responder(t, ModeDevice)
		_, err = r.ReadHello(other.Hello())
		wantAlert(t, err, AlertUnknownDevice)
		if r.DeviceID() != "" {
			t.Fatal("unknown device ID reported")
		}
	})
	t.Run("lookup returns another key", func(t *testing.T) {
		cfg := f.nodeConfig()
		cfg.LookupDevice = func(string) (*PublicKey, bool) { return mustKey(t).PublicKey(), true }
		r, _ := NewNodeResponder(cfg)
		_, err := r.ReadHello(f.initiator(t, ModeDevice).Hello())
		wantAlert(t, err, AlertUnknownDevice)
	})
	t.Run("nil lookup", func(t *testing.T) {
		r, _ := NewNodeResponder(NodeConfig{Key: f.node, Devices: 1})
		_, err := r.ReadHello(f.initiator(t, ModeDevice).Hello())
		wantAlert(t, err, AlertUnknownDevice)
	})
	t.Run("node key changed", func(t *testing.T) {
		// The browser pinned the old key. The node has a new one.
		r, _ := NewNodeResponder(NodeConfig{Key: mustKey(t), Devices: 1, LookupDevice: f.nodeConfig().LookupDevice})
		_, err := r.ReadHello(f.initiator(t, ModeDevice).Hello())
		wantAlert(t, err, AlertNodeKey)
	})
	t.Run("node key checked before devices", func(t *testing.T) {
		r, _ := NewNodeResponder(NodeConfig{Key: mustKey(t)})
		_, err := r.ReadHello(f.initiator(t, ModeDevice).Hello())
		wantAlert(t, err, AlertNodeKey)
	})
	t.Run("sealed id tampered", func(t *testing.T) {
		hello := f.initiator(t, ModeDevice).Hello()
		hello[len(hello)-1] ^= 1
		_, err := f.responder(t, ModeDevice).ReadHello(hello)
		wantAlert(t, err, AlertUnknownDevice)
	})
	t.Run("bad confirm closes without alert", func(t *testing.T) {
		_, _, side, err := run(f.initiator(t, ModeDevice), f.responder(t, ModeDevice), tamper{confirmI: func(b []byte) []byte {
			b[len(b)-1] ^= 1
			return b
		}})
		if side != "responder confirm" || !errors.Is(err, ErrConfirm) {
			t.Fatalf("%s: %v", side, err)
		}
		if a, ok := AlertFor(err); ok {
			t.Fatalf("device confirm failure carries alert %s", a)
		}
	})
}

func TestControlAlerts(t *testing.T) {
	f := newFixture(t)
	r, _ := NewControlResponder(mustKey(t))
	_, err := r.ReadHello(f.initiator(t, ModeControl).Hello())
	wantAlert(t, err, AlertNodeKey)

	_, _, side, err := run(f.initiator(t, ModeControl), f.responder(t, ModeControl), tamper{confirmI: func(b []byte) []byte {
		b[HeaderSize] ^= 1
		return b
	}})
	if side != "responder confirm" || !errors.Is(err, ErrConfirm) {
		t.Fatalf("%s: %v", side, err)
	}
	if _, ok := AlertFor(err); ok {
		t.Fatal("control confirm failure carries an alert")
	}
}

func TestPairAlerts(t *testing.T) {
	f := newFixture(t)
	t.Run("wrong secret", func(t *testing.T) {
		wrong := f.code
		wrong.secret[0] ^= 1
		ini, err := NewPairInitiator(wrong)
		if err != nil {
			t.Fatal(err)
		}
		r := f.responder(t, ModePair)
		reply, err := r.ReadHello(ini.Hello())
		if err != nil {
			t.Fatal(err)
		}
		if r.CodeID() != f.code.ID() {
			t.Fatalf("code ID %q", r.CodeID())
		}
		confirm, s, err := ini.ReadReply(reply)
		if err != nil || s != nil {
			t.Fatalf("initiator reply: %v", err)
		}
		_, _, err = r.ReadConfirm(confirm)
		wantAlert(t, err, AlertBadCode)
		if !errors.Is(err, ErrConfirm) {
			t.Fatalf("got %v", err)
		}
		// The initiator sees the alert as a hint.
		_, err = ini.ReadConfirm(AlertFrame(ChannelNode, AlertBadCode))
		var pa *PeerAlert
		if !errors.As(err, &pa) || pa.Alert != AlertBadCode || pa.Channel != ChannelNode {
			t.Fatalf("got %v", err)
		}
	})
	// decoy checks that a hello on a code ID that is not live gets a reply
	// like a live one and fails only at the confirm, as a wrong secret does.
	decoy := func(t *testing.T, r *Responder, code PairCode) {
		t.Helper()
		ini, _ := NewPairInitiator(code)
		defer ini.Close()
		reply, err := r.ReadHello(ini.Hello())
		if err != nil {
			t.Fatalf("decoy hello: %v", err)
		}
		if r.CodeID() != code.ID() {
			t.Fatalf("code ID %q", r.CodeID())
		}
		if len(reply) != HeaderSize+replySize(ModePair) {
			t.Fatalf("decoy reply is %d bytes, want %d", len(reply), HeaderSize+replySize(ModePair))
		}
		confirm, s, err := ini.ReadReply(reply)
		if err != nil || s != nil {
			t.Fatalf("initiator reply: %v", err)
		}
		_, _, err = r.ReadConfirm(confirm)
		wantAlert(t, err, AlertBadCode)
		if !errors.Is(err, ErrConfirm) {
			t.Fatalf("got %v", err)
		}
	}
	t.Run("unknown code", func(t *testing.T) {
		other, _ := GeneratePairCode()
		for other.ID() == f.code.ID() {
			other, _ = GeneratePairCode()
		}
		decoy(t, f.responder(t, ModePair), other)
	})
	t.Run("no pairing", func(t *testing.T) {
		r, _ := NewNodeResponder(NodeConfig{Key: f.node})
		decoy(t, r, f.code)
	})
	t.Run("lowercase code ID", func(t *testing.T) {
		hello := f.initiator(t, ModePair).Hello()
		// Digits 2 to 7 have no lowercase form, so set a letter.
		hello[HeaderSize+1] = 'a'
		_, err := f.responder(t, ModePair).ReadHello(hello)
		wantAlert(t, err, AlertHandshake)
	})
}

func TestHubAlerts(t *testing.T) {
	f := newFixture(t)
	psk, _ := HubPSK("another token")
	ini, _ := NewHubInitiator(psk)
	_, _, side, err := run(ini, f.responder(t, ModeHub), tamper{})
	if side != "responder confirm" {
		t.Fatalf("%s: %v", side, err)
	}
	wantAlert(t, err, AlertAuth)
}

func TestCrossModeAndChannel(t *testing.T) {
	f := newFixture(t)
	relabel := func(hello []byte, ch Channel) []byte {
		hello[1] = byte(ch)
		return hello
	}
	cases := []struct {
		name  string
		hello []byte
		resp  Mode
	}{
		{"hub hello to node", f.initiator(t, ModeHub).Hello(), ModeDevice},
		{"hub hello relabeled to node", relabel(f.initiator(t, ModeHub).Hello(), ChannelNode), ModeDevice},
		{"pair hello relabeled to hub", relabel(f.initiator(t, ModePair).Hello(), ChannelHub), ModeHub},
		{"device hello relabeled to control", relabel(f.initiator(t, ModeDevice).Hello(), ChannelControl), ModeControl},
		{"control hello relabeled to node", relabel(f.initiator(t, ModeControl).Hello(), ChannelNode), ModeDevice},
		{"device hello to hub", f.initiator(t, ModeDevice).Hello(), ModeHub},
		{"reply kind", func() []byte {
			h := f.initiator(t, ModeHub).Hello()
			h[2] = byte(KindReply)
			return h
		}(), ModeHub},
		{"mode byte zero", func() []byte {
			h := f.initiator(t, ModeHub).Hello()
			h[HeaderSize] = 0
			return h
		}(), ModeHub},
		{"stream channel", func() []byte {
			h := f.initiator(t, ModeHub).Hello()
			h[1] = byte(ChannelStream)
			return h
		}(), ModeHub},
		{"truncated", f.initiator(t, ModeDevice).Hello()[:HeaderSize+100], ModeDevice},
		{"extended", append(f.initiator(t, ModeHub).Hello(), 0), ModeHub},
	}
	for _, tc := range cases {
		_, err := f.responder(t, tc.resp).ReadHello(tc.hello)
		wantAlert(t, err, AlertHandshake)
	}

	// A reply of another mode fails on the initiator.
	pairResp := f.responder(t, ModePair)
	pairReply, err := pairResp.ReadHello(f.initiator(t, ModePair).Hello())
	if err != nil {
		t.Fatal(err)
	}
	for _, mode := range []Mode{ModeDevice, ModeHub, ModeControl} {
		if _, _, err := f.initiator(t, mode).ReadReply(pairReply); !errors.Is(err, ErrFrame) {
			t.Errorf("%s initiator took a pair reply: %v", mode, err)
		}
	}

	// A hub session frame never opens on channel N.
	hubI, _, _, err := run(f.initiator(t, ModeHub), f.responder(t, ModeHub), tamper{})
	if err != nil {
		t.Fatal(err)
	}
	_, nodeR, _, err := run(f.initiator(t, ModeDevice), f.responder(t, ModeDevice), tamper{})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := nodeR.Open(mustSeal(t, hubI, []byte("x"))); err == nil {
		t.Fatal("hub frame opened on the node channel")
	}
}

func TestHandshakeZeroX25519(t *testing.T) {
	f := newFixture(t)
	// ct_A with an all-zero X25519 part.
	hello := f.initiator(t, ModeDevice).Hello()
	ctX := HeaderSize + 1 + KeyIDSize + PublicKeySize + CiphertextSize - x25519Size
	clear(hello[ctX : ctX+x25519Size])
	_, err := f.responder(t, ModeDevice).ReadHello(hello)
	wantAlert(t, err, AlertHandshake)
	if !errors.Is(err, ErrCiphertext) {
		t.Fatalf("got %v", err)
	}

	// pk_E with an all-zero X25519 part.
	for _, mode := range allModes {
		hello := f.initiator(t, mode).Hello()
		start := HeaderSize + 1
		switch mode {
		case ModeDevice, ModeControl:
			start += KeyIDSize
		case ModePair:
			start += PairCodeIDLength
		}
		pkX := start + PublicKeySize - x25519Size
		clear(hello[pkX : pkX+x25519Size])
		_, err := f.responder(t, mode).ReadHello(hello)
		if mode == ModeDevice {
			// The sealed ID binds pk_E, so it fails first.
			wantAlert(t, err, AlertUnknownDevice)
			continue
		}
		wantAlert(t, err, AlertHandshake)
	}

	// ct_E with an all-zero X25519 part in the reply.
	ini := f.initiator(t, ModeHub)
	reply, err := f.responder(t, ModeHub).ReadHello(ini.Hello())
	if err != nil {
		t.Fatal(err)
	}
	clear(reply[len(reply)-x25519Size:])
	if _, _, err := ini.ReadReply(reply); !errors.Is(err, ErrCiphertext) {
		t.Fatalf("got %v", err)
	}
}

func TestHandshakeVersion(t *testing.T) {
	f := newFixture(t)
	hello := f.initiator(t, ModeHub).Hello()
	hello[0] = 1
	_, err := f.responder(t, ModeHub).ReadHello(hello)
	wantAlert(t, err, AlertVersion)
}

func TestHandshakeOrder(t *testing.T) {
	f := newFixture(t)
	r := f.responder(t, ModeDevice)
	if _, _, err := r.ReadConfirm(nil); !errors.Is(err, ErrState) {
		t.Fatalf("confirm before hello: %v", err)
	}
	ini := f.initiator(t, ModeDevice)
	if _, err := ini.ReadConfirm(nil); !errors.Is(err, ErrState) {
		t.Fatalf("initiator confirm in device mode: %v", err)
	}
	reply, err := r.ReadHello(ini.Hello())
	if err != nil {
		t.Fatal(err)
	}
	_, err = r.ReadHello(ini.Hello())
	wantAlert(t, err, AlertHandshake)
	if _, _, err := ini.ReadReply(reply); err != nil {
		t.Fatal(err)
	}
	if _, _, err := ini.ReadReply(reply); !errors.Is(err, ErrState) {
		t.Fatalf("second reply: %v", err)
	}

	// A failed step ends the handshake.
	ini = f.initiator(t, ModeHub)
	if _, _, err := ini.ReadReply([]byte{1}); err == nil {
		t.Fatal("garbage reply accepted")
	}
	if _, _, err := ini.ReadReply(nil); !errors.Is(err, ErrState) {
		t.Fatalf("reply after failure: %v", err)
	}
}

func TestInitiatorPeerAlert(t *testing.T) {
	f := newFixture(t)
	for _, mode := range allModes {
		_, _, err := f.initiator(t, mode).ReadReply(AlertFrame(mode.channel(), AlertBusy))
		var pa *PeerAlert
		if !errors.As(err, &pa) || pa.Alert != AlertBusy {
			t.Fatalf("%s: got %v", mode, err)
		}
		// An alert on another channel is just a wrong frame.
		other := ChannelHub
		if mode.channel() == ChannelHub {
			other = ChannelNode
		}
		_, _, err = f.initiator(t, mode).ReadReply(AlertFrame(other, AlertBusy))
		if errors.As(err, &pa) || !errors.Is(err, ErrFrame) {
			t.Fatalf("%s: alert on channel %s gave %v", mode, other, err)
		}
	}
}

func TestHandshakeConstructors(t *testing.T) {
	k := mustKey(t)
	if _, err := NewDeviceInitiator(nil, k.PublicKey()); err == nil {
		t.Error("device initiator without device key")
	}
	if _, err := NewDeviceInitiator(k, nil); err == nil {
		t.Error("device initiator without node key")
	}
	if _, err := NewControlInitiator(nil); err == nil {
		t.Error("control initiator without hub key")
	}
	if _, err := NewHubInitiator(make([]byte, 31)); err == nil {
		t.Error("hub initiator with short psk")
	}
	if _, err := NewPairInitiator(PairCode{}); err == nil {
		t.Error("pair initiator with zero code")
	}
	if _, err := NewNodeResponder(NodeConfig{}); err == nil {
		t.Error("node responder without key")
	}
	if _, err := NewHubResponder(nil); err == nil {
		t.Error("hub responder without psk")
	}
	if _, err := NewControlResponder(nil); err == nil {
		t.Error("control responder without key")
	}
	if _, err := HubPSK(""); err == nil {
		t.Error("empty auth token")
	}
}

func TestPairFailedCounts(t *testing.T) {
	f := newFixture(t)
	count := func(cfg NodeConfig) (NodeConfig, *[]string) {
		var got []string
		cfg.PairFailed = func(id string) { got = append(got, id) }
		return cfg, &got
	}
	t.Run("success does not count", func(t *testing.T) {
		cfg, got := count(f.nodeConfig())
		r, _ := NewNodeResponder(cfg)
		defer r.Close()
		ini := f.initiator(t, ModePair)
		defer ini.Close()
		reply, err := r.ReadHello(ini.Hello())
		if err != nil {
			t.Fatal(err)
		}
		confirm, _, err := ini.ReadReply(reply)
		if err != nil {
			t.Fatal(err)
		}
		if _, _, err := r.ReadConfirm(confirm); err != nil {
			t.Fatal(err)
		}
		r.Close()
		if len(*got) != 0 {
			t.Fatalf("counted %v", *got)
		}
	})
	t.Run("wrong secret counts once", func(t *testing.T) {
		cfg, got := count(f.nodeConfig())
		r, _ := NewNodeResponder(cfg)
		wrong := PairCode{id: f.code.ID()}
		ini, _ := NewPairInitiator(wrong)
		reply, err := r.ReadHello(ini.Hello())
		if err != nil {
			t.Fatal(err)
		}
		confirm, _, _ := ini.ReadReply(reply)
		_, _, err = r.ReadConfirm(confirm)
		wantAlert(t, err, AlertBadCode)
		r.Close()
		if len(*got) != 1 || (*got)[0] != f.code.ID() {
			t.Fatalf("counted %v", *got)
		}
	})
	t.Run("abandoned counts on Close", func(t *testing.T) {
		cfg, got := count(f.nodeConfig())
		r, _ := NewNodeResponder(cfg)
		if _, err := r.ReadHello(f.initiator(t, ModePair).Hello()); err != nil {
			t.Fatal(err)
		}
		r.Close()
		r.Close()
		if len(*got) != 1 {
			t.Fatalf("counted %v", *got)
		}
	})
	t.Run("unknown code does not count", func(t *testing.T) {
		cfg, got := count(f.nodeConfig())
		cfg.LookupCode = func(string) ([]byte, error) { return nil, errors.New("gone") }
		r, _ := NewNodeResponder(cfg)
		ini := f.initiator(t, ModePair)
		defer ini.Close()
		reply, err := r.ReadHello(ini.Hello())
		if err != nil {
			t.Fatal(err)
		}
		confirm, _, _ := ini.ReadReply(reply)
		_, _, err = r.ReadConfirm(confirm)
		wantAlert(t, err, AlertBadCode)
		r.Close()
		if len(*got) != 0 {
			t.Fatalf("counted %v", *got)
		}
	})
	t.Run("abandoned unknown code does not count", func(t *testing.T) {
		cfg, got := count(f.nodeConfig())
		cfg.LookupCode = func(string) ([]byte, error) { return nil, errors.New("gone") }
		r, _ := NewNodeResponder(cfg)
		if _, err := r.ReadHello(f.initiator(t, ModePair).Hello()); err != nil {
			t.Fatal(err)
		}
		r.Close()
		if len(*got) != 0 {
			t.Fatalf("counted %v", *got)
		}
	})
	t.Run("device hellos never count", func(t *testing.T) {
		cfg, got := count(f.nodeConfig())
		r, _ := NewNodeResponder(cfg)
		if _, err := r.ReadHello(f.initiator(t, ModeDevice).Hello()); err != nil {
			t.Fatal(err)
		}
		r.Close()
		if len(*got) != 0 {
			t.Fatalf("counted %v", *got)
		}
	})
}
