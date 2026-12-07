package seal

import (
	"bytes"
	"crypto/aes"
	"crypto/cipher"
	"crypto/hkdf"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/binary"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"strconv"
	"testing"

	"tmuxde/internal/protocol"
)

// vectorsEnv set to "write" makes TestVectors write the vector files in
// ui/src/protocol/fixtures/seal instead of comparing them:
//
//	TMUXDE_SEAL_VECTORS=write go test ./internal/seal -run TestVectors
const vectorsEnv = "TMUXDE_SEAL_VECTORS"

// Vector files hold byte strings as lowercase hex. Field names are the
// contract with the TypeScript tests.

// xwingVector is one xwing.json entry. mlkemSeed and x25519Secret are the
// private key. encapsMlkemRandom and encapsX25519Secret are X-Wing eseed
// halves: ML-KEM message m and the X25519 ephemeral secret.
type xwingVector struct {
	Name               string   `json:"name"`
	MLKEMSeed          hexBytes `json:"mlkemSeed"`
	X25519Secret       hexBytes `json:"x25519Secret"`
	PublicKey          hexBytes `json:"publicKey"`
	EncapsMLKEMRandom  hexBytes `json:"encapsMlkemRandom"`
	EncapsX25519Secret hexBytes `json:"encapsX25519Secret"`
	Ciphertext         hexBytes `json:"ciphertext"`
	SharedSecret       hexBytes `json:"sharedSecret"`
}

// handshakeInputs holds every secret and random value needed to replay a
// handshake.
//
// A key is {mlkemSeed, x25519Secret}: the 64 byte ML-KEM-768 seed d ‖ z
// and the raw 32 byte X25519 secret. Its public key is pk_M ‖ pk_X.
//
// An encapsulation is {mlkemRandom, x25519Secret}: the 32 byte ML-KEM
// message m for derandomized ML-KEM encapsulation, and the X25519
// ephemeral secret whose public key becomes ct_X. Together they are the
// X-Wing eseed, m first.
//
// Fields per mode:
//   - device: node (A), device (D), ephemeral (E). encaps.ctA is the
//     initiator's encapsulation to A. encaps.ctD and encaps.ctE are the
//     responder's encapsulations to D and E, in that order. deviceId is
//     the hex device ID sealed in the hello.
//   - pair: ephemeral, encaps.ctE, codeId, secret (16 bytes), code (the
//     display form) and psk (psk_pair, derived, for checking).
//   - hub: ephemeral, encaps.ctE, authToken (a UTF-8 string, not hex) and
//     psk (psk_hub, derived, for checking).
//   - control: hub (H), ephemeral, encaps.ctH (initiator to H) and
//     encaps.ctE (responder to E).
type handshakeInputs struct {
	Node      *keySeed        `json:"node,omitempty"`
	Device    *keySeed        `json:"device,omitempty"`
	Hub       *keySeed        `json:"hub,omitempty"`
	Ephemeral keySeed         `json:"ephemeral"`
	Encaps    handshakeEncaps `json:"encaps"`
	DeviceID  string          `json:"deviceId,omitempty"`
	CodeID    string          `json:"codeId,omitempty"`
	Secret    hexBytes        `json:"secret,omitempty"`
	Code      string          `json:"code,omitempty"`
	AuthToken string          `json:"authToken,omitempty"`
	PSK       hexBytes        `json:"psk,omitempty"`
}

type handshakeEncaps struct {
	CtA *encapsSeed `json:"ctA,omitempty"`
	CtD *encapsSeed `json:"ctD,omitempty"`
	CtH *encapsSeed `json:"ctH,omitempty"`
	CtE *encapsSeed `json:"ctE"`
}

// handshakeVector is one handshake.json entry. mode is the mode name.
// hello and reply are full frames; reply includes tag_r where the mode has
// one. confirmI is the initiator confirm frame, data seq 0 with plaintext
// tagI under tsI. confirmR, PSK modes only, is the responder confirm, data
// seq 0 with plaintext tagR under tsR. exporter is set in control mode.
type handshakeVector struct {
	Name     string          `json:"name"`
	Mode     string          `json:"mode"`
	Inputs   handshakeInputs `json:"inputs"`
	Hello    hexBytes        `json:"hello"`
	Reply    hexBytes        `json:"reply"`
	TH       hexBytes        `json:"th"`
	TsI      hexBytes        `json:"tsI"`
	TsR      hexBytes        `json:"tsR"`
	TagI     hexBytes        `json:"tagI"`
	TagR     hexBytes        `json:"tagR"`
	Exporter hexBytes        `json:"exporter,omitempty"`
	ConfirmI hexBytes        `json:"confirmI"`
	ConfirmR hexBytes        `json:"confirmR,omitempty"`
}

// recordVector is one record.json entry. ts is the epoch 0 traffic
// secret. Each frame is sealed at its seq as if every earlier seq had been
// used.
type recordVector struct {
	Name    string        `json:"name"`
	TS      hexBytes      `json:"ts"`
	Channel Channel       `json:"channel"`
	Frames  []recordFrame `json:"frames"`
}

type recordFrame struct {
	Seq       uint64   `json:"seq"`
	Plaintext hexBytes `json:"plaintext"`
	Frame     hexBytes `json:"frame"`
}

// fileVector is one file.json entry. sealed is the whole chunk on the
// wire: nonce ‖ ciphertext ‖ tag.
type fileVector struct {
	Name    string      `json:"name"`
	FileKey hexBytes    `json:"fileKey"`
	FileID  hexBytes    `json:"fileId"`
	Size    int64       `json:"size"`
	Chunks  []fileChunk `json:"chunks"`
}

type fileChunk struct {
	Index     int64    `json:"index"`
	Last      bool     `json:"last"`
	Nonce     hexBytes `json:"nonce"`
	Plaintext hexBytes `json:"plaintext"`
	Sealed    hexBytes `json:"sealed"`
}

// streamVector is stream.json. ticket is the ticket string as UTF-8.
// exporter comes from the control handshake vector.
type streamVector struct {
	Exporter hexBytes `json:"exporter"`
	Ticket   string   `json:"ticket"`
	TsI      hexBytes `json:"tsI"`
	TsR      hexBytes `json:"tsR"`
}

func vectorDir(t testing.TB) string {
	t.Helper()
	dir, err := protocol.SourceDir()
	if err != nil {
		t.Fatal(err)
	}
	return filepath.Join(dir, "fixtures", "seal")
}

func readVectors(t testing.TB, name string, v any) {
	t.Helper()
	data, err := os.ReadFile(filepath.Join(vectorDir(t), name))
	if err != nil {
		t.Fatalf("%v. Run with %s=write to create it", err, vectorsEnv)
	}
	if err := json.Unmarshal(data, v); err != nil {
		t.Fatalf("%s: %v", name, err)
	}
}

func mustJSON(t testing.TB, v any) []byte {
	t.Helper()
	data, err := json.MarshalIndent(v, "", "  ")
	if err != nil {
		t.Fatal(err)
	}
	return append(data, '\n')
}

// Spec reference. These helpers follow the spec text with crypto calls
// only, so they check the state machines from outside.

type specKeys struct{ th, tsI, tsR, tagI, tagR, exp []byte }

func specExpand(t testing.TB, prk []byte, label string, n int) []byte {
	t.Helper()
	out, err := hkdf.Expand(sha256.New, prk, label, n)
	if err != nil {
		t.Fatal(err)
	}
	return out
}

func specHMAC(key, data []byte) []byte {
	m := hmac.New(sha256.New, key)
	m.Write(data)
	return m.Sum(nil)
}

func specSchedule(t testing.TB, hello, reply, binding, ikm []byte, control bool) specKeys {
	t.Helper()
	th := sha256.Sum256(concat([]byte("tmuxde-seal-v2"), hello, reply, binding))
	prk, err := hkdf.Extract(sha256.New, ikm, th[:])
	if err != nil {
		t.Fatal(err)
	}
	k := specKeys{
		th:   th[:],
		tsI:  specExpand(t, prk, "tmuxde v2 c2s", 32),
		tsR:  specExpand(t, prk, "tmuxde v2 s2c", 32),
		tagI: specHMAC(specExpand(t, prk, "tmuxde v2 confirm i", 32), th[:]),
		tagR: specHMAC(specExpand(t, prk, "tmuxde v2 confirm r", 32), th[:]),
	}
	if control {
		k.exp = specExpand(t, prk, "tmuxde v2 exporter", 32)
	}
	return k
}

func specGCM(t testing.TB, key []byte) cipher.AEAD {
	t.Helper()
	block, err := aes.NewCipher(key)
	if err != nil {
		t.Fatal(err)
	}
	gcm, err := cipher.NewGCM(block)
	if err != nil {
		t.Fatal(err)
	}
	return gcm
}

// specRecord seals one data frame at seq from ts_0.
func specRecord(t testing.TB, ts []byte, ch Channel, seq uint64, plaintext []byte) []byte {
	t.Helper()
	secret := ts
	for range seq >> 16 {
		secret = specExpand(t, secret, "tmuxde v2 ku", 32)
	}
	nonce := specExpand(t, secret, "tmuxde v2 iv", 12)
	var s [8]byte
	binary.BigEndian.PutUint64(s[:], seq)
	for i := range 8 {
		nonce[4+i] ^= s[i]
	}
	header := binary.BigEndian.AppendUint64([]byte{2, byte(ch), 3}, seq)
	return specGCM(t, specExpand(t, secret, "tmuxde v2 key", 32)).Seal(bytes.Clone(header), nonce, plaintext, header)
}

// specEncaps encapsulates from inputs and checks the ciphertext the frame
// carries.
func specEncaps(t testing.TB, pk *PublicKey, seed *encapsSeed, inFrame []byte) []byte {
	t.Helper()
	ss, ct, err := encapsulateDerand(pk, seed.MLKEMRandom, seed.X25519Secret)
	if err != nil {
		t.Fatal(err)
	}
	if !bytes.Equal(ct, inFrame) {
		t.Fatal("frame ciphertext differs from the input randomness")
	}
	return ss
}

func fpOf(pk *PublicKey) []byte {
	fp := pk.Fingerprint()
	return fp[:]
}

var modeNames = map[string]Mode{"device": ModeDevice, "pair": ModePair, "hub": ModeHub, "control": ModeControl}

// genHandshake runs both state machines on fixed inputs, checks them
// against the spec reference and returns the vector.
func genHandshake(t testing.TB, name string, mode Mode, in handshakeInputs) handshakeVector {
	t.Helper()
	eph := in.Ephemeral.key(t)
	iniRnd := &scriptEntropy{keys: []*PrivateKey{eph}}
	respRnd := &scriptEntropy{}
	var (
		ini  *Initiator
		resp *Responder
		err  error
	)
	switch mode {
	case ModeDevice:
		node, device := in.Node.key(t), in.Device.key(t)
		if in.DeviceID != device.PublicKey().DeviceID() {
			t.Fatalf("%s: deviceId %s does not match the device key", name, in.DeviceID)
		}
		iniRnd.encaps = []encapsSeed{*in.Encaps.CtA}
		respRnd.encaps = []encapsSeed{*in.Encaps.CtD, *in.Encaps.CtE}
		if ini, err = newInitiator(mode, iniRnd, device, node.PublicKey(), nil, ""); err != nil {
			t.Fatal(err)
		}
		resp, err = NewNodeResponder(NodeConfig{Key: node, Devices: 1, LookupDevice: func(id string) (*PublicKey, bool) {
			return device.PublicKey(), id == in.DeviceID
		}})
	case ModePair:
		if len(in.Secret) != PairSecretSize {
			t.Fatalf("%s: secret is %d bytes", name, len(in.Secret))
		}
		code := PairCode{id: in.CodeID, secret: [PairSecretSize]byte(in.Secret)}
		if parsed, err := ParsePairCode(in.Code); err != nil || parsed != code || code.Text() != in.Code {
			t.Fatalf("%s: code %q does not match codeId and secret: %v", name, in.Code, err)
		}
		if !bytes.Equal(code.PSK(), in.PSK) {
			t.Fatalf("%s: psk does not match", name)
		}
		respRnd.encaps = []encapsSeed{*in.Encaps.CtE}
		if ini, err = newInitiator(mode, iniRnd, nil, nil, in.PSK, in.CodeID); err != nil {
			t.Fatal(err)
		}
		resp, err = NewNodeResponder(NodeConfig{Key: detKeySeed("unused node").key(t), LookupCode: func(id string) ([]byte, error) {
			if id != in.CodeID {
				return nil, errors.New("unknown code")
			}
			return in.PSK, nil
		}})
	case ModeHub:
		psk, pskErr := HubPSK(in.AuthToken)
		if pskErr != nil || !bytes.Equal(psk, in.PSK) {
			t.Fatalf("%s: psk does not match: %v", name, pskErr)
		}
		respRnd.encaps = []encapsSeed{*in.Encaps.CtE}
		if ini, err = newInitiator(mode, iniRnd, nil, nil, psk, ""); err != nil {
			t.Fatal(err)
		}
		resp, err = NewHubResponder(psk)
	case ModeControl:
		hub := in.Hub.key(t)
		iniRnd.encaps = []encapsSeed{*in.Encaps.CtH}
		respRnd.encaps = []encapsSeed{*in.Encaps.CtE}
		if ini, err = newInitiator(mode, iniRnd, nil, hub.PublicKey(), nil, ""); err != nil {
			t.Fatal(err)
		}
		resp, err = NewControlResponder(hub)
	}
	if err != nil {
		t.Fatal(err)
	}
	resp.rnd = respRnd

	hello := ini.Hello()
	reply, err := resp.ReadHello(hello)
	if err != nil {
		t.Fatalf("%s: hello: %v", name, err)
	}
	confirmI, si, err := ini.ReadReply(reply)
	if err != nil {
		t.Fatalf("%s: reply: %v", name, err)
	}
	confirmR, sr, err := resp.ReadConfirm(confirmI)
	if err != nil {
		t.Fatalf("%s: confirm: %v", name, err)
	}
	if mode.psk() {
		if si, err = ini.ReadConfirm(confirmR); err != nil {
			t.Fatalf("%s: responder confirm: %v", name, err)
		}
	}

	// Rebuild the key schedule from the spec layout.
	hp, rp := hello[HeaderSize:], reply[HeaderSize:]
	if hp[0] != byte(mode) || rp[0] != byte(mode) {
		t.Fatalf("%s: mode bytes %d %d", name, hp[0], rp[0])
	}
	var ikm, binding []byte
	replyNoTag := reply
	switch mode {
	case ModeDevice:
		node, device := in.Node.key(t).PublicKey(), in.Device.key(t).PublicKey()
		kid := node.KeyID()
		if !bytes.Equal(hp[1:9], kid[:]) || !bytes.Equal(hp[9:1225], eph.PublicKey().Bytes()) {
			t.Fatalf("%s: hello layout", name)
		}
		ssA := specEncaps(t, node, in.Encaps.CtA, hp[1225:2345])
		ssD := specEncaps(t, device, in.Encaps.CtD, rp[1:1121])
		ssE := specEncaps(t, eph.PublicKey(), in.Encaps.CtE, rp[1121:2241])
		// sealed_id = AES-256-GCM(k_id, 0^12, aad=P, device_id).
		p := hello[:HeaderSize+2345]
		salt := sha256.Sum256(concat([]byte("tmuxde-seal-v2"), p, fpOf(node)))
		prk, _ := hkdf.Extract(sha256.New, ssA, salt[:])
		rawID := device.deviceID()
		sealedID := specGCM(t, specExpand(t, prk, "tmuxde v2 device id", 32)).Seal(nil, make([]byte, 12), rawID[:], p)
		if !bytes.Equal(hp[2345:], sealedID) || len(hp) != 2377 {
			t.Fatalf("%s: sealed device ID", name)
		}
		ikm = concat(ssA, ssD, ssE)
		binding = concat(fpOf(node), fpOf(device))
		replyNoTag = reply[:len(reply)-32]
	case ModePair:
		if string(hp[1:5]) != in.CodeID || !bytes.Equal(hp[5:], eph.PublicKey().Bytes()) {
			t.Fatalf("%s: hello layout", name)
		}
		ikm = concat(specEncaps(t, eph.PublicKey(), in.Encaps.CtE, rp[1:]), in.PSK)
	case ModeHub:
		if !bytes.Equal(hp[1:], eph.PublicKey().Bytes()) {
			t.Fatalf("%s: hello layout", name)
		}
		ikm = concat(specEncaps(t, eph.PublicKey(), in.Encaps.CtE, rp[1:]), in.PSK)
	case ModeControl:
		hub := in.Hub.key(t).PublicKey()
		kid := hub.KeyID()
		if !bytes.Equal(hp[1:9], kid[:]) || !bytes.Equal(hp[9:1225], eph.PublicKey().Bytes()) {
			t.Fatalf("%s: hello layout", name)
		}
		ssH := specEncaps(t, hub, in.Encaps.CtH, hp[1225:])
		ssE := specEncaps(t, eph.PublicKey(), in.Encaps.CtE, rp[1:1121])
		ikm = concat(ssH, ssE)
		binding = fpOf(hub)
		replyNoTag = reply[:len(reply)-32]
	}
	k := specSchedule(t, hello, replyNoTag, binding, ikm, mode == ModeControl)
	ch := mode.channel()
	if !mode.psk() && !bytes.Equal(reply[len(reply)-32:], k.tagR) {
		t.Fatalf("%s: tag_r in reply", name)
	}
	if !bytes.Equal(confirmI, specRecord(t, k.tsI, ch, 0, k.tagI)) {
		t.Fatalf("%s: initiator confirm frame", name)
	}
	if mode.psk() != (confirmR != nil) || (confirmR != nil && !bytes.Equal(confirmR, specRecord(t, k.tsR, ch, 0, k.tagR))) {
		t.Fatalf("%s: responder confirm frame", name)
	}
	if !bytes.Equal(si.exporter, k.exp) || !bytes.Equal(sr.exporter, k.exp) {
		t.Fatalf("%s: exporter", name)
	}
	// Both sessions continue on the spec traffic secrets.
	msg := []byte(`{"type":"ping"}`)
	respSeq := uint64(0)
	if mode.psk() {
		respSeq = 1
	}
	if !bytes.Equal(mustSeal(t, si, msg), specRecord(t, k.tsI, ch, 1, msg)) ||
		!bytes.Equal(mustSeal(t, sr, msg), specRecord(t, k.tsR, ch, respSeq, msg)) {
		t.Fatalf("%s: session keys", name)
	}

	v := handshakeVector{
		Name: name, Mode: mode.String(), Inputs: in,
		Hello: hello, Reply: reply, TH: k.th, TsI: k.tsI, TsR: k.tsR, TagI: k.tagI, TagR: k.tagR,
		Exporter: k.exp, ConfirmI: confirmI, ConfirmR: confirmR,
	}
	return v
}

func ptr[T any](v T) *T { return &v }

func genHandshakes(t testing.TB) []handshakeVector {
	t.Helper()
	device := detKeySeed("hs device device")
	pairSecret := detBytes("hs pair secret", PairSecretSize)
	code := PairCode{id: "TMX2", secret: [PairSecretSize]byte(pairSecret)}
	const token = "tmuxde-test-auth-token-3f9a1c7e5b2d48f6"
	hubPSK, err := HubPSK(token)
	if err != nil {
		t.Fatal(err)
	}
	return []handshakeVector{
		genHandshake(t, "device", ModeDevice, handshakeInputs{
			Node:      ptr(detKeySeed("hs device node")),
			Device:    &device,
			Ephemeral: detKeySeed("hs device ephemeral"),
			Encaps: handshakeEncaps{
				CtA: ptr(detEncapsSeed("hs device ctA")),
				CtD: ptr(detEncapsSeed("hs device ctD")),
				CtE: ptr(detEncapsSeed("hs device ctE")),
			},
			DeviceID: device.key(t).PublicKey().DeviceID(),
		}),
		genHandshake(t, "pair", ModePair, handshakeInputs{
			Ephemeral: detKeySeed("hs pair ephemeral"),
			Encaps:    handshakeEncaps{CtE: ptr(detEncapsSeed("hs pair ctE"))},
			CodeID:    code.ID(),
			Secret:    pairSecret,
			Code:      code.Text(),
			PSK:       code.PSK(),
		}),
		genHandshake(t, "hub", ModeHub, handshakeInputs{
			Ephemeral: detKeySeed("hs hub ephemeral"),
			Encaps:    handshakeEncaps{CtE: ptr(detEncapsSeed("hs hub ctE"))},
			AuthToken: token,
			PSK:       hubPSK,
		}),
		genHandshake(t, "control", ModeControl, handshakeInputs{
			Hub:       ptr(detKeySeed("hs control hub")),
			Ephemeral: detKeySeed("hs control ephemeral"),
			Encaps: handshakeEncaps{
				CtH: ptr(detEncapsSeed("hs control ctH")),
				CtE: ptr(detEncapsSeed("hs control ctE")),
			},
		}),
	}
}

func genXWing(t testing.TB) []xwingVector {
	t.Helper()
	var out []xwingVector
	for _, ka := range xwingKnownAnswers {
		out = append(out, knownAnswerVector(t, ka))
	}
	for _, name := range []string{"tmuxde 1", "tmuxde 2"} {
		ks, es := detKeySeed("xwing "+name), detEncapsSeed("xwing "+name)
		v := xwingVector{
			Name:               name,
			MLKEMSeed:          ks.MLKEMSeed,
			X25519Secret:       ks.X25519Secret,
			EncapsMLKEMRandom:  es.MLKEMRandom,
			EncapsX25519Secret: es.X25519Secret,
		}
		fillXWing(t, &v)
		out = append(out, v)
	}
	return out
}

var recordSeqs = []uint64{0, 1, 65535, 65536, 131072}

// sealRecord seals one frame at seq through the record layer and checks
// it against the spec reference and the opener.
func sealRecord(t testing.TB, ts []byte, ch Channel, seq uint64, plaintext []byte) []byte {
	t.Helper()
	d := newDirection(ch, ts, MaxS2CPlaintext)
	d.skipTo(seq)
	frame, err := d.seal(plaintext)
	if err != nil {
		t.Fatal(err)
	}
	if !bytes.Equal(frame, specRecord(t, ts, ch, seq, plaintext)) {
		t.Fatalf("seq %d: record layer differs from the spec", seq)
	}
	o := newDirection(ch, ts, MaxS2CPlaintext)
	o.skipTo(seq)
	if back, err := o.open(frame); err != nil || !bytes.Equal(back, plaintext) {
		t.Fatalf("seq %d: open: %v", seq, err)
	}
	return frame
}

func genRecords(t testing.TB) []recordVector {
	t.Helper()
	sets := []struct {
		name     string
		channel  Channel
		messages []string
	}{
		{"node channel", ChannelNode, []string{
			`{"type":"terminal:input","paneId":"%1","data":"ls -la\r"}`,
			`{"type":"ping"}`,
			`{"type":"terminal:resize","paneId":"%1","cols":120,"rows":40}`,
			`{"type":"files:list","path":"/workspace"}`,
			`{}`,
		}},
		{"hub channel", ChannelHub, []string{
			`{"type":"auth:success"}`,
			`{"type":"pong"}`,
			`{"type":"server:info","version":"0.0.15"}`,
			"",
			`{"type":"settings:get"}`,
		}},
	}
	var out []recordVector
	for _, set := range sets {
		v := recordVector{Name: set.name, TS: detBytes("record "+set.name, 32), Channel: set.channel}
		for i, seq := range recordSeqs {
			msg := []byte(set.messages[i])
			v.Frames = append(v.Frames, recordFrame{Seq: seq, Plaintext: msg, Frame: sealRecord(t, v.TS, set.channel, seq, msg)})
		}
		out = append(out, v)
	}
	return out
}

// specChunk seals one file chunk from the spec text.
func specChunk(t testing.TB, key, id []byte, index int64, last bool, size int64, nonce, plaintext []byte) []byte {
	t.Helper()
	aad := binary.BigEndian.AppendUint64(append([]byte("tmuxde v2 file"), id...), uint64(index))
	flag := byte(0)
	if last {
		flag = 1
	}
	aad = binary.BigEndian.AppendUint64(append(aad, flag), uint64(size))
	return specGCM(t, key).Seal(bytes.Clone(nonce), nonce, plaintext, aad)
}

// fileVectorFor seals every chunk with fixed nonces and checks them.
func fileVectorFor(t testing.TB, name string, key, id []byte, size int64, nonce func(i int64) []byte, data []byte) fileVector {
	t.Helper()
	f, err := NewFileCipher(key, id, size)
	if err != nil {
		t.Fatal(err)
	}
	v := fileVector{Name: name, FileKey: key, FileID: id, Size: size}
	for i := range f.Chunks() {
		start := i * FileChunkSize
		plain := data[start:min(start+FileChunkSize, size)]
		n := nonce(i)
		sealed, err := f.sealChunk(i, plain, [ivSize]byte(n))
		if err != nil {
			t.Fatal(err)
		}
		last := i == f.Chunks()-1
		if !bytes.Equal(sealed, specChunk(t, key, id, i, last, size, n, plain)) {
			t.Fatalf("%s chunk %d: differs from the spec", name, i)
		}
		if back, err := f.OpenChunk(i, sealed); err != nil || !bytes.Equal(back, plain) {
			t.Fatalf("%s chunk %d: open: %v", name, i, err)
		}
		v.Chunks = append(v.Chunks, fileChunk{Index: i, Last: last, Nonce: n, Plaintext: plain, Sealed: sealed})
	}
	return v
}

func genFiles(t testing.TB) []fileVector {
	t.Helper()
	cases := []struct {
		name string
		size int64
	}{
		{"empty file", 0},
		{"one short chunk", 13},
		{"exact chunk", 65536},
		{"two chunks", 65536 + 1000},
	}
	var out []fileVector
	for _, c := range cases {
		data := detBytes("file data "+c.name, int(c.size))
		if c.size == 13 {
			data = []byte("hello, world\n")
		}
		out = append(out, fileVectorFor(t, c.name,
			detBytes("file key "+c.name, FileKeySize),
			detBytes("file id "+c.name, FileIDSize),
			c.size,
			func(i int64) []byte { return detBytes(c.name+" nonce "+strconv.FormatInt(i, 10), ivSize) },
			data))
	}
	return out
}

func genStream(t testing.TB, handshakes []handshakeVector) streamVector {
	t.Helper()
	var exp []byte
	for _, h := range handshakes {
		if h.Mode == "control" {
			exp = h.Exporter
		}
	}
	if len(exp) != 32 {
		t.Fatal("no control exporter")
	}
	const ticket = "b8e1f0c4a27d4e9f9c3a5d6e7f801234"
	ss := specExpand(t, exp, "tmuxde v2 stream "+ticket, 32)
	v := streamVector{Exporter: exp, Ticket: ticket, TsI: specExpand(t, ss, "tmuxde v2 c2s", 32), TsR: specExpand(t, ss, "tmuxde v2 s2c", 32)}
	checkStream(t, v)
	return v
}

// checkStream checks stream keys through a control session.
func checkStream(t testing.TB, v streamVector) {
	t.Helper()
	tsI, tsR := streamSecrets(v.Exporter, v.Ticket)
	if !bytes.Equal(tsI, v.TsI) || !bytes.Equal(tsR, v.TsR) {
		t.Fatal("stream keys differ from the spec")
	}
	control := newSession(ModeControl, true, make([]byte, 32), make([]byte, 32))
	control.exporter = bytes.Clone(v.Exporter)
	s, err := control.StreamSession(v.Ticket)
	if err != nil {
		t.Fatal(err)
	}
	msg := []byte(`{"operation":"stage"}`)
	if !bytes.Equal(mustSeal(t, s, msg), specRecord(t, v.TsI, ChannelStream, 0, msg)) {
		t.Fatal("stream session does not seal with tsI")
	}
}

// TestVectors regenerates every vector file and compares it byte for byte.
func TestVectors(t *testing.T) {
	handshakes := genHandshakes(t)
	files := []struct {
		name  string
		value any
	}{
		{"xwing.json", genXWing(t)},
		{"handshake.json", handshakes},
		{"record.json", genRecords(t)},
		{"file.json", genFiles(t)},
		{"stream.json", genStream(t, handshakes)},
	}
	dir := vectorDir(t)
	write := os.Getenv(vectorsEnv) == "write"
	if write {
		if err := os.MkdirAll(dir, 0o755); err != nil {
			t.Fatal(err)
		}
	}
	for _, file := range files {
		data := mustJSON(t, file.value)
		path := filepath.Join(dir, file.name)
		if write {
			if err := os.WriteFile(path, data, 0o644); err != nil {
				t.Fatal(err)
			}
			t.Logf("wrote %s", path)
			continue
		}
		got, err := os.ReadFile(path)
		if err != nil {
			t.Fatalf("%v. Run with %s=write to create it", err, vectorsEnv)
		}
		if !bytes.Equal(got, data) {
			t.Errorf("%s differs from the generated vectors. Run with %s=write and review the diff", path, vectorsEnv)
		}
	}
}

// The tests below read the committed files and replay them, as the
// TypeScript tests do.

func TestXWingVectorFile(t *testing.T) {
	var vs []xwingVector
	readVectors(t, "xwing.json", &vs)
	if len(vs) < len(xwingKnownAnswers) {
		t.Fatalf("%d vectors", len(vs))
	}
	for i, ka := range xwingKnownAnswers {
		if vs[i].Name != ka.name {
			t.Fatalf("vector %d is %q, want %q", i, vs[i].Name, ka.name)
		}
	}
	for _, want := range vs {
		got := want
		fillXWing(t, &got)
		if !bytes.Equal(mustJSON(t, got), mustJSON(t, want)) {
			t.Errorf("%s: outputs differ", want.Name)
		}
	}
}

func TestHandshakeVectorFile(t *testing.T) {
	var vs []handshakeVector
	readVectors(t, "handshake.json", &vs)
	seen := map[Mode]bool{}
	for _, want := range vs {
		mode, ok := modeNames[want.Mode]
		if !ok {
			t.Fatalf("%s: unknown mode %q", want.Name, want.Mode)
		}
		seen[mode] = true
		got := genHandshake(t, want.Name, mode, want.Inputs)
		if !bytes.Equal(mustJSON(t, got), mustJSON(t, want)) {
			t.Errorf("%s: replay differs", want.Name)
		}
	}
	if len(seen) != len(modeNames) {
		t.Fatalf("modes covered: %v", seen)
	}
}

func TestRecordVectorFile(t *testing.T) {
	var vs []recordVector
	readVectors(t, "record.json", &vs)
	for _, v := range vs {
		var seqs []uint64
		for _, f := range v.Frames {
			seqs = append(seqs, f.Seq)
			if got := sealRecord(t, v.TS, v.Channel, f.Seq, f.Plaintext); !bytes.Equal(got, f.Frame) {
				t.Errorf("%s seq %d: frame differs", v.Name, f.Seq)
			}
		}
		if !bytes.Equal(mustJSON(t, seqs), mustJSON(t, recordSeqs)) {
			t.Errorf("%s: seqs %v", v.Name, seqs)
		}
	}
}

func TestFileVectorFile(t *testing.T) {
	var vs []fileVector
	readVectors(t, "file.json", &vs)
	for _, v := range vs {
		if int64(len(v.Chunks)) != FileChunkCount(v.Size) {
			t.Fatalf("%s: %d chunks for size %d", v.Name, len(v.Chunks), v.Size)
		}
		var data []byte
		for _, c := range v.Chunks {
			data = append(data, c.Plaintext...)
		}
		got := fileVectorFor(t, v.Name, v.FileKey, v.FileID, v.Size, func(i int64) []byte { return v.Chunks[i].Nonce }, data)
		if !bytes.Equal(mustJSON(t, got), mustJSON(t, v)) {
			t.Errorf("%s: replay differs", v.Name)
		}
	}
}

func TestStreamVectorFile(t *testing.T) {
	var v streamVector
	readVectors(t, "stream.json", &v)
	checkStream(t, v)
}
