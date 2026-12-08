package admit

import (
	"context"
	"net"
	"net/http"
	"net/http/httptest"
	"sync"
	"testing"
)

func TestClientAddr(t *testing.T) {
	unix := &net.UnixAddr{Name: "/run/tmuxde/http.sock", Net: "unix"}
	tcp := &net.TCPAddr{IP: net.IPv4(127, 0, 0, 1), Port: 24200}
	tests := []struct {
		name   string
		local  net.Addr
		remote string
		xff    []string
		want   string
	}{
		{"loopback peer", tcp, "127.0.0.1:5000", nil, "127.0.0.1"},
		{"loopback peer forwards", tcp, "127.0.0.1:5000", []string{"192.0.2.7, 10.0.0.1"}, "192.0.2.7"},
		{"ipv6 loopback forwards", tcp, "[::1]:5000", []string{"2001:db8::7"}, "2001:db8::7"},
		{"mapped loopback forwards", tcp, "[::ffff:127.0.0.1]:5000", []string{"192.0.2.7"}, "192.0.2.7"},
		{"first header only", tcp, "127.0.0.1:5000", []string{"192.0.2.7", "192.0.2.8"}, "192.0.2.7"},
		{"forwarded with port", tcp, "127.0.0.1:5000", []string{"192.0.2.7:443"}, "192.0.2.7"},
		{"forwarded bracketed v6", tcp, "127.0.0.1:5000", []string{"[2001:db8::7]"}, "2001:db8::7"},
		{"forwarded mapped", tcp, "127.0.0.1:5000", []string{"::ffff:192.0.2.7"}, "192.0.2.7"},
		{"forwarded garbage ignored", tcp, "127.0.0.1:5000", []string{"nonsense"}, "127.0.0.1"},
		{"forwarded empty ignored", tcp, "127.0.0.1:5000", []string{""}, "127.0.0.1"},
		// A LAN peer could forge the header. Its own address counts.
		{"lan peer ignored", tcp, "192.168.1.9:5000", []string{"10.0.0.1"}, "192.168.1.9"},
		{"lan peer", tcp, "192.168.1.9:5000", nil, "192.168.1.9"},
		{"mapped peer", tcp, "[::ffff:192.0.2.7]:5000", nil, "192.0.2.7"},
		{"no local address", nil, "192.0.2.7:5000", nil, "192.0.2.7"},
		{"unix forwards", unix, "@", []string{"192.0.2.9"}, "192.0.2.9"},
		{"unix forwards with port", unix, "@", []string{"[2001:db8::1]:443"}, "2001:db8::1"},
		{"unix without header", unix, "@", nil, ""},
		{"unix garbage header", unix, "", []string{"nonsense"}, ""},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			r := httptest.NewRequest(http.MethodGet, "/_relay", nil)
			r.RemoteAddr = tt.remote
			for _, v := range tt.xff {
				r.Header.Add("X-Forwarded-For", v)
			}
			if tt.local != nil {
				r = r.WithContext(context.WithValue(r.Context(), http.LocalAddrContextKey, tt.local))
			}
			if got := ClientAddr(r); got != tt.want {
				t.Fatalf("ClientAddr = %q, want %q", got, tt.want)
			}
		})
	}
}

func TestGate(t *testing.T) {
	g := NewGate(2)
	a1, ok := g.Enter()
	if !ok {
		t.Fatal("first slot refused")
	}
	a2, ok := g.Enter()
	if !ok {
		t.Fatal("second slot refused")
	}
	if _, ok := g.Enter(); ok {
		t.Fatal("slot allowed past the cap")
	}
	a1()
	a1()
	if g.Waiting() != 1 {
		t.Fatalf("Waiting = %d after a double release, want 1", g.Waiting())
	}
	b1, ok := g.Enter()
	if !ok {
		t.Fatal("released slot not reused")
	}
	a2()
	b1()
	if g.Waiting() != 0 {
		t.Fatalf("Waiting = %d after all releases", g.Waiting())
	}
}

func TestGateConcurrent(t *testing.T) {
	g := NewGate(8)
	var wg sync.WaitGroup
	for range 64 {
		wg.Go(func() {
			for range 100 {
				if release, ok := g.Enter(); ok {
					release()
				}
			}
		})
	}
	wg.Wait()
	if g.Waiting() != 0 {
		t.Fatalf("Waiting = %d, want 0", g.Waiting())
	}
}
