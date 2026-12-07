package seal

import (
	"crypto/aes"
	"crypto/cipher"
	"crypto/hkdf"
	"crypto/hmac"
	"crypto/sha256"
)

// protocolLabel starts every transcript and the device ID salt.
const protocolLabel = "tmuxde-seal-v2"

// HKDF labels and salts. The spec fixes them byte for byte.
const (
	labelDeviceID  = "tmuxde v2 device id"
	labelC2S       = "tmuxde v2 c2s"
	labelS2C       = "tmuxde v2 s2c"
	labelConfirmI  = "tmuxde v2 confirm i"
	labelConfirmR  = "tmuxde v2 confirm r"
	labelExporter  = "tmuxde v2 exporter"
	labelKey       = "tmuxde v2 key"
	labelIV        = "tmuxde v2 iv"
	labelKeyUpdate = "tmuxde v2 ku"
	labelStream    = "tmuxde v2 stream "
	labelFile      = "tmuxde v2 file"
	saltPairPSK    = "tmuxde v2 pair psk"
	saltHubPSK     = "tmuxde v2 hub psk"
	prefixDeviceID = "tmuxde-v2 device"
)

// secretSize is the size of every derived secret and key.
const secretSize = 32

// ivSize is the AES-GCM nonce size.
const ivSize = 12

// extract is HKDF-Extract with SHA-256. It fails only for inputs this
// package never passes, so a failure is a bug.
func extract(salt, ikm []byte) []byte {
	prk, err := hkdf.Extract(sha256.New, ikm, salt)
	if err != nil {
		panic("seal: hkdf extract: " + err.Error())
	}
	return prk
}

// expand is HKDF-Expand with SHA-256. Lengths here are at most 32 bytes
// and keys are 32 bytes, so a failure is a bug.
func expand(prk []byte, label string, length int) []byte {
	out, err := hkdf.Expand(sha256.New, prk, label, length)
	if err != nil {
		panic("seal: hkdf expand: " + err.Error())
	}
	return out
}

// mac is HMAC-SHA256.
func mac(key, data []byte) []byte {
	h := hmac.New(sha256.New, key)
	h.Write(data)
	return h.Sum(nil)
}

// hashParts is SHA-256 over the concatenated parts.
func hashParts(parts ...[]byte) []byte {
	h := sha256.New()
	for _, p := range parts {
		h.Write(p)
	}
	return h.Sum(nil)
}

// concat joins parts into a new slice.
func concat(parts ...[]byte) []byte {
	n := 0
	for _, p := range parts {
		n += len(p)
	}
	out := make([]byte, 0, n)
	for _, p := range parts {
		out = append(out, p...)
	}
	return out
}

func newGCM(key []byte) (cipher.AEAD, error) {
	block, err := aes.NewCipher(key)
	if err != nil {
		return nil, err
	}
	return cipher.NewGCM(block)
}

// clearAll zeroes every slice.
func clearAll(parts ...[]byte) {
	for _, p := range parts {
		clear(p)
	}
}
