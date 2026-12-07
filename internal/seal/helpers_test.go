package seal

import (
	"crypto/ecdh"
	"crypto/mlkem/mlkemtest"
	"crypto/sha3"
	"encoding/hex"
	"encoding/json"
	"errors"
	"testing"
)

// hexBytes is a byte string written as lowercase hex in vector files.
type hexBytes []byte

func (h hexBytes) MarshalJSON() ([]byte, error) { return json.Marshal(hex.EncodeToString(h)) }

func (h *hexBytes) UnmarshalJSON(data []byte) error {
	var s string
	if err := json.Unmarshal(data, &s); err != nil {
		return err
	}
	b, err := hex.DecodeString(s)
	if err != nil {
		return err
	}
	*h = b
	return nil
}

// detBytes returns n bytes that depend only on label.
func detBytes(label string, n int) []byte {
	h := sha3.NewSHAKE256()
	h.Write([]byte("tmuxde seal test " + label))
	out := make([]byte, n)
	h.Read(out)
	return out
}

// keySeed is a hybrid private key as its two secrets.
type keySeed struct {
	// MLKEMSeed is the 64 byte ML-KEM-768 seed d ‖ z.
	MLKEMSeed hexBytes `json:"mlkemSeed"`
	// X25519Secret is the raw 32 byte X25519 secret, before clamping.
	X25519Secret hexBytes `json:"x25519Secret"`
}

func detKeySeed(label string) keySeed {
	return keySeed{MLKEMSeed: detBytes(label+" mlkem", MLKEMSeedSize), X25519Secret: detBytes(label+" x25519", X25519SecretSize)}
}

func (k keySeed) key(t testing.TB) *PrivateKey {
	t.Helper()
	priv, err := NewPrivateKey(k.X25519Secret, k.MLKEMSeed)
	if err != nil {
		t.Fatal(err)
	}
	return priv
}

// encapsSeed is the randomness of one encapsulation, X-Wing eseed split
// in halves.
type encapsSeed struct {
	// MLKEMRandom is the 32 byte ML-KEM message m, eseed[0:32].
	MLKEMRandom hexBytes `json:"mlkemRandom"`
	// X25519Secret is the ephemeral X25519 secret, eseed[32:64]. Its
	// public key is ct_X.
	X25519Secret hexBytes `json:"x25519Secret"`
}

func detEncapsSeed(label string) encapsSeed {
	return encapsSeed{MLKEMRandom: detBytes(label+" m", 32), X25519Secret: detBytes(label+" e", 32)}
}

// encapsulateDerand is X-Wing EncapsulateDerand.
func encapsulateDerand(pk *PublicKey, mlkemRandom, x25519Secret []byte) (ss, ct []byte, err error) {
	ssM, ctM, err := mlkemtest.Encapsulate768(pk.m, mlkemRandom)
	if err != nil {
		return nil, nil, err
	}
	e, err := ecdh.X25519().NewPrivateKey(x25519Secret)
	if err != nil {
		return nil, nil, err
	}
	return pk.encapsulateWith(ssM, ctM, e)
}

// scriptEntropy replays fixed ephemeral keys and encapsulations in order.
type scriptEntropy struct {
	keys   []*PrivateKey
	encaps []encapsSeed
}

func (s *scriptEntropy) generateKey() (*PrivateKey, error) {
	if len(s.keys) == 0 {
		return nil, errors.New("script: no key left")
	}
	k := s.keys[0]
	s.keys = s.keys[1:]
	return k, nil
}

func (s *scriptEntropy) encapsulate(pk *PublicKey) ([]byte, []byte, error) {
	if len(s.encaps) == 0 {
		return nil, nil, errors.New("script: no encapsulation left")
	}
	e := s.encaps[0]
	s.encaps = s.encaps[1:]
	return encapsulateDerand(pk, e.MLKEMRandom, e.X25519Secret)
}

// skipTo moves a direction to seq as if every earlier frame had passed.
// Only forward moves are valid.
func (d *direction) skipTo(seq uint64) {
	d.mu.Lock()
	defer d.mu.Unlock()
	d.seq = seq
}

// jumpTo moves a fresh direction to seq without deriving the epochs in
// between. The current secret stands in for ts_e. Both ends must jump the
// same way. It keeps limit tests fast.
func (d *direction) jumpTo(seq uint64) {
	d.mu.Lock()
	defer d.mu.Unlock()
	d.seq = seq
	d.epoch = seq >> epochBits
	d.aead = nil
}

func mustKey(t testing.TB) *PrivateKey {
	t.Helper()
	k, err := GenerateKey()
	if err != nil {
		t.Fatal(err)
	}
	return k
}

// wantAlert fails unless err carries alert.
func wantAlert(t testing.TB, err error, alert Alert) {
	t.Helper()
	if err == nil {
		t.Fatalf("got no error, want alert %s", alert)
	}
	got, ok := AlertFor(err)
	if !ok || got != alert {
		t.Fatalf("got %v (alert %s, %v), want alert %s", err, got, ok, alert)
	}
}
