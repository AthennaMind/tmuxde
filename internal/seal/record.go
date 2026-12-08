package seal

import (
	"bytes"
	"crypto/cipher"
	"errors"
	"fmt"
	"sync"
)

// epochBits is the number of sequence bits per key epoch: epoch = seq >> 16.
const epochBits = 16

// direction is one record direction: a traffic secret, its current epoch
// key and the next sequence number. Its mutex keeps seal order equal to
// sequence order.
type direction struct {
	mu      sync.Mutex
	channel Channel
	limit   int
	secret  []byte // ts_e for the current epoch
	epoch   uint64
	aead    cipher.AEAD
	iv      [ivSize]byte
	seq     uint64 // next sequence number
	err     error  // sticky, set on failure or close
}

func newDirection(ch Channel, trafficSecret []byte, limit int) *direction {
	return &direction{channel: ch, limit: limit, secret: bytes.Clone(trafficSecret)}
}

// keys readies key_e and iv_e for seq. Epochs only move forward. Each step
// wipes the old traffic secret.
func (d *direction) keys(seq uint64) error {
	target := seq >> epochBits
	if d.aead != nil && d.epoch == target {
		return nil
	}
	for d.epoch < target {
		next := expand(d.secret, labelKeyUpdate, secretSize)
		clear(d.secret)
		d.secret = next
		d.epoch++
	}
	key := expand(d.secret, labelKey, secretSize)
	defer clear(key)
	iv := expand(d.secret, labelIV, ivSize)
	defer clear(iv)
	aead, err := newGCM(key)
	if err != nil {
		return err
	}
	d.aead = aead
	copy(d.iv[:], iv)
	return nil
}

// nonce is iv_e XOR (0^4 ‖ u64(seq)).
func (d *direction) nonce(seq uint64) []byte {
	n := d.iv
	for i := range 8 {
		n[4+i] ^= byte(seq >> (56 - 8*i))
	}
	return n[:]
}

// sealLocked seals one data frame. The caller holds d.mu.
func (d *direction) sealLocked(plaintext []byte) ([]byte, error) {
	if d.err != nil {
		return nil, d.err
	}
	if len(plaintext) > d.limit {
		return nil, fmt.Errorf("%w: %d bytes, limit %d", ErrTooLarge, len(plaintext), d.limit)
	}
	if d.seq >= SeqLimit {
		d.err = ErrExhausted
		return nil, d.err
	}
	if err := d.keys(d.seq); err != nil {
		d.err = err
		return nil, err
	}
	var header [HeaderSize]byte
	Header{Channel: d.channel, Kind: KindData, Seq: d.seq}.put(header[:])
	frame := make([]byte, HeaderSize, HeaderSize+len(plaintext)+TagSize)
	copy(frame, header[:])
	frame = d.aead.Seal(frame, d.nonce(d.seq), plaintext, header[:])
	d.seq++
	return frame, nil
}

func (d *direction) seal(plaintext []byte) ([]byte, error) {
	d.mu.Lock()
	defer d.mu.Unlock()
	return d.sealLocked(plaintext)
}

// open opens one data frame and returns its raw plaintext. Any failure
// closes the direction for good.
func (d *direction) open(frame []byte) ([]byte, error) {
	d.mu.Lock()
	defer d.mu.Unlock()
	if d.err != nil {
		return nil, d.err
	}
	plaintext, err := d.openLocked(frame)
	if err != nil {
		d.err = err
		return nil, err
	}
	return plaintext, nil
}

func (d *direction) openLocked(frame []byte) ([]byte, error) {
	h, payload, err := ParseFrame(frame)
	if err != nil {
		return nil, err
	}
	if h.Kind != KindData {
		return nil, frameError("%s frame after keys exist", h.Kind)
	}
	if h.Channel != d.channel {
		return nil, frameError("channel %s, want %s", h.Channel, d.channel)
	}
	if d.seq >= SeqLimit {
		return nil, ErrExhausted
	}
	if h.Seq != d.seq {
		return nil, fmt.Errorf("%w: got %d, want %d", ErrSequence, h.Seq, d.seq)
	}
	if len(payload)-TagSize > d.limit {
		return nil, fmt.Errorf("%w: %d bytes, limit %d", ErrTooLarge, len(payload)-TagSize, d.limit)
	}
	if err := d.keys(h.Seq); err != nil {
		return nil, err
	}
	var header [HeaderSize]byte
	copy(header[:], frame)
	plaintext, err := d.aead.Open(nil, d.nonce(h.Seq), payload, header[:])
	if err != nil {
		return nil, ErrDecrypt
	}
	d.seq++
	return plaintext, nil
}

func (d *direction) close() {
	d.mu.Lock()
	defer d.mu.Unlock()
	clear(d.secret)
	d.secret = nil
	d.aead = nil
	clear(d.iv[:])
	d.err = ErrClosed
}

// Session is an established channel: one sealing and one opening
// direction with independent sequence counters. Handshakes and
// StreamSession create sessions. Data frames start at the sequence the
// handshake left: 1 after a confirm this side sent, else 0.
type Session struct {
	mode      Mode
	channel   Channel
	initiator bool
	deviceID  string
	send      *direction
	recv      *direction

	mu       sync.Mutex
	exporter []byte // control mode only
}

// newSession builds a session from ts_i and ts_r. The initiator seals with
// ts_i and opens with ts_r. Initiator to responder plaintext is capped at
// MaxC2SPlaintext, the other way at MaxS2CPlaintext.
func newSession(mode Mode, initiator bool, tsI, tsR []byte) *Session {
	ch := mode.channel()
	s := &Session{mode: mode, channel: ch, initiator: initiator}
	c2s := newDirection(ch, tsI, MaxC2SPlaintext)
	s2c := newDirection(ch, tsR, MaxS2CPlaintext)
	if initiator {
		s.send, s.recv = c2s, s2c
	} else {
		s.send, s.recv = s2c, c2s
	}
	return s
}

// Mode returns the handshake mode, or 0 for an update stream.
func (s *Session) Mode() Mode { return s.mode }

// Channel returns the frame channel.
func (s *Session) Channel() Channel { return s.channel }

// Initiator reports whether this side started the handshake.
func (s *Session) Initiator() bool { return s.initiator }

// DeviceID returns the hex device ID in device mode, else "".
func (s *Session) DeviceID() string { return s.deviceID }

// Seal seals one plaintext into a data frame. Frames must reach the socket
// in the order Seal returns them. With more than one writer, use SealTo.
// A plaintext above the limit fails without using a sequence number.
func (s *Session) Seal(plaintext []byte) ([]byte, error) {
	return s.send.seal(plaintext)
}

// SealTo seals one plaintext and calls send with the frame while it still
// holds the direction lock. send must enqueue or write the frame and not
// call back into this session. If send fails, the session stops sealing,
// since the peer would see a sequence gap.
func (s *Session) SealTo(plaintext []byte, send func(frame []byte) error) error {
	d := s.send
	d.mu.Lock()
	defer d.mu.Unlock()
	frame, err := d.sealLocked(plaintext)
	if err != nil {
		return err
	}
	if err := send(frame); err != nil {
		d.err = fmt.Errorf("seal: frame %d not sent: %w", d.seq-1, err)
		return err
	}
	return nil
}

// Open opens one data frame. It checks channel, kind and exact sequence,
// then strips trailing zero bytes, which are reserved for padding. Any
// error is final: close the socket.
func (s *Session) Open(frame []byte) ([]byte, error) {
	plaintext, err := s.recv.open(frame)
	if err != nil {
		return nil, err
	}
	return bytes.TrimRight(plaintext, "\x00"), nil
}

// StreamSession derives keys for one update stream from a control session
// and a stream ticket. The stream runs no handshake and both directions
// start at seq 0. The agent stays the initiator.
func (s *Session) StreamSession(ticket string) (*Session, error) {
	if s.mode != ModeControl {
		return nil, errors.New("seal: update stream keys need a control session")
	}
	if ticket == "" {
		return nil, errors.New("seal: empty stream ticket")
	}
	s.mu.Lock()
	exporter := s.exporter
	if exporter == nil {
		s.mu.Unlock()
		return nil, ErrClosed
	}
	tsI, tsR := streamSecrets(exporter, ticket)
	s.mu.Unlock()
	defer clearAll(tsI, tsR)
	return newSession(0, s.initiator, tsI, tsR), nil
}

// streamSecrets derives ss_t = Expand(exp, "tmuxde v2 stream " ‖ ticket)
// and from it ts_i and ts_r.
func streamSecrets(exporter []byte, ticket string) (tsI, tsR []byte) {
	ss := expand(exporter, labelStream+ticket, secretSize)
	defer clear(ss)
	return expand(ss, labelC2S, secretSize), expand(ss, labelS2C, secretSize)
}

// Close wipes the keys. Later calls fail with ErrClosed.
func (s *Session) Close() {
	s.send.close()
	s.recv.close()
	s.mu.Lock()
	clear(s.exporter)
	s.exporter = nil
	s.mu.Unlock()
}
