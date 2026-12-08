package seal

import (
	"bytes"
	"crypto/cipher"
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
)

// confirmSize is the HMAC-SHA256 confirm tag size.
const confirmSize = sha256.Size

// zeroNonce seals the device ID. Each k_id is used once.
var zeroNonce [ivSize]byte

// helloSize is the hello payload size after the header.
func helloSize(m Mode) int {
	switch m {
	case ModeDevice:
		return 1 + KeyIDSize + PublicKeySize + CiphertextSize + DeviceIDSize + TagSize
	case ModePair:
		return 1 + PairCodeIDLength + PublicKeySize
	case ModeHub:
		return 1 + PublicKeySize
	case ModeControl:
		return 1 + KeyIDSize + PublicKeySize + CiphertextSize
	}
	return -1
}

// replySize is the reply payload size after the header.
func replySize(m Mode) int {
	switch m {
	case ModeDevice:
		return 1 + 2*CiphertextSize + confirmSize
	case ModePair, ModeHub:
		return 1 + CiphertextSize
	case ModeControl:
		return 1 + CiphertextSize + confirmSize
	}
	return -1
}

// entropy supplies handshake randomness. Production code uses
// systemEntropy. Tests in this package swap it to replay vectors.
type entropy interface {
	generateKey() (*PrivateKey, error)
	encapsulate(pk *PublicKey) (sharedSecret, ciphertext []byte, err error)
}

type systemEntropy struct{}

func (systemEntropy) generateKey() (*PrivateKey, error) { return GenerateKey() }

func (systemEntropy) encapsulate(pk *PublicKey) ([]byte, []byte, error) { return pk.Encapsulate() }

// schedule is the handshake key schedule.
type schedule struct {
	th, prk, tsI, tsR, kcI, kcR, exp []byte
}

// newSchedule hashes T = "tmuxde-seal-v2" ‖ hello ‖ reply ‖ S into th and
// expands prk = Extract(th, ikm). reply excludes tag_r.
func newSchedule(mode Mode, hello, reply, binding, ikm []byte) *schedule {
	s := &schedule{th: hashParts([]byte(protocolLabel), hello, reply, binding)}
	s.prk = extract(s.th, ikm)
	s.tsI = expand(s.prk, labelC2S, secretSize)
	s.tsR = expand(s.prk, labelS2C, secretSize)
	s.kcI = expand(s.prk, labelConfirmI, secretSize)
	s.kcR = expand(s.prk, labelConfirmR, secretSize)
	if mode == ModeControl {
		s.exp = expand(s.prk, labelExporter, secretSize)
	}
	return s
}

func (s *schedule) tagI() []byte { return mac(s.kcI, s.th) }

func (s *schedule) tagR() []byte { return mac(s.kcR, s.th) }

// session hands ts_i, ts_r and the exporter to a new Session.
func (s *schedule) session(mode Mode, initiator bool) *Session {
	sess := newSession(mode, initiator, s.tsI, s.tsR)
	sess.exporter = s.exp
	s.exp = nil
	return sess
}

func (s *schedule) wipe() {
	clearAll(s.prk, s.tsI, s.tsR, s.kcI, s.kcR, s.exp)
}

// deviceIDCipher keys the sealed device ID:
// k_id = Expand(Extract(SHA-256("tmuxde-seal-v2" ‖ P ‖ fp(pk_A)), ss_A),
// "tmuxde v2 device id").
func deviceIDCipher(p []byte, node *PublicKey, ssA []byte) (cipher.AEAD, error) {
	fp := node.Fingerprint()
	prk := extract(hashParts([]byte(protocolLabel), p, fp[:]), ssA)
	defer clear(prk)
	key := expand(prk, labelDeviceID, secretSize)
	defer clear(key)
	return newGCM(key)
}

// expectFrame parses a handshake frame of one kind and size for mode. An
// alert frame on the mode's channel becomes a PeerAlert.
func expectFrame(frame []byte, mode Mode, kind Kind, size int) ([]byte, error) {
	h, payload, err := ParseFrame(frame)
	if err != nil {
		return nil, err
	}
	if h.Kind == KindAlert && h.Channel == mode.channel() {
		return nil, &PeerAlert{Channel: h.Channel, Alert: Alert(payload[0])}
	}
	if h.Channel != mode.channel() || h.Kind != kind {
		return nil, frameError("got %s on channel %s, want %s on channel %s", h.Kind, h.Channel, kind, mode.channel())
	}
	if Mode(payload[0]) != mode {
		return nil, frameError("got mode %s, want %s", Mode(payload[0]), mode)
	}
	if len(payload) != size {
		return nil, frameError("%s %s payload is %d bytes, want %d", mode, kind, len(payload), size)
	}
	return payload, nil
}

type handshakeState uint8

const (
	stateStart handshakeState = iota
	stateConfirm
	stateDone
	stateFailed
)

// Initiator runs the initiator side of one handshake: browser in device,
// pair and hub mode, agent in control mode.
//
// Send Hello. Pass the reply to ReadReply and send the confirm frame it
// returns. In device and control mode ReadReply also returns the Session.
// In pair and hub mode pass the next frame to ReadConfirm for the Session.
type Initiator struct {
	mode    Mode
	state   handshakeState
	hello   []byte
	eph     *PrivateKey
	device  *PrivateKey
	peer    *PublicKey
	ssPeer  []byte
	psk     []byte
	session *Session
	tagR    []byte
}

// NewDeviceInitiator starts device mode on channel N. device is this
// browser's key D. node is the pinned node key A.
func NewDeviceInitiator(device *PrivateKey, node *PublicKey) (*Initiator, error) {
	return newInitiator(ModeDevice, systemEntropy{}, device, node, nil, "")
}

// NewPairInitiator starts pair mode on channel N with a parsed code.
func NewPairInitiator(code PairCode) (*Initiator, error) {
	if !validCodeID(code.id) {
		return nil, ErrPairCode
	}
	psk := code.PSK()
	defer clear(psk)
	return newInitiator(ModePair, systemEntropy{}, nil, nil, psk, code.id)
}

// NewHubInitiator starts hub mode on channel H. psk comes from HubPSK.
func NewHubInitiator(psk []byte) (*Initiator, error) {
	return newInitiator(ModeHub, systemEntropy{}, nil, nil, psk, "")
}

// NewControlInitiator starts control mode on channel C. hub is the pinned
// hub key H from the agent credential.
func NewControlInitiator(hub *PublicKey) (*Initiator, error) {
	return newInitiator(ModeControl, systemEntropy{}, nil, hub, nil, "")
}

func newInitiator(mode Mode, rnd entropy, device *PrivateKey, peer *PublicKey, psk []byte, codeID string) (*Initiator, error) {
	switch mode {
	case ModeDevice:
		if device == nil || peer == nil {
			return nil, fmt.Errorf("%w: device mode needs device and node keys", ErrKey)
		}
	case ModeControl:
		if peer == nil {
			return nil, fmt.Errorf("%w: control mode needs the hub key", ErrKey)
		}
	case ModePair, ModeHub:
		if len(psk) != secretSize {
			return nil, fmt.Errorf("%w: psk is %d bytes, want %d", ErrKey, len(psk), secretSize)
		}
	}
	eph, err := rnd.generateKey()
	if err != nil {
		return nil, err
	}
	i := &Initiator{mode: mode, eph: eph, device: device, peer: peer, psk: bytes.Clone(psk)}
	b := Header{Channel: mode.channel(), Kind: KindHello}.Append(make([]byte, 0, HeaderSize+helloSize(mode)))
	b = append(b, byte(mode))
	switch mode {
	case ModeDevice, ModeControl:
		kid := peer.KeyID()
		b = append(b, kid[:]...)
		b = append(b, eph.pub.raw...)
		ss, ct, err := rnd.encapsulate(peer)
		if err != nil {
			return nil, err
		}
		i.ssPeer = ss
		b = append(b, ct...)
		if mode == ModeDevice {
			aead, err := deviceIDCipher(b, peer, ss)
			if err != nil {
				i.Close()
				return nil, err
			}
			id := device.pub.deviceID()
			b = aead.Seal(b, zeroNonce[:], id[:], bytes.Clone(b))
		}
	case ModePair:
		b = append(b, codeID...)
		b = append(b, eph.pub.raw...)
	case ModeHub:
		b = append(b, eph.pub.raw...)
	}
	i.hello = b
	return i, nil
}

// Mode returns the handshake mode.
func (i *Initiator) Mode() Mode { return i.mode }

// Hello returns the hello frame to send first.
func (i *Initiator) Hello() []byte { return bytes.Clone(i.hello) }

// ReadReply reads the reply frame and returns the confirm frame, data seq
// 0, which must be sent next. In device and control mode it checks tag_r
// and returns the Session; application data then starts at seq 1. In pair
// and hub mode the Session comes from ReadConfirm. An alert frame returns
// a *PeerAlert.
func (i *Initiator) ReadReply(frame []byte) (confirm []byte, s *Session, err error) {
	if i.state != stateStart {
		return nil, nil, ErrState
	}
	defer func() {
		if err != nil {
			i.fail()
		}
	}()
	payload, err := expectFrame(frame, i.mode, KindReply, replySize(i.mode))
	if err != nil {
		return nil, nil, err
	}
	var ikm, binding, reply, tagR []byte
	defer func() { clear(ikm) }()
	switch i.mode {
	case ModeDevice:
		ssD, err := i.device.Decapsulate(payload[1 : 1+CiphertextSize])
		if err != nil {
			return nil, nil, err
		}
		ssE, err := i.eph.Decapsulate(payload[1+CiphertextSize : 1+2*CiphertextSize])
		if err != nil {
			clear(ssD)
			return nil, nil, err
		}
		ikm = concat(i.ssPeer, ssD, ssE)
		clearAll(ssD, ssE)
		nodeFP, deviceFP := i.peer.Fingerprint(), i.device.pub.Fingerprint()
		binding = concat(nodeFP[:], deviceFP[:])
		reply, tagR = frame[:len(frame)-confirmSize], frame[len(frame)-confirmSize:]
	case ModeControl:
		ssE, err := i.eph.Decapsulate(payload[1 : 1+CiphertextSize])
		if err != nil {
			return nil, nil, err
		}
		ikm = concat(i.ssPeer, ssE)
		clear(ssE)
		hubFP := i.peer.Fingerprint()
		binding = hubFP[:]
		reply, tagR = frame[:len(frame)-confirmSize], frame[len(frame)-confirmSize:]
	case ModePair, ModeHub:
		ssE, err := i.eph.Decapsulate(payload[1:])
		if err != nil {
			return nil, nil, err
		}
		ikm = concat(ssE, i.psk)
		clear(ssE)
		reply = frame
	}
	sch := newSchedule(i.mode, i.hello, reply, binding, ikm)
	defer sch.wipe()
	if tagR != nil && !hmac.Equal(tagR, sch.tagR()) {
		return nil, nil, fmt.Errorf("%w: responder tag", ErrConfirm)
	}
	sess := sch.session(i.mode, true)
	if i.mode == ModeDevice {
		sess.deviceID = i.device.pub.DeviceID()
	}
	confirm, err = sess.send.seal(sch.tagI())
	if err != nil {
		sess.Close()
		return nil, nil, err
	}
	i.dropKeys()
	if i.mode.psk() {
		i.session = sess
		i.tagR = sch.tagR()
		i.state = stateConfirm
		return confirm, nil, nil
	}
	i.state = stateDone
	return confirm, sess, nil
}

// ReadConfirm reads the responder confirm in pair and hub mode, data seq 0
// with plaintext tag_r, and returns the Session. Application data then
// starts at seq 1. An alert frame returns a *PeerAlert, a hint that the
// code or token was wrong.
func (i *Initiator) ReadConfirm(frame []byte) (s *Session, err error) {
	if i.state != stateConfirm {
		return nil, ErrState
	}
	defer func() {
		if err != nil {
			i.fail()
		}
	}()
	h, payload, err := ParseFrame(frame)
	if err != nil {
		return nil, err
	}
	if h.Kind == KindAlert && h.Channel == i.mode.channel() {
		return nil, &PeerAlert{Channel: h.Channel, Alert: Alert(payload[0])}
	}
	plaintext, err := i.session.recv.open(frame)
	if err != nil {
		return nil, fmt.Errorf("%w: %w", ErrConfirm, err)
	}
	if !hmac.Equal(plaintext, i.tagR) {
		return nil, fmt.Errorf("%w: responder tag", ErrConfirm)
	}
	s = i.session
	i.session = nil
	clear(i.tagR)
	i.state = stateDone
	return s, nil
}

// Close abandons the handshake and wipes its secrets. It does not close a
// Session already returned.
func (i *Initiator) Close() {
	if i.state != stateDone {
		i.fail()
	}
}

func (i *Initiator) fail() {
	i.state = stateFailed
	if i.session != nil {
		i.session.Close()
		i.session = nil
	}
	clear(i.tagR)
	i.dropKeys()
}

func (i *Initiator) dropKeys() {
	clearAll(i.ssPeer, i.psk)
	i.ssPeer, i.psk = nil, nil
	i.eph, i.device = nil, nil
}

// Responder runs the responder side of one handshake: node on channel N,
// hub on channels H and C.
//
// Pass the hello to ReadHello and send the reply. On error send
// AlertFrame(channel, alert) with the alert from AlertFor, then close.
// Pass the next frame to ReadConfirm. It returns the Session and, in pair
// and hub mode, a confirm frame to send before any data. A ReadConfirm
// error carries an alert in pair and hub mode only. In device and control
// mode close without an alert. Always call Close when done. It wipes
// secrets and counts an abandoned pair attempt.
type Responder struct {
	channel      Channel
	state        handshakeState
	rnd          entropy
	key          *PrivateKey
	psk          []byte
	devices      int
	lookupDevice func(deviceID string) (*PublicKey, bool)
	lookupCode   func(codeID string) ([]byte, error)
	pairFailed   func(codeID string)

	mode     Mode
	codeID   string
	deviceID string
	session  *Session
	tagI     []byte
	tagR     []byte
	// pairCount is set while a pair hello counts as a failed attempt
	// unless its confirm verifies.
	pairCount bool
}

// NodeConfig sets up a node responder on channel N. It answers device and
// pair hellos.
type NodeConfig struct {
	// Key is the node key A.
	Key *PrivateKey
	// Devices is the number of paired devices. Zero answers every device
	// hello with AlertUnpaired.
	Devices int
	// LookupDevice returns a paired device key by hex device ID. The key
	// must derive that ID.
	LookupDevice func(deviceID string) (*PublicKey, bool)
	// LookupCode returns psk_pair for a live pairing code ID. Any error
	// means no live code. The responder then answers with a decoy reply
	// under a random PSK, and the confirm fails with AlertBadCode as for a
	// wrong secret. So a hello never tells whether a code ID is live. Nil
	// treats every code ID as not live.
	LookupCode func(codeID string) (psk []byte, err error)
	// PairFailed counts one failed attempt on a live code. The responder
	// calls it once for every pair hello on a live code that ends without a
	// valid initiator confirm: malformed key, wrong tag or Close before
	// ReadConfirm. Decoy hellos never call it, so a flood of unknown code
	// IDs writes nothing and blocks no live code. Always Close the
	// responder, so abandoned attempts count too.
	PairFailed func(codeID string)
}

// NewNodeResponder answers one device or pair handshake on channel N.
func NewNodeResponder(cfg NodeConfig) (*Responder, error) {
	if cfg.Key == nil {
		return nil, fmt.Errorf("%w: node responder needs the node key", ErrKey)
	}
	return &Responder{
		channel:      ChannelNode,
		rnd:          systemEntropy{},
		key:          cfg.Key,
		devices:      cfg.Devices,
		lookupDevice: cfg.LookupDevice,
		lookupCode:   cfg.LookupCode,
		pairFailed:   cfg.PairFailed,
	}, nil
}

// NewHubResponder answers one hub handshake on channel H. psk comes from
// HubPSK.
func NewHubResponder(psk []byte) (*Responder, error) {
	if len(psk) != secretSize {
		return nil, fmt.Errorf("%w: psk is %d bytes, want %d", ErrKey, len(psk), secretSize)
	}
	return &Responder{channel: ChannelHub, rnd: systemEntropy{}, psk: bytes.Clone(psk)}, nil
}

// NewControlResponder answers one control handshake on channel C. key is
// the hub key H. The agent proves itself with its token in the first data
// frame after the confirm.
func NewControlResponder(key *PrivateKey) (*Responder, error) {
	if key == nil {
		return nil, fmt.Errorf("%w: control responder needs the hub key", ErrKey)
	}
	return &Responder{channel: ChannelControl, rnd: systemEntropy{}, key: key}, nil
}

// Mode returns the mode of the hello, or 0 before one was read.
func (r *Responder) Mode() Mode { return r.mode }

// CodeID returns the pairing code ID of a pair hello, or "".
func (r *Responder) CodeID() string { return r.codeID }

// DeviceID returns the hex device ID once a device hello opened, or "".
func (r *Responder) DeviceID() string { return r.deviceID }

func (r *Responder) accepts(m Mode) bool {
	switch r.channel {
	case ChannelNode:
		return m == ModeDevice || m == ModePair
	case ChannelHub:
		return m == ModeHub
	case ChannelControl:
		return m == ModeControl
	}
	return false
}

// ReadHello reads the hello frame and returns the reply frame. Every error
// carries an alert: get it with AlertFor.
func (r *Responder) ReadHello(frame []byte) (reply []byte, err error) {
	if r.state != stateStart {
		return nil, withAlert(AlertHandshake, ErrState)
	}
	defer func() {
		if err != nil {
			err = withAlert(AlertHandshake, err)
			r.fail()
		}
	}()
	h, payload, err := ParseFrame(frame)
	if err != nil {
		return nil, err
	}
	if h.Channel != r.channel || h.Kind != KindHello {
		return nil, frameError("got %s on channel %s, want hello on channel %s", h.Kind, h.Channel, r.channel)
	}
	mode := Mode(payload[0])
	if !r.accepts(mode) {
		return nil, frameError("mode %s on channel %s", mode, r.channel)
	}
	if len(payload) != helloSize(mode) {
		return nil, frameError("%s hello payload is %d bytes, want %d", mode, len(payload), helloSize(mode))
	}
	r.mode = mode
	switch mode {
	case ModeDevice:
		return r.helloDevice(frame, payload)
	case ModePair:
		return r.helloPair(frame, payload)
	case ModeHub:
		return r.helloPSK(frame, payload[1:], r.psk)
	default:
		return r.helloControl(frame, payload)
	}
}

// helloDevice checks, in order: node key ID (AlertNodeKey), any paired
// device (AlertUnpaired), sealed device ID (AlertUnknownDevice). Other
// failures get AlertHandshake.
func (r *Responder) helloDevice(frame, payload []byte) ([]byte, error) {
	own := r.key.pub
	kid := own.KeyID()
	if !bytes.Equal(payload[1:1+KeyIDSize], kid[:]) {
		return nil, &alertError{alert: AlertNodeKey, err: errors.New("seal: hello names another node key")}
	}
	if r.devices <= 0 {
		return nil, &alertError{alert: AlertUnpaired, err: errors.New("seal: node has no paired devices")}
	}
	rest := payload[1+KeyIDSize:]
	pkE, err := ParsePublicKey(rest[:PublicKeySize])
	if err != nil {
		return nil, err
	}
	ctA := rest[PublicKeySize : PublicKeySize+CiphertextSize]
	sealedID := rest[PublicKeySize+CiphertextSize:]
	ssA, err := r.key.Decapsulate(ctA)
	if err != nil {
		return nil, err
	}
	defer clear(ssA)
	p := frame[:len(frame)-len(sealedID)]
	aead, err := deviceIDCipher(p, own, ssA)
	if err != nil {
		return nil, err
	}
	rawID, err := aead.Open(nil, zeroNonce[:], sealedID, p)
	if err != nil {
		return nil, &alertError{alert: AlertUnknownDevice, err: errors.New("seal: sealed device ID did not open")}
	}
	deviceID := hex.EncodeToString(rawID)
	var pkD *PublicKey
	ok := false
	if r.lookupDevice != nil {
		pkD, ok = r.lookupDevice(deviceID)
	}
	if !ok || pkD == nil || pkD.DeviceID() != deviceID {
		return nil, &alertError{alert: AlertUnknownDevice, err: fmt.Errorf("seal: unknown device %s", deviceID)}
	}
	r.deviceID = deviceID
	ssD, ctD, err := r.rnd.encapsulate(pkD)
	if err != nil {
		return nil, err
	}
	defer clear(ssD)
	ssE, ctE, err := r.rnd.encapsulate(pkE)
	if err != nil {
		return nil, err
	}
	defer clear(ssE)
	reply := Header{Channel: ChannelNode, Kind: KindReply}.Append(make([]byte, 0, HeaderSize+replySize(ModeDevice)))
	reply = append(reply, byte(ModeDevice))
	reply = append(reply, ctD...)
	reply = append(reply, ctE...)
	ownFP, deviceFP := own.Fingerprint(), pkD.Fingerprint()
	ikm := concat(ssA, ssD, ssE)
	defer clear(ikm)
	return r.finishHello(frame, reply, concat(ownFP[:], deviceFP[:]), ikm)
}

func (r *Responder) helloPair(frame, payload []byte) ([]byte, error) {
	codeID := string(payload[1 : 1+PairCodeIDLength])
	if !validCodeID(codeID) {
		return nil, frameError("pair code ID is not base32")
	}
	r.codeID = codeID
	var psk []byte
	live := false
	if r.lookupCode != nil {
		p, err := r.lookupCode(codeID)
		psk, live = p, err == nil
	}
	if !live {
		// Decoy: same reply shape and work as a live code, so the hello
		// shows nothing. Nobody holds this PSK, so the confirm fails with
		// AlertBadCode. Nothing is counted, since no live code is at risk.
		decoy := make([]byte, secretSize)
		defer clear(decoy)
		if _, err := rand.Read(decoy); err != nil {
			return nil, err
		}
		return r.helloPSK(frame, payload[1+PairCodeIDLength:], decoy)
	}
	r.pairCount = true
	if len(psk) != secretSize {
		return nil, fmt.Errorf("%w: pairing psk is %d bytes, want %d", ErrKey, len(psk), secretSize)
	}
	return r.helloPSK(frame, payload[1+PairCodeIDLength:], psk)
}

// helloPSK answers pair and hub mode. The reply carries nothing derived
// from the PSK, so it gives no offline oracle.
func (r *Responder) helloPSK(frame, pkEBytes, psk []byte) ([]byte, error) {
	pkE, err := ParsePublicKey(pkEBytes)
	if err != nil {
		return nil, err
	}
	ssE, ctE, err := r.rnd.encapsulate(pkE)
	if err != nil {
		return nil, err
	}
	reply := Header{Channel: r.channel, Kind: KindReply}.Append(make([]byte, 0, HeaderSize+replySize(r.mode)))
	reply = append(reply, byte(r.mode))
	reply = append(reply, ctE...)
	ikm := concat(ssE, psk)
	clear(ssE)
	defer clear(ikm)
	return r.finishHello(frame, reply, nil, ikm)
}

func (r *Responder) helloControl(frame, payload []byte) ([]byte, error) {
	own := r.key.pub
	kid := own.KeyID()
	if !bytes.Equal(payload[1:1+KeyIDSize], kid[:]) {
		return nil, &alertError{alert: AlertNodeKey, err: errors.New("seal: hello names another hub key")}
	}
	rest := payload[1+KeyIDSize:]
	pkE, err := ParsePublicKey(rest[:PublicKeySize])
	if err != nil {
		return nil, err
	}
	ssH, err := r.key.Decapsulate(rest[PublicKeySize:])
	if err != nil {
		return nil, err
	}
	defer clear(ssH)
	ssE, ctE, err := r.rnd.encapsulate(pkE)
	if err != nil {
		return nil, err
	}
	defer clear(ssE)
	reply := Header{Channel: ChannelControl, Kind: KindReply}.Append(make([]byte, 0, HeaderSize+replySize(ModeControl)))
	reply = append(reply, byte(ModeControl))
	reply = append(reply, ctE...)
	ownFP := own.Fingerprint()
	ikm := concat(ssH, ssE)
	defer clear(ikm)
	return r.finishHello(frame, reply, ownFP[:], ikm)
}

// finishHello runs the key schedule and keeps the pending Session. In
// device and control mode it appends tag_r to the reply.
func (r *Responder) finishHello(hello, reply, binding, ikm []byte) ([]byte, error) {
	sch := newSchedule(r.mode, hello, reply, binding, ikm)
	defer sch.wipe()
	r.session = sch.session(r.mode, false)
	r.session.deviceID = r.deviceID
	r.tagI = sch.tagI()
	if r.mode.psk() {
		r.tagR = sch.tagR()
	} else {
		reply = append(reply, sch.tagR()...)
	}
	clear(r.psk)
	r.psk = nil
	r.state = stateConfirm
	return reply, nil
}

// confirmAlert is the alert for a failed initiator confirm. Only PSK modes
// send one.
func (r *Responder) confirmAlert() (Alert, bool) {
	switch r.mode {
	case ModePair:
		return AlertBadCode, true
	case ModeHub:
		return AlertAuth, true
	}
	return 0, false
}

// ReadConfirm reads the initiator confirm, data seq 0 with plaintext
// exactly tag_i, and returns the Session. In pair and hub mode it also
// returns the responder confirm frame, data seq 0 with tag_r. Send it
// before any data. Application data then starts at seq 1 on both sides.
// In device and control mode confirm is nil and data starts at seq 0.
func (r *Responder) ReadConfirm(frame []byte) (confirm []byte, s *Session, err error) {
	if r.state != stateConfirm {
		return nil, nil, ErrState
	}
	plaintext, err := r.session.recv.open(frame)
	if err == nil && !hmac.Equal(plaintext, r.tagI) {
		err = errors.New("initiator tag mismatch")
	}
	if err != nil {
		err = fmt.Errorf("%w: %w", ErrConfirm, err)
		if alert, ok := r.confirmAlert(); ok {
			err = &alertError{alert: alert, err: err}
		}
		r.fail()
		return nil, nil, err
	}
	if r.mode.psk() {
		confirm, err = r.session.send.seal(r.tagR)
		if err != nil {
			r.fail()
			return nil, nil, err
		}
	}
	s = r.session
	r.session = nil
	clearAll(r.tagI, r.tagR)
	r.pairCount = false
	r.state = stateDone
	return confirm, s, nil
}

// Close abandons the handshake and wipes its secrets. It does not close a
// Session already returned.
func (r *Responder) Close() {
	if r.state != stateDone {
		r.fail()
	}
}

func (r *Responder) fail() {
	r.state = stateFailed
	if r.session != nil {
		r.session.Close()
		r.session = nil
	}
	clearAll(r.tagI, r.tagR, r.psk)
	r.psk = nil
	if r.pairCount {
		r.pairCount = false
		if r.pairFailed != nil {
			r.pairFailed(r.codeID)
		}
	}
}
