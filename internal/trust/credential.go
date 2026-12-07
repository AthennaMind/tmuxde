package trust

import (
	"encoding/base64"
	"encoding/hex"
	"errors"
	"strings"

	"tmuxde/internal/seal"
)

// CredentialPrefix starts every agent credential line. The digit is the
// credential format version.
const CredentialPrefix = "tmuxde1."

// AgentTokenLength is the length of an agent token: 32 random bytes as
// lower case hex.
const AgentTokenLength = 64

// Credential errors.
var (
	// ErrOldCredential reports a bare agent token from a release before
	// wire version 2. It lacks the hub key, so the server must reissue it.
	ErrOldCredential = errors.New("trust: old agent token without a hub key")
	// ErrCredential reports a line that is not an agent credential.
	ErrCredential = errors.New("trust: malformed agent credential")
)

var credentialKey = base64.RawURLEncoding

// FormatCredential returns the agent credential line
// tmuxde1.<agent token>.<base64url of the hub public key>, without
// padding. It works as file content and as TMUXDE_AGENT_TOKEN.
func FormatCredential(token string, hub *seal.PublicKey) string {
	return CredentialPrefix + token + "." + credentialKey.EncodeToString(hub.Bytes())
}

// ParseCredential splits a credential line into the agent token and the
// hub key the agent pins. Surrounding white space is ignored. A bare
// token from an older release gives ErrOldCredential.
func ParseCredential(line string) (token string, hub *seal.PublicKey, err error) {
	line = strings.TrimSpace(line)
	rest, ok := strings.CutPrefix(line, CredentialPrefix)
	if !ok {
		if len(line) >= 32 && isHex(line) {
			return "", nil, ErrOldCredential
		}
		return "", nil, ErrCredential
	}
	token, key, ok := strings.Cut(rest, ".")
	if !ok || len(token) != AgentTokenLength || !isHex(token) {
		return "", nil, ErrCredential
	}
	raw, err := credentialKey.DecodeString(key)
	if err != nil || len(raw) != seal.PublicKeySize {
		return "", nil, ErrCredential
	}
	hub, err = seal.ParsePublicKey(raw)
	if err != nil {
		return "", nil, ErrCredential
	}
	return token, hub, nil
}

// isHex reports whether s is lower case hex, the form tokens are made in.
func isHex(s string) bool {
	if _, err := hex.DecodeString(s); err != nil {
		return false
	}
	return strings.ToLower(s) == s
}
