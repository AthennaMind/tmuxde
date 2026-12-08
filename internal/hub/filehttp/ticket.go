package filehttp

import (
	"context"
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/binary"
	"time"

	"tmuxde/internal/hub/ws"
	"tmuxde/internal/protocol"
	"tmuxde/internal/protocol/client"
	"tmuxde/internal/protocol/server"
)

// TicketTTL is how long a ticket opens /file. A media element cannot send
// headers, so the ticket rides in the query. It names one machine and one
// file ID. It works for any number of reads of that file ID until it
// expires, since media seeking makes many range requests. The browser asks
// for a new one on 403.
const TicketTTL = 10 * time.Minute

// ticketBytes is the decoded size: 8 bytes of expiry in Unix seconds and
// a SHA-256 MAC.
const ticketBytes = 8 + sha256.Size

// ticketLabel separates ticket MACs from any other use of the key.
const ticketLabel = "tmuxde file ticket v2"

// newTicketKey draws the signing key. It lives as long as the process, so
// a restart voids every ticket.
func newTicketKey() []byte {
	key := make([]byte, 32)
	if _, err := rand.Read(key); err != nil {
		panic("filehttp: ticket key: " + err.Error())
	}
	return key
}

// Ops returns the file:ticket hub request. Only a socket that passed the
// hub handshake reaches it, so a ticket proves AUTH_TOKEN.
func (h *Handler) Ops() map[string]ws.Op {
	return map[string]ws.Op{protocol.HubOpFileTicket: {Run: h.runTicket}}
}

func (h *Handler) runTicket(_ context.Context, req *client.HubRequest) (*server.HubOutcome, error) {
	if req.Machine == nil || !protocol.MachineIDPattern.MatchString(*req.Machine) {
		return nil, server.NewHubError(server.HubCodeInvalidRequest, "machine is required")
	}
	if req.FileID == nil || !protocol.FileIDPattern.MatchString(*req.FileID) {
		return nil, server.NewHubError(server.HubCodeInvalidRequest, "fileId is required")
	}
	ticket, expires := h.Ticket(*req.Machine, *req.FileID)
	return &server.HubOutcome{Op: protocol.HubOpFileTicket, Ticket: ticket, Expires: expires.UnixMilli()}, nil
}

// Ticket mints a ticket for one file ID on machine and returns it with its
// expiry.
func (h *Handler) Ticket(machine, fileID string) (string, time.Time) {
	exp := h.now().Add(TicketTTL).Truncate(time.Second)
	buf := make([]byte, ticketBytes)
	binary.BigEndian.PutUint64(buf[:8], uint64(exp.Unix()))
	copy(buf[8:], h.sign(buf[:8], machine, fileID))
	return base64.RawURLEncoding.EncodeToString(buf), exp
}

// sign is the MAC over the label, the expiry, the machine ID and the file
// ID. Each ID carries its length first, so no two pairs share an input.
func (h *Handler) sign(exp []byte, machine, fileID string) []byte {
	mac := hmac.New(sha256.New, h.ticketKey)
	mac.Write([]byte(ticketLabel))
	mac.Write(exp)
	for _, field := range []string{machine, fileID} {
		var n [4]byte
		binary.BigEndian.PutUint32(n[:], uint32(len(field)))
		mac.Write(n[:])
		mac.Write([]byte(field))
	}
	return mac.Sum(nil)
}

// ticketOK reports whether ticket opens fileID on machine now.
func (h *Handler) ticketOK(ticket, machine, fileID string) bool {
	if ticket == "" || machine == "" || fileID == "" {
		return false
	}
	// Strict refuses a second spelling of the same bytes.
	raw, err := base64.RawURLEncoding.Strict().DecodeString(ticket)
	if err != nil || len(raw) != ticketBytes {
		return false
	}
	if !hmac.Equal(raw[8:], h.sign(raw[:8], machine, fileID)) {
		return false
	}
	exp := time.Unix(int64(binary.BigEndian.Uint64(raw[:8])), 0)
	return h.now().Before(exp)
}
