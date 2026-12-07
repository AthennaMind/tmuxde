package files

import (
	"context"
	"errors"
	"path/filepath"
	"testing"

	"tmuxde/internal/node"
	"tmuxde/internal/trust"
)

// The trust files hold the node key, the hub key, paired devices and
// pairing secrets. They live in the config dir. The guard denies the whole
// config dir, so they need no rule of their own. This test keeps it so.
func TestGuardDeniesTrustFiles(t *testing.T) {
	f := newFixture(t)
	ctx := context.Background()
	defaultDir := filepath.Join(f.user, ".config", "tmuxde")
	mkdir(t, defaultDir)
	g, err := NewGuard([]string{f.user}, f.user, defaultDir)
	if err != nil {
		t.Fatal(err)
	}
	svc := New(g, Options{})

	tests := []struct {
		name  string
		guard *Guard
		svc   *Service
		dir   string
	}{
		{"configured config dir inside the root", f.guard, f.svc, f.serviceState},
		{"default config dir inside the root", g, svc, defaultDir},
		{"home .tmuxde", f.guard, f.svc, f.tmuxde},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			for _, name := range trust.Names() {
				p := filepath.Join(tt.dir, name)
				writeFile(t, p, "secret")
				if allowed(t, tt.guard, p) {
					t.Errorf("guard allows %s", p)
				}
				if tt.guard.Allowed(p) {
					t.Errorf("Allowed(%s) = true", p)
				}
				if _, _, err := tt.svc.Read(ctx, p); !errors.Is(err, node.ErrDenied) {
					t.Errorf("Read(%s) error = %v, want node.ErrDenied", p, err)
				}
				// A link in the allowed root that points at the file.
				link := filepath.Join(f.user, "link-"+filepath.Base(tt.dir)+"-"+name)
				symlink(t, p, link)
				if allowed(t, tt.guard, link) {
					t.Errorf("guard allows %s through %s", p, link)
				}
			}
		})
	}

	// A neighbour of the default config dir stays reachable.
	other := filepath.Join(f.user, ".config", "other", trust.DevicesFile)
	mkdir(t, filepath.Dir(other))
	writeFile(t, other, "{}")
	if !allowed(t, g, other) {
		t.Errorf("guard denies %s outside the config dir", other)
	}
}
