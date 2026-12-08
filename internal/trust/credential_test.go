package trust

import (
	"errors"
	"strings"
	"testing"

	"tmuxde/internal/seal"
)

func TestCredentialRoundTrip(t *testing.T) {
	key, err := seal.GenerateKey()
	if err != nil {
		t.Fatal(err)
	}
	token := strings.Repeat("0a", 32)
	line := FormatCredential(token, key.PublicKey())
	if !strings.HasPrefix(line, "tmuxde1."+token+".") || strings.ContainsAny(line, "=+/ \n") {
		t.Fatalf("credential line %q", line)
	}
	gotToken, hub, err := ParseCredential(" " + line + "\n")
	if err != nil || gotToken != token || !hub.Equal(key.PublicKey()) {
		t.Fatalf("ParseCredential = %q, %v, %v", gotToken, hub, err)
	}
}

func TestCredentialRejects(t *testing.T) {
	key, err := seal.GenerateKey()
	if err != nil {
		t.Fatal(err)
	}
	token := strings.Repeat("ab", 32)
	good := FormatCredential(token, key.PublicKey())
	encoded := strings.TrimPrefix(good, "tmuxde1."+token+".")
	for _, tt := range []struct {
		name, line string
		want       error
	}{
		{"old bare token", token, ErrOldCredential},
		{"old token with newline", token + "\n", ErrOldCredential},
		{"empty", "", ErrCredential},
		{"other text", "not a credential", ErrCredential},
		{"other version", "tmuxde2." + token + "." + encoded, ErrCredential},
		{"no key", "tmuxde1." + token, ErrCredential},
		{"empty key", "tmuxde1." + token + ".", ErrCredential},
		{"short token", "tmuxde1." + token[:62] + "." + encoded, ErrCredential},
		{"upper case token", "tmuxde1." + strings.ToUpper(token) + "." + encoded, ErrCredential},
		{"padded key", good + "==", ErrCredential},
		{"short key", good[:len(good)-4], ErrCredential},
		{"standard base64", strings.NewReplacer("-", "+", "_", "/").Replace(good), ErrCredential},
		{"extra part", good + ".x", ErrCredential},
		{"inner space", "tmuxde1." + token + ". " + encoded, ErrCredential},
	} {
		if tt.name == "standard base64" && !strings.ContainsAny(encoded, "-_") {
			continue
		}
		if _, _, err := ParseCredential(tt.line); !errors.Is(err, tt.want) {
			t.Errorf("%s: err = %v, want %v", tt.name, err, tt.want)
		}
	}
}
