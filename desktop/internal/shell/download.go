package shell

import (
	"context"
	"crypto/x509"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"time"
)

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

// Download saves rawURL to dest. Bytes land in a temporary file next to
// dest first, so a failed download never leaves half a file under the
// chosen name.
func Download(ctx context.Context, client *http.Client, rawURL, dest string) error {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, rawURL, nil)
	if err != nil {
		return err
	}
	res, err := client.Do(req)
	if err != nil {
		return err
	}
	defer res.Body.Close()
	if res.StatusCode != http.StatusOK {
		return fmt.Errorf("download failed: %s", res.Status)
	}
	return writeFile(dest, func(w io.Writer) error {
		_, err := io.Copy(w, res.Body)
		return err
	})
}

// SaveText writes text to dest the same way Download does.
func SaveText(dest, text string) error {
	return writeFile(dest, func(w io.Writer) error {
		_, err := io.WriteString(w, text)
		return err
	})
}

func writeFile(dest string, fill func(io.Writer) error) error {
	tmp, err := os.CreateTemp(filepath.Dir(dest), ".tmuxde-download-*")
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
