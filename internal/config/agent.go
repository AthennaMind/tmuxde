package config

import (
	"errors"
	"net/url"
	"os"
	"path/filepath"
	"strings"

	"tmuxde/internal/seal"
	"tmuxde/internal/trust"
)

// Agent contains local node settings and outbound connection credentials.
type Agent struct {
	Node  Config
	URL   string
	Token string
	// HubKey is the hub key the credential pins. The agent checks it in
	// the control handshake before it sends the token.
	HubKey *seal.PublicKey
	CAFile string
}

func LoadAgent(lookup func(string) (string, bool)) (Agent, error) {
	cfg, err := load(lookup, true)
	if err != nil {
		return Agent{}, err
	}
	get := func(k string) string {
		v, _ := lookup(k)
		return strings.TrimSpace(v)
	}
	a := Agent{
		Node:   cfg,
		URL:    get("TMUXDE_SERVER_URL"),
		CAFile: get("TMUXDE_CA_FILE"),
	}
	allowHTTP := get("TMUXDE_DEV_ALLOW_HTTP")
	if allowHTTP != "" && allowHTTP != "true" && allowHTTP != "false" {
		return Agent{}, &Error{"TMUXDE_DEV_ALLOW_HTTP", "must be true or false"}
	}
	u, err := url.Parse(a.URL)
	if err != nil || u.Hostname() == "" || u.User != nil || u.RawQuery != "" || u.Fragment != "" || (u.Path != "" && u.Path != "/") {
		return Agent{}, &Error{"TMUXDE_SERVER_URL", "must be an origin without credentials, query or path"}
	}
	if u.Scheme != "https" && (u.Scheme != "http" || allowHTTP != "true") {
		return Agent{}, &Error{"TMUXDE_SERVER_URL", "must be an https origin without credentials, query or path"}
	}
	a.URL = strings.TrimRight(a.URL, "/")
	source := "TMUXDE_AGENT_TOKEN"
	line := get("TMUXDE_AGENT_TOKEN")
	if path := get("TMUXDE_AGENT_TOKEN_FILE"); path != "" {
		if line != "" {
			return Agent{}, &Error{"TMUXDE_AGENT_TOKEN_FILE", "cannot be combined with TMUXDE_AGENT_TOKEN"}
		}
		// Keep credential files inside guarded state directory.
		rel, err := filepath.Rel(cfg.ConfigDir, path)
		if !filepath.IsAbs(path) || err != nil || rel == ".." || strings.HasPrefix(rel, ".."+string(filepath.Separator)) {
			return Agent{}, &Error{"TMUXDE_AGENT_TOKEN_FILE", "must be inside TMUXDE_CONFIG_DIR"}
		}
		info, err := os.Lstat(path)
		if err != nil || !info.Mode().IsRegular() || info.Mode().Perm()&0077 != 0 {
			return Agent{}, &Error{"TMUXDE_AGENT_TOKEN_FILE", "must be a readable regular file with mode 0600 or 0400"}
		}
		b, err := os.ReadFile(path)
		if err != nil {
			return Agent{}, &Error{"TMUXDE_AGENT_TOKEN_FILE", "cannot read token file"}
		}
		source = "TMUXDE_AGENT_TOKEN_FILE"
		line = string(b)
		clear(b)
	}
	a.Token, a.HubKey, err = trust.ParseCredential(line)
	if errors.Is(err, trust.ErrOldCredential) {
		return Agent{}, &Error{source, "holds an old agent token without the hub key. Reissue it with tmuxde machine rotate on the server and install the new line"}
	}
	if err != nil {
		return Agent{}, &Error{source, "must be the credential line printed by tmuxde machine add or rotate"}
	}
	if a.CAFile != "" && !filepath.IsAbs(a.CAFile) {
		return Agent{}, errors.New("TMUXDE_CA_FILE must be an absolute path")
	}
	return a, nil
}
