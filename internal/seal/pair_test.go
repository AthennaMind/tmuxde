package seal

import (
	"bytes"
	"crypto/hkdf"
	"crypto/sha256"
	"errors"
	"fmt"
	"strings"
	"testing"
)

func TestPairCodeRoundTrip(t *testing.T) {
	for range 50 {
		c, err := GeneratePairCode()
		if err != nil {
			t.Fatal(err)
		}
		text := c.Text()
		if len(text) != 35 || strings.Count(text, "-") != 5 || !strings.HasPrefix(text, c.ID()) {
			t.Fatalf("code text %q", text)
		}
		raw := strings.ReplaceAll(text, "-", "")
		for _, input := range []string{
			text,
			raw,
			strings.ToLower(text),
			strings.ReplaceAll(text, "-", " "),
			" " + strings.ToLower(raw[:7]) + "-" + raw[7:] + " ",
		} {
			back, err := ParsePairCode(input)
			if err != nil {
				t.Fatalf("ParsePairCode(%q): %v", input, err)
			}
			if back.ID() != c.ID() || !bytes.Equal(back.PSK(), c.PSK()) {
				t.Fatalf("ParsePairCode(%q) changed the code", input)
			}
		}
	}
}

func TestPairCodeErrors(t *testing.T) {
	c, err := GeneratePairCode()
	if err != nil {
		t.Fatal(err)
	}
	raw := strings.ReplaceAll(c.Text(), "-", "")
	// The last character carries 2 trailing bits. Base32 "A" has none set.
	last := raw[len(raw)-1]
	withBits := raw[:len(raw)-1] + string(base32Alphabet[(strings.IndexByte(base32Alphabet, last)|1)])
	for name, input := range map[string]string{
		"empty":         "",
		"short":         raw[:29],
		"long":          raw + "A",
		"digit one":     "1" + raw[1:],
		"digit zero":    raw[:10] + "0" + raw[11:],
		"padding":       raw[:29] + "=",
		"tab":           raw[:10] + "\t" + raw[10:],
		"underscore":    raw[:10] + "_" + raw[11:],
		"non ascii":     raw[:29] + "É",
		"trailing bits": withBits,
	} {
		if _, err := ParsePairCode(input); !errors.Is(err, ErrPairCode) {
			t.Errorf("%s: ParsePairCode(%q) = %v", name, input, err)
		}
	}
}

func TestPairPSK(t *testing.T) {
	c, err := ParsePairCode("ABCDE-AAAAA-AAAAA-AAAAA-AAAAA-AAAAA")
	if err != nil {
		t.Fatal(err)
	}
	if c.ID() != "ABCD" || c.secret != [PairSecretSize]byte{0x20} {
		t.Fatalf("parsed %q %x", c.ID(), c.secret)
	}
	want, err := hkdf.Key(sha256.New, c.secret[:], []byte("tmuxde v2 pair psk"), "ABCD", 32)
	if err != nil {
		t.Fatal(err)
	}
	if !bytes.Equal(c.PSK(), want) {
		t.Fatal("psk_pair does not match the spec")
	}
	other := c
	other.id = "ABCE"
	if bytes.Equal(other.PSK(), c.PSK()) {
		t.Fatal("code ID is not bound into the psk")
	}
	for _, format := range []string{"%v", "%+v", "%#v", "%s"} {
		if out := fmt.Sprintf(format, c); strings.Contains(out, "EAAAA") || !strings.Contains(out, "ABCD") {
			t.Errorf("%s printed %q", format, out)
		}
	}
}

func TestHubPSK(t *testing.T) {
	psk, err := HubPSK("token")
	if err != nil {
		t.Fatal(err)
	}
	want, _ := hkdf.Key(sha256.New, []byte("token"), []byte("tmuxde v2 hub psk"), "", 32)
	if !bytes.Equal(psk, want) {
		t.Fatal("psk_hub does not match the spec")
	}
	other, _ := HubPSK("token2")
	if bytes.Equal(psk, other) {
		t.Fatal("tokens collide")
	}
}
