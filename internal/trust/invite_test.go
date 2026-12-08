package trust

import (
	"bytes"
	"errors"
	"io/fs"
	"os"
	"testing"
)

func invitePSK(b byte) []byte { return bytes.Repeat([]byte{b}, pskSize) }

func TestAddInvite(t *testing.T) {
	s, c := newStore(t)
	psk := invitePSK(7)
	p, err := s.AddInvite("AB2C", psk, "invite from device 00")
	if err != nil {
		t.Fatal(err)
	}
	if want := c.now().Add(PairingTTL); p.CodeID != "AB2C" || !p.Expires.Equal(want) || p.Creator != "invite from device 00" || p.Attempts != 0 {
		t.Fatalf("AddInvite = %+v", p)
	}
	// The returned PSK is a copy.
	p.PSK[0] ^= 1
	got, err := reopen(t, s).LookupPairing("AB2C")
	if err != nil {
		t.Fatal(err)
	}
	if !bytes.Equal(got.PSK, psk) {
		t.Fatal("stored PSK differs")
	}

	// The same invite again changes nothing.
	c.advance(PairingTTL / 2)
	again, err := s.AddInvite("AB2C", psk, "invite from device 00")
	if err != nil || !again.Expires.Equal(p.Expires) {
		t.Fatalf("repeat = %+v, %v", again, err)
	}
	// Another PSK under the same ID is refused.
	if _, err := s.AddInvite("AB2C", invitePSK(8), "invite from device 00"); !errors.Is(err, ErrCodeInUse) {
		t.Fatalf("other PSK: %v", err)
	}

	// It burns and expires like any code.
	if err := s.BurnPairing("AB2C"); err != nil {
		t.Fatal(err)
	}
	if _, err := s.LookupPairing("AB2C"); !errors.Is(err, ErrBadCode) {
		t.Fatalf("burned invite: %v", err)
	}
	if _, err := s.AddInvite("XY7Z", psk, "invite from device 00"); err != nil {
		t.Fatal(err)
	}
	c.advance(PairingTTL)
	if _, err := s.LookupPairing("XY7Z"); !errors.Is(err, ErrBadCode) {
		t.Fatalf("expired invite: %v", err)
	}
}

func TestAddInviteSpentCode(t *testing.T) {
	s, _ := newStore(t)
	psk := invitePSK(3)
	if _, err := s.AddInvite("AB2C", psk, "invite"); err != nil {
		t.Fatal(err)
	}
	for range MaxAttempts - 1 {
		if _, err := s.FailPairing("AB2C"); err != nil {
			t.Fatal(err)
		}
	}
	// A retry of the invite does not reset the attempts.
	p, err := s.AddInvite("AB2C", psk, "invite")
	if err != nil || p.Attempts != MaxAttempts-1 {
		t.Fatalf("retry = %+v, %v", p, err)
	}
	if burned, err := s.FailPairing("AB2C"); err != nil || !burned {
		t.Fatalf("last failure: %v, %v", burned, err)
	}
	// Burned, so a new invite may take the ID.
	if _, err := s.AddInvite("AB2C", psk, "invite"); err != nil {
		t.Fatal(err)
	}
}

func TestAddInviteRefuses(t *testing.T) {
	s, _ := newStore(t)
	for name, tc := range map[string]struct {
		id      string
		psk     []byte
		creator string
	}{
		"lowercase ID": {"ab2c", invitePSK(1), "invite"},
		"short ID":     {"AB2", invitePSK(1), "invite"},
		"digit 1":      {"AB1C", invitePSK(1), "invite"},
		"short PSK":    {"AB2C", invitePSK(1)[:31], "invite"},
		"no creator":   {"AB2C", invitePSK(1), ""},
		"bad creator":  {"AB2C", invitePSK(1), "a\nb"},
	} {
		if _, err := s.AddInvite(tc.id, tc.psk, tc.creator); err == nil {
			t.Errorf("%s: accepted", name)
		}
	}
	if _, err := os.Stat(s.Dir()); !errors.Is(err, fs.ErrNotExist) {
		t.Fatalf("refused invites created the config dir: %v", err)
	}
}

func TestAddInviteLimits(t *testing.T) {
	t.Run("active codes", func(t *testing.T) {
		s, _ := newStore(t)
		for range MaxActiveCodes {
			if _, err := s.CreatePairing("cli"); err != nil {
				t.Fatal(err)
			}
		}
		if _, err := s.AddInvite("AB2C", invitePSK(1), "invite"); !errors.Is(err, ErrBusy) {
			t.Fatalf("invite past MaxActiveCodes: %v", err)
		}
	})
	// Invites from paired devices leave the last slot to tmuxde pair.
	t.Run("active codes keep one for the CLI", func(t *testing.T) {
		s, _ := newStore(t)
		for range MaxActiveCodes - 2 {
			if _, err := s.CreatePairing("device 1"); err != nil {
				t.Fatal(err)
			}
		}
		if _, err := s.AddInvite("AB2C", invitePSK(1), "invite"); err != nil {
			t.Fatalf("invite in the last device slot: %v", err)
		}
		if _, err := s.AddInvite("AB2D", invitePSK(2), "invite"); !errors.Is(err, ErrBusy) {
			t.Fatalf("invite took the CLI slot: %v", err)
		}
		// The same invite again is no new code, so it still answers.
		if _, err := s.AddInvite("AB2C", invitePSK(1), "invite"); err != nil {
			t.Fatalf("invite retry: %v", err)
		}
		if _, err := s.CreatePairing(CLICreator); err != nil {
			t.Fatalf("CLI code: %v", err)
		}
	})
	t.Run("created per window", func(t *testing.T) {
		s, c := newStore(t)
		for range MaxCreated {
			code, err := s.CreatePairing("cli")
			if err != nil {
				t.Fatal(err)
			}
			if err := s.BurnPairing(code.ID); err != nil {
				t.Fatal(err)
			}
		}
		if _, err := s.AddInvite("AB2C", invitePSK(1), "invite"); !errors.Is(err, ErrBusy) {
			t.Fatalf("invite past MaxCreated: %v", err)
		}
		c.advance(RateWindow)
		if _, err := s.AddInvite("AB2C", invitePSK(1), "invite"); err != nil {
			t.Fatalf("new window: %v", err)
		}
		// Invites count against the window too.
		if _, err := s.CreatePairing("cli"); err != nil {
			t.Fatal(err)
		}
	})
}
