package trust

import (
	"bytes"
	"crypto/hkdf"
	"crypto/sha256"
	"encoding/base32"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"sync"
	"testing"
	"time"

	"tmuxde/internal/seal"
)

var codePattern = regexp.MustCompile(`^[A-Z2-7]{5}(-[A-Z2-7]{5}){5}$`)

// splitCode returns the code ID and the secret of a printed code.
func splitCode(t *testing.T, text string) (string, []byte) {
	t.Helper()
	plain := strings.ReplaceAll(text, "-", "")
	secret, err := base32.StdEncoding.WithPadding(base32.NoPadding).DecodeString(plain[4:])
	if err != nil {
		t.Fatal(err)
	}
	return plain[:4], secret
}

func TestCreatePairing(t *testing.T) {
	s, c := newStore(t)
	code, err := s.CreatePairing("cli")
	if err != nil {
		t.Fatal(err)
	}
	if !codePattern.MatchString(code.Text) {
		t.Fatalf("code %q does not match %s", code.Text, codePattern)
	}
	id, secret := splitCode(t, code.Text)
	if id != code.ID || len(secret) != 16 {
		t.Fatalf("code ID %q, secret %d bytes", id, len(secret))
	}
	if want := c.now().Add(PairingTTL); !code.Expires.Equal(want) {
		t.Errorf("Expires = %v, want %v", code.Expires, want)
	}

	p, err := reopen(t, s).LookupPairing(code.ID)
	if err != nil {
		t.Fatal(err)
	}
	want, err := hkdf.Key(sha256.New, secret, []byte("tmuxde v2 pair psk"), code.ID, 32)
	if err != nil {
		t.Fatal(err)
	}
	if !bytes.Equal(p.PSK, want) {
		t.Error("PSK is not psk_pair of the printed secret")
	}
	// The browser side parses what the user types.
	typed, err := seal.ParsePairCode(strings.ToLower(strings.ReplaceAll(code.Text, "-", " ")))
	if err != nil {
		t.Fatal(err)
	}
	if typed.ID() != code.ID || !bytes.Equal(typed.PSK(), p.PSK) {
		t.Error("typed code does not give the stored ID and PSK")
	}
	if p.CodeID != code.ID || p.Creator != "cli" || p.Attempts != 0 || !p.Expires.Equal(code.Expires) || !p.Created.Equal(c.now()) {
		t.Errorf("Pairing = %+v", p)
	}

	// pairing.json holds psk_pair, never the secret.
	raw, err := os.ReadFile(filepath.Join(s.Dir(), PairingFile))
	if err != nil {
		t.Fatal(err)
	}
	plain := strings.ReplaceAll(code.Text, "-", "")
	for _, leak := range [][]byte{secret, []byte(plain[4:]), []byte(code.Text)} {
		if bytes.Contains(raw, leak) {
			t.Fatalf("pairing.json holds the secret: %s", raw)
		}
	}
	if !bytes.Contains(raw, []byte(code.ID)) {
		t.Fatal("pairing.json lacks the code ID")
	}
}

func TestCreatePairingRefusesBadCreator(t *testing.T) {
	s, _ := newStore(t)
	for _, creator := range []string{"", strings.Repeat("a", maxByLen+1), "\xff", "a\nb"} {
		if _, err := s.CreatePairing(creator); err == nil {
			t.Errorf("CreatePairing(%q) accepted it", creator)
		}
	}
}

func TestPairingExpires(t *testing.T) {
	s, c := newStore(t)
	code, err := s.CreatePairing("cli")
	if err != nil {
		t.Fatal(err)
	}
	c.advance(PairingTTL - time.Second)
	if _, err := s.LookupPairing(code.ID); err != nil {
		t.Fatalf("one second before expiry: %v", err)
	}
	c.advance(time.Second)
	if _, err := s.LookupPairing(code.ID); err != ErrBadCode {
		t.Fatalf("at expiry: error = %v, want ErrBadCode", err)
	}
	if err := s.BurnPairing(code.ID); err != ErrBadCode {
		t.Fatalf("burn after expiry: error = %v, want ErrBadCode", err)
	}
	if n, err := s.PrunePairings(); err != nil || n != 0 {
		t.Fatalf("PrunePairings = %d, %v; the burn pruned it already", n, err)
	}
}

func TestPrunePairings(t *testing.T) {
	s, c := newStore(t)
	old, err := s.CreatePairing("cli")
	if err != nil {
		t.Fatal(err)
	}
	c.advance(5 * time.Minute)
	young, err := s.CreatePairing("cli")
	if err != nil {
		t.Fatal(err)
	}
	if n, err := s.PrunePairings(); err != nil || n != 0 {
		t.Fatalf("PrunePairings = %d, %v", n, err)
	}
	c.advance(5 * time.Minute)
	if n, err := s.PrunePairings(); err != nil || n != 1 {
		t.Fatalf("PrunePairings = %d, %v, want 1", n, err)
	}
	file, err := s.readPairing()
	if err != nil {
		t.Fatal(err)
	}
	if len(file.Codes) != 1 || file.Codes[0].CodeID != young.ID {
		t.Fatalf("codes = %+v, want only %s, not %s", file.Codes, young.ID, old.ID)
	}
}

func TestFailPairingBurnsAfterMaxAttempts(t *testing.T) {
	s, _ := newStore(t)
	code, err := s.CreatePairing("cli")
	if err != nil {
		t.Fatal(err)
	}
	for i := 1; i < MaxAttempts; i++ {
		burned, err := s.FailPairing(code.ID)
		if err != nil || burned {
			t.Fatalf("failure %d: burned %v, %v", i, burned, err)
		}
		p, err := s.LookupPairing(code.ID)
		if err != nil || p.Attempts != i {
			t.Fatalf("failure %d: Lookup = %+v, %v", i, p, err)
		}
	}
	burned, err := s.FailPairing(code.ID)
	if err != nil || !burned {
		t.Fatalf("last failure: burned %v, %v", burned, err)
	}
	if _, err := s.LookupPairing(code.ID); err != ErrBadCode {
		t.Fatalf("Lookup after burn: error = %v", err)
	}
	if err := s.BurnPairing(code.ID); err != ErrBadCode {
		t.Fatalf("BurnPairing after burn: error = %v", err)
	}
	// Unknown codes burn nothing.
	if burned, err := s.FailPairing("ZZZZ"); err != nil || burned {
		t.Fatalf("unknown code: burned %v, %v", burned, err)
	}
}

// Each code pairs one device. Of two racing pairings one wins.
func TestBurnPairingSingleUse(t *testing.T) {
	s, _ := newStore(t)
	code, err := s.CreatePairing("cli")
	if err != nil {
		t.Fatal(err)
	}
	other, err := s.CreatePairing("cli")
	if err != nil {
		t.Fatal(err)
	}
	const n = 8
	var wg sync.WaitGroup
	results := make(chan error, n)
	for range n {
		wg.Go(func() { results <- reopen(t, s).BurnPairing(code.ID) })
	}
	wg.Wait()
	close(results)
	wins := 0
	for err := range results {
		switch err {
		case nil:
			wins++
		case ErrBadCode:
		default:
			t.Fatal(err)
		}
	}
	if wins != 1 {
		t.Fatalf("%d burns succeeded, want 1", wins)
	}
	if _, err := s.LookupPairing(code.ID); err != ErrBadCode {
		t.Fatalf("Lookup after burn: error = %v", err)
	}
	if _, err := s.LookupPairing(other.ID); err != nil {
		t.Fatalf("the other code is gone: %v", err)
	}
}

func TestPairingRateLimits(t *testing.T) {
	t.Run("active codes", func(t *testing.T) {
		s, _ := newStore(t)
		for range MaxActiveCodes {
			if _, err := s.CreatePairing("cli"); err != nil {
				t.Fatal(err)
			}
		}
		code, err := s.CreatePairing("cli")
		if err != ErrBusy {
			t.Fatalf("code past MaxActiveCodes: %v, %v", code, err)
		}
	})

	t.Run("created per window", func(t *testing.T) {
		s, c := newStore(t)
		for i := range MaxCreated {
			code, err := s.CreatePairing("cli")
			if err != nil {
				t.Fatalf("code %d: %v", i, err)
			}
			if err := s.BurnPairing(code.ID); err != nil {
				t.Fatal(err)
			}
		}
		if _, err := s.CreatePairing("cli"); err != ErrBusy {
			t.Fatalf("code past MaxCreated: error = %v", err)
		}
		c.advance(RateWindow)
		if _, err := s.CreatePairing("cli"); err != nil {
			t.Fatalf("new window: %v", err)
		}
	})

	// Paired devices never take the last live code: tmuxde pair works.
	t.Run("active codes keep one for the CLI", func(t *testing.T) {
		s, _ := newStore(t)
		for i := range MaxActiveCodes - 1 {
			if _, err := s.CreatePairing("device 1"); err != nil {
				t.Fatalf("device code %d: %v", i, err)
			}
		}
		if _, err := s.CreatePairing("device 1"); err != ErrBusy {
			t.Fatalf("device took the last slot: %v", err)
		}
		if _, err := s.CreatePairing(CLICreator); err != nil {
			t.Fatalf("CLI code: %v", err)
		}
		if _, err := s.CreatePairing(CLICreator); err != ErrBusy {
			t.Fatalf("CLI code past MaxActiveCodes: %v", err)
		}
	})

	// The same holds for the window: devices stop one code short.
	t.Run("created per window keeps one for the CLI", func(t *testing.T) {
		s, _ := newStore(t)
		for i := range MaxCreated - 1 {
			code, err := s.CreatePairing("device 1")
			if err != nil {
				t.Fatalf("device code %d: %v", i, err)
			}
			if err := s.BurnPairing(code.ID); err != nil {
				t.Fatal(err)
			}
		}
		if _, err := s.CreatePairing("device 1"); err != ErrBusy {
			t.Fatalf("device took the last code of the window: %v", err)
		}
		if _, err := s.CreatePairing(CLICreator); err != nil {
			t.Fatalf("CLI code: %v", err)
		}
		if _, err := s.CreatePairing(CLICreator); err != ErrBusy {
			t.Fatalf("CLI code past MaxCreated: %v", err)
		}
	})

	// No node-wide failure limit: a flood of unknown code IDs never blocks
	// a live code and never writes pairing.json.
	t.Run("unknown failures block nothing", func(t *testing.T) {
		s, _ := newStore(t)
		code, err := s.CreatePairing("cli")
		if err != nil {
			t.Fatal(err)
		}
		path := filepath.Join(s.Dir(), PairingFile)
		before, err := os.Stat(path)
		if err != nil {
			t.Fatal(err)
		}
		for i := range 200 {
			if _, err := s.FailPairing("ZZZZ"); err != nil {
				t.Fatalf("failure %d: %v", i, err)
			}
		}
		after, err := os.Stat(path)
		if err != nil {
			t.Fatal(err)
		}
		if !os.SameFile(before, after) {
			t.Error("a failure on an unknown code rewrote pairing.json")
		}
		if p, err := s.LookupPairing(code.ID); err != nil || p.Attempts != 0 {
			t.Fatalf("live code after unknown failures: %+v, %v", p, err)
		}
	})
}

// Concurrent creators never share a code ID and never lose a code.
func TestCreatePairingConcurrent(t *testing.T) {
	s, _ := newStore(t)
	var wg sync.WaitGroup
	codes := make(chan Code, MaxActiveCodes)
	for range MaxActiveCodes {
		wg.Go(func() {
			code, err := reopen(t, s).CreatePairing("cli")
			if err != nil {
				t.Error(err)
				return
			}
			codes <- code
		})
	}
	wg.Wait()
	close(codes)
	seen := map[string]bool{}
	for code := range codes {
		if seen[code.ID] {
			t.Fatalf("code ID %s handed out twice", code.ID)
		}
		seen[code.ID] = true
		if _, err := s.LookupPairing(code.ID); err != nil {
			t.Fatalf("code %s lost: %v", code.ID, err)
		}
	}
	if len(seen) != MaxActiveCodes {
		t.Fatalf("%d codes, want %d", len(seen), MaxActiveCodes)
	}
}

func TestWindow(t *testing.T) {
	start := time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC)
	var w window
	for range 3 {
		w.add(start)
	}
	if !w.full(start.Add(RateWindow-time.Second), 3) {
		t.Error("window not full inside its time")
	}
	if w.full(start.Add(RateWindow), 3) {
		t.Error("window still full after its time")
	}
	// A clock that went back does not hold the limit forever.
	if w.full(start.Add(-time.Hour), 3) {
		t.Error("window full before its start")
	}
	w.add(start.Add(RateWindow))
	if w.Count != 1 {
		t.Errorf("Count = %d after a new window, want 1", w.Count)
	}
}
