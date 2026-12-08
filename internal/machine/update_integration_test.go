//go:build integration

package machine

import (
	"net/http/httptest"
	"strings"
	"testing"

	"tmuxde/internal/update"
)

func TestIntegrationUpdateStream(t *testing.T) {
	hub := newTestHub(t)
	site := httptest.NewTLSServer(hub)
	t.Cleanup(site.Close)
	n, _ := realNode(t)
	ep, _, _, _ := sealedNode(t, n, "updater")
	agent, record := newAgent(t, hub, site.URL, "updater")
	agent.Node = ep
	fixture := &updateFixture{}
	updateAgent(t, agent, fixture)
	connectAgent(t, hub, site, agent, record.ID)
	targets := hub.UpdateTargets()
	if len(targets) != 1 || targets[0].Info(t.Context()).ID != record.ID {
		t.Fatalf("inventory = %v", targets)
	}
	target := targets[0]
	pkg := update.Package{Tag: "v1.2.0", Asset: update.Asset{Size: 1}}
	if err := target.Stage(t.Context(), "transaction", pkg); err == nil {
		t.Fatal("agent accepted unsigned package")
	}
	if fixture.stages.Load() != 0 {
		t.Fatal("unsigned package reached installer")
	}
	// Rejected update stream must not disconnect machine control channel.
	updateRoundTrip(t, hub, fixture, testArchive(strings.Repeat("x", 1000)))
}
