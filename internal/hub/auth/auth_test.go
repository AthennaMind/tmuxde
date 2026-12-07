package auth

import "testing"

func TestTokenEqual(t *testing.T) {
	tests := []struct {
		name               string
		provided, expected string
		want               bool
	}{
		// auth.test.ts: "accepts an exactly-matching token".
		{"AcceptsExactMatch", "s3cret-token", "s3cret-token", true},
		// auth.test.ts: "rejects a wrong token of the same length".
		{"RejectsWrongSameLength", "s3cret-tokeX", "s3cret-token", false},
		// auth.test.ts: "rejects a wrong token of a different length".
		{"RejectsWrongShorter", "short", "s3cret-token", false},
		{"RejectsWrongLonger", "s3cret-token-and-then-some", "s3cret-token", false},
		// auth.test.ts: "rejects an empty provided token".
		{"RejectsEmptyProvided", "", "s3cret-token", false},
		// auth.test.ts: "handles both sides empty (degenerate) as equal".
		// Both digests are SHA-256 of "", so they match. Callers refuse an
		// empty expected token before they get here.
		{"BothEmptyEqual", "", "", true},
		// Tokens compare as bytes, not as normalised text.
		{"RejectsOtherNormalForm", "caf\u00e9", "cafe\u0301", false},
		{"AcceptsSameNonASCII", "caf\u00e9", "caf\u00e9", true},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			if got := TokenEqual(tt.provided, tt.expected); got != tt.want {
				t.Fatalf("TokenEqual(%q, %q) = %v, want %v", tt.provided, tt.expected, got, tt.want)
			}
		})
	}
}
