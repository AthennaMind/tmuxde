package admit

import "sync"

// Gate caps how many sockets wait in their handshake at once. A socket
// takes a slot before the hub reads its hello and gives it back once the
// handshake ends, whatever the outcome. So sockets that never finish cannot
// crowd out the rest for longer than their handshake timeout. The cap is
// one total, not per address: an address says little behind NAT or a proxy.
// Gate is safe for concurrent use.
type Gate struct {
	mu    sync.Mutex
	total int
	count int
}

// NewGate returns a gate with total slots. total must be positive.
func NewGate(total int) *Gate {
	if total < 1 {
		panic("admit: gate limit must be positive")
	}
	return &Gate{total: total}
}

// Enter takes a slot. It reports false when the gate is full. After a true
// result call release once the handshake has ended. Calling release again
// does nothing.
func (g *Gate) Enter() (release func(), ok bool) {
	g.mu.Lock()
	defer g.mu.Unlock()
	if g.count >= g.total {
		return func() {}, false
	}
	g.count++
	var once sync.Once
	return func() {
		once.Do(func() {
			g.mu.Lock()
			g.count--
			g.mu.Unlock()
		})
	}, true
}

// Waiting reports how many slots are taken.
func (g *Gate) Waiting() int {
	g.mu.Lock()
	defer g.mu.Unlock()
	return g.count
}
