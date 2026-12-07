package config

import (
	"os"
	"path/filepath"
	"strings"
	"testing"

	"tmuxde/internal/seal"
	"tmuxde/internal/trust"
)

// credential returns an agent credential line and the hub key it pins.
func credential(t *testing.T) (string, *seal.PublicKey) {
	t.Helper()
	key, err := seal.GenerateKey()
	if err != nil {
		t.Fatal(err)
	}
	return trust.FormatCredential(strings.Repeat("a", 64), key.PublicKey()), key.PublicKey()
}

func TestHubOnlyConfiguration(t *testing.T) {
	env := base()
	env["TMUXDE_LOCAL_NODE"] = "false"
	delete(env, "ALLOWED_PATHS")
	env["TMUX_SOCKET"] = "ignored-local-setting"
	cfg, err := Load(lookup(env))
	if err != nil || !cfg.DisableLocal || len(cfg.AllowedPaths) != 0 {
		t.Fatalf("hub-only configuration: %+v, %v", cfg, err)
	}
	env["TMUXDE_LOCAL_NODE"] = "maybe"
	if _, err := Load(lookup(env)); err == nil {
		t.Fatal("invalid role setting accepted")
	}
}

func TestAgentConfiguration(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "agent-token")
	line, hub := credential(t)
	if err := os.WriteFile(path, []byte(line+"\n"), 0600); err != nil {
		t.Fatal(err)
	}
	env := map[string]string{
		"HOME":                    dir,
		"ALLOWED_PATHS":           dir,
		"TMUXDE_CONFIG_DIR":       dir,
		"TMUXDE_SERVER_URL":       "https://hub.example",
		"TMUXDE_AGENT_TOKEN_FILE": path,
	}
	cfg, err := LoadAgent(lookup(env))
	if err != nil || cfg.Token != strings.Repeat("a", 64) || !cfg.HubKey.Equal(hub) || cfg.Node.AuthToken != "" {
		t.Fatalf("agent configuration failed: %v", err)
	}
	for _, value := range []string{
		"http://hub.example",
		"https://user:secret@hub.example",
		"https://hub.example/path",
		"https://hub.example?token=secret",
	} {
		env["TMUXDE_SERVER_URL"] = value
		if _, err := LoadAgent(lookup(env)); err == nil {
			t.Errorf("accepted server URL %q", value)
		}
	}
	env["TMUXDE_SERVER_URL"] = "https://hub.example"
	if err := os.Chmod(path, 0644); err != nil {
		t.Fatal(err)
	}
	if _, err := LoadAgent(lookup(env)); err == nil {
		t.Fatal("accepted readable token file")
	}
}

// An old bare token gets a message that says to reissue it.
func TestAgentOldToken(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "agent-token")
	if err := os.WriteFile(path, []byte(strings.Repeat("a", 64)+"\n"), 0600); err != nil {
		t.Fatal(err)
	}
	line, _ := credential(t)
	for _, tt := range []struct {
		name, variable, value, want string
	}{
		{"old file", "TMUXDE_AGENT_TOKEN_FILE", path, "TMUXDE_AGENT_TOKEN_FILE: holds an old agent token"},
		{"old variable", "TMUXDE_AGENT_TOKEN", strings.Repeat("a", 64), "TMUXDE_AGENT_TOKEN: holds an old agent token"},
		{"junk", "TMUXDE_AGENT_TOKEN", "secret", "TMUXDE_AGENT_TOKEN: must be the credential line"},
		{"truncated", "TMUXDE_AGENT_TOKEN", line[:len(line)-8], "TMUXDE_AGENT_TOKEN: must be the credential line"},
		{"missing", "TMUXDE_AGENT_TOKEN", "", "TMUXDE_AGENT_TOKEN: must be the credential line"},
	} {
		t.Run(tt.name, func(t *testing.T) {
			env := map[string]string{
				"HOME":              dir,
				"ALLOWED_PATHS":     dir,
				"TMUXDE_CONFIG_DIR": dir,
				"TMUXDE_SERVER_URL": "https://hub.example",
				tt.variable:         tt.value,
			}
			_, err := LoadAgent(lookup(env))
			if err == nil || !strings.Contains(err.Error(), tt.want) {
				t.Fatalf("LoadAgent error = %v, want %q", err, tt.want)
			}
			if strings.Contains(err.Error(), strings.Repeat("a", 64)) {
				t.Fatal("error shows the token")
			}
		})
	}
}

func TestAgentDevelopmentHTTP(t *testing.T) {
	dir := t.TempDir()
	line, _ := credential(t)
	for _, tt := range []struct {
		name, url, allowHTTP string
		wantError            bool
	}{
		{"https default", "https://hub.example", "", false},
		{"http default", "http://server-dev:24200", "", true},
		{"http disabled", "http://server-dev:24200", "false", true},
		{"http development", "http://server-dev:24200", "true", false},
		{"invalid flag", "https://hub.example", "yes", true},
		{"invalid scheme", "ftp://server-dev:24200", "true", true},
		{"credentials", "http://user:password@server-dev:24200", "true", true},
		{"path", "http://server-dev:24200/path", "true", true},
		{"query", "http://server-dev:24200?token=value", "true", true},
		{"fragment", "http://server-dev:24200#fragment", "true", true},
	} {
		t.Run(tt.name, func(t *testing.T) {
			env := map[string]string{
				"HOME":                  dir,
				"ALLOWED_PATHS":         dir,
				"TMUXDE_CONFIG_DIR":     dir,
				"TMUXDE_AGENT_TOKEN":    line,
				"TMUXDE_SERVER_URL":     tt.url,
				"TMUXDE_DEV_ALLOW_HTTP": tt.allowHTTP,
			}
			_, err := LoadAgent(lookup(env))
			if (err != nil) != tt.wantError {
				t.Fatalf("LoadAgent error = %v, want error = %v", err, tt.wantError)
			}
		})
	}
}
