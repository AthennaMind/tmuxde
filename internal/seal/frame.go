package seal

import (
	"encoding/binary"
	"errors"
	"fmt"
	"strconv"
)

// Version is the frame version byte.
const Version = 2

// Frame sizes and limits.
const (
	// HeaderSize is the frame header: version, channel, kind and seq.
	HeaderSize = 11
	// TagSize is the AES-GCM tag size.
	TagSize = 16
	// Overhead is what sealing adds to a plaintext: header plus tag.
	Overhead = HeaderSize + TagSize
	// MaxC2SPlaintext caps one plaintext from initiator to responder.
	MaxC2SPlaintext = 1 << 20
	// MaxS2CPlaintext caps one plaintext from responder to initiator.
	MaxS2CPlaintext = 2 << 20
	// MaxFrameSize is the largest valid frame of any kind.
	MaxFrameSize = MaxS2CPlaintext + Overhead
	// SeqLimit is the first sequence number that is never used. A
	// direction closes when it gets there.
	SeqLimit = 1 << 40
)

// Errors. Every error closes the socket. Callers log them and never send
// their text to the peer.
var (
	// ErrFrame reports a malformed or unexpected frame.
	ErrFrame = errors.New("seal: malformed frame")
	// ErrSequence reports a replayed, reordered or missing data frame.
	ErrSequence = errors.New("seal: unexpected sequence number")
	// ErrDecrypt reports a data frame or chunk that failed to open.
	ErrDecrypt = errors.New("seal: decryption failed")
	// ErrTooLarge reports a plaintext above the direction limit.
	ErrTooLarge = errors.New("seal: plaintext too large")
	// ErrExhausted reports a direction that reached SeqLimit.
	ErrExhausted = errors.New("seal: sequence space exhausted")
	// ErrClosed reports use after Close.
	ErrClosed = errors.New("seal: closed")
	// ErrConfirm reports a wrong or missing confirm tag.
	ErrConfirm = errors.New("seal: handshake confirm failed")
	// ErrState reports a handshake step called out of order.
	ErrState = errors.New("seal: handshake step out of order")
)

// Channel is the frame channel byte.
type Channel uint8

// Channels.
const (
	// ChannelHub is H, between browser and hub.
	ChannelHub Channel = 0
	// ChannelNode is N, between device and node.
	ChannelNode Channel = 1
	// ChannelControl is C, between agent and hub.
	ChannelControl Channel = 2
	// ChannelStream is an update stream between agent and hub.
	ChannelStream Channel = 3
)

func (c Channel) valid() bool { return c <= ChannelStream }

func (c Channel) String() string {
	switch c {
	case ChannelHub:
		return "hub"
	case ChannelNode:
		return "node"
	case ChannelControl:
		return "control"
	case ChannelStream:
		return "stream"
	}
	return "channel(" + strconv.Itoa(int(c)) + ")"
}

// Kind is the frame kind byte.
type Kind uint8

// Frame kinds.
const (
	KindHello Kind = 1
	KindReply Kind = 2
	KindData  Kind = 3
	KindAlert Kind = 4
)

func (k Kind) String() string {
	switch k {
	case KindHello:
		return "hello"
	case KindReply:
		return "reply"
	case KindData:
		return "data"
	case KindAlert:
		return "alert"
	}
	return "kind(" + strconv.Itoa(int(k)) + ")"
}

// Mode is the handshake mode, the first hello and reply payload byte.
// Update stream sessions have mode 0, since they run no handshake.
type Mode uint8

// Handshake modes.
const (
	ModeDevice  Mode = 1
	ModePair    Mode = 2
	ModeHub     Mode = 3
	ModeControl Mode = 4
)

func (m Mode) String() string {
	switch m {
	case ModeDevice:
		return "device"
	case ModePair:
		return "pair"
	case ModeHub:
		return "hub"
	case ModeControl:
		return "control"
	case 0:
		return "stream"
	}
	return "mode(" + strconv.Itoa(int(m)) + ")"
}

// channel is the channel a mode runs on.
func (m Mode) channel() Channel {
	switch m {
	case ModeHub:
		return ChannelHub
	case ModeControl:
		return ChannelControl
	case 0:
		return ChannelStream
	}
	return ChannelNode
}

// psk reports a mode keyed by a pre-shared key. In these modes the
// initiator confirms first.
func (m Mode) psk() bool { return m == ModePair || m == ModeHub }

// Alert is a one byte failure code sent before keys exist. It implements
// error so responder errors can carry it.
type Alert uint8

// Alerts.
const (
	AlertVersion       Alert = 1
	AlertUnpaired      Alert = 2
	AlertUnknownDevice Alert = 3
	AlertBadCode       Alert = 4
	AlertAuth          Alert = 5
	AlertNodeKey       Alert = 6
	// AlertHandshake covers a malformed hello, a decrypt failure and an
	// unknown mode.
	AlertHandshake Alert = 7
	// AlertBusy means rate limited.
	AlertBusy Alert = 8
)

func (a Alert) valid() bool { return a >= AlertVersion && a <= AlertBusy }

func (a Alert) String() string {
	switch a {
	case AlertVersion:
		return "version"
	case AlertUnpaired:
		return "unpaired"
	case AlertUnknownDevice:
		return "unknown-device"
	case AlertBadCode:
		return "bad-code"
	case AlertAuth:
		return "auth"
	case AlertNodeKey:
		return "node-key"
	case AlertHandshake:
		return "handshake"
	case AlertBusy:
		return "busy"
	}
	return "alert(" + strconv.Itoa(int(a)) + ")"
}

func (a Alert) Error() string { return "seal: alert " + a.String() }

// AlertFor reports the alert a responder sends for err. ok is false when
// the socket closes without an alert, for example after keys exist.
func AlertFor(err error) (alert Alert, ok bool) {
	if errors.As(err, &alert) {
		return alert, true
	}
	return 0, false
}

// alertError ties an alert to its cause. errors.Is and errors.As see both.
type alertError struct {
	alert Alert
	err   error
}

func (e *alertError) Error() string {
	return e.err.Error() + " (alert " + e.alert.String() + ")"
}

func (e *alertError) Unwrap() []error { return []error{e.alert, e.err} }

// withAlert attaches alert to err unless err already carries one.
func withAlert(alert Alert, err error) error {
	if _, ok := AlertFor(err); ok {
		return err
	}
	return &alertError{alert: alert, err: err}
}

// PeerAlert is the error an initiator returns when the responder sent an
// alert. Alerts are unauthenticated hints. Never delete keys or pins
// because of one.
type PeerAlert struct {
	Channel Channel
	Alert   Alert
}

func (e *PeerAlert) Error() string {
	return "seal: peer sent alert " + e.Alert.String() + " on channel " + e.Channel.String()
}

// Header is the 11 byte frame header.
type Header struct {
	Channel Channel
	Kind    Kind
	// Seq is the data frame sequence number. It is 0 for other kinds.
	Seq uint64
}

// Append appends the encoded header to b.
func (h Header) Append(b []byte) []byte {
	b = append(b, Version, byte(h.Channel), byte(h.Kind))
	return binary.BigEndian.AppendUint64(b, h.Seq)
}

func (h Header) put(b []byte) {
	b[0] = Version
	b[1] = byte(h.Channel)
	b[2] = byte(h.Kind)
	binary.BigEndian.PutUint64(b[3:HeaderSize], h.Seq)
}

func frameError(format string, args ...any) error {
	return fmt.Errorf("%w: "+format, append([]any{ErrFrame}, args...)...)
}

// ParseFrame checks a frame and splits it into header and payload. The
// payload aliases frame. It checks version, channel, kind, size, that seq
// is 0 unless kind is data, and that an alert payload is one known code.
// A wrong version carries AlertVersion.
func ParseFrame(frame []byte) (Header, []byte, error) {
	if len(frame) < HeaderSize {
		return Header{}, nil, frameError("%d bytes is shorter than a header", len(frame))
	}
	if frame[0] != Version {
		return Header{}, nil, &alertError{alert: AlertVersion, err: frameError("version %d", frame[0])}
	}
	if len(frame) > MaxFrameSize {
		return Header{}, nil, frameError("%d bytes is above the frame limit", len(frame))
	}
	h := Header{
		Channel: Channel(frame[1]),
		Kind:    Kind(frame[2]),
		Seq:     binary.BigEndian.Uint64(frame[3:HeaderSize]),
	}
	payload := frame[HeaderSize:]
	if !h.Channel.valid() {
		return Header{}, nil, frameError("unknown channel %d", frame[1])
	}
	switch h.Kind {
	case KindHello, KindReply:
		if len(payload) == 0 {
			return Header{}, nil, frameError("empty %s", h.Kind)
		}
	case KindAlert:
		if len(payload) != 1 {
			return Header{}, nil, frameError("alert payload is %d bytes", len(payload))
		}
		if !Alert(payload[0]).valid() {
			return Header{}, nil, frameError("unknown alert %d", payload[0])
		}
	case KindData:
		if len(payload) < TagSize {
			return Header{}, nil, frameError("data payload is %d bytes", len(payload))
		}
	default:
		return Header{}, nil, frameError("unknown kind %d", frame[2])
	}
	if h.Kind != KindData && h.Seq != 0 {
		return Header{}, nil, frameError("%s frame with seq %d", h.Kind, h.Seq)
	}
	return h, payload, nil
}

// AlertFrame builds an alert frame. Send it only before keys exist on that
// channel.
func AlertFrame(ch Channel, alert Alert) []byte {
	return append(Header{Channel: ch, Kind: KindAlert}.Append(make([]byte, 0, HeaderSize+1)), byte(alert))
}
