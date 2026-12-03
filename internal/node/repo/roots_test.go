package repo

import (
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"tmuxde/internal/protocol"
	"tmuxde/internal/protocol/client"
)

// TestRootsSkipsDependenciesAndDeepFolders needs no Git. Discovery only
// looks for the marker.
func TestRootsSkipsDependenciesAndDeepFolders(t *testing.T) {
	base := tempBase(t)
	marker := func(parts ...string) string {
		dir := filepath.Join(append([]string{base}, parts...)...)
		mustMkdir(t, filepath.Join(dir, ".git"))
		return dir
	}
	deep := func(prefix string, levels int) []string {
		parts := make([]string, levels)
		for i := range parts {
			parts[i] = prefix + strings.Repeat("x", i)
		}
		return parts
	}
	app := marker("app")
	limit := marker(deep("d", defaultScanDepth)...)
	marker(deep("e", defaultScanDepth+1)...)
	skipped := []string{"node_modules", ".venv"}
	for _, name := range skipped {
		marker(name, "pkg")
	}
	s := newService(newTestGuard(t, []string{base}, nil), Options{ScanExclude: skipped})
	got := as[*protocol.RepoRoots](t, request(t, s, base, client.RepoRequest{Action: "roots"}))
	want := []string{app, limit}
	slices.Sort(want)
	if got.Truncated || !slices.Equal(got.Roots, want) {
		t.Fatalf("roots = %+v, want %v", got, want)
	}
}

// TestWorkspaceSkipsTheRequestedRoot checks that the pane's own work tree
// comes back without a summary, so no Git runs for it.
func TestWorkspaceSkipsTheRequestedRoot(t *testing.T) {
	base := tempBase(t)
	mustMkdir(t, filepath.Join(base, ".git"))
	s := newService(newTestGuard(t, []string{base}, nil), Options{})
	got := as[*protocol.RepoWorkspace](t, request(t, s, base, client.RepoRequest{Action: "workspace"}))
	if got.Truncated || len(got.Roots) != 1 || got.Roots[0].Root != base || got.Roots[0].Summary != nil || got.Roots[0].Error != nil {
		t.Fatalf("workspace = %+v", got)
	}
}

func TestRootsDepthOption(t *testing.T) {
	base := tempBase(t)
	near := filepath.Join(base, "a")
	mustMkdir(t, filepath.Join(near, ".git"))
	mustMkdir(t, filepath.Join(base, "b", "c", ".git"))
	s := newService(newTestGuard(t, []string{base}, nil), Options{ScanDepth: 1})
	got := as[*protocol.RepoRoots](t, request(t, s, base, client.RepoRequest{Action: "roots"}))
	if got.Truncated || !slices.Equal(got.Roots, []string{near}) {
		t.Fatalf("roots = %+v, want %v", got, near)
	}
}
