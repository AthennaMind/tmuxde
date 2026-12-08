package seal

import (
	"bytes"
	"crypto/sha256"
	"crypto/sha3"
	"encoding/hex"
	"errors"
	"fmt"
	"strings"
	"testing"
)

// xwingKnownAnswer is a published X-Wing vector. pk and ct are pinned by
// SHA-256 to keep this file short. The full bytes land in xwing.json.
type xwingKnownAnswer struct {
	name     string
	seed     string // 32 byte X-Wing decapsulation key
	eseed    string // 64 bytes: ML-KEM m, then X25519 ephemeral secret
	pkSHA256 string
	ctSHA256 string
	ss       string
}

// xwingKnownAnswers come from draft-connolly-cfrg-xwing-kem-10 appendix C
// and from the MLKEM768-X25519 entries of Go crypto/hpke
// testdata/hpke-pq.json (skRm is the seed, ikmE the eseed, pkRm, enc and
// shared_secret the outputs). Both map to xwing.json fields:
// SHAKE256(seed, 96) gives mlkemSeed = [0:64] and x25519Secret = [64:96].
var xwingKnownAnswers = []xwingKnownAnswer{
	{
		name:     "draft-connolly-cfrg-xwing-kem-10 C 1",
		seed:     "7f9c2ba4e88f827d616045507605853ed73b8093f6efbc88eb1a6eacfa66ef26",
		eseed:    "3cb1eea988004b93103cfb0aeefd2a686e01fa4a58e8a3639ca8a1e3f9ae57e235b8cc873c23dc62b8d260169afa2f75ab916a58d974918835d25e6a435085b2",
		pkSHA256: "2e816deebcd76c5c80d0cd2d174478871658e8e2ff42bc9d4a6e486372e856bb",
		ctSHA256: "17cd532d657e44c897ca6583e548a5424fc70bf54f99515a4d2bcf99e3469f33",
		ss:       "d2df0522128f09dd8e2c92b1e905c793d8f57a54c3da25861f10bf4ca613e384",
	},
	{
		name:     "draft-connolly-cfrg-xwing-kem-10 C 2",
		seed:     "badfd6dfaac359a5efbb7bcc4b59d538df9a04302e10c8bc1cbf1a0b3a5120ea",
		eseed:    "17cda7cfad765f5623474d368ccca8af0007cd9f5e4c849f167a580b14aabdefaee7eef47cb0fca9767be1fda69419dfb927e9df07348b196691abaeb580b32d",
		pkSHA256: "c42ba5f8430d7d2c83739338203819f090e8303ce9c8b02107c272bfa5376916",
		ctSHA256: "1661ea86d608a1924ba30840cb0a65f13ae051e3aec9cf0f064efc0bc92f2154",
		ss:       "f2e86241c64d60f6649fbc6c5b7d17180b780a3f34355e64a85749949c45f150",
	},
	{
		name:     "draft-connolly-cfrg-xwing-kem-10 C 3",
		seed:     "ef58538b8d23f87732ea63b02b4fa0f4873360e2841928cd60dd4cee8cc0d4c9",
		eseed:    "22a96188d032675c8ac850933c7aff1533b94c834adbb69c6115bad4692d8619f90b0cdf8a7b9c264029ac185b70b83f2801f2f4b3f70c593ea3aeeb613a7f1b",
		pkSHA256: "6b080d6b84f095342092fa7a22423e58bd681397ad0ef00eac92bd254db4fa95",
		ctSHA256: "d3ca5578500344b5896cffc4fd740c9311946b82951df155e6fd86a7966b43c6",
		ss:       "953f7f4e8c5b5049bdc771d1dffada0dd961477d1a2ae0988baa7ea6898d893f",
	},
	{
		name:     "go crypto/hpke hpke-pq.json MLKEM768-X25519 1",
		seed:     "b3f98b03126a431ccecc62ae0f68e102c2d8e1cc7b21ba85d821d8e31761e0f8",
		eseed:    "a3a869097e0241158eca5dc6c9e695f9e0d2ee5db51c09c435aab69d56509a43d94ff76d7d47cf79ecf75394261236cec024bd849cc782e14f7f0738af83daed",
		pkSHA256: "120b60e0ae3c00c1c9def1c61aeb12de710bfa49646ae6f99a7e564b25ace493",
		ctSHA256: "3a7ef30fb815e75b7f0f16f5bab5c36250882d94ea0f776cc2241cdd3b36b480",
		ss:       "b90cf181d95351d1091569487caaf6c3434eeb181a2c4c04631980ce139afa67",
	},
	{
		name:     "go crypto/hpke hpke-pq.json MLKEM768-X25519 2",
		seed:     "977e67dd1cb3cbe7d2ba07816bd3d3d00f9b57a1c69426a628f4a1ca5ecb49fc",
		eseed:    "2c8f82e0c5ce6aa2ae57c5b99b57076c32ef7b3e18a24b82836bc98d9745c9d5113b4ca12df3c92f78b06c473dedd42822408ebcc3cf82838eb793c6272659ce",
		pkSHA256: "672edcd9fc7874e45fe644c88bdf42acda487160a407e592d7e39e08043ab641",
		ctSHA256: "3d1647ac189f29fafbd5eb1954e6fe7903d351ed2b9e251989fe539e053c7686",
		ss:       "123e5d533b9b848e8a99543aa042a9a28cbae017a3d7730c5b6adcb23dfbc27f",
	},
}

func mustHex(t testing.TB, s string) []byte {
	t.Helper()
	b, err := hex.DecodeString(s)
	if err != nil {
		t.Fatal(err)
	}
	return b
}

// expandXWingSeed is X-Wing expandDecapsulationKey: SHAKE256(seed, 96).
func expandXWingSeed(seed []byte) keySeed {
	h := sha3.NewSHAKE256()
	h.Write(seed)
	out := make([]byte, 96)
	h.Read(out)
	return keySeed{MLKEMSeed: out[:64], X25519Secret: out[64:]}
}

// knownAnswerVector checks one published vector and returns it in
// xwing.json form.
func knownAnswerVector(t testing.TB, ka xwingKnownAnswer) xwingVector {
	t.Helper()
	ks := expandXWingSeed(mustHex(t, ka.seed))
	eseed := mustHex(t, ka.eseed)
	v := xwingVector{
		Name:               ka.name,
		MLKEMSeed:          ks.MLKEMSeed,
		X25519Secret:       ks.X25519Secret,
		EncapsMLKEMRandom:  eseed[:32],
		EncapsX25519Secret: eseed[32:],
	}
	fillXWing(t, &v)
	if got := sha256.Sum256(v.PublicKey); hex.EncodeToString(got[:]) != ka.pkSHA256 {
		t.Fatalf("%s: public key SHA-256 %x, want %s", ka.name, got, ka.pkSHA256)
	}
	if got := sha256.Sum256(v.Ciphertext); hex.EncodeToString(got[:]) != ka.ctSHA256 {
		t.Fatalf("%s: ciphertext SHA-256 %x, want %s", ka.name, got, ka.ctSHA256)
	}
	if hex.EncodeToString(v.SharedSecret) != ka.ss {
		t.Fatalf("%s: shared secret %x, want %s", ka.name, v.SharedSecret, ka.ss)
	}
	return v
}

// fillXWing computes publicKey, ciphertext and sharedSecret from the
// seeds and checks that decapsulation agrees.
func fillXWing(t testing.TB, v *xwingVector) {
	t.Helper()
	k := keySeed{MLKEMSeed: v.MLKEMSeed, X25519Secret: v.X25519Secret}.key(t)
	ss, ct, err := encapsulateDerand(k.PublicKey(), v.EncapsMLKEMRandom, v.EncapsX25519Secret)
	if err != nil {
		t.Fatal(err)
	}
	dec, err := k.Decapsulate(ct)
	if err != nil {
		t.Fatal(err)
	}
	if !bytes.Equal(dec, ss) {
		t.Fatalf("%s: decapsulate %x, encapsulate %x", v.Name, dec, ss)
	}
	v.PublicKey, v.Ciphertext, v.SharedSecret = k.PublicKey().Bytes(), ct, ss
}

func TestXWingKnownAnswers(t *testing.T) {
	for _, ka := range xwingKnownAnswers {
		t.Run(ka.name, func(t *testing.T) { knownAnswerVector(t, ka) })
	}
}

func TestKeyRoundTrip(t *testing.T) {
	k := mustKey(t)
	pk := k.PublicKey()
	if len(pk.Bytes()) != PublicKeySize {
		t.Fatalf("public key is %d bytes", len(pk.Bytes()))
	}
	parsed, err := ParsePublicKey(pk.Bytes())
	if err != nil || !parsed.Equal(pk) {
		t.Fatalf("ParsePublicKey: %v", err)
	}
	ss, ct, err := pk.Encapsulate()
	if err != nil {
		t.Fatal(err)
	}
	if len(ct) != CiphertextSize || len(ss) != SharedSecretSize {
		t.Fatalf("ct %d bytes, ss %d bytes", len(ct), len(ss))
	}
	got, err := k.Decapsulate(ct)
	if err != nil || !bytes.Equal(got, ss) {
		t.Fatalf("Decapsulate: %v", err)
	}
	other, err := mustKey(t).Decapsulate(ct)
	if err != nil || bytes.Equal(other, ss) {
		t.Fatalf("other key decapsulated the same secret: %v", err)
	}

	file := MarshalPrivateKey(k)
	if !strings.HasPrefix(string(file), `{"x25519":"`) || !strings.Contains(string(file), `","mlkem":"`) {
		t.Fatalf("key file %s", file)
	}
	back, err := ParsePrivateKey(file)
	if err != nil || !back.PublicKey().Equal(pk) {
		t.Fatalf("ParsePrivateKey: %v", err)
	}
	if !bytes.Equal(MarshalPrivateKey(back), file) {
		t.Fatal("key file does not round trip")
	}
}

func TestParseKeyErrors(t *testing.T) {
	pk := mustKey(t).PublicKey().Bytes()
	for _, b := range [][]byte{nil, pk[:PublicKeySize-1], append(pk, 0)} {
		if _, err := ParsePublicKey(b); !errors.Is(err, ErrKey) {
			t.Errorf("ParsePublicKey(%d bytes) = %v", len(b), err)
		}
	}
	bad := bytes.Clone(pk)
	for i := range 2 {
		bad[i] = 0xff // coefficient above q
	}
	if _, err := ParsePublicKey(bad); !errors.Is(err, ErrKey) {
		t.Errorf("ParsePublicKey(bad ML-KEM key) = %v", err)
	}

	good := string(MarshalPrivateKey(mustKey(t)))
	for name, file := range map[string]string{
		"empty":    ``,
		"short":    `{"x25519":"AAAA","mlkem":"AAAA"}`,
		"unknown":  strings.Replace(good, `{`, `{"extra":1,`, 1),
		"trailing": good + `{}`,
		"not json": `x25519`,
	} {
		if _, err := ParsePrivateKey([]byte(file)); !errors.Is(err, ErrKey) {
			t.Errorf("%s: ParsePrivateKey = %v", name, err)
		}
	}
	if _, err := NewPrivateKey(make([]byte, 31), make([]byte, 64)); !errors.Is(err, ErrKey) {
		t.Errorf("NewPrivateKey short X25519 = %v", err)
	}
}

func TestZeroX25519Rejected(t *testing.T) {
	k := mustKey(t)
	_, ct, err := k.PublicKey().Encapsulate()
	if err != nil {
		t.Fatal(err)
	}
	// u = 0 and u = 1 are low order points. Both give an all-zero output.
	for _, u := range []byte{0, 1} {
		bad := bytes.Clone(ct)
		clear(bad[CiphertextSize-x25519Size:])
		bad[CiphertextSize-x25519Size] = u
		if _, err := k.Decapsulate(bad); !errors.Is(err, ErrCiphertext) {
			t.Errorf("u=%d: Decapsulate = %v", u, err)
		}
		pk := k.PublicKey().Bytes()
		clear(pk[PublicKeySize-x25519Size:])
		pk[PublicKeySize-x25519Size] = u
		lowPK, err := ParsePublicKey(pk)
		if err != nil {
			t.Fatal(err)
		}
		if _, _, err := lowPK.Encapsulate(); !errors.Is(err, ErrCiphertext) {
			t.Errorf("u=%d: Encapsulate = %v", u, err)
		}
	}
	if _, err := k.Decapsulate(ct[:CiphertextSize-1]); !errors.Is(err, ErrCiphertext) {
		t.Errorf("short ciphertext: %v", err)
	}
}

func TestKeyIDs(t *testing.T) {
	k := detKeySeed("key ids").key(t)
	pk := k.PublicKey()
	fp := sha256.Sum256(pk.Bytes())
	if pk.Fingerprint() != fp {
		t.Fatal("fingerprint is not SHA-256 of the public key")
	}
	if kid := pk.KeyID(); !bytes.Equal(kid[:], fp[:8]) {
		t.Fatal("key ID is not fp[0:8]")
	}
	sum := sha256.Sum256(append([]byte("tmuxde-v2 device"), pk.Bytes()...))
	if pk.DeviceID() != hex.EncodeToString(sum[:16]) {
		t.Fatal("device ID does not match the spec")
	}
	display := pk.DisplayFingerprint()
	if len(display) != 39 || strings.ReplaceAll(display, " ", "") != hex.EncodeToString(fp[:16]) {
		t.Fatalf("display fingerprint %q", display)
	}
}

func TestPrivateKeyNeverPrints(t *testing.T) {
	k := mustKey(t)
	secret := hex.EncodeToString(k.x.Bytes())
	for _, format := range []string{"%v", "%+v", "%#v", "%s"} {
		out := fmt.Sprintf(format, k)
		if strings.Contains(out, secret) || strings.Contains(out, "mlkem") {
			t.Errorf("%s printed %q", format, out)
		}
	}
}
