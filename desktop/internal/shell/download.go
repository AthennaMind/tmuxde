package shell

import (
	"context"
	"crypto/x509"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"time"
)

// Timeouts of the client NewClient returns.
const (
	dialTimeout           = 10 * time.Second
	tlsHandshakeTimeout   = 10 * time.Second
	responseHeaderTimeout = 30 * time.Second
	idleConnTimeout       = 90 * time.Second
)

// NewClient returns the client for probes and sealed downloads. Dial, TLS
// handshake, response header and idle timeouts stop a server that hangs.
// It sets no overall timeout, since a large download may take long.
func NewClient() *http.Client {
	transport := http.DefaultTransport.(*http.Transport).Clone()
	transport.DialContext = (&net.Dialer{Timeout: dialTimeout, KeepAlive: 30 * time.Second}).DialContext
	transport.TLSHandshakeTimeout = tlsHandshakeTimeout
	transport.ResponseHeaderTimeout = responseHeaderTimeout
	transport.IdleConnTimeout = idleConnTimeout
	return &http.Client{Transport: transport}
}

// Probe checks that server answers /health before the window leaves the
// start page. A failed probe keeps the user on the start page with the
// reason, for example an untrusted certificate, instead of a blank window.
func Probe(ctx context.Context, client *http.Client, server string) error {
	ctx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, server+"/health", nil)
	if err != nil {
		return err
	}
	res, err := client.Do(req)
	if err != nil {
		var unknown x509.UnknownAuthorityError
		if errors.As(err, &unknown) {
			return fmt.Errorf("this computer does not trust the server certificate. Trust its root certificate in the system keychain, then try again: %w", err)
		}
		return err
	}
	defer res.Body.Close()
	_, _ = io.Copy(io.Discard, io.LimitReader(res.Body, 4096))
	if res.StatusCode != http.StatusOK {
		return fmt.Errorf("server answered %s", res.Status)
	}
	return nil
}

// featureMeta is how a server UI tells the app what it supports, in
// ui/index.html.
var featureMeta = regexp.MustCompile(`<meta\s+name="tmuxde-desktop"\s+content="([^"]*)"`)

// SupportsOverlayTitleBar reports whether the server UI draws its own title
// bar row. Older servers do not, so the app keeps the native title bar for
// them instead of covering their tabs with the window buttons.
func SupportsOverlayTitleBar(ctx context.Context, client *http.Client, server string) bool {
	ctx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, server+"/", nil)
	if err != nil {
		return false
	}
	res, err := client.Do(req)
	if err != nil {
		return false
	}
	defer res.Body.Close()
	if res.StatusCode != http.StatusOK {
		return false
	}
	page, err := io.ReadAll(io.LimitReader(res.Body, 256<<10))
	if err != nil {
		return false
	}
	match := featureMeta.FindSubmatch(page)
	return match != nil && strings.Contains(" "+string(match[1])+" ", " titlebar-overlay ")
}

// SaveText writes text to dest the same way DownloadSealed does.
func SaveText(dest, text string) error {
	return writeFile(dest, func(w io.Writer) error {
		_, err := io.WriteString(w, text)
		return err
	})
}

// tempPattern names the temporary file of a save. os.CreateTemp puts a
// random uint32 in decimal for the star, so tempName matches exactly the
// names it makes.
const tempPattern = ".tmuxde-download-*"

var tempName = regexp.MustCompile(`^\.tmuxde-download-[0-9]{1,10}$`)

// staleTempAge is how long a temporary file must stay unchanged before a
// later save removes it. A save in progress writes to its file all along.
const staleTempAge = time.Hour

// writeFile fills a temporary file next to dest, then renames it to dest.
// A failed fill removes the temporary file, so dest never holds half a
// file. The saved file gets mode 0644, as browsers save files.
func writeFile(dest string, fill func(io.Writer) error) error {
	dir := filepath.Dir(dest)
	removeStaleTemps(dir, time.Now())
	tmp, err := os.CreateTemp(dir, tempPattern)
	if err != nil {
		return err
	}
	defer os.Remove(tmp.Name())
	if err := fill(tmp); err != nil {
		tmp.Close()
		return err
	}
	if err := tmp.Close(); err != nil {
		return err
	}
	if err := os.Chmod(tmp.Name(), 0o644); err != nil {
		return err
	}
	return os.Rename(tmp.Name(), dest)
}

// removeStaleTemps removes the temporary files that a crash or a forced
// quit left in dir during a save. They may hold plaintext. It removes only
// regular files whose name tempName matches and that did not change for
// staleTempAge, and never anything else. Errors are ignored, so the save
// goes on.
func removeStaleTemps(dir string, now time.Time) {
	entries, err := os.ReadDir(dir)
	if err != nil {
		return
	}
	for _, e := range entries {
		if !tempName.MatchString(e.Name()) || !e.Type().IsRegular() {
			continue
		}
		// Info does not follow a link.
		info, err := e.Info()
		if err != nil || !info.Mode().IsRegular() || now.Sub(info.ModTime()) < staleTempAge {
			continue
		}
		_ = os.Remove(filepath.Join(dir, e.Name()))
	}
}
