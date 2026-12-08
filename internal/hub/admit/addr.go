// Package admit holds the checks the hub runs on a socket that has not
// authenticated yet, before it spends key work on it: the client address
// and a cap on sockets that wait in their handshake. It also closes such
// a socket within a short grace. Browser sockets on /_relay and agent
// control links on /_agent share it.
package admit

import (
	"net"
	"net/http"
	"net/netip"
	"strings"
)

// ClientAddr is the address in logs and in the connection list. No limit
// keys on it.
//
// It is the host of the TCP peer. When the server listens on a unix socket
// or the peer is loopback, the peer is treated as a local proxy, and the
// first X-Forwarded-For entry names the client. A direct client on the LAN
// could write that header too, so from any other peer it is ignored. An
// entry that is not an IP address is ignored as well. An IPv4 mapped IPv6
// address comes back as plain IPv4, so one host is one key.
//
// A unix socket peer without the header has no address and gives "".
func ClientAddr(r *http.Request) string {
	unix := isUnixListener(r)
	peer := ""
	if !unix {
		peer = r.RemoteAddr
		if host, _, err := net.SplitHostPort(peer); err == nil {
			peer = host
		}
	}
	ip, err := netip.ParseAddr(peer)
	if unix || (err == nil && ip.Unmap().IsLoopback()) {
		if fwd, ok := firstForwarded(r.Header.Values("X-Forwarded-For")); ok {
			return fwd
		}
	}
	if err == nil {
		return ip.Unmap().String()
	}
	return peer
}

// isUnixListener reports whether the request came in on a unix socket.
func isUnixListener(r *http.Request) bool {
	addr, ok := r.Context().Value(http.LocalAddrContextKey).(net.Addr)
	return ok && addr != nil && (addr.Network() == "unix" || addr.Network() == "unixpacket")
}

// firstForwarded returns the first entry of X-Forwarded-For when it is an
// IP address, with or without a port.
func firstForwarded(values []string) (string, bool) {
	if len(values) == 0 {
		return "", false
	}
	first, _, _ := strings.Cut(values[0], ",")
	first = strings.TrimSpace(first)
	if ap, err := netip.ParseAddrPort(first); err == nil {
		return ap.Addr().Unmap().String(), true
	}
	first = strings.TrimSuffix(strings.TrimPrefix(first, "["), "]")
	if ip, err := netip.ParseAddr(first); err == nil {
		return ip.Unmap().String(), true
	}
	return "", false
}
