package seal

import (
	"bytes"
	"testing"
)

func TestOpenRawKeepsZeros(t *testing.T) {
	ini, resp := sessionPair(0)
	chunk := []byte{0x1f, 0x8b, 0, 0, 0}
	got, err := resp.OpenRaw(mustSeal(t, ini, chunk))
	if err != nil || !bytes.Equal(got, chunk) {
		t.Fatalf("OpenRaw = %x, %v", got, err)
	}
	// Both openers share one sequence.
	if got := mustOpen(t, resp, mustSeal(t, ini, chunk)); !bytes.Equal(got, chunk[:2]) {
		t.Fatalf("Open = %x", got)
	}
	frame := mustSeal(t, ini, chunk)
	frame[len(frame)-1] ^= 1
	if _, err := resp.OpenRaw(frame); err == nil {
		t.Fatal("tampered frame opened")
	}
}
