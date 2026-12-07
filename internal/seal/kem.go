package seal

import (
	"bytes"
	"crypto/ecdh"
	"crypto/mlkem"
	"crypto/rand"
	"crypto/sha256"
	"crypto/sha3"
	"crypto/subtle"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"strings"
)

// Hybrid KEM sizes.
const (
	x25519Size = 32
	// PublicKeySize is pk_M ‖ pk_X.
	PublicKeySize = mlkem.EncapsulationKeySize768 + x25519Size
	// CiphertextSize is ct_M ‖ ct_X.
	CiphertextSize = mlkem.CiphertextSize768 + x25519Size
	// SharedSecretSize is the X-Wing shared secret size.
	SharedSecretSize = 32
	// MLKEMSeedSize is the ML-KEM-768 seed d ‖ z.
	MLKEMSeedSize = mlkem.SeedSize
	// X25519SecretSize is the raw X25519 secret.
	X25519SecretSize = x25519Size
	// FingerprintSize is fp(pk) = SHA-256(pk).
	FingerprintSize = sha256.Size
	// KeyIDSize is kid(pk) = fp(pk)[0:8].
	KeyIDSize = 8
	// DeviceIDSize is the raw device ID. Its text form is hex.
	DeviceIDSize = 16
)

// xwingLabel is the X-Wing combiner label, ASCII "\./" then "/^\".
var xwingLabel = []byte{0x5c, 0x2e, 0x2f, 0x2f, 0x5e, 0x5c}

// ErrKey reports an invalid key or key file.
var ErrKey = errors.New("seal: invalid key")

// ErrCiphertext reports a KEM ciphertext that failed to decapsulate.
var ErrCiphertext = errors.New("seal: invalid ciphertext")

var errLowOrder = fmt.Errorf("%w: X25519 shared secret is all zero", ErrCiphertext)

// PublicKey is a hybrid public key, pk_M ‖ pk_X. It is immutable.
type PublicKey struct {
	m   *mlkem.EncapsulationKey768
	x   *ecdh.PublicKey
	raw []byte
}

// ParsePublicKey parses the 1216 byte wire form pk_M ‖ pk_X.
func ParsePublicKey(b []byte) (*PublicKey, error) {
	if len(b) != PublicKeySize {
		return nil, fmt.Errorf("%w: public key is %d bytes, want %d", ErrKey, len(b), PublicKeySize)
	}
	m, err := mlkem.NewEncapsulationKey768(b[:mlkem.EncapsulationKeySize768])
	if err != nil {
		return nil, fmt.Errorf("%w: %v", ErrKey, err)
	}
	x, err := ecdh.X25519().NewPublicKey(b[mlkem.EncapsulationKeySize768:])
	if err != nil {
		return nil, fmt.Errorf("%w: %v", ErrKey, err)
	}
	return &PublicKey{m: m, x: x, raw: bytes.Clone(b)}, nil
}

func newPublicKey(m *mlkem.EncapsulationKey768, x *ecdh.PublicKey) *PublicKey {
	return &PublicKey{m: m, x: x, raw: concat(m.Bytes(), x.Bytes())}
}

// Bytes returns a copy of the wire form pk_M ‖ pk_X.
func (pk *PublicKey) Bytes() []byte { return bytes.Clone(pk.raw) }

// Equal reports whether both keys have the same bytes.
func (pk *PublicKey) Equal(other *PublicKey) bool {
	return pk != nil && other != nil && bytes.Equal(pk.raw, other.raw)
}

// Fingerprint returns fp(pk) = SHA-256(pk).
func (pk *PublicKey) Fingerprint() [FingerprintSize]byte { return sha256.Sum256(pk.raw) }

// KeyID returns kid(pk) = fp(pk)[0:8].
func (pk *PublicKey) KeyID() [KeyIDSize]byte {
	fp := pk.Fingerprint()
	return [KeyIDSize]byte(fp[:KeyIDSize])
}

// DisplayFingerprint returns the first 16 bytes of fp(pk) as lowercase hex
// in space separated groups of 4 characters.
func (pk *PublicKey) DisplayFingerprint() string {
	fp := pk.Fingerprint()
	text := hex.EncodeToString(fp[:16])
	var b strings.Builder
	for i := 0; i < len(text); i += 4 {
		if i > 0 {
			b.WriteByte(' ')
		}
		b.WriteString(text[i : i+4])
	}
	return b.String()
}

func (pk *PublicKey) deviceID() [DeviceIDSize]byte {
	sum := hashParts([]byte(prefixDeviceID), pk.raw)
	return [DeviceIDSize]byte(sum[:DeviceIDSize])
}

// DeviceID returns the ID of a device key D: SHA-256("tmuxde-v2 device" ‖
// pk_D)[0:16] in lowercase hex.
func (pk *PublicKey) DeviceID() string {
	id := pk.deviceID()
	return hex.EncodeToString(id[:])
}

func (pk *PublicKey) String() string { return "seal.PublicKey(" + pk.DisplayFingerprint() + ")" }

// Encapsulate makes a fresh shared secret for pk. The ciphertext is
// ct_M ‖ ct_X. It fails when the X25519 output is all zero.
func (pk *PublicKey) Encapsulate() (sharedSecret, ciphertext []byte, err error) {
	ssM, ctM := pk.m.Encapsulate()
	e, err := ecdh.X25519().GenerateKey(rand.Reader)
	if err != nil {
		clear(ssM)
		return nil, nil, err
	}
	return pk.encapsulateWith(ssM, ctM, e)
}

// encapsulateWith finishes encapsulation from an ML-KEM result and an
// X25519 ephemeral key. Tests pass derandomized inputs here. It clears ssM.
func (pk *PublicKey) encapsulateWith(ssM, ctM []byte, e *ecdh.PrivateKey) (sharedSecret, ciphertext []byte, err error) {
	defer clear(ssM)
	ssX, err := x25519(e, pk.x)
	if err != nil {
		return nil, nil, err
	}
	defer clear(ssX)
	ctX := e.PublicKey().Bytes()
	return combine(ssM, ssX, ctX, pk.x.Bytes()), concat(ctM, ctX), nil
}

// PrivateKey is a hybrid private key: an X25519 secret and an ML-KEM-768
// seed. It never prints its secret parts.
type PrivateKey struct {
	m   *mlkem.DecapsulationKey768
	x   *ecdh.PrivateKey
	pub *PublicKey
}

// GenerateKey makes a new random key pair.
func GenerateKey() (*PrivateKey, error) {
	m, err := mlkem.GenerateKey768()
	if err != nil {
		return nil, err
	}
	x, err := ecdh.X25519().GenerateKey(rand.Reader)
	if err != nil {
		return nil, err
	}
	return newPrivateKey(m, x), nil
}

// NewPrivateKey builds a key from a 32 byte X25519 secret and a 64 byte
// ML-KEM-768 seed d ‖ z.
func NewPrivateKey(x25519Secret, mlkemSeed []byte) (*PrivateKey, error) {
	if len(x25519Secret) != X25519SecretSize || len(mlkemSeed) != MLKEMSeedSize {
		return nil, fmt.Errorf("%w: want %d byte X25519 secret and %d byte ML-KEM seed", ErrKey, X25519SecretSize, MLKEMSeedSize)
	}
	m, err := mlkem.NewDecapsulationKey768(mlkemSeed)
	if err != nil {
		return nil, fmt.Errorf("%w: %v", ErrKey, err)
	}
	x, err := ecdh.X25519().NewPrivateKey(x25519Secret)
	if err != nil {
		return nil, fmt.Errorf("%w: %v", ErrKey, err)
	}
	return newPrivateKey(m, x), nil
}

func newPrivateKey(m *mlkem.DecapsulationKey768, x *ecdh.PrivateKey) *PrivateKey {
	return &PrivateKey{m: m, x: x, pub: newPublicKey(m.EncapsulationKey(), x.PublicKey())}
}

// PublicKey returns the public half.
func (k *PrivateKey) PublicKey() *PublicKey { return k.pub }

// Decapsulate recovers the shared secret from a ct_M ‖ ct_X ciphertext.
// It fails on a wrong size or an all-zero X25519 output.
func (k *PrivateKey) Decapsulate(ciphertext []byte) ([]byte, error) {
	if len(ciphertext) != CiphertextSize {
		return nil, fmt.Errorf("%w: %d bytes, want %d", ErrCiphertext, len(ciphertext), CiphertextSize)
	}
	ctM := ciphertext[:mlkem.CiphertextSize768]
	ctX := ciphertext[mlkem.CiphertextSize768:]
	peer, err := ecdh.X25519().NewPublicKey(ctX)
	if err != nil {
		return nil, fmt.Errorf("%w: %v", ErrCiphertext, err)
	}
	ssM, err := k.m.Decapsulate(ctM)
	if err != nil {
		return nil, fmt.Errorf("%w: %v", ErrCiphertext, err)
	}
	defer clear(ssM)
	ssX, err := x25519(k.x, peer)
	if err != nil {
		return nil, err
	}
	defer clear(ssX)
	return combine(ssM, ssX, ctX, k.pub.x.Bytes()), nil
}

func (k *PrivateKey) String() string { return "seal.PrivateKey(" + k.pub.DisplayFingerprint() + ")" }

// GoString keeps %#v from printing secrets.
func (k *PrivateKey) GoString() string { return k.String() }

// privateKeyFile is the private key file: {"x25519":"<base64 32>",
// "mlkem":"<base64 64 seed>"}, standard base64 with padding.
type privateKeyFile struct {
	X25519 []byte `json:"x25519"`
	MLKEM  []byte `json:"mlkem"`
}

// MarshalPrivateKey encodes k as the private key file JSON. Write it with
// mode 0600.
func MarshalPrivateKey(k *PrivateKey) []byte {
	f := privateKeyFile{X25519: k.x.Bytes(), MLKEM: k.m.Bytes()}
	defer clearAll(f.X25519, f.MLKEM)
	data, err := json.Marshal(f)
	if err != nil {
		panic("seal: marshal private key: " + err.Error())
	}
	return data
}

// ParsePrivateKey decodes the private key file JSON. Unknown fields and
// trailing data are errors.
func ParsePrivateKey(data []byte) (*PrivateKey, error) {
	dec := json.NewDecoder(bytes.NewReader(data))
	dec.DisallowUnknownFields()
	var f privateKeyFile
	defer func() { clearAll(f.X25519, f.MLKEM) }()
	if err := dec.Decode(&f); err != nil {
		return nil, fmt.Errorf("%w: key file: %v", ErrKey, err)
	}
	if _, err := dec.Token(); err != io.EOF {
		return nil, fmt.Errorf("%w: key file has trailing data", ErrKey)
	}
	return NewPrivateKey(f.X25519, f.MLKEM)
}

// x25519 runs X25519 and rejects an all-zero output.
func x25519(priv *ecdh.PrivateKey, pub *ecdh.PublicKey) ([]byte, error) {
	ss, err := priv.ECDH(pub)
	if err != nil {
		return nil, errLowOrder
	}
	var zero [x25519Size]byte
	if subtle.ConstantTimeCompare(ss, zero[:]) == 1 {
		return nil, errLowOrder
	}
	return ss, nil
}

// combine is the X-Wing combiner:
// SHA3-256(ss_M ‖ ss_X ‖ ct_X ‖ pk_X ‖ 5c2e2f2f5e5c).
func combine(ssM, ssX, ctX, pkX []byte) []byte {
	h := sha3.New256()
	h.Write(ssM)
	h.Write(ssX)
	h.Write(ctX)
	h.Write(pkX)
	h.Write(xwingLabel)
	return h.Sum(nil)
}
